// The apps OpenSky asked about, in the one settings list: rows only once the person answered a card, each with its three answers,
// changed at once here and from another environment, their icons through their own call, and a bot's change that always asks.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addressAllowed, policyFor } from "../../src/browser/network";
import { LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON, type AppAccessAnswer, type BotRecordView } from "@waifucave/moss-protocol";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { isOpenskyRow } from "../../src/approvals/opensky-rows";
import { settingsTools } from "../../src/settings-list/bot-tools";
import { PROXY_ADDRESS, PROXY_SIGN_IN, RELAY_ADDRESS, type BrowserProxyRow, type SettingsSources } from "../../src/settings-list/entries";
import { SettingsList } from "../../src/settings-list/service";
import { Settings, attachedPointerFrom, DEVICE_LOCAL_SETTINGS_KEYS, SYNCED_SETTINGS_KEYS } from "../../src/settings";

const SELF = "a".repeat(32), BETA = "b".repeat(32);
type Row = { row: string; name: string; answer: AppAccessAnswer; at: number; help?: string };

function world(rows: Row[], o: { betaOnline?: boolean; betaFeatures?: string[]; os?: "macos" | "windows"; more?: Partial<SettingsSources> } = {}) {
  const requests: [string, unknown][] = [];
  const sources: SettingsSources = {
    self: () => ({ name: "Studio", device: SELF, os: o.os ?? "macos", level: "ask-risky" }), mainName: () => "Studio",
    call: async () => ({}), setLevel: async () => {}, attach: () => undefined, setAttach: async () => {}, pluginsWithSettings: () => [], storedKeys: async () => [], botsHere: async () => [],
    apps: () => rows, setApp: (row, answer) => { rows.find((r) => r.row === row)!.answer = answer; }, appIcon: (row) => (row === "opensky:com.apple.TextEdit" ? "aWNvbg==" : null), ...o.more,
  };
  const events: string[][] = [];
  const list = new SettingsList({
    sources, computers: () => [{ name: "Studio", device: SELF, self: true, online: true }, { name: "Beta", device: BETA, self: false, online: o.betaOnline ?? true }],
    peerFeatures: () => o.betaFeatures ?? [LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON],
    request: async (_device, method, params) => { requests.push([method, params]); return { png: "YmV0YQ==" }; },
    store: { read: () => ({}), write: () => {} }, emit: (e) => events.push(e.ids), now: () => 1,
  });
  const app = { kind: "app" } as const;
  const shown = async () => (await list.list(app, "Studio"))[0]!.entries.filter((e) => e.section === "opensky");
  return { list, app, shown, requests, events };
}
const rows = (): Row[] => [
  { row: "opensky:foreground", name: "Your mouse and keyboard", answer: "ask", at: 0 }, { row: "opensky:browser-extension", name: "Your own browser", answer: "refuse", at: 2 },
  { row: "opensky:com.apple.TextEdit", name: "TextEdit", answer: "always", at: 1 },
];

