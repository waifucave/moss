// The terminal on the runtime: a shell on the session's computer, in its folder, through the plugin API's `terminal`.
import { fakeApi, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalEntry } from "../client/entry";

afterEach(cleanup);

const CODE: SessionView = { id: "code-1", kind: "coding", computer: "Laptop", root: "home/Laptop/code/tarot", status: "idle", startedAt: 0, updatedAt: 0 };

describe("the terminal entry", () => {
  test("a slow join cannot replace the next session's terminal or leave a listener behind", async () => {
    const first = Promise.withResolvers<{ data: string }>();
    const listening = new Set<string>();
    const api = fakeApi({ terminal: {
      open: async () => ({ terminalId: "unused" }), input: async () => undefined,
      join: async (session) => session === "first" ? first.promise : { data: "current" },
      onData: (id) => { listening.add(id); return () => { listening.delete(id); }; },
      resize: async () => undefined, close: async () => undefined,
    } });
    const runtime = runtimeWith({ api: () => api });
    const at = (session: string) => <TestLayer runtime={runtime}><TerminalEntry props={{ session, agentTab: { id: session, title: session } }} /></TestLayer>;
    const view = render(at("first"));
    view.rerender(at("second"));
    await act(() => settle());
    expect([...listening]).toEqual(["second"]);
    await act(async () => { first.resolve({ data: "old" }); await settle(); });
    expect(screen.getByRole("log").textContent).toBe("current");
    view.unmount();
    expect(listening.size).toBe(0);
  });

  test("opens in the session's folder on its environment, shows what comes back, and sends keys and pastes apart", async () => {
    const opens: unknown[] = [];
    const writes: unknown[] = [];
    const feeds = new Map<string, (data: string, exited?: { code: number | null }) => void>();
    let n = 0;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined,  get: async () => CODE },
      terminal: {
        open: async (o) => {
          opens.push(o);
          return { terminalId: `t${++n}` };
        },
        input: async (id, event) => void writes.push([id, event.type, (event as unknown as KeyboardEvent).key ?? null]),
        join: async () => ({ data: "" }), onData: (id, fn) => {
          feeds.set(id, fn);
          return () => feeds.delete(id);
        },
        resize: async () => undefined,
        close: async () => undefined,
      },
    });
    const header = document.createElement("div");
    document.body.append(header);
    render(
      <TestLayer runtime={runtimeWith({ api: () => api })}>
        <TerminalEntry props={{ session: "code-1", header }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(opens).toEqual([{ computer: "Laptop", cwd: "home/Laptop/code/tarot", session: "code-1", cols: 100, rows: 30 }]);
    act(() => feeds.get("t1")!("$ bun test\n"));
    expect(screen.getByRole("log").textContent).toContain("$ bun test");
    fireEvent.keyDown(screen.getByRole("log"), { key: "l" });
    fireEvent.paste(screen.getByRole("log"), { clipboardData: { getData: () => "echo a\necho b\n" } });
    // Each goes as the event itself: the runtime derives the bytes from a trusted one.
    expect(writes).toEqual([["t1", "keydown", "l"], ["t1", "paste", null]]);
    // Its tabs sit in the panel's header row.
    expect(header.querySelector('[role="tab"]')?.textContent).toBe("Laptop 1");
    fireEvent.click(header.querySelector('[aria-label="New terminal"]')!);
    await act(() => settle());
    expect(opens).toHaveLength(2);
    act(() => feeds.get("t2")!("", { code: 0 }));
    expect(screen.getByRole("log").textContent).toContain("Exited with code 0");
    header.remove();
  });

  test("a terminal that can't be opened is said, the first or another one, and Try again opens it", async () => {
    // The part's own sheet on the page: the line has to be shown by it, not only be there.
    const sheet = document.createElement("style");
    sheet.textContent = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
    document.head.append(sheet);
    const shown = () => getComputedStyle(screen.getByRole("status")).display;
    let n = 0, refuse = true;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => { if (refuse) throw new Error("Laptop can't be reached"); return { terminalId: `t${++n}` }; },
        input: async () => undefined, join: async () => ({ data: "" }), onData: () => () => undefined, resize: async () => undefined, close: async () => undefined,
      },
    });
    const header = document.createElement("div");
    document.body.append(header);
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><TerminalEntry props={{ session: "code-1", header }} /></TestLayer>);
    await act(() => settle());
    expect([screen.getByRole("status").textContent, shown()]).toEqual(["The terminal couldn’t open. Try again", "block"]);
    refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(() => settle());
    expect(screen.queryByRole("status")).toBeNull();
    refuse = true;
    fireEvent.click(header.querySelector('[aria-label="New terminal"]')!);
    await act(() => settle());
    expect([screen.getByRole("status").textContent, shown()]).toEqual(["The terminal couldn’t open. Try again", "block"]);
    // The one that runs stays in sight, and the line stands in its column.
    expect(screen.getByRole("status").parentElement).toBe(screen.getByRole("log").parentElement);
    refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(() => settle());
    expect([...header.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Laptop 1", "Laptop 2"]);
    expect(screen.queryByRole("status")).toBeNull();
    header.remove();
    sheet.remove();
  });

  test("typing that didn't reach the terminal is said, with the way to a new one; a key the app doesn't hand on says nothing", async () => {
    let n = 0, refuse: string | undefined;
    const heard: string[] = [];
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => ({ terminalId: `t${++n}` }), join: async () => ({ data: "" }), onData: () => () => undefined, resize: async () => undefined, close: async () => undefined,
        input: async (id) => { if (refuse !== undefined) throw new Error(refuse); heard.push(id); },
      },
    });
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><TerminalEntry props={{ session: "code-1" }} /></TestLayer>);
    await act(() => settle());
    const type = () => act(async () => { fireEvent.keyDown(screen.getByRole("log"), { key: "l" }); await settle(); });
    await type();
    refuse = "only a key press the app saw in this frame reaches a terminal";
    await type();
    expect([heard, screen.queryByRole("status")]).toEqual([["t1"], null]);
    // The engine started anew: the terminal it had is gone.
    refuse = "no terminal t1";
    await type();
    expect(screen.getByRole("status").textContent).toBe("What you typed didn’t reach this terminal. New terminal");
    refuse = undefined;
    await act(async () => { fireEvent.click(screen.getByRole("status").querySelector("button")!); await settle(); });
    expect(screen.queryByRole("status")).toBeNull();
    await type();
    expect(heard).toEqual(["t1", "t2"]);
  });

  test("as a host's tab (the side panel draws each terminal as a tab): one terminal, no strip of its own, and the host's handle ends its shell", async () => {
    const closed: string[] = [];
    let n = 0;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => ({ terminalId: `t${++n}` }),
        input: async () => undefined,
        join: async () => ({ data: "" }), onData: () => () => undefined,
        resize: async () => undefined,
        close: async (id: string) => void closed.push(id),
      },
    });
    const header = document.createElement("div");
    document.body.append(header);
    const control: { current: { close(): void } | null } = { current: null };
    const view = render(
      <TestLayer runtime={runtimeWith({ api: () => api })}>
        <TerminalEntry props={{ session: "code-1", header, single: { control } }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(n).toBe(1);
    expect(header.querySelector('[role="tab"]')).toBeNull();
    expect(control.current).not.toBeNull();
    await act(async () => { await control.current!.close(); });
    expect(closed).toEqual(["t1"]);
    view.unmount();
    expect(control.current).toBeNull();
    header.remove();
  });

  test("a tab the session's agent opened: joined, not opened, with what it said, the name the agent gave it, and the person's keys", async () => {
    const writes: unknown[] = [], closed: string[] = [], opens: unknown[] = [];
    let feed: ((data: string, exited?: { code: number | null }) => void) | undefined;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async (o) => { opens.push(o); return { terminalId: "t1" }; },
        join: async (session, id) => { feed!("your name? "); return { data: `${session} ${id}\r\nyour name? ` }; },
        input: async (id, event) => void writes.push([id, (event as unknown as KeyboardEvent).key]),
        onData: (_id, fn) => { feed = fn; return () => undefined; },
        resize: async () => undefined,
        close: async (id: string) => void closed.push(id),
      },
    });
    const control: { current: { close(): void } | null } = { current: null };
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><TerminalEntry props={{ session: "code-1", single: { control }, agentTab: { id: "tab_1_x", title: "Sign in" } }} /></TestLayer>);
    await act(() => settle());
    expect(opens).toEqual([]);
    // What came while it answered stands once.
    expect(screen.getByRole("log").textContent).toBe("code-1 tab_1_x\nyour name? ");
    fireEvent.keyDown(screen.getByRole("log"), { key: "A" });
    expect(writes).toEqual([["tab_1_x", "A"]]);
    act(() => feed!("Ada\r\nhello Ada\r\n"));
    act(() => feed!("", { code: 0 }));
    expect(screen.getByRole("log").textContent).toContain("your name? Ada\nhello Ada\n\nExited with code 0");
    // The agent's next command in the same tab.
    act(() => feed!("$ again\r\n"));
    expect(screen.getByRole("log").textContent).not.toContain("Exited");
    await act(async () => { await control.current!.close(); });
    expect(closed).toEqual(["tab_1_x"]);
  });

  test("a terminal on an environment out of reach says so, whether it was open or not, and is joined once that is back", async () => {
    let up = false, joins = 0;
    let feed: ((data: string, exited?: { code: number | null }) => void) | undefined;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => ({ terminalId: "never" }),
        input: async () => { if (!up) throw new Error("Studio can't be reached now, and this session is there."); },
        join: async () => { joins++; if (!up) throw new Error("Studio can't be reached now, and this session is there."); return { data: "Go on? " }; },
        onData: (_id, fn) => { feed = fn; return () => { feed = undefined; }; },
        resize: async () => undefined,
        close: async () => undefined,
      },
    });
    const runtime = runtimeWith({ api: () => api });
    const at = (away?: string) => <TestLayer runtime={runtime}><TerminalEntry props={{ session: "code-1", single: { control: { current: null } }, agentTab: { id: "tab_1_x", title: "Sign in", ...(away === undefined ? {} : { away }) } }} /></TestLayer>;
    const { rerender } = render(at("Studio"));
    await act(() => settle());
    expect([screen.queryByRole("log") === null, screen.getByRole("status").textContent]).toEqual([true, "Studio can't be reached now."]);
    up = true;
    rerender(at());
    await act(() => settle());
    expect([joins, screen.getByRole("log").textContent, screen.queryByRole("status") === null]).toEqual([2, "Go on? ", true]);
    // It goes while it is open: what stood there stays, a key gets nowhere and breaks nothing.
    up = false;
    rerender(at("Studio"));
    fireEvent.keyDown(screen.getByRole("log"), { key: "y" });
    await act(() => settle());
    expect([screen.getByRole("log").textContent, screen.getByRole("status").textContent]).toEqual(["Go on? ", "Studio can't be reached now."]);
    // Back, it is told anew, and isn't joined twice.
    up = true;
    rerender(at());
    await act(() => settle());
    act(() => feed!("\u001b[H\u001b[2JGo on? yes\r\n"));
    expect([joins, screen.getByRole("log").textContent]).toEqual([2, "Go on? yes\n"]);
  });

  test("a terminal whose shell runs on pipes says so in one line, once, and a console's doesn't", async () => {
    const feeds = new Map<string, (data: string, exited?: { code: number | null }, pipes?: boolean) => void>();
    let n = 0;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => ({ terminalId: `t${++n}` }),
        input: async () => undefined,
        join: async () => ({ data: "" }), onData: (id, fn) => {
          feeds.set(id, fn);
          return () => feeds.delete(id);
        },
        resize: async () => undefined,
        close: async () => undefined,
      },
    });
    const header = document.createElement("div");
    document.body.append(header);
    render(
      <TestLayer runtime={runtimeWith({ api: () => api })}>
        <TerminalEntry props={{ session: "code-1", header }} />
      </TestLayer>,
    );
    await act(() => settle());
    const NOTE = "This terminal is running without a console: no colours or full-screen programs.";
    act(() => feeds.get("t1")!("PS> "));
    expect(screen.queryByText(NOTE)).toBeNull();
    act(() => feeds.get("t1")!("", undefined, true));
    act(() => feeds.get("t1")!("ok\n", undefined, true));
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    header.remove();
  });
});

