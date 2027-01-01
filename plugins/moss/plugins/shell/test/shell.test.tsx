// The default shell on the runtime: routes, the panels each tab offers (the owner's item 90), the dialog layer and its
// card rule, the tab it ships and its page that starts a session. MOSS Code's window has no bots (spec §9.4, G8): a
// kept route that names a bot is dropped. The other parts stand in as stubs that show the props their spots got.
import { onMac } from "../client/panel-keys";
import { type TestEntry as UiEntry, card, emitLayerMessage, fakeApi, fakeApprovals, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import type { EntryComponent } from "../client/local";
import { catalogSpot } from "@waifucave/moss-plugin-sdk/ui/testing";
import { Spot, useTabTitle } from "@waifucave/moss-plugin-sdk/ui";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { OverGround } from "@waifucave/moss-plugin-sdk/window-over";
import { Held } from "../client/held";
import { AgentStatus, AgentTab } from "../client/Tabs";
import { LISTING } from "../client/data";
import { WindowShell } from "../client/WindowShell";
import { keptRouteOf, newestCoding, Shell, startRoute, type ShellStart } from "../client/Shell";
import { agentsHere } from "../client/NewSession";
import type { PageHost } from "../client/page-host";

afterEach(cleanup);
// What a part keeps across a reload is the window's session storage: each test starts with none.
afterEach(() => sessionStorage.clear());

const s = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "agent", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra });
const SESSIONS = [
  s("agent-1", { parent: "s_alpha", bot: "alpha", backend: "Codex", title: "Fix the dates", status: "prompting" }),
  s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "The panels", backend: "Codex", startedAt: 5 }),
  s("code-0", { kind: "coding", root: "home/Studio/projects/old", title: "Older", backend: "moss-code", startedAt: 1 }),
];

/** A stub that shows which spot it fills and the props it got (functions by name). */
const stub = (label: string): EntryComponent => ({ props }) => (
  <div data-stub={label}>{`${label} ${JSON.stringify(props, (k, v) => (typeof v === "function" ? `fn:${k}` : k === "header" ? undefined : v))}`}</div>
);
const SidebarStub: EntryComponent = ({ props }) => (
  <nav data-stub="sidebar">
    {JSON.stringify(props.route)}
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "new", params: {} })}>
      go start one
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "agent", params: { session: "code-1" } })}>
      go code
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "agent", params: { session: "code-new" } })}>
      go new
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "agent", params: { session: "code-0" } })}>
      go older
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "agent", params: { session: "agent-1" } })}>
      go agent
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "settings", params: {} })}>
      go settings
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "bot", params: { bot: "alpha" } })}>
      go alpha
    </button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "plugins", params: {} })}>
      go plugins
    </button>
    <button type="button" onClick={() => void (props.onClose as ((id: string) => unknown) | undefined)?.("code-1")}>
      close code-1
    </button>
    <button type="button" onClick={() => void (props.onClose as ((id: string) => unknown) | undefined)?.("code-other")}>
      close other
    </button>
  </nav>
);

let browserHost: PageHost | undefined;
let closeTerminal: (() => Promise<void>) | undefined;
afterEach(() => { closeTerminal = undefined; });
/** Called as the second stand-in editor is about to let go of its changes, the last of the two to do so. */
let docsLetGo: (() => void) | undefined;
const COMPONENTS: Record<string, EntryComponent> = {
  Shell: Shell as EntryComponent,
  AgentTab: AgentTab as EntryComponent,
  Sidebar: SidebarStub,
  Conversation: stub("conversation"),
  Composer: stub("composer"),
  Column: stub("panel:session"),
  // A plugin frame (its mount is how the core tells the shell it holds unsaved work).
  Terminal: (p) => {
    const control = (p.props.single as { control?: { current: unknown } } | undefined)?.control;
    useEffect(() => {
      if (!control || !closeTerminal) return;
      control.current = { close: closeTerminal };
      return () => { control.current = null; };
    }, [control]);
    return <>{stub("panel:terminal")(p)}<iframe data-moss-mount="m-term" title="terminal frame" /></>;
  },
  Changes: ({ props }) => <button type="button" onClick={() => (props.onOpenFile as ((p: string) => void) | undefined)?.("src/a.ts")}>open the file</button>,
  Files: stub("panel:files"),
  ChangesAsked: stub("panel:diff"),
  /** A conversation whose steps changed two files, with the box's two presses. */
  EditsConversation: ({ props }) => {
    const open = props.onOpenChanges as ((files: string[], file?: string, made?: object[]) => void) | undefined;
    return open === undefined ? <span>no way to the changes</span> : (
      <>
        <button type="button" onClick={() => open(["src/a.ts", "src/b.ts"])}>View changes</button>
        <button type="button" onClick={() => open(["src/a.ts", "src/b.ts"], "src/b.ts", [{ call: "c1", path: "src/b.ts" }])}>b.ts</button>
      </>
    );
  },
  LinkedColumn: ({ props }) => (
    <>
      <button type="button" onClick={() => (props.onOpenPanel as (k: string) => void)("diff")}>open the changes</button>
      <button type="button" onClick={() => (props.onOpenAgent as (id: string) => void)("agent-1")}>open the agent</button>
      <button type="button" onClick={() => (props.onOpenAddress as (url: string) => void)("http://localhost:5173/")}>open the server</button>
      <button type="button" onClick={() => (props.onShowMessage as (seq: number) => void)(42)}>go to the answer</button>
    </>
  ),
  Settings: stub("main:settings"),
  Editing: () => <iframe data-moss-mount="m-term" title="an editor on a page" />,
  Browser: stub("panel:browser"),
  // A browser view that tells the shell's page host which pages the session's browser holds (a bot opened two).
  BrowserPages: ({ props }) => {
    const pages = props.pages as { onList?: (l: string[]) => void } | undefined;
    useEffect(() => pages?.onList?.(["p1", "p2"]), []);
    return <div data-stub="panel:browser-pages" />;
  },
  // One that keeps what the shell's page host gives the browser panel in front.
  BrowserHost: ({ props }) => { const pages = props.pages as PageHost | undefined; if (pages?.tab !== undefined) browserHost = pages; return null; },
  Dead: () => <iframe data-moss-entry="juniper#browser" />,
  Status: stub("status"),
  Sheets: stub("panel:sheets"),
  // A document panel that names its tab after the file it has open (`useTabTitle`), and renames it on a press.
  NamedSheets: ({ props }) => {
    const [file, setFile] = useState("Budget.xlsx");
    useTabTitle(file);
    return <button type="button" data-rename="" data-request={props.documentId as string | undefined} onClick={() => setFile("Quarterly budget forecast 2026.xlsx")}>rename</button>;
  },
  // Pages whose view says their titles, one with its site's icon.
  BrowserIconPages: ({ props }) => {
    const pages = props.pages as { onList?: (l: string[]) => void; onInfo?: (i: Record<string, unknown>) => void } | undefined;
    useEffect(() => {
      pages?.onList?.(["p1", "p2"]);
      pages?.onInfo?.({ p1: { title: "Example Domain", url: "https://example.com/", loading: false, held: false, icon: "data:image/png;base64,iVBORw0KGgo=" }, p2: { title: "No icon here", url: "https://example.org/", loading: false, held: false } });
    }, []);
    return <div data-stub="panel:browser-pages" />;
  },
  // A second one beside it.
  KeptDocs: ({ props }) => {
    useEffect(() => { if (props.closing === true) setTimeout(() => { docsLetGo?.(); emitLayerMessage({ type: "child-hold", child: "m-docs", held: false }); }, 60); }, [props.closing]);
    return <iframe data-moss-mount="m-docs" title="another editor" data-closing={props.closing === true || undefined} />;
  },
  // An editor whose changes have a copy: told that the person closes it, it lets the copy go and holds nothing any more.
  KeptSheets: ({ props }) => {
    useEffect(() => { if (props.closing === true) setTimeout(() => emitLayerMessage({ type: "child-hold", child: "m-kept", held: false }), 20); }, [props.closing]);
    return <iframe data-moss-mount="m-kept" title="an editor" data-tab={String(props.tab)} data-private={String(props.privateChat)} data-closing={props.closing === true || undefined} />;
  },
  Notes: stub("panel:notes"),
  StartPage: stub("main:start"),
  NewPage: stub("main:new"),
  PageBar: stub("page.bar:start"),
  // A start page that throws as it is first drawn, and one that throws later (on a press).
  StartThrows: () => { throw new Error("the start page broke"); },
  StartThrowsLater: () => {
    const [broken, setBroken] = useState(false);
    if (broken) throw new Error("the start page broke later");
    return <button type="button" data-stub="break-start" onClick={() => setBroken(true)}>break</button>;
  },
  Corner: ({ props }) => (
    <button type="button" data-stub="corner" onClick={() => (props.navigate as (r: unknown) => void)({ route: "start", params: { session: props.session } })}>{`corner ${props.session} ${props.kind}`}</button>
  ),
};

const entry = (pluginId: string, spot: string, component: string, extra: Partial<UiEntry> = {}): UiEntry => ({ pluginId, id: extra.id ?? `${spot}${extra.key ? `:${extra.key}` : ""}`, spot, component, source: "bundled", enabledAt: 0, ...extra });

const ENTRIES: UiEntry[] = [
  entry("moss/shell", "app.root", "Shell"),
  entry("moss/shell", "main", "AgentTab", { key: "agent" }),
  entry("moss/shell", "panel", "AgentTab", { key: "agent", when: { session: "agent" } }),
  entry("moss/sidebar", "sidebar", "Sidebar"),
  entry("moss/conversation", "conversation", "Conversation"),
  entry("moss/composer", "composer", "Composer"),
  entry("moss/panel", "panel", "Column", { key: "session", when: { session: ["coding", "agent"] } }),
  entry("moss/panel-terminal", "panel", "Terminal", { key: "terminal", when: { session: "coding" } }),
  entry("moss/settings", "main", "Settings", { key: "settings" }),
];

/** The plugin's own settings the next `mount` starts with (the side panel's kept width is one). */
let startSettings: Record<string, unknown> = {};
afterEach(() => { startSettings = {}; });

/** Held back by a test: the sessions list answers only after it is released. */
let listGate: Promise<void> | undefined;

async function mount(start?: ShellStart, extra: UiEntry[] = [], sessions: SessionView[] = SESSIONS, onWatch?: (listener: (v: SessionView) => void) => void, shellProps: Record<string, unknown> = {}, handlers: Record<string, (params: any) => unknown> = {}, sessionsApi: Record<string, unknown> = {}) {
  const core = fakeCore({ "session.interrupt": () => ({ ok: true }), "session.stop": () => ({ ok: true }), ...handlers });
  const approvals = fakeApprovals();
  const api = fakeApi({
    settings: startSettings,
    sessions: { list: async () => { await listGate; return sessions; }, get: async (id: string) => sessions.find((x) => x.id === id)!, watch: (l: (v: SessionView) => void) => { onWatch?.(l); return () => undefined; }, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, ...sessionsApi } as never,
  });
  let notifyWidth: (() => void) | undefined;
  let notifyShard: (() => void) | undefined;
  api.settings.watch = (key, listener) => {
    if (key === "panelWidth") notifyWidth = () => listener("panelWidth");
    if (key === "appearance.shard") notifyShard = () => listener("appearance.shard");
    return () => {};
  };
  const runtime = runtimeWith({
    spot: catalogSpot,
    entries: [...ENTRIES, ...extra],
    component: (_p, name) => COMPONENTS[name],
    api: () => api,
    core: () => core,
    approvals,
    sessionKind: (id) => sessions.find((x) => x.id === id)?.kind,
  });
  const tree = (extraProps: Record<string, unknown>) => (
    <TestLayer runtime={runtime}>
      <Spot name="app.root" props={start ? { start, ...extraProps } : extraProps} />
    </TestLayer>
  );
  const rendered = render(tree(shellProps));
  await act(() => settle(20));
  /** The window's `act` prop arriving after it has drawn (what a plugin frame's `shell.openPanel` becomes). */
  const send = async (extraProps: Record<string, unknown>) => { rendered.rerender(tree(extraProps)); await act(() => settle(20)); };
  return { core, approvals, send, api, changedWidth: () => notifyWidth?.(), changedShard: () => notifyShard?.() };
}

/** The shown tab's name: the selected tab of the strip in the title bar. */
const title = () => document.querySelector(".cl-window__bar .cl-tab[data-selected] .cl-tab__title")?.textContent ?? null;
/** The bar's buttons: the shortcuts something fills, then the panel button (none when the tab has no panels). */
/** The shortcuts in the panel's row: none (the bar draws them, only while the panel is closed). */
const rowShortcuts = () => [...document.querySelectorAll(".cl-panel-tabs [data-shortcut]")].map((b) => b.getAttribute("aria-label"));
/** The tab types the row's + offers (its menu, opened from the keyboard and closed again). */
const plusTypes = () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "New tab" }), { key: "Enter" });
  const types = [...document.querySelectorAll("[data-new-tab-type]")].map((b) => b.textContent);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  return types;
};
const toggles = () => [...document.querySelectorAll(".cl-panel-toggles .cl-panel-toggle:not(.cl-panel-toggle--slot)")].map((b) => b.getAttribute("aria-label"));
const stubText = (label: string) => document.querySelector(`[data-stub="${label}"]`)?.textContent ?? null;

describe("an agent's live tab, its state", () => {
  const state = (extra: Partial<SessionView>) => {
    cleanup();
    render(<TestLayer runtime={runtimeWith({ api: () => fakeApi({}) })}><AgentStatus session={s("a", extra)} /></TestLayer>);
    return document.querySelector(".cl-agent-tab__state")!.textContent;
  };
  test("a failure is named before the status; a plain idle one waits for you", () => {
    expect(state({ failure: "crashed" })).toBe("Crashed");
    expect(state({ failure: "sign-in" })).toBe("Needs sign-in");
    expect(state({ failure: "error" })).toBe("Failed");
    expect(state({})).toBe("Waiting for you");
    // The failure stays on the session while its next turn runs: that reads as the live word; `ready` is no turn.
    expect(state({ status: "prompting", failure: "crashed" })).toBe("Working");
    expect(state({ status: "ready", failure: "sign-in" })).toBe("Needs sign-in");
    expect(state({ status: "prompting" })).toBe("Working");
  });
});

describe("the shell's session list when the window opens before the core answers", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const fast = async (run: () => Promise<void>) => {
    const real = LISTING.delayMs;
    const realLate = LISTING.lateMs;
    LISTING.delayMs = () => 5;
    // A watch counts as opened late after this long (a seam for the unit): the rows' late opens take longer.
    LISTING.lateMs = 10;
    try { await run(); } finally { LISTING.delayMs = real; LISTING.lateMs = realLate; }
  };
  test("a window whose first listing fails and whose watch opens late starts on the start page, and a session opened from the sidebar afterwards gets the coding panels and a title that arrive through the late-opened watch and the listing after it", async () => {
    await fast(async () => {
      let lists = 0;
      let opens = 0;
      let open!: () => void;
      const gate = new Promise<void>((r) => { open = r; });
      let deliver: ((v: SessionView) => void) | undefined;
      const code = s("code-new", { kind: "coding", root: "home/Studio/projects/x", startedAt: 9 });
      await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, {}, {
        // The first listing fails; the second answers before the watch is open; the one after the open has the session.
        list: async () => { ++lists; if (lists === 1) throw new Error("not connected yet"); return lists >= 3 ? [code] : []; },
        watch: (l: (v: SessionView) => void) => {
          opens++;
          // The watch could not open at first: nothing it was handed is called until it opens (the SDK opens it again by itself).
          deliver = (v) => { if (opened) l(v); };
          let opened = false;
          return Object.assign(() => undefined, { opened: gate.then(() => { opened = true; }), ended: new Promise<string>(() => undefined) });
        },
      });
      await act(() => wait(80));
      expect(document.querySelector('[class*="cl-new-session"]')).not.toBeNull();
      expect(lists).toBe(2);
      await act(async () => { deliver!(s("lost", { kind: "coding", root: "home/Studio/projects/y", startedAt: 8 })); });
      open();
      await act(() => wait(40));
      // The open settled after a listing had answered: the list was read again, and now holds the session.
      expect(opens).toBe(1);
      expect(lists).toBe(3);
      fireEvent.click(screen.getByRole("button", { name: "go new" }));
      await act(() => settle(20));
      expect(toggles()).toEqual(expect.arrayContaining(["Terminal"]));
      expect(title()).toBe("Untitled session");
      await act(async () => deliver!({ ...code, title: "Named later" }));
      expect(title()).toBe("Named later");
      await act(async () => deliver!({ ...code, chat: {}, title: "" }));
      expect(title()).toBe("New chat");
    });
  });

  test("a watch that opens on its first try (a few milliseconds) leaves the listing at one call: the list is not read again", async () => {
    let lists = 0;
    await mount(undefined, [], SESSIONS, undefined, {}, {}, {
      list: async () => { lists++; return SESSIONS; },
      watch: () => Object.assign(() => undefined, { opened: wait(5), ended: new Promise<string>(() => undefined) }),
    });
    await act(() => wait(60));
    expect(lists).toBe(1);
  });

  test("a listing that fails is asked again; the window does not go to the start page on a failure", async () => {
    await fast(async () => {
      let lists = 0;
      await mount(undefined, [], SESSIONS, undefined, {}, {}, { list: async () => { if (++lists < 3) throw new Error("busy"); return SESSIONS; } });
      // Still loading after the first failure: no start page decided.
      expect(document.querySelector('[class*="cl-new-session"]')).toBeNull();
      await act(() => wait(80));
      expect(lists).toBe(3);
      expect(document.querySelector('[class*="cl-new-session"]')).toBeNull();
      expect(stubText("conversation")).toContain('"session":"code-1"');
    });
  });

  test("a route id the loaded list doesn't hold is asked for by id; one it finds gets its kind and title", async () => {
    const found = s("code-far", { kind: "coding", root: "home/Studio/projects/far", title: "Found by id", startedAt: 3 });
    const asked: string[] = [];
    await mount({ route: { route: "agent", params: { session: "code-far" } } }, [], SESSIONS, undefined, {}, {}, { get: async (id: string) => { asked.push(id); return id === "code-far" ? found : undefined; } });
    await act(() => settle(20));
    expect(asked).toContain("code-far");
    expect(toggles()).toContain("Terminal");
    expect(title()).toBe("Found by id");
  });
});

