import { describe, expect, test } from "bun:test";
import type { ShellState } from "@waifucave/moss-plugin-sdk";
import { cleanReport, hearsShell, ownsShownBot, providedNow, routeShell } from "../src/main/ui/shell-calls";

const state = (over: Partial<ShellState> = {}): ShellState => ({
  tab: { kind: "bot", id: "alpha" }, bot: "alpha",
  sidebar: { collapsed: false, side: "bots" }, panels: { open: [], available: ["session", "browser"] }, safeArea: { left: 80, top: 44 }, ...over,
});
const win = (s = state()) => ({ state: s, apps: [{ id: "archive", title: "Archive" }], account: { name: "Delta", detail: "laptop" } });
const both = ["shell.read", "shell.control"];
const call = (method: unknown, args: unknown = {}, over: { id?: string; caps?: string[]; window?: ReturnType<typeof win> | undefined; gesture?: boolean } = {}) => {
  let spent = 0;
  const r = () => routeShell({ method, args, plugin: { id: over.id ?? "alpha", capabilities: over.caps ?? both }, window: "window" in over ? over.window : win(), takeGesture: () => (over.gesture === false ? false : (spent++, true)) });
  return { run: r, spent: () => spent };
};

describe("shell.* from a plugin's frame", () => {
  test("the reads answer with where the window is, with no gesture", () => {
    const c = call("state", {}, { gesture: false });
    expect(c.run()).toEqual({ kind: "answer", value: state() });
    expect(call("apps", {}, { gesture: false }).run()).toEqual({ kind: "answer", value: [{ id: "archive", title: "Archive" }] });
    expect(call("account", {}, { gesture: false }).run()).toEqual({ kind: "answer", value: { name: "Delta", detail: "laptop" } });
    // Without `shell.read` the account is as closed as the state.
    expect(() => call("account", {}, { caps: ["shell.control"] }).run()).toThrow();
    // The main process's own read of the sidebar's buttons wins over what the shell said.
    const own = routeShell({ method: "apps", args: {}, plugin: { id: "alpha", capabilities: both }, window: win(), appButtons: () => [{ id: "notes", title: "Notes" }], takeGesture: () => false });
    expect(own).toEqual({ kind: "answer", value: [{ id: "notes", title: "Notes" }] });
  });

  test("the acts are the shell's own data, each by one gesture", () => {
    const c = call("togglePanel", { view: "browser" });
    expect(c.run()).toEqual({ kind: "act", act: { kind: "panel", view: "browser" } });
    expect(c.spent()).toBe(1);
    expect(call("openPanel", { view: "session" }).run()).toEqual({ kind: "act", act: { kind: "panel", view: "session", to: "open" } });
    expect(call("closePanel", { view: "session" }).run()).toEqual({ kind: "act", act: { kind: "panel", view: "session", to: "closed" } });
    expect(call("toggleSidebar").run()).toEqual({ kind: "act", act: { kind: "sidebar" } });
    expect(call("setSidebar", { collapsed: true }).run()).toEqual({ kind: "act", act: { kind: "sidebar", collapsed: true } });
    expect(call("openBotEditor", {}).run()).toEqual({ kind: "act", act: { kind: "editor" } });
    expect(call("openSettings", { section: "models" }).run()).toEqual({ kind: "act", act: { kind: "settings", section: "models" } });
    expect(call("go", { target: { bot: "luna" } }).run()).toEqual({ kind: "act", act: { kind: "go", target: { bot: "luna" } } });
    expect(call("go", { target: { bot: "example-notes/notes" } }).run()).toEqual({ kind: "act", act: { kind: "go", target: { bot: "example-notes/notes" } } });
    expect(call("go", { target: { side: "code" } }).run()).toEqual({ kind: "act", act: { kind: "go", target: { side: "code" } } });
    expect(call("go", { target: { page: "plugins" } }).run()).toEqual({ kind: "act", act: { kind: "go", target: { page: "plugins" } } });
  });

  test("an act with no user press is refused and spends nothing", () => {
    for (const m of ["toggleSidebar", "openBotEditor"]) expect(() => call(m, {}, { gesture: false }).run()).toThrow(/key press or click/);
    expect(() => call("go", { target: { bot: "luna" } }, { gesture: false }).run()).toThrow(/key press or click/);
  });

  test("dragWindow is the user's own press, which main saw: it asks for no gesture here", () => {
    expect(call("dragWindow", {}, { gesture: false }).run()).toEqual({ kind: "drag" });
  });

  test("provide says which essential handles the plugin's controls offer: only the two, no gesture", () => {
    expect(call("provide", { parts: ["sidebar", "drag", "other"] }, { gesture: false }).run()).toEqual({ kind: "provide", parts: ["sidebar", "drag"] });
    expect(call("provide", { parts: [] }, { gesture: false }).run()).toEqual({ kind: "provide", parts: [] });
    expect(call("provide", {}, { gesture: false }).run()).toEqual({ kind: "provide", parts: [] });
  });

  test("a plugin without the capability has no such call", () => {
    expect(() => call("state", {}, { caps: ["shell.control"] }).run()).toThrow(/capability/);
    expect(() => call("toggleSidebar", {}, { caps: ["shell.read"] }).run()).toThrow(/capability/);
    expect(call("state", {}, { caps: ["shell.read"] }).run().kind).toBe("answer");
  });

  test("it reaches the window only while one of the plugin's own bots shows its tab", () => {
    expect(() => call("state", {}, { id: "luna" }).run()).toThrow(/shows its tab/);
    expect(() => call("toggleSidebar", {}, { window: win(state({ bot: undefined, tab: { kind: "settings" } })) }).run()).toThrow(/shows its tab/);
    expect(() => call("state", {}, { window: undefined }).run()).toThrow(/shows its tab/);
    // A child plugin of Alpha (its sidebar) is Alpha's; a plugin whose id only begins the same is not.
    expect(call("state", {}, { id: "alpha/sidebar" }).run().kind).toBe("answer");
    expect(ownsShownBot("alphabet", state())).toBe(false);
    expect(ownsShownBot("alpha", state({ bot: "alpha/side-bot" }))).toBe(true);
  });

  test("go to the start page or a session's tab needs no bot tab (any plugin holding shell.control, the user's own press); nothing else does", () => {
    const none = { id: "luna", window: undefined };
    const start = call("go", { target: { page: "start" } }, none);
    expect(start.run()).toEqual({ kind: "act", act: { kind: "go", target: { page: "start" } } });
    expect(start.spent()).toBe(1);
    expect(call("go", { target: { session: "s_1" } }, { ...none, window: win(state({ bot: undefined, tab: { kind: "settings" } })) }).run()).toEqual({ kind: "act", act: { kind: "go", target: { session: "s_1" } } });
    // The press is still the user's, and the capability still needed.
    expect(() => call("go", { target: { page: "start" } }, { ...none, gesture: false }).run()).toThrow(/key press or click/);
    expect(() => call("go", { target: { page: "start" } }, { ...none, caps: ["shell.read"] }).run()).toThrow(/capability/);
    // Other places, and every other act or read, still need the plugin's own bot's tab.
    expect(() => call("go", { target: { page: "plugins" } }, none).run()).toThrow(/shows its tab/);
    expect(() => call("go", { target: { app: "notes" } }, none).run()).toThrow(/shows its tab/);
    expect(() => call("go", { target: { page: "start", extra: 1 } }, none).run()).toThrow(/shows its tab/);
    expect(() => call("toggleSidebar", {}, none).run()).toThrow(/shows its tab/);
  });

  test("a plugin's own added panel opens, closes and toggles from its own frame with no bot tab, on the person's press; a stock panel or another plugin's does not", () => {
    const none = { id: "office", window: win(state({ bot: undefined, tab: { kind: "agent", id: "code-1" } })) };
    // Its own panel, by its bare key, with the person's press: passes, and spends the press.
    const open = call("openPanel", { view: "sheets" }, none);
    expect(open.run()).toEqual({ kind: "act", act: { kind: "panel", view: "office#sheets", to: "open" } });
    expect(open.spent()).toBe(1);
    expect(call("closePanel", { view: "sheets" }, none).run()).toEqual({ kind: "act", act: { kind: "panel", view: "office#sheets", to: "closed" } });
    expect(call("togglePanel", { view: "sheets" }, none).run()).toEqual({ kind: "act", act: { kind: "panel", view: "office#sheets" } });
    expect(call("openPanel", { view: "sheets" }, { ...none, window: undefined }).run()).toEqual({ kind: "act", act: { kind: "panel", view: "office#sheets", to: "open" } });
    // Without the person's press it is refused.
    expect(() => call("openPanel", { view: "sheets" }, { ...none, gesture: false }).run()).toThrow(/key press or click/);
    // Another plugin's panel (a full id) and a stock panel still need the plugin's own bot's tab.
    expect(() => call("openPanel", { view: "other#sheets" }, none).run()).toThrow(/shows its tab/);
    expect(() => call("openPanel", { view: "browser" }, none).run()).toThrow(/shows its tab/);
    expect(() => call("togglePanel", { view: "files" }, none).run()).toThrow(/shows its tab/);
    // The capability is still needed.
    expect(() => call("openPanel", { view: "sheets" }, { ...none, caps: ["shell.read"] }).run()).toThrow(/capability/);
  });

  test("the arguments are checked: unknown methods, panel names, places", () => {
    expect(() => call("window.close").run()).toThrow(/not a shell call/);
    expect(() => call(undefined).run()).toThrow(/not a shell call/);
    expect(() => call("togglePanel", { view: "../x" }).run()).toThrow(/panel view/);
    expect(() => call("togglePanel", {}).run()).toThrow(/panel view/);
    expect(() => call("go", { target: { bot: "a", app: "b" } }).run()).toThrow(/one place/);
    expect(() => call("go", { target: { url: "x" } }).run()).toThrow(/not a place/);
    expect(() => call("go", { target: "plugins" }).run()).toThrow(/one place/);
  });

  test("only plugins that hold shell.read and own the shown bot hear the window", () => {
    expect(hearsShell({ id: "alpha", capabilities: new Set(["shell.read"]) }, state())).toBe(true);
    expect(hearsShell({ id: "alpha", capabilities: new Set(["shell.control"]) }, state())).toBe(false);
    expect(hearsShell({ id: "luna", capabilities: new Set(["shell.read"]) }, state())).toBe(false);
  });

  test("a plugin's own panel is named by its plugin: the view a frame names is namespaced by the caller", () => {
    const r = call("openPanel", { view: "sheets" }, { id: "alpha" }).run();
    expect(r).toEqual({ kind: "act", act: { kind: "panel", view: "alpha#sheets", to: "open" } });
    expect(call("openPanel", { view: "browser" }, { id: "alpha" }).run()).toEqual({ kind: "act", act: { kind: "panel", view: "browser", to: "open" } });
    expect(cleanReport({ state: { ...state(), panels: { open: ["office#sheets", "a#../x"], available: ["office#sheets"] } } })?.state.panels).toEqual({ open: ["office#sheets"], available: ["office#sheets"] });
    // The panel names ride with the report, only for added panels' ids; a bot's own controls toggle a panel by the id the state gave.
    expect(cleanReport({ state: { ...state(), panels: { open: [], available: ["office#sheets"], titles: { "office#sheets": "Sheets", browser: "x", "bad#../": "y", "office#n": 3 } } } })?.state.panels.titles).toEqual({ "office#sheets": "Sheets" });
    expect(call("togglePanel", { view: "office#sheets" }, { id: "alpha" }).run()).toEqual({ kind: "act", act: { kind: "panel", view: "office#sheets" } });
    expect(() => call("togglePanel", { view: "office#../x" }, { id: "alpha" }).run()).toThrow();
  });

  test("whether something dims the window: a plain yes, or nothing", () => {
    expect(cleanReport({ state: state(), dimmed: true })?.dimmed).toBe(true);
    for (const dimmed of [false, undefined, "yes", 1]) expect(cleanReport({ state: state(), dimmed })).not.toHaveProperty("dimmed");
  });

  test("a report from the shell is kept as data: names, numbers, nothing else", () => {
    const r = cleanReport({ state: { ...state(), extra: "no", panels: { open: ["session", "../x", 3], available: ["browser"] }, safeArea: { left: 80, top: -5 } }, apps: [{ id: "archive", title: "Archive", icon: "x" }, { id: "bad id!", title: "no" }, "junk"] });
    expect(r?.state.panels).toEqual({ open: ["session"], available: ["browser"] });
    expect(r?.state.safeArea).toEqual({ left: 80, top: 0 });
    // The sidebar's measured width is kept as a whole number; one that isn't a sane width is dropped, and absent stays absent.
    expect(r?.state.sidebar).toEqual({ collapsed: false, side: "bots" });
    expect(cleanReport({ state: { ...state(), sidebar: { collapsed: true, side: "bots", width: 80.6 } } })?.state.sidebar).toEqual({ collapsed: true, side: "bots", width: 81 });
    for (const width of [-1, Number.NaN, 1e9, "248"]) expect(cleanReport({ state: { ...state(), sidebar: { collapsed: false, side: "bots", width } } })?.state.sidebar).toEqual({ collapsed: false, side: "bots" });
    expect(r?.apps).toEqual([{ id: "archive", title: "Archive", icon: "x" }]);
    expect(cleanReport({ state: state(), account: { name: "Delta", detail: "laptop", extra: 1 } })?.account).toEqual({ name: "Delta", detail: "laptop" });
    // Settings over the tab: `dialog` is kept as that one word, anything else dropped.
    expect(cleanReport({ state: { ...state(), dialog: "settings" } })?.state.dialog).toBe("settings");
    expect(cleanReport({ state: { ...state(), dialog: "evil" } })?.state).not.toHaveProperty("dialog");
    expect(cleanReport({ state: state(), account: { name: 3 } })?.account).toBeUndefined();
    expect((r?.state as unknown as Record<string, unknown>).extra).toBeUndefined();
    expect(cleanReport({ state: { tab: { kind: "weird" } } })).toBeUndefined();
    expect(cleanReport(null)).toBeUndefined();
  });
});

