// The terminal on the runtime: a shell on the session's computer, in its folder, through the plugin API's `terminal`.
import { fakeApi, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TerminalEntry } from "../client/entry";

afterEach(cleanup);

const CODE: SessionView = { id: "code-1", kind: "coding", computer: "Laptop", root: "home/Laptop/code/tarot", status: "idle", startedAt: 0, updatedAt: 0 };

describe("the terminal entry", () => {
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
        onData: (id, fn) => {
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

  test("as a host's tab (the side panel draws each terminal as a tab): one terminal, no strip of its own, and the host's handle ends its shell", async () => {
    const closed: string[] = [];
    let n = 0;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => ({ terminalId: `t${++n}` }),
        input: async () => undefined,
        onData: () => () => undefined,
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
    act(() => control.current!.close());
    expect(closed).toEqual(["t1"]);
    view.unmount();
    expect(control.current).toBeNull();
    header.remove();
  });

  test("a terminal whose shell runs on pipes says so in one line, once, and a console's doesn't", async () => {
    const feeds = new Map<string, (data: string, exited?: { code: number | null }, pipes?: boolean) => void>();
    let n = 0;
    const api = fakeApi({
      sessions: { list: async () => [], watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined, get: async () => CODE },
      terminal: {
        open: async () => ({ terminalId: `t${++n}` }),
        input: async () => undefined,
        onData: (id, fn) => {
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
      terminal: { open: async () => ({ terminalId: "t1" }), input: async () => undefined, onData: (id, fn) => { feeds.set(id, fn as (d: string) => void); return () => feeds.delete(id); }, resize: async () => undefined, close: async () => undefined },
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