describe("the apps in the settings list", () => {
  test("nothing before the first answer; then the rows in their order, each with its three answers, for both apps and this environment", async () => {
    expect(await world([]).shown()).toEqual([]);
    const shown = await world(rows()).shown();
    expect(shown.map((e) => [e.id, e.title, e.value])).toEqual([
      ["opensky:foreground", "Your mouse and keyboard", "ask"], ["opensky:browser-extension", "Your own browser", "refuse"], ["opensky:com.apple.TextEdit", "TextEdit", "always"],
    ]);
    expect(shown[0]).toMatchObject({ kind: "choice", belongs: "computer", change: "yes", apps: ["moss", "moss-code"], choices: [{ value: "always", title: "Always allow" }, { value: "ask", title: "Ask" }, { value: "refuse", title: "Refuse" }] });
  });

  test("the small window is one switch there, and none where no agent can use the screen", async () => {
    let on = true;
    const w = world([], { more: { smallWindow: () => on, setSmallWindow: async (value) => { on = value; } } });
    expect((await w.shown()).map((e) => [e.id, e.kind, e.value, e.change])).toEqual([["computer.smallWindow", "toggle", true, "yes"]]);
    await w.list.set({ kind: "app" } as never, { computer: "Studio", id: "computer.smallWindow", value: false });
    expect([on, (await w.shown())[0]!.value]).toEqual([false, false]);
    expect(await world([], { more: { smallWindow: () => undefined, setSmallWindow: async () => {} } }).shown()).toEqual([]);
  });

  test("a pointer in attached apps is on by default and stays on this environment", async () => {
    let settings = Settings.parse({ schemaVersion: 3 });
    expect(attachedPointerFrom(settings)).toBe(true);
    expect(DEVICE_LOCAL_SETTINGS_KEYS).toContain("attachedPointer");
    expect(SYNCED_SETTINGS_KEYS as readonly string[]).not.toContain("attachedPointer");
    const id = "computer.attachedPointer";
    const w = world(rows(), { more: {
      smallWindow: () => true, setSmallWindow: async () => {},
      attachedPointer: () => attachedPointerFrom(settings),
      setAttachedPointer: async (on) => { settings = Settings.parse({ ...settings, attachedPointer: on }); },
    } });
    const [small, pointer, mouse] = await w.shown();
    expect([small!.id, pointer!.id, mouse!.id]).toEqual(["computer.smallWindow", id, "opensky:foreground"]);
    expect(pointer).toMatchObject({ title: "Show a pointer in attached apps", apps: ["moss", "moss-code"], kind: "toggle", belongs: "computer", value: true, change: "yes" });
    await w.list.set({ kind: "phone", device: BETA }, { computer: "Studio", id, value: false });
    expect(attachedPointerFrom(settings)).toBe(false);
    expect((await w.shown())[0]!.value).toBe(true);
    const tools = settingsTools({
      list: w.list, bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined,
      step: async () => ({}), dispatch: async () => ({}), request: async () => { throw new Error("No card for a display preference"); },
    });
    const get = tools.find((t) => t.name === "SettingsGet")!;
    expect(JSON.parse((await get.run({ id })).text).value).toBe(false);
    expect((await tools.find((t) => t.name === "SettingsSet")!.run({ id, value: true })).isError).toBe(false);
    expect(JSON.parse((await get.run({ id })).text).value).toBe(true);
    expect(w.events.flat().filter((key) => key === id).length).toBeGreaterThanOrEqual(2);
    expect(await world([], { more: { attachedPointer: () => undefined, setAttachedPointer: async () => {} } }).shown()).toEqual([]);
  });

  test("connecting their browser is one switch there, from any device; once on, a line says what is left or that it is connected", async () => {
    const own = { name: "Chrome", extension: "OpenSky for Chrome", on: false, connected: false };
    const set: boolean[] = [];
    const w = world([], { more: { ownBrowser: async () => own, setOwnBrowser: async (on) => { set.push(on); own.on = on; } } });
    expect((await w.shown()).map((e) => [e.id, e.title, e.kind, e.value, e.change])).toEqual([["opensky:connect", "Connect Chrome", "toggle", false, "yes"]]);
    await w.list.set({ kind: "phone", device: BETA } as never, { computer: "Studio", id: "opensky:connect", value: true });
    expect(set).toEqual([true]);
    expect((await w.shown())[1]).toMatchObject({ title: "OpenSky for Chrome", kind: "state", value: "Waiting: add it in Chrome on Studio" });
    const review = { ...own, review: true };
    const reviewed = await world([], { more: { ownBrowser: async () => review, setOwnBrowser: async () => {} } }).shown();
    expect([reviewed[0]!.help, reviewed[1]!.value]).toEqual([expect.stringContaining("is being reviewed"), "The extension is being reviewed"]);
    own.connected = true;
    expect((await w.shown())[1]!.value).toBe("Connected");
    expect(await world([], { more: { ownBrowser: async () => undefined, setOwnBrowser: async () => {} } }).shown()).toEqual([]);
  });

  test("OpenSky's own rows, which are no app, are the ones its logo is answered for; an app's row and the mouse and keyboard aren't", async () => {
    const w = world([{ row: "opensky:com.apple.TextEdit", name: "TextEdit", answer: "always", at: 1 }], { more: {
      ownBrowser: async () => ({ name: "Chrome", extension: "OpenSky for Chrome", on: true, connected: true }), setOwnBrowser: async () => {}, whileLocked: () => true, setWhileLocked: async () => {}, unlockKept: () => true, forgetUnlock: async () => {}, unlockWho: () => [{ holder: "bot:alpha", name: "Alpha" }], takeUnlock: async () => {},
    } });
    expect((await w.shown()).filter((e) => isOpenskyRow(e.id)).map((e) => e.title)).toEqual(["Connect Chrome", "OpenSky for Chrome", "See apps while this Mac is locked", "May unlock this Mac", "Password to unlock this Mac"]);
    expect(["opensky:com.apple.TextEdit", "opensky:foreground", "opensky:browser-extension", "opensky:unlock-screen", "computer.smallWindow"].filter(isOpenskyRow)).toEqual([]);
  });

  test("seeing apps while this Mac is locked is one switch there, on until turned off; where it doesn't work there is none", async () => {
    let on = true;
    const w = world([], { more: { whileLocked: () => on, setWhileLocked: async (v) => { on = v; } } });
    expect((await w.shown()).map((e) => [e.id, e.title, e.kind, e.value, e.belongs])).toEqual([["opensky:locked", "See apps while this Mac is locked", "toggle", true, "computer"]]);
    await w.list.set(w.app, { computer: "Studio", id: "opensky:locked", value: false });
    expect([on, (await w.shown())[0]!.value]).toEqual([false, false]);
    expect(await world([], { more: { whileLocked: () => undefined, setWhileLocked: async () => {} } }).shown()).toEqual([]);
  });

  test("who may unlock this Mac without a card is one row: it lists them, each can be taken away, and nothing in it gives it to anybody", async () => {
    const who = [{ holder: "bot:alpha", name: "Alpha" }, { holder: "session:s_code", name: "Notes" }], taken: string[] = [];
    const w = world([], { more: { unlockWho: () => who, takeUnlock: async (h) => { taken.push(h); who.splice(who.findIndex((x) => x.holder === h), 1); } } });
    const [row] = await w.shown();
    expect([row!.id, row!.title, row!.kind, row!.value, row!.belongs]).toEqual(["opensky:unlock.who", "May unlock this Mac", "choice", "who", "computer"]);
    expect(row!.choices).toEqual([{ value: "who", title: "Alpha, Notes" }, { value: "bot:alpha", title: "Remove Alpha" }, { value: "session:s_code", title: "Remove Notes" }]);
    for (const value of ["always", "bot:beta", true]) await expect((async () => w.list.set(w.app, { computer: "Studio", id: "opensky:unlock.who", value }))()).rejects.toThrow();
    await w.list.set(w.app, { computer: "Studio", id: "opensky:unlock.who", value: "bot:alpha" });
    expect([taken, (await w.shown())[0]!.choices!.map((c) => c.title)]).toEqual([["bot:alpha"], ["Notes", "Remove Notes"]]);
    await w.list.set(w.app, { computer: "Studio", id: "opensky:unlock.who", value: "session:s_code" });
    expect(await w.shown()).toEqual([]);
    expect(await world([], { more: { unlockWho: () => [], takeUnlock: async () => {} } }).shown()).toEqual([]);
  });

  test("the bots that may answer macOS are one row in the same place: each can be taken away, and nothing in it gives it to anybody", async () => {
    const who = [{ holder: "bot:alpha", name: "Alpha" }], taken: string[] = [];
    const w = world([], { more: { questionWho: () => who, takeQuestion: async (h) => { taken.push(h); who.splice(0); } } });
    const [row] = await w.shown();
    expect([row!.id, row!.title, row!.kind, row!.value, row!.belongs]).toEqual(["opensky:question.who", "May answer macOS", "choice", "who", "computer"]);
    expect(row!.choices).toEqual([{ value: "who", title: "Alpha" }, { value: "bot:alpha", title: "Remove Alpha" }]);
    for (const value of ["always", "bot:beta", true]) await expect((async () => w.list.set(w.app, { computer: "Studio", id: "opensky:question.who", value }))()).rejects.toThrow();
    await w.list.set(w.app, { computer: "Studio", id: "opensky:question.who", value: "bot:alpha" });
    expect([taken, await w.shown()]).toEqual([["bot:alpha"], []]);
  });

  test("a row's own line stands behind its question mark", async () => {
    const [mouse, browser] = await world([{ ...rows()[0]!, help: "Not in this session." }, rows()[1]!]).shown();
    expect([mouse!.help, browser!.help]).toEqual(["Not in this session.", undefined]);
  });

  test("a change is kept at once and said to every open Settings, from the app, a phone and another environment", async () => {
    const w = world(rows());
    await w.shown();
    const set = async (who: Parameters<SettingsList["set"]>[0], value: string) => (await w.list.set(who, { computer: "Studio", id: "opensky:com.apple.TextEdit", value })).entry.value;
    expect(await set(w.app, "refuse")).toBe("refuse");
    expect(await set({ kind: "phone", device: BETA } as never, "ask")).toBe("ask");
    expect((await w.list.peerSet({ id: "opensky:com.apple.TextEdit", value: "always" }, BETA)).entry.value).toBe("always");
    expect(w.events.flat().filter((id) => id === "opensky:com.apple.TextEdit").length).toBeGreaterThanOrEqual(3);
    await expect(w.list.set(w.app, { computer: "Studio", id: "opensky:com.apple.TextEdit", value: "sometimes" })).rejects.toThrow("takes one of");
    await expect(w.list.set(w.app, { computer: "Studio", id: "opensky:com.example.new", value: "always" })).rejects.toThrow("There is no setting");
  });

  test("all ninety app answers remain available alongside the foreground control", async () => {
    const many = [rows()[0]!, ...Array.from({ length: 90 }, (_, i) => ({ row: `opensky:com.example.app${i}`, name: `App ${i}`, answer: "always" as const, at: i + 1 }))];
    const ids = (await world(many).shown()).map((e) => e.id);
    expect(ids).toHaveLength(many.length);
    expect(ids).toContain("opensky:foreground");
    expect(ids).toContain("opensky:com.example.app89");
    expect(ids).toContain("opensky:com.example.app0");
  });

  test("an icon comes from the environment that owns the row; none from one that is off or older, and the row stays", async () => {
    const w = world(rows());
    expect(await w.list.icon({ computer: "Studio", id: "opensky:com.apple.TextEdit" })).toBe("aWNvbg==");
    expect(await w.list.icon({ computer: "Studio", id: "opensky:foreground" })).toBeNull();
    expect(await w.list.icon({ computer: "Beta", id: "opensky:com.apple.Notes" })).toBe("YmV0YQ==");
    expect(w.requests).toEqual([["settings.icon", { id: "opensky:com.apple.Notes" }]]);
    expect(await world(rows(), { betaOnline: false }).list.icon({ computer: "Beta", id: "x" })).toBeNull();
    expect(await world(rows(), { betaFeatures: [LINK_FEATURE_SETTINGS] }).list.icon({ computer: "Beta", id: "x" })).toBeNull();
    expect(await w.list.peerIcon({ id: "opensky:com.apple.TextEdit" })).toEqual({ png: "aWNvbg==" });
  });
});