describe("the shell's session list", () => {
  test("a coding session started outside the window is known without a tab change: its tab gets the coding panels", async () => {
    let emit: ((v: SessionView) => void) | undefined;
    await mount({ route: { route: "agent", params: { session: "code-new" } } }, [], SESSIONS, (l) => (emit = l));
    expect(toggles()).not.toContain("Terminal");
    await act(async () => emit!(s("code-new", { kind: "coding", root: "home/Studio/projects/cli", title: "From the CLI", startedAt: 5 })));
    // Not a fixed wait: how long the list takes to reach the tab depends on the machine (a slow Windows runner missed 20 ms).
    await waitFor(() => expect(toggles()).toContain("Terminal"));
  });

  test("the Code side goes to the newest coding session", () => {
    const list = [s("code-a", { kind: "coding", startedAt: 1 }), s("code-c", { kind: "coding", startedAt: 9 }), s("code-b", { kind: "coding", startedAt: 4 }), s("agent-x", { kind: "agent", startedAt: 20 })];
    expect(newestCoding(list)?.id).toBe("code-c");
    expect(newestCoding([s("agent-x", { kind: "agent" })])).toBeUndefined();
    // A live one is preferred over a newer one that stopped; an archived one is never where the Code side goes.
    expect(newestCoding([...list, s("code-d", { kind: "coding", startedAt: 20, status: "stopped" }), s("code-e", { kind: "coding", startedAt: 30, archived: true })])?.id).toBe("code-c");
    // With none live, the newest that stopped.
    const ended = [s("code-d", { kind: "coding", startedAt: 20, status: "stopped" }), s("code-f", { kind: "coding", startedAt: 5, status: "stopped" }), s("code-e", { kind: "coding", startedAt: 30, archived: true })];
    expect(newestCoding(ended)?.id).toBe("code-d");
    expect(newestCoding([s("code-e", { kind: "coding", archived: true })])).toBeUndefined();
  });
});

describe("where the window starts, with no bots in it", () => {
  test("a first start opens the newest code session's tab; with none, the page that starts one", async () => {
    expect(startRoute(undefined)).toBeUndefined();
    expect(startRoute(SESSIONS)).toEqual({ route: "agent", params: { session: "code-1" } });
    expect(startRoute([])).toEqual({ route: "start", params: {} });
    await mount();
    expect(stubText("conversation")).toContain('"session":"code-1"');
    cleanup();
    await mount(undefined, [], []);
    expect(document.querySelector(".cl-new-session")).not.toBeNull();
  });

  test("the app's own asks go to their place in the window as it stands: Settings at a page over the open tab, a session to its tab", async () => {
    const was = COMPONENTS.Shell!;
    COMPONENTS.Shell = WindowShell as EntryComponent;
    try {
      await mount();
      fireEvent.click(screen.getByRole("button", { name: "go older" }));
      await act(() => settle(20));
      const older = stubText("conversation");
      const tabs = () => [...document.querySelectorAll(".cl-window__bar .cl-tab[data-tab]")].map((e) => e.getAttribute("data-tab"));
      const strip = tabs();
      await act(async () => { emitLayerMessage({ type: "command", name: "open-settings", args: { section: "moss/voice#settings" } }); await settle(20); });
      expect(document.querySelector(".cl-window__dialog")?.textContent).toContain('"section":"moss/voice#settings"');
      expect(stubText("conversation")).toBe(older);
      await act(async () => { emitLayerMessage({ type: "command", name: "open-session", args: { session: "code-1" } }); await settle(20); });
      expect(document.querySelector(".cl-window__dialog")).toBeNull();
      expect(stubText("conversation")).toContain('"session":"code-1"');
      expect(tabs()).toEqual(strip);
    } finally {
      COMPONENTS.Shell = was;
    }
  });

  test("with a window up over the page no key of the window's leaves the page, closes it or opens the search; hidden, they act again", async () => {
    const was = COMPONENTS.Shell!;
    COMPONENTS.Shell = WindowShell as EntryComponent;
    try {
      await mount();
      fireEvent.click(screen.getByRole("button", { name: "go older" }));
      await act(() => settle(20));
      const over = document.querySelector(".cl-window")!.appendChild(document.createElement("div"));
      over.innerHTML = '<div class="cl-over" role="dialog"></div>';
      const primary = onMac() ? { metaKey: true } : { ctrlKey: true };
      const down = (init: KeyboardEventInit) => async () => { fireEvent.keyDown(document.body, init); await act(() => settle(20)); };
      const asked = (name: string, args: Record<string, string> = {}) => async () => { await act(async () => { emitLayerMessage({ type: "command", name, args }); await settle(20); }); };
      const keys: [string, () => Promise<void>][] = [
        ["Ctrl+Tab", down({ key: "Tab", ctrlKey: true })], ["Back", down({ key: "[", ...primary })], ["Search", down({ key: "k", ...primary })],
        ["New tab", asked("tab-key", { chord: "new" })], ["Next tab", asked("tab-key", { chord: "next" })], ["Close tab", asked("tab-key", { chord: "close" })], ["New session", asked("open-new-session")],
      ];
      const now = () => JSON.stringify([stubText("conversation"), stubText("sidebar"), document.querySelector(".cl-window__bar .cl-tab[data-selected]")?.getAttribute("data-tab") ?? "none",
        document.querySelectorAll(".cl-window__bar .cl-tab[data-tab]").length, document.querySelectorAll('[role="dialog"]').length]);
      const moved: string[] = [];
      for (const [name, press] of keys) { const before = now(); await press(); if (now() !== before) moved.push(name); }
      expect(moved).toEqual([]);
      // (A window set aside for a card, or kept hidden in Settings, holds nothing back.)
      over.hidden = true;
      const before = now();
      await keys[1]![1]();
      expect(now()).not.toBe(before);
    } finally {
      COMPONENTS.Shell = was;
    }
  });

  test("a route the window kept from before (a bot's tab, its editor) is dropped: the window starts as on a first start, and doesn't break", async () => {
    expect(keptRouteOf({ route: "bot", params: { bot: "alpha" } })).toBeUndefined();
    expect(keptRouteOf({ route: "bot-editor", params: { bot: "alpha" } })).toBeUndefined();
    expect(keptRouteOf({ route: "settings", params: {} })).toEqual({ route: "settings", params: {} });
    expect(keptRouteOf({ route: "agent", params: { session: "code-0" } })).toEqual({ route: "agent", params: { session: "code-0" } });
    // An old window's session storage: Alpha's tab shown, Settings over it, her panels open.
    sessionStorage.setItem("moss.kept:moss/shell:shell.route", JSON.stringify({ route: "bot", params: { bot: "alpha" } }));
    sessionStorage.setItem("moss.kept:moss/shell:shell.under", JSON.stringify({ route: "bot", params: { bot: "alpha" } }));
    sessionStorage.setItem("moss.kept:moss/shell:shell.panels", JSON.stringify({ "bot:alpha": ["session", "browser"] }));
    await mount();
    expect(stubText("conversation")).toContain('"session":"code-1"');
    expect(document.querySelector(".cl-window__dialog")).toBeNull();
    expect(JSON.parse(sessionStorage.getItem("moss.kept:moss/shell:shell.under")!)).toBeNull();
    // A press that would go to a bot goes nowhere.
    fireEvent.click(screen.getByRole("button", { name: "go alpha" }));
    await act(() => settle(20));
    expect(stubText("conversation")).toContain('"session":"code-1"');
  });

  test("an act that names a bot (a plugin's `shell.go`) has no place here; the Code side goes to the newest session", async () => {
    const opened = await mount({ route: { route: "plugins", params: {} } });
    await opened.send({ act: { n: 1, act: { kind: "go", target: { bot: "alpha" } } } });
    expect(stubText("sidebar")).toContain('"route":"plugins"');
    await opened.send({ act: { n: 2, act: { kind: "go", target: { side: "code" } } } });
    expect(stubText("conversation")).toContain('"session":"code-1"');
  });
});

describe("the page that starts a session (spec §9.4)", () => {
  test("the agents installed here, MOSS's own first; a folder from the app's own dialog; Start starts it and shows its tab", async () => {
    const backends = [
      { id: "codex", name: "Codex", computers: [{ computer: "Studio", installed: true }] },
      { id: "gemini", name: "Gemini", computers: [{ computer: "Studio", installed: false }] },
      { id: "moss-code", name: "MOSS", computers: [{ computer: "Studio", installed: true }] },
      { id: "moss", name: "MOSS subagent", userStartable: false, computers: [{ computer: "Studio", installed: true }] },
    ];
    expect(agentsHere(backends, "Studio")).toEqual([
      { id: "moss-code", name: "MOSS", installed: true }, { id: "codex", name: "Codex", installed: true }, { id: "gemini", name: "Gemini", installed: false },
    ]);
    const started = s("code-new", { kind: "coding", title: "New", startedAt: 9 });
    const sessions = [...SESSIONS];
    const { core } = await mount({ route: { route: "start", params: {} } }, [], sessions, undefined, {}, {
      "agent.backends": () => ({ backends }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
      "ui.pick": () => ({ token: "pick-1", name: "projects" }),
      "agent.start": () => { sessions.push(started); return { session: "code-new" }; },
    });
    const radios = [...document.querySelectorAll<HTMLInputElement>(".cl-new-session__agent input")];
    expect(radios.map((r) => [r.value, r.checked, r.disabled])).toEqual([["moss-code", true, false], ["codex", false, false], ["gemini", false, true]]);
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await act(() => settle(20));
    expect(document.querySelector(".cl-new-session__folder-name")?.textContent).toBe("projects");
    fireEvent.click(radios[1]!);
    // Start waits for the new agent's options to answer.
    await act(() => settle(20));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(() => settle(20));
    expect(core.calls.find((c) => c.method === "ui.pick")?.params).toEqual({ kind: "folder", use: "agent.start" });
    expect(core.calls.find((c) => c.method === "agent.start")?.params).toEqual({ backend: "codex", root: "pick-1" });
    expect(stubText("sidebar")).toContain('{"route":"agent","params":{"session":"code-new"}}');
  });

  test("the new-session page draws each agent's mark (its plugin's icon, else the letter on its colour), preselects the agent last started, and offers the recent folders as tokens", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path fill="currentColor" d="M0 0h8v8z"/></svg>').toString("base64");
    const backends = [
      { id: "codex", name: "Codex", icon: { mediaType: "image/svg+xml", data: svg, at: 1 }, color: "#484FF6", computers: [{ computer: "Studio", installed: true }] },
      { id: "gemini", name: "Gemini", color: "#3488FB", computers: [{ computer: "Studio", installed: true }] },
      { id: "moss-code", name: "MOSS", computers: [{ computer: "Studio", installed: true }] },
    ];
    const { core } = await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, {
      "agent.backends": () => ({ backends }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
      "agent.recent": () => ({ backend: "gemini", folders: 2 }),
      "ui.pick": (p) => (p.recent === true ? { cancelled: true, recent: [{ token: "pick-a", name: "moss" }, { token: "pick-b", name: "site" }] } : { token: "pick-x", name: "x" }),
      "agent.start": () => ({ session: "code-1" }),
    });
    const rows = [...document.querySelectorAll(".cl-new-session__agent")];
    expect(rows.map((r) => r.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark"))).toEqual(["letter", "mask", "letter"]);
    expect(rows.map((r) => r.querySelector("input")?.checked)).toEqual([false, false, true]);
    expect(core.calls.find((c) => c.method === "ui.pick")?.params).toEqual({ kind: "folder", use: "agent.start", recent: true, dialog: false });
    fireEvent.click(screen.getByRole("button", { name: "site" }));
    await act(() => settle(20));
    expect(document.querySelector(".cl-new-session__folder-name")?.textContent).toBe("site");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(() => settle(20));
    expect(core.calls.find((c) => c.method === "agent.start")?.params).toEqual({ backend: "gemini", root: "pick-b" });
  });

  test("an agent whose models are known offers them: the last the person chose for THAT agent is preselected, a change goes to agent.start, and an agent with none known shows no picker", async () => {
    const backends = [
      { id: "codex", name: "Codex", computers: [{ computer: "Studio", installed: true }] },
      { id: "gemini", name: "Gemini", computers: [{ computer: "Studio", installed: true }] },
      { id: "moss-code", name: "MOSS", computers: [{ computer: "Studio", installed: true }] },
    ];
    const codex = { known: true, source: "command", models: [{ id: "c1", name: "Codex One", efforts: ["low", "high"], defaultEffort: "low" }, { id: "c2", name: "Codex Two", efforts: [] }] };
    const { core } = await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, {
      "agent.backends": () => ({ backends }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
      // Gemini was started last; codex has its own last choice in the per-agent memory.
      "agent.recent": () => ({ backend: "gemini", folders: 0, byBackend: [{ backend: "gemini" }, { backend: "codex", model: "c1", effort: "high" }] }),
      "agent.options": (p) => (p.backend === "codex" ? codex : { known: false, source: "unknown", models: [] }),
      "ui.pick": () => ({ token: "pick-1", name: "projects" }),
      "agent.start": () => ({ session: "code-9" }),
    });
    // Gemini (the last started) has no list known: no picker.
    expect(document.querySelectorAll(".cl-new-session__select").length).toBe(0);
    fireEvent.click([...document.querySelectorAll<HTMLInputElement>(".cl-new-session__agent input")].find((r) => r.value === "codex")!);
    await act(() => settle(20));
    const [model, effort] = [...document.querySelectorAll<HTMLSelectElement>(".cl-new-session__select")];
    expect([model!.value, effort!.value]).toEqual(["c1", "high"]);
    expect([...model!.options].map((o) => o.textContent)).toEqual(["Codex's own default", "Codex One", "Codex Two"]);
    fireEvent.change(model!, { target: { value: "c2" } });
    await act(() => settle(20));
    expect(document.querySelectorAll(".cl-new-session__select").length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await act(() => settle(20));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(() => settle(20));
    expect(core.calls.find((c) => c.method === "agent.start")?.params).toEqual({ backend: "codex", root: "pick-1", model: "c2" });
  });

  test("switching agent and pressing Start before the new agent's options answer sends nothing; the old agent's model never goes to the new one", async () => {
    const backends = [
      { id: "codex", name: "Codex", computers: [{ computer: "Studio", installed: true }] },
      { id: "moss-code", name: "MOSS", computers: [{ computer: "Studio", installed: true }] },
    ];
    let release: (() => void) | undefined;
    const own = { known: true, source: "catalog", models: [{ id: "moss/model-1", name: "Model 1", efforts: [] }], default: { model: "moss/model-1" } };
    const { core } = await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, {
      "agent.backends": () => ({ backends }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
      "agent.options": (p) => (p.backend === "codex" ? new Promise((r) => { release = () => r({ known: true, source: "command", models: [{ id: "c1", name: "C1", efforts: [] }] }); }) : own),
      "ui.pick": () => ({ token: "pick-1", name: "projects" }),
      "agent.start": () => ({ session: "code-9" }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await act(() => settle(20));
    expect((document.querySelector(".cl-new-session__select") as HTMLSelectElement).value).toBe("moss/model-1");
    fireEvent.click([...document.querySelectorAll<HTMLInputElement>(".cl-new-session__agent input")].find((r) => r.value === "codex")!);
    await act(() => settle(20));
    const start = screen.getByRole("button", { name: "Start" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(core.calls.some((c) => c.method === "agent.start")).toBe(false);
    release!();
    await act(() => settle(20));
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    await act(() => settle(20));
    expect(core.calls.find((c) => c.method === "agent.start")?.params).toEqual({ backend: "codex", root: "pick-1" });
  });

  test("a session's tab names its agent by the backend's display name, not its id, and falls back to the id for a backend with no name", async () => {
    await mount({ route: { route: "agent", params: { session: "code-0" } } }, [], SESSIONS, undefined, {}, {
      "agent.backends": () => ({ backends: [{ id: "moss-code", name: "MOSS's coding agent", computers: [] }] }),
    });
    await act(() => settle(20));
    expect(stubText("conversation")).toContain("MOSS's coding agent");
    expect(stubText("conversation")).not.toContain('"name":"moss-code"');
    expect(stubText("composer")).toContain('"name":"MOSS\'s coding agent"');
    cleanup();
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [], SESSIONS, undefined, {}, {
      "agent.backends": () => ({ backends: [{ id: "moss-code", name: "MOSS's coding agent", computers: [] }] }),
    });
    await act(() => settle(20));
    expect(stubText("conversation")).toContain('"name":"Codex"');
  });

  test("a refusal (no folder of this environment's home, say) shows its reason and starts nothing", async () => {
    await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, {
      "agent.backends": () => ({ backends: [{ id: "moss-code", name: "MOSS", computers: [{ computer: "Studio", installed: true }] }] }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
      "ui.pick": () => ({ token: "pick-1", name: "elsewhere" }),
      "agent.start": () => { throw new Error("a session works in a folder of this environment's home"); },
    });
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await act(() => settle(20));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await act(() => settle(20));
    expect(screen.getByRole("alert").textContent).toContain("a folder of this environment's home");
    expect(stubText("sidebar")).toContain('"route":"start"');
  });
});

describe("the start page and a session tab's corner (spec revision 20, §9.5)", () => {
  const backends = () => ({ backends: [{ id: "moss-code", name: "MOSS", computers: [{ computer: "Studio", installed: true }] }] });
  test("the start page is a plugin's `main` entry keyed `start`; with none it is the shell's own new-session page", async () => {
    await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, { "agent.backends": backends, "computer.list": () => ({ computers: [] }) });
    expect(stubText("main:start")).toBeNull();
    expect(document.querySelector(".cl-new-session")).not.toBeNull();
    cleanup();
    await mount({ route: { route: "start", params: {} } }, [entry("canvas", "main", "StartPage", { key: "start", source: "installed" })], SESSIONS, undefined, {}, { "agent.backends": backends });
    expect(stubText("main:start")).toContain('"route":"start"');
    expect(stubText("main:start")).toContain("fn:navigate");
    expect(document.querySelector(".cl-new-session")).toBeNull();
  });

  test("a start page that stops (at once, or later) gives way to the shell's own new-session page, with a line saying so", async () => {
    const quiet = console.error;
    console.error = () => undefined;
    try {
      await mount({ route: { route: "start", params: {} } }, [entry("canvas", "main", "StartThrows", { key: "start", source: "installed" })], SESSIONS, undefined, {}, { "agent.backends": backends, "computer.list": () => ({ computers: [] }) });
      await waitFor(() => expect(document.querySelector("[data-start-stopped] .cl-new-session")).not.toBeNull());
      expect(document.querySelector("[data-start-stopped]")!.textContent).toContain("The start page stopped.");
      expect(document.querySelector(".moss-part-stopped")).toBeNull();
      cleanup();
      await mount({ route: { route: "start", params: {} } }, [entry("canvas", "main", "StartThrowsLater", { key: "start", source: "installed" })], SESSIONS, undefined, {}, { "agent.backends": backends, "computer.list": () => ({ computers: [] }) });
      await waitFor(() => expect(document.querySelector('[data-stub="break-start"]')).not.toBeNull());
      expect(document.querySelector(".cl-new-session")).toBeNull();
      fireEvent.click(document.querySelector('[data-stub="break-start"]')!);
      await waitFor(() => expect(document.querySelector("[data-start-stopped] .cl-new-session")).not.toBeNull());
      cleanup();
      // With its own line on the bar (`page.bar`): the shell's own page still takes its place (the stylesheet starts it below
      // the bar again, styles.test.ts), and the line stays the plugin's to draw (the canvas's draws nothing once its page is gone).
      await mount({ route: { route: "start", params: {} } }, [entry("canvas", "main", "StartThrows", { key: "start", source: "installed" }), entry("canvas", "page.bar", "PageBar", { key: "start", source: "installed" })], SESSIONS, undefined, {}, { "agent.backends": backends, "computer.list": () => ({ computers: [] }) });
      await waitFor(() => expect(document.querySelector("[data-start-stopped] .cl-new-session")).not.toBeNull());
      expect(document.querySelector(".cl-window[data-under-bar]")).not.toBeNull();
    } finally {
      console.error = quiet;
    }
  });

  test("a page's own line and controls on the bar (`page.bar`): from the plugin whose start page shows, in the title's place; that page runs under the bar, told its height", async () => {
    const bar = () => document.querySelector(".cl-window__bar")!;
    const title = () => document.querySelector(".cl-window__bar .cl-window__title")?.textContent ?? null;
    const startTab = () => bar().querySelector(".cl-tab--start[data-selected]");
    // No plugin's start page: the strip's fixed first tab is the selected one, and the bar holds no title of its own.
    await mount({ route: { route: "start", params: {} } }, [], SESSIONS, undefined, {}, { "agent.backends": backends, "computer.list": () => ({ computers: [] }) });
    expect(title()).toBeNull();
    expect(startTab()).not.toBeNull();
    expect(document.querySelector("[data-under-bar]")).toBeNull();
    cleanup();
    // The canvas fills both: its line takes the title's place, the page and the line get the bar's height.
    await mount({ route: { route: "start", params: {} } }, [entry("canvas", "main", "StartPage", { key: "start", source: "installed" }), entry("canvas", "page.bar", "PageBar", { key: "start", source: "installed", fields: { title: "Sessions" } })], SESSIONS, undefined, {}, { "agent.backends": backends });
    expect(title()).toBeNull();
    expect(bar().querySelector('.cl-window__page-bar [data-stub="page.bar:start"]')).not.toBeNull();
    expect(stubText("page.bar:start")).toContain('"route":"start"');
    expect(stubText("page.bar:start")).toContain("fn:navigate");
    expect(stubText("page.bar:start")).toMatch(/"barHeight":\d+/);
    expect(stubText("main:start")).toMatch(/"barHeight":\d+/);
    expect(document.querySelector(".cl-window[data-under-bar]")).not.toBeNull();
    // Its title names the main column.
    expect(document.querySelector(".cl-window__main")!.getAttribute("aria-label")).toBe("Sessions");
    cleanup();
    // Another plugin's line for the start page, while the canvas's page shows: not taken.
    await mount({ route: { route: "start", params: {} } }, [entry("canvas", "main", "StartPage", { key: "start", source: "installed" }), entry("weather", "page.bar", "PageBar", { key: "start", source: "installed" })], SESSIONS, undefined, {}, { "agent.backends": backends });
    expect(stubText("page.bar:start")).toBeNull();
    expect(title()).toBeNull();
    expect(startTab()).not.toBeNull();
    expect(stubText("main:start")).not.toContain("barHeight");
    expect(document.querySelector("[data-under-bar]")).toBeNull();
    cleanup();
    // A session's tab keeps its own bar: its title, and the conversation under the bar's frost as it always was (the
    // canvas's line is the start page's only).
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("canvas", "main", "StartPage", { key: "start", source: "installed" }), entry("canvas", "page.bar", "PageBar", { key: "start", source: "installed" })]);
    expect(stubText("page.bar:start")).toBeNull();
    expect(document.querySelector("[data-under-bar]")).toBeNull();
    expect(document.querySelector(".cl-window__bar .cl-tab[data-selected] .cl-tab__title")?.textContent).toBe("The panels");
  });

  test("New session has a page of its own: a plugin's under the key `new`, the shell's own with none; the start page stays the canvas", async () => {
    const start = entry("canvas", "main", "StartPage", { id: "start", key: "start", source: "installed" });
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [start, entry("canvas", "main", "NewPage", { id: "new", key: "new", source: "installed" })]);
    fireEvent.click(screen.getByRole("button", { name: "go start one" }));
    await waitFor(() => expect(stubText("main:new")).toContain('"route":"new"'));
    expect(stubText("main:start")).toBeNull();
    expect(document.querySelector(".cl-new-session")).toBeNull();
    // A window closed there opens there again (its words are kept).
    expect(keptRouteOf({ route: "new", params: {} })).toEqual({ route: "new", params: {} });
    cleanup();
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [start]);
    fireEvent.click(screen.getByRole("button", { name: "go start one" }));
    await waitFor(() => expect(document.querySelector(".cl-new-session")).not.toBeNull());
    expect(stubText("main:start")).toBeNull();
  });

  // A window with nothing kept opens on the start page once the list of sessions is there. Pressed in just that moment, New session was taken
  // away again: the list was drawn, and what it opens the window with ran only after the press (runs 52317472313 and 52112438175).
  test("New session pressed at any moment while the first list of sessions arrives stays: the start page doesn't take its place", async () => {
    const pages = [entry("canvas", "main", "StartPage", { id: "start", key: "start", source: "installed" }), entry("canvas", "main", "NewPage", { id: "new", key: "new", source: "installed" })];
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const was = env.IS_REACT_ACT_ENVIRONMENT;
    const turn = () => new Promise<void>((r) => setImmediate(r));
    const lost: number[] = [];
    try {
      for (let turns = 0; turns < 12; turns++) {
        let answer!: () => void;
        listGate = new Promise((r) => { answer = r; });
        await mount(undefined, pages, []);
        expect(stubText("main:start")).toBeNull();
        const row = screen.getByRole("button", { name: "go start one" });
        // As in the window: what is drawn and what runs after it come in turns of their own, with a press able to come between.
        env.IS_REACT_ACT_ENVIRONMENT = false;
        answer();
        for (let i = 0; i < turns; i++) await turn();
        row.click();
        await settle(20);
        env.IS_REACT_ACT_ENVIRONMENT = was;
        if (stubText("main:new") === null || stubText("main:start") !== null) lost.push(turns);
        cleanup();
        sessionStorage.clear();
      }
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = was;
      listGate = undefined;
    }
    expect(lost).toEqual([]);
  });

  test("a session tab has a corner for plugins' controls, given the session, its kind and navigate; a click takes the window to the start page", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("canvas", "session.corner", "Corner", { id: "corner", source: "installed" }), entry("canvas", "main", "StartPage", { key: "start", source: "installed" })]);
    const corner = document.querySelector<HTMLButtonElement>('[data-stub="corner"]')!;
    expect(corner.textContent).toBe("corner code-1 coding");
    expect(document.querySelector(".cl-agent-tab__corner")).not.toBeNull();
    fireEvent.click(corner);
    await act(() => settle(20));
    expect(stubText("sidebar")).toContain('"route":"start"');
    expect(stubText("main:start")).not.toBeNull();
    // The start page is given the session the corner named, to bring its block into view.
    expect(stubText("main:start")).toContain('"session":"code-1"');
  });
});

