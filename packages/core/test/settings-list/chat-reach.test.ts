// Whatever a person can change by hand in Settings, MOSS's own agent can change when asked in a chat, or can say where the person does
// it. A control changes something in one of three ways: a setting of the engine's list (places.test.ts runs the tool over each), a call to
// the engine, or something a window or a phone keeps itself. Every call the pages' doors let through and every such window control says its way
// where it is declared (the protocol's chat-reach.ts), so nothing is listed here that a new control would add to: one without an answer fails in
// its own branch, and is given to MOSS's tools or to the by-hand list (by-hand.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import * as protocol from "@waifucave/moss-protocol";
import { PLACES } from "../../../../plugins/moss/plugins/settings/client/places";
import { SETTINGS_PATCH, TREE_CALLS } from "../../../../apps/desktop/src/main/ui/tree-calls";
import { SETTINGS_ACTIONS, settingsTools, type SettingsTools } from "../../src/settings-list/bot-tools";
import { BY_HAND } from "../../src/settings-list/by-hand";
import { ACTION_ASKS } from "../../src/settings-list/change-words";
import { underWish, withWish } from "../../src/approvals/wanted-by";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { brokerCardOpener } from "../../src/devices/rpc";
import { FakeClock } from "../../src/contracts/fakes/clock";

const ROOT = join(import.meta.dir, "../../../..");
/** What MOSS's page may ask of the engine ("press": a change). Taken by path, so the CI map knows the exact files this test stands on. */
const { SETTINGS_CALLS } = (await import(join(ROOT, "apps/moss/src/main/settings-calls.ts"))) as { SETTINGS_CALLS: Readonly<Record<string, string>> };
const { windowSettings, answerWindowSettings } = (await import(join(ROOT, "apps/moss/src/main/window-settings.ts"))) as {
  windowSettings(menu: Menu | undefined, icon: string): protocol.WindowSetting[];
  answerWindowSettings(own: WindowOwn, params: unknown): { settings: protocol.WindowSetting[] };
};
const { BRIDGE_CHAT } = (await import(join(ROOT, "apps/moss/src/shared/view.ts"))) as { BRIDGE_CHAT: Readonly<Record<string, protocol.ChatReach | "call" | "none">> };
/** The Settings page both apps draw: each control's callback, and the values its other controls write. */
const { PAGE_CHAT, PAGE_VALUES } = (await import(join(ROOT, "plugins/moss/plugins/settings/client/types.ts"))) as { PAGE_CHAT: Readonly<Record<string, protocol.ChatReach>>; PAGE_VALUES: Readonly<Record<string, string>> };
type Menu = { enabled: boolean; shortcut: string };
type WindowOwn = { menu(): Menu | undefined; setMenu(enabled: boolean, shortcut: string): void; icon(): string; setIcon(choice: string): void };
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** A call that only reads, by its name; the protocol's `chat: "reads"` says it of the others. */
const READS = /\.(list|get|status|state|catalog|search|summaries|records|recent|options|backends|logs|ui|displays|saved|mutes|settings|pluginSettings|choices|archived|conversation|history|pending|home|diff|outputs|context|connectors|read|permissions|index|icon)$/;

type Reach = protocol.ChatReach;
const methods = protocol.MOSS_METHODS;
/** How a chat does what a call does: the engine's own say it in the protocol, one the desktop answers itself in its table (tree-calls.ts). */
const wayOf = (call: string): Reach | "reads" | undefined => methods.get(call)?.chat ?? (Object.hasOwn(TREE_CALLS, call) ? TREE_CALLS[call]!.chat : undefined);
/** The engine's calls a source names. */
const named = (path: string): string[] => [...new Set([...read(path).matchAll(/"([a-z][A-Za-z]*(?:\.[A-Za-z]+)+)"/g)].map((m) => m[1]!))].filter((m) => methods.get(m)?.roles.some((r) => r === "app" || r === "remote"));
/** The changes that say no way (the doors' own lists say which calls change something; of a source's names, a read is told by its name or its own word). */
const unnamed = (calls: readonly string[]): string[] => calls.filter((m) => wayOf(m) === undefined || wayOf(m) === "reads");
const unknown = (calls: readonly string[]): string[] => calls.filter((m) => !READS.test(m) && wayOf(m) === undefined);

