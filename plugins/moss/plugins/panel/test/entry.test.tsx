// The column beside the conversation, on the runtime: a coding session's (`panel` keyed `session`).
import { computerView, fakeApi, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lasted } from "../client/Elapsed";
import { GATHER, SessionColumn, SERVER_WAIT } from "../client/entry";

afterEach(cleanup);

const s = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "agent", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra });
const SESSIONS = [
  s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "The panels", backend: "Codex" }),
  s("sub-1", { parent: "code-1", backend: "OpenCode", title: "Lint", status: "prompting" }),
  s("s_alpha", { kind: "bot", bot: "alpha" }),
  s("agent-1", { parent: "s_alpha", backend: "Codex", title: "Fix the dates", status: "prompting" }),
  s("task-1", { kind: "side-thread", parent: "s_alpha", title: "Weekly digest", status: "idle" }),
];

function mount(node: (navigate: (r: unknown) => void, open: (id: string) => void) => ReactNode, sessions: SessionView[] = SESSIONS, calls: Record<string, (p: any) => unknown> = {}) {
  let say: ((v: SessionView) => void) | undefined;
  const core = fakeCore({
    "session.changes": () => ({ label: "lane/f-m2", added: 120, removed: 30, files: 9, uncommitted: 1, canCreatePr: true, prs: [{ title: "F-M2", repo: "acme/moss", number: 170, state: "closed", checks: "failed", url: "https://github.com/acme/moss/pull/170" }] }),
    "session.outputs": () => ({ items: [{ id: "o1", name: "Shell screens", kind: "page" }], more: 0 }),
    "session.context": () => ({ used: 0.2, tokens: 40_000, window: 200_000 }),
    "session.connectors": () => ({ total: 3, needSignIn: 1 }),
    "session.createPr": () => ({ pr: {} }),
    ...calls,
  });
  const api = fakeApi({
    sessions: { watch: (fn: (v: SessionView) => void) => { say = fn; return () => undefined; }, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined,  get: async (id) => sessions.find((x) => x.id === id)!, list: async () => sessions },
    computers: { list: async () => [computerView("Studio", { device: "d1", level: "ask-risky", link: "self", isMain: true })] },
  });
  const routes: unknown[] = [];
  const opened: string[] = [];
  render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => core })}>{node((r) => routes.push(r), (id) => opened.push(id))}</TestLayer>);
  const later = async () => { await act(async () => { await Bun.sleep(GATHER.ms + 20); }); await act(() => settle()); };
  return { core, routes, opened, of: (m: string) => core.calls.filter((c) => c.method === m).map((c) => c.params), say: async (v: SessionView) => { act(() => say!(v)); await later(); } };
}

