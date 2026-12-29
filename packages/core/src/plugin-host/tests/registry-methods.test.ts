// The app's and the CLI's plugin methods over a real registry: the protocol's views, the switch, logs, the adult
// confirmation, development folders, removing, and what isn't served yet. Temp homes; no window.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { PLUGIN_TEMPLATES, templateFiles } from "@waifucave/moss-plugin-sdk/templates";
import { PluginDetail, PluginSummary } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import { filePluginSettings } from "../api/settings";
import { openPluginRegistry } from "../../registry/open";
import { validatePluginFolder } from "../../registry/validate";
import { beforePluginsOpen, pluginRegistryMethods, summaryOf } from "../registry-methods";
import { iconOf } from "../ui";
import { CORE_VERSION } from "../../version";
import { pluginDataFolder } from "../paths";
import { brokerCardOpener } from "../../devices/rpc";
import type { Card } from "@waifucave/moss-protocol";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const CLI = { caller: { kind: "user", client: "cli" } } as never;
const APP = { caller: { kind: "user", client: "app" } } as never;
const manifest = (id: string) => JSON.stringify({ manifest: 1, id, name: id, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` } });

describe("what a plugin's row shows", () => {
  const record = (o: Record<string, unknown>) => ({
    id: "tarot", name: "Tarot", version: "1.0.0", state: "running", enabled: true, source: "index", class: "code", namespace: "tarot",
    scope: "both", adult: false, children: [], dev: false, granted: [], ...o,
  }) as never;

  test("a model provider with steps of its own says them to a client that can't read its manifest (a phone); one without says none", () => {
    const steps = [{ text: "Make a key.", url: "https://example.com/keys" }, { text: "Paste it." }];
    const models = [{ provider: "tarot", name: "Tarot" }];
    expect(summaryOf(record({ id: "moss/model-tarot", manifest: { guide: steps, contributes: { models } } })).setUp).toEqual({ steps, connector: "moss/model-tarot" });
    expect(summaryOf(record({ id: "moss/model-tarot", manifest: { contributes: { models } } })).setUp).toBeUndefined();
    expect(summaryOf(record({ manifest: { guide: steps } })).setUp).toBeUndefined();
  });

  test("the bundled moss tree wears the app's version; a plugin its own; a wrapper with none keeps its 0.0.0 (the page shows none)", () => {
    expect(summaryOf(record({ id: "moss", source: "bundled", version: "0.0.0", manifest: { manifest: 1, id: "moss", name: "MOSS" } })).version).toBe(CORE_VERSION);
    expect(summaryOf(record({ id: "moss/shell", source: "bundled", version: "0.0.0", manifest: { manifest: 1, id: "moss/shell", name: "Shell" } })).version).toBe(CORE_VERSION);
    expect(summaryOf(record({ id: "alpha", source: "bundled", version: "0.0.0", manifest: { manifest: 1, id: "alpha", name: "Alpha" } })).version).toBe("0.0.0");
    expect(summaryOf(record({ source: "index", manifest: { manifest: 1, id: "tarot", name: "Tarot", version: "1.0.0" } })).version).toBe("1.0.0");
    expect(summaryOf(record({ id: "moss", source: "index", version: "0.0.0", manifest: { manifest: 1, id: "moss", name: "MOSS" } })).version).toBe("0.0.0");
  });

  test("its description when it's text, cut; never a table that isn't, nor anything else", () => {
    expect(summaryOf(record({ manifest: { description: "Draws a card." } })).description).toBe("Draws a card.");
    expect(summaryOf(record({ manifest: { description: { en: "Draws.", fr: "Tire." } } })).description).toEqual({ en: "Draws.", fr: "Tire." });
    expect((summaryOf(record({ manifest: { description: "x".repeat(5000) } })).description as string).length).toBe(500);
    for (const bad of [{ fr: "Tire." }, { en: "Draws.", fr: 3 }, 42, null, ["a"]]) expect(summaryOf(record({ manifest: { description: bad } })).description).toBeUndefined();
    expect(summaryOf(record({})).description).toBeUndefined();
  });

  test("its own icon for the lists: a top plugin's manifest icon inside its folder; never a child's, a path out or a URL", () => {
    expect(summaryOf(record({ manifest: { icon: "assets/icon.png" } })).icon).toBe("assets/icon.png");
    expect(summaryOf(record({ id: "tarot/part", parent: "tarot", manifest: { icon: "assets/icon.png" } })).icon).toBeUndefined();
    for (const bad of ["../a.png", "/a.png", "https://x.example/a.png", "./a.png", 7]) expect(summaryOf(record({ manifest: { icon: bad } })).icon).toBeUndefined();
    // A bot's portrait isn't its list icon (the route serves the manifest's icon only).
    expect(summaryOf(record({ manifest: { contributes: { bot: { avatar: { portrait: "p.png" } } } } })).icon).toBeUndefined();
  });

  test("its picture: the manifest's icon, else none (a retired bot avatar's portrait is no picture of it)", () => {
    expect(iconOf({ icon: "assets/icon.png", contributes: { bot: { avatar: { portrait: "assets/p.png" } } } })).toBe("assets/icon.png");
    expect(iconOf({ contributes: { bot: { avatar: { portrait: "assets/p.png" } } } })).toBeUndefined();
    expect(iconOf({ icon: "" })).toBeUndefined();
    expect(iconOf({ icon: 3 })).toBeUndefined();
    expect(iconOf({})).toBeUndefined();
    for (const bad of ["/etc/a.png", "../a.png", "a//b.png", "https://x.example/a.png", "x".repeat(4097)]) expect(iconOf({ icon: bad })).toBeUndefined();
  });
});

describe("plugin.* over the registry", () => {
  test("views, the switch, logs, the adult confirmation, development folders, removal, and what isn't served", async () => {
    const home = temp("moss-b2-methods-");
    mkdirSync(join(home, "plugins", "tarot"), { recursive: true });
    writeFileSync(join(home, "plugins", "tarot", "moss.json"), manifest("tarot"));
    mkdirSync(join(home, "logs", "plugins"), { recursive: true });
    writeFileSync(join(home, "logs", "plugins", "tarot.log"), "one\ntwo\nthree\n");
    const dev = join(temp("moss-b2-dev-"), "luna");
    mkdirSync(dev, { recursive: true });
    writeFileSync(join(dev, "moss.json"), manifest("luna"));
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, settleMs: 50 });
    const restarted: string[] = [];
    const m = pluginRegistryMethods({ opened, host: { restart: async (id) => void restarted.push(id) }, home, secrets });
    const call = (name: string, params: unknown, ctx = CLI) => m[name]!(params, ctx);
    try {
      const list = (await call("plugin.list", {})) as { plugins: unknown[]; adultConfirmed: boolean };
      expect(list.plugins.map((p) => PluginSummary.parse(p).id)).toEqual(["tarot"]);
      expect(list.adultConfirmed).toBe(false);
      const detail = PluginDetail.parse(((await call("plugin.get", { id: "tarot" })) as { plugin: unknown }).plugin);
      expect([detail.state, detail.logTail]).toEqual(["found", ["one", "two", "three"]]);
      const phone = { caller: { kind: "user", client: "ios", device: "phone" } } as const;
      expect(await m["plugin.get"]!({ id: "tarot" }, phone)).toMatchObject({ plugin: { logTail: [] } });
      expect(await m["plugin.get"]!({ id: "tarot", logTail: true }, phone)).toMatchObject({ plugin: { logTail: ["one", "two", "three"] } });
      expect(await call("plugin.logs", { id: "tarot", lines: 2 })).toEqual({ lines: ["two", "three"] });
      // Switching a found plugin on raises its OK card, never loads it.
      expect(await call("plugin.setEnabled", { id: "tarot", enabled: true })).toMatchObject({ applied: false });
      // A plugin with no OK yet (or blocked, refused, off) has nothing to restart: refused, the host never asked.
      expect((await call("plugin.restart", { id: "tarot" }).catch((e: Error) => e.message)) as string).toContain("nothing to restart");
      expect(restarted).toEqual([]);
      await call("plugin.confirmAdult", {});
      expect(((await call("plugin.list", {})) as { adultConfirmed: boolean }).adultConfirmed).toBe(true);

      // Development folders: the CLI adds one; the app's add waits for the broker's card.
      expect((await call("plugin.dev.add", { path: dev }, APP).catch((e: Error) => e.message)) as string).toContain("approval broker");
      expect(await call("plugin.dev.add", { path: dev })).toEqual({ applied: true });
      const folders = ((await call("plugin.dev.list", {})) as { folders: { path: string; pluginId?: string }[] }).folders;
      expect(folders.map((f) => f.pluginId)).toEqual(["luna"]);
      await call("plugin.dev.remove", { path: dev });
      expect(await call("plugin.dev.list", {})).toEqual({ folders: [] });

      // Not served yet: refused with why.
      expect((await call("plugin.install", { source: { from: "npm", name: "x" } }).catch((e: Error) => e.message)) as string).toContain("isn't served on this environment yet");
      expect(await call("plugin.index.list", {})).toEqual({ indexes: [] });

      // Removing deletes the folder; the registry forgets it.
      // Only the user switches or restarts a plugin (#332's review).
      const BOT = { caller: { kind: "session", sessionId: "s_1", sessionKind: "bot" } } as never;
      for (const [name, params] of [["plugin.setEnabled", { id: "tarot", enabled: false }], ["plugin.restart", { id: "tarot" }]] as const) {
        expect((await call(name, params, BOT).catch((e: Error) => e.message)) as string).toMatch(/only the user/i);
      }

      // What tarot leaves: its secrets, settings and synced store go; its data folder is kept, keyed to this install.
      const ref = { owner: { kind: "plugin" as const, pluginId: "tarot" }, name: "key" };
      await secrets.set(ref, "sk-tarot" as never);
      await secrets.set({ owner: { kind: "plugin", pluginId: "luna" }, name: "key" }, "sk-luna" as never);
      for (const dir of ["plugins", "plugin-stores"]) {
        mkdirSync(join(home, "settings", dir), { recursive: true });
        writeFileSync(join(home, "settings", dir, "tarot.json"), "{}");
      }
      writeFileSync(join(pluginDataFolder(home, "tarot"), "deck.json"), "the old deck");
      await call("plugin.remove", { id: "tarot" });
      expect(existsSync(join(home, "plugins", "tarot"))).toBe(false);
      expect(opened.registry.get("tarot")).toBeUndefined();
      expect(await secrets.get(ref)).toBeNull();
      expect(await secrets.get({ owner: { kind: "plugin", pluginId: "luna" }, name: "key" })).not.toBeNull();
      expect([existsSync(join(home, "settings", "plugins", "tarot.json")), existsSync(join(home, "settings", "plugin-stores", "tarot.json"))]).toEqual([false, false]);
      // A plugin installed later under the same id starts with an empty data folder; the old one is kept aside.
      expect(readdirSync(pluginDataFolder(home, "tarot"))).toEqual([]);
      const kept = readdirSync(join(home, "plugin-data", ".removed", "tarot"));
      expect(kept.length).toBe(1);
      expect(readFileSync(join(home, "plugin-data", ".removed", "tarot", kept[0]!, "deck.json"), "utf8")).toBe("the old deck");
      expect(JSON.parse(readFileSync(join(home, "plugin-data", ".removed", "tarot", kept[0]!, ".moss-removed.json"), "utf8"))).toMatchObject({ id: "tarot", source: "local" });
    } finally {
      opened.close();
    }
  });

  test("removing with deleteData deletes its data folder and what earlier removals set aside; its card says so", async () => {
    const home = temp("moss-b2-methods-");
    const put = () => {
      mkdirSync(join(home, "plugins", "tarot"), { recursive: true });
      writeFileSync(join(home, "plugins", "tarot", "moss.json"), manifest("tarot"));
    };
    put();
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, settleMs: 50 });
    const asked: { fields?: unknown }[] = [];
    const m = pluginRegistryMethods({
      opened, host: { restart: async () => {} }, home, secrets,
      openCard: async (req) => {
        asked.push(req as never);
        return { card: "card_1", allowed: Promise.resolve(true) };
      },
    });
    const APP = { caller: { kind: "user", client: "app" } } as never;
    try {
      // An earlier removal set its data aside.
      writeFileSync(join(pluginDataFolder(home, "tarot"), "deck.json"), "the first deck");
      await m["plugin.remove"]!({ id: "tarot" }, APP);
      expect(readdirSync(join(home, "plugin-data", ".removed", "tarot")).length).toBe(1);
      put();
      await opened.folders.refresh(join(home, "plugins", "tarot"));
      writeFileSync(join(pluginDataFolder(home, "tarot"), "deck.json"), "the second deck");
      // From the page: its card says the data goes for good; the yes deletes it all.
      expect(await m["plugin.remove"]!({ id: "tarot", card: true, deleteData: true }, APP)).toEqual({ applied: false, card: "card_1" });
      expect(JSON.stringify(asked[0]!.fields)).toContain("Its saved keys, settings and data on this environment are deleted, for good.");
      for (let i = 0; i < 50 && existsSync(join(home, "plugins", "tarot")); i++) await Bun.sleep(20);
      expect(existsSync(join(home, "plugins", "tarot"))).toBe(false);
      expect(existsSync(join(home, "plugin-data", "tarot"))).toBe(false);
      expect(existsSync(join(home, "plugin-data", ".removed", "tarot"))).toBe(false);
    } finally {
      opened.close();
    }
  });

  test("a secret that can't be deleted stops the removal: the folder stays, so nothing is left for a same-id reinstall (#332's second review)", async () => {
    const home = temp("moss-b2-methods-");
    mkdirSync(join(home, "plugins", "tarot"), { recursive: true });
    writeFileSync(join(home, "plugins", "tarot", "moss.json"), manifest("tarot"));
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, settleMs: 50 });
    await secrets.set({ owner: { kind: "plugin", pluginId: "tarot" }, name: "key" }, "sk" as never);
    const failing = { list: secrets.list.bind(secrets), delete: async () => { throw new Error("the store is locked"); } };
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, secrets: failing });
    try {
      const refused = await m["plugin.remove"]!({ id: "tarot" }, CLI).catch((e: unknown) => e) as { message: string; data?: { said?: string } };
      expect(refused.message).toContain("locked");
      // A tool says the sentence without what the store threw.
      expect(refused.data?.said).toStartWith("tarot is switched off and only partly removed: ");
      expect(refused.data?.said).not.toContain("locked");
      expect(existsSync(join(home, "plugins", "tarot"))).toBe(true);
      expect(opened.registry.get("tarot")).toBeDefined();
      // Half removed (a "removing" mark): it can't be switched on again with its keys gone; it is removed again instead.
      expect((await m["plugin.setEnabled"]!({ id: "tarot", enabled: true }, CLI).catch((e: Error) => e.message)) as string).toContain("finish removing it first");
    } finally {
      opened.close();
    }
  });

  // J's macOS audit: install from a folder, and add a development folder from the app.
  test("an OK that lands while the folder's settle is reading it stays: the plugin turns on (acceptance step 4's race)", async () => {
    const home = temp("moss-b2-race-");
    const src = join(temp("moss-b2-src-"), "tarot");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "moss.json"), manifest("tarot"));
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    // No settle of its own in the test's time: the race is played by hand, in order.
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 60_000 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    try {
      const r = (await m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { id: string; state: string; treeHash: string };
      expect(r.state).toBe("found");
      // The settle of the install's folder starts: it reads the records (no OK yet) and then the folder...
      const reading = opened.folders.refresh(join(home, "plugins", "tarot"));
      // ...while the user's OK lands...
      expect(await opened.registry.approve("tarot", r.treeHash)).toBe("approved");
      expect(opened.registry.get("tarot")?.state).toBe("running");
      // ...and the read puts what it found: the same tree, which the OK covers.
      await reading;
      expect(opened.registry.get("tarot")?.state).toBe("running");
      // A read after it, of the same tree, keeps it on; a data file applies at once; code added still asks again.
      await opened.folders.refresh(join(home, "plugins", "tarot"));
      expect(opened.registry.get("tarot")?.state).toBe("running");
      writeFileSync(join(home, "plugins", "tarot", "notes.txt"), "changed");
      await opened.folders.refresh(join(home, "plugins", "tarot"));
      expect(opened.registry.get("tarot")?.state).toBe("running");
      writeFileSync(join(home, "plugins", "tarot", "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
      await opened.folders.refresh(join(home, "plugins", "tarot"));
      expect(opened.registry.get("tarot")?.state).toBe("found");
    } finally {
      opened.close();
    }
  });

  test("a part of MOSS's own tree has its picture in the list and from plugin.iconSource", async () => {
    const home = temp("moss-own-icon-"), bundled = temp("moss-own-icon-tree-");
    mkdirSync(join(bundled, "moss", "plugins", "eyes"), { recursive: true });
    writeFileSync(join(bundled, "moss", "moss.json"), manifest("moss"));
    writeFileSync(join(bundled, "moss", "plugins", "eyes", "moss.json"), JSON.stringify({ manifest: 1, name: "Eyes", icon: "assets/icon.png", engines: { moss: `^${PLUGIN_API_VERSION}` } }));
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), bundledDirs: [bundled] });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    try {
      expect(summaryOf(opened.registry.get("moss/eyes")!).icon).toBe("assets/icon.png");
      const r = (await m["plugin.iconSource"]!({ id: "moss/eyes" }, APP)) as { folder?: string; icon?: string };
      expect([r.icon, r.folder?.endsWith("eyes")]).toEqual(["assets/icon.png", true]);
    } finally {
      opened.close();
    }
  });

  test("plugin.iconSource: a top plugin's folder and its manifest icon for the app alone; nothing for one without, a child or an unknown id", async () => {
    const home = temp("moss-b2-iconsrc-");
    const src = join(temp("moss-b2-src-"), "tarot");
    mkdirSync(join(src, "plugins", "eyes"), { recursive: true });
    writeFileSync(join(src, "moss.json"), JSON.stringify({ ...JSON.parse(manifest("tarot")), icon: "assets/icon.png" }));
    writeFileSync(join(src, "plugins", "eyes", "moss.json"), JSON.stringify({ manifest: 1, name: "Eyes", icon: "e.png", engines: { moss: `^${PLUGIN_API_VERSION}` } }));
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 60_000 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    try {
      await m["plugin.install"]!({ source: { from: "folder", path: src } }, APP);
      const r = (await m["plugin.iconSource"]!({ id: "tarot" }, APP)) as { folder?: string; icon?: string };
      expect(r.icon).toBe("assets/icon.png");
      expect(r.folder?.endsWith(join("plugins", "tarot"))).toBe(true);
      expect(await m["plugin.iconSource"]!({ id: "tarot/eyes" }, APP)).toEqual({});
      expect(await m["plugin.iconSource"]!({ id: "nope" }, APP)).toEqual({});
    } finally {
      opened.close();
    }
  });

  test("\"Connect\" on one of the list says so once its card is up; an address pasted, one the list doesn't have and a press in a terminal don't", async () => {
    const home = temp("moss-connect-");
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 60_000 });
    const pressed: string[][] = [];
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, connecting: (id, card) => void pressed.push([id, card]), connectorIcon: (id) => (id === "mcp-linear" ? { folder: "/kept", icon: "mcp-linear.png" } : undefined) });
    const add = async (value: string, o: Record<string, unknown> = {}, ctx = APP) => (await m["plugin.install"]!({ source: { from: "wrap", kind: "mcp-url", value }, ...o }, ctx)) as { id: string; card: string };
    try {
      const listed = await add("https://mcp.linear.app/mcp", { connect: true });
      expect(pressed).toEqual([[listed.id, listed.card]]);
      await add("https://mcp.notion.com/mcp");
      await add("https://mcp.elsewhere.example/mcp", { connect: true });
      await add("https://mcp.sentry.dev/mcp", { connect: true }, CLI);
      expect(pressed).toHaveLength(1);
      // The picture its server gave stands where a manifest's own would.
      const { plugins } = (await m["plugin.list"]!({}, APP)) as { plugins: { id: string; icon?: string }[] };
      expect(plugins.filter((p) => p.icon !== undefined).map((p) => [p.id, p.icon])).toEqual([["mcp-linear", "mcp-linear.png"]]);
      expect(await m["plugin.iconSource"]!({ id: "mcp-linear" }, APP)).toEqual({ folder: "/kept", icon: "mcp-linear.png" });
    } finally {
      opened.close();
    }
  });

  test("a plugin removed while an older read of its folder awaits its tree stays removed (the reverse race)", async () => {
    const home = temp("moss-b2-race-rm-");
    const src = join(temp("moss-b2-src-"), "tarot");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "moss.json"), manifest("tarot"));
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 60_000 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    try {
      const r = (await m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { id: string; treeHash: string };
      expect(await opened.registry.approve("tarot", r.treeHash)).toBe("approved");
      const dest = join(home, "plugins", "tarot");
      // A settle starts reading the folder (records loaded, the tree being read)...
      const reading = opened.folders.refresh(dest);
      // ...the user removes the plugin meanwhile...
      expect(await m["plugin.remove"]!({ id: "tarot" }, APP)).toEqual({ ok: true });
      expect(opened.registry.get("tarot")).toBeUndefined();
      // ...and the older read finishes: it puts nothing back.
      await reading;
      expect(existsSync(dest)).toBe(false);
      expect(opened.registry.get("tarot")).toBeUndefined();
      expect(opened.registry.list().map((p) => p.id)).toEqual([]);
    } finally {
      opened.close();
    }
  });

  test("the OK race with a child: the parent's OK covers its child, whose OK hash is the tree's, and the stale read keeps both on", async () => {
    const home = temp("moss-b2-race-child-");
    const src = join(temp("moss-b2-src-"), "pack");
    mkdirSync(join(src, "plugins", "eyes"), { recursive: true });
    writeFileSync(join(src, "moss.json"), manifest("pack"));
    writeFileSync(join(src, "plugins", "eyes", "moss.json"), JSON.stringify({ manifest: 1, name: "Eyes", engines: { moss: `^${PLUGIN_API_VERSION}` } }));
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 60_000 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    try {
      const r = (await m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { id: string; treeHash: string };
      expect(opened.registry.list().map((p) => [p.id, p.state])).toEqual([["pack", "found"], ["pack/eyes", "found"]]);
      const reading = opened.folders.refresh(join(home, "plugins", "pack"));
      expect(await opened.registry.approve("pack", r.treeHash, { "pack/eyes": true })).toBe("approved");
      await reading;
      expect(opened.registry.list().map((p) => [p.id, p.state, p.okHash])).toEqual([["pack", "running", r.treeHash], ["pack/eyes", "running", r.treeHash]]);
    } finally {
      opened.close();
    }
  });

  test("plugin.install from a folder: copied in, validated, found, and its OK card raised; never over an installed id", async () => {
    const home = temp("moss-b2-install-");
    const src = join(temp("moss-b2-src-"), "tarot");
    mkdirSync(join(src, "bin"), { recursive: true });
    writeFileSync(join(src, "moss.json"), manifest("tarot"));
    writeFileSync(join(src, "readme.md"), "Tarot");
    writeFileSync(join(src, "bin", "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync("readme.md", join(src, "README"));
    mkdirSync(join(src, ".git"));
    writeFileSync(join(src, ".git", "config"), "[core]\n");
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 50 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    const call = (name: string, params: unknown, ctx = APP) => m[name]!(params, ctx);
    try {
      const r = (await call("plugin.install", { source: { from: "folder", path: src } })) as { id: string; state: string; treeHash: string; card?: string };
      expect([r.id, r.state]).toEqual(["tarot", "found"]);
      expect(r.treeHash).toMatch(/^sha256:/);
      expect(broker.cards().find((c) => c.id === r.card)).toMatchObject({ kind: "plugin-ok", pluginId: "tarot" });
      const dest = join(home, "plugins", "tarot");
      expect(readFileSync(join(dest, "README"), "utf8")).toBe("Tarot");
      expect(statSync(join(dest, "README")).isFile()).toBe(true);
      expect(statSync(join(dest, "bin", "run.sh")).mode & 0o111).not.toBe(0);
      expect(existsSync(join(dest, ".git"))).toBe(false);
      expect(readdirSync(join(home, "run", "plugin-install"))).toEqual([]);
      const detail = PluginDetail.parse(((await call("plugin.get", { id: "tarot" })) as { plugin: unknown }).plugin);
      expect([detail.state, detail.provenance.by]).toEqual(["found", "user-app"]);
      // The same id again: refused, the installed copy untouched.
      expect(((await call("plugin.install", { source: { from: "folder", path: src } }).catch((e: Error) => e.message)) as string)).toContain("already installed");
      // A link that leaves the folder, an invalid manifest, a folder inside the plugins folder, a missing one: refused,
      // nothing left behind.
      const out = join(temp("moss-b2-src-"), "leaky");
      mkdirSync(out);
      writeFileSync(join(out, "moss.json"), manifest("leaky"));
      symlinkSync("/etc/hosts", join(out, "hosts"));
      const bad = join(temp("moss-b2-src-"), "bad");
      mkdirSync(bad);
      writeFileSync(join(bad, "moss.json"), JSON.stringify({ manifest: 1, id: "bad", name: "Bad", version: "not a version" }));
      for (const path of [out, bad, dest, join(src, "nope")]) {
        expect([path, ((await call("plugin.install", { source: { from: "folder", path } }).catch((e: Error) => "refused: " + e.message)) as string).startsWith("refused: ")]).toEqual([path, true]);
      }
      expect(readdirSync(join(home, "plugins")).sort()).toEqual(["tarot"]);
      expect(readdirSync(join(home, "run", "plugin-install"))).toEqual([]);
      // npm and the index wait for their clients.
      expect(((await call("plugin.install", { source: { from: "npm", name: "x" } }).catch((e: Error) => e.message)) as string)).toContain("this environment has no index client");
      // In the terminal, the provenance says so.
      const other = join(temp("moss-b2-src-"), "luna");
      mkdirSync(other);
      writeFileSync(join(other, "moss.json"), manifest("luna"));
      await call("plugin.install", { source: { from: "folder", path: other } }, CLI);
      expect(PluginDetail.parse(((await call("plugin.get", { id: "luna" })) as { plugin: unknown }).plugin).provenance.by).toBe("user-terminal");
    } finally {
      opened.close();
    }
  });

  test("every SDK template installs as it is generated: validated, installed from its folder into a temp home, OK'd and running", async () => {
    const home = temp("moss-b2-templates-");
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 50 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home });
    try {
      for (const template of Object.keys(PLUGIN_TEMPLATES)) {
        const id = `my-${template}`;
        const made = templateFiles(template, { id, name: `My ${template}` });
        if ("error" in made) throw new Error(made.error);
        const src = join(temp("moss-b2-tpl-src-"), id);
        for (const [rel, text] of Object.entries(made.files)) {
          mkdirSync(join(src, rel, ".."), { recursive: true });
          writeFileSync(join(src, rel), text);
        }
        const v = await validatePluginFolder(src, { os: "macos" });
        expect({ template, ok: v.ok, errors: v.issues.filter((i) => i.severity === "error") }).toEqual({ template, ok: true, errors: [] });
        const r = (await m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { id: string; state: string; treeHash: string; card?: string };
        expect([template, r.id, r.state]).toEqual([template, id, "found"]);
        expect(broker.cards().find((c) => c.id === r.card)).toMatchObject({ kind: "plugin-ok", pluginId: id });
        expect([template, await opened.registry.approve(id, r.treeHash)]).toEqual([template, "approved"]);
        // Running, or (a Settings section) waiting only for the point MOSS's own Settings plugin serves, which this
        // bare home doesn't have.
        const rec = opened.registry.get(id) as { state?: string; waitingFor?: string[] } | undefined;
        const ready = rec?.state === "running" || (rec?.state === "waiting" && (rec.waitingFor ?? []).length > 0 && rec.waitingFor!.every((p) => p === "settings.section"));
        expect([template, rec?.state, rec?.waitingFor, ready]).toEqual([template, rec?.state, rec?.waitingFor, true]);
      }
      expect(readdirSync(join(home, "plugins")).sort()).toEqual(Object.keys(PLUGIN_TEMPLATES).map((t) => `my-${t}`).sort());
    } finally {
      opened.close();
    }
  });

  // The ui and point templates' clients are built at load once OK'd, and their parts mount from that module
  // (registry/tests/client-builds.test.ts).

  test("plugin.dev.add from the app raises a dev-folder card; the folder loads only on the user's yes", async () => {
    const home = temp("moss-b2-devcard-");
    const dev = join(temp("moss-b2-dev-"), "luna");
    mkdirSync(dev, { recursive: true });
    writeFileSync(join(dev, "moss.json"), manifest("luna"));
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 50 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, openCard: brokerCardOpener(broker) });
    const call = (name: string, params: unknown, ctx = APP) => m[name]!(params, ctx);
    const answer = async (card: Card, optionId: string) =>
      broker.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
    const listed = async () => ((await call("plugin.dev.list", {})) as { folders: { path: string }[] }).folders.length;
    try {
      const no = (await call("plugin.dev.add", { path: dev })) as { applied: boolean; card: string };
      expect(no.applied).toBe(false);
      const noCard = broker.cards().find((c) => c.id === no.card)!;
      expect(noCard).toMatchObject({ kind: "change", change: "dev-folder" });
      expect(await answer(noCard, "deny")).toBe("accepted");
      await Bun.sleep(20);
      expect(await listed()).toBe(0);
      const yes = (await call("plugin.dev.add", { path: dev })) as { applied: boolean; card: string };
      expect(await answer(broker.cards().find((c) => c.id === yes.card)!, "approve")).toBe("accepted");
      for (let i = 0; i < 50 && (await listed()) === 0; i++) await Bun.sleep(10);
      expect(await listed()).toBe(1);
      // A folder that isn't a plugin raises no card.
      expect(((await call("plugin.dev.add", { path: home }).catch((e: Error) => e.message)) as string)).toContain("has no moss.json");
    } finally {
      opened.close();
    }
  });

  test("plugin.confirmAdult with card (every part's call, F2) asks on a sealed card; only the user's yes declares their age", async () => {
    const home = temp("moss-b2-adultcard-");
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 50 });
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, openCard: brokerCardOpener(broker) });
    const call = (name: string, params: unknown, ctx = APP) => m[name]!(params, ctx);
    const answer = async (card: Card, optionId: string) =>
      broker.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
    const adult = async () => ((await call("plugin.list", {})) as { adultConfirmed: boolean }).adultConfirmed;
    try {
      const no = (await call("plugin.confirmAdult", { card: true })) as { applied: boolean; card: string };
      expect(no.applied).toBe(false);
      const noCard = broker.cards().find((c) => c.id === no.card)!;
      expect(noCard).toMatchObject({ kind: "change", change: "plugin-confirm-adult" });
      expect(await adult()).toBe(false);
      expect(await answer(noCard, "deny")).toBe("accepted");
      await Bun.sleep(20);
      expect(await adult()).toBe(false);
      const yes = (await call("plugin.confirmAdult", { card: true })) as { applied: boolean; card: string };
      expect(await answer(broker.cards().find((c) => c.id === yes.card)!, "approve")).toBe("accepted");
      for (let i = 0; i < 50 && !(await adult()); i++) await Bun.sleep(10);
      expect(await adult()).toBe(true);
    } finally {
      opened.close();
    }
  });

  test("a yes on a card that can't do what it asked says why for the card: a renew after the folder's 24 hours, a removal of a plugin already gone", async () => {
    const home = temp("moss-b2-cardnote-");
    const dev = join(temp("moss-b2-dev-"), "luna");
    mkdirSync(dev, { recursive: true });
    writeFileSync(join(dev, "moss.json"), manifest("luna"));
    const src = join(temp("moss-b2-src-"), "tarot");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "moss.json"), manifest("tarot"));
    let now = Date.now();
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 60_000, now: () => now });
    const notes: Record<string, unknown>[] = [];
    const logged: string[] = [];
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, openCard: brokerCardOpener(broker), emit: (e) => notes.push(e), log: (l) => logged.push(l) });
    const call = (name: string, params: unknown, ctx = APP) => m[name]!(params, ctx);
    const answer = async (id: string) => {
      const card = broker.cards().find((c) => c.id === id)!;
      return broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
    };
    const settled = async (n: number) => { for (let i = 0; i < 100 && notes.length < n; i++) await Bun.sleep(5); };
    try {
      await call("plugin.dev.add", { path: dev }, CLI);
      const path = ((await call("plugin.dev.list", {})) as { folders: { path: string }[] }).folders[0]!.path;
      const renew = (await call("plugin.dev.renew", { path, card: true })) as { applied: boolean; card: string };
      expect(renew.applied).toBe(false);
      // Its 24 hours end while the card waits.
      now += 25 * 60 * 60 * 1000;
      await opened.folders.expireDevFolders();
      expect(await answer(renew.card)).toBe("accepted");
      await settled(1);
      expect(notes).toEqual([{ type: "plugin_card_note", card: renew.card, change: "dev-folder", note: "This folder's 24 hours had already ended; add it again from Plugins › Add." }]);
      expect(logged.some((l) => l.includes("24 hours had already ended"))).toBe(true);
      expect(((await call("plugin.dev.list", {})) as { folders: unknown[] }).folders).toEqual([]);

      // A removal whose plugin went (by the terminal) while its card waited.
      await call("plugin.install", { source: { from: "folder", path: src } }, CLI);
      const rm = (await call("plugin.remove", { id: "tarot", card: true })) as { card: string };
      await call("plugin.remove", { id: "tarot" }, CLI);
      expect(await answer(rm.card)).toBe("accepted");
      await settled(2);
      expect(notes[1]).toEqual({ type: "plugin_card_note", card: rm.card, change: "plugin-remove", note: "It was already removed." });
    } finally {
      opened.close();
    }
  });

  test("before the registry opens, the lists are empty and anything else is refused while it opens", () => {
    expect(beforePluginsOpen("plugin.list")).toEqual({ plugins: [], adultConfirmed: false });
    expect(beforePluginsOpen("point.list")).toEqual({ points: [] });
    expect(() => beforePluginsOpen("plugin.setEnabled")).toThrow("still opening");
  });
});

describe("the methods served from the daemon's start", () => {
  test("plugin.review is one: the daemon registers a plugin method only if its name is in this list (-32601 otherwise)", async () => {
    const { PLUGIN_METHOD_NAMES } = await import("../registry-methods");
    expect(PLUGIN_METHOD_NAMES).toContain("plugin.review");
  });
});

describe("a part the person sets up by hand", () => {
  test("Turn on is refused while something it needs is missing, naming it, and works once it is filled in", async () => {
    const home = temp("moss-by-hand-"), secrets = new MemorySecretStore(), bundled = temp("moss-by-hand-tree-");
    // MOSS's own two manifests as they are, in a tree with a version, as a release gives it one.
    mkdirSync(join(bundled, "moss"));
    writeFileSync(join(bundled, "moss", "moss.json"), manifest("moss"));
    for (const id of ["google", "github", "canva", "google-cloud", "meta", "render"]) cpSync(join(import.meta.dir, "../../../../../plugins/moss/plugins", id), join(bundled, "moss", "plugins", id), { recursive: true, filter: (src) => !src.includes("node_modules") });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [bundled] });
    try {
      await opened.folders.scan();
      const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, secrets });
      const turnOn = async (id: string) => { try { await m["plugin.setEnabled"]!({ id, enabled: true }, APP); return "on"; } catch (e) { return (e as Error).message; } };
      expect([await turnOn("moss/github"), opened.registry.get("moss/github")?.enabled]).toEqual(["Fill in Token first: the steps on GitHub's page say where it comes from.", false]);
      await secrets.set({ owner: { kind: "plugin", pluginId: "moss/github" }, name: "token" }, new Secret("dummy-token"));
      expect([await turnOn("moss/github"), opened.registry.get("moss/github")?.enabled]).toEqual(["on", true]);
      expect([await turnOn("moss/google"), opened.registry.get("moss/google")?.enabled]).toEqual(["Fill in App id first: the steps on Google's page say where it comes from.", false]);
      filePluginSettings(home).write("moss/google", { account: { appId: "own-app" }, device: {}, bot: {} });
      expect([await turnOn("moss/google"), opened.registry.get("moss/google")?.enabled]).toEqual(["on", true]);
      for (const [id, name, field] of [["canva", "Canva", "App id"], ["google-cloud", "Google Cloud", "App id"], ["meta", "Meta", "App id"], ["render", "Render", "Key"]] as const) expect(await turnOn(`moss/${id}`)).toBe(`Fill in ${field} first: the steps on ${name}'s page say where it comes from.`);
      // Meta's app has no secret: its id alone is enough.
      filePluginSettings(home).write("moss/meta", { account: { appId: "own-app" }, device: {}, bot: {} });
      await secrets.set({ owner: { kind: "plugin", pluginId: "moss/render" }, name: "key" }, new Secret("dummy-key"));
      expect([await turnOn("moss/meta"), await turnOn("moss/render")]).toEqual(["on", "on"]);
    } finally {
      opened.close();
    }
  }, 60_000);
});