test("MOSS asked in a chat to always allow an app asks the person on a card first; taking an answer back doesn't", async () => {
  const w = world([{ row: "opensky:com.apple.TextEdit", name: "TextEdit", answer: "ask", at: 1 }]);
  const asked: ApprovalRequest[] = [];
  let yes = false;
  const set = settingsTools({
    list: w.list, bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
    request: async (r) => { asked.push(r); return yes; },
  }).find((t) => t.name === "SettingsSet")!;
  const to = (value: string) => set.run({ id: "opensky:com.apple.TextEdit", value });
  expect((await to("always")).isError).toBe(true);
  expect((await w.shown())[0]!.value).toBe("ask");
  yes = true;
  expect((await to("always")).isError).toBe(false);
  expect((await w.shown())[0]!.value).toBe("always");
  expect(asked.map((r) => (r.fields.title as { text: string }).text)).toEqual(["Always allow this app?", "Always allow this app?"]);
  expect((await to("refuse")).isError).toBe(false);
  expect(asked).toHaveLength(2);
});

test("MOSS asked in a chat to connect the person's browser asks them on a card first; taking it back doesn't", async () => {
  const own = { name: "Chrome", extension: "OpenSky for Chrome", on: false, connected: false };
  const w = world([], { more: { ownBrowser: async () => own, setOwnBrowser: async (on) => { own.on = on; } } });
  const asked: ApprovalRequest[] = [];
  let yes = false;
  const set = settingsTools({
    list: w.list, bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
    request: async (r) => { asked.push(r); return yes; },
  }).find((t) => t.name === "SettingsSet")!;
  expect((await set.run({ id: "opensky:connect", value: true })).isError).toBe(true);
  expect(own.on).toBe(false);
  yes = true;
  expect((await set.run({ id: "opensky:connect", value: true })).isError).toBe(false);
  expect(own.on).toBe(true);
  expect((await set.run({ id: "opensky:connect", value: false })).isError).toBe(false);
  expect(asked.map((r) => (r.fields.title as { text: string }).text)).toEqual(["Connect this browser?", "Connect this browser?"]);
});

