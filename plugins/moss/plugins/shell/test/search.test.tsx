// The search window in the shell: opened by its key and by the sidebar, narrowed while typing, chosen with the arrows and Return; and the way back and
// forward between the places of the window.
import { card, catalogSpot, computerView, fakeApi, fakeApprovals, fakeCore, runtimeWith, settle, TestLayer, type TestEntry } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { ChoiceMenu, type WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import { Spot } from "@waifucave/moss-plugin-sdk/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { useEffect } from "react";
import type { EntryComponent } from "../client/local";
import { onMac } from "../client/panel-keys";
import { freeRoom, LEAST_ROOM } from "../client/SearchLayer";
import { PACE } from "../client/SearchWindow";
import { Shell, type ShellStart } from "../client/Shell";

const pace = { ...PACE };
afterEach(() => { cleanup(); sessionStorage.clear(); Object.assign(PACE, pace); });

const s = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, root: `home/Studio/projects/${id}`, title: id, ...more });
const SESSIONS = [
  s("panels", { title: "The panels", updatedAt: 50, startedAt: 50 }),
  s("tides", { title: "Tide tables", updatedAt: 40, computer: "Beta", root: "home/Beta/projects/harbour" }),
  s("old", { title: "Old colours", updatedAt: 30, archived: true }),
  s("lead", { title: "Lead", updatedAt: 20, project: { id: "lead", name: "Harbour town" } }),
];

let went: unknown[] = [];
let looked: string[] = [];
const Page = (name: string): EntryComponent => ({ props }) => <div data-stands={name}>{JSON.stringify(props.params)}</div>;
const COMPONENTS: Record<string, EntryComponent> = {
  Shell: Shell as EntryComponent,
  Sidebar: ({ props }) => {
    const places = props.places as { back?: () => void; forward?: () => void } | undefined;
    const finds = props.onFinds as (find: (() => void) | undefined) => void;
    return <nav>
      <button type="button" onClick={() => finds(() => looked.push("outside"))}>an agent can be asked</button>
      <button type="button" onClick={() => finds(undefined)}>no agent can be asked</button>
      <button type="button" onClick={props.onSearch as () => void}>sidebar search</button>
      <button type="button" disabled={places?.back === undefined} onClick={places?.back}>sidebar back</button>
      <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "plugins", params: {} })}>go plugins</button>
    </nav>;
  },
  Tab: ({ props }) => <div data-stands="agent">{(props.params as { session: string }).session}</div>,
  Start: Page("start"), Plugins: Page("plugins"), Archive: Page("archive"), Library: Page("library"), Routines: Page("routines"),
  Settings: ({ props }) => {
    const hand = props.onActions as ((a: WindowAction[]) => void) | undefined;
    useEffect(() => hand?.([
      { id: "look", title: "Switch to dark", about: "", words: ["theme"], run: () => looked.push("dark") },
      { id: "setting:model.default", title: "Default model", about: "Models", setting: true, value: "Opus", run: () => (props.navigate as (r: unknown) => void)({ route: "settings", params: { section: "models", item: "model.default" } }) },
    ]), []);
    return hand === undefined ? <div data-stands="settings">{JSON.stringify(props.params)}</div> : null;
  },
};
const entry = (pluginId: string, spot: string, component: string, key?: string): TestEntry => ({ pluginId, id: `${spot}${key ?? ""}`, spot, component, source: "bundled", enabledAt: 0, ...(key === undefined ? {} : { key }) } as TestEntry);
const ENTRIES = [
  entry("moss/shell", "app.root", "Shell"), entry("moss/sidebar", "sidebar", "Sidebar"), entry("moss/shell", "main", "Tab", "agent"), entry("moss/canvas", "main", "Start", "start"),
  entry("moss/plugin-index", "main", "Plugins", "plugins"), entry("moss/archive", "main", "Archive", "archive"), entry("moss/settings", "main", "Settings", "settings"),
];