describe("the session column", () => {
  test("each agent reads how it ended: a failure first, then the status; a waiting card still needs you", async () => {
    const kid = (id: string, extra: Partial<SessionView>) => s(id, { parent: "code-1", backend: "Codex", title: id, ...extra });
    mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding" }} />, [
      SESSIONS[0]!,
      kid("crashed-one", { failure: "crashed" }),
      kid("signin-one", { failure: "sign-in" }),
      kid("error-one", { failure: "error" }),
      kid("plain-one", {}),
      kid("again-one", { status: "prompting", failure: "crashed" }),
      kid("waiting-one", { failure: "crashed", needsYou: { cards: 1, questions: 0 } }),
    ]);
    await act(() => settle());
    const word = (id: string) => screen.getByRole("button", { name: new RegExp(id) }).querySelector(".cl-session__meta")!.textContent;
    expect(["crashed-one", "signin-one", "error-one", "plain-one", "again-one", "waiting-one"].map(word)).toEqual(["Crashed", "Needs sign-in", "Failed", "Finished", "Running", "Needs you"]);
  });

  test("a coding session's: its agents, where it runs, context, connectors, outputs and changes", async () => {
    const { core, routes, opened } = mount((navigate, open) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate, onOpenAgent: open }} />);
    await act(() => settle());
    expect(screen.getByText("This environment")).toBeTruthy();
    expect(screen.getByText("Level: Ask before risky actions")).toBeTruthy();
    expect(screen.getByText("moss · ~/projects")).toBeTruthy();
    expect(screen.getByRole("meter", { name: "20% of the context used" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 to sign in again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Shell screens/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "lane/f-m2: 9 files, 120 added, 30 removed" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Lint/ }));
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.click(screen.getByRole("button", { name: "Create PR" }));
    expect(opened).toEqual(["sub-1"]);
    expect(routes).toEqual([{ route: "settings", params: { section: "levels" } }]);
    expect(core.calls.filter((c) => c.method === "session.createPr").map((c) => c.params)).toEqual([{ id: "code-1" }]);
  });

  test("an agent's column has no changes: only a coding session's are read", async () => {
    const { core } = mount(() => <SessionColumn props={{ session: "agent-1", sessionKind: "agent" }} />);
    await act(() => settle());
    expect(core.calls.some((c) => c.method === "session.changes")).toBe(false);
    expect(screen.queryByRole("button", { name: /files, .* added/ })).toBeNull();
  });

  const CODE = SESSIONS[0]!;
  const column = () => <SessionColumn props={{ session: "code-1", sessionKind: "coding" }} />;

  test("a pull request says its number, its state and how its checks stand; a refused one says why under the button", async () => {
    const { of } = mount(column, SESSIONS, { "session.createPr": () => { throw new Error("Nothing is committed on fix yet. Commit the changes first."); } });
    await act(() => settle());
    expect(screen.getByRole("button", { name: /F-M2/ }).textContent).toBe("F-M2acme/moss #170 · Closed · checks failed");
    fireEvent.click(screen.getByRole("button", { name: "Create PR" }));
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toBe("Nothing is committed on fix yet. Commit the changes first.");
    expect(of("session.createPr")).toEqual([{ id: "code-1" }]);
  });

  test("where none can be made there is no button, and a folder with no git draws no changes", async () => {
    mount(column, SESSIONS, { "session.changes": () => ({ label: "main", added: 0, removed: 0, files: 0, prs: [], canCreatePr: false }) });
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Create PR" })).toBeNull();
    cleanup();
    mount(column, SESSIONS, { "session.changes": () => null });
    await act(() => settle());
    expect(screen.queryByText("Changes")).toBeNull();
  });

  test("the branch and repository from the session's row; its menu switches, makes a new one, and says why git won't", async () => {
    const { of, say } = mount(column, [{ ...CODE, branch: "fix", repository: "acme/moss" }], {
      "session.branches": () => ({ current: "fix", branches: [{ name: "fix" }, { name: "main" }, { name: "docs", elsewhere: true }, { name: "shared", remote: true }] }),
      "session.switchBranch": ({ branch }) => { if (branch === "main") throw new Error("Changes you haven't committed don't fit main: a.ts. Nothing changed. Commit them first."); return { branch }; },
    });
    await act(() => settle());
    expect(screen.getByText("acme/moss")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Branch fix" }));
    await act(() => settle());
    expect(screen.getByRole("button", { name: "docs Open in another folder" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "main" }));
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toContain("Nothing changed. Commit them first.");
    fireEvent.change(screen.getByRole("textbox", { name: "Find or name a branch" }), { target: { value: "try-two" } });
    fireEvent.click(screen.getByRole("button", { name: "New branch try-two" }));
    await act(() => settle());
    expect(of("session.switchBranch")).toEqual([{ id: "code-1", branch: "main" }, { id: "code-1", branch: "try-two", create: true }]);
    await say({ ...CODE, branch: "try-two" });
    expect(screen.getByRole("button", { name: "Branch try-two" })).toBeTruthy();
  });

  test("a command that serves a page shows its address: a press opens it here; on another environment it only says where", async () => {
    const row = (id: string, more: object) => ({ id, kind: "command", title: id, state: "running", startedAt: Date.now(), failed: 0, canStop: true, ...more });
    const opened: string[] = [];
    mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding", onOpenAddress: (url) => opened.push(url) }} />, SESSIONS, {
      "session.tasks": () => ({ tasks: [row("Web", { server: { url: "http://localhost:5173/", computer: "Studio" } }), row("Docs", { server: { url: "http://localhost:4000/", computer: "Laptop" } }), row("Boxed", { server: { url: "http://localhost:3000/", computer: "Studio", inside: true } })], running: 3, finished: 0 }),
    });
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "localhost:5173" }));
    expect(opened).toEqual(["http://localhost:5173/"]);
    expect(screen.queryByRole("button", { name: "localhost:4000" })).toBeNull();
    expect(screen.getByText("localhost:4000 on Laptop")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "localhost:3000" })).toBeNull();
    expect(screen.getByText("localhost:3000, only inside this session")).toBeTruthy();
  });

  test("a command that has said no address yet is asked again, until it says one", async () => {
    const wait = SERVER_WAIT.everyMs;
    SERVER_WAIT.everyMs = 5;
    try {
      let asked = 0;
      mount(column, SESSIONS, { "session.tasks": () => ({ tasks: [{ id: "web", kind: "command", title: "Web", state: "running", startedAt: Date.now(), failed: 0, canStop: true, ...(++asked < 3 ? {} : { server: { url: "http://localhost:5173/", computer: "Studio" } }) }], running: 1, finished: 0 }) });
      for (let i = 0; i < 6; i++) await act(async () => { await Bun.sleep(15); });
      expect(asked).toBe(3);
      expect(screen.getByText("localhost:5173")).toBeTruthy();
    } finally { SERVER_WAIT.everyMs = wait; }
  });

  test("what runs beside it: commands and agents with how long and how many steps failed; each is stopped, all are, the finished cleared", async () => {
    const now = Date.now();
    const list = [
      { id: "sub-1", kind: "session", session: "sub-1", title: "Lint", state: "running", startedAt: now - 69_000, failed: 2, canStop: true },
      { id: "cmd", kind: "command", title: "Dev server", state: "running", startedAt: now - 9_000, failed: 0, canStop: true },
      { id: "old", kind: "command", title: "Build", state: "failed", startedAt: now - 9_000_000, endedAt: now - 9_000_000 + 8_100_000, failed: 0, canStop: false },
    ];
    const { of, say } = mount(column, SESSIONS, { "session.tasks": () => ({ tasks: list, running: 2, finished: 1 }), "session.stopTask": () => ({ stopped: 1 }), "session.clearTasks": () => ({ ok: true }) });
    await act(() => settle());
    const texts = () => [...document.querySelectorAll(".cl-session__task")].map((e) => e.textContent);
    expect(texts()).toEqual(["Lint2 failedRunning1m 09s", "Dev serverRunning9s", "BuildFailed2h 15m"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop Dev server" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop all" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear finished" }));
    await act(() => settle());
    expect([of("session.stopTask"), of("session.clearTasks")]).toEqual([[{ id: "code-1", task: "cmd" }, { id: "code-1" }], [{ id: "code-1" }]]);
    // The session's row says a task ended: the list is read again.
    const asked = of("session.tasks").length;
    list.splice(1, 1);
    await say({ ...CODE, waiting: { tasks: 0, children: 1 } });
    expect([of("session.tasks").length, texts().length]).toEqual([asked + 1, 2]);
  });

  test("an agent that is over and was cleared leaves the list; one that runs or waits on the person never does", async () => {
    const child = (id: string, extra: Partial<SessionView>) => s(id, { kind: "agent", parent: "code-1", title: id, ...extra });
    mount(column, [CODE, child("cleared", {}), child("runs", { status: "prompting" }), child("asks", { needsYou: { cards: 1, questions: 0 } } as Partial<SessionView>)], { "session.tasks": () => ({ tasks: [], running: 0, finished: 0 }) });
    await act(() => settle());
    expect([...document.querySelectorAll(".cl-session__task .cl-session__name")].map((e) => e.textContent)).toEqual(["runs", "asks"]);
  });

  test("the changes are read again when the session's row says they moved, and not for another session's", async () => {
    const { of, say } = mount(column);
    await act(() => settle());
    await say({ ...CODE, added: 5 });
    await say({ ...CODE, added: 5 });
    await say(s("other", { added: 9 }));
    expect(of("session.changes").length).toBe(2);
  });

  test("how long, in words", () => {
    expect([9_400, 69_000, 1_309_000, 21_532_000].map(lasted)).toEqual(["9s", "1m 09s", "21m 49s", "5h 58m"]);
  });
});