describe("panels plugins add (§5.5): a `panel` entry whose key isn't a stock panel's", () => {
  const added = (pluginId: string, key: string, title: string, extra: Partial<UiEntry> = {}) => entry(pluginId, "panel", "Sheets", { key, id: `panel-${key}`, source: "installed", fields: { title }, ...extra });
  const views = () => [...document.querySelectorAll(".cl-panel__view")].map((v) => v.getAttribute("data-view"));
  const frontView = () => document.querySelector(".cl-panel__view:not([hidden])")?.getAttribute("data-view") ?? null;
  const tabRow = () => [...document.querySelectorAll('[data-panel-tab] [role="tab"]')].map((t) => t.textContent);
  const optionIds = () => [...document.querySelectorAll("[data-panel-option]")].map((o) => o.getAttribute("data-panel-option"));
  /** The person opens a panel from the options page: the panel button when the panel is hidden, else the row's +, then the option. */
  const openOption = async (id: string) => {
    if (!document.querySelector("[data-panel-options]")) {
      if (!document.querySelector(".cl-panel")) fireEvent.click(screen.getByRole("button", { name: "Panel" }));
      else fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    }
    fireEvent.click(document.querySelector(`[data-panel-option="${id}"]`)!);
    await act(() => settle(20));
  };

  test("the options page lists the panels of the kinds a plugin names, and not on the other tabs", async () => {
    const sheets = added("sheets", "sheets", "Sheets", { when: { session: ["coding"] } });
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [sheets]);
    // The bar has the shortcuts something fills and the one panel button: no plugin has a button of its own.
    expect(toggles()).toEqual(["Session", "Terminal", "Panel"]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(optionIds()).toEqual(["terminal", "sheets#sheets", "session"]);
    cleanup();
    // An agent's tab (a bot's coding task): not a coding session's panel.
    await mount({ route: { route: "agent", params: { session: "agent-1" } } }, [sheets]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector('[data-panel-option="sheets#sheets"]')).toBeNull();
    cleanup();
    // No `when.session`: every tab.
    await mount({ route: { route: "agent", params: { session: "agent-1" } } }, [added("docs", "docs", "Documents")]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector('[data-panel-option="docs#docs"]')).not.toBeNull();
  });

  test("a plugin panel opened before the sessions list has loaded gets the route's session; once the list has loaded, a route id the list doesn't hold gives no session", async () => {
    const sheets = added("sheets", "sheets", "Sheets");
    let release!: () => void;
    listGate = new Promise<void>((r) => (release = r));
    try {
      await mount({ route: { route: "agent", params: { session: "code-1" } } }, [sheets]);
      await openOption("sheets#sheets");
      expect(stubText("panel:sheets")).toContain('"session":"code-1"');
      release();
      await act(() => settle(20));
      expect(stubText("panel:sheets")).toContain('"session":"code-1"');
      cleanup();
      // A route id the loaded list doesn't hold.
      listGate = undefined;
      await mount({ route: { route: "agent", params: { session: "code-gone" } } }, [sheets]);
      await openOption("sheets#sheets");
      expect(stubText("panel:sheets")).not.toContain('"session":"code-gone"');
    } finally {
      listGate = undefined;
    }
  });

  test("a panel's keys open it, bring it to the front, and put the panel away when it is there", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("notes", "notes", "Notes")]);
    const press = async () => { fireEvent.keyDown(document.body, { key: "j", ...(onMac() ? { metaKey: true } : { ctrlKey: true }) }); await act(() => settle()); };
    await press();
    expect(tabRow()).toEqual(["Terminal"]);
    await openOption("notes#notes");
    await press();
    expect([tabRow(), screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")]).toEqual([["Terminal", "Notes"], "true"]);
    await press();
    expect(document.querySelector(".cl-panel")).toBeNull();
  });

  test("the panel opens on the options page; a press opens a panel as a tab, right of the front one, and any number stay open", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets"), added("notes", "notes", "Notes")]);
    expect(document.querySelector(".cl-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector("[data-panel-options]")).not.toBeNull();
    expect(tabRow()).toEqual([]);
    await openOption("terminal");
    await openOption("sheets#sheets");
    expect(tabRow()).toEqual(["Terminal", "Sheets"]);
    // Terminal in front, then a new tab opens right of it, before Sheets.
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    await openOption("notes#notes");
    expect(tabRow()).toEqual(["Terminal", "Notes", "Sheets"]);
    expect(frontView()).toBe("notes#notes");
    // Every tab stays drawn, the ones behind hidden.
    expect(views().sort()).toEqual(["notes#notes", "sheets#sheets", "terminal"]);
    expect([...document.querySelectorAll('[data-stub="panel:sheets"]')].map((e) => /"app":"(\w+)"/.exec(e.textContent ?? "")?.[1]).sort()).toEqual(["notes", "sheets"]);
  });

  test("hiding and reopening the panel keeps the same running terminal and its output", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    const before = document.querySelector('[data-stub="panel:terminal"]')!;
    expect(before).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector(".cl-window__panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector('[data-stub="panel:terminal"]') === before).toBe(true);
  });

  test("a shortcut shows only while the panel is closed and only opens or fronts its tab; the panel button hides and shows the whole panel", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets")]);
    const terminal = () => screen.queryByRole("button", { name: "Terminal" });
    const panel = () => screen.getByRole("button", { name: "Panel" });
    expect(terminal()!.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(terminal()!);
    expect(frontView()).toBe("terminal");
    // With the panel open the shortcuts are not drawn, in the bar or in the panel's row.
    expect(terminal()).toBeNull();
    expect(toggles()).toEqual(["Session"]);
    // The panel's sign stands last in the panel's own row now, and only there.
    expect(panel().closest(".cl-panel-tabs")).toBe(document.querySelector(".cl-panel-tabs"));
    expect([...document.querySelectorAll(".cl-panel-tabs button")].at(-1)).toBe(panel());
    await openOption("sheets#sheets");
    expect(frontView()).toBe("sheets#sheets");
    // The panel button hides the whole panel and keeps the tabs; the shortcuts come back.
    expect(panel().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(panel());
    expect(document.querySelector(".cl-panel")).toBeNull();
    expect(panel().getAttribute("aria-pressed")).toBe("false");
    expect(toggles()).toEqual(["Session", "Terminal", "Panel"]);
    // By keyboard the focus goes over with the sign, both ways, so the next press takes the last one back.
    panel().focus();
    fireEvent.click(panel());
    await waitFor(() => expect([document.activeElement === panel(), panel().closest(".cl-panel-tabs") !== null]).toEqual([true, true]));
    fireEvent.click(screen.getByRole("button", { name: "Fill the window with the panel" }));
    fireEvent.click(panel());
    await waitFor(() => expect([document.activeElement === panel() || document.activeElement === document.body, document.querySelector(".cl-panel")]).toEqual([true, null]));
    // A shortcut never closes: it shows the panel with its tab in front, and the other tabs stay.
    fireEvent.click(terminal()!);
    expect(tabRow()).toEqual(["Terminal", "Sheets"]);
    expect(frontView()).toBe("terminal");
    expect(terminal()).toBeNull();
  });

  test("closing a tab fronts its right neighbour, else its left; the last one closed shows the options page", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets"), added("notes", "notes", "Notes")]);
    for (const id of ["terminal", "sheets#sheets", "notes#notes"]) await openOption(id);
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Terminal" }));
    await act(() => settle(20));
    expect(tabRow()).toEqual(["Sheets", "Notes"]);
    expect(frontView()).toBe("sheets#sheets");
    fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Notes" }));
    await act(() => settle(20));
    expect(frontView()).toBe("sheets#sheets");
    fireEvent.click(screen.getByRole("button", { name: "Close Sheets" }));
    await act(() => settle(20));
    expect(tabRow()).toEqual([]);
    expect(document.querySelector("[data-panel-options]")).not.toBeNull();
    expect(document.querySelector(".cl-panel")).not.toBeNull();
  });

  test("one press on a plugin panel's option, the moment it is offered after the tab switches to a coding session, opens the panel and it stays open", async () => {
    await mount({ route: { route: "start", params: {} } }, [added("sheets", "sheets", "Sheets", { when: { session: "coding" } })]);
    expect(toggles()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "go code" }));
    await waitFor(() => screen.getByRole("button", { name: "Panel" }));
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    const option = await waitFor(() => {
      const o = document.querySelector('[data-panel-option="sheets#sheets"]');
      if (o === null) throw new Error("not offered yet");
      return o;
    });
    fireEvent.click(option);
    await act(() => settle(60));
    expect(views()).toEqual(["sheets#sheets"]);
    expect(frontView()).toBe("sheets#sheets");
    expect(stubText("panel:sheets")).toContain('"session":"code-1"');
  });

  test("the engine is told which plugins' panels the window shows: the list once the person has opened it, then the panel they open; nothing before", async () => {
    const told: unknown[] = [];
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets"), added("docs", "docs", "Documents")], SESSIONS, undefined, {}, { "plugin.shown": (p) => { told.push(p); return { ok: true }; } });
    expect(told).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle(20));
    expect(told).toEqual([{ open: [], listed: ["docs", "sheets"] }]);
    fireEvent.click(document.querySelector('[data-panel-option="docs#docs"]')!);
    await act(() => settle(20));
    expect(told.slice(1)).toEqual([{ opened: "docs" }, { open: ["docs"], listed: ["docs", "sheets"] }]);
    // A stock panel is no plugin's of the list.
    await openOption("terminal");
    expect(told).toHaveLength(3);
  });

  test("the shell's report carries what the log says about the panels: a press taken, and the shell's own rule closing a panel whose filler is missing", async () => {
    const reports: { state: { panels: { open: string[] } }; trail?: { n: number; kind?: string; why?: string; press?: { id: string; to: string } } }[] = [];
    const report = (r: (typeof reports)[number]) => { reports.push(r); };
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets")], SESSIONS, undefined, { report });
    const last = () => reports.at(-1)!;
    expect(last().trail).toMatchObject({ kind: "coding" });
    const n0 = last().trail!.n;
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle(20));
    expect(last().trail).toMatchObject({ n: n0 + 1, press: { id: "panel", to: "open" } });
    fireEvent.click(document.querySelector('[data-panel-option="sheets#sheets"]')!);
    await act(() => settle(20));
    expect(last().state.panels.open).toEqual(["sheets#sheets"]);
    expect(last().trail).toMatchObject({ n: n0 + 2, kind: "coding", press: { id: "sheets#sheets", to: "open" } });
    fireEvent.click(screen.getByRole("button", { name: "Close Sheets" }));
    await act(() => settle(20));
    expect(last().state.panels.open).toEqual([]);
    expect(last().trail).toMatchObject({ why: "press" });
    cleanup();
    reports.length = 0;
    // A panel kept open whose filler no plugin gives any more: the shell's rule closes it and says why.
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["ghost#panel"] }, [], SESSIONS, undefined, { report });
    expect(last().state.panels.open).toEqual([]);
    expect(reports.some((r) => r.trail?.why === "filler")).toBe(true);
  });

  test("two plugins' panels with one key are two panels: the ids are namespaced by plugin", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] }, [added("one", "notes", "One notes"), added("two", "notes", "Two notes")]);
    await openOption("two#notes");
    await openOption("one#notes");
    expect(tabRow()).toEqual(["Terminal", "Two notes", "One notes"]);
    expect(views().sort()).toEqual(["one#notes", "terminal", "two#notes"]);
  });

  test("the options page draws each panel with its own picture, and lists a plugin with several panels one by one", async () => {
    const office = ["docs", "sheets", "slides"].map((k, i) => added("office", k, k === "docs" ? "Documents" : k === "sheets" ? "Sheets" : "Slides", { pluginName: "Office", order: 600 + i }));
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, office);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect([...document.querySelectorAll(".cl-panel-options__title")].map((t) => t.textContent)).toEqual(["Terminal", "Documents", "Sheets", "Slides", "Session"]);
    expect(document.querySelectorAll(".cl-panel-options__icon svg, .cl-panel-options__icon [data-own-icon]").length).toBe(5);
    // No plugin button in the bar, no menu, no "Other panels".
    expect(screen.queryByRole("button", { name: "Office" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Other panels" })).toBeNull();
  });

  test("the session column is not a tab: its option shows and hides it beside the conversation", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } });
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(stubText("panel:session")).toBeNull();
    fireEvent.click(document.querySelector('[data-panel-option="session"]')!);
    await act(() => settle(20));
    expect(stubText("panel:session")).toContain('"sessionKind":"coding"');
    expect(tabRow()).toEqual([]);
  });

  test("the column opens the changes and an agent's own conversation; a changed file opens in the files panel, the same one again too", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["session"] }, [
      entry("moss/panel-diff", "panel", "Changes", { key: "diff", when: { session: "coding" } }), entry("moss/panel-files", "panel", "Files", { key: "files", when: { session: "coding" } }),
      entry("moss/linked", "panel", "LinkedColumn", { key: "session", when: { session: "coding" }, enabledAt: 5, source: "installed" }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "open the changes" }));
    await act(() => settle(20));
    expect(frontView()).toBe("diff");
    for (const n of [1, 2]) {
      fireEvent.click(screen.getByRole("button", { name: "open the file", hidden: true }));
      await act(() => settle(20));
      expect(frontView()).toBe("files");
      expect(stubText("panel:files")).toContain(`"openFile":{"path":"${SESSIONS.find((x) => x.id === "code-1")!.root}/src/a.ts","n":${n}}`);
    }
    fireEvent.click(screen.getByRole("button", { name: "open the agent" }));
    await act(() => settle(20));
    expect(document.querySelector('.cl-agent-tab[data-place="main"]')).not.toBeNull();
  });

  test("what the session's agent shows: a closed panel stays closed and wears a sign; opened, it is there; in an open one it stands beside the tab they look at, with a sign, the focus where it was", async () => {
    let tell: ((v: SessionView) => void) | undefined;
    const files = entry("moss/panel-files", "panel", "Files", { key: "files", when: { session: "coding" }, enabledAt: 5, source: "installed" });
    const diff = entry("moss/panel-diff", "panel", "ChangesAsked", { key: "diff", when: { session: "coding" }, enabledAt: 5, source: "installed" });
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [files, diff], SESSIONS, (l) => { tell = l; });
    const mine = SESSIONS.find((x) => x.id === "code-1")!;
    const shows = async (n: number, what: string, path?: string) => { act(() => tell!({ ...mine, shows: { n, what, ...(path === undefined ? {} : { path }) } })); await act(() => settle(20)); };
    const sign = () => document.querySelector("[data-panel-button][data-news]");
    await shows(1, "file", `${mine.root}/src/a.ts`);
    expect(document.querySelector(".cl-window__panel")).toBeNull();
    expect(sign()).not.toBeNull();
    fireEvent.click(sign()!);
    await act(() => settle(20));
    expect(frontView()).toBe("files");
    expect(stubText("panel:files")).toContain(`"openFile":{"path":"${mine.root}/src/a.ts"`);
    expect(sign()).toBeNull();
    // Open now, and the person writes elsewhere: it comes beside what they look at, and their focus doesn't move.
    const box = document.body.appendChild(document.createElement("textarea"));
    box.focus();
    const tabs = () => [...document.querySelectorAll<HTMLElement>("[data-panel-tab]")].map((t) => `${t.dataset.panelTab}${t.querySelector(".cl-panel-tabs__news") === null ? "" : " (sign)"}`);
    const press = async (id: string) => { fireEvent.click(document.querySelector(`[data-panel-tab="${id}"] [role=tab]`)!); await act(() => settle(20)); };
    await shows(2, "changes");
    expect([frontView(), tabs(), document.activeElement]).toEqual(["files", ["files", "diff (sign)"], box]);
    // Another file while they read in the file tab: that file stays, the tab wears the sign, and a press on it opens the other.
    await shows(3, "file", `${mine.root}/src/b.ts`);
    expect([frontView(), tabs()]).toEqual(["files", ["files (sign)", "diff (sign)"]]);
    expect(stubText("panel:files")).toContain(`"path":"${mine.root}/src/a.ts"`);
    await press("files");
    expect(stubText("panel:files")).toContain(`"path":"${mine.root}/src/b.ts"`);
    expect(tabs()).toEqual(["files", "diff (sign)"]);
    // The same ask told again shows nothing twice, and a tab looked at wears no sign.
    await press("diff");
    await shows(3, "file", `${mine.root}/src/b.ts`);
    expect([frontView(), tabs()]).toEqual(["diff", ["files", "diff"]]);
    // They work in the panel: still beside.
    const inside = document.querySelector(".cl-panel")!.appendChild(document.createElement("input"));
    inside.focus();
    await shows(4, "file", `${mine.root}/src/a.ts`);
    expect([frontView(), tabs(), document.activeElement]).toEqual(["diff", ["files (sign)", "diff"], inside]);
    box.focus();
    // Taken back: what waited in a tab that was there goes with its sign; a tab made for it would go.
    await shows(5, "nothing");
    expect(tabs()).toEqual(["files", "diff"]);
    await press("files");
    expect(stubText("panel:files")).toContain(`"path":"${mine.root}/src/b.ts"`);
    box.remove();
  });

  test("a page the agent opens: nothing loads behind the closed panel's sign; opened, it is there; another one comes beside the tab the person looks at, with a sign, and never takes its place or the focus; taken back", async () => {
    let tell: ((v: SessionView) => void) | undefined;
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" })], SESSIONS, (l) => { tell = l; });
    const mine = SESSIONS.find((x) => x.id === "code-1")!;
    const shows = async (n: number, what: string, url?: string) => { act(() => tell!({ ...mine, shows: { n, what, ...(url === undefined ? {} : { url }) } })); await act(() => settle(20)); };
    browserHost = undefined;
    await shows(1, "page", "http://localhost:5173/shop");
    expect([document.querySelector(".cl-window__panel"), browserHost]).toEqual([null, undefined]);
    fireEvent.click(document.querySelector("[data-panel-button][data-news]")!);
    await act(() => settle(20));
    expect([frontView(), browserHost!.address, browserHost!.focus]).toEqual(["browser", "http://localhost:5173/shop", false]);
    // Its page is there now: asked for again, that tab comes forward; another page gets a tab of its own.
    const info = (url: string) => ({ title: "Shop", url, loading: false, held: false });
    act(() => { browserHost!.onPage(browserHost!.tab!, "p1"); browserHost!.onInfo({ p1: info("http://localhost:5173/shop") }); });
    await act(() => settle(20));
    await shows(2, "page", "http://localhost:5173/shop");
    expect([tabRow().length, browserHost!.page]).toEqual([1, "p1"]);
    const signs = () => [...document.querySelectorAll<HTMLElement>("[data-panel-tab]")].map((t) => t.querySelector(".cl-panel-tabs__news") !== null);
    // The person writes meanwhile.
    const box = document.body.appendChild(document.createElement("textarea"));
    box.focus();
    await shows(3, "page", "https://example.com/plan");
    expect([tabRow(), signs(), browserHost!.page, document.activeElement]).toEqual([["Shop", "example.com/plan"], [false, true], "p1", box]);
    // They work in the panel: still beside what they work in.
    const inside = document.querySelector(".cl-panel")!.appendChild(document.createElement("input"));
    inside.focus();
    await shows(4, "page", "https://example.com/two");
    expect([tabRow().length, browserHost!.page, document.activeElement]).toEqual([3, "p1", inside]);
    // Brought to the front, it opens and its sign goes.
    fireEvent.click([...document.querySelectorAll<HTMLElement>(".cl-panel-tabs [role=tab]")][1]!);
    await act(() => settle(20));
    expect([browserHost!.address, signs()[1]]).toEqual(["https://example.com/two", false]);
    // Taken back, once they have left the panel: the last one it made goes, the others stay.
    await shows(5, "nothing");
    expect(tabRow().length).toBe(3);
    box.focus();
    await act(() => settle(20));
    expect(tabRow()).toEqual(["Shop", "example.com/plan"]);
    box.remove();
  });

  test("a terminal the agent opened: in the row behind what is there, the sign on the closed panel, in front when asked for, and gone with it", async () => {
    let tell: ((v: SessionView) => void) | undefined;
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [], SESSIONS, (l) => { tell = l; });
    const mine = SESSIONS.find((x) => x.id === "code-1")!;
    const now = async (extra: Partial<SessionView>) => { act(() => tell!({ ...mine, ...extra })); await act(() => settle(20)); };
    const tab = { id: "tab_1_a", title: "Dev server", running: true };
    const watch = { id: "tab_2_b", title: "Watch", running: true };
    await now({ terminals: [tab], shows: { n: 1, what: "terminal", tab: tab.id } });
    expect(document.querySelector(".cl-window__panel")).toBeNull();
    fireEvent.click(document.querySelector("[data-panel-button][data-news]")!);
    await act(() => settle(20));
    expect(tabRow()).toHaveLength(1);
    expect(document.querySelector(".cl-panel")!.textContent).toContain('"agentTab":{"id":"tab_1_a","title":"Dev server"}');
    // One more without being asked for joins behind; the front stays.
    await now({ terminals: [tab, watch], shows: { n: 1, what: "terminal", tab: tab.id } });
    expect(tabRow()).toHaveLength(2);
    expect(document.querySelectorAll(".cl-panel-tabs [role=tab]")[0]!.getAttribute("aria-selected")).toBe("true");
    // Asked for: a sign on its tab, the front as it was.
    await now({ terminals: [tab, watch], shows: { n: 2, what: "terminal", tab: watch.id } });
    expect([...document.querySelectorAll<HTMLElement>("[data-panel-tab]")].map((t) => [t.querySelector("[role=tab]")!.getAttribute("aria-selected"), t.querySelector(".cl-panel-tabs__news") !== null])).toEqual([["true", false], ["false", true]]);
    // One that was closed before it could be shown makes no tab.
    await now({ terminals: [tab, watch], shows: { n: 3, what: "terminal", tab: "tab_gone" } });
    expect(tabRow()).toHaveLength(2);
    await now({ terminals: [watch] });
    expect(tabRow()).toHaveLength(1);
    await now({});
    expect(tabRow()).toHaveLength(0);
  });

  test("a shortcut pressed while the sign is on opens what was pressed, the agent's behind it", async () => {
    let tell: ((v: SessionView) => void) | undefined;
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/panel-files", "panel", "Files", { key: "files", when: { session: "coding" }, enabledAt: 5, source: "installed" })], SESSIONS, (l) => { tell = l; });
    const mine = SESSIONS.find((x) => x.id === "code-1")!;
    act(() => tell!({ ...mine, shows: { n: 1, what: "file", path: `${mine.root}/a.ts` } }));
    await act(() => settle(20));
    fireEvent.click(document.querySelector('[data-shortcut="terminal"]')!);
    await act(() => settle(20));
    expect(frontView()).toBe("terminal");
    expect(tabRow().sort()).toEqual(["Files", "Terminal"]);
    expect(document.querySelector('[data-panel-tab="files"] .cl-panel-tabs__news')).not.toBeNull();
  });

  test("the files the steps changed open in the changes panel, all of them or the one pressed", async () => {
    const own = entry("moss/edits", "conversation", "EditsConversation", { enabledAt: 5, source: "installed" });
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [own, entry("moss/panel-diff", "panel", "ChangesAsked", { key: "diff", when: { session: "coding" }, enabledAt: 5, source: "installed" })]);
    fireEvent.click(screen.getByRole("button", { name: "View changes" }));
    await act(() => settle(20));
    expect(frontView()).toBe("diff");
    expect(stubText("panel:diff")).toContain('"openChanges":{"files":["src/a.ts","src/b.ts"],"n":1}');
    fireEvent.click(screen.getByRole("button", { name: "b.ts" }));
    await act(() => settle(20));
    expect(stubText("panel:diff")).toContain('"openChanges":{"files":["src/a.ts","src/b.ts"],"file":"src/b.ts","made":[{"call":"c1","path":"src/b.ts"}],"n":2}');
  });

  test("the shell leaves a refused browser tab open until another close succeeds", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" })]);
    await openOption("browser");
    act(() => browserHost!.onPage(browserHost!.tab!, "p1"));
    let busy = true;
    browserHost!.control.current = { close: async () => { if (busy) throw new Error("The page is busy."); } };
    const close = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close Browser" }));
      await act(() => settle());
    };
    await close();
    expect(screen.getByText("The page is busy.")).toBeTruthy();
    expect(frontView()).toBe("browser");
    busy = false;
    await close();
    expect(screen.queryByText("The page is busy.")).toBeNull();
    expect(tabRow()).toEqual([]);
  });

  test("a page dismissed after a second refusal stays closed when the browser reports it again", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" })]);
    await openOption("browser");
    act(() => browserHost!.onPage(browserHost!.tab!, "p1"));
    const host = browserHost!;
    host.control.current = { close: async () => { throw new Error("The page is busy."); } };
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole("button", { name: "Close Browser" }));
      await act(() => settle());
    }
    act(() => host.onList(["p1"]));
    expect(tabRow()).toEqual([]);
    expect(screen.queryByText("The page is busy.")).toBeNull();
  });

  test("a browser tab the person opens asks for its address line's focus, once; the ask doesn't outlive the window", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" })]);
    await openOption("browser");
    expect([frontView(), browserHost!.focus]).toEqual(["browser", true]);
    await act(async () => { browserHost!.onFocused(); });
    await act(() => settle(20));
    expect(browserHost!.focus).toBe(false);
  });

  test("a pinned answer in the column is gone to in the conversation beside it, each press anew; another tab, and it is not gone to again", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["session"] }, [
      entry("moss/linked", "panel", "LinkedColumn", { key: "session", when: { session: "coding" }, enabledAt: 5, source: "installed" }),
    ]);
    const press = async () => { fireEvent.click(screen.getByRole("button", { name: "go to the answer", hidden: true })); await act(() => settle(20)); };
    expect(stubText("conversation")).not.toContain('"at"');
    await press();
    expect(stubText("conversation")).toContain('"at":{"seq":42,"ask":1}');
    await press();
    expect(stubText("conversation")).toContain('"at":{"seq":42,"ask":2}');
  });

  test("the column opens a server's address in a browser tab of its own; the tab already on that server comes forward", async () => {
    const now = () => ({ tab: browserHost?.tab, page: browserHost?.page, address: browserHost?.address });
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["session"] }, [
      entry("moss/linked", "panel", "LinkedColumn", { key: "session", when: { session: "coding" }, enabledAt: 5, source: "installed" }),
      entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" }),
    ]);
    const press = async () => { fireEvent.click(screen.getByRole("button", { name: "open the server", hidden: true })); await act(() => settle(20)); };
    await press();
    expect([frontView(), now().page, now().address]).toEqual(["browser", undefined, "http://localhost:5173/"]);
    const tab = now().tab!;
    await act(async () => { browserHost!.onPage(tab, "p9"); browserHost!.onInfo({ p9: { title: "App", url: "http://localhost:5173/users", loading: false, held: false } }); });
    await act(() => settle(20));
    await press();
    expect(now()).toEqual({ tab, page: "p9", address: undefined });
    expect(tabRow().length).toBe(1);
  });

  test("the sign that floats what a tab shows: dim with nothing live in the tab, a press asks the app for the page, pressed again it ends", async () => {
    const asks: unknown[] = [];
    const host = entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" });
    const opened = await mount({ route: { route: "agent", params: { session: "code-1" } } }, [host], undefined, undefined, { floating: {}, onWindow: (a: unknown) => asks.push(a) });
    const sign = () => document.querySelector("[data-panel-float]") as HTMLButtonElement;
    await openOption("browser");
    expect([sign().disabled, sign().title]).toEqual([true, "Nothing here to show in a small window"]);
    // The first of the signs at the row's end, before the one that fills the area.
    expect(sign().nextElementSibling?.hasAttribute("data-panel-expand")).toBe(true);
    await act(async () => { browserHost!.onPage(browserHost!.tab!, "p9"); browserHost!.onInfo({ p9: { title: "App", url: "http://localhost:5173/", loading: false, held: false } }); });
    await act(() => settle(20));
    expect(sign().disabled).toBe(false);
    asks.length = 0;
    fireEvent.click(sign());
    const of = { kind: "page", tab: "p9" };
    expect(asks).toEqual([{ op: "float", session: "code-1", of }]);
    await opened.send({ floating: { now: { session: "code-1", of } }, onWindow: (a: unknown) => asks.push(a) });
    expect(sign().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(sign());
    expect(asks.at(-1)).toEqual({ op: "unfloat" });
    // What the last press came to is said, and where the system keeps no window above others the sign is dim and says that.
    await opened.send({ floating: { problem: "The page gave no picture." }, onWindow: () => {} });
    expect(document.querySelector(".cl-panel-tabs__problem")?.textContent).toBe("The page gave no picture.");
    await opened.send({ floating: { cannot: "Not on this system." }, onWindow: () => {} });
    expect([sign().disabled, sign().title]).toEqual([true, "Not on this system."]);
  });

  test("the small window's press leads back to its session with that page's tab in front", async () => {
    const host = entry("moss/browser-host", "panel", "BrowserHost", { key: "browser", when: { session: "coding" }, enabledAt: 5, source: "installed" });
    const opened = await mount({ route: { route: "start", params: {} } }, [host]);
    await opened.send({ asked: { n: 1, route: { route: "agent", params: { session: "code-1" } }, panel: { view: "browser", page: "p9" } } });
    expect([frontView(), browserHost!.page]).toEqual(["browser", "p9"]);
    expect(tabRow().length).toBe(1);
  });

  test("a panel whose part draws nothing shows the host's placeholder", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] }, [added("sheets", "sheets", "Sheets", { component: "Missing" })]);
    await openOption("sheets#sheets");
    expect(document.querySelector('[data-empty-view="sheets#sheets"]')).not.toBeNull();
  });

  test("a plugin's openPanel opens or fronts the matching tab; closePanel closes the front tab of that kind; togglePanel does either", async () => {
    const opened = await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets")]);
    await opened.send({ act: { n: 1, act: { kind: "panel", view: "sheets#sheets", to: "open" } } });
    expect(tabRow()).toEqual(["Sheets"]);
    await openOption("terminal");
    expect(frontView()).toBe("terminal");
    // Open again: the tab is fronted, none added.
    await opened.send({ act: { n: 2, act: { kind: "panel", view: "sheets#sheets", to: "open" } } });
    expect(tabRow()).toEqual(["Sheets", "Terminal"]);
    expect(frontView()).toBe("sheets#sheets");
    await opened.send({ act: { n: 3, act: { kind: "panel", view: "sheets#sheets", to: "closed" } } });
    expect(tabRow()).toEqual(["Terminal"]);
    await opened.send({ act: { n: 4, act: { kind: "panel", view: "terminal", to: "toggle" } } });
    expect(tabRow()).toEqual([]);
    await opened.send({ act: { n: 5, act: { kind: "panel", view: "terminal", to: "toggle" } } });
    expect(tabRow()).toEqual(["Terminal"]);
  });

  test("an editor hears which tab it is in and whether its chat is private; \"Close anyway\" tells it before it goes, so that its copy of the changes goes too", async () => {
    const chats = SESSIONS.map((x) => (x.id === "code-1" ? { ...x, private: true } : x)) as SessionView[];
    const opened = await mount({ route: { route: "agent", params: { session: "code-1" } } }, [added("sheets", "sheets", "Sheets", { component: "KeptSheets" })], chats);
    await opened.send({ act: { n: 1, act: { kind: "panel", view: "sheets#sheets", to: "open" } } });
    const editor = () => document.querySelector<HTMLElement>('[data-moss-mount="m-kept"]');
    expect({ ...editor()!.dataset }).toMatchObject({ tab: "code-1/sheets#sheets", private: "true" });
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m-kept", held: true, kept: true }));
    await opened.send({ act: { n: 2, act: { kind: "panel", view: "sheets#sheets", to: "closed" } } });
    expect(screen.getByRole("alertdialog").textContent).toContain("Close Sheets? It has changes that aren't saved.");
    act(() => screen.getByRole("button", { name: "Close anyway" }).click());
    expect([editor()?.dataset.closing, tabRow()]).toEqual(["true", ["Sheets"]]);
    await act(() => Bun.sleep(120));
    expect([editor(), tabRow()]).toEqual([null, []]);
  });

  test("closing the chat's own tab with \"Close anyway\" tells the editor too; leaving the tab lets its copy be", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] }, [added("sheets", "sheets", "Sheets", { component: "KeptSheets" })]);
    await openOption("sheets#sheets");
    const editor = () => document.querySelector<HTMLElement>('[data-moss-mount="m-kept"]');
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m-kept", held: true, kept: "older" }));
    fireEvent.click(screen.getByRole("button", { name: "Close The panels" }));
    act(() => screen.getByRole("button", { name: "Close anyway" }).click());
    expect(editor()?.dataset.closing).toBe("true");
    await act(() => Bun.sleep(120));
    expect(editor()).toBeNull();
  });

  test("closing a chat with two unsaved panels names both, and \"Close anyway\" tells both before they go", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] }, [added("sheets", "sheets", "Sheets", { component: "KeptSheets" }), added("docs", "docs", "Documents", { component: "KeptDocs" })]);
    await openOption("sheets#sheets");
    await openOption("docs#docs");
    const editors = () => ["m-kept", "m-docs"].map((m) => document.querySelector<HTMLElement>(`[data-moss-mount="${m}"]`));
    for (const child of ["m-kept", "m-docs"]) await act(async () => emitLayerMessage({ type: "child-hold", child, held: true, kept: true }));
    fireEvent.click(screen.getByRole("button", { name: "Close The panels" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Sheets, Documents");
    // Both stand until the last has let go, however long that takes here.
    let stood: boolean[] | undefined;
    docsLetGo = () => { stood = editors().map((e) => e !== null); };
    try {
      act(() => screen.getByRole("button", { name: "Close anyway" }).click());
      expect(editors().map((e) => e?.dataset.closing)).toEqual(["true", "true"]);
      await waitFor(() => expect(editors()).toEqual([null, null]), { timeout: 3_000 });
      expect(stood).toEqual([true, true]);
    } finally { docsLetGo = undefined; }
  });

  test("a panel hidden with the panel button comes back with its tabs; a hidden panel whose tab holds unsaved work asks before it goes", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m-term", held: true }));
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Close Terminal? It has changes that aren't saved.");
    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
    expect(document.querySelector(".cl-panel")).not.toBeNull();
  });
});