test("MOSS asked in a chat to turn seeing apps behind the lock on again asks them on a card first; turning it off doesn't", async () => {
  let on = true;
  const w = world([], { more: { whileLocked: () => on, setWhileLocked: async (v) => { on = v; } } });
  const asked: ApprovalRequest[] = [];
  const set = settingsTools({
    list: w.list, bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
    request: async (r) => { asked.push(r); return false; },
  }).find((t) => t.name === "SettingsSet")!;
  expect((await set.run({ id: "opensky:locked", value: false })).isError).toBe(false);
  expect((await set.run({ id: "opensky:locked", value: true })).isError).toBe(true);
  expect([on, asked.map((r) => (r.fields.title as { text: string }).text)]).toEqual([false, ["Let apps be seen while this Mac is locked?"]]);
});

describe("the relay server's address", () => {
  const start = (relay: { mode: string; url?: string }) => {
    let row = relay;
    const call = async (method: string, params: unknown) => {
      if (method === "device.relay.set") return (row = params as typeof row);
      return method === "device.relay.get" ? row : {};
    };
    const w = world([], { more: { call: call as SettingsSources["call"] } });
    const phone = { kind: "phone", device: BETA } as const;
    return {
      row: () => row,
      set: (id: string, value: string) => w.list.set(phone, { computer: "Studio", id, value }).then(() => undefined, (e: Error) => e.message),
      shown: async () => (await w.list.list(phone, "Studio"))[0]!.entries.filter((e) => e.id.startsWith("links.")).map((e) => [e.id, e.kind, e.value, e.change, e.choices?.map((c) => c.value)]),
    };
  };
  test("a phone types one where there was none: it is used at once and is a choice from then on; emptied, the public relays are", async () => {
    const w = start({ mode: "n0" });
    expect(await w.shown()).toEqual([["links.relay", "choice", "n0", "yes", ["n0", "off"]], ["links.relayAddress", "text", "", "yes", undefined]]);
    expect(await w.set("links.relayAddress", " https://relay.test ")).toBeUndefined();
    expect(w.row()).toEqual({ mode: "custom", url: "https://relay.test/" });
    expect(await w.shown()).toEqual([["links.relay", "choice", "custom", "yes", ["n0", "off", "custom"]], ["links.relayAddress", "text", "https://relay.test/", "yes", undefined]]);
    await w.set("links.relayAddress", "");
    expect(w.row()).toEqual({ mode: "n0" });
  });
  test("what is no https address, or has a sign-in in it, is not taken and the sentence is one Settings knows; emptied while there is no relay, none it stays", async () => {
    const w = start({ mode: "off" });
    for (const typed of ["relay.test", "http://relay.test", "https://me:hunter2@relay.test"]) expect(await w.set("links.relayAddress", typed)).toBe(RELAY_ADDRESS);
    await w.set("links.relayAddress", "");
    expect(w.row()).toEqual({ mode: "off" });
    expect(readFileSync(join(import.meta.dir, "../../../../plugins/moss/plugins/settings/locales/en.json"), "utf8")).toContain(RELAY_ADDRESS);
  });
});