async function mount(o: { start?: ShellStart; answers?: Record<string, (p: any) => unknown>; entries?: TestEntry[]; props?: Record<string, unknown> } = {}) {
  went = []; looked = [];
  const approvals = fakeApprovals();
  const core = fakeCore({ "session.search": () => ({ hits: [], old: [], reading: false, cut: false }), ...o.answers });
  const api = fakeApi({
    sessions: { list: async () => SESSIONS, get: async (id: string) => SESSIONS.find((x) => x.id === id)!, watch: () => () => undefined },
    computers: { list: async () => [computerView("Studio", { link: "self" } as never), computerView("Beta", { link: "peer", state: "offline" } as never)], watch: () => () => undefined },
  } as never);
  const runtime = runtimeWith({ spot: catalogSpot, entries: [...ENTRIES, ...(o.entries ?? [])], component: (_p, name) => COMPONENTS[name], api: () => api, core: () => core, approvals, sessionKind: () => "coding" });
  const start = o.start ?? { route: { route: "agent", params: { session: "panels" } } };
  render(<TestLayer runtime={runtime}><Spot name="app.root" props={{ start, onWindow: (a: unknown) => went.push(a), ...o.props }} /></TestLayer>);
  await act(() => settle(20));
  return { approvals, core };
}
const key = async (k: string, more: object = {}) => { await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...more }); await settle(5); }); };
const mod = () => (onMac() ? { metaKey: true } : { ctrlKey: true });
const box = () => screen.queryByRole("dialog", { name: "Search" });
const field = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Search" });
const type = async (text: string, wait = 0) => { await act(async () => { fireEvent.change(field(), { target: { value: text } }); await settle(5 + wait); }); };
const rows = () => screen.queryAllByRole("option").map((r) => r.querySelector(".cl-search__title")!.textContent);
const marked = () => document.querySelector('[role="option"][aria-selected="true"] .cl-search__title')?.textContent;
const shows = () => [...document.querySelectorAll("[data-stands]")].map((e) => `${e.getAttribute("data-stands")}:${e.textContent}`).join(" ");