describe("the shell", () => {
  const route = () => stubText("sidebar") ?? "";
  const hold = (held: boolean) => act(async () => emitLayerMessage({ type: "child-hold", child: "m-term", held }));

  test("a tab switch that would drop a panel holding unsaved work asks first; Keep open stays, Leave anyway goes", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    await hold(true);
    fireEvent.click(screen.getByRole("button", { name: "go plugins" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Leave this tab? Terminal has changes that aren't saved.");
    expect(route()).toContain('"route":"agent"');
    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(route()).toContain('"route":"agent"');
    fireEvent.click(screen.getByRole("button", { name: "go plugins" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave anyway" }));
    await act(() => settle(20));
    expect(route()).toContain('"route":"plugins"');
  });

  test("closing a private chat's tab deletes it, with no question; one that couldn't be deleted stays open and says so", async () => {
    const own: SessionView = { ...SESSIONS.find((s) => s.kind === "coding")!, id: "own", title: "A present", chat: {}, private: true };
    let away = true;
    const { core } = await mount({ route: { route: "agent", params: { session: "own" } }, tabs: ["code-1", "own"] }, [], SESSIONS, undefined, {}, { "session.closePrivate": () => { if (away) throw new Error("away"); return { ok: true }; } } as never);
    // No list has it: the window's own event does.
    await act(async () => { core.emit("session_changed", { type: "session_changed", session: own } as never); await settle(20); });
    const close = () => fireEvent.click(document.querySelector(".cl-tab[data-selected] .cl-tab__close")!);
    const asked = () => core.calls.filter((c: { method: string }) => c.method === "session.closePrivate").map((c: { params: unknown }) => c.params);
    // An engine that can't be reached: it stays, and says so.
    await act(async () => { close(); await settle(20); });
    expect([title(), screen.getByRole("alertdialog").textContent]).toEqual(["A present", expect.stringContaining("The private chat couldn't be deleted now, so it's still open.")]);
    away = false;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); await settle(20); });
    expect([screen.queryByRole("alertdialog"), title() === "A present", asked()]).toEqual([null, false, [{ id: "own" }, { id: "own" }]]);
  });

  test("the unchanged sidebar uses the current window handler without redrawing the session list", async () => {
    let draws = 0;
    COMPONENTS.Sidebar = ({ props }) => {
      draws++;
      return <button type="button" onClick={() => props.onOpenWindow("code-1")}>open code window</button>;
    };
    try {
      const old = mock((_request: unknown) => {}), now = mock((_request: unknown) => {});
      const page = await mount({ route: { route: "agent", params: { session: "code-1" } } }, [], SESSIONS, undefined, { onWindow: old });
      const first = draws;
      await page.send({ onWindow: now });
      expect(draws).toBe(first);
      fireEvent.click(screen.getByRole("button", { name: "open code window" }));
      expect(old).not.toHaveBeenCalled();
      expect(now).toHaveBeenCalledWith({ op: "open", session: "code-1" });
      await page.send({ onWindow: now, elsewhere: ["code-0"] });
      expect(draws).toBeGreaterThan(first);
    } finally { COMPONENTS.Sidebar = SidebarStub; }
  });

  test("a page that edits a file asks before another one takes its place", async () => {
    await mount({ route: { route: "library", params: { title: "Library" } } }, [{ pluginId: "moss/panel", id: "library", spot: "main", key: "library", component: "Editing", source: "bundled" } as UiEntry]);
    await hold(true);
    fireEvent.click(screen.getByRole("button", { name: "go plugins" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Leave this tab? Library has changes that aren't saved.");
    expect(document.querySelector('iframe[title="an editor on a page"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave anyway" }));
    await act(() => settle(20));
    expect(document.querySelector('iframe[title="an editor on a page"]')).toBeNull();
  });

  test("closing the shown tab from the sidebar with a held panel asks; Keep open keeps it, Close anyway closes it", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    await hold(true);
    fireEvent.click(screen.getByRole("button", { name: "close code-1" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Close Terminal? It has changes that aren't saved.");
    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(route()).toContain('"route":"agent"');
    fireEvent.click(screen.getByRole("button", { name: "close code-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));
    await act(() => settle(20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(route()).toContain('"route":"start"');
  });

  test("closing the shown tab with nothing held, or another tab, goes at once", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    await hold(true);
    fireEvent.click(screen.getByRole("button", { name: "close other" }));
    await act(() => settle(20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(route()).toContain('"route":"agent"');
    await hold(false);
    fireEvent.click(screen.getByRole("button", { name: "close code-1" }));
    await act(() => settle(20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(route()).toContain('"route":"start"');
  });

  test("a tab switch with nothing held goes at once, and so does Settings over a held tab (the tab stays)", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    await hold(true);
    fireEvent.click(screen.getByRole("button", { name: "go settings" }));
    await act(() => settle(20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    await hold(false);
    fireEvent.click(screen.getByRole("button", { name: "go plugins" }));
    await act(() => settle(20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(route()).toContain('"route":"plugins"');
  });

  test("a plugin's request to close a held panel asks first", async () => {
    const opened = await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    await hold(true);
    await opened.send({ act: { n: 1, act: { kind: "panel", view: "terminal", to: "closed" } } });
    expect(screen.getByRole("alertdialog").textContent).toContain("Close Terminal?");
    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));
    await act(() => settle(20));
    expect(document.querySelector('[data-view="terminal"]')).toBeNull();
  });

  test("a held panel's tab closed with its mark asks first; Keep open keeps it, Close anyway closes it", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] });
    const present = () => document.querySelector('[data-view="terminal"]') !== null;
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m-term", held: true }));
    fireEvent.click(screen.getByRole("button", { name: "Close Terminal" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Close Terminal? It has changes that aren't saved.");
    expect(present()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(present()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close Terminal" }));
    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));
    await act(() => settle(20));
    expect(present()).toBe(false);
    // The last tab closed: the panel shows the options page.
    expect(document.querySelector("[data-panel-options]")).not.toBeNull();
  });

  test("a session's tab: its conversation over its composer, the coding panels", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } });
    expect(stubText("conversation")).toContain('"session":"code-1"');
    expect(stubText("composer")).toContain('"session":"code-1"');
    expect(toggles()).toEqual(["Session", "Terminal", "Panel"]);
    expect(document.querySelector(".cl-bot-tab__stage")).toBeNull();
    expect(document.querySelector(".cl-bot-header")).toBeNull();
  });

  test("where the user is outlives a reload of the window's document: the route, and Settings over the tab under it", async () => {
    await mount(undefined, []);
    fireEvent.click(screen.getByRole("button", { name: "go code" }));
    await act(() => settle(20));
    fireEvent.click(screen.getByRole("button", { name: "go settings" }));
    await act(() => settle(20));
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    expect(stubText("sidebar")).toContain('{"route":"agent","params":{"session":"code-1"}}');
    // The document goes with no unmount (a reload runs no cleanup): the window's session storage as it was.
    const atReload = new Map(Array.from({ length: sessionStorage.length }, (_, i) => [sessionStorage.key(i)!, sessionStorage.getItem(sessionStorage.key(i)!)!] as const));
    cleanup();
    expect(Object.keys(sessionStorage).filter((k) => !k.startsWith("moss.kept.left:"))).toEqual([]);
    for (const [k, v] of atReload) sessionStorage.setItem(k, v);
    await mount(undefined, []);
    // The same place from the first render: Settings, with the session's tab under it.
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    expect(stubText("sidebar")).toContain('{"route":"agent","params":{"session":"code-1"}}');
    expect(stubText("conversation")).toContain('"session":"code-1"');
    expect(JSON.parse(atReload.get("moss.kept:moss/shell:shell.under")!)).toEqual({ route: "agent", params: { session: "code-1" } });
  });


  test("a toggle is offered only for a panel something fills; an open panel whose filler is gone closes, not a placeholder", async () => {
    // Session and terminal are filled; the changes, the browser and the files are not.
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["session", "terminal", "browser"] });
    expect(toggles()).toEqual(["Session"]);
    expect(rowShortcuts()).toEqual([]);
    expect(plusTypes()).toEqual(["Terminal"]);
    expect(stubText("panel:session")).toContain('"sessionKind":"coding"');
    expect(stubText("panel:terminal")).toContain('"app":"terminal","session":"code-1"');
    // The browser was open with no plugin behind it: closed, no placeholder.
    expect(document.querySelector('[data-empty-view="browser"]')).toBeNull();
    cleanup();
    // With a plugin behind it the toggle is there, and the panel stays.
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["session", "browser"] }, [entry("moss/browser-view", "panel", "Browser", { key: "browser" })]);
    expect(toggles()).toEqual(["Session"]);
    expect(rowShortcuts()).toEqual([]);
    expect(plusTypes()).toEqual(["Browser", "Terminal"]);
    expect(stubText("panel:browser")).toContain('"app":"browser"');
  });


  test("the agent tab has no interrupt or stop button until the host callbacks cover them (no bare core call)", async () => {
    const { core } = await mount({ route: { route: "agent", params: { session: "agent-1" } } });
    expect(screen.queryByRole("button", { name: "Interrupt" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(core.calls.some((c) => c.method === "session.interrupt" || c.method === "session.stop")).toBe(false);
    expect(toggles()).toEqual(["Session", "Panel"]);
  });


  test("Settings opens as a dialog over the tab; a card with no session (one Settings raised) leaves it open, on the same tab, with no note", async () => {
    const { approvals } = await mount({ route: { route: "agent", params: { session: "code-1" } } });
    fireEvent.click(screen.getByRole("button", { name: "go settings" }));
    await act(() => settle());
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    expect(stubText("conversation")).toContain('"session":"code-1"');
    act(() => approvals.set([card("card-level")]));
    await act(() => settle());
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    expect(stubText("conversation")).toContain('"session":"code-1"');
    expect(screen.queryByRole("status")).toBeNull();
  });

  describe("what waits in a conversation under Settings or another window over this one", () => {
    const line = () => document.querySelector<HTMLElement>("[data-over-waits]");
    const field = () => document.querySelector<HTMLInputElement>('[aria-label="typed"]');
    const layer = () => document.querySelector<HTMLElement>(".cl-window__dialog");
    const asks = (id: string, n: number): SessionView => ({ ...SESSIONS.find((x) => x.id === id)!, needsYou: { cards: 0, questions: n } });
    const settle20 = () => act(() => settle(20));
    let tell: (v: SessionView) => void = () => undefined;
    const open = async (start: ShellStart, extra: UiEntry[] = []) => {
      const Typed: EntryComponent = () => <div role="dialog" aria-modal="true"><input aria-label="typed" /></div>;
      COMPONENTS.TypedStub = Typed;
      return mount(start, [entry("typed", "main", "TypedStub", { id: "settings", key: "settings", enabledAt: 9, source: "installed" }), ...extra], SESSIONS, (l) => { tell = l; });
    };
    const go = async (name: string) => { fireEvent.click(screen.getByRole("button", { name, hidden: true })); await settle20(); };

    test("a session's question is said by one line that names it; a press leads there, and Settings is back with what was typed once it is answered", async () => {
      await open({ route: { route: "agent", params: { session: "code-1" } } });
      await go("go settings");
      expect(line()).toBeNull();
      const typed = field()!;
      fireEvent.change(typed, { target: { value: "half a wo" } });
      await act(async () => tell(asks("code-0", 1)));
      await settle20();
      expect(line()!.textContent).toBe("Olderneeds youShow");
      fireEvent.click(line()!);
      await settle20();
      expect(layer()!.hidden).toBe(true);
      expect(line()).toBeNull();
      expect(stubText("conversation")).toContain('"session":"code-0"');
      // Escape is the conversation's now.
      fireEvent.keyDown(document.body, { key: "Escape" });
      await settle20();
      expect(field()).toBe(typed);
      await act(async () => tell(asks("code-0", 0)));
      await settle20();
      expect([layer()!.hidden, field() === typed, field()!.value]).toEqual([false, true, "half a wo"]);
      expect(stubText("conversation")).toContain('"session":"code-1"');
    });

    test("a request of the session under Settings is said too; a change the person made themselves and a card of no session aren't", async () => {
      const { approvals } = await open({ route: { route: "agent", params: { session: "code-1" } } });
      await go("go settings");
      act(() => approvals.set([card("c-own", { subject: "device-add" }), card("c-plugin")]));
      await settle20();
      expect(line()).toBeNull();
      act(() => approvals.set([card("c-tool", { kind: "tool", session: "code-1" }), card("c-two", { kind: "tool", session: "code-0" })]));
      await settle20();
      expect(line()!.textContent).toContain("and 1 more needs you");
      fireEvent.click(line()!);
      await settle20();
      expect(layer()!.hidden).toBe(true);
      act(() => approvals.set([]));
      await settle20();
      expect(layer()!.hidden).toBe(false);
    });

    test("Settings asked for before the answer comes back as it was, over the session looked at", async () => {
      await open({ route: { route: "agent", params: { session: "code-1" } } });
      await go("go settings");
      const typed = field()!;
      await act(async () => tell(asks("code-0", 1)));
      await settle20();
      fireEvent.click(line()!);
      await settle20();
      await go("go settings");
      expect([layer()!.hidden, field() === typed]).toEqual([false, true]);
      expect(stubText("conversation")).toContain('"session":"code-0"');
    });

    test("gone on to another session with nothing typed, Settings is let go; with something typed it is kept for the next time", async () => {
      await open({ route: { route: "agent", params: { session: "code-1" } } });
      await go("go settings");
      await act(async () => tell(asks("code-0", 1)));
      await settle20();
      fireEvent.click(line()!);
      await settle20();
      await go("go code");
      expect(layer()).toBeNull();
      await go("go settings");
      const typed = field()!;
      typed.setAttribute("data-unsaved", "");
      fireEvent.click(line()!);
      await settle20();
      await go("go code");
      expect([layer()!.hidden, field() === typed]).toEqual([true, true]);
      await go("go settings");
      expect([layer()!.hidden, field() === typed]).toEqual([false, true]);
    });

    test("a page's own window (a new project) stands aside the same way and keeps its fields", async () => {
      COMPONENTS.ProjectsStub = () => { const here = document.querySelector(".cl-window"); return here === null ? null : createPortal(<OverGround onAside={() => undefined}><input aria-label="goal" /></OverGround>, here); };
      await open({ route: { route: "projects", params: {} } }, [entry("pages", "main", "ProjectsStub", { id: "projects", key: "projects" })]);
      const goal = document.querySelector<HTMLInputElement>('[aria-label="goal"]')!;
      const ground = document.querySelector<HTMLElement>(".cl-over-ground")!;
      fireEvent.change(goal, { target: { value: "Ship it" } });
      await act(async () => tell(asks("code-0", 1)));
      await settle20();
      fireEvent.click(line()!);
      await settle20();
      expect(ground.hidden).toBe(true);
      expect(stubText("conversation")).toContain('"session":"code-0"');
      await act(async () => tell(asks("code-0", 0)));
      await settle20();
      expect([ground.hidden, document.querySelector('[aria-label="goal"]') === goal, goal.value]).toEqual([false, true, "Ship it"]);
      expect(document.querySelector("[data-stub=conversation]")).toBeNull();
    });
  });

  test("Settings opened from the start page stays open when a card comes: no jump to the start page", async () => {
    const { approvals } = await mount({ route: { route: "settings", params: {} } });
    await act(() => settle());
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    act(() => approvals.set([card("card-add")]));
    await act(() => settle());
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
  });


  test("a change the person made themselves (a card with its subject) never holds Settings shut: Settings places it", async () => {
    const { approvals } = await mount({ route: { route: "agent", params: { session: "code-1" } } });
    act(() => approvals.set([card("card-add", { subject: "device-add" })]));
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "go settings" }));
    await act(() => settle());
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("on the page that starts a session, a request another session waits with has its line; opened there it is a card this window draws, and gone once answered", async () => {
    const { approvals } = await mount({ route: { route: "new", params: {} } });
    await act(() => settle());
    expect(document.querySelector(".cl-waiting")).toBeNull();
    act(() => approvals.set([card("c-line", { kind: "tool", session: "code-1" })]));
    await act(() => settle());
    fireEvent.click(document.querySelector<HTMLElement>(".cl-waiting__open")!);
    await act(() => settle());
    expect(document.querySelector('.cl-waiting [data-moss-card="c-line"]')).toBeTruthy();
    act(() => approvals.set([]));
    await act(() => settle());
    expect(document.querySelector(".cl-waiting")).toBeNull();
  });

  test("the background tasks' tab: its own button stands beside the tabs; a task's transcript opens in it with its own composer and, while it runs, a stop; the way back finds the list as it was", async () => {
    const stopped = mock(() => undefined);
    const inRow = () => document.querySelector("[data-panel-tools]")?.textContent;
    const Tasks: EntryComponent = ({ props }) => {
      const [n, set] = useState(0);
      return <div data-stub="tasks"><button type="button" onClick={() => set(n + 1)}>{`unfolded ${n}`}</button><button type="button" onClick={() => (props.onTranscript as (s: string, t: string, stop: () => void) => void)("code-0", "Lint", stopped)}>transcript</button>{props.tools ? createPortal(<button type="button">bin</button>, props.tools as HTMLElement) : null}</div>;
    };
    COMPONENTS.TasksStub = Tasks;
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("panel", "panel", "TasksStub", { id: "tasks", key: "tasks" })], SESSIONS.map((x) => (x.id === "code-0" ? { ...x, status: "prompting" as const } : x)));
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle());
    fireEvent.click(document.querySelector<HTMLElement>('[data-panel-option="tasks"]')!);
    await act(() => settle());
    expect(inRow()).toBe("bin");
    fireEvent.click(screen.getByRole("button", { name: "unfolded 0" }));
    fireEvent.click(screen.getByRole("button", { name: "transcript" }));
    await act(() => settle());
    const one = document.querySelector(".cl-tasks-one")!;
    expect(one.querySelector(".cl-tasks-one__title")!.textContent).toBe("Lint");
    expect(one.textContent).toContain('"session":"code-0"');
    expect(inRow()).toBe("");
    fireEvent.click(within(one as HTMLElement).getByRole("button", { name: "Stop Lint" }));
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(document.querySelector<HTMLElement>(".cl-tasks-list")!.hidden).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to the background tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to the background tasks" }));
    expect(document.querySelector(".cl-tasks-one")).toBeNull();
    expect(inRow()).toBe("bin");
    expect(screen.getByRole("button", { name: "unfolded 1" })).toBeTruthy();
  });

  test("a saved command opens a text tab beside Files and a second press fronts it again", async () => {
    COMPONENTS.SavedTalk = ({ props }) => <button type="button" onClick={() => (props.onOpenOutput as (seq: number, name: string) => void)?.(6, "abc-stdout.txt")}>saved stream</button>;
    COMPONENTS.SavedFile = ({ props }) => <span>{String(props.outputId ?? "regular files")}</span>;
    await mount({ route: { route: "agent", params: { session: "code-1" } }, panels: ["files"] }, [
      entry("moss/panel-files", "panel", "SavedFile", { key: "files" }),
      entry("moss/talk", "conversation", "SavedTalk", { enabledAt: 5, source: "installed" }),
    ]);
    const open = async () => { fireEvent.click(screen.getByText("saved stream")); await act(() => settle()); };
    await open();
    expect(screen.getByText("r.6.abc-stdout.txt.code-1").closest("[data-view]")?.hasAttribute("hidden")).toBe(false);
    expect(screen.getByText("regular files").closest("[data-view]")?.hasAttribute("hidden")).toBe(true);
    fireEvent.click(document.querySelector<HTMLElement>('[data-panel-tab="files"] [role=tab]')!);
    await open();
    expect(document.querySelectorAll("[data-panel-tab]")).toHaveLength(2);
    expect(screen.getByText("r.6.abc-stdout.txt.code-1").closest("[data-view]")?.hasAttribute("hidden")).toBe(false);
  });

  test("a step's way to its running command opens the background tasks with that one, also when they show a transcript; a second press asks again", async () => {
    COMPONENTS.TasksStub = ({ props }) => <div data-stub="tasks"><button type="button" onClick={() => (props.onTranscript as (s: string, t: string) => void)("code-0", "Lint")}>transcript</button><output>{JSON.stringify(props.openTask ?? null)}</output></div>;
    COMPONENTS.TalkStub = ({ props }) => (props.onOpenTask === undefined ? null : <button type="button" onClick={() => (props.onOpenTask as (t: string) => void)("t-1")}>{props.tasksShown === true ? "live, open" : "live"}</button>);
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("panel", "panel", "TasksStub", { id: "tasks", key: "tasks" }), entry("moss/talk", "conversation", "TalkStub", { enabledAt: 5, source: "installed" })]);
    fireEvent.click(screen.getByRole("button", { name: "live" }));
    await act(() => settle());
    expect(document.querySelector('[data-stub="tasks"] output')!.textContent).toBe('{"id":"t-1","n":1}');
    fireEvent.click(screen.getByRole("button", { name: "transcript" }));
    await act(() => settle());
    expect(document.querySelector<HTMLElement>(".cl-tasks-list")!.hidden).toBe(true);
    // The conversation knows that they stand in front, so that its count of them says so.
    fireEvent.click(screen.getByRole("button", { name: "live, open" }));
    await act(() => settle());
    expect([document.querySelector<HTMLElement>(".cl-tasks-list")!.hidden, document.querySelector('[data-stub="tasks"] output')!.textContent]).toEqual([false, '{"id":"t-1","n":2}']);
  });

  test("what the session made has a tab of its own: the panel's page says how many files, and the library's page shows them for this session; without the library there is none", async () => {
    const route = { route: { route: "agent", params: { session: "code-1" } } };
    COMPONENTS.MadeStub = ({ props }) => <div data-stub="made">{JSON.stringify(props)}</div>;
    const { core } = await mount(route, [entry("library", "main", "MadeStub", { id: "library", key: "library" })], SESSIONS, undefined, {}, { "library.list": () => ({ items: Array.from({ length: 8 }, (_, n) => ({ id: `o.code-1.${n}` })), more: false, asking: false }) });
    const asked = () => core.calls.filter((c) => c.method === "library.list").map((c) => c.params);
    expect(asked()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle());
    const row = document.querySelector<HTMLElement>('[data-panel-option="outputs"]')!;
    expect([row.textContent, asked()]).toEqual(["Outputs8", [{ session: "code-1", limit: 100 }]]);
    fireEvent.click(row);
    await act(() => settle());
    expect(JSON.parse(document.querySelector("[data-stub=made]")!.textContent!)).toMatchObject({ session: "code-1" });
    cleanup();
    await mount(route);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle());
    expect(document.querySelector('[data-panel-option="outputs"]')).toBeNull();
  });

  test("a card in a session this window doesn't show holds nothing", async () => {
    const { approvals } = await mount({ route: { route: "settings", params: {} }, under: { route: "agent", params: { session: "code-1" } } });
    act(() => approvals.set([card("c-other", { session: "code-0" })]));
    await act(() => settle());
    expect(document.querySelector(".cl-window__dialog [data-stub='main:settings']")).toBeTruthy();
  });


  test("a route no plugin fills says so; the status bar shows only when a plugin fills it", async () => {
    await mount({ route: { route: "usage", params: {} } });
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
    expect(document.querySelector(".cl-window__status")).toBeNull();
    cleanup();
    await mount(undefined, [entry("moss-usage", "status", "Status")]);
    expect(document.querySelector(".cl-window__status [data-stub='status']")).toBeTruthy();
  });

  test("an app's title bar says its name from the route's `title` (the shell does not list the sidebar's apps itself), the key when none", async () => {
    await mount({ route: { route: "reel", params: { title: "Reel" } } });
    expect(document.querySelector(".cl-tab[data-page] .cl-tab__title")?.textContent).toBe("Reel");
    cleanup();
    await mount({ route: { route: "reel", params: {} } });
    expect(document.querySelector(".cl-tab[data-page] .cl-tab__title")?.textContent).toBe("reel");
  });
});

describe("the session tabs in the top bar", () => {
  const tabTitles = () => [...document.querySelectorAll(".cl-window__bar .cl-tab[data-tab] .cl-tab__title")].map((e) => e.textContent);
  const selectedId = () => document.querySelector(".cl-window__bar .cl-tab[data-selected]")?.getAttribute("data-tab") ?? null;
  const route = () => stubText("sidebar") ?? "";
  const press = async (name: string) => { fireEvent.click(screen.getByRole("button", { name })); await act(() => settle(20)); };

  test("opening a session opens its tab and switches to it; opening it again selects the tab it has", async () => {
    await mount({ route: { route: "start", params: {} } });
    expect(tabTitles()).toEqual([]);
    expect(document.querySelector(".cl-tab--start[data-selected]")).not.toBeNull();
    await press("go code");
    expect(tabTitles()).toEqual(["The panels"]);
    expect(selectedId()).toBe("code-1");
    expect(document.querySelector(".cl-tab--start[data-selected]")).toBeNull();
    await press("go older");
    expect(tabTitles()).toEqual(["The panels", "Older"]);
    expect(selectedId()).toBe("code-0");
    // Back to the first by its tab, and by the sidebar's row again: no second tab.
    fireEvent.click(screen.getByRole("tab", { name: "The panels" }));
    await act(() => settle(20));
    expect(route()).toContain('"session":"code-1"');
    await press("go older");
    await press("go code");
    expect(tabTitles()).toEqual(["The panels", "Older"]);
    expect(selectedId()).toBe("code-1");
  });

  test("closing a tab leaves the session; the neighbour on the right is selected, else the left, else the start page", async () => {
    const { core } = await mount({ route: { route: "agent", params: { session: "code-1" } } });
    await press("go older");
    await press("go agent");
    expect(tabTitles()).toEqual(["The panels", "Older", "Fix the dates"]);
    // The middle one, shown: its right neighbour.
    fireEvent.click(screen.getByRole("tab", { name: "Older" }));
    await act(() => settle(20));
    await press("Close Older");
    expect(tabTitles()).toEqual(["The panels", "Fix the dates"]);
    expect(selectedId()).toBe("agent-1");
    // The last, shown: its left neighbour.
    await press("Close Fix the dates");
    expect(tabTitles()).toEqual(["The panels"]);
    expect(selectedId()).toBe("code-1");
    // The only one: the start page.
    await press("Close The panels");
    expect(tabTitles()).toEqual([]);
    expect(route()).toContain('"route":"start"');
    expect(document.querySelector(".cl-tab--start[data-selected]")).not.toBeNull();
    // A tab that is not shown closes without leaving the shown one.
    await press("go code");
    await press("go older");
    await press("Close The panels");
    expect(tabTitles()).toEqual(["Older"]);
    expect(selectedId()).toBe("code-0");
    // Only tabs closed: no session was stopped, interrupted or removed.
    expect(core.calls.filter((c) => /^session\./.test(c.method))).toEqual([]);
  });

  test("exactly one tab has the selected state: the start page's, a session's, or a page's; a tab that is only hovered is not selected", async () => {
    const selected = () => document.querySelectorAll(".cl-window__bar .cl-tab[data-selected]").length;
    await mount({ route: { route: "start", params: {} } });
    expect(selected()).toBe(1);
    await press("go code");
    await press("go older");
    await press("go agent");
    expect(selected()).toBe(1);
    fireEvent.mouseOver(document.querySelector('.cl-tab[data-tab="code-1"]')!);
    expect(selected()).toBe(1);
    expect(document.querySelector(".cl-tab[data-selected]")?.getAttribute("data-tab")).toBe("agent-1");
    await press("go plugins");
    expect(selected()).toBe(1);
    expect(document.querySelector(".cl-tab[data-selected]")?.hasAttribute("data-page")).toBe(true);
    fireEvent.click(document.querySelector(".cl-tab--start")!);
    await act(() => settle(20));
    expect(selected()).toBe(1);
    expect(document.querySelector(".cl-tab--start[data-selected]")).not.toBeNull();
  });

  test("a page's tab wears a picture and closes back to the session last shown, else to the start page", async () => {
    const opened = await mount({ route: { route: "start", params: {} } });
    const page = () => document.querySelector(".cl-window__bar .cl-tab[data-page]");
    await press("go code");
    await press("go older");
    await press("go code");
    await opened.send({ tabKey: { n: 1, chord: "new" } });
    await act(() => settle(20));
    expect(page()?.querySelector(".cl-tab__shard")).not.toBeNull();
    await press("Close New session");
    expect(page()).toBeNull();
    expect(selectedId()).toBe("code-1");
    await press("go plugins");
    expect(page()?.querySelector("svg")).not.toBeNull();
    await opened.send({ tabKey: { n: 2, chord: "close" } });
    await act(() => settle(20));
    expect(selectedId()).toBe("code-1");
    // With no session's tab open it goes to the start page.
    await press("Close The panels");
    await press("Close Older");
    await press("go plugins");
    await press("Close Plugins");
    expect(document.querySelector(".cl-tab--start[data-selected]")).not.toBeNull();
  });

  test("a middle click closes a tab; the start page's tab has no close and a middle click does nothing to it", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } });
    await press("go older");
    const first = document.querySelector('.cl-tab[data-tab="code-1"]')!;
    fireEvent.mouseDown(first, { button: 1 });
    fireEvent(first, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await act(() => settle(20));
    expect(tabTitles()).toEqual(["Older"]);
    const start = document.querySelector(".cl-tab--start")!;
    expect(start.querySelector(".cl-tab__close")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Close Start/ })).toBeNull();
    fireEvent(start, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await act(() => settle(20));
    expect(document.querySelector(".cl-tab--start")).not.toBeNull();
    expect(selectedId()).toBe("code-0");
    fireEvent.click(start);
    await act(() => settle(20));
    expect(route()).toContain('"route":"start"');
    expect(tabTitles()).toEqual(["Older"]);
  });

  test("Ctrl+Tab and Ctrl+Shift+Tab move between the tabs, the start page first, round the ends; no other press does", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } });
    await press("go older");
    const key = async (init: KeyboardEventInit) => { fireEvent.keyDown(document.body, { key: "Tab", ...init }); await act(() => settle(20)); };
    await key({ ctrlKey: true });
    expect(document.querySelector(".cl-tab--start[data-selected]")).not.toBeNull();
    await key({ ctrlKey: true });
    expect(selectedId()).toBe("code-1");
    await key({ ctrlKey: true, shiftKey: true });
    expect(document.querySelector(".cl-tab--start[data-selected]")).not.toBeNull();
    await key({ ctrlKey: true, shiftKey: true });
    expect(selectedId()).toBe("code-0");
    await key({});
    await key({ metaKey: true });
    expect(selectedId()).toBe("code-0");
  });

  test("a session in main has no status line over the composer and none in the bar; the panel toggles stay as they were", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } });
    await waitFor(() => expect(document.querySelector(".cl-agent-tab[data-place=\"main\"] .cl-bot-tab__composer")).not.toBeNull());
    expect(document.querySelector(".cl-agent-tab__status")).toBeNull();
    expect(document.querySelector(".cl-window__bar")!.textContent).not.toContain("Waiting for you");
    // The toggles are the last thing in the bar, in their own toolbar, with nothing else in it.
    const bar = document.querySelector(".cl-window__bar")!;
    const toolbar = bar.querySelector(".cl-window__toggles")!;
    expect(bar.lastElementChild).toBe(toolbar);
    expect(toolbar.firstElementChild?.classList.contains("cl-panel-toggles")).toBe(true);
    expect(toggles()).toContain("Terminal");
  });

  test("a session uses the mark and dark variant from its backend, with a letter for an unknown agent", async () => {
    const icon = { mediaType: "image/png", data: "YQ==", at: 1 };
    const iconDark = { ...icon, data: "Yg==" };
    await mount({ route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] }, [],
      [s("code-1", { kind: "coding", backend: "sample" }), s("code-0", { kind: "coding", backend: "unknown" })],
      undefined, {}, { "agent.backends": () => ({ backends: [{ id: "sample", name: "Sample", icon, iconDark }] }) });
    const tab = document.querySelector('[data-tab="code-1"]')!;
    await waitFor(() => expect(tab.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,YQ=="));
    expect(tab.querySelector("source")?.getAttribute("srcset")).toBe("data:image/png;base64,Yg==");
    expect(document.querySelector('[data-tab="code-0"] [data-agent-mark=letter]')?.textContent).toBe("U");
    expect(document.querySelector("[data-tab] [data-shard]")).toBeNull();
  });

  test("both MOSS backends use one default shard and change together on a settings event", async () => {
    const { api, changedShard } = await mount({ route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] }, [], SESSIONS.map(row => row.id === "code-1" ? { ...row, backend: "moss" } : row));
    const seeds = () => [...document.querySelectorAll(".cl-tab[data-tab] [data-shard]")].map((node) => node.getAttribute("data-shard"));
    expect(seeds()).toEqual(["session-5", "session-5"]);
    await act(async () => {
      await api.settings.set("appearance.shard", JSON.stringify({ seed: "Garden", shape: "egg" }));
      changedShard();
      await settle();
    });
    expect(seeds()).toEqual(["Garden", "Garden"]);
  });

  test("the window wears the shard's colour, and changes with it at once", async () => {
    const { api, changedShard } = await mount({ route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1"] });
    const colour = () => document.querySelector<HTMLElement>(".cl-window")!.style.getPropertyValue("--cl-person");
    const before = colour();
    expect(before).toMatch(/^#[0-9A-F]{6}$/i);
    await act(async () => {
      await api.settings.set("appearance.shard", JSON.stringify({ seed: "Garden", seam: "#1AAAAB" }));
      changedShard();
      await settle();
    });
    expect([colour(), before === colour()]).toEqual(["#1AAAAB", false]);
  });

  test("a turn blocked on a card shows needs-you on the tab's mark, though the engine keeps it at prompting; after the answer the mark clears", async () => {
    const working = [s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "The panels", backend: "moss-code", startedAt: 5, status: "prompting" })];
    const { approvals } = await mount({ route: { route: "agent", params: { session: "code-1" } } }, [], working);
    const shard = () => document.querySelector('.cl-tab[data-tab="code-1"] [data-shard="session-5"]');
    const badge = () => shard()?.querySelector("[data-shard-badge]")?.getAttribute("data-status") ?? null;
    await waitFor(() => expect(shard()?.getAttribute("data-mood")).toBe("thinking"));
    expect(badge()).toBeNull();
    act(() => approvals.set([card("c-wait", { session: "code-1" })]));
    await act(() => settle(20));
    expect(badge()).toBe("needs-you");
    expect(document.querySelector(".cl-agent-tab__status")).toBeNull();
    act(() => approvals.set([]));
    await act(() => settle(20));
    expect(shard()?.getAttribute("data-mood")).toBe("thinking");
    expect(badge()).toBeNull();
  });

  test("a session whose own list says a card or question waits reads Waiting for you; a failure's name still comes first", () => {
    const line = (extra: Partial<SessionView>) => {
      cleanup();
      render(<TestLayer runtime={runtimeWith({ api: () => fakeApi({}) })}><AgentStatus session={s("a", extra)} /></TestLayer>);
      return document.querySelector(".cl-agent-tab__state")?.textContent;
    };
    expect(line({ status: "prompting", needsYou: { cards: 1, questions: 0 } })).toBe("Waiting for you");
    expect(line({ status: "prompting", needsYou: { cards: 0, questions: 1 } })).toBe("Waiting for you");
    expect(line({ status: "prompting", needsYou: { cards: 0, questions: 0 } })).toBe("Working");
    expect(line({ status: "idle", failure: "crashed", needsYou: { cards: 1, questions: 0 } })).toBe("Crashed");
  });
});