describe("a terminal's tab title", () => {
  test("is what it shows: its folder's name, then the title the program running in it sets", async () => {
    const { Spot } = await import("@waifucave/moss-plugin-sdk/ui");
    const { catalogSpot } = await import("@waifucave/moss-plugin-sdk/ui/testing");
    const feeds = new Map<string, (data: string) => void>();
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: { open: async () => ({ terminalId: "t1" }), join: async () => ({ data: "" }), input: async () => undefined, onData: (id, fn) => { feeds.set(id, fn as (d: string) => void); return () => feeds.delete(id); }, resize: async () => undefined, close: async () => undefined },
    });
    const titles: (string | null)[] = [];
    const control: { current: { close(): void } | null } = { current: null };
    const runtime = runtimeWith({
      api: () => api,
      spot: catalogSpot,
      entries: [{ pluginId: "moss/panel-terminal", id: "panel", spot: "panel", key: "terminal", component: "TerminalEntry", fields: { title: "Terminal" } }],
      component: (_p, name) => (name === "TerminalEntry" ? (TerminalEntry as never) : undefined),
    });
    render(
      <TestLayer runtime={runtime} spot="app.root">
        <Spot name="panel" spotKey="terminal" props={{ app: "terminal", session: "code-1", single: { control }, setTitle: (t: string | null) => titles.push(t) }} />
      </TestLayer>,
    );
    await act(() => settle());
    expect(titles.at(-1)).toBe("tarot");
    act(() => feeds.get("t1")!("\u001b]0;bun test\u0007$ "));
    await act(() => settle());
    expect(titles.at(-1)).toBe("bun test");
  });

  test("the title escapes a program sends, and a folder's own name", async () => {
    const { oscTitle, folderName } = await import("../client/title");
    expect(oscTitle("a\u001b]2;vim notes.md\u001b\\b\u001b]0;~/code\u0007")).toBe("~/code");
    expect(oscTitle("plain output")).toBeUndefined();
    expect([folderName("home/Laptop/code/tarot"), folderName("C:\\Users\\me\\repo\\"), folderName("/"), folderName(undefined)]).toEqual(["tarot", "repo", "/", undefined]);
  });
});