describe("the search window", () => {
  test("its key opens it with the latest sessions and what is done most; Escape closes it", async () => {
    await mount();
    await key("k", mod());
    expect(document.activeElement === field()).toBe(true);
    expect(rows()).toEqual(["The panels", "Tide tables", "Lead", "New session", "Switch to dark", "Settings", "Hide the sidebar", "Open in its own window", "Plugins"]);
    await key("Escape");
    expect(box()).toBeNull();
    // The same key closes it again too.
    await key("k", mod());
    await key("k", mod());
    expect(box()).toBeNull();
  });

  test("the sidebar's Search opens it; typing narrows, the arrows move the mark, Return goes there and closes it", async () => {
    await mount();
    fireEvent.click(screen.getByText("sidebar search"));
    await type("harbour");
    // A project by its name, a session by its folder, on an environment that can't be reached: the row says so.
    expect(rows()).toEqual(["Harbour town", "Tide tables", "Lead"]);
    expect(box()!.textContent).toContain("Beta is offline");
    expect(marked()).toBe("Harbour town");
    await key("ArrowDown");
    expect(marked()).toBe("Tide tables");
    await key("ArrowUp"); await key("ArrowUp");
    expect(marked()).toBe("Lead");
    await key("ArrowDown"); await key("ArrowDown");
    await key("Enter");
    expect(box()).toBeNull();
    expect(shows()).toBe("agent:tides");
  });

  test("it finds the way to the sessions agents had outside MOSS, while the sidebar has one", async () => {
    await mount();
    const listed = async () => { await key("k", mod()); await type("other sessions"); return rows().filter((r) => r === "Find other sessions"); };
    expect(await listed()).toEqual([]);
    await key("Escape");
    fireEvent.click(screen.getByText("an agent can be asked"));
    expect(await listed()).toEqual(["Find other sessions"]);
    expect(marked()).toBe("Find other sessions");
    await key("Enter");
    expect([box(), looked]).toEqual([null, ["outside"]]);
    fireEvent.click(screen.getByText("no agent can be asked"));
    expect(await listed()).toEqual([]);
  });

  test("a slash in the empty field lists what to narrow by; one taken stands before the field, and Backspace takes it off", async () => {
    await mount();
    await key("k", mod());
    await type("/");
    expect(rows()).toEqual(["Archived", "Beta", "Studio", "harbour", "Harbour town", "old", "panels"]);
    await type("/bet");
    await key("Enter");
    expect(field().value).toBe("");
    // Its sessions alone: no action, no setting.
    expect(rows()).toEqual(["Tide tables"]);
    expect(screen.getByRole("button", { name: "Don't filter by Beta" }).textContent).toBe("Beta");
    await type("panels");
    expect(rows()).toEqual([]);
    // One kept out of the latest is what its filter lists.
    await type("");
    await key("Backspace");
    await type("/");
    await key("Enter");
    expect(rows()).toEqual(["Old colours"]);
    await type("");
    await key("Backspace");
    expect(rows()).toHaveLength(9);
    // Escape leaves the filters, then the window.
    await type("/");
    await key("Escape");
    expect(box()).not.toBeNull();
    await key("Escape");
    expect(box()).toBeNull();
  });

  test("a row's own actions open with their keys or its dots; what they do is asked of the engine, and the search stays for the ones that change the list", async () => {
    const asked: unknown[] = [];
    await mount({ answers: { "session.organize": (p) => { asked.push(p); return {}; } } });
    await key("k", mod());
    await key("Enter", { altKey: true });
    const items = () => screen.getAllByRole("menuitem").map((e) => e.textContent);
    expect(items()).toEqual(["Open", "Open in its own window", "Pin", "Archive"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Pin" })); await settle(5); });
    expect(asked).toEqual([{ id: "panels", edit: { pinned: true } }]);
    expect(document.activeElement === field()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Actions for The panels" }));
    await key("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(box()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for The panels" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in its own window" }));
    expect(went).toContainEqual({ op: "open", session: "panels" });
    expect(box()).toBeNull();
  });

  test("an action the engine refuses says why in the window, and goes when the next one is taken", async () => {
    let refuses = true;
    await mount({ answers: { "session.organize": () => { if (refuses) throw new Error("session.organize: That session is on an environment that is off."); return {}; } } });
    await key("k", mod());
    const pin = async () => {
      await key("Enter", { altKey: true });
      await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Pin" })); await settle(20); });
    };
    await pin();
    expect(box()!.querySelector("[role=alert]")?.textContent).toBe("That session is on an environment that is off.");
    refuses = false;
    await pin();
    expect(box()!.querySelector("[role=alert]")).toBeNull();
  });

  test("Tab turns what is typed into a new session's first message, in the window itself, and back", async () => {
    let words: { words: string; onWords(w: string): void } | undefined;
    COMPONENTS.New = ({ props }) => { words = props.compose as typeof words; return <textarea aria-label="message" value={words?.words} onChange={(e) => words!.onWords(e.target.value)} />; };
    await mount({ entries: [entry("moss/canvas", "main", "New", "new")] });
    await key("k", mod());
    await type("Draw the harbour");
    await key("Tab");
    const message = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "message" });
    expect(message.value).toBe("Draw the harbour");
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.change(message, { target: { value: "Draw the harbour at night" } });
    message.focus();
    await key("Tab");
    expect(field().value).toBe("Draw the harbour at night");
    expect(document.activeElement === field()).toBe(true);
    // With nowhere to write it there is no such key.
    cleanup(); sessionStorage.clear();
    await mount();
    await key("k", mod());
    expect(box()!.textContent).not.toContain("Compose");
  });

  test("a Return that takes a word of an input method chooses nothing", async () => {
    await mount();
    await key("k", mod());
    await type("tide");
    await key("Enter", { isComposing: true, keyCode: 229 });
    expect(box()).not.toBeNull();
    expect(shows()).toBe("agent:panels");
  });

  test("an archived session is found, a setting opens on its page, an action is done inside the press", async () => {
    await mount();
    await key("k", mod());
    await type("old colours");
    expect(rows()).toEqual(["Old colours"]);
    await type("default model");
    expect(box()!.textContent).toContain("Opus");
    await key("Enter");
    expect(shows()).toContain('settings:{"section":"models","item":"model.default"}');
    await key("k", mod());
    await type("dark");
    const row = screen.getByRole("option");
    fireEvent.click(row);
    // No waiting between the press and what it does.
    expect(looked).toEqual(["dark"]);
  });

  test("the left and right arrows at the field's ends change the kind; a kind with nothing offers to search all", async () => {
    await mount();
    await key("k", mod());
    const on = () => document.querySelector('.cl-search__kind[aria-pressed="true"]')!.textContent;
    await key("ArrowRight");
    expect([on(), rows()]).toEqual(["Sessions", ["The panels", "Tide tables", "Old colours", "Lead"]]);
    await key("ArrowRight");
    expect([on(), rows()]).toEqual(["Projects", ["Harbour town"]]);
    await type("panels");
    expect(box()!.textContent).toContain("No results in Projects");
    fireEvent.click(screen.getByText("Search all"));
    expect(rows()).toEqual(["The panels"]);
    await act(async () => { field().setSelectionRange(0, 0); });
    await key("ArrowLeft");
    expect(on()).toBe("Settings");
  });

  test("words said in a session come from the engine a moment later, and are asked for again while it still reads", async () => {
    PACE.typedMs = 1; PACE.againMs = 5;
    const asked: string[] = [];
    await mount({ answers: { "session.search": ({ query }) => {
      asked.push(query);
      return { hits: asked.length < 2 ? [] : [{ session: "tides", at: 1, by: "person", text: "put the lantern by the water" }], old: [{ id: "o1", title: "Before it all", at: 5 }], reading: asked.length < 2, cut: false };
    } } });
    await key("k", mod());
    await type("lantern", 40);
    expect(asked).toEqual(["lantern", "lantern"]);
    expect(rows()).toEqual(["Before it all", "Tide tables"]);
    expect(box()!.textContent).toContain("You: put the lantern by the water");
    expect(box()!.textContent).toContain("From before MOSS");
    await key("Enter");
    expect(shows()).toBe('archive:{"session":"o1","title":"Before it all"}');
  });

  test("one letter of an alphabet asks the engine nothing yet; one Japanese sign is a word and does", async () => {
    PACE.typedMs = 1;
    const asked: string[] = [];
    await mount({ answers: { "session.search": ({ query }) => { asked.push(query); return { hits: [{ session: "tides", at: 1, by: "person", text: "灯の場所" }], old: [], reading: false, cut: false }; } } });
    await key("k", mod());
    for (const letter of ["l", "д", "λ", "س"]) await type(letter, 20);
    expect(asked).toEqual([]);
    await type("灯", 20);
    expect(asked).toEqual(["灯"]);
    expect(rows()).toEqual(["Tide tables"]);
  });

  test("a bot's files are found by the bot's name", async () => {
    PACE.typedMs = 1;
    const items = [{ id: "f1", name: "chart.png", kind: "picture", at: 9, computer: "Studio", bot: { id: "juniper", name: "Juniper" } }];
    await mount({ answers: { "library.list": () => ({ items, more: false, asking: false }) }, entries: [entry("moss/library", "main", "Library", "library")] });
    await key("k", mod());
    await type("juniper", 30);
    expect(rows()).toEqual(["chart.png"]);
  });

  test("a limited search and a first library page are marked even when no session matched", async () => {
    PACE.typedMs = 1;
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, name: `lantern-${i}.png`, kind: "picture", at: i, computer: "Studio" }));
    await mount({ answers: {
      "session.search": () => ({ hits: [], old: [], reading: false, cut: true }),
      "library.list": () => ({ items, more: true, asking: false }),
    }, entries: [entry("moss/library", "main", "Library", "library")] });
    await key("k", mod()); await type("lantern", 30);
    expect(screen.getByText("Some older messages weren’t searched.")).toBeTruthy();
    expect(screen.getByText(/Only some matches/)).toBeTruthy();
  });

  test("environments that couldn't be asked are named under what was found", async () => {
    PACE.typedMs = 1;
    await mount({ answers: { "session.search": () => ({ hits: [], old: [], reading: false, cut: false, away: ["Laptop", "Studio"] }) } });
    await key("k", mod()); await type("lantern", 30);
    expect(screen.getByText("Laptop and Studio can't be reached now, so what was said there may be missing.")).toBeTruthy();
  });

  test("words found in a session open it at that message, each press anew; from anywhere else it opens as ever", async () => {
    PACE.typedMs = 1;
    const at: unknown[] = [];
    COMPONENTS.Tab = ({ props }) => { const now = JSON.stringify(props.found); useEffect(() => { at.push(now === undefined ? undefined : JSON.parse(now)); }, [now]); return <div data-stands="agent">{(props.params as { session: string }).session}</div>; };
    await mount({ answers: { "session.search": () => ({ hits: [{ session: "tides", seq: 41, at: 1, by: "agent", text: "the lantern" }], old: [], reading: false, cut: false }) } });
    const pick = async () => { await key("k", mod()); await type("lantern", 30); await key("Enter"); };
    await pick(); await pick();
    expect(shows()).toBe("agent:tides");
    expect(at.filter((x) => x !== undefined)).toEqual([{ seq: 41, ask: 1 }, { seq: 41, ask: 2 }]);
    fireEvent.click(screen.getByText("go plugins"));
    await act(() => settle(5));
    at.length = 0;
    await key("[", mod());
    expect(shows()).toBe("agent:tides");
    expect(at).toEqual([undefined]);
  });

  test("files are searched where a page for them is there; one whose environment is off leads to its session", async () => {
    PACE.typedMs = 1;
    const items = [{ id: "f1", name: "tide-chart.png", kind: "picture", at: 9, session: "tides", computer: "Studio" }, { id: "f2", name: "tide-notes.md", kind: "document", at: 8, session: "tides", computer: "Beta", off: true }, { id: "f3", name: "own-list.csv", kind: "sheet", at: 7, own: { folder: "" }, computer: "Studio" }];
    const answers = { "library.list": () => ({ items, more: false, asking: false }) };
    await mount({ answers });
    await key("k", mod());
    expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
    cleanup(); sessionStorage.clear();
    await mount({ answers, entries: [entry("moss/library", "main", "Library", "library")] });
    await key("k", mod());
    await type("tide-", 30);
    expect(rows()).toEqual(["tide-chart.png", "tide-notes.md"]);
    await key("Enter");
    expect(shows()).toBe('library:{"item":"f1","title":"Library"}');
    await key("k", mod());
    await type("tide-notes", 30);
    await key("Enter");
    expect(shows()).toBe("agent:tides");
    // One the person made themselves has no session.
    await key("k", mod());
    await type("own-list", 30);
    expect(screen.getByRole("option").textContent).toContain("Yours");
    await key("Enter");
    expect(shows()).toBe('library:{"item":"f3","title":"Library"}');
  });

  test("files are pictures side by side on their own tab, and the marked one's picture stands beside the list elsewhere; each is asked for once", async () => {
    PACE.typedMs = 1;
    const items = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, name: `tide-${i}.png`, kind: "picture", at: 100 - i, session: "tides", computer: "Studio" }));
    const asked: string[] = [], opened: unknown[] = [];
    await mount({ entries: [entry("moss/library", "main", "Library", "library")], answers: {
      "library.list": () => ({ items, more: false, asking: false }),
      "library.preview": ({ id }) => { asked.push(id); return id === "f1" ? { text: "first lines" } : { picture: "AAAA" }; },
      "library.open": (p) => { opened.push(p); return {}; },
    } });
    await key("k", mod());
    await act(() => settle(20));
    expect(rows().slice(0, 2)).toEqual(["tide-0.png", "tide-1.png"]);
    expect(document.querySelector(".cl-search__beside img")!.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
    await key("ArrowRight");
    await act(() => settle(20));
    const tiles = () => [...document.querySelectorAll(".cl-search__tile")];
    expect(tiles()).toHaveLength(6);
    expect(document.querySelector(".cl-search__beside")).toBeNull();
    expect(tiles()[1]!.querySelector(".cl-search__text")!.textContent).toBe("first lines");
    await key("ArrowDown");
    expect(tiles().findIndex((t) => t.getAttribute("aria-selected") === "true")).toBe(4);
    await key("Enter", { altKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Show in its folder" }));
    expect(opened).toEqual([{ id: "f4", action: "reveal" }]);
    expect([...asked].sort()).toEqual(["f0", "f1", "f2", "f3", "f4", "f5"]);
  });

  test("what runs on a schedule has its own tab once its page is there, and leads to it", async () => {
    await mount();
    await key("k", mod());
    expect(screen.queryByRole("button", { name: "Scheduled" })).toBeNull();
    cleanup(); sessionStorage.clear();
    await mount({ entries: [entry("moss/canvas", "main", "Routines", "routines")], answers: { "coderoutines.list": () => ({ routines: [
      { id: "r1", name: "Morning report", computer: "Studio", state: "active" }, { id: "r2", name: "Weekly tidy", computer: "Beta", state: "paused" },
    ] }) } });
    await key("k", mod());
    await act(() => settle(20));
    fireEvent.click(screen.getByRole("button", { name: "Scheduled" }));
    expect(rows()).toEqual(["Morning report", "Weekly tidy"]);
    expect(box()!.textContent).toContain("Beta · Paused");
    await key("Enter");
    expect(shows()).toBe("routines:{}");
  });

  test("a card that waits in a session doesn't hold the search, which names the session; a question over the window does", async () => {
    const { approvals } = await mount();
    await act(async () => { approvals.set([card("search-1", { session: "tides" } as never)] as never); await settle(5); });
    await key("k", mod());
    expect(screen.getAllByRole("option")[1]!.textContent).toContain("Needs you");
    await act(async () => { approvals.set([card("search-2", { session: undefined } as never)] as never); await settle(5); });
    expect(box()).toBeNull();
  });

  test("while a card is in view the search has the free part above or below it, and with neither tall enough it lies over the window", () => {
    // Only where the frames stand matters here, so the window is stood in for.
    const window = (...at: [top: number, height: number][]) => ({ querySelectorAll: () => at.map(([top, height]) => ({ closest: () => null, getBoundingClientRect: () => ({ top, height, width: height, bottom: top + height }) })) }) as unknown as Element;
    expect(freeRoom(window([500, 100], [610, 30], [0, 0]), 53, 790)).toEqual({ top: 53, height: 500 - 53 - 12 });
    // Pinned under the bar.
    expect(freeRoom(window([60, 100], [170, 30]), 53, 790)).toEqual({ top: 212, height: 790 - 212 });
    expect(freeRoom(window([53 + LEAST_ROOM, 400]), 53, 790)).toBeUndefined();
    expect(freeRoom(window(), 53, 790)).toBeUndefined();
  });
});