describe("the tab keys follow the row you are in (the app takes ⌘/Ctrl+T, ⌘/Ctrl+W and Ctrl+Tab and asks the shell)", () => {
  const rowsPanel = () => [...document.querySelectorAll('[data-panel-tab] [role="tab"]')].map((t) => t.textContent);
  const front = () => document.querySelector(".cl-panel__view:not([hidden])")?.getAttribute("data-view") ?? null;
  const sessionTabs = () => [...document.querySelectorAll(".cl-window__bar .cl-tab[data-tab]")].map((e) => e.getAttribute("data-tab"));
  const route = () => stubText("sidebar") ?? "";
  /** Puts the focus where a person has it. */
  const focusIn = (selector: string) => { const el = document.querySelector<HTMLElement>(selector)!; el.tabIndex = 0; el.focus(); };
  const key = async (opened: Awaited<ReturnType<typeof mount>>, n: number, chord: "new" | "close" | "next" | "prev", where?: "panel") => { await opened.send({ tabKey: { n, chord, ...(where !== undefined ? { where } : {}) } }); };
  const OPEN = { route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] };
  const withSheets = [entry("sheets", "panel", "Sheets", { key: "sheets", id: "panel-sheets", source: "installed", fields: { title: "Sheets" } })];

  for (const way of ["key", "middle click"]) test("a refused terminal closes on the second " + way, async () => {
    let calls = 0;
    closeTerminal = async () => { calls++; throw new Error("The terminal is busy."); };
    const opened = await mount(OPEN);
    const close = async (n: number) => {
      if (way === "key") await key(opened, n, "close", "panel");
      else {
        const tab = document.querySelector('[data-panel-tab="terminal"]')!;
        fireEvent.mouseDown(tab, { button: 1 });
        fireEvent(tab, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
        await act(() => settle());
      }
    };
    await close(1);
    expect(screen.getByText("The terminal is busy.")).toBeTruthy();
    expect(rowsPanel()).toEqual(["Terminal"]);
    await close(2);
    expect(calls).toBe(2);
    expect(screen.queryByText("The terminal is busy.")).toBeNull();
    expect(rowsPanel()).toEqual([]);
    expect(sessionTabs()).toEqual(["code-1"]);
  });

  test("closing a session's tab closes no terminal of it: what runs there goes on", async () => {
    let calls = 0;
    closeTerminal = async () => { calls++; };
    await mount(OPEN);
    const tab = document.querySelector('.cl-tab[data-tab="code-1"]')!;
    fireEvent.mouseDown(tab, { button: 1 });
    fireEvent(tab, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await act(() => settle());
    expect(sessionTabs()).toEqual([]);
    expect(calls).toBe(0);
  });

  test("with the focus in the panel: new shows the options page, next and previous move between its tabs, close closes the front one; the session strip is left alone", async () => {
    const opened = await mount(OPEN, withSheets);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(document.querySelector('[data-panel-option="sheets#sheets"]')!);
    await act(() => settle(20));
    expect(rowsPanel()).toEqual(["Terminal", "Sheets"]);
    focusIn(".cl-panel-tabs");
    await key(opened, 1, "prev");
    expect(front()).toBe("terminal");
    await key(opened, 2, "next");
    expect(front()).toBe("sheets#sheets");
    await key(opened, 3, "new");
    expect(document.querySelector("[data-panel-options]")).not.toBeNull();
    focusIn(".cl-panel-tabs");
    await key(opened, 4, "close");
    // The options page is in front: nothing of the panel's to close, so the key goes on to the session strip (one tab, code-1).
    expect(route()).toContain('"route":"start"');
  });

  test("close with the focus in the panel closes the front panel tab, and a held one asks first", async () => {
    const opened = await mount(OPEN, withSheets);
    focusIn(".cl-panel-tabs");
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m-term", held: true }));
    await key(opened, 1, "close");
    expect(screen.getByRole("alertdialog").textContent).toContain("Close Terminal?");
    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));
    await act(() => settle(20));
    expect(rowsPanel()).toEqual([]);
    expect(route()).toContain('"route":"agent"');
  });

  test("with the focus anywhere else the same keys act on the session strip: close closes the shown session's tab, new opens the page a session is started from", async () => {
    const opened = await mount(OPEN);
    expect(sessionTabs()).toEqual(["code-1"]);
    (document.activeElement as HTMLElement | null)?.blur();
    await key(opened, 1, "new");
    expect(route()).toContain('"route":"new"');
    fireEvent.click(screen.getByRole("button", { name: "go code" }));
    await act(() => settle(20));
    await key(opened, 2, "close");
    expect(sessionTabs()).toEqual([]);
    expect(route()).toContain('"route":"start"');
    // The terminal tab was not touched by the strip's close.
  });

  test("a browser page's chord comes with where: panel, whatever the document's focus is", async () => {
    const opened = await mount(OPEN, withSheets);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(document.querySelector('[data-panel-option="sheets#sheets"]')!);
    await act(() => settle(20));
    (document.activeElement as HTMLElement | null)?.blur();
    await key(opened, 1, "prev", "panel");
    expect(front()).toBe("terminal");
    await key(opened, 2, "close", "panel");
    expect(rowsPanel()).toEqual(["Sheets"]);
    expect(sessionTabs()).toEqual(["code-1"]);
  });

  test("Ctrl+Tab pressed in the shell's own document follows the focus the same way", async () => {
    await mount(OPEN, withSheets);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(document.querySelector('[data-panel-option="sheets#sheets"]')!);
    await act(() => settle(20));
    focusIn(".cl-panel-tabs");
    fireEvent.keyDown(document.activeElement!, { key: "Tab", ctrlKey: true });
    await act(() => settle(20));
    expect(front()).toBe("terminal");
  });

  test("the shell tells the app how many tabs it could close, so the window closes only when none is left", async () => {
    const reports: { tabs?: { panel: number; sessions: number } }[] = [];
    await mount(OPEN, withSheets, SESSIONS, undefined, { report: (r: (typeof reports)[number]) => { reports.push(r); } });
    expect(reports.at(-1)!.tabs).toEqual({ panel: 1, sessions: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle(20));
    expect(reports.at(-1)!.tabs).toEqual({ panel: 0, sessions: 1 });
  });
});

