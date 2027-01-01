// The column beside the conversation, on the runtime: a coding session's (`panel` keyed `session`).
import { computerView, fakeApi, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import ja from "../locales/ja.json";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { LABEL_AFTER } from "@waifucave/moss-plugin-sdk/work-labels";
import { lasted } from "../client/Elapsed";
import { SessionColumn, SessionTasks } from "../client/entry";
import { CONNECTOR_WAIT, GATHER, SERVER_WAIT } from "../client/tasks";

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
  const says = new Set<(v: SessionView) => void>();
  const core = fakeCore({
    "session.changes": () => ({ label: "lane/f-m2", added: 120, removed: 30, files: 9, uncommitted: 1, canCreatePr: true, prs: [{ title: "F-M2", repo: "acme/moss", number: 170, state: "closed", checks: "failed", url: "https://github.com/acme/moss/pull/170" }] }),
    "session.outputs": ({ limit }) => (limit === 5 ? { items: [{ id: "o1", name: "Shell screens", kind: "page" }], more: 1 } : { items: [{ id: "o1", name: "Shell screens", kind: "page" }, { id: "o2", name: "notes.md", kind: "page" }], more: 0 }),
    "session.outputOpen": ({ output }) => { if (output === "o2") throw new Error("notes.md isn't there any more."); return { ok: true }; },
    "session.connectors": () => ({ total: 5, needSignIn: 1, items: ["Calendar", "Design files", "Issues", "Weather"].map((name) => ({ plugin: `acme/${name[0]!.toLowerCase()}`, name, needSignIn: name === "Issues" })) }),
    "session.createPr": () => ({ pr: {} }),
    ...calls,
  });
  const api = fakeApi({
    sessions: { watch: (fn: (v: SessionView) => void) => { says.add(fn); return () => void says.delete(fn); }, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined,  get: async (id) => sessions.find((x) => x.id === id)!, list: async () => sessions },
    computers: { list: async () => [computerView("Studio", { device: "d1", level: "ask-risky", link: "self", isMain: true })] },
  });
  const routes: unknown[] = [];
  const opened: string[] = [];
  render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => core })}>{node((r) => routes.push(r), (id) => opened.push(id))}</TestLayer>);
  const later = async () => { await act(async () => { await Bun.sleep(GATHER.ms + 20); }); await act(() => settle()); };
  return { core, routes, opened, of: (m: string) => core.calls.filter((c) => c.method === m).map((c) => c.params), say: async (v: SessionView) => { act(() => { for (const fn of says) fn(v); }); await later(); } };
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

  test("a coding session's: its agents, where it runs, connectors, outputs and changes; its level and its context are not asked for", async () => {
    const { core, routes, opened } = mount((navigate, open) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate, onOpenAgent: open }} />);
    await act(() => settle());
    expect(screen.getByText("This environment")).toBeTruthy();
    expect(document.querySelector(".cl-session__name:has(.cl-session__at)")!.textContent).toBe("moss · ~/projects");
    expect(core.calls.some((c) => c.method === "session.context")).toBe(false);
    expect(screen.getByRole("button", { name: /Issues/ }).textContent).toBe("IIssuesSign in");
    expect(screen.queryByRole("button", { name: /Weather/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Shell screens/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "lane/f-m2: 9 files, 120 added, 30 removed" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Lint/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create PR" }));
    expect(opened).toEqual(["sub-1"]);
    // Codex has instruction files of its own: no way to MOSS's from here.
    expect([routes, screen.queryByText("Instructions")]).toEqual([[], null]);
    expect(core.calls.filter((c) => c.method === "session.createPr").map((c) => c.params)).toEqual([{ id: "code-1" }]);
  });

  test("MOSS's own agent here: what it is told and remembers open in Settings; the further repositories are its pull requests'", async () => {
    const own = { ...SESSIONS[0]!, backend: "moss-code", branch: "fix", repository: "acme/moss" };
    const pr = (number: number, repo: string) => ({ number, repo, title: `F-${number}`, url: `https://github.com/${repo}/pull/${number}`, state: "open" });
    const { routes } = mount((navigate) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate }} />, [own], { "session.changes": () => ({ label: "fix", added: 1, removed: 0, files: 1, prs: [pr(1, "acme/moss"), pr(2, "acme/site"), pr(3, "acme/site")] }) });
    await act(() => settle());
    expect([...document.querySelectorAll(".cl-session__section:first-child .cl-session__row")].map((e) => e.textContent)).toEqual(["This environment", "moss · ~/projects", "fix", "acme/moss", "acme/site", "Instructions", "Memory", "Keep awake"]);
    fireEvent.click(screen.getByRole("button", { name: "Instructions" }));
    fireEvent.click(screen.getByRole("button", { name: "Memory" }));
    expect(routes).toEqual([{ route: "settings", params: { section: "coding", item: "coding.instructions" } }, { route: "settings", params: { section: "coding", item: "coding.memory" } }]);
    cleanup();
    // On another environment they are that one's: Settings here has nothing of them.
    mount((navigate) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate }} />, [{ ...own, computer: "Laptop" }]);
    await act(() => settle());
    expect(screen.queryByText("Instructions")).toBeNull();
  });

  test("an agent's column has no changes: only a coding session's are read", async () => {
    const { core } = mount(() => <SessionColumn props={{ session: "agent-1", sessionKind: "agent" }} />);
    await act(() => settle());
    expect(core.calls.some((c) => c.method === "session.changes")).toBe(false);
    expect(screen.queryByRole("button", { name: /files, .* added/ })).toBeNull();
  });

  const CODE = SESSIONS[0]!;
  const column = () => <SessionColumn props={{ session: "code-1", sessionKind: "coding" }} />;

  test("a pull request that could not open says so beside the changes", async () => {
    mount(column);
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: /^F-M2,/ }));
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toBe("The pull request couldn’t open.");
  });

  test("a pull request says its number, what it changes and how its checks stand; the button makes one, the arrow a draft; a refused one says why under it", async () => {
    const pr = (number: number, o: object) => ({ number, repo: "acme/moss", title: `F-${number}`, url: `https://github.com/acme/moss/pull/${number}`, state: "open", ...o });
    const prs = [
      pr(1, { checks: "failed", counts: { total: 12, done: 12, failed: 9 }, added: 14_005, removed: 1_106 }), pr(2, { checks: "running", counts: { total: 124, done: 98, failed: 0 } }),
      pr(3, { checks: "passed", counts: { total: 5, done: 5, failed: 0 } }), pr(4, { state: "merged", checks: "failed" }),
    ];
    const { of } = mount(column, SESSIONS, { "session.changes": () => ({ label: "fix", added: 1, removed: 0, files: 1, prs, canCreatePr: true }), "session.createPr": () => { throw new Error("Nothing is committed on fix yet. Commit the changes first."); } });
    await act(() => settle());
    expect([1, 2, 3, 4].map((n) => screen.getByRole("button", { name: new RegExp(`^F-${n},`) }).textContent)).toEqual(["F-1moss #1+14,005−1,1069 failing", "F-2moss #298/124", "F-3moss #3", "F-4moss #4"]);
    expect(screen.getByRole("button", { name: "F-1, acme/moss #1, Open, checks failed" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create PR" }));
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toBe("Nothing is committed on fix yet. Commit the changes first.");
    fireEvent.click(screen.getByRole("button", { name: "Other ways to create it" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Create draft PR" }));
    await act(() => settle());
    expect(of("session.createPr")).toEqual([{ id: "code-1" }, { id: "code-1", draft: true }]);
  });

  test("a pull request the agent made elsewhere names the agent; taken off, the list is read again", async () => {
    let linked = true;
    const url = "https://github.com/acme/site/pull/13";
    const { of } = mount(column, SESSIONS, {
      "session.changes": () => ({ label: "fix", added: 1, removed: 0, files: 1, prs: linked ? [{ number: 13, repo: "acme/site", title: "Names", url, state: "open", linked: true }] : [] }),
      "session.unlinkPr": () => { linked = false; return { ok: true }; },
    });
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "Linked by Codex: Names" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Take off this list" }));
    await act(() => settle());
    expect([of("session.unlinkPr"), screen.queryByText("Names")]).toEqual([[{ id: "code-1", url }], null]);
  });

  test("where none can be made there is no button, and a folder with no git draws no changes", async () => {
    mount(column, SESSIONS, { "session.changes": () => ({ label: "main", added: 0, removed: 0, files: 0, prs: [], canCreatePr: false }) });
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Create PR" })).toBeNull();
    // Nothing changed yet either: no "+0 −0", and no heading over nothing.
    expect(screen.queryByText("Changes")).toBeNull();
    expect(screen.queryByText("+0")).toBeNull();
    cleanup();
    mount(column, SESSIONS, { "session.changes": () => null });
    await act(() => settle());
    expect(screen.queryByText("Changes")).toBeNull();
  });

  test("the branch and repository from the session's row; its menu switches, makes a new one, and says why git won't", async () => {
    const { of, say } = mount(column, [{ ...CODE, branch: "fix", repository: "acme/moss" }], {
      "session.branches": () => ({ current: "fix", branches: [{ name: "fix" }, { name: "main" }, { name: "docs", elsewhere: true }, { name: "shared", remote: true }, ...Array.from({ length: 200 }, (_, i) => ({ name: `topic-${i}` }))] }),
      "session.switchBranch": ({ branch }) => { if (branch === "main") throw new Error("Changes you haven't committed don't fit main: a.ts. Nothing changed. Commit them first."); return { branch }; },
    });
    await act(() => settle());
    expect(screen.getByText("acme/moss")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Branch fix" }));
    await act(() => settle());
    expect(screen.getByRole("button", { name: "docs Open in another folder" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Only some matches/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Find or name a branch" }), { target: { value: "topic-199" } });
    expect(screen.getByRole("button", { name: "topic-199" })).toBeTruthy();
    expect(screen.queryByText(/Only some matches/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Find or name a branch" }), { target: { value: "" } });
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

  test("a folder on a commit alone still has the menu: another branch, or a new one from here; a folder with no repository has none", async () => {
    const { of } = mount(column, [{ ...CODE, branch: undefined, repository: "acme/moss" }], {
      "session.branches": () => ({ branches: [{ name: "main" }] }), "session.switchBranch": ({ branch }) => ({ branch }),
    });
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "No branch" }));
    await act(() => settle());
    expect([screen.queryByRole("button", { name: "Copy branch name" }), screen.queryByRole("button", { name: "main" }) !== null]).toEqual([null, true]);
    fireEvent.change(screen.getByRole("textbox", { name: "Find or name a branch" }), { target: { value: "keep-it" } });
    fireEvent.click(screen.getByRole("button", { name: "New branch keep-it" }));
    await act(() => settle());
    expect(of("session.switchBranch")).toEqual([{ id: "code-1", branch: "keep-it", create: true }]);
    cleanup();
    mount(column, [{ ...CODE, branch: undefined, repository: undefined }], {});
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "No branch" })).toBeNull();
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

  test("a connector's long work stands among the tasks with its own words, read again while it runs, and can be stopped", async () => {
    const wait = CONNECTOR_WAIT.ms;
    CONNECTOR_WAIT.ms = 10;
    try {
      let note = "1 of 3";
      const { of } = mount(() => <SessionTasks props={{ session: "code-1" }} />, SESSIONS, {
        "session.tasks": () => ({ tasks: [{ id: "connector-1", kind: "command", connector: true, title: "Video studio", state: "running", startedAt: Date.now(), failed: 0, canStop: true, note }], running: 1, finished: 0 }), "session.stopTask": () => ({ stopped: 1 }),
      });
      await act(() => settle());
      expect(screen.getByText("1 of 3")).toBeTruthy();
      note = "2 of 3";
      await act(async () => { await Bun.sleep(40); await settle(); });
      expect(screen.getByText("2 of 3")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Stop.*Video studio/ }));
      await act(() => settle());
      expect(of("session.stopTask")).toEqual([{ id: "code-1", task: "connector-1" }]);
    } finally { CONNECTOR_WAIT.ms = wait; }
  });

  test("a bot's panel shows what a connector does for it now, with its stop, and nothing of the bot's own commands", async () => {
    const at = Date.now();
    const { of } = mount(() => <SessionColumn props={{ session: "s_alpha", sessionKind: "bot" }} />, SESSIONS, {
      "session.tasks": () => ({ tasks: [
        { id: "connector-1", kind: "command", connector: true, title: "Video studio", state: "running", startedAt: at, failed: 0, canStop: true, note: "1 of 3" },
        { id: "connector-2", kind: "command", connector: true, title: "An older one", state: "done", startedAt: at, endedAt: at, failed: 0, canStop: false },
        { id: "sh", kind: "command", title: "sleep 100", state: "running", startedAt: at, failed: 0, canStop: true },
      ], running: 2, finished: 1 }), "session.stopTask": () => ({ stopped: 1 }),
    });
    await act(() => settle());
    expect(screen.getByText("Video studio")).toBeTruthy();
    expect(screen.getByText("1 of 3")).toBeTruthy();
    expect([screen.queryByText("sleep 100"), screen.queryByText("An older one")]).toEqual([null, null]);
    fireEvent.click(screen.getByRole("button", { name: /Stop.*Video studio/ }));
    await act(() => settle());
    expect(of("session.stopTask")).toEqual([{ id: "s_alpha", task: "connector-1" }]);
  });

  test("a connector that waits for a sign-in has its own Sign in; the press asks the engine and says where to go on, and it goes once signed in", async () => {
    let waits = true;
    const items = () => [{ plugin: "acme/i", name: "Issues", needSignIn: waits, ...(waits ? { canSignIn: true } : {}) }, { plugin: "acme/w", name: "Weather", needSignIn: false }];
    const { core, of, routes } = mount((navigate) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate }} />, SESSIONS, {
      "session.connectors": () => ({ total: 2, needSignIn: waits ? 1 : 0, items: items() }), "session.connectorSignIn": () => ({ ok: true }),
    });
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Issues" }));
    await act(() => settle());
    expect(of("session.connectorSignIn")).toEqual([{ id: "code-1", plugin: "acme/i" }]);
    expect(routes).toEqual([]);
    expect(screen.getByText("Finish signing in in your browser.")).toBeTruthy();
    waits = false;
    await act(async () => { core.emit("moss.settings.invalidate", {}); await settle(); });
    expect(screen.queryByRole("button", { name: "Sign in to Issues" })).toBeNull();
    expect(screen.queryByText("Finish signing in in your browser.")).toBeNull();
  });

  test("only an enabled connector offers its page, which opens and closes in this session", async () => {
    mount(() => <SessionColumn props={{ session: "code-1" }} />, SESSIONS, {
      "session.connectors": () => ({ total: 1, needSignIn: 0, items: [
        { plugin: "acme/notes", name: "Notes", needSignIn: false, pages: [{ id: "entry-1", name: "New note" }] },
        { plugin: "acme/calendar", name: "Calendar", off: true, needSignIn: false, pages: [{ id: "entry-2", name: "New event" }] },
      ] }),
    });
    await act(() => settle());
    expect(screen.queryByText("New event")).toBeNull();
    fireEvent.click(screen.getByText("New note"));
    expect(document.querySelector("[data-moss-app-view]")?.getAttribute("data-moss-app-view")).toBe("entry-1");
    fireEvent.click(screen.getByRole("button", { name: "Close New note" }));
    expect(document.querySelector("[data-moss-app-view]")).toBeNull();
    expect(screen.getByText("Notes")).toBeTruthy();
  });

  /** The pictures asked for from now on: this world serves none, so each has failed already when it is looked for. */
  const picturesTried = () => {
    const tried: string[] = [], set = HTMLImageElement.prototype.setAttribute;
    HTMLImageElement.prototype.setAttribute = function (name: string, value: string) { if (name === "src" && !tried.includes(value)) tried.push(value); set.call(this, name, value); };
    return { tried, stop: () => { HTMLImageElement.prototype.setAttribute = set; } };
  };

  test("a connector with a picture of its own shows it, its letter when it doesn't load", async () => {
    const { tried, stop } = picturesTried();
    mount((navigate) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate }} />, SESSIONS, {
      "session.connectors": () => ({ total: 2, needSignIn: 0, items: [{ plugin: "mcp-notes", name: "Notes", needSignIn: false, icon: true }, { plugin: "mcp-plain", name: "Plain", needSignIn: false }] }),
    });
    await act(() => settle());
    stop();
    const img = document.querySelector("img.cl-session__tile");
    if (img !== null) fireEvent.error(img);
    expect(tried).toEqual(["/_icon/mcp-notes"]);
    expect([...document.querySelectorAll(".cl-session__connector .cl-session__tile")].map((t) => t.textContent)).toEqual(["N", "P"]);
  });

  test("connectors lead to their plugin's page, the rest behind one press; outputs open, all of them behind one press, and one that is gone says so", async () => {
    const { routes, of } = mount((navigate) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", navigate }} />);
    await act(() => settle());
    const [few, more] = screen.getAllByRole("button", { name: "Show more" });
    fireEvent.click(few!);
    fireEvent.click(screen.getByRole("button", { name: /Weather/ }));
    expect(routes).toEqual([{ route: "plugins", params: { id: "acme/w" } }]);
    fireEvent.click(more!);
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: /Shell screens/ }));
    fireEvent.click(screen.getByRole("button", { name: /notes\.md/ }));
    await act(() => settle());
    expect(of("session.outputOpen")).toEqual([{ id: "code-1", output: "o1", action: "open" }, { id: "code-1", output: "o2", action: "open" }]);
    expect(screen.getByRole("alert").textContent).toBe("notes.md isn't there any more.");
  });

  test("the answers pinned in the session: a press goes to one, the cross takes its pin off; read again when they change; none, no section", async () => {
    let pins = [{ seq: 4, at: 1, text: "Oak, from the north." }, { seq: 9, at: 2, text: "Three legs." }];
    const went: number[] = [];
    const { of, say } = mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding", onShowMessage: (seq) => went.push(seq) }} />, [{ ...SESSIONS[0]!, pins: 1 }], {
      "session.pins": () => ({ pins }), "session.pin": ({ seq }) => { pins = pins.filter((p) => p.seq !== seq); return { ok: true }; },
    });
    await act(() => settle());
    const shown = () => [...document.querySelectorAll(".cl-session__pin .cl-session__name")].map((e) => e.textContent);
    expect(shown()).toEqual(["Oak, from the north.", "Three legs."]);
    fireEvent.click(screen.getByRole("button", { name: "Three legs." }));
    expect(went).toEqual([9]);
    fireEvent.click(screen.getByRole("button", { name: "Unpin: Oak, from the north." }));
    expect(of("session.pin")).toEqual([{ id: "code-1", seq: 4, on: false }]);
    await say({ ...SESSIONS[0]!, pins: 2 });
    expect(shown()).toEqual(["Three legs."]);
    await say({ ...SESSIONS[0]! });
    expect([shown(), screen.queryByText("Pinned")]).toEqual([[], null]);
  });

  test("a connector is turned off for this session, and its environment is kept awake for it", async () => {
    const off = new Set<string>();
    const { of, say } = mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding" }} />, SESSIONS, {
      "session.connectors": () => ({ total: 2 - off.size, needSignIn: 0, items: ["Calendar", "Issues"].map((name) => ({ plugin: `acme/${name}`, name, needSignIn: false, ...(off.has(`acme/${name}`) ? { off: true } : {}) })) }),
      "session.setPlugin": ({ plugin, on }) => { if (on) off.delete(plugin); else off.add(plugin); return { ok: true }; },
      "session.keepAwake": () => ({ ok: true }),
    });
    await act(() => settle());
    const on = (name: string) => screen.getByRole("switch", { name }).getAttribute("aria-checked");
    for (const name of ["Use Calendar in this session", "Use Issues in this session"]) { fireEvent.click(screen.getByRole("switch", { name })); await act(() => settle()); }
    expect(of("session.setPlugin")).toEqual([{ id: "code-1", plugin: "acme/Calendar", on: false }, { id: "code-1", plugin: "acme/Issues", on: false }]);
    // All of them off: they stay in the list, to be turned on again.
    expect([on("Use Calendar in this session"), on("Use Issues in this session"), on("Keep awake")]).toEqual(["false", "false", "false"]);
    fireEvent.click(screen.getByRole("switch", { name: "Keep awake" }));
    expect(of("session.keepAwake")).toEqual([{ id: "code-1", on: true }]);
    await say({ ...SESSIONS[0]!, awake: true });
    expect(on("Keep awake")).toBe("true");
  });

  test("a refused keep-awake, connector switch or unpin says why under its own rows, and the next one that goes takes the line away", async () => {
    let off = true;
    const no = (why: string) => () => { if (off) throw new Error(why); return { ok: true }; };
    mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding" }} />, [{ ...SESSIONS[0]!, pins: 1 }], {
      "session.connectors": () => ({ total: 1, needSignIn: 0, items: [{ plugin: "acme/Issues", name: "Issues", needSignIn: false }] }),
      "session.pins": () => ({ pins: [{ seq: 4, at: 1, text: "Oak, from the north." }] }),
      "session.setPlugin": no("That connector can't be turned off now."), "session.keepAwake": no("Studio can't be kept awake now."), "session.pin": no("That answer is still pinned."),
    });
    await act(() => settle());
    const lines = () => screen.queryAllByRole("alert").map((e) => [e.closest("[data-section]")?.getAttribute("data-section") ?? e.parentElement?.getAttribute("aria-label"), e.textContent]);
    const press = async (role: "switch" | "button", name: string) => { fireEvent.click(screen.getByRole(role, { name })); await act(() => settle()); };
    await press("switch", "Keep awake");
    expect(lines().map((l) => l[1])).toEqual(["Studio can't be kept awake now."]);
    await press("switch", "Use Issues in this session");
    expect(lines().map((l) => l[1])).toEqual(["That connector can't be turned off now."]);
    await press("button", "Unpin: Oak, from the north.");
    expect(lines().map((l) => l[1])).toEqual(["That answer is still pinned."]);
    off = false;
    await press("switch", "Keep awake");
    expect(lines()).toEqual([]);
  });

  const now = Date.now();
  // The clock stands still, so "1m 15s" is that on a slow machine too.
  beforeEach(() => { setSystemTime(now); });
  afterEach(() => { setSystemTime(); });
  const LIST = () => [
    { id: "t-lint", kind: "session", session: "sub-1", title: "Lint", state: "running", startedAt: now - 69_000, failed: 2, canStop: true, steps: true },
    { id: "cmd", kind: "command", title: "Dev server", state: "running", startedAt: now - 9_000, failed: 0, canStop: true, output: true },
    { id: "old", kind: "command", title: "Build", state: "failed", startedAt: now - 9_000_000, endedAt: now - 9_000_000 + 8_100_000, failed: 0, canStop: false, output: true },
  ];

  test("a raw command and an agent's long task get a short label once it is made, the whole of it in the tooltip; short names ask for none", async () => {
    const was = LABEL_AFTER.ms;
    LABEL_AFTER.ms = 10;
    try {
      const raw = "cd packages/shop && bun install --frozen-lockfile && bun run dev --port 5173";
      const task = (id: string, title: string) => ({ id, kind: "command", title, state: "running", startedAt: Date.now(), failed: 0, canStop: true });
      const { of } = mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding", onOpenPanel: () => undefined }} />, [SESSIONS[0]!], {
        "session.tasks": () => ({ tasks: [task("cmd", raw), task("two", "Watch the build")], running: 2, finished: 0 }),
        "session.labels": ({ make }: { make?: true }) => ({ labels: make ? [{ of: "task:cmd", label: "Start the shop's server" }] : [], making: [] }),
      });
      await act(() => settle());
      expect(screen.getByRole("button", { name: `Stop ${raw}` })).toBeTruthy();
      await act(async () => { await Bun.sleep(40); });
      expect(screen.getByRole("button", { name: /^Start the shop's server/ }).getAttribute("title")).toBe(raw);
      expect(screen.getByRole("button", { name: "Stop Start the shop's server" })).toBeTruthy();
      expect(of("session.labels")).toEqual([{ id: "code-1", of: ["task:cmd"] }, { id: "code-1", of: ["task:cmd"], make: true }]);
    } finally { LABEL_AFTER.ms = was; }
  });

  test("the overview shows the few that run, with how long and a stop, and the way to the panel that has them all", async () => {
    const panels: string[] = [];
    const more = ["a", "b", "c"].map((id) => ({ id, kind: "command", title: `Watch ${id}`, state: "running", startedAt: now - 19_860_000, failed: 0, canStop: false }));
    const { opened, of } = mount((_n, open) => <SessionColumn props={{ session: "code-1", sessionKind: "coding", onOpenAgent: open, onOpenPanel: (key) => panels.push(key) }} />, SESSIONS, { "session.tasks": () => ({ tasks: [...LIST(), ...more], running: 5, finished: 1 }), "session.stopTask": () => ({ stopped: 1 }) });
    await act(() => settle());
    expect([...document.querySelectorAll(".cl-session__task")].map((e) => e.textContent)).toEqual(["Lint1m 09s", "Dev server9s", "Watch a5h 31m", "Watch b5h 31m"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop Dev server" }));
    expect(of("session.stopTask")).toEqual([{ id: "code-1", task: "cmd" }]);
    fireEvent.click(screen.getByRole("button", { name: /^Lint/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Dev server/ }));
    const tasks = within(document.querySelector<HTMLElement>(".cl-session__section:last-child")!);
    fireEvent.click(tasks.getByRole("button", { name: "Show more" }));
    fireEvent.click(tasks.getByRole("button", { name: "1 finished 1 failed" }));
    expect([opened, panels]).toEqual([["sub-1"], ["tasks", "tasks", "tasks"]]);
  });

  test("a task of many agents is one row: a line for each of them inside it, each with its own stop, and its own stop is for all", async () => {
    const agent = (id: string, state: "running" | "done") => ({ id, kind: "agent" as const, title: `Page ${id}`, state, startedAt: Date.now() - 9_000, ...(state === "done" ? { endedAt: Date.now() } : {}), failed: 0, canStop: state === "running", of: "run" });
    const list = [{ id: "run", kind: "agent" as const, title: "Texts", state: "running" as const, startedAt: Date.now() - 9_000, failed: 0, canStop: true, many: { running: 1, finished: 1 } }, agent("a1", "running"), agent("a2", "done")];
    const { of } = mount(() => <SessionTasks props={{ session: "code-1" }} />, [CODE], { "session.tasks": () => ({ tasks: list, running: 1, finished: 0 }), "session.stopTask": () => ({ stopped: 1 }) });
    await act(() => settle());
    expect([...document.querySelectorAll(".cl-tasks__head h3")].map((e) => e.textContent)).toEqual(["Running 1"]);
    expect([...document.querySelectorAll(".cl-tasks__card")].map((e) => e.textContent)).toEqual(["Texts9s2 agents (1 finished)"]);
    fireEvent.click(document.querySelector(".cl-tasks__toggle")!);
    await act(() => settle());
    expect([...document.querySelectorAll(".cl-tasks__inside li .cl-tasks__name")].map((e) => e.textContent)).toEqual(["Page a1"]);
    // Unfolded, the count stands at the foot alone.
    expect([document.querySelector(".cl-tasks__note"), document.querySelector(".cl-tasks__inside .cl-tasks__link")?.textContent]).toEqual([null, "1 finished"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop Page a1" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop Texts" }));
    await act(() => settle());
    expect(of("session.stopTask")).toEqual([{ id: "code-1", task: "a1" }, { id: "code-1", task: "run" }]);
  });

  test("when its environment goes away the last output stays labelled, then updates on return", async () => {
    let setAway!: (v: string | undefined) => void;
    const View = () => {
      const [away, change] = useState<string>();
      setAway = change;
      return <SessionTasks props={{ session: "code-1", away, openTask: { id: "cmd", n: 1 } }} />;
    };
    let text = "one";
    mount(() => <View />, [CODE], {
      "session.tasks": () => ({ tasks: [{ id: "cmd", kind: "command", state: "running", title: "Watch it", output: true, canStop: true }], running: 1, finished: 0 }),
      "session.taskOutput": () => ({ text, cut: false }),
    });
    await act(() => settle());
    const output = () => document.querySelector(".cl-tasks__output")?.textContent;
    expect(output()).toBe("one");
    await act(async () => { setAway("Studio"); await settle(); });
    expect([output(), !!screen.queryByRole("button", { name: "Stop Watch it" })]).toEqual(["one", false]);
    expect(document.querySelector(".cl-tasks")?.textContent).toContain("Studio is off");
    text = "two";
    await act(async () => { setAway(undefined); await settle(); });
    await act(() => settle());
    expect([output(), !!screen.queryByRole("button", { name: "Stop Watch it" })]).toEqual(["two", true]);
  });

  test("the panel: what runs and what is over with their counts; each is stopped, all are, the finished cleared; read again as the session's row moves", async () => {
    const list = LIST();
    const { of, say } = mount(() => <SessionTasks props={{ session: "code-1" }} />, SESSIONS, { "session.tasks": () => ({ tasks: list, running: 2, finished: 1 }), "session.stopTask": () => ({ stopped: 1 }), "session.clearTasks": () => ({ ok: true }) });
    await act(() => settle());
    const texts = () => [...document.querySelectorAll(".cl-tasks__card")].map((e) => e.textContent);
    expect([...document.querySelectorAll(".cl-tasks__head h3")].map((e) => e.textContent)).toEqual(["Running 2", "Finished 1 · 1 failed"]);
    // While something runs the finished ones wait behind their count.
    expect(texts()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /^Finished 1/ }));
    expect(texts()).toEqual(["Lint2 failed1m 09s", "Dev server9s", "BuildFailed2h 15m 00s"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop Dev server" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop Lint" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop all tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear finished" }));
    await act(() => settle());
    expect([of("session.stopTask"), of("session.clearTasks")]).toEqual([[{ id: "code-1", task: "cmd" }, { id: "code-1", task: "t-lint" }, { id: "code-1" }], [{ id: "code-1" }]]);
    fireEvent.click(screen.getByRole("button", { name: "Finished 1" }));
    expect(texts()).toHaveLength(2);
    const asked = of("session.tasks").length;
    list.splice(1, 1);
    await say({ ...CODE, waiting: { tasks: 0, children: 1 } });
    expect([of("session.tasks").length, texts().length]).toEqual([asked + 1, 1]);
  });

  test("a task that can't be stopped, all of them, or finished ones that can't be cleared: the panel says why", async () => {
    const no = (why: string) => () => { throw new Error(why); };
    mount(() => <SessionTasks props={{ session: "code-1" }} />, SESSIONS, { "session.tasks": () => ({ tasks: LIST(), running: 2, finished: 1 }), "session.stopTask": no("Studio isn't connected."), "session.clearTasks": no("They can't be cleared now.") });
    await act(() => settle());
    for (const [name, why] of [["Stop Dev server", "Studio isn't connected."], ["Stop all tasks", "Studio isn't connected."], ["Clear finished", "They can't be cleared now."]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      await act(() => settle());
      expect(screen.getByRole("alert").textContent).toBe(why);
    }
  });

  afterEach(() => setWindowStrings(EMPTY_STRINGS));

  test("a second press on Stop while the first is on its way leaves no line once the task has stopped", async () => {
    const list = LIST();
    let asked = 0;
    const { say } = mount(() => <SessionTasks props={{ session: "code-1" }} />, SESSIONS, { "session.tasks": () => ({ tasks: [...list], running: 2, finished: 1 }), "session.stopTask": () => {
      if (asked++ > 0) throw new Error("That task has ended, or can't be stopped on its own.");
      list[1] = { ...list[1]!, state: "failed", canStop: false };
      return { stopped: 1 };
    } });
    await act(() => settle());
    const stop = screen.getByRole("button", { name: "Stop Dev server" });
    fireEvent.click(stop);
    fireEvent.click(stop);
    await say({ ...CODE, waiting: { tasks: 0, children: 1 } });
    expect([asked, screen.queryByRole("alert")]).toEqual([2, null]);
  });

  test("in a Japanese window each refusal is said in Japanese, not in the engine's English", async () => {
    setWindowStrings({ lang: "ja", strings: ja.strings });
    const no = () => { throw new Error("Studio can't be reached."); };
    mount(() => <SessionTasks props={{ session: "code-1" }} />, SESSIONS, { "session.tasks": () => ({ tasks: LIST(), running: 2, finished: 1 }), "session.stopTask": no, "session.clearTasks": no });
    await act(() => settle());
    for (const [name, why] of [["全タスクを停止", "停止できませんでした。"], ["完了した項目を消去", "完了した項目を消去できませんでした。"]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      await act(() => settle());
      expect(screen.getByRole("alert").textContent).toBe(why);
    }
    cleanup();
    mount(() => <SessionColumn props={{ session: "code-1", sessionKind: "coding" }} />, [{ ...SESSIONS[0]!, pins: 1 }], {
      "session.connectors": () => ({ total: 1, needSignIn: 0, items: [{ plugin: "acme/Issues", name: "Issues", needSignIn: false }] }),
      "session.pins": () => ({ pins: [{ seq: 4, at: 1, text: "Oak, from the north." }] }),
      "session.setPlugin": no, "session.keepAwake": no, "session.pin": no,
    });
    await act(() => settle());
    for (const [role, name, why] of [["switch", "スリープを防ぐ", "スリープの設定を変更できませんでした。"], ["switch", /Issues/, "コネクタを切り替えられませんでした。"], ["button", /Oak, from the north/, "ピン留めを解除できませんでした。"]] as const) {
      fireEvent.click(screen.getAllByRole(role, { name }).at(-1)!);
      await act(() => settle());
      expect(screen.getByRole("alert").textContent).toBe(why);
    }
  });

  test("the one a step's \"View live output\" asks for is unfolded, whether the list stands already or not, each ask once; one that is over by then too", async () => {
    const row = (id: string, more: object = {}) => ({ id, kind: "command" as const, title: `Watch ${id}`, state: "running" as const, startedAt: Date.now() - 9_000, failed: 0, canStop: true, output: true, ...more });
    const over = { state: "done" as const, endedAt: Date.now(), canStop: false };
    const list = [row("t-1"), row("t-2"), row("t-3", over)];
    let ask: (id: string, n: number) => void = () => undefined;
    const Asked = () => { const [openTask, set] = useState({ id: "t-2", n: 1 }); ask = (id, n) => set({ id, n }); return <SessionTasks props={{ session: "code-1", openTask }} />; };
    const { of } = mount(() => <Asked />, [CODE], { "session.tasks": () => ({ tasks: list, running: 2, finished: 1 }), "session.taskOutput": ({ task }: { task: string }) => ({ text: `${task} says`, cut: false }) });
    await act(() => settle());
    const open = () => [...document.querySelectorAll(".cl-tasks__card[data-open]")].map((e) => e.querySelector(".cl-tasks__name")!.textContent);
    expect([open(), document.querySelector(".cl-tasks__output")?.textContent, of("session.taskOutput")[0]]).toEqual([["Watch t-2"], "t-2 says", { id: "code-1", task: "t-2" }]);
    fireEvent.click(screen.getByRole("button", { name: /^Watch t-2/ }));
    expect(open()).toEqual([]);
    await act(async () => { ask("t-2", 2); await settle(); });
    expect(open()).toEqual(["Watch t-2"]);
    fireEvent.click(screen.getByRole("button", { name: /^Watch t-2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Finished 1" }));
    await act(async () => { ask("t-3", 3); await settle(); });
    expect([open(), screen.getByRole("button", { name: /^Finished 1/ }).getAttribute("aria-expanded")]).toEqual([["Watch t-3"], "true"]);
    await act(async () => { ask("gone", 4); await settle(); });
    expect(open()).toEqual(["Watch t-3"]);
  });

  test("an unfolded command shows what it runs, whole, then what it printed, read again as it comes; the finished ones wait behind their count, which says how many failed", async () => {
    const list = [{ id: "t-1", kind: "command" as const, title: "Wait for the proof", state: "running" as "running" | "done", startedAt: Date.now() - 41_000, failed: 0, canStop: true, output: true, endedAt: undefined as number | undefined },
      ...["done", "failed", "failed"].map((state, i) => ({ id: `d-${i}`, kind: "command" as const, title: `Print ${i}`, state, startedAt: 1, endedAt: 2, failed: 0, canStop: false, output: true }))];
    let text = "";
    const command = "for i in 1 2 3; do\n  sh ask.sh && break\ndone";
    const { say } = mount(() => <SessionTasks props={{ session: "code-1" }} />, [CODE], { "session.tasks": () => ({ tasks: list, running: 1, finished: 3 }), "session.taskOutput": () => ({ text, cut: false, command }) });
    await act(() => settle());
    const heads = () => [...document.querySelectorAll(".cl-tasks__head h3")].map((e) => e.textContent);
    expect([heads(), document.querySelectorAll(".cl-tasks__card").length]).toEqual([["Running 1", "Finished 3 · 2 failed"], 1]);
    fireEvent.click(screen.getByRole("button", { name: /^Wait for the proof/ }));
    await act(() => settle());
    const inside = () => [...document.querySelector(".cl-tasks__inside")!.children].filter((e) => e.textContent !== "").map((e) => e.textContent);
    expect(inside()).toEqual([`$ ${command}`, "No output yet"]);
    text = "asked once\n\u001b[32masked twice\u001b[0m";
    await say({ ...CODE, waiting: { tasks: 1, children: 1 } });
    expect([inside(), document.querySelector(".cl-tasks__output [data-style=success]")?.textContent]).toEqual([[`$ ${command}`, "asked once\nasked twice"], "asked twice"]);
    fireEvent.click(screen.getByRole("button", { name: /^Finished 3/ }));
    expect([heads()[1], document.querySelectorAll(".cl-tasks__card").length]).toEqual(["Finished 3", 4]);
  });

  test("where the window has a place for it the bin stands there, beside the tabs; while a transcript is open, nowhere", async () => {
    const place = document.body.appendChild(document.createElement("span"));
    const calls = { "session.tasks": () => ({ tasks: LIST(), running: 2, finished: 1 }), "session.clearTasks": () => ({ ok: true }) };
    const { of } = mount(() => <SessionTasks props={{ session: "code-1", tools: place }} />, SESSIONS, calls);
    await act(() => settle());
    expect(screen.getAllByRole("button", { name: "Clear finished" }).map((b) => place.contains(b))).toEqual([true]);
    fireEvent.click(screen.getByRole("button", { name: "Clear finished" }));
    expect(of("session.clearTasks")).toEqual([{ id: "code-1" }]);
    cleanup();
    mount(() => <SessionTasks props={{ session: "code-1", tools: null }} />, SESSIONS, calls);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Clear finished" })).toBeNull();
    place.remove();
  });

  test("a row unfolds: its transcript, the steps that failed, what runs in it with its own stop, and the finished behind their count; a command shows what it printed", async () => {
    const went: string[][] = [], stops: ((() => void) | undefined)[] = [];
    const { of } = mount(() => <SessionTasks props={{ session: "code-1", onTranscript: (session, title, stop) => { went.push([session, title]); stops.push(stop); } }} />, SESSIONS, {
      "session.tasks": ({ id }) => (id === "code-1" ? { tasks: LIST(), running: 2, finished: 1 } : { tasks: [{ id: "in", kind: "command", title: "Watch the build", state: "running", startedAt: now - 75_000, failed: 0, canStop: true }], running: 1, finished: 0 }),
      "session.taskSteps": () => ({ steps: [{ id: "1", title: "Read a file", state: "done", startedAt: 0, endedAt: 2_000 }, { id: "2", title: "Run the tests", state: "failed", startedAt: 0, endedAt: 1 }], more: 7 }),
      "session.taskOutput": () => ({ text: "listening on 5173", cut: true }), "session.stopTask": () => ({ stopped: 1 }),
    });
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: /^Lint/ }));
    await act(() => settle());
    expect(of("session.taskSteps")).toEqual([{ id: "code-1", task: "t-lint", limit: 200 }]);
    expect([...document.querySelectorAll(".cl-tasks__step")].map((e) => e.textContent)).toEqual(["View transcript", "Run the testsFailed", "Watch the build1m 15s", "8 finished"]);
    fireEvent.click(screen.getByRole("button", { name: "8 finished" }));
    expect([...document.querySelectorAll(".cl-tasks__step")].slice(4).map((e) => e.textContent)).toEqual(["Read a file2s", "7 earlier steps"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop Watch the build" }));
    expect(of("session.stopTask")).toEqual([{ id: "sub-1", task: "in" }]);
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    expect(went).toEqual([["sub-1", "Lint"]]);
    // The transcript's own stop is the row's.
    stops[0]!();
    expect(of("session.stopTask").at(-1)).toEqual({ id: "code-1", task: "t-lint" });
    fireEvent.click(screen.getByRole("button", { name: /^Dev server/ }));
    await act(() => settle());
    expect(screen.getByLabelText("What Dev server printed").textContent).toBe("(earlier lines left out)\nlistening on 5173");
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
    expect([9_400, 69_000, 1_309_000, 21_532_000].map((ms) => lasted(ms))).toEqual(["9s", "1m 09s", "21m 49s", "5h 58m 52s"]);
    expect(lasted(21_532_000, true)).toBe("5h 58m");
  });
});