describe("back and forward", () => {
  test("the keys walk the places the window showed; at an end nothing happens", async () => {
    await mount();
    await key("k", mod()); await type("tide"); await key("Enter");
    fireEvent.click(screen.getByText("go plugins"));
    await act(() => settle(5));
    expect(shows()).toBe("plugins:{}");
    await key("[", mod());
    expect(shows()).toBe("agent:tides");
    fireEvent.click(screen.getByText("sidebar back"));
    await act(() => settle(5));
    expect(shows()).toBe("agent:panels");
    expect(screen.getByText<HTMLButtonElement>("sidebar back").disabled).toBe(true);
    await key("[", mod());
    expect(shows()).toBe("agent:panels");
    await key("]", mod()); await key("]", mod()); await key("]", mod());
    expect(shows()).toBe("plugins:{}");
  });

  test("Settings is a place: Back closes it, Forward opens it again; the search opens over it, and Escape then closes only the search", async () => {
    await mount();
    await key("k", mod()); await type("settings");
    fireEvent.click(screen.getAllByRole("option").find((r) => r.querySelector(".cl-search__title")!.textContent === "Settings")!);
    await act(() => settle(20));
    expect(shows()).toContain("settings:");
    await key("k", mod());
    expect(document.activeElement === field()).toBe(true);
    await key("Escape");
    expect(box()).toBeNull();
    expect(shows()).toContain("settings:");
    await key("[", mod());
    expect(shows()).toBe("agent:panels");
    await key("]", mod());
    expect(shows()).toContain("settings:");
  });

  test("with the sidebar hidden the two buttons stand in the bar; a window of one session has none", async () => {
    await mount({ start: { route: { route: "agent", params: { session: "panels" } }, sidebarHidden: true } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(true);
    cleanup(); sessionStorage.clear();
    await mount({ props: { session: "panels" } });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    // Another session is the main window's to show.
    await key("k", mod()); await type("tide"); await key("Enter");
    expect(went).toContainEqual({ op: "main", session: "tides" });
  });

  test("on Windows the signs of Return and Backspace are drawn: their font is one the window would stand still for", async () => {
    const was = Object.getOwnPropertyDescriptor(navigator, "platform");
    const as = (platform: string) => Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
    const menu = () => render(<ChoiceMenu label="Session" side="start" opener={{ current: null }} sections={[{ items: [{ id: "archive", label: "Archive", hotkey: "Backspace" }] }]} onClose={() => {}} />).container.querySelector(".cl-menu__end")!;
    try {
      as("Win32");
      await mount();
      await key("k", { ctrlKey: true });
      expect(box()!.textContent).not.toMatch(/[\u2300-\u23ff\u21b5\u2700-\u27bf]/);
      expect(document.querySelectorAll(".cl-search__return .cl-search__sign, .cl-search__caps .cl-search__sign").length).toBeGreaterThan(1);
      cleanup();
      expect([menu().textContent, menu().querySelector("svg") !== null]).toEqual(["", true]);
      cleanup();
      as("MacIntel");
      await mount();
      await key("k", { metaKey: true });
      expect(document.querySelector(".cl-search__return")!.textContent).toBe("\u21b5");
      cleanup();
      expect(menu().textContent).toBe("\u232b");
    } finally { if (was === undefined) Reflect.deleteProperty(navigator, "platform"); else Object.defineProperty(navigator, "platform", was); }
  });
});