describe("several terminals, the session column's button, and pages a bot opened", () => {
  const rowTitles = () => [...document.querySelectorAll('[data-panel-tab] [role="tab"]')].map((t) => t.textContent);
  const front = () => document.querySelector(".cl-panel__view:not([hidden])")?.getAttribute("data-view") ?? null;
  const OPEN = { route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] };

  test("each terminal is a tab of its own, named by its place, with no strip inside; + opens another; closing one leaves the others", async () => {
    await mount(OPEN);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(document.querySelector('[data-panel-option="terminal"]')!);
    await act(() => settle(20));
    expect(rowTitles()).toEqual(["Terminal 1", "Terminal 2"]);
    expect(document.querySelectorAll('[data-view^="terminal"]')).toHaveLength(2);
    expect(front()).toBe(document.querySelectorAll('[data-view^="terminal"]')[1]!.getAttribute("data-view"));
    // The shortcut (the bar's, with the panel closed) fronts the terminal used last, and opens no third.
    fireEvent.click(screen.getByRole("tab", { name: "Terminal 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(rowTitles()).toEqual(["Terminal 1", "Terminal 2"]);
    expect(front()).toBe("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Close Terminal 2" }));
    await act(() => settle(20));
    expect(rowTitles()).toEqual(["Terminal"]);
    // Each terminal's view is told it is a single one: it draws no strip of its own.
    expect(stubText("panel:terminal")).toContain('"single"');
  });

  test("the session column keeps a button of its own in the bar, whether or not the panel is open", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } });
    // The bar's button (the options page lists the column as "Session" too).
    const button = () => document.querySelector<HTMLButtonElement>('.cl-window__toggles button[aria-label="Session"]')!;
    expect(button().getAttribute("aria-pressed")).toBe("false");
    expect(stubText("panel:session")).toBeNull();
    fireEvent.click(button());
    await act(() => settle(20));
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(stubText("panel:session")).toContain('"sessionKind":"coding"');
    // Opening the panel does not take it away.
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("[data-panel-options]")).not.toBeNull();
    fireEvent.click(button());
    await act(() => settle(20));
    expect(stubText("panel:session")).toBeNull();
  });

  test("pages the session's browser holds join the row as tabs with the panel closed and no browser tab, and are not fronted", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/browser-view", "panel", "BrowserPages", { key: "browser" })]);
    expect(document.querySelector("[data-page-watcher]")).not.toBeNull();
    expect(document.querySelector(".cl-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle(20));
    expect(rowTitles()).toEqual(["Browser", "Browser"]);
    // Not fronted: the options page still shows.
    expect(document.querySelector("[data-panel-options]")).not.toBeNull();
  });
});