describe("the built-in browser's proxy", () => {
  const start = (mode: BrowserProxyRow["mode"], address = "") => {
    let row: BrowserProxyRow = { mode, address };
    const w = world([], { more: { browserProxy: () => row, setBrowserProxy: async (next) => { row = next; } } });
    const set = (id: string, value: string) => w.list.set(w.app, { computer: "Studio", id, value }).then(() => undefined, (e: Error) => e.message);
    return { ...w, set, row: () => row };
  };
  test("off, the system's, or an address of one's own, which is a choice once there is one; saving an address turns it on, emptying it turns it off", async () => {
    const w = start("off");
    expect((await w.shown()).map((e) => [e.id, e.kind, e.value, e.change, e.choices?.map((c) => c.value)])).toEqual([["browser.proxy", "choice", "off", "yes", ["off", "system"]], ["browser.proxyAddress", "text", "", "yes", undefined]]);
    await w.set("browser.proxyAddress", " socks5://proxy.test:1080 ");
    expect(w.row()).toEqual({ mode: "explicit", address: "socks5://proxy.test:1080" });
    await w.set("browser.proxy", "system");
    expect(w.row()).toEqual({ mode: "system", address: "socks5://proxy.test:1080" });
    expect((await w.shown())[0]!.choices!.map((c) => c.title)).toEqual(["No proxy", "This system's proxy", "Your own address"]);
    await w.set("browser.proxy", "explicit");
    await w.set("browser.proxyAddress", "");
    expect(w.row()).toEqual({ mode: "off", address: "" });
  });
  test("a name and password in the address are refused in a plain sentence that never repeats them, and so is what is no address", async () => {
    const w = start("system");
    for (const [typed, said] of [["http://me:hunter2@proxy.test:1", PROXY_SIGN_IN], ["me:hunter2@proxy.test", PROXY_SIGN_IN], ["proxy.test:3128", PROXY_ADDRESS], ["ftp://proxy.test", PROXY_ADDRESS]] as const) expect(await w.set("browser.proxyAddress", typed)).toBe(said);
    expect(w.row()).toEqual({ mode: "system", address: "" });
    // The Settings page says these in the window's language: it knows them by their whole text.
    const page = Object.values((JSON.parse(readFileSync(join(import.meta.dir, "../../../../plugins/moss/plugins/settings/locales/en.json"), "utf8")) as { strings: Record<string, string> }).strings);
    for (const e of await w.shown()) for (const words of [e.title, e.help, ...(e.choices ?? []).map((c) => c.title)]) expect(page).toContain(words!);
    for (const words of [PROXY_SIGN_IN, PROXY_ADDRESS, "Your own address"]) expect(page).toContain(words);
  });
  // The bot's tool, and a coding session's (which has no bot).
  for (const bot of ["alpha", undefined]) test(`${bot === undefined ? "a coding session" : "a bot"} changes it only with the person's yes on a card, except to none, and only in a turn of the person's own`, async () => {
    const w = start("system", "http://old.test:1");
    const asked: ApprovalRequest[] = [];
    let yes = false, origin: "user" | "routine" = "user";
    const tool = settingsTools({
      list: w.list, ...(bot === undefined ? {} : { bot }), session: "s_one", home: "/nowhere", origin: () => origin, granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
      request: async (r) => { asked.push(r); return yes; },
    }).find((t) => t.name === "SettingsSet")!;
    const set = async (id: string, value: string) => (await tool.run({ id, value })).isError;
    const card = () => { const r = asked.at(-1)!; return [(r.fields.title as { text: string }).text, Object.fromEntries((r.fields.detail as { rows: { label: string; value: string }[] }).rows.map((x) => [x.label, x.value]))]; };
    const TITLE = "Change the proxy of the built-in browser?";
    // No card answered with yes: nothing changes.
    expect([await set("browser.proxyAddress", "http://new.test:2"), w.row()]).toEqual([true, { mode: "system", address: "http://old.test:1" }]);
    expect(card()).toEqual([TITLE, { Environment: "Studio", Setting: "Your proxy's address", Now: "http://old.test:1", To: "http://new.test:2" }]);
    // The address that is kept already turns it on, and asks too.
    expect([await set("browser.proxyAddress", "http://old.test:1"), await set("browser.proxy", "explicit"), w.row().mode, asked.length]).toEqual([true, true, "system", 3]);
    expect(card()).toEqual([TITLE, { Environment: "Studio", Setting: "Proxy for MOSS's browser", Now: "This system's proxy", To: "Your own address", Address: "http://old.test:1" }]);
    yes = true;
    expect([await set("browser.proxyAddress", "http://new.test:2"), w.row()]).toEqual([false, { mode: "explicit", address: "http://new.test:2" }]);
    // Back to none needs no card.
    expect([await set("browser.proxy", "off"), w.row().mode, asked.length]).toEqual([false, "off", 4]);
    expect([await set("browser.proxyAddress", ""), w.row(), asked.length]).toEqual([false, { mode: "off", address: "" }, 4]);
    origin = "routine";
    expect([await set("browser.proxy", "system"), w.row().mode, asked.length]).toEqual([true, "off", 4]);
  });
  for (const bot of ["alpha", undefined]) test(`asked for in the chat of ${bot === undefined ? "a coding session" : "a bot"}, an address MOSS can't use is refused in the same sentence as in Settings, with no card and nothing of it said back`, async () => {
    const w = start("off");
    const asked: ApprovalRequest[] = [];
    const tool = settingsTools({
      list: w.list, ...(bot === undefined ? {} : { bot }), session: "s_one", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
      request: async (r) => { asked.push(r); return true; },
    }).find((t) => t.name === "SettingsSet")!;
    for (const [value, said] of [["http://me:hunter2@proxy.test:1", PROXY_SIGN_IN], ["proxy.test:3128", PROXY_ADDRESS]] as const) {
      expect(await tool.run({ id: "browser.proxyAddress", value })).toEqual({ isError: true, text: `No change made. ${said}` });
    }
    expect([w.row(), asked]).toEqual([{ mode: "off", address: "" }, []]);
  });
  test("the environment it is changed on takes no agent's change that says no yes", async () => {
    const w = start("off");
    const from = (more: { byBot?: boolean; confirmed?: boolean }) => w.list.setHere(w.app, { id: "browser.proxy", value: "system", ...more }).then(() => w.row().mode, (e: Error) => e.message);
    expect(await from({ byBot: true })).toBe("Proxy for MOSS's browser changes only with the person's yes on a card.");
    expect(w.row().mode).toBe("off");
    expect(await from({ byBot: true, confirmed: true })).toBe("system");
    await w.set("browser.proxy", "off");
    expect(await from({})).toBe("system");
  });
});

