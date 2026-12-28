import { expect, test } from "bun:test";
import { keptShell, toKeep } from "../client/kept-window";
import { EMPTY_TABS, closeOptions, front, openTab, showOptions } from "../client/panel-tabs";

const at = (session: string) => ({ route: "agent", params: { session } });
const now = (o: Partial<Parameters<typeof toKeep>[0]> = {}) => toKeep({ route: at("b"), tabs: ["a", "b"], panels: {}, panelTabs: {}, pages: {}, leaves: () => false, ...o });
const over = (s: unknown) => keptShell(JSON.parse(JSON.stringify(s)));

test("the tabs, the one in front and each one's side panel come back as they were", () => {
  const panel = openTab(openTab(EMPTY_TABS, "files"), "diff");
  const kept = now({ panelTabs: { "agent:a": panel, "agent:gone": panel }, panels: { "agent:b": ["session"] } });
  expect(over(kept)).toEqual({ route: at("b"), tabs: ["a", "b"], panels: { "agent:b": ["session"] }, panelTabs: { "agent:a": { ...panel, last: undefined } } } as never);
  expect(over(kept)!.panelTabs["agent:a"]).toMatchObject({ front: "diff", shown: true });
  // Shut, it stays shut with its tabs.
  expect(over(now({ panelTabs: { "agent:a": { ...panel, shown: false } } }))!.panelTabs["agent:a"]).toMatchObject({ shown: false, tabs: [{ kind: "files" }, { kind: "diff" }] });
});

test("a page comes back by its address; what only that run knew doesn't, and a panel left with nothing is shut", () => {
  const tab = (kind: string, more: object) => ({ id: `${kind}:1`, kind, ...more });
  const with_ = (t: object) => over(now({ pages: { p1: { url: "https://example.com/docs" } }, panelTabs: { "agent:a": { tabs: [t], front: (t as { id: string }).id, shown: true, seq: 1 } } }))!.panelTabs["agent:a"];
  expect(with_(tab("browser", { page: "p1" }))).toMatchObject({ tabs: [{ kind: "browser", address: "https://example.com/docs", restored: true }], shown: true });
  expect(with_(tab("browser", { page: "unknown" }))).toBeUndefined();
  expect(with_(tab("terminal", { terminal: "t9" }))).toBeUndefined();
  expect(with_(tab("terminal", {}))).toMatchObject({ tabs: [{ kind: "terminal" }] });
});

test("a restart keeps the picker, its return tab and the terminal the shortcut last showed", () => {
  const two = openTab(openTab(EMPTY_TABS, "terminal"), "terminal", { fresh: true });
  const panel = showOptions(front(front(openTab(openTab(two, "files"), "diff"), "terminal"), "files"));
  const back = over(now({ panelTabs: { "agent:a": panel } }))!.panelTabs["agent:a"]!;
  expect(back.front).toBeNull();
  expect(closeOptions(back).front).toBe("files");
  expect(openTab(closeOptions(back), "terminal").front).toBe("terminal");
});

test("a private chat leaves nothing: no tab, no place, no panel", () => {
  const kept = now({ leaves: (id) => id === "b", panelTabs: { "agent:b": openTab(EMPTY_TABS, "files") }, panels: { "agent:b": ["session"] } });
  expect(kept).toEqual({ tabs: ["a"], panels: {}, panelTabs: {} });
});

test("Settings is no place to open at, and odd data is a fresh window or leaves out what is odd", () => {
  expect(now({ route: { route: "settings", params: {} } }).route).toBeUndefined();
  for (const raw of [undefined, null, 5, "x", []]) expect(keptShell(raw)).toBeUndefined();
  expect(keptShell({ route: { route: "agent", params: {} }, tabs: ["a", 7, "a", "../b"], panels: { x: 3 }, panelTabs: { "agent:a": "odd" } })).toEqual({ tabs: ["a"], panels: {}, panelTabs: { "agent:a": EMPTY_TABS } });
});