describe("a panel tab is titled with what it shows, its icon its type's", () => {
  const rowTitles = () => [...document.querySelectorAll('[data-panel-tab] [role="tab"]')].map((t) => t.getAttribute("aria-label") ?? t.textContent);
  const OPEN = { route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] };

  test("two Files presses keep their own request ids and mounted state through the shell", async () => {
    const opened = await mount(OPEN, [entry("office", "panel", "NamedSheets", { key: "sheets", id: "panel-sheets", source: "installed", fields: { title: "Sheets" } })]);
    const show = (n: number, documentId: string) => opened.send({ act: { n, act: { kind: "panel", view: "office#sheets", to: "open", documentId } } });
    await show(1, "first");
    fireEvent.click(document.querySelector("[data-request=first]")!);
    await show(2, "second");
    expect(document.querySelector("[data-view]:not([hidden]) [data-request=second]")).toBeTruthy();
    expect(rowTitles()).toEqual(["Terminal", "Quarterly budget forecast 2026.xlsx", "Budget.xlsx"]);
    fireEvent.click(document.querySelector('[data-panel-tab="office#sheets"] [role=tab]')!);
    await act(() => settle(20));
    expect(document.querySelector("[data-view]:not([hidden]) [data-request=first]")).toBeTruthy();
    expect(rowTitles()).toEqual(["Terminal", "Quarterly budget forecast 2026.xlsx", "Budget.xlsx"]);
  });

  test("a document's tab shows the file's name and follows a rename; its icon stays the panel's; the close names it", async () => {
    await mount(OPEN, [entry("sheets", "panel", "NamedSheets", { key: "sheets", id: "panel-sheets", source: "installed", fields: { title: "Sheets" } })]);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    fireEvent.click(document.querySelector('[data-panel-option="sheets#sheets"]')!);
    await act(() => settle(20));
    expect(rowTitles()).toEqual(["Terminal", "Budget.xlsx"]);
    fireEvent.click(document.querySelector("[data-rename]")!);
    await act(() => settle(20));
    expect(rowTitles()).toEqual(["Terminal", "Quarterly budget forecast 2026.xlsx"]);
    expect(document.querySelector('[data-panel-tab="sheets#sheets"]')?.getAttribute("data-panel-type")).toBe("Sheets");
    expect(document.querySelector('[data-panel-tab="sheets#sheets"] .cl-tab__tail')?.textContent).toBe(".xlsx");
    expect(document.querySelector('[data-panel-tab="sheets#sheets"] img[data-site-icon]')).toBeNull();
    expect(screen.getByRole("button", { name: "Close Quarterly budget forecast 2026.xlsx" })).toBeTruthy();
  });

  test("a browser tab shows its page's title and its site's icon, and the globe for a site with none", async () => {
    await mount({ route: { route: "agent", params: { session: "code-1" } } }, [entry("moss/browser-view", "panel", "BrowserIconPages", { key: "browser" })]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle(20));
    expect(rowTitles()).toEqual(["Example Domain", "No icon here"]);
    const [first, second] = [...document.querySelectorAll<HTMLElement>("[data-panel-tab]")];
    expect(first!.querySelector("img[data-site-icon]")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(second!.querySelector("img[data-site-icon]")).toBeNull();
    expect(second!.querySelector("svg")).not.toBeNull();
  });
});

describe("the side panel's kept width", () => {
  const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => DOMRect };
  const was = proto.getBoundingClientRect;
  afterEach(() => { proto.getBoundingClientRect = was; });
  const lay = (win: number) => {
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const width = this.classList.contains("cl-window") ? win : this.classList.contains("cl-window__sidebar") ? 247 : this.classList.contains("cl-window__panel") ? 600 : 0;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };
  };
  const code = { route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] };

  test("Session beside a narrow conversation puts the panel away and keeps its open tabs", async () => {
    await mount(code);
    const main = document.querySelector<HTMLElement>(".cl-window__main")!;
    main.getBoundingClientRect = () => ({ width: 590 } as DOMRect);
    fireEvent.click(document.querySelector('.cl-window__toggles button[aria-label="Session"]')!);
    await act(() => settle(20));
    expect([!!document.querySelector(".cl-panel"), !!document.querySelector("[data-side-panel]")]).toEqual([false, true]);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    await act(() => settle(20));
    expect(document.querySelector('[data-panel-tab="terminal"] [role=tab]')?.getAttribute("aria-selected")).toBe("true");
  });

  test("is read back at the start, and a double click on the edge clears it", async () => {
    lay(1440);
    startSettings = { panelWidth: 520 };
    const { api } = await mount(code);
    const w = document.querySelector(".cl-window") as HTMLElement;
    expect(w.style.getPropertyValue("--cl-panel-w")).toBe("520px");
    expect(w.hasAttribute("data-panel-sized")).toBe(true);
    fireEvent.doubleClick(document.querySelector(".cl-panel-resizer")!);
    await act(() => settle(5));
    expect(w.hasAttribute("data-panel-sized")).toBe(false);
    expect(api.stored.get("panelWidth") ?? null).toBeNull();
  });

  test("the latest width from another window wins even when the previous read comes last", async () => {
    lay(1440);
    const { api, changedWidth } = await mount(code);
    const old = Promise.withResolvers<number>();
    let n = 0;
    const get = api.settings.get;
    api.settings.get = (async (key: string) => key !== "panelWidth" ? get(key) : ++n === 1 ? old.promise : 510) as typeof get;
    changedWidth();
    changedWidth();
    await act(() => settle(5));
    await act(async () => { old.resolve(420); await settle(5); });
    expect(document.querySelector<HTMLElement>(".cl-window")?.style.getPropertyValue("--cl-panel-w")).toBe("510px");
  });

  test("a refused width leaves a quiet line until the next try", async () => {
    lay(1440);
    const { api } = await mount(code);
    const edge = document.querySelector(".cl-panel-resizer")!;
    const set = api.settings.set;
    api.settings.set = async () => { throw new Error("The engine is away."); };
    const resize = async () => {
      fireEvent.keyDown(edge, { key: "ArrowLeft" });
      fireEvent.keyUp(edge, { key: "ArrowLeft" });
      await act(() => settle(5));
    };
    await resize();
    expect(screen.getByText("The engine is away.")).toBeTruthy();
    api.settings.set = set;
    await resize();
    expect(screen.queryByText("The engine is away.")).toBeNull();
  });

  test("a width set with the keys is written once, on release, as the one app-wide value", async () => {
    lay(1440);
    const { api } = await mount(code);
    const w = document.querySelector(".cl-window") as HTMLElement;
    expect(w.hasAttribute("data-panel-sized")).toBe(false);
    const edge = document.querySelector(".cl-panel-resizer")!;
    fireEvent.keyDown(edge, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(edge, { key: "ArrowLeft", shiftKey: true });
    expect(api.stored.has("panelWidth")).toBe(false);
    fireEvent.keyUp(edge, { key: "ArrowLeft" });
    await act(() => settle(5));
    expect(api.stored.get("panelWidth")).toBe(715);
    expect(w.style.getPropertyValue("--cl-panel-w")).toBe("715px");
  });

  test("a stored value out of range is ignored", async () => {
    lay(1440);
    startSettings = { panelWidth: 12 };
    await mount(code);
    expect((document.querySelector(".cl-window") as HTMLElement).hasAttribute("data-panel-sized")).toBe(false);
  });
});