describe("every control in Settings, against MOSS's own tools", () => {
  test("each change the pages' doors let through has a way from a chat", () => {
    const moss = Object.keys(SETTINGS_CALLS).filter((m) => SETTINGS_CALLS[m] === "press");
    const code = Object.keys(TREE_CALLS).filter((m) => TREE_CALLS[m]!.disposition !== "read");
    expect(moss.length + code.length).toBeGreaterThan(40);
    expect([unnamed(moss), unnamed(code), unknown(named("apps/moss/src/main/engine.ts"))]).toEqual([[], [], []]);
  });

  test("each control the shared Settings page draws, by its callback or the value it writes, has one", () => {
    const props = /export interface SettingsModalProps \{([\s\S]*?)\n\}/.exec(read("plugins/moss/plugins/settings/client/types.ts"))![1]!;
    const callbacks = [...props.matchAll(/^ {2}(on[A-Z]\w*)\??:/gm)].map((m) => m[1]!).filter((m) => m !== "onChange");
    expect(callbacks.sort()).toEqual(Object.keys(PAGE_CHAT).sort());
    const written = new Set([...read("plugins/moss/plugins/settings/client/SettingsModal.tsx").matchAll(/onChange\("([\w.]+)"/g)].map((m) => m[1]!));
    expect([...written].sort()).toEqual(Object.keys(PAGE_VALUES).sort());
    // Each is a setting the list holds (places.test.ts runs the tool over the list) or the window's own.
    const ids = [...Object.values(PAGE_VALUES), ...Object.values(SETTINGS_PATCH).map((p) => p.setting), ...Object.values(PAGE_CHAT).flatMap((r) => ("setting" in r ? [r.setting] : []))];
    expect(ids.filter((id) => !id.startsWith("window.") && PLACES[id] === undefined)).toEqual([]);
  });

  test("each change the phones' Settings make has one too", () => {
    const ios = named("apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Models/HostSettings.swift");
    const android = named("apps/android/shared/src/main/kotlin/com/waifucave/moss/phone/model/HostSettings.kt");
    expect([ios.length > 15, android.length > 15]).toEqual([true, true]);
    expect([unknown(ios), unknown(android)]).toEqual([[], []]);
    // What a phone keeps itself is its own page, "This phone".
    const page = /listOf\(("Language", "Environments"[^)]*)\)/.exec(read("apps/android/shared/src/main/kotlin/com/waifucave/moss/phone/ui/SettingsScreen.kt"))![1]!;
    expect([...page.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(["Language", "Environments", "Add an environment", "Environment", "This phone", "Status", "Screen", "MOSS folder", "Unpair", "About", "Version", "Built"]);
    expect(BY_HAND.phone.where).toContain("On the phone");
  });

  test("each member of MOSS's window bridge is known: a new control names its way here", () => {
    const bridge = /export interface MossBridge \{([\s\S]*?)\n\}/.exec(read("apps/moss/src/shared/view.ts"))![1]!;
    const members = [...bridge.matchAll(/^ {2}([a-zA-Z]+)\??[(:]/gm)].map((m) => m[1]!);
    expect(members.length).toBeGreaterThan(80);
    expect(members.sort()).toEqual(Object.keys(BRIDGE_CHAT).sort());
    const own = windowSettings({ enabled: true, shortcut: "Command+Option+Shift+M" }, "auto");
    expect(own.map((w) => [w.id, w.value])).toEqual([["window.menuBar", true], ["window.menuBarShortcut", "M"], ["window.appIcon", "auto"]]);
  });

  test("a plugin's own page of Settings changes its fields, which are in the list; only the avatar's own models are more", () => {
    const folder = join(ROOT, "plugins/moss/plugins");
    const calls = readdirSync(folder).flatMap((name) => {
      let manifest = "";
      try { manifest = readFileSync(join(folder, name, "moss.json"), "utf8"); } catch { return []; }
      if (!/"(settings\.section|bot\.editor\.section)"/.test(manifest) || name === "settings") return [];
      return readdirSync(join(folder, name, "client")).filter((f) => /^(settings|section)\.tsx$/.test(f)).flatMap((f) =>
        [...readFileSync(join(folder, name, "client", f), "utf8").matchAll(/host\.call<.*?>\("(\w+)"/g)].map((m) => `${name}: ${m[1]}`));
    });
    // The voice page asks who can listen and speak now; what the person picks there are its fields `listener`, `language`, `speaker` and `conversation`. The one about a
    // key goes with his entering it on the keys' page: the pick it ends in is `listener`, and the key itself is asked for with the Secrets tool.
    const asks = ["voice: languageChoices", "voice: listeners", "voice: pickWithKey", "voice: speakers", "voice: talkers"];
    expect(calls.filter((c) => asks.includes(c)).sort()).toEqual(asks);
    expect(calls.filter((c) => !asks.includes(c)).sort()).toEqual(["character: importModel", "character: removeModel"]);
    expect(BY_HAND.avatarModel.where).toContain("Avatar");
  });

  test("each field of a bot and of a routine a person edits is one the tools take", async () => {
    const fields = (name: string): string[] => [...new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(read("apps/moss/src/shared/view.ts"))![1]!.matchAll(/^ {2}(\w+)\?:/gm)].map((m) => m[1]!);
    const { act, calls } = chat();
    const values: Record<string, unknown> = { name: "Pip", model: null, effort: null, visualAnswers: false, ownWork: false, face: { material: "glow" } };
    const elsewhere: Record<string, Reach> = { instructions: { tool: "EditBot" } };
    for (const f of fields("BotEdit")) {
      if (elsewhere[f] !== undefined) continue;
      expect([f, (await act("bot.edit", { id: "pip", patch: { [f]: values[f] } })).isError]).toEqual([f, false]);
    }
    expect(calls.length).toBe(Object.keys(values).length);
    // And one tool takes them all, instructions included.
    expect(fields("BotEdit").filter((f) => !(f in protocol.EditBotInput.shape))).toEqual([]);
    // (A routine's `model`, `effort` and `offline` are taken from an app from before 2026-12-27 alone, and passed over.)
    expect([...fields("RoutineEdit"), "model", "effort", "offline"].sort()).toEqual(Object.keys((protocol.SESSIONS_METHODS.routineEdit.params as unknown as { shape: { patch: { shape: object } } }).shape.patch.shape).sort());
  });

  test("every way named is there, and every by-hand line says where and why", () => {
    const ways: [string, Reach][] = [
      ...[...new Set([...methods.keys(), ...Object.keys(TREE_CALLS)])].map((m) => [m, wayOf(m)] as const), ...Object.entries(PAGE_CHAT), ...Object.entries(BRIDGE_CHAT),
    ].flatMap(([k, r]) => (typeof r === "object" ? [[k, r] as [string, Reach]] : []));
    expect(ways.length).toBeGreaterThan(130);
    for (const [call, r] of ways) {
      if ("action" in r) expect([call, r.action in SETTINGS_ACTIONS]).toEqual([call, true]);
      if ("hand" in r) expect([call, r.hand in BY_HAND]).toEqual([call, true]);
      if ("not" in r) expect(r.not).toMatch(/^[A-Z].{8,}\.$/);
    }
    for (const h of Object.values(BY_HAND)) expect([h.where.length > 5, /^[A-Z].{15,}\.$/.test(h.why)]).toEqual([true, true]);
    const used = new Set(ways.flatMap(([, r]) => ("hand" in r ? [r.hand] : [])));
    // The rest are named by the rows above: the avatar's page, the phone's own.
    expect(Object.keys(BY_HAND).filter((k) => !used.has(k as keyof typeof BY_HAND)).sort()).toEqual(["avatarModel", "phone", "phoneAlerts"]);
  });
});

/** MOSS's tools over an engine that answers every call. */
function chat(over: Partial<SettingsTools> = {}, answer: (method: string) => unknown = () => ({ ok: true })) {
  const calls: { method: string; params: unknown }[] = [];
  const changed: string[] = [];
  let menu = { enabled: true, shortcut: "Command+Option+Shift+M" };
  let icon = "auto";
  let terminal = false;
  const cards: unknown[] = [];
  const list = async () => [{ computer: "Studio", self: true, online: true, device: "a".repeat(32), entries: [] }] as never;
  const defs = settingsTools({
    home: "/nowhere", bot: "alpha", session: "s_alpha", origin: () => "user", granted: () => true, list: { list, choices: async () => [], set: async () => { throw new Error("no entries"); } },
    routines: () => undefined, step: async () => ({ ok: true }), request: async (r) => { cards.push(r); return false; }, changed: (w) => { changed.push(w); },
    dispatch: async (method, params) => { calls.push({ method, params }); return answer(method); },
    terminal: { get: async () => ({ on: terminal }), set: async (on) => { terminal = on; return { on }; } },
    // The real answer of MOSS's window, over a menu bar and an icon of the test's.
    window: async (set) => answerWindowSettings({ menu: () => menu, setMenu: (enabled, shortcut) => { menu = { enabled, shortcut }; }, icon: () => icon, setIcon: (c) => { icon = c; } }, set ? { set } : {}).settings,
    ...over,
  });
  const call = (name: string, input: unknown) => defs.find((d) => d.name === name)!.run(input);
  return { calls, cards, changed, call, act: (action: string, params = {}) => call("SettingsAction", { action, params }) };
}

describe("what the chat could not do before", () => {
  test("at automatic a routine and note go directly, at ask-risky only the bot's own routine does", async () => {
    for (const level of ["automatic", "ask-risky"] as const) {
      const removed: string[] = [];
      const { act, cards } = chat({
        level: () => level,
        routines: () => ({
          read: (id: string) => ({ routine: { id, name: "Morning", bot: "alpha" } }),
          file: (id: string) => ({ byItself: id === "r_own" }),
          remove: async (id: string) => { removed.push(id); },
        }) as never,
        texts: { set: async () => { removed.push("note"); } } as never,
      });
      for (const id of ["r_own", "r_morning"]) await act("routine.remove", { id, bot: "alpha" });
      await act("coding.set", { project: "/work", note: "garden.md", text: null });
      expect(removed).toEqual(level === "automatic" ? ["r_own", "r_morning", "note"] : ["r_own"]);
      expect(cards).toHaveLength(level === "automatic" ? 0 : 2);
    }
  });
  test("deleting a routine with its runs or a coding note asks once in every turn", async () => {
    for (const origin of ["user", "routine"] as const) {
      let allowed = false;
      const removed: string[] = [], shown: unknown[] = [];
      const { act } = chat({
        origin: () => origin,
        routines: () => ({ file: () => undefined, read: () => ({ routine: { id: "r_morning", name: "Morning", bot: "alpha" } }), remove: async () => { removed.push("routine"); } }) as never,
        texts: { set: async () => { removed.push("note"); } } as never,
        request: async r => { shown.push(r); return allowed; },
      });
      const both = async () => {
        await act("routine.remove", { id: "r_morning", bot: "alpha" });
        await act("coding.set", { project: "/work", note: "garden.md", text: null });
      };
      await both();
      expect(removed).toEqual([]);
      expect(shown).toHaveLength(2);
      expect(JSON.stringify(shown[0])).toContain("Morning");
      expect(JSON.stringify(shown[1])).toContain("garden.md");
      allowed = true;
      await both();
      expect(shown).toHaveLength(4);
      expect(removed).toEqual(["routine", "note"]);
    }
  });
  test("the menu bar's bot, its shortcut and the app icon are found, set and set back like any setting", async () => {
    const { call, changed } = chat();
    expect((await call("SettingsSearch", { query: "menu bar" })).text).toContain("window.menuBar");
    for (const [id, next, before] of [["window.menuBar", false, true], ["window.menuBarShortcut", "K", "M"], ["window.appIcon", "3", "auto"]] as const) {
      const r = await call("SettingsSet", { id, value: next });
      expect([id, r.isError, r.text.includes(`to ${JSON.stringify(before)}`)]).toEqual([id, false, true]);
      expect(JSON.parse((await call("SettingsGet", { id })).text).value).toBe(next);
      await call("SettingsSet", { id, value: before });
      expect(JSON.parse((await call("SettingsGet", { id })).text).value).toBe(before);
    }
    expect(changed).toEqual(Array(6).fill("neighbours"));
    expect((await call("SettingsSet", { id: "window.appIcon", value: "9" })).isError).toBe(true);
    expect((await chat({ window: async () => undefined }).call("SettingsSet", { id: "window.menuBar", value: true })).text).toContain("open MOSS");
  });

  test("a relay server of one's own, the terminal's switch, which plugin fills a place, an index and a pin change with no card, and Settings hears of it", async () => {
    const { act, calls, cards, changed } = chat();
    for (const [action, params] of [
      ["device.relay.set", { mode: "custom", url: "https://relay.example.com" }], ["cli.path.set", { on: true }],
      ["point.active.set", { point: "island.line", entry: { pluginId: "moss/island", entryId: "line" } }],
      ["plugin.index.add", { url: "https://plugins.example.com/index.json" }], ["plugin.pin", { id: "weather", pinned: true }], ["plugin.restart", { id: "weather" }],
      ["plugin.grant.remove", { pluginId: "weather", token: "grant:1" }], ["routine.runNow", { id: "r_1" }], ["signins.renewHere", { id: "plugin:x" }],
    ] as const) expect([action, (await act(action, params)).isError]).toEqual([action, false]);
    expect(calls.map((c) => c.method)).toEqual(["device.relay.set", "point.active.set", "plugin.index.add", "plugin.pin", "plugin.restart", "plugin.grant.remove", "routine.runNow", "signins.renewHere"]);
    expect(changed.length).toBe(7);
    expect(cards).toHaveLength(0);
    expect(JSON.parse((await act("cli.path.get")).text).result).toEqual({ on: true });
  });

  test("what the engine asks about at the pages it asks about here: its one card, never one more", async () => {
    const { act, calls, cards } = chat({}, () => ({ applied: false, card: "card_0a1b2c3d" }));
    for (const [action, params, sent] of [
      ["account.delete", {}, {}], ["plugin.remove", { id: "weather", deleteData: true }, { id: "weather", deleteData: true, card: true }],
      ["plugin.index.remove", { url: "https://plugins.example.com/index.json" }, { url: "https://plugins.example.com/index.json", card: true }],
      ["plugin.dev.renew", { path: "/dev/weather" }, { path: "/dev/weather", card: true }], ["plugin.confirmAdult", {}, { card: true }],
    ] as const) {
      expect((await act(action, params)).text).toContain("person's card");
      expect(calls.at(-1)).toEqual({ method: action, params: sent });
    }
    await act("plugin.update", { id: "weather" });
    expect(calls.at(-1)).toEqual({ method: "plugin.update", params: { id: "weather", card: true } });
    await act("plugin.update");
    expect(calls.at(-1)).toEqual({ method: "plugin.update", params: { list: true } });
    expect(cards).toHaveLength(0);
  });

  test("a field the action doesn't have is refused, and neither making a bot nor editing one gives it these tools", async () => {
    const { act, calls } = chat();
    expect((await act("plugin.pin", { id: "weather", pinned: true, everywhere: true })).isError).toBe(true);
    expect((await act("plugin.setEnabled", { id: "weather", enabled: true, bots: "all" })).isError).toBe(true);
    expect((await act("bot.edit", { id: "pip", patch: { manageSettings: true } })).text).toContain("No other bot can be given that");
    expect((await act("account.delete", { confirm: true })).isError).toBe(true);
    expect(Object.keys((protocol.BOTS_METHODS.botCreate.params as unknown as { shape: object }).shape)).not.toContain("manageSettings");
    expect(calls).toEqual([]);
  });

  test("what only the person can do is said with its place", async () => {
    const { call, act } = chat();
    const found = async (query: string) => (JSON.parse((await call("SettingsSearch", { query })).text) as { byHand?: { where: string }[] }).byHand?.map((h) => h.where);
    expect(await found("sign in")).toEqual([BY_HAND.accountSignIn.where]);
    expect(await found("code another device")).toEqual([BY_HAND.pairJoin.where]);
    expect(await found("screen viewing")).toEqual([BY_HAND.screenPermission.where]);
    expect((await act("plugin.install", { source: { from: "folder", path: "/x" } })).text).toContain(BY_HAND.pluginFromFile.where);
  });
});

describe("who started the turn", () => {
  const starts = [
    ["bot", { from: "bot", bot: "luna", session: "s_luna", text: "" }, "The bot luna"], ["agent", { from: "agent", agent: "a_1", text: "" }, "The agent a_1"],
    ["task-notification", { from: "task-notification", agent: "a_1", backend: "codex", stopReason: "end_turn", text: "", transcript: "" }, "The report of codex"],
    ["routine", { from: "routine", routine: "r_1", name: "Morning", sideThread: "s_2", text: "" }, "The routine Morning"], ["plugin", { from: "plugin", pluginId: "weather", text: "" }, "The plugin weather"],
  ] as const;
  type Shown = { fields: Record<"detail" | "reason", { rows: { label: string; value: string }[] } | undefined> };
  const rows = (card: unknown) => Object.fromEntries([...((card as Shown).fields.detail?.rows ?? []), ...((card as Shown).fields.reason?.rows ?? [])].map((r) => [r.label, r.value]));

  test("in the person's own turn an ordinary change is made with no card; in any other it waits for one card that says what and who", async () => {
    const mine = chat();
    expect((await mine.act("plugin.pin", { id: "weather", pinned: true })).isError).toBe(false);
    expect((await mine.call("SettingsSet", { id: "window.menuBar", value: false })).isError).toBe(false);
    expect(mine.cards).toHaveLength(0);
    for (const [origin, input, who] of starts) {
      let yes = false;
      const cards: unknown[] = [];
      const t = chat({ origin: () => origin, started: () => input as never, request: async (r) => { cards.push(r); return yes; } });
      expect([origin, (await t.act("plugin.pin", { id: "weather", pinned: true })).isError, (await t.act("cli.path.set", { on: true })).isError]).toEqual([origin, true, true]);
      expect((await t.call("SettingsSet", { id: "window.menuBar", value: false })).isError).toBe(true);
      expect([origin, t.calls.filter((c) => !c.method.endsWith(".list"))]).toEqual([origin, []]);
      expect(cards.map((c) => rows(c)["Wanted by"])).toEqual([who, who, who]);
      yes = true;
      expect((await t.act("plugin.pin", { id: "weather", pinned: true })).isError).toBe(false);
      expect(t.calls.filter((c) => !c.method.endsWith(".list"))).toEqual([{ method: "plugin.pin", params: { id: "weather", pinned: true } }]);
      expect(cards).toHaveLength(4);
    }
  });

  test("the card is in plain words: what would change, under the name the person knows it by, and who wanted it", async () => {
    const card = async (action: string, params: object, answers: Record<string, unknown> = {}) => {
      const t = chat({ origin: () => "bot", started: () => ({ from: "bot", bot: "luna", session: "s_luna", text: "" }), nameOf: (kind, id) => (kind === "bot" && id === "luna" ? "Luna" : undefined) }, (method) => answers[method] ?? { ok: true });
      expect((await t.act(action, params)).isError).toBe(true);
      expect(t.cards).toHaveLength(1);
      return [(t.cards[0] as { fields: { title: { text: string } } }).fields.title.text, rows(t.cards[0])];
    };
    const by = { "Wanted by": "The bot Luna" };
    expect(await card("plugin.pin", { id: "acme/weather", pinned: true }, { "plugin.list": { plugins: [{ id: "acme/weather", name: "Weather" }] } }))
      .toEqual(["Stop updating this plugin?", { Plugin: "Weather", ID: "acme/weather", ...by }]);
    expect(await card("bot.edit", { id: "pip", patch: { name: "Juniper", visualAnswers: false, face: { color: "mint" } } }, { "bot.records": { bots: [{ id: "pip", name: "Pip" }] } }))
      .toEqual(["Change this bot?", { Bot: "Pip", ID: "pip", "New name": "Juniper", "Visual answers": "Off", Color: "mint", ...by }]);
    expect(await card("device.relay.set", { mode: "custom", url: "https://relay.example.com" })).toEqual(["Change the relay your devices use?", { Relay: "Your own server", Address: "https://relay.example.com", ...by }]);
    // One that has a card of ours in any turn has one here too, not two.
    expect(await card("tool.setPermission", { server: "files", permission: "allow" }, { "tool.permissions": { plugins: [{ pluginId: "files", server: "files", name: "Files", tools: [{ name: "Look", permission: "ask" }] }] } }))
      .toEqual(["Always allow these tools?", { Plugin: "Files", Tools: "Look", Now: "Ask", To: "Always allow", ...by }]);
    expect(await card("reads.remove", { rule: "Read(~/Private/**)" })).toEqual(["Remove this read restriction?", { Rule: "Read(~/Private/**)", ...by }]);
  });

  test("every action says who asks: none when it reads, the engine, or a question of ours; one the engine would make with no card of its own waits for ours", async () => {
    expect(Object.keys(ACTION_ASKS).sort()).toEqual(Object.keys(SETTINGS_ACTIONS).sort());
    const read = Object.entries(ACTION_ASKS).filter(([, asks]) => asks === "reads").map(([a]) => a);
    expect(read.filter((a) => !/\.(list|get|records|order|search|permissions|mutes)$/.test(a))).toEqual([]);
    const other = (answers: Record<string, unknown>) => chat({ origin: () => "bot", started: () => ({ from: "bot", bot: "luna", session: "s_luna", text: "" }) }, (method) => answers[method] ?? { applied: true });
    const made = (t: ReturnType<typeof chat>) => t.calls.map((c) => c.method).filter((m) => m === "plugin.settings.set" || m === "plugin.index.remove");
    const url = "https://plugins.example.com/index.json";
    // Nothing came from this index, and this field feeds no host: the engine makes both at once.
    const plain = other({ "plugin.list": { plugins: [{ id: "a", source: "index" }] }, "plugin.get": { plugin: { id: "a", provenance: {} } }, "plugin.settings.get": { settings: [{ key: "lines" }] } });
    expect([(await plain.act("plugin.index.remove", { url })).isError, (await plain.act("plugin.field", { id: "a", field: "lines", value: 3 })).isError]).toEqual([true, true]);
    expect([plain.cards.length, made(plain)]).toEqual([2, []]);
    // Here it asks itself.
    const own = other({ "plugin.list": { plugins: [{ id: "a", source: "index" }] }, "plugin.get": { plugin: { id: "a", provenance: { index: { url } } } }, "plugin.settings.get": { settings: [{ key: "host", asks: true }] }, "plugin.index.remove": { applied: false, card: "card_1" }, "plugin.settings.set": { applied: false, card: "card_2" } });
    expect([(await own.act("plugin.index.remove", { url })).isError, (await own.act("plugin.field", { id: "a", field: "host", value: "x" })).isError]).toEqual([false, false]);
    expect([own.cards.length, made(own)]).toEqual([0, ["plugin.index.remove", "plugin.settings.set"]]);
  });

  test("the row is the card's reason, which every screen shows at first look; a card with a reason keeps it and gets the row beside its others", () => {
    const text = { type: "text", text: "?" } as const, list = { type: "list", items: ["One"] } as const;
    const by = { type: "rows", rows: [{ label: "Wanted by", value: "The bot Luna", name: true }] };
    const wish = (fields: object, kind = "change") => underWish("The bot Luna", () => withWish({ kind, origin: "user", computers: [], effect: "other", fields } as never)).fields as Record<string, unknown>;
    expect(wish({ title: text, detail: list })).toEqual({ title: text, detail: list, reason: by });
    expect(wish({ title: text, what: list, source: text }, "plugin-ok")).toEqual({ title: text, what: list, source: text, reason: by });
    expect(wish({ title: text, reason: text, detail: list })).toEqual({ title: text, reason: text, detail: list, source: by });
    expect(wish({ title: text, reason: by })).toEqual({ title: text, reason: by });
    expect(wish({ title: text }, "tool")).toEqual({ title: text });
  });

  test("a plugin nobody said yes to yet is switched on by its own OK card alone, which says who wanted it; one that ran before waits for ours", async () => {
    const t = (state: string) => chat({ origin: () => "bot", started: () => ({ from: "bot", bot: "luna", session: "s_luna", text: "" }) }, (method) => (method === "plugin.list" ? { plugins: [{ id: "a", state }] } : { applied: false, card: "card_ok" }));
    const never = t("found"), before = t("off");
    expect((await never.act("plugin.setEnabled", { id: "a", enabled: true })).text).toContain("person's card");
    expect([never.cards.length, never.calls.some((c) => c.method === "plugin.setEnabled")]).toEqual([0, true]);
    await before.act("plugin.setEnabled", { id: "a", enabled: true });
    expect([before.cards.length, before.calls.some((c) => c.method === "plugin.setEnabled")]).toEqual([1, false]);
  });

  test("reading asks nothing, and what the engine asks about itself gets no second card: its own says who wanted it", async () => {
    const asked: unknown[] = [];
    const broker = new MossApprovalBroker({ clock: new FakeClock() });
    broker.watch((e) => { if (e.type === "requested") asked.push(e.card); });
    const t = chat({
      origin: () => "bot", started: () => ({ from: "bot", bot: "luna", session: "s_luna", text: "" }),
      dispatch: async (method) => {
        if (method === "plugin.list") return { plugins: [] };
        const opened = await brokerCardOpener(broker)({ kind: "change", origin: "user", computers: [], effect: "other", change: "account-delete", fields: { title: { type: "text", text: "Delete your MOSS account?" }, detail: { type: "rows", rows: [{ label: "What", value: "All of it" }] } } } as never);
        return { applied: false, card: opened.card };
      },
    });
    await t.act("plugin.list");
    expect((await t.act("account.delete")).text).toContain("person's card");
    expect(t.cards).toHaveLength(0);
    expect(asked.map(rows)).toEqual([{ What: "All of it", "Wanted by": "The bot luna" }]);
    broker.close();
  });

  test("Agents at once is set in the person's own turn alone", async () => {
    const entry = { id: "bots.agentsPerBot", section: "levels", title: "Agents at once", kind: "number", value: 6, min: 1, max: 20, change: "yes", apps: ["moss"], belongs: "computer" };
    const set: unknown[] = [];
    const list = { list: async () => [{ computer: "Studio", self: true, online: true, device: "a".repeat(32), entries: [entry] }], choices: async () => [], set: async (_w: unknown, p: { value: unknown }) => { set.push(p.value); return { applied: true, entry: { ...entry, value: p.value } }; } } as never;
    expect((await chat({ list }).call("SettingsSet", { id: entry.id, value: 10 })).isError).toBe(false);
    const other = chat({ list, origin: () => "agent", started: () => ({ from: "agent", agent: "a_1", text: "" }) });
    expect((await other.call("SettingsSet", { id: entry.id, value: 20 })).text).toBe("No change made. Agents at once changes only when the person asks for it in a message of their own.");
    expect([set, other.cards.length]).toEqual([[10], 0]);
  });

  test("asked whether another bot may change settings, MOSS finds the plain answer", async () => {
    expect((JSON.parse((await chat().call("SettingsSearch", { query: "another bot settings" })).text) as { note?: string }).note).toBe("Among bots, only MOSS changes settings and uses saved secrets. No other bot can be given that access. Coding sessions can change some settings.");
  });
});