test("the two bot levels have the same names in desktop settings and on Android", async () => {
  const w = world([]);
  const entry = (await w.list.list(w.app, "Studio"))[0]!.entries.find((e) => e.id === "computer.level")!;
  const labels = entry.choices!.map((choice) => choice.title);
  expect(labels).toEqual(["Ask if risky", "Fully automatic"]);
  const words = (path: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../../..", path), "utf8")) as Record<string, string> & { strings: Record<string, string> };
  const japanese = words("apps/android/shared/src/main/assets/locales/ja.json");
  for (const locale of ["en", "ja"]) {
    const moss = words(`apps/moss/src/window/locales/${locale}.json`).strings;
    const code = words(`plugins/moss/plugins/settings/locales/${locale}.json`).strings;
    const expected = locale === "en" ? labels : labels.map((title) => japanese[title]);
    expect(expected.every(Boolean)).toBe(true);
    expect(["askBeforeRiskyActions", "fullyAutomatic"].map((id) => moss[`moss.bots.${id}`])).toEqual(expected);
    expect(["askBeforeRiskyActions", "fullyAutomatic"].map((id) => code[`moss.settings.ui.${id}`])).toEqual(expected);
  }
});

test("what a bot's local network switch says is what it does: the network, this environment at its own address there too, and never localhost; in both languages, on the desktop and the phones", async () => {
  // This environment's own address on the network is one of its private addresses, as a router's is.
  expect(["192.168.1.20", "127.0.0.1"].map((ip) => addressAllowed(ip, policyFor({ kind: "bot", bot: "pip" }, ["pip"])))).toEqual([true, false]);
  const w = world([], { more: { botsHere: async () => [{ id: "pip", name: "Pip", mainSession: "s_pip", instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 } as BotRecordView], botLan: () => false } });
  const help = (await w.list.list(w.app, "Studio"))[0]!.entries.find((e) => e.id === "bot:pip.lan")!.help!;
  expect(help).toBe("Its pages may open what is on your network, like a router or a printer, and this environment at its network address.");
  const words = (path: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../../..", path), "utf8")) as Record<string, string> & { strings: Record<string, string> };
  const [en, ja] = ["en", "ja"].map((l) => words(`apps/moss/src/window/locales/${l}.json`).strings["moss.bots.localNetworkHelp"]);
  expect([en, words("apps/android/shared/src/main/assets/locales/ja.json")[help]]).toEqual([help, ja]);
  expect(ja).toContain("この環境も");
});

test("a bot's local network is a switch of its own; an agent that turns it on asks the person on a card, and turning it off doesn't", async () => {
  let on = false;
  const w = world([], { more: {
    botsHere: async () => [{ id: "pip", name: "Pip", mainSession: "s_pip", instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 } as BotRecordView], botLan: () => on,
    call: async (method, params) => { if (method === "bot.setUserLayer") on = (params as { patch: { lan: boolean | null } }).patch.lan === true; return {}; },
  } });
  const row = async () => (await w.list.list(w.app, "Studio"))[0]!.entries.find((e) => e.id === "bot:pip.lan");
  expect(await row()).toMatchObject({ title: "Pip: local network", kind: "toggle", value: false, change: "yes", apps: ["moss"], belongs: { bot: "pip" } });
  const asked: ApprovalRequest[] = [];
  let yes = false;
  const set = settingsTools({
    list: w.list, bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
    request: async (r) => { asked.push(r); return yes; },
  }).find((t) => t.name === "SettingsSet")!;
  expect((await set.run({ id: "bot:pip.lan", value: true })).isError).toBe(true);
  expect(on).toBe(false);
  yes = true;
  expect((await set.run({ id: "bot:pip.lan", value: true })).isError).toBe(false);
  expect([on, (await row())!.value]).toEqual([true, true]);
  expect((await set.run({ id: "bot:pip.lan", value: false })).isError).toBe(false);
  expect([on, asked.map((r) => (r.fields.title as { text: string }).text)]).toEqual([false, ["Let this bot reach your local network?", "Let this bot reach your local network?"]]);
  // In plain words, as every other card of a change: no id, no "true".
  for (const r of asked) expect((r.fields.detail as { rows: { label: string; value: string }[] }).rows.map((x) => [x.label, x.value])).toEqual([["Environment", "Studio"], ["Setting", "Pip: local network"], ["Now", "Off"], ["To", "On"]]);
  // The environment takes no agent's change that says no yes, whichever tool sent it and from whichever environment; switching it off, and the person's own press, need none.
  const at = (p: { value: boolean; byBot?: true; confirmed?: true }, peer = false) => (peer ? w.list.peerSet({ id: "bot:pip.lan", ...p }, "b".repeat(32)) : w.list.setHere(w.app, { id: "bot:pip.lan", ...p })).then(() => on, (e: Error) => e.message);
  const REFUSED = "Pip: local network changes only with the person's yes on a card.";
  for (const peer of [false, true]) {
    expect([await at({ value: true, byBot: true }, peer), on]).toEqual([REFUSED, false]);
    expect(await at({ value: true, byBot: true, confirmed: true }, peer)).toBe(true);
    expect(await at({ value: false, byBot: true }, peer)).toBe(false);
    expect(await at({ value: true }, peer)).toBe(true);
    await at({ value: false });
  }
});

test("a card of a plugin's setting names the plugin, a bot's own of it too; a card of MOSS's own setting has no such row", async () => {
  const w = world([], {}), field = { section: "plugins", title: "Memory", apps: ["moss"], kind: "text", value: "Off", belongs: "person", change: "yes" };
  const list = { list: async (...a: Parameters<typeof w.list.list>) => { const all = await w.list.list(...a); all[0]!.entries.push(...["plugin:maple/weather.mode", "bot:pip.plugin:maple/weather.mode", "plugin:maple/weather.look.mode", "model.default2"].map((id) => ({ ...field, id }) as never)); return all; }, set: async () => { throw new Error("not reached"); } };
  const asked: ApprovalRequest[] = [];
  const set = settingsTools({
    list: list as never, bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "routine", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
    request: async (r) => { asked.push(r); return false; },
  }).find((t) => t.name === "SettingsSet")!;
  for (const id of ["plugin:maple/weather.mode", "bot:pip.plugin:maple/weather.mode", "plugin:maple/weather.look.mode", "model.default2"]) expect((await set.run({ id, value: "On" })).isError).toBe(true);
  const rows = asked.map((r) => Object.fromEntries((r.fields.detail as { rows: { label: string; value: string }[] }).rows.map((x) => [x.label, x.value])));
  expect(rows.map((r) => [r.Plugin, r.Setting, r.Now, r.To])).toEqual([["maple/weather", "Memory", "Off", "On"], ["maple/weather", "Memory", "Off", "On"], ["maple/weather", "Memory", "Off", "On"], [undefined, "Memory", "Off", "On"]]);
});

test("the key for a new session is off on a Mac until a letter is picked, and says why; elsewhere it is N", async () => {
  const key = async (os: "macos" | "windows") => { const w = world([], { os }); return (await w.list.list(w.app, "Studio"))[0]!.entries.find((e) => e.id === "ui.newSessionKey")!; };
  const [mac, windows] = [await key("macos"), await key("windows")];
  expect([mac.value, mac.help]).toEqual(["off", "Hold Command, Option and Shift and press the letter, wherever you are. MOSS Code opens on a new session. A Mac doesn't say when another program has the same key; then both hear it."]);
  expect([windows.value, windows.help]).toEqual(["N", "Hold Ctrl, Alt and Shift and press the letter, wherever you are. MOSS Code opens on a new session."]);
});