describe("the panel filling the area", () => {
  const code = { route: { route: "agent", params: { session: "code-1" } }, panels: ["terminal"] } as ShellStart;
  const winEl = () => document.querySelector(".cl-window") as HTMLElement;
  const fillButton = () => document.querySelector("[data-panel-expand]") as HTMLButtonElement;
  const filled = () => winEl().hasAttribute("data-panel-full");

  test("a press on the button at the row's right end fills the area, with the conversation kept as it was; a second press brings the split back", async () => {
    await mount(code);
    const conversation = document.querySelector("[data-stub='conversation']") as HTMLElement;
    const main = document.querySelector(".cl-window__main") as HTMLElement;
    main.scrollTop = 33;
    expect(filled()).toBe(false);
    // Before the last sign, which hides the panel.
    expect([...document.querySelectorAll(".cl-panel-tabs button")].slice(-2)[0] === fillButton()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Fill the window with the panel" }));
    expect(filled()).toBe(true);
    expect(document.querySelector("[data-stub='conversation']")).toBe(conversation);
    expect(document.querySelector(".cl-window__main")).toBe(main);
    expect(main.scrollTop).toBe(33);
    expect(document.querySelector(".cl-panel-resizer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to the conversation and the panel" }));
    expect(filled()).toBe(false);
    expect(document.querySelector("[data-stub='conversation']")).toBe(conversation);
    expect(main.scrollTop).toBe(33);
  });

  test("Escape puts the split back when nothing inside the panel took the key", async () => {
    await mount(code);
    fireEvent.click(fillButton());
    expect(filled()).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(filled()).toBe(false);
    fireEvent.click(fillButton());
    expect(filled()).toBe(true);
    // A field, a menu or a key a part handled itself is that part's own Escape.
    const field = document.createElement("input");
    document.querySelector(".cl-window__panel")!.append(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(filled()).toBe(true);
    const handled = (e: Event) => e.preventDefault();
    document.body.addEventListener("keydown", handled, { once: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(filled()).toBe(true);
    field.remove();
  });

  test("Escape pressed inside a browser page of the panel (the desktop app counts it as panelEscape) puts the split back too, and does nothing while the split is showing", async () => {
    const opened = await mount(code);
    await opened.send({ panelEscape: 1 });
    expect(filled()).toBe(false);
    fireEvent.click(fillButton());
    expect(filled()).toBe(true);
    await opened.send({ panelEscape: 2 });
    expect(filled()).toBe(false);
  });

  test("a change the person made themselves (a card with its subject) is not drawn in the conversation, so it never brings the split back", async () => {
    const { approvals } = await mount(code);
    fireEvent.click(fillButton());
    act(() => approvals.set([card("card-own", { subject: "device-add" })]));
    await act(() => settle(20));
    expect(filled()).toBe(true);
    expect(fillButton().disabled).toBe(false);
  });

  test("a question or approval waiting in the conversation brings the split back at once and holds the button off; once answered, the panel fills the area again", async () => {
    const { approvals } = await mount(code);
    fireEvent.click(fillButton());
    expect(filled()).toBe(true);
    act(() => approvals.set([card("c-wait", { session: "code-1" })]));
    await act(() => settle(20));
    expect(filled()).toBe(false);
    expect(fillButton().disabled).toBe(true);
    act(() => approvals.set([]));
    await act(() => settle(20));
    expect(fillButton().disabled).toBe(false);
    expect(filled()).toBe(true);
  });

  test("a card that comes while the person holds something waits with the split until they let go; its answer does the same", async () => {
    const held = new Held();
    const { approvals, send } = await mount(code);
    await send({ held });
    fireEvent.click(fillButton());
    act(() => held.set(true));
    act(() => approvals.set([card("c-held", { session: "code-1" })]));
    await act(() => settle(20));
    expect(filled()).toBe(true);
    act(() => held.set(false));
    expect(filled()).toBe(false);
    act(() => held.set(true));
    act(() => approvals.set([]));
    await act(() => settle(20));
    expect(filled()).toBe(false);
    act(() => held.set(false));
    expect(filled()).toBe(true);
    // Answered before they let go: nothing moved, and nothing does.
    act(() => held.set(true));
    act(() => approvals.set([card("c-brief", { session: "code-1" })]));
    await act(() => settle(20));
    act(() => approvals.set([]));
    await act(() => settle(20));
    act(() => held.set(false));
    expect(filled()).toBe(true);
  });

  test("hiding the panel ends it: showing it again brings the split", async () => {
    await mount(code);
    fireEvent.click(fillButton());
    expect(filled()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector(".cl-panel")).toBeNull();
    expect(filled()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(document.querySelector(".cl-panel")).not.toBeNull();
    expect(filled()).toBe(false);
  });
});

test("the first project offers installed agents and starts only with a picked folder", async () => {
  const { NewSession } = await import("../client/NewSession");
  const calls = fakeCore({
    "agent.backends": () => ({ backends: ["other", "moss-code", "absent"].map(id => ({
      id, name: id, computers: [{ computer: "Here", installed: id !== "absent" }],
    })) }),
    "computer.list": () => ({ computers: [{ name: "Here", link: "self" }] }),
    "agent.recent": () => ({ backend: "other" }),
    "agent.options": () => ({ known: true, models: [{ id: "studio/text", name: "Text", efforts: ["low", "high"] }] }),
    "ui.pick": () => ({ token: "fixture-folder", name: "Garden" }),
    "agent.start": () => ({ session: "new" }),
  });
  const starts: string[] = [];
  const page = render(<TestLayer runtime={runtimeWith({ core: () => calls })}>
    <NewSession firstProject initialChoice={{ model: "studio/text", effort: "high" }} onStarted={id => starts.push(id)} />
  </TestLayer>);
  await act(() => settle(30));
  expect(page.container.querySelector("select")).toBeNull();
  expect(page.container.querySelector("[data-setup-model-picker]")?.textContent).toContain("high");
  const agents = [...page.container.querySelectorAll<HTMLInputElement>(".cl-new-session__agent input")];
  expect(agents.map(a => a.value)).toEqual(["moss-code", "other"]);
  expect(agents[0]!.checked).toBe(true);
  const start = page.container.querySelector<HTMLButtonElement>(".cl-new-session__start")!;
  expect(start.disabled).toBe(true);
  fireEvent.click(page.container.querySelector(".cl-new-session__folder button")!);
  await act(() => settle(20));
  fireEvent.click(start);
  await act(() => settle(20));
  expect(calls.calls.filter(c => c.method === "agent.start").map(c => c.params)).toEqual([{ backend: "moss-code", root: "fixture-folder", model: "studio/text", effort: "high" }]);
  expect(starts).toEqual(["new"]);
});

/** What the window's store holds now, put back after this document is gone: a document that loads anew finds it so (one that goes away clears nothing). */
function atReload(): () => void {
  const held = Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).map((k) => [k, sessionStorage.getItem(k)!]));
  return () => { sessionStorage.clear(); for (const [k, v] of Object.entries(held)) sessionStorage.setItem(k, v); };
}

test("the new session page: the folders come with the model over them, never before it; what was chosen and typed is there when the window loads anew, and gone once the page was left", async () => {
  const { NewSession } = await import("../client/NewSession");
  sessionStorage.clear();
  let answer: () => void = () => undefined, held = true;
  const options = { known: true, source: "catalog", models: [{ id: "a/one", name: "One", efforts: ["low", "high"], defaultEffort: "low" }, { id: "a/two", name: "Two" }] };
  const core = fakeCore({
    "agent.backends": () => ({ backends: [{ id: "moss-code", name: "MOSS", canOrchestrate: true, computers: [{ computer: "Here", installed: true }] }] }),
    "computer.list": () => ({ computers: [{ name: "Here", link: "self" }] }),
    "agent.recent": () => ({ backend: "moss-code", folders: 1 }),
    "agent.options": () => (held ? new Promise((r) => { answer = () => r(options); }) : options),
    "ui.pick": () => ({ recent: [{ token: "pick-1", name: "website" }] }),
    "agent.start": () => ({ session: "new" }),
  });
  const show = () => render(<TestLayer runtime={runtimeWith({ core: () => core })}><NewSession onStarted={() => undefined} /></TestLayer>);
  const $ = <T extends Element = HTMLElement>(q: string) => document.querySelector<T>(q);
  let page = show();
  await act(() => settle(30));
  // The folders are read, the models aren't: nothing to press yet that would move.
  expect([$(".cl-new-session__agent") !== null, $(".cl-new-session__recent-folder")]).toEqual([true, null]);
  await act(async () => { answer(); await settle(20); });
  held = false;
  expect($(".cl-new-session__recent-folder")!.textContent).toBe("website");
  fireEvent.click($(".cl-new-session__recent-folder")!);
  fireEvent.change($("select")!, { target: { value: "a/two" } });
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  fireEvent.change($("input[maxlength]")!, { target: { value: "Garden" } });
  await act(() => settle(20));
  const back = atReload();
  page.unmount();
  back();
  page = show();
  await act(() => settle(30));
  const now = () => [$(".cl-new-session__folder-name")?.textContent, $<HTMLSelectElement>("select")?.value, $<HTMLInputElement>("input[maxlength]")?.value, $<HTMLButtonElement>(".cl-new-session__start")?.disabled];
  expect(now()).toEqual(["website", "a/two", "Garden", false]);
  page.unmount();
  page = show();
  await act(() => settle(30));
  expect(now()).toEqual([undefined, "a/one", undefined, true]);
  page.unmount();
});

const STORE = { id: "store", name: "Store" };
const projectView = (more: object = {}) => ({ id: "store", name: "Storefront", icon: "leaf", colour: "teal", computer: "Studio", root: "home/Studio/store", backend: "moss-code", createdAt: 1, updatedAt: 1, ...more });

test("a project's main conversation: its mark and name on the tab, its menu and tools in the bar, its sessions and context beside it", async () => {
  const lead = s("store", { kind: "coding", title: "Store", project: STORE, needsYou: { cards: 1, questions: 0 } });
  const ui = s("ui", { kind: "coding", title: "Design", project: STORE, status: "prompting" });
  const { core } = await mount({ route: { route: "agent", params: { session: lead.id } } }, [entry("moss/panel", "panel", "Column", { key: "members", when: { session: "coding" } }), entry("moss/panel", "panel", "Column", { key: "project", when: { session: "coding" } })], [lead, ui, ...SESSIONS], undefined, {}, {
    "projects.list": () => ({ projects: [projectView()] }), "projects.edit": () => ({ ok: true }), "projects.get": () => ({ project: projectView(), sessions: [ui], suggestions: [] }),
  });
  const tab = document.querySelector('[data-tab="store"]')!;
  expect(tab.querySelector("[data-project-mark]")!.getAttribute("data-project-mark")).toBe("teal");
  expect(tab.querySelector(".cl-tab__dot")!.getAttribute("data-status")).toBe("needs-you");
  expect(document.querySelector(".cl-window")!.getAttribute("data-split")).toBe("conversation");
  expect([...document.querySelectorAll('[data-panel-tab] [role="tab"]')].map((t) => t.closest("[data-panel-tab]")!.getAttribute("data-panel-tab"))).toEqual(["members", "project"]);
  expect(document.querySelector('[data-panel-tab="members"] [role="tab"]')!.getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector(".cl-project")).toBeNull();
  const pick = (name: string) => { fireEvent.click(screen.getByRole("button", { name: "More for Storefront" })); fireEvent.click(screen.getByRole("menuitem", { name })); };
  pick("Pin project");
  await act(() => settle(20));
  expect(core.calls.filter((c) => c.method === "projects.edit").map((c) => c.params)).toEqual([{ id: "store", patch: { pinned: true } }]);
  expect(stubText("composer")).toContain('"lead":true');
  fireEvent.click(screen.getByRole("button", { name: "Project settings" }));
  await act(() => settle(20));
  expect(stubText("sidebar")).toContain('"route":"projects","params":{"edit":"store"}');
});

test("a session of a project leads back to its main conversation", async () => {
  const lead = s("store", { kind: "coding", title: "Store", project: STORE });
  await mount({ route: { route: "agent", params: { session: "ui" } } }, [], [lead, s("ui", { kind: "coding", title: "Design", project: STORE }), ...SESSIONS], undefined, {}, { "projects.list": () => ({ projects: [projectView()] }) });
  fireEvent.click(screen.getByRole("button", { name: "Back to Storefront" }));
  await act(() => settle(20));
  expect(stubText("sidebar")).toContain('"session":"store"');
});

test("Tell every session sends the person's words once to all of them, closes when each got them, and names the one that didn't", async () => {
  const answers: object[] = [{ refused: { about: "environment", why: "Studio can't be reached now." } }, { told: 1, missed: [{ session: "ui", title: "Design", environment: "Laptop", why: "off" }] }, { told: 2, missed: [] }];
  const { core } = await mount({ route: { route: "agent", params: { session: "store" } } }, [], [s("store", { kind: "coding", title: "Store", project: STORE })], undefined, {}, {
    "projects.tell": () => answers.shift(), "projects.list": () => ({ projects: [projectView()] }),
  });
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Tell every session" }));
  const write = (text: string) => fireEvent.change(screen.getByRole("textbox", { name: "Message to every session of Storefront" }), { target: { value: text } });
  const press = async (name: RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await act(() => settle(20)); };
  open();
  expect(screen.getByRole("dialog", { name: "Tell every session" }).closest(".cl-over-ground")!.parentElement!.className).toContain("cl-window");
  expect((screen.getByRole("button", { name: /^Send/ }) as HTMLButtonElement).disabled).toBe(true);
  write("Use metres.");
  await press(/^Send/);
  expect(screen.getByRole("alert").textContent).toBe("Studio can't be reached now.");
  await press(/^Send/);
  expect(document.querySelector(".cl-tell__sum")!.textContent).toBe("1 session got it. This one may not have:");
  expect(document.querySelector(".cl-tell__missed")!.textContent).toBe("DesignLaptop is off");
  await press(/^Done/);
  expect(screen.queryByRole("dialog")).toBeNull();
  open();
  write("And grams.");
  await press(/^Send/);
  expect(screen.queryByRole("dialog")).toBeNull();
  const sent = core.calls.filter((c) => c.method === "projects.tell").map((c) => c.params as { id: string; text: string; clientMessageId: string });
  expect(sent.map((p) => [p.id, p.text])).toEqual([["store", "Use metres."], ["store", "Use metres."], ["store", "And grams."]]);
  // The same words after a slip are the same message.
  expect(sent[0]!.clientMessageId).toBe(sent[1]!.clientMessageId);
  expect(sent[2]!.clientMessageId).not.toBe(sent[0]!.clientMessageId);
});

test("Tell every session isn't drawn over a request that waits in the conversation", async () => {
  await mount({ route: { route: "agent", params: { session: "store" } } }, [], [s("store", { kind: "coding", title: "Store", project: STORE, needsYou: { cards: 1, questions: 0 } })], undefined, {}, { "projects.list": () => ({ projects: [projectView()] }) });
  fireEvent.click(screen.getByRole("button", { name: "Tell every session" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a session of a project can be taken out of it from the bar", async () => {
  const { core } = await mount({ route: { route: "agent", params: { session: "ui" } } }, [], [s("store", { kind: "coding", title: "Store", project: STORE }), s("ui", { kind: "coding", title: "Design", project: STORE })], undefined, {}, {
    "projects.list": () => ({ projects: [projectView()] }), "projects.moveSession": () => ({ refused: { about: "environment", why: "Laptop can't be reached now." } }),
  });
  fireEvent.click(screen.getByRole("button", { name: "More for Design" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Take out of the project" }));
  await act(() => settle(20));
  expect(core.calls.filter((c) => c.method === "projects.moveSession").map((c) => c.params)).toEqual([{ session: "ui", project: null }]);
  expect(document.body.textContent).toContain("Laptop can't be reached now.");
});

test("a project's menu moves it to an environment that can be reached, from the one it runs on alone", async () => {
  const at = (name: string, more: object = {}) => ({ name, device: name.toLowerCase(), state: "online", level: "automatic", link: "up", ...more });
  const all = [at("Studio", { link: "self" }), at("Laptop"), at("Attic", { state: "offline" }), at("Phone", { kind: "phone" })];
  const { core, api } = await mount({ route: { route: "agent", params: { session: "store" } } }, [], [s("store", { kind: "coding", title: "Store", project: STORE })], undefined, {}, {
    "projects.list": () => ({ projects: [projectView()] }), "session.move": () => ({ ok: true }), "session.moveStatus": () => ({ state: "packing", computer: "Laptop", asking: false }),
  });
  Object.assign(api, { computers: { list: async () => all, watch: () => () => undefined } });
  fireEvent.click(screen.getByRole("button", { name: "More for Storefront" }));
  await act(() => settle(20));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move to" }));
  expect(screen.queryByRole("menuitem", { name: "Attic" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Phone" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Laptop" }));
  await act(() => settle(20));
  expect(core.calls.filter((c) => c.method === "session.move").map((c) => c.params)).toEqual([{ id: "store", computer: "Laptop", ask: false }]);
  expect(screen.getByRole("dialog", { name: "Move Storefront to Laptop" })).toBeDefined();
});

test("finishing a project asks first, once, and keeps every session", async () => {
  const { core } = await mount({ route: { route: "agent", params: { session: "store" } } }, [], [s("store", { kind: "coding", title: "Store", project: STORE })], undefined, {}, {
    "agent.finishProject": () => ({ ok: true }), "projects.list": () => ({ projects: [projectView()] }),
  });
  const choose = () => { fireEvent.click(screen.getByRole("button", { name: "More for Storefront" })); fireEvent.click(screen.getByRole("menuitem", { name: "Finish project" })); };
  choose();
  expect(screen.getByText(/Every session stays/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(core.calls.some((c) => c.method === "agent.finishProject")).toBe(false);
  choose();
  const finish = screen.getByRole("button", { name: "Finish project" });
  fireEvent.click(finish);
  fireEvent.click(finish);
  await act(() => settle(20));
  expect(core.calls.filter((c) => c.method === "agent.finishProject")).toEqual([{ method: "agent.finishProject", params: { session: "store" } }]);
});

test("a new project's welcome says it is looking, then what could come first; a press puts it in the composer and sends nothing", async () => {
  let got: object = { suggestions: [], looking: true };
  const { ProjectOpening, useOpening } = await import("../client/ProjectHeader");
  const Welcome = () => { const opened = useOpening("store"); return opened === undefined ? null : <ProjectOpening opened={opened} onTake={(t) => taken.push(t)} />; };
  const taken: string[] = [], core = fakeCore({ "projects.get": () => ({ project: projectView({ createdAt: new Date(2026, 5, 1, 10, 20).getTime() }), sessions: [], ...got }) });
  render(<TestLayer runtime={runtimeWith({ core: () => core })}><Welcome /></TestLayer>);
  await act(() => settle(20));
  expect(document.querySelector(".cl-opening__day")!.textContent).toContain("Jun 1 at 10:20 AM");
  expect(screen.getByText(/^Welcome to Storefront/)).toBeDefined();
  expect(screen.getByRole("status").textContent).toContain("Suggestions follow");
  got = { suggestions: [{ title: "Read the code", text: "Have a session read the code." }] };
  await act(async () => { core.emit("projects_changed", { type: "projects_changed" }); await settle(20); });
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Read the code/ }));
  expect(taken).toEqual(["Have a session read the code."]);
});

describe("a window opens as it was closed", () => {
  const at = (session: string) => ({ route: "agent", params: { session } });
  const strip = () => [...document.querySelectorAll(".cl-window__bar .cl-tab:not(.cl-tab--start) .cl-tab__title")].map((t) => t.textContent);
  const named = (...ids: string[]) => ids.map((id) => SESSIONS.find((x) => x.id === id)!.title!);

  test("its tabs, the one in front and the side panel are there; what it has open is told again as it changes", async () => {
    const told: { route?: unknown; tabs: string[]; panelTabs: Record<string, unknown> }[] = [];
    const kept = { route: at("code-1"), tabs: ["code-0", "code-1"], panels: {}, panelTabs: { "agent:code-1": { tabs: [{ id: "terminal:1", kind: "terminal" }], front: "terminal:1", shown: true, seq: 0 } } };
    await mount(undefined, [], SESSIONS, undefined, { kept, onKeep: (s: never) => told.push(s) });
    expect([strip(), title()]).toEqual([named("code-0", "code-1"), named("code-1")[0]!]);
    expect(document.querySelector(".cl-panel-tabs")).toBeTruthy();
    expect(told.at(-1)).toMatchObject({ route: at("code-1"), tabs: ["code-0", "code-1"], panelTabs: { "agent:code-1": { shown: true, front: "terminal:1" } } });
  });

  test("the session in front is gone meanwhile: the window opens at another of its tabs, with no empty one and no word of it", async () => {
    await mount(undefined, [], SESSIONS, undefined, { kept: { route: at("code-gone"), tabs: ["code-0", "code-gone"], panels: {}, panelTabs: {} } }, {}, { get: async () => { throw new Error("not_found"); } });
    await act(() => settle(20));
    expect([strip(), title()]).toEqual([named("code-0"), named("code-0")[0]!]);
  });

  test("a private chat is in the window and in nothing it tells", async () => {
    const told: unknown[] = [];
    const sessions = SESSIONS.map((x) => (x.id === "code-1" ? ({ ...x, private: true } as SessionView) : x));
    await mount(undefined, [], sessions, undefined, { kept: { tabs: ["code-0"], route: at("code-1"), panels: {}, panelTabs: {} }, onKeep: (s: unknown) => told.push(s) });
    expect(title()).toBe(named("code-1")[0]!);
    expect(JSON.stringify(told)).not.toContain("code-1");
    expect(told.at(-1)).toMatchObject({ tabs: ["code-0"] });
  });
});