test("a terminal stays open when closing is refused and closes on the next try", async () => {
  let refuse = true, n = 0;
  const header = document.createElement("div");
  const api = fakeApi({
    sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
    terminal: {
      open: async () => ({ terminalId: String(++n) }), input: async () => undefined,
      join: async () => ({ data: "" }), onData: () => () => undefined,
      resize: async () => undefined, close: async () => { if (refuse) throw new Error("The terminal is busy."); },
    },
  });
  render(<TestLayer runtime={runtimeWith({ api: () => api })}><TerminalEntry props={{ session: "code-1", header }} /></TestLayer>);
  await act(() => settle());
  fireEvent.click(header.querySelector(".cl-term-tabs__new")!);
  await act(() => settle());
  const close = async () => { fireEvent.click(header.querySelector(".cl-term-tabs__close")!); await act(() => settle()); };
  await close();
  expect(screen.getByText("The terminal is busy.")).toBeTruthy();
  expect(header.querySelectorAll("[role=tab]")).toHaveLength(2);
  refuse = false;
  await close();
  expect(header.querySelectorAll("[role=tab]")).toHaveLength(1);
  expect(screen.queryByText("The terminal is busy.")).toBeNull();
});

for (const why of ["no terminal t1", "no terminal t1 of moss/panel-terminal's", "not connected", "MOSS Code isn't running", "the connection closed", "Studio can't be reached now."]) {
  test("a terminal tab closes without a refusal after " + why, async () => {
    const control: { current: { close(): Promise<void> } | null } = { current: null };
    let following = false;
    const api = fakeApi({ terminal: {
      open: async () => ({ terminalId: "unused" }), input: async () => undefined,
      join: async () => ({ data: "current" }), onData: () => { following = true; return () => { following = false; }; },
      resize: async () => undefined, close: async () => { throw new Error(why); },
    } });
    render(<TestLayer runtime={runtimeWith({ api: () => api })}><TerminalEntry props={{ session: "code-1", single: { control }, agentTab: { id: "t1", title: "Work" } }} /></TestLayer>);
    await act(() => settle());
    expect(following).toBe(true);
    await act(async () => { await control.current!.close(); });
    expect(following).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });
}