describe("the handles a shown bot's own frames offer (shell.provide)", () => {
  const on = (bot: string | undefined): ShellState => ({ tab: bot ? { kind: "bot", id: bot } : { kind: "app", id: "reel" }, ...(bot ? { bot } : {}), sidebar: { collapsed: false, side: "bots" }, panels: { open: [], available: [] }, safeArea: { left: 0, top: 0 } });
  test("a frame's word is kept while another page shows and counts again when its bot's tab is back; a gone frame is forgotten", () => {
    const provides = new Map<string, ReadonlySet<string>>([["alpha:7:1", new Set(["sidebar"])], ["alpha:7:2", new Set(["sidebar", "drag"])], ["luna:9:1", new Set(["drag"])]]);
    const alive = new Set(["alpha:7:1", "alpha:7:2", "luna:9:1"]);
    expect(providedNow(provides, on("alpha"), (k) => alive.has(k))).toEqual({ sidebar: true, drag: true });
    // An app's page: nothing offered, and nothing forgotten.
    expect(providedNow(provides, on(undefined), (k) => alive.has(k))).toEqual({ sidebar: false, drag: false });
    expect(provides.size).toBe(3);
    // Back on her tab (her frames kept, never asked again): the same handles at once.
    expect(providedNow(provides, on("alpha"), (k) => alive.has(k))).toEqual({ sidebar: true, drag: true });
    // Only the shown bot's frames count; a frame that is gone (asleep, unloaded) is dropped.
    expect(providedNow(provides, on("luna"), (k) => alive.has(k))).toEqual({ sidebar: false, drag: true });
    alive.delete("alpha:7:2");
    expect(providedNow(provides, on("alpha"), (k) => alive.has(k))).toEqual({ sidebar: true, drag: false });
    expect([...provides.keys()]).toEqual(["alpha:7:1", "luna:9:1"]);
  });
});

describe("the report's tab counts (what the close chord asks)", () => {
  const base = { state: { tab: { kind: "agent" }, sidebar: { collapsed: false, side: "code" }, panels: { open: [], available: [] }, safeArea: { left: 0, top: 0 } }, apps: [] };
  test("the counts pass as whole numbers; a bad one is 0; a report with none says none", () => {
    expect(cleanReport({ ...base, tabs: { panel: 2, sessions: 3 } })?.tabs).toEqual({ panel: 2, sessions: 3 });
    expect(cleanReport({ ...base, tabs: { panel: -1, sessions: "3" } })?.tabs).toEqual({ panel: 0, sessions: 0 });
    expect(cleanReport(base)?.tabs).toBeUndefined();
  });
});
