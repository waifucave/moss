// The app's side of plugins with UI (`plugin.ui`, `plugin.layer.api`, `plugin_ui_message`, `plugin_ui_changed`), over a
// real registry and a real plugin-host process. Temp homes, the fake approval broker, an in-memory secret store.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync as makeTemp, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { layerApiCall, PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { PLUGINS_METHODS } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { openPluginRegistry } from "../../registry/open";
import { startPluginHost } from "../daemon-host";
import { LAYER_SETTING_WRITES_PER_MINUTE, layerOf, pluginUi, uiPluginViews } from "../ui";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const temps: string[] = [];
const mkdtempSync = (prefix: string): string => {
  const d = makeTemp(prefix);
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const ctx = { caller: { kind: "core" } } as never;

describe("plugin.ui and plugin.layer.api", () => {
  test("views carry the real tree hash, files, grants and entries; a component's calls go through the ui side of the gate", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-ui-"));
    const folder = join(home, "plugins", "tarot");
    const files: Record<string, string> = {
      "moss.json": JSON.stringify({
        manifest: 1, id: "tarot", name: "Tarot", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` },
        host: { entry: "host/index.js" }, client: { entry: "client/index.js", css: ["client/index.css"] },
        contributes: { themes: [{ id: "night", file: "themes/night.json" }], locales: [{ lang: "fr", file: "locales/fr.json" }] },
      }),
      "package.json": JSON.stringify({ type: "module" }),
      // What its components may call is its `ui` table only; `onToolAfter` stands for a tool's or a hook's handler.
      "host/index.js": "export const onToolAfter = async () => \"a hook ran\";\nexport const tell = async (args, ctx) => { await ctx.api.ui.send(\"told\", { n: 1 }); return \"told\"; };\nconst draw = async (args, ctx) => { await ctx.api.ui.send(\"drawn\", { card: args.card }); return { drew: args.card, by: ctx.caller.kind, as: ctx.caller.pluginId ?? null, session: ctx.session ?? null }; };\n"
        + "const big = async (args, ctx) => { try { await ctx.api.ui.send(\"big\", \"x\".repeat(70000)); return \"sent\"; } catch (e) { return e.message; } };\n"
        + "const remember = async (args, ctx) => { for (let i = 0; i < 5; i++) await ctx.api.storage.synced.set(\"stage\", { v: 1, n: i, ...args }); return { by: ctx.caller.kind, as: ctx.caller.pluginId ?? null, session: ctx.session ?? null }; };\n"
        + "export const ui = { draw: (a, c) => draw(a, c), big: (a, c) => big(a, c), spam: (a, c) => spam(a, c), remember: (a, c) => remember(a, c) };\n"
        + "const spam = async (args, ctx) => { for (let i = 0; i < 60; i++) { try { await ctx.api.ui.send(\"s\", i); } catch (e) { return [i, e.message]; } } return \"all sent\"; };\n",
      "client/index.js": "export const Tarot = () => null;\n",
      "client/index.css": ".x { color: red }\n",
      "themes/night.json": JSON.stringify({ tokens: {} }),
      "locales/fr.json": JSON.stringify({}),
    };
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, rel)), { recursive: true });
      writeFileSync(join(folder, rel), text);
    }
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 50 });
    const events: { type: string; [k: string]: unknown }[] = [];
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, emit: (e) => events.push(e) });
    const ui = pluginUi({ registry: opened.registry, router: ph.gate, emit: (e) => events.push(e) });
    try {
      // Not OK'd yet: no view.
      expect(uiPluginViews(opened.registry)).toEqual([]);
      const { card } = await opened.registry.installed("tarot", "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
      await Bun.sleep(150);
      // The OK nudged the app (one event for the burst).
      expect(events.filter((e) => e.type === "plugin_ui_changed").at(-1)?.pluginIds).toEqual(["tarot"]);

      const views = (await ui.methods[PLUGINS_METHODS.pluginUi.name]!({}, ctx)) as { plugins: Record<string, unknown>[] };
      const record = opened.registry.get("tarot")!;
      expect(views.plugins).toEqual([{
        pluginId: "tarot", name: "Tarot", treeHash: record.treeHash, source: "local", capabilities: [...record.granted],
        css: ["client/index.css"], layer: "tarot", assetBase: folder, clientEntry: "client/index.js",
        ui: [], themes: [{ id: "night", file: "themes/night.json" }], locales: [{ lang: "fr", file: "locales/fr.json" }], bots: "all",
      }]);
      expect(views.plugins[0]!.treeHash).toMatch(/^sha256:[0-9a-f]{64}$/);

      // host.call: the plugin's host handler runs, as the plugin (never the user, the coordinator's ruling), for the
      // session the component shows; its ui.send reaches the app as plugin_ui_message.
      const api = ui.methods[PLUGINS_METHODS.pluginLayerApi.name]!;
      expect(await api({ pluginId: "tarot", ...layerApiCall("host.call", "draw", { card: "The Star" }), session: "s_1" }, ctx))
        .toEqual({ result: { drew: "The Star", by: "plugin", as: "tarot", session: "s_1" } });
      // A component's call is the plugin's: its message names no call. One sent while serving a session's call (a tool
      // call, here a handler the core invokes for a coding session) says whose, from the core's own record.
      expect(events.find((e) => e.type === "plugin_ui_message" && e.event === "drawn")!.call).toBeUndefined();
      expect(await ph.host.invoke({ pluginId: "tarot", handler: "tell", args: null, caller: { kind: "session", sessionId: "s_code", sessionKind: "coding" } })).toBe("told");
      expect(await ph.host.invoke({ pluginId: "tarot", handler: "tell", args: null, caller: { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } })).toBe("told");
      expect(events.filter((e) => e.type === "plugin_ui_message" && e.event === "told").map((e) => e.call)).toEqual([{ session: "s_code", kind: "coding" }, { session: "s_alpha", kind: "bot", bot: "alpha" }]);
      // ui.send: a value over 64 KiB is refused, and so is a plugin's 51st message in a second (#333's review).
      expect(await api({ pluginId: "tarot", ...layerApiCall("host.call", "big", null) }, ctx)).toEqual({ result: expect.stringContaining("at most 65536") });
      expect(await api({ pluginId: "tarot", ...layerApiCall("host.call", "spam", null) }, ctx)).toEqual({ result: [expect.any(Number), expect.stringContaining("more than 50 UI messages this second")] });
      expect(events.find((e) => e.type === "plugin_ui_message")).toMatchObject({ pluginId: "tarot", event: "drawn", value: { card: "The Star" } });
      // A component reads its plugin's store; only the host half writes it (the seam's rule: what a component hands
      // over goes through its plugin's own code).
      const write = (await api({ pluginId: "tarot", ...layerApiCall("storage.synced.set", "k", 1) }, ctx).catch((x: unknown) => x)) as Error;
      expect(write).toBeInstanceOf(Error);
      expect(await api({ pluginId: "tarot", ...layerApiCall("storage.synced.get", "k") }, ctx)).toEqual({ result: undefined });

      // The plugin's own layer, on its own connection (`plugin.layer.call`): the plugin is the connection's, never a
      // parameter; host.call runs as the plugin with no session; the store reads back what the host half wrote, and
      // its change reaches the layer once per key in a burst (`plugin_store_changed`, the key only).
      const own = ui.methods[PLUGINS_METHODS.pluginLayerCall.name]!;
      const layer = { caller: { kind: "plugin", pluginId: "tarot" } } as never;
      events.length = 0;
      expect(await own({ call: "host.call", args: ["remember", { scene: "beach" }] }, layer)).toEqual({ result: { by: "plugin", as: "tarot", session: null } });
      expect(await own({ call: "storage.synced.get", args: ["stage"] }, layer)).toEqual({ result: { v: 1, n: 4, scene: "beach" } });
      expect(await own({ call: "storage.synced.keys", args: [] }, layer)).toEqual({ result: ["stage"] });
      // Coalesced: at most one per key per burst window, so fewer events than the five writes (the
      // window can lapse between writes on a loaded runner, so the count is not pinned to one).
      for (const end = Date.now() + 5_000; events.filter((e) => e.type === "plugin_store_changed").length === 0 && Date.now() < end;) await Bun.sleep(25);
      await Bun.sleep(250);
      const changed = events.filter((e) => e.type === "plugin_store_changed");
      expect(changed.length).toBeGreaterThanOrEqual(1);
      expect(changed.length).toBeLessThan(5);
      for (const e of changed) expect(e).toEqual({ type: "plugin_store_changed", pluginId: "tarot", key: "stage" });
      // Never the user's or another connection's: a user's connection can't use it, and nothing else is reachable.
      expect(((await own({ call: "host.call", args: ["remember", {}] }, ctx).catch((x: unknown) => x)) as Error).message).toContain("only a plugin's UI layer");
      expect(((await own({ call: "storage.synced.set", args: ["k", 1] }, layer).catch((x: unknown) => x)) as Error)).toBeInstanceOf(Error);
      // Only the `ui` table: never a tool's, a hook's or any other export, nor the table itself.
      for (const h of ["onToolAfter", "ui", "start", "toString", "constructor"]) {
        const e = (await own({ call: "host.call", args: [h, {}] }, layer).catch((x: unknown) => x)) as Error;
        expect([h, e instanceof Error, e.message]).toEqual([h, true, expect.stringContaining("has no handler")]);
      }
      // Capped: args over 64 KiB, and a plugin's 21st call in a second.
      expect(((await own({ call: "host.call", args: ["remember", { x: "y".repeat(70_000) }] }, layer).catch((x: unknown) => x)) as Error).message).toContain("at most 65536");
      const refused = (await api({ pluginId: "tarot", call: "ui.send", args: ["x", 1] }, ctx).catch((x: unknown) => x)) as ContractError;
      expect(refused.message).toBe("ui.send exists only in a plugin's host code");
      // A failure names the plugin and the call, which the app maps to its own parts (it never needs the mount back).
      expect((refused as unknown as { data?: Record<string, unknown> }).data).toMatchObject({ pluginId: "tarot", call: "ui.send" });

      // Switched off: no view, and a nudge.
      events.length = 0;
      await opened.registry.setEnabled("tarot", false);
      await Bun.sleep(150);
      expect(uiPluginViews(opened.registry)).toEqual([]);
      expect(events.some((e) => e.type === "plugin_ui_changed" && (e.pluginIds as string[]).includes("tarot"))).toBe(true);
    } finally {
      ui.close();
      await ph.close();
      opened.close();
    }
  }, 60_000);

  test("every layer call is the plugin's: commands.run, host.call and the areas see the plugin, never the user", async () => {
    const seen: unknown[] = [];
    const registry = { list: () => [], entries: () => [], get: () => undefined, watch: () => () => {} } as never;
    const ui = pluginUi({ registry, router: async (call) => (seen.push([call.path, call.caller, call.process]), null), emit: () => {} });
    try {
      const api = ui.methods[PLUGINS_METHODS.pluginLayerApi.name]!;
      for (const call of ["commands.run", "host.call", "conversation.history", "conversation.send", "storage.synced.get"]) await api({ pluginId: "luna/tarot", call, args: [] }, ctx);
      expect(seen).toEqual(["commands.run", "host.call", "conversation.history", "conversation.send", "storage.synced.get"].map((p) => [p, { kind: "plugin", pluginId: "luna/tarot" }, "ui"]));
    } finally {
      ui.close();
    }
  });

  test("plugin.shown hands on what the window shows; what is no plugin's id is refused", async () => {
    const registry = { list: () => [], entries: () => [], get: () => undefined, watch: () => () => {} } as never;
    const shown: unknown[] = [];
    const ui = pluginUi({ registry, router: async () => null, emit: () => {}, shown: (x) => shown.push(x) });
    try {
      const say = ui.methods[PLUGINS_METHODS.pluginShown.name]!;
      expect(await say({ open: ["office"], listed: ["media", "luna/tarot"] }, ctx)).toEqual({ ok: true });
      expect(await say({ opened: "office" }, ctx)).toEqual({ ok: true });
      expect(await Promise.resolve().then(() => say({ opened: "../office" }, ctx)).then(() => "taken", () => "refused")).toBe("refused");
      expect(shown).toEqual([{ open: ["office"], listed: ["media", "luna/tarot"] }, { opened: "office" }]);
    } finally {
      ui.close();
    }
  });

  test("plugin.layer.call: the connection's plugin, never a parameter's; as the plugin, with no session; capped per plugin", async () => {
    const seen: unknown[] = [];
    const registry = { list: () => [], entries: () => [], get: () => undefined, watch: () => () => {} } as never;
    const ui = pluginUi({ registry, router: async (call) => (seen.push([call.pluginId, call.path, call.caller, call.process, call.session]), null), emit: () => {} });
    try {
      const own = ui.methods[PLUGINS_METHODS.pluginLayerCall.name]!;
      const luna = { caller: { kind: "plugin", pluginId: "luna" } } as never;
      // A parameter naming another plugin or a session isn't one the method takes: it is dropped, never used.
      await own({ call: "host.call", args: ["draw", null], pluginId: "other", session: "s_1" }, luna);
      await own({ call: "host.call", args: ["draw", null] }, luna);
      expect(seen).toEqual([0, 1].map(() => ["luna", "host.call", { kind: "plugin", pluginId: "luna" }, "ui", undefined]));
      for (const caller of [{ kind: "user", client: "app" }, { kind: "core" }]) {
        expect(((await own({ call: "host.call", args: ["draw", null] }, { caller } as never).catch((x: unknown) => x)) as Error).message).toContain("only a plugin's UI layer");
      }
      // 20 calls a second per plugin; another plugin has its own count.
      let refused: Error | undefined;
      for (let i = 0; i < 25 && refused === undefined; i++) refused = (await own({ call: "storage.synced.keys", args: [] }, luna).then(() => undefined, (x: unknown) => x as Error));
      expect(refused?.message).toContain("more than 20 calls this second");
      expect(await own({ call: "storage.synced.keys", args: [] }, { caller: { kind: "plugin", pluginId: "sol" } } as never)).toEqual({ result: null });
    } finally {
      ui.close();
    }
  });

  test("plugin.layer.call's settings.get and settings.set: the connection's own plugin's settings, while it runs; never another's, never through the router", async () => {
    const routed: unknown[] = [];
    const asked: unknown[] = [];
    const wrote: unknown[] = [];
    const hands: boolean[] = [];
    const states: Record<string, { enabled: boolean; state: string }> = { luna: { enabled: true, state: "running" }, "luna/panel": { enabled: true, state: "waiting" }, sol: { enabled: true, state: "stopped" }, off: { enabled: false, state: "running" } };
    const registry = { list: () => [], entries: () => [], get: (id: string) => states[id], watch: () => () => {} } as never;
    const ui = pluginUi({
      registry, router: async (call) => (routed.push(call.path), null), emit: () => {},
      settings: { layerView: async (id, key, bot) => (asked.push(bot === undefined ? [id, key] : [id, key, bot]), key === undefined ? { greeting: "hi", token: { set: true } } : "hi"), layerSet: (id, key, value, bot, byHand) => void (hands.push(byHand === true), wrote.push(bot === undefined ? [id, key, value] : [id, key, value, bot])) },
    });
    try {
      const own = ui.methods[PLUGINS_METHODS.pluginLayerCall.name]!;
      const as = (pluginId: string) => ({ caller: { kind: "plugin", pluginId } }) as never;
      // Its own, by the connection: an id or a bot in the params is no parameter of the method, and is never used.
      expect(await own({ call: "settings.get", args: ["greeting"], id: "sol", pluginId: "sol", bot: "alpha" }, as("luna"))).toEqual({ result: "hi" });
      expect(await own({ call: "settings.get", args: [] }, as("luna"))).toEqual({ result: { greeting: "hi", token: { set: true } } });
      // A child's layer reads the child's own (a child counts as its own plugin).
      await own({ call: "settings.get", args: ["mode"] }, as("luna/panel"));
      expect(asked).toEqual([["luna", "greeting"], ["luna", undefined], ["luna/panel", "mode"]]);
      // Only while on and running (or waiting): stopped, off and unknown plugins read nothing.
      for (const id of ["sol", "off", "ghost"]) expect(((await own({ call: "settings.get", args: ["greeting"] }, as(id)).catch((x: unknown) => x)) as Error).message).toContain("isn't running");
      // One key, a string; anything else is refused before anything is read.
      for (const args of [[1], [""], ["k".repeat(129)], ["a", "b"], [{ key: "a" }], ["a", { bot: 1 }], ["a", { bot: "alpha", id: "sol" }], ["a", { bot: "alpha" }, 1]]) expect(((await own({ call: "settings.get", args }, as("luna")).catch((x: unknown) => x)) as Error).message).toContain("settings.get takes");
      expect(asked).toHaveLength(3);
      // F2: a bot's value of its own, for the bot it names (as the host half's `settings.get(key, { bot })`).
      await own({ call: "settings.get", args: ["nick", { bot: "alpha" }] }, as("luna"));
      expect(asked.at(-1)).toEqual(["luna", "nick", "alpha"]);
      asked.pop();
      // Several at once: every setting by key, a bot's own among them.
      await own({ call: "settings.get", args: [null, { bot: "alpha" }] }, as("luna"));
      expect(asked.pop()).toEqual(["luna", undefined, "alpha"]);
      // A change: its own, a key and a value; at most LAYER_SETTING_WRITES_PER_MINUTE a minute per plugin.
      expect(await own({ call: "settings.set", args: ["order", "oldest"], pluginId: "sol" }, as("luna"))).toEqual({ result: null });
      for (const args of [["order"], [1, "x"], ["order", "x", "y"], ["order", "x", { bot: "alpha", id: "sol" }]]) expect(((await own({ call: "settings.set", args }, as("luna")).catch((x: unknown) => x)) as Error).message).toContain("settings.set takes");
      expect(await own({ call: "settings.set", args: ["nick", "Lu", { bot: "alpha" }] }, as("luna"))).toEqual({ result: null });
      expect(wrote.at(-1)).toEqual(["luna", "nick", "Lu", "alpha"]);
      // The app's word that the person's own press was behind it.
      await own({ call: "settings.set", args: ["shows", true], byHand: true }, as("luna"));
      expect(hands).toEqual([false, false, true]);
      expect(((await own({ call: "settings.set", args: ["order", "x"] }, as("sol")).catch((x: unknown) => x)) as Error).message).toContain("isn't running");
      let capped: Error | undefined;
      for (let i = 0; i < LAYER_SETTING_WRITES_PER_MINUTE + 5 && capped === undefined; i++) {
        await sleep(i % 15 === 14 ? 1_050 : 0); // under the calls' own 20 a second
        capped = await own({ call: "settings.set", args: ["order", i % 2 === 0 ? "newest" : "oldest"] }, as("luna/panel")).then(() => undefined, (x: unknown) => x as Error);
      }
      expect(capped?.message).toContain(`luna's pages changed its settings ${LAYER_SETTING_WRITES_PER_MINUTE} times this minute`);
      // One budget per top-level plugin: luna's own change counted against its child's page.
      expect(wrote.filter((w) => String((w as unknown[])[0]).startsWith("luna"))).toHaveLength(LAYER_SETTING_WRITES_PER_MINUTE);
      expect(wrote[0]).toEqual(["luna", "order", "oldest"]);
      // It never goes through the router (whose settings.get refuses a secret and takes a bot).
      expect(routed).toEqual([]);
    } finally {
      ui.close();
    }
    // With no settings to read on this computer, it is refused.
    const bare = pluginUi({ registry: { list: () => [], entries: () => [], get: () => ({ enabled: true, state: "running" }), watch: () => () => {} } as never, router: async () => null, emit: () => {} });
    try {
      expect(((await bare.methods[PLUGINS_METHODS.pluginLayerCall.name]!({ call: "settings.get", args: [] }, { caller: { kind: "plugin", pluginId: "luna" } } as never).catch((x: unknown) => x)) as Error).message).toContain("aren't open");
    } finally {
      bare.close();
    }
  });

  test("layers: the whole moss tree shares `moss`; any other id writes `/` as `--`", () => {
    expect([layerOf("moss"), layerOf("moss/island"), layerOf("luna"), layerOf("luna/tarot-panel"), layerOf("mossish")]).toEqual(["moss", "moss", "luna", "luna--tarot-panel", "mossish"]);
  });

  test("files that come with a point's entries reach the view (a word-list point, nothing about figures): the folder of each active entry's path, the declared kinds, a cap over the kind's ceiling clamped; a data plugin with no UI still shows", () => {
    const record = { id: "words-en", name: "English words", enabled: true, state: "running", treeHash: "sha256:x", source: "local", granted: [], folder: "/p/words-en", manifest: { manifest: 1, id: "words-en", name: "English words" } };
    const decl = { shape: "list", fields: { type: "object", properties: { id: { type: "string" }, list: { type: "string", format: "path" } } }, files: { list: { kinds: [{ ext: [".json"], type: "json", maxBytes: 99_999_999 }, { ext: [".mp3"], type: "audio", maxBytes: 1_000 }] } } };
    const registry = {
      list: () => [record],
      points: () => [{ name: "spell.lists", shape: "list", declaredBy: { pluginId: "spell", ref: "host" }, spot: false, active: true, decl }],
      entries: (point: string) => (point === "spell.lists" ? [
        { pluginId: "words-en", state: "active", value: { id: "common", list: "lists/common/words.json" } },
        { pluginId: "words-en", state: "waiting", value: { id: "later", list: "lists/later/words.json" } },
        { pluginId: "words-en", state: "active", value: { id: "bad", list: "../out/words.json" } },
      ] : []),
    } as never;
    const [view] = uiPluginViews(registry);
    expect(view?.dataFiles).toEqual([{ folder: "lists/common", kinds: [{ ext: [".json"], type: "json", maxBytes: 8 * 1024 * 1024 }, { ext: [".mp3"], type: "audio", maxBytes: 1_000 }] }]);
    // The declaration gone (its declarer off): no files come along.
    const off = { ...(registry as Record<string, unknown>), points: () => [] } as never;
    expect(uiPluginViews(off)[0]?.dataFiles).toBeUndefined();
  });
});

describe("the user's own layout for a bot (its user layer's `layout`)", () => {
  test("a bot's view carries it; a change to it, and only to it, nudges the app", async () => {
    const record = { id: "luna", name: "Luna", manifest: { manifest: 1, id: "luna" }, enabled: true, state: "running", treeHash: `sha256:${"5".repeat(64)}`, granted: [], folder: "/plugins/luna", source: "local" };
    const registry = {
      list: () => [record],
      entries: (point: string) => (point === "bot" ? [{ pluginId: "luna", state: "active", value: { name: "Luna", layout: "tab/layout.json" } }] : []),
      watch: () => () => undefined,
    };
    let mine: string | undefined = JSON.stringify({ layout: 1, extends: "bot", changes: [] });
    const events: { type: string; [k: string]: unknown }[] = [];
    const clock = new FakeClock();
    const ui = pluginUi({ registry: registry as never, router: {} as never, emit: (e) => events.push(e), clock, userLayout: (id) => (id === "luna" ? mine : undefined) });
    try {
      const view = async () => ((await ui.methods[PLUGINS_METHODS.pluginUi.name]!({}, ctx)) as { plugins: { bot?: Record<string, unknown> }[] }).plugins[0]!.bot;
      expect(await view()).toEqual({ name: "Luna", layout: "tab/layout.json", userLayout: mine });
      clock.advance(200);
      events.length = 0;
      // The same layout: no nudge. A new one, or none: one nudge naming the bot.
      ui.userLayoutChanged("luna");
      clock.advance(200);
      expect(events).toEqual([]);
      mine = undefined;
      ui.userLayoutChanged("luna");
      clock.advance(200);
      expect(events).toEqual([{ type: "plugin_ui_changed", pluginIds: ["luna"] }]);
      expect(await view()).toEqual({ name: "Luna", layout: "tab/layout.json" });
    } finally {
      ui.close();
    }
  });
});