test("one refusal among three terminals leaves only that one, and only until the next close", async () => {
  let n = 0;
  const closed: string[] = [];
  const header = document.createElement("div");
  const control: { current: { close(): Promise<void> } | null } = { current: null };
  const api = fakeApi({
    sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
    terminal: {
      open: async () => ({ terminalId: String(++n) }), input: async () => undefined,
      join: async () => ({ data: "" }), onData: () => () => undefined, resize: async () => undefined,
      close: async id => { if (id === "2") throw new Error("Still busy."); closed.push(id); },
    },
  });
  const runtime = runtimeWith({ api: () => api });
  const panel = (single: boolean) => <TestLayer runtime={runtime}><TerminalEntry props={{ session: "code-1", header, ...(single ? { single: { control } } : {}) }} /></TestLayer>;
  const view = render(panel(false));
  await act(() => settle());
  for (let i = 0; i < 2; i++) {
    fireEvent.click(header.querySelector(".cl-term-tabs__new")!);
    await act(() => settle());
  }
  expect(header.querySelectorAll("[role=tab]")).toHaveLength(3);
  view.rerender(panel(true));
  await act(async () => { await expect(control.current!.close()).rejects.toThrow("Still busy."); });
  expect(closed).toEqual(["1", "3"]);
  await act(async () => { await control.current!.close(); });
  expect(closed).toEqual(["1", "3"]);
});
