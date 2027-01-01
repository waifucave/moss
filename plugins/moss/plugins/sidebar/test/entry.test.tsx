// The sidebar on the runtime: code sessions by project and app buttons from the API, and routes to the shell. MOSS
// Code's window has no bots (spec §9.4): the sidebar reads code sessions only (`sessions.read`).
import { computerView, fakeApi, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { ComputerView, SessionView } from "@waifucave/moss-plugin-sdk";
import type { EntryComponent } from "../client/local";
import { MoveButton, useMoveSession } from "@waifucave/moss-plugin-sdk/move";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { menuTop, sessionsFound } from "../client/SessionMenu";
import { agentStatus, LISTING, SidebarEntry, type SidebarEntryProps, toShellRoute, toSidebarRoute, type ShellRoute } from "../client/entry";

afterEach(cleanup);

const s = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "agent", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra });

const SESSIONS = [
  s("agent-1", { parent: "s_alpha", bot: "alpha", backend: "Codex", title: "Fix the dates", status: "prompting" }),
  s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "The panels", backend: "Codex" }),
  s("code-2", { kind: "coding", root: "home/Studio/projects/moss", title: "The docs", status: "failed" }),
  s("code-3", { kind: "coding", root: "home/Laptop/code/tarot", title: "Spreads" }),
];

async function mount(route: ShellRoute = { route: "agent", params: { session: "code-1" } }, opts: { outside?: boolean; calls?: Parameters<typeof fakeCore>[0]; props?: Partial<SidebarEntryProps>; list?: () => Promise<SessionView[]>; entries?: Parameters<typeof runtimeWith>[0]["entries"]; component?: EntryComponent; onWatch?: (listener: (s: SessionView) => void) => void; onClose?: (id: string) => Promise<boolean> | boolean; computers?: ComputerView[]; onComputers?: (listener: (c: ComputerView) => void) => void; listGate?: Promise<void>; watch?: (l: (s: SessionView) => void) => () => void } = {}) {
  const core = fakeCore({ ...(opts.outside ? {
    "agent.backends": () => ({ backends: [{ id: "opencode", name: "OpenCode", outsideSessions: true, computers: [{ computer: "Studio", installed: true }] }] }),
    "agent.listOutside": () => ({ sessions: [{ title: "Budget", token: "row1", folder: "projects/moss", updatedAt: 1760000000000 },
      { title: "Review", token: "row2", folder: "work/studio" }] }),
    "agent.adoptOutside": () => ({ session: "adopted" }),
  } : {}), "account.status": () => ({ signedIn: true, user: { id: "u1", name: "Sam" } }), "session.delete": () => ({ applied: false, card: "card-del" }), "session.programs": () => ({ programs: [{ id: "zed", name: "Zed" }] }), ...opts.calls });
  const api = fakeApi({
    sessions: { list: opts.list ?? (async () => SESSIONS), get: async (id) => SESSIONS.find((x) => x.id === id)!, watch: (l) => { opts.onWatch?.(l); return opts.watch ? opts.watch(l) : () => undefined; }, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined },
    computers: { list: async () => { await opts.listGate; return opts.computers ?? [computerView("Studio", { device: "d1", level: "ask", link: "self", isMain: true })]; }, watch: (l) => { opts.onComputers?.(l); return () => undefined; } },
  });
  const routes: ShellRoute[] = [];
  const picks: string[] = [];
  const runtime = runtimeWith({
    menu: () => picks.shift() ?? null,
    api: () => api,
    core: () => core,
    spot: (name) => (name === "sidebar.app" ? { shape: "list" } : undefined),
    entries: opts.entries ?? [
      { pluginId: "moss/archive", id: "archive-app", spot: "sidebar.app", component: "ArchiveAppBadge", fields: { title: "Archive", icon: "assets/archive.svg", opens: "archive" }, order: 900, source: "bundled", enabledAt: 0 },
      { pluginId: "discord-waifus", id: "app", spot: "sidebar.app", component: "Badge", fields: { title: "Discord Waifus", icon: "moss-asset://discord-waifus/dw.png", opens: "discord-waifus" }, source: "installed", enabledAt: 0 },
    ],
    component: () => opts.component,
  });
  render(
    <TestLayer runtime={runtime}>
      <SidebarEntry props={{ route, navigate: (r) => routes.push(r), ...(opts.onClose ? { onClose: opts.onClose } : {}), ...(opts.props ?? {}) }} />
    </TestLayer>,
  );
  await act(() => settle());
  return { routes, core, picks };
}

test("a question in a reply has a quieter mark than a waiting card", async () => {
  let change: ((s: SessionView) => void) | undefined;
  await mount(undefined, { onWatch: (watch) => { change = watch; } });
  const row = { ...SESSIONS[1]!, inputQuestion: { seq: 3, start: 0, end: 12 } };
  const mark = () => document.querySelector('[data-session="code-1"] .cl-sidebar__state[data-status="needs-you"]');
  await act(async () => change!(row));
  expect(mark()?.hasAttribute("data-reminder")).toBe(true);
  await act(async () => change!({ ...row, needsYou: { cards: 1, questions: 0 } }));
  expect(mark()?.hasAttribute("data-reminder")).toBe(false);
  await act(async () => change!(SESSIONS[1]!));
  expect(mark()).toBeNull();
});

test("a downloaded update shows a row over the account, which a press installs; pressed it says what it waits for, and with nothing ready it is gone", async () => {
  let now: Record<string, unknown> = { state: "none" };
  const { core } = await mount(undefined, { calls: { "app.update": () => now, "app.installUpdate": () => { now = { state: "waiting", agents: 1, bots: 2 }; return now; } } });
  const row = () => document.querySelector<HTMLElement>(".cl-sidebar__update");
  const changed = () => act(async () => { core.emit("moss.update.changed", { type: "moss.update.changed" }); await settle(); });
  expect(row()).toBeNull();
  now = { state: "ready" };
  await changed();
  const button = screen.getByRole("button", { name: "Relaunch to update" });
  expect(button.compareDocumentPosition(document.querySelector(".cl-sidebar__footer")!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  fireEvent.click(button);
  await changed();
  expect([row()?.textContent, row()?.getAttribute("aria-disabled")]).toEqual(["Waiting for 1 agent and 2 bots", "true"]);
  fireEvent.click(row()!);
  expect(core.calls.filter((c) => c.method === "app.installUpdate")).toHaveLength(1);
  for (const [why, words] of [["answer", "Waiting for your answer"], ["unsaved", "Waiting for unsaved work"], ["engine", "Waiting for MOSS"]]) {
    now = { state: "waiting", agents: 0, bots: 0, for: why };
    await changed();
    expect(row()?.textContent).toBe(words!);
  }
  now = { state: "none" };
  await changed();
  expect(row()).toBeNull();
  // One they went back from: the same button, and why it wasn't installed.
  now = { state: "ready", back: true };
  await changed();
  expect(row()?.textContent).toBe("Relaunch to updateYou went back from this version");
  fireEvent.click(row()!);
  expect(core.calls.filter((c) => c.method === "app.installUpdate")).toHaveLength(2);
});

test("an update, a session found elsewhere and a project kept elsewhere that can't be taken say the engine's reason", async () => {
  const { routes } = await mount(undefined, { outside: true, list: async () => SESSIONS, calls: {
    "app.update": () => ({ state: "ready" }), "app.installUpdate": () => { throw new Error("There is no update to install."); },
    "agent.adoptOutside": () => { throw new Error("That folder is gone."); },
    "projects.list": () => ({ projects: [{ id: "garden", name: "Garden", pinned: true, computer: "Laptop" }] }), "projects.openSession": () => ({ refused: { about: "environment", why: "Laptop didn't answer." } }),
  } });
  await act(() => settle());
  const press = (e: HTMLElement) => act(async () => { fireEvent.click(e); await settle(); });
  await press(screen.getByRole("button", { name: "Relaunch to update" }));
  expect(screen.getByText("There is no update to install.")).toBeTruthy();
  await press(screen.getByRole("button", { name: "Find other sessions" }));
  await press(screen.getByRole("menuitem", { name: /Budget/ }));
  expect(screen.getByText("That folder is gone.")).toBeTruthy();
  await press(screen.getByText("Garden"));
  expect(screen.getByText("Laptop didn't answer.")).toBeTruthy();
  expect(routes.at(-1)).toEqual({ route: "projects", params: {} });
});

test("a window that loads anew shows the update again at once, with no event", async () => {
  await mount(undefined, { calls: { "app.update": () => ({ state: "ready" }) } });
  expect(document.querySelector(".cl-sidebar__update")?.textContent).toBe("Relaunch to update");
});

test("Library leads to the page with what the sessions made, and is marked while it shows", async () => {
  const { routes } = await mount();
  fireEvent.click(screen.getByRole("button", { name: "Library" }));
  expect(routes).toEqual([{ route: "library", params: { title: "Library" } }]);
  cleanup();
  await mount({ route: "library", params: { title: "Library" } });
  expect(screen.getByRole("button", { name: "Library" }).getAttribute("aria-current")).toBe("page");
});

describe("a row's branch and pull requests", () => {
  const pr = (number: number, state: "open" | "draft" | "merged" | "closed", checks?: "running" | "passed" | "failed") => ({ number, repo: "acme/moss", title: `PR ${number}`, url: `https://github.com/acme/moss/pull/${number}`, state, ...(checks ? { checks } : {}) });
  test("the branch with how much changed on it is in the row's tooltip and moves with the session; the row itself carries neither", async () => {
    let say: ((v: SessionView) => void) | undefined;
    const row = { ...SESSIONS[1]!, branch: "fix", changes: 2, added: 14, removed: 3 };
    await mount(undefined, { list: async () => [row], onWatch: (l) => { say = l; } });
    const tip = () => document.querySelector(`[data-session="${row.id}"]`)!.getAttribute("title");
    expect(tip()).toEndWith("\nOn fix, 2 files changed, +14 −3");
    expect(document.querySelector(".cl-sidebar__branch")).toBeNull();
    act(() => say!({ ...row, branch: "main", changes: 0, added: 0, removed: 0 }));
    expect(tip()).toEndWith("\nOn main");
  });

  test("its pull requests stand on the row: the open one's state and checks, and how many there are", async () => {
    await mount(undefined, { list: async () => [{ ...SESSIONS[1]!, branch: "fix", prs: [pr(3, "merged"), pr(2, "open", "failed")] }, { ...SESSIONS[2]!, branch: "docs", prs: [pr(1, "draft")] }] });
    const two = screen.getByLabelText("2 pull requests, open, checks failed");
    expect([two.textContent, two.getAttribute("data-state"), two.getAttribute("data-checks")]).toEqual(["2", "open", "failed"]);
    expect(screen.getByLabelText("1 pull request, draft").textContent).toBe("");
  });

  test("sessions in worktrees stand under their project, each with the branch's sign, and with its name where two rows share a title", async () => {
    const at = (id: string, name: string, title: string) => ({ ...s(id, { kind: "coding", root: `home/Studio/MOSS/worktrees/moss/${name}`, title }), branch: `moss/${name}`, worktree: true });
    await mount(undefined, { list: async () => [SESSIONS.find((x) => x.id === "code-1")!, at("t1", "soft-comet", "The limiter"), at("t2", "quiet-reef", "The limiter"), at("t3", "warm-dune", "The menu")] });
    expect([...document.querySelectorAll(".cl-sidebar__project-name")].map((e) => e.textContent)).toEqual(["moss"]);
    const marks = [...document.querySelectorAll<HTMLElement>(".cl-sidebar__tree")];
    expect(marks.map((e) => [e.closest<HTMLElement>("[data-session]")!.dataset.session, e.getAttribute("aria-label"), e.textContent])).toEqual([
      ["t1", "In a worktree of its own, on moss/soft-comet", "soft-comet"], ["t2", "In a worktree of its own, on moss/quiet-reef", "quiet-reef"], ["t3", "In a worktree of its own, on moss/warm-dune", ""]]);
  });

  test("a session whose folder has no git shows neither", async () => {
    await mount();
    expect(document.querySelector(".cl-sidebar__branch")).toBeNull();
  });
});

test("a session that waits for the person to stop using an app has a quiet mark that says so, never the sign that it needs them", async () => {
  const waiting = { tasks: 0, children: 0, app: "Chrome" };
  await mount(undefined, { list: async () => [{ ...SESSIONS[1]!, waiting }, { ...SESSIONS[0]!, waiting }] });
  const mark = screen.getAllByRole("img", { name: "Waiting until you stop using Chrome" });
  expect(mark).toHaveLength(1);
  expect(document.querySelector('[data-status="needs-you"]')).toBeNull();
});

describe("closing a session's tab", () => {
  const closeButton = (title: string) => screen.queryByRole("button", { name: new RegExp(`^Close ${title}`) });
  test("with the shell's say (onClose) only the shown tab's finished row has the close button; it asks the shell, by id", async () => {
    const closed: string[] = [];
    const { routes } = await mount({ route: "agent", params: { session: "code-2" } }, { onClose: (id) => (closed.push(id), false) });
    expect(closeButton("The panels")).toBeNull();
    fireEvent.click(closeButton("The docs")!);
    await act(() => settle());
    expect(closed).toEqual(["code-2"]);
    expect(routes).toEqual([]);
  });

  test("a finished row that is not the shown tab has no close button, since closing it would do nothing", async () => {
    await mount({ route: "agent", params: { session: "code-1" } }, { onClose: () => true });
    expect(closeButton("The docs")).toBeNull();
  });

  test("without it, as before: no tab-close button", async () => {
    await mount({ route: "agent", params: { session: "code-2" } });
    expect(closeButton("The docs")).toBeNull();
  });
});

describe("the sidebar entry", () => {
  test("routes map both ways; a bot's route has no place here", () => {
    const all: ShellRoute[] = [{ route: "start", params: {} }, { route: "new", params: {} }, { route: "agent", params: { session: "a" } }, { route: "settings", params: {} }, { route: "plugins", params: {} }, { route: "archive", params: {} }];
    for (const r of all) {
      expect(toShellRoute(toSidebarRoute(r))).toEqual(r);
    }
  });

  test("states: what waits for the user comes first", () => {
    expect(agentStatus(s("x", { status: "prompting", needsYou: { cards: 0, questions: 1 } }))).toBe("needs-you");
    expect(agentStatus(s("x", { status: "failed", failure: "stalled" }))).toBe("stalled");
    // A coding session whose turn failed stays open (idle) and reads failed, not done, until a turn ends well.
    expect(agentStatus(s("x", { status: "idle", failure: "error" }))).toBe("failed");
    expect(agentStatus(s("x", { status: "idle", failure: "stalled" }))).toBe("stalled");
    // The failure is kept while the next turn runs: it reads running then, and still names itself when no turn runs.
    expect(agentStatus(s("x", { status: "prompting", failure: "crashed" }))).toBe("running");
    expect(agentStatus(s("x", { status: "ready", failure: "sign-in" }))).toBe("sign-in");
    expect(agentStatus(s("x", { status: "ready" }))).toBe("running");
    expect(agentStatus(s("x", { status: "idle", failure: "crashed" }))).toBe("crashed");
    expect(agentStatus(s("x", { status: "idle" }))).toBe("completed");
    expect(agentStatus(s("x", { status: "idle", failure: "sign-in" }))).toBe("sign-in");
    expect(agentStatus(s("x", { status: "failed", failure: "crashed" }))).toBe("crashed");
    expect(agentStatus(s("x", { status: "failed", failure: "error" }))).toBe("failed");
    expect(agentStatus(s("x", { status: "stopped" }))).toBe("stopped");
  });

  test("a session with no title yet reads as the canvas's \"Untitled session\", never its raw id", async () => {
    let emit: ((v: SessionView) => void) | undefined;
    await mount(undefined, { onWatch: (l) => (emit = l) });
    await act(async () => emit!(s("agent_s-kkvGA5qkM9", { kind: "coding", root: "home/Studio/projects/cli", status: "ready" })));
    expect(screen.getByText("Untitled session")).toBeTruthy();
    expect(screen.queryByText("agent_s-kkvGA5qkM9")).toBeNull();
    await act(async () => emit!(s("agent_s-kkvGA5qkM9", { kind: "coding", root: "home/Studio/projects/cli", title: "Titled now", status: "ready" })));
    expect(screen.getByText("Titled now")).toBeTruthy();
  });

  test("a coding session started outside the window shows without a remount, and a change to it is followed", async () => {
    let emit: ((v: SessionView) => void) | undefined;
    await mount(undefined, { onWatch: (l) => (emit = l) });
    expect(emit).toBeDefined();
    expect(screen.queryByText("From the CLI")).toBeNull();
    await act(async () => emit!(s("code-9", { kind: "coding", root: "home/Studio/projects/cli", title: "From the CLI", status: "ready" })));
    expect(screen.getByText("From the CLI")).toBeTruthy();
    await act(async () => emit!(s("code-9", { kind: "coding", root: "home/Studio/projects/cli", title: "Renamed by the CLI", status: "ready" })));
    expect(screen.queryByText("From the CLI")).toBeNull();
    expect(screen.getByText("Renamed by the CLI")).toBeTruthy();
    // A session that is archived leaves the list; one that stopped or failed stays, marked.
    await act(async () => emit!(s("code-9", { kind: "coding", root: "home/Studio/projects/cli", title: "Renamed by the CLI", status: "stopped" })));
    expect(screen.getByText("Renamed by the CLI")).toBeTruthy();
    await act(async () => emit!(s("code-9", { kind: "coding", root: "home/Studio/projects/cli", title: "Back again", status: "ready" })));
    expect(screen.getByText("Back again")).toBeTruthy();
    await act(async () => emit!(s("code-9", { kind: "coding", root: "home/Studio/projects/cli", title: "Back again", status: "idle", archived: true })));
    expect(screen.queryByText("Back again")).toBeNull();
    await act(async () => emit!(s("code-8", { kind: "coding", root: "home/Studio/projects/cli", title: "Broke", status: "failed" })));
    expect(screen.getByText("Broke")).toBeTruthy();
  });


  const openMenu = async (id: string) => {
    fireEvent.click(document.querySelector<HTMLElement>(`[data-session-menu="${id}"]`)!);
    await act(() => settle());
    return [...document.querySelectorAll("[role=menuitem]")].map((e) => e.querySelector(".cl-menu__label")!.textContent);
  };
  const asked = (core: { calls: { method: string; params?: unknown }[] }) => core.calls.filter((c) => ["session.delete", "session.organize"].includes(c.method)).map((c) => [c.method, c.params]);

  test("deleting a session (the deletion lane): the item in its row's menu asks the engine once, by id; the engine's card decides", async () => {
    const { core, routes } = await mount();
    expect(document.querySelector("[data-session-menu=agent-1]")!.getAttribute("aria-label")).toBe("Session menu");
    await openMenu("agent-1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await act(() => settle());
    expect(asked(core)).toEqual([["session.delete", { id: "agent-1" }]]);
    expect(document.querySelector("[role=menu]")).toBeNull();
    // The press asked; it didn't open the session.
    expect(routes).toEqual([]);
  });

  test("a session of an environment that is out isn't deleted, it goes off the lists; one that is only off is deleted when it is back", async () => {
    const two = [computerView("Studio", { device: "d1", level: "ask", link: "self", isMain: true }), computerView("Laptop", { device: "d2", level: "ask", state: "offline" })];
    const { core } = await mount(undefined, { computers: two, list: async () => [s("gone-1", { kind: "coding", computer: "Server", root: "home/Server/plans" }), s("off-1", { kind: "coding", computer: "Laptop", root: "home/Laptop/plans" })] });
    const open = async (id: string): Promise<string[]> => {
      await act(async () => { fireEvent.click(document.querySelector<HTMLElement>(`[data-session-menu="${id}"]`)!); });
      return [...document.querySelectorAll("[role=menuitem]")].map((e) => e.querySelector(".cl-menu__label")!.textContent!);
    };
    expect(await open("off-1")).toContain("Delete");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(await open("gone-1")).toContain("Take off the lists");
    fireEvent.click(screen.getByRole("menuitem", { name: "Take off the lists" }));
    expect(asked(core)).toEqual([["session.delete", { id: "gone-1" }]]);
  });

  describe("moving a session to another environment", () => {
    const TWO = [computerView("Studio", { device: "d1", level: "ask", link: "self", isMain: true }), computerView("Laptop", { device: "d2", level: "ask", link: "lan" }), computerView("Attic", { device: "d3", level: "ask", state: "offline" })];
    const ready = { state: "ready", computer: "Laptop", agent: "silent", place: "home/Laptop/projects/moss", worktree: false, size: 2_000_000, free: 80_000_000_000, things: [
      { id: "a", name: "photos", kind: "folder", size: 1_000_000, by: "agent", why: "The page shows them", ticked: true }, { id: "b", name: "notes.md", kind: "file", size: 900, by: "read", ticked: false }] };
    const open = async (id: string, to: string) => {
      await openMenu(id);
      fireEvent.click(screen.getByRole("menuitem", { name: "Move" }));
      fireEvent.click(screen.getByRole("menuitem", { name: to }));
      await act(() => settle());
    };
    const moves = (core: { calls: { method: string; params?: unknown }[] }) => core.calls.filter((c) => c.method.startsWith("session.move") && c.method !== "session.moveStatus").map((c) => [c.method, c.params]);

    test("the row's menu offers the environments that can be reached, for a session that works here; an agent's task has no such row", async () => {
      await mount(undefined, { computers: TWO });
      expect(await openMenu("code-1")).toContain("Move");
      fireEvent.click(screen.getByRole("menuitem", { name: "Move" }));
      expect([...document.querySelectorAll("[data-second] [role=menuitem]")].map((e) => e.textContent)).toEqual(["Laptop", "New project"]);
      cleanup();
      await mount(undefined, { computers: TWO });
      expect(await openMenu("agent-1")).not.toContain("Move");
    });

    test("what its agent's own program keeps back is said before the press", async () => {
      const left = "Codex keeps the pictures of this conversation apart from it.";
      let stand: unknown = null;
      await mount(undefined, { computers: TWO, calls: { "session.moveStatus": () => stand, "session.move": () => { stand = { ...ready, left: [left] }; return { ok: true }; } } as never });
      await open("code-1", "Laptop");
      fireEvent.click(screen.getByRole("button", { name: "Continue without asking" }));
      await act(() => settle());
      expect([screen.queryByText(left) !== null, screen.queryByRole("button", { name: "Move to Laptop" }) !== null]).toEqual([true, true]);
    });

    test("nothing is asked before a press; then the list, and exactly what is ticked goes along", async () => {
      let stand: unknown = null;
      const { core } = await mount(undefined, { computers: TWO, calls: { "session.moveStatus": () => stand, "session.move": () => { stand = ready; return { ok: true }; }, "session.moveGo": () => { stand = { state: "done", computer: "Laptop", root: "home/Laptop/projects/moss" }; return { ok: true }; } } as never });
      await open("code-1", "Laptop");
      expect(screen.getByRole("dialog", { name: "Move The panels to Laptop" })).toBeTruthy();
      expect(moves(core)).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await act(() => settle());
      expect(moves(core)).toEqual([["session.move", { id: "code-1", computer: "Laptop" }]]);
      expect(screen.getByText("Its agent didn't answer, so this list is from the record.")).toBeTruthy();
      expect(screen.getByText("It will lie on Laptop in projects/moss.")).toBeTruthy();
      // What it only read is folded, and not ticked.
      expect(screen.queryByText("notes.md")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "1 more it only read or named" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /notes\.md/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /photos/ }));
      fireEvent.click(screen.getByRole("button", { name: "Move to Laptop" }));
      await act(() => settle());
      expect(moves(core)[1]).toEqual(["session.moveGo", { id: "code-1", take: ["b"] }]);
      expect(screen.getByText("It is on Laptop now.")).toBeTruthy();
    });

    test("a chat: its agent isn't asked, the size stands before the yes, and the folders added to it are said to stay", async () => {
      let stand: unknown = null;
      const { core } = await mount(undefined, { computers: TWO, props: { side: "chat", onSide: () => undefined }, list: async () => [s("chat-1", { kind: "coding", chat: {}, root: "home/Studio/.moss-chats/chat-1", title: "Trip ideas" })], calls: {
        "session.moveStatus": () => stand, "session.move": () => { stand = { state: "ready", computer: "Laptop", agent: "unasked", place: "home/Laptop/.moss-chats/chat-1", worktree: false, size: 2_000_000, free: 80_000_000_000, things: [] }; return { ok: true }; },
        "session.offers": () => ({ joins: true, compacts: true, commands: [], folders: ["home/Studio/Recipes"] }), "session.moveGo": () => ({ ok: true }) } as never });
      await open("chat-1", "Laptop");
      const page = screen.getByRole("dialog", { name: "Move Trip ideas to Laptop" });
      expect(moves(core)).toEqual([["session.move", { id: "chat-1", computer: "Laptop", ask: false }]]);
      for (const words of ["The whole chat goes to Laptop, with every file in its folder.", "2 MB, of 80 GB free there", "The folder you added, Recipes, stays where it is"]) expect(page.textContent).toContain(words);
      expect(page.textContent).not.toContain(".moss-chats");
      fireEvent.click(within(page).getByRole("button", { name: "Move to Laptop" }));
      await act(() => settle());
      expect(moves(core)[1]).toEqual(["session.moveGo", { id: "chat-1", take: [] }]);
    });

    test("a project: who goes, who stays and why stand before the yes, no agent is asked, and one of its sessions has no such row", async () => {
      let stand: unknown = null;
      const project = { id: "store", name: "Store" };
      const { core } = await mount(undefined, { computers: TWO, list: async () => [s("store", { kind: "coding", title: "Store", project }), s("ui", { kind: "coding", title: "Design", project })], calls: {
        "session.moveStatus": () => stand, "session.move": () => { stand = { state: "ready", computer: "Laptop", agent: "unasked", place: "home/Laptop/MOSS/store", worktree: false, size: 2_000_000, free: 80_000_000_000, things: [], project: { sessions: 2, folders: ["home/Studio/Pictures/shop"], apart: ["store"], stays: [
          { session: "a", title: "Check the prices", environment: "Studio", why: "program", agent: "Codex" }, { session: "b", title: "Photos", environment: "Attic", why: "elsewhere" }, { session: "c", environment: "Studio", why: "folder" }] } }; return { ok: true }; },
        "session.moveGo": () => { stand = { state: "done", computer: "Laptop", root: "home/Laptop/MOSS/store" }; return { ok: true }; } } as never });
      await open("store", "Laptop");
      const page = screen.getByRole("dialog", { name: "Move Store to Laptop" });
      expect(moves(core)).toEqual([["session.move", { id: "store", computer: "Laptop", ask: false }]]);
      for (const words of ["The project goes to Laptop with its 2 sessions. Its folder will lie there in MOSS/store.", "The project's other folder, shop, stays too.", "Its sessions that are on Laptop already work in a copy of store from before. What goes now comes with a copy of its own, so they work in two folders there.", "The folders here stay as they are."]) expect(page.textContent).toContain(words);
      expect(within(within(page).getByRole("list", { name: "Stay where they are, and in the project" })).getAllByRole("listitem").map((l) => l.title)).toEqual([
        "Check the prices · A session of Codex", "Photos · Runs on Attic", "Its folder isn't there any more"]);
      fireEvent.click(within(page).getByRole("button", { name: "Move to Laptop" }));
      await act(() => settle());
      expect(screen.getByRole("button", { name: "Open the project" })).toBeTruthy();
    });

    test("a chat's press asks by itself; refused, the page says why and offers it again", async () => {
      let works = true;
      const { core } = await mount(undefined, { computers: TWO, props: { side: "chat", onSide: () => undefined }, list: async () => [s("chat-1", { kind: "coding", chat: {}, root: "home/Studio/.moss-chats/chat-1", title: "Trip ideas" })], calls: {
        "session.moveStatus": () => (works ? null : { state: "packing", computer: "Laptop", asking: false }), "session.move": () => { if (works) throw new Error("This session is working. Move it when it is done, or stop it first."); return { ok: true }; } } as never });
      await openMenu("chat-1");
      fireEvent.click(screen.getByRole("menuitem", { name: "Move" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Laptop" }));
      expect(moves(core)).toHaveLength(1);
      await act(() => settle());
      expect(screen.getByRole("alert").textContent).toContain("This session is working.");
      works = false;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await act(() => settle());
      expect(moves(core)[1]).toEqual(["session.move", { id: "chat-1", computer: "Laptop", ask: false }]);
      expect(screen.getByText("Getting ready to move to Laptop")).toBeTruthy();
    });

    test("a chat another environment runs can be brought here, while that one can be reached", async () => {
      const chat = (id: string, computer: string) => s(id, { kind: "coding", chat: {}, computer, root: `home/${computer}/.moss-chats/${id}`, title: id });
      await mount(undefined, { computers: TWO, props: { side: "chat", onSide: () => undefined }, list: async () => [chat("chat-1", "Laptop"), chat("chat-2", "Attic")] });
      const places = () => { fireEvent.click(screen.getByRole("menuitem", { name: "Move" })); return [...document.querySelectorAll("[data-second] [role=menuitem]")].map((e) => e.textContent); };
      await openMenu("chat-2");
      expect(places()).toEqual(["New project"]);
      for (const _ of [1, 2]) fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await openMenu("chat-1");
      expect(places()).toEqual(["Studio", "New project"]);
    });

    test("a refusal is shown in the engine's words and the page stays; Escape closes it and stops nothing", async () => {
      const { core } = await mount(undefined, { computers: TWO, calls: { "session.moveStatus": () => null, "session.move": () => { throw new Error("This session is working. Move it when it is done, or stop it first."); } } as never });
      await open("code-1", "Laptop");
      fireEvent.click(screen.getByRole("button", { name: "Continue without asking" }));
      await act(() => settle());
      expect(moves(core)).toEqual([["session.move", { id: "code-1", computer: "Laptop", ask: false }]]);
      expect(screen.getByRole("alert").textContent).toContain("This session is working.");
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(moves(core)).toHaveLength(1);
    });

    test("a waiting environment: a copy here, and the window goes to it", async () => {
      const { core, routes } = await mount(undefined, { computers: TWO, calls: { "session.moveStatus": () => ({ state: "waiting", computer: "Laptop" }), "session.moveCopy": () => ({ id: "copy-1" }) } as never });
      await open("code-1", "Laptop");
      fireEvent.click(screen.getByRole("button", { name: "Go on here with a copy" }));
      await act(() => settle());
      expect(moves(core)).toEqual([["session.moveCopy", { id: "code-1" }]]);
      expect(routes).toEqual([{ route: "agent", params: { session: "copy-1" } }]);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("while a request waits in what the window shows, the page is not drawn; it is back once that is answered", async () => {
      let say: ((v: SessionView) => void) | undefined;
      await mount(undefined, { computers: TWO, onWatch: (l) => { say = l; }, calls: { "session.moveStatus": () => null } as never });
      await open("code-1", "Laptop");
      expect(screen.queryByRole("dialog")).not.toBeNull();
      await act(async () => say!({ ...SESSIONS[1]!, needsYou: { cards: 1, questions: 0 } }));
      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => say!({ ...SESSIONS[1]!, updatedAt: 1 }));
      expect(screen.queryByRole("dialog")).not.toBeNull();
    });

    test("an archived row says why, when it wasn't the person's press", async () => {
      await mount(undefined, { list: async () => [s("old-1", { kind: "coding", root: "home/Studio/projects/moss", title: "Put away", archived: true, archivedWhy: "It went on in a copy." })] });
      fireEvent.click(screen.getByRole("button", { name: /Archived/ }));
      expect(screen.getByText("It went on in a copy.")).toBeTruthy();
    });
  });

  test("a side chat has no row; when it waits for the person its session's row has the dot, is counted, and a press leads to the side chat; one that only works or has finished marks nothing", async () => {
    const at = { kind: "coding" as const, root: "home/Studio/projects/moss" };
    const side = (more: Partial<SessionView>) => s("side-1", { ...at, title: "Which wood", sideOf: "code-1", ...more });
    let emit: ((v: SessionView) => void) | undefined;
    const told: number[] = [];
    const { routes } = await mount(undefined, { list: async () => [s("code-1", { ...at, title: "The table" }), side({ status: "prompting" }), s("side-2", { ...at, title: "Which oil", sideOf: "code-1", unread: true })], onWatch: (l: (v: SessionView) => void) => { emit = l; }, props: { onNotice: (n) => told.push(n) } });
    const dot = () => document.querySelector('[data-session="code-1"] [data-status="needs-you"]') !== null;
    const press = () => { fireEvent.click(document.querySelector('[data-session="code-1"]')!); return routes.at(-1); };
    expect([document.body.textContent!.includes("The table"), document.body.textContent!.includes("Which")]).toEqual([true, false]);
    expect([dot(), told.at(-1), press()]).toEqual([false, 0, { route: "agent", params: { session: "code-1" } }]);
    await act(async () => emit!(side({ needsYou: { cards: 0, questions: 1 } })));
    expect([dot(), told.at(-1), press(), document.body.textContent!.includes("Which")]).toEqual([true, 1, { route: "agent", params: { session: "side-1" } }, false]);
    // The session's own question comes first; answered in the side chat, the mark goes.
    await act(async () => emit!(s("code-1", { ...at, title: "The table", needsYou: { cards: 1, questions: 0 } })));
    expect([dot(), press()]).toEqual([true, { route: "agent", params: { session: "code-1" } }]);
    await act(async () => { emit!(s("code-1", { ...at, title: "The table" })); emit!(side({ needsYou: { cards: 0, questions: 0 } })); });
    expect([dot(), told.at(-1)]).toEqual([false, 0]);
  });

  test("a row's menu: only what can be done, each with its letter; pin, rename, archive and copy; a secondary click opens it too", async () => {
    const row = { ...SESSIONS[1]!, branch: "fix", prs: [{ number: 3, repo: "acme/moss", title: "Three", url: "https://github.com/acme/moss/pull/3", state: "open" as const }] };
    const { core } = await mount(undefined, { list: async () => [row, s("old-1", { kind: "coding", root: "home/Studio/projects/moss", title: "Put away", archived: true })] });
    fireEvent.contextMenu(document.querySelector(`[data-session="${row.id}"]`)!);
    await act(() => settle());
    expect([...document.querySelectorAll("[role=menuitem]")].map((e) => e.querySelector(".cl-menu__label")!.textContent)).toEqual(["Open pull request", "Open in", "Pin", "Mark as unread", "Rename", "Label", "Move", "Save as a file", "Transcript", "Permission mode", "More", "Archive", "Delete"]);
    // A row with more to it has a menu of its own.
    fireEvent.click(screen.getByRole("menuitem", { name: "More" }));
    expect([...document.querySelectorAll("[data-second] [role=menuitem]")].map((e) => e.textContent)).toEqual(["Copy session ID", "Copy branch name"]);
    expect(screen.getByRole("menuitemcheckbox", { name: "Keep awake" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    fireEvent.keyDown(document.activeElement!, { key: "p" });
    await openMenu(row.id);
    fireEvent.keyDown(document.activeElement!, { key: "a" });
    // Rename: the row becomes a field; Escape leaves the name, Return keeps the new one.
    for (const key of ["Escape", "Enter"]) {
      await openMenu(row.id);
      fireEvent.keyDown(document.activeElement!, { key: "r" });
      const field = screen.getByRole("textbox", { name: /^A new name for/ });
      expect(document.activeElement).toBe(field);
      fireEvent.change(field, { target: { value: " Better name " } });
      fireEvent.keyDown(field, { key });
      expect(screen.queryByRole("textbox", { name: /^A new name for/ })).toBeNull();
    }
    expect(asked(core)).toEqual([
      ["session.organize", { id: row.id, edit: { pinned: true } }], ["session.organize", { id: row.id, edit: { archived: true } }], ["session.organize", { id: row.id, edit: { title: "Better name" } }],
    ]);
  });

  test("a coding session is saved as a file from its menu, and kept awake by a switch under More; one in the archive has no such switch, a bot's task neither", async () => {
    const at = { kind: "coding" as const, root: "home/Studio/projects/moss" };
    const { core } = await mount(undefined, { list: async () => [s("on", { ...at, title: "On", awake: true }), s("off", { ...at, title: "Off" }), SESSIONS[0]!] });
    await openMenu("off");
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as a file" }));
    for (const id of ["off", "on"]) {
      await openMenu(id);
      fireEvent.click(screen.getByRole("menuitem", { name: "More" }));
      fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Keep awake" }));
      // The switch leaves the menu open.
      while (document.querySelector("[role=menu]")) fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    }
    const of = (...methods: string[]) => core.calls.filter((c) => methods.includes(c.method)).map((c) => [c.method, c.params]);
    expect(of("session.export", "session.keepAwake")).toEqual([["session.export", { id: "off" }], ["session.keepAwake", { id: "off", on: true }], ["session.keepAwake", { id: "on", on: false }]]);
    expect(await openMenu("agent-1")).not.toContain("Save as a file");
  });

  test("Branch off stands in the menu of a session whose agent can go on from an answer, and in no other", async () => {
    const root = "home/Studio/projects/moss";
    const { routes } = await mount(undefined, { list: async () => [s("can", { kind: "coding", root, title: "Can", backend: "moss" }), s("not", { kind: "coding", root, title: "Not", backend: "opencode" })],
      calls: { "agent.backends": () => ({ backends: [{ id: "moss", name: "MOSS", branches: "answer" }, { id: "opencode", name: "OpenCode" }] }) } as never });
    expect(await openMenu("not")).not.toContain("Branch off");
    expect(await openMenu("can")).toContain("Branch off");
    fireEvent.keyDown(document.activeElement!, { key: "f" });
    expect(routes).toEqual([{ route: "agent", params: { session: "can", wish: "branch" } }]);
  });

  test("a row's menu says how much of its work a session shows, and a pick asks the engine for another", async () => {
    const { core } = await mount(undefined, { list: async () => [s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "Cart", transcript: "short" })] });
    await openMenu("code-1");
    const item = () => screen.getByRole("menuitem", { name: /^Transcript/ });
    expect(item().querySelector(".cl-menu__value")?.textContent).toBe("Short");
    fireEvent.click(item());
    const choices = [...document.querySelectorAll<HTMLElement>("[data-second] [role=menuitemradio]")];
    expect(choices.map((c) => [c.querySelector(".cl-menu__label")!.textContent, c.getAttribute("aria-checked")])).toEqual([["Short", "true"], ["Standard", "false"], ["Every step", "false"]]);
    fireEvent.click(choices[2]!);
    expect(asked(core)).toEqual([["session.organize", { id: "code-1", edit: { transcript: "all" } }]]);
  });

  test("a row's menu names the session's own level, else its computer's, and shows its folder here; it lies over the conversation only while nothing waits there", async () => {
    const root = "home/Studio/projects/moss";
    const list = [s("own", { kind: "coding", root, title: "Own", level: "automatic" }), s("plain", { kind: "coding", root, title: "Plain" }), s("asks", { kind: "coding", root, title: "Asks", needsYou: { cards: 1, questions: 0 } })];
    const { core, routes } = await mount({ route: "agent", params: { session: "plain" } }, { list: async () => list });
    const value = () => screen.getByRole("menuitem", { name: /^Permission mode/ }).querySelector(".cl-menu__value")?.textContent;
    await openMenu("own");
    expect([value(), document.querySelector(".cl-sidebar__menu")!.hasAttribute("data-over")]).toEqual(["Automatic", true]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Its folder" }));
    expect(core.calls.filter((c) => c.method === "session.folderOpen").map((c) => c.params)).toEqual([{ id: "own" }]);
    await openMenu("plain");
    expect(value()).toBe("Ask always");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Permission mode/ }));
    // Its own level is changed under its box, which opens there.
    expect(routes).toEqual([{ route: "agent", params: { session: "plain", wish: "level" } }]);
    cleanup();
    await mount({ route: "agent", params: { session: "asks" } }, { list: async () => list });
    await openMenu("own");
    expect(document.querySelector(".cl-sidebar__menu")!.hasAttribute("data-over")).toBe(false);
  });

  test("a session's menu stands whole in its window: under its row, over it, or on the window's foot where neither has the room", () => {
    const row = { top: 300, bottom: 334 };
    expect(menuTop(row, 365, { top: 0, bottom: 900 })).toBe(338);
    expect(menuTop({ top: 700, bottom: 734 }, 365, { top: 0, bottom: 900 })).toBe(331);
    // The smallest window the app takes (640 x 420).
    for (const top of [90, 190, 300]) expect(menuTop({ top, bottom: top + 34 }, 365, { top: 0, bottom: 420 }) + 365).toBeLessThanOrEqual(412);
    // A row scrolled out of the list below the window.
    expect(menuTop({ top: 610, bottom: 644 }, 365, { top: 0, bottom: 420 })).toBe(47);
    // As high as that window lets it be (it scrolls inside then): under the bar, whose buttons stay free, down to the foot.
    expect(menuTop(row, 420 - 53, { top: 0, bottom: 420 })).toBe(45);
    expect(readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8")).toContain("max-height: min(480px, var(--cl-menu-room, 100vh - 53px));");
  });

  test("a session whose turn ended has a dot until it is open; the menu marks one as unread and opens its folder in a program", async () => {
    const root = "home/Studio/projects/moss";
    const list = [s("shown", { kind: "coding", root, title: "Shown", unread: true }), s("done", { kind: "coding", root, title: "Done", unread: true }), s("old", { kind: "coding", root, title: "Old" })];
    const focus = spyOn(document, "hasFocus").mockReturnValue(true);
    const { core } = await mount({ route: "agent", params: { session: "shown" } }, { list: async () => list });
    focus.mockRestore();
    expect(core.calls.filter((c) => (c.method as string) === "session.read").map((c) => c.params)[0]).toEqual({ id: "shown" });
    expect([...document.querySelectorAll("[data-session]")].filter((r) => r.querySelector("[data-unread]")).map((r) => r.getAttribute("data-session"))).toEqual(["done"]);
    await openMenu("done");
    expect(screen.queryByRole("menuitem", { name: /Mark as unread/ })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await openMenu("old");
    fireEvent.keyDown(document.activeElement!, { key: "u" });
    await openMenu("old");
    await act(() => settle());
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Zed" }));
    expect(core.calls.filter((c) => ["session.organize", "session.folderOpen"].includes(c.method as string)).map((c) => c.params)).toEqual([{ id: "old", edit: { unread: true } }, { id: "old", program: "zed" }]);
  });

  test("an archived session is in a folded group at the end, and its menu puts it back", async () => {
    const { core } = await mount(undefined, { list: async () => [...SESSIONS, s("old-1", { kind: "coding", root: "home/Studio/projects/moss", title: "Put away", archived: true })] });
    expect(screen.queryByText("Put away")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Archived/ }));
    expect(screen.getByText("Put away")).toBeTruthy();
    expect(await openMenu("old-1")).toEqual(["Open in", "Save as a file", "More", "Put back", "Delete"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Put back" }));
    expect(asked(core)).toEqual([["session.organize", { id: "old-1", edit: { archived: false } }]]);
  });

  test("a label gathers the sessions that share one, before the folders; the menu sets one of the others', a new one, or none", async () => {
    const root = "home/Studio/projects/moss";
    const { core } = await mount(undefined, { list: async () => [
      s("plain", { kind: "coding", root, title: "Plain" }), s("w1", { kind: "coding", root, title: "One", label: "Waiting" }), s("w2", { kind: "coding", root: "home/Studio/other", title: "Two", label: "Waiting" }),
      s("d", { kind: "coding", root, title: "Three", label: "Done" }), s("p", { kind: "coding", root, title: "Four", label: "Done", pinned: true }),
    ] });
    const groups = [...document.querySelectorAll(".cl-sidebar__project")].map((g) => [g.querySelector(".cl-sidebar__project-name")!.textContent, ...[...g.querySelectorAll("[data-session]")].map((r) => (r as HTMLElement).dataset.session)]);
    expect(document.querySelector('[data-session="w1"] .cl-sidebar__row-label')?.textContent).toBe("Waiting");
    expect(groups).toEqual([["Pinned", "p"], ["Done", "d"], ["Waiting", "w1", "w2"], ["moss", "plain"]]);
    expect(screen.queryByRole("button", { name: /New session in Waiting/ })).toBeNull();
    const labels = async (id: string) => { await openMenu(id); fireEvent.click(screen.getByRole("menuitem", { name: /^Label/ })); return [...document.querySelectorAll("[data-second] .cl-menu__label")].map((e) => e.textContent); };
    expect(await labels("plain")).toEqual(["Done", "Waiting", "New label…"]);
    fireEvent.click([...document.querySelectorAll("[data-second] .cl-menu__label")].find((e) => e.textContent === "Waiting")!);
    expect(await labels("w1")).toEqual(["Done", "Waiting", "New label…", "No label"]);
    fireEvent.click(screen.getByText("No label"));
    await labels("plain");
    fireEvent.click(screen.getByText("New label…"));
    const field = screen.getByRole("textbox", { name: "A label for Plain" });
    fireEvent.change(field, { target: { value: "Later " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(asked(core)).toEqual([["session.organize", { id: "plain", edit: { label: "Waiting" } }], ["session.organize", { id: "w1", edit: { label: null } }], ["session.organize", { id: "plain", edit: { label: "Later" } }]]);
  });

  test("a session started by another in the same folder stands under it, a step further in for each that did; one whose starter isn't there stays where it is", async () => {
    const root = "home/Studio/projects/moss";
    await mount(undefined, { list: async () => [
      s("child-1", { parent: "code-1", root, title: "Read the logs" }),
      s("code-1", { kind: "coding", root, title: "The panels" }),
      s("code-2", { kind: "coding", root, title: "The docs" }),
      s("child-2", { parent: "code-1", root, title: "Run the tests" }),
      s("grandchild", { parent: "child-1", root, title: "Read one log" }),
      s("far", { parent: "elsewhere", root, title: "On its own" }),
    ] });
    const rows = [...document.querySelectorAll<HTMLElement>(".cl-sidebar__agent")].map((e) => [e.querySelector(".cl-sidebar__title")?.textContent, e.dataset.depth]);
    expect(rows).toEqual([["The panels", undefined], ["Read the logs", "1"], ["Read one log", "2"], ["Run the tests", "1"], ["The docs", undefined], ["On its own", undefined]]);
  });

  test("no bot and no switch; a bot's coding task is a code session under its folder; the account, New and the apps", async () => {
    const { routes } = await mount();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.getByRole("button", { name: "Account: Sam" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Fix the dates/ }));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    fireEvent.click(screen.getByRole("button", { name: /Discord Waifus/ }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(routes).toEqual([
      { route: "agent", params: { session: "agent-1" } },
      { route: "new", params: {} },
      { route: "archive", params: { title: "Archive" } },
      { route: "discord-waifus", params: { title: "Discord Waifus" } },
      { route: "settings", params: {} },
    ]);
    // A bundled app wears the shell's own glyph; a third party's, its icon.
    expect(screen.getByRole("button", { name: /Discord Waifus/ }).querySelector("img")?.getAttribute("src")).toBe("moss-asset://discord-waifus/dw.png");
    expect(screen.getByRole("button", { name: "Archive" }).querySelector("img")).toBeNull();
  });

  test("a bot's coding task stands in the same place on every environment: on the bot's own, and on one it is only listed on", async () => {
    const task = s("agent-1", { parent: "s_alpha", bot: "alpha", backend: "Codex", title: "Fix the dates", root: "home/Studio/projects/moss" });
    const seen: unknown[] = [];
    for (const [own, view] of [["Studio", task], ["Laptop", { ...task, listed: true }]] as const) {
      await mount(undefined, { list: async () => [SESSIONS[1]!, view as SessionView], computers: ["Studio", "Laptop"].map((n) => computerView(n, { device: n, level: "ask", link: n === own ? "self" : "direct" })) as never });
      seen.push([...document.querySelectorAll("[data-session]")].map((r) => [r.getAttribute("data-session"), r.closest("section, [data-project]")?.querySelector("h2, h3, button")?.textContent?.includes("moss")]));
      cleanup();
    }
    expect(seen[0]).toEqual([["code-1", expect.anything()], ["agent-1", expect.anything()]]);
    expect(seen[1]).toEqual(seen[0]);
  });

  test("an app whose title is words by language (a plugin's manifest may say it so) is listed in the user's words, not dropped", async () => {
    const { routes } = await mount(undefined, { entries: [
      { pluginId: "example-notes", id: "notes-app", spot: "sidebar.app", component: "NotesBadge", fields: { title: { en: "Notes", ja: "ノート" }, icon: "moss-asset://example-notes/icon.svg", opens: "example-notes" }, source: "installed", enabledAt: 0 },
      { pluginId: "odd", id: "odd-app", spot: "sidebar.app", component: "Badge", fields: { title: { ja: "英語なし" }, opens: "odd" }, source: "installed", enabledAt: 0 },
    ] });
    fireEvent.click(screen.getByRole("button", { name: /Notes/ }));
    expect(routes).toEqual([{ route: "example-notes", params: { title: "Notes" } }]);
    // A map with no English is no title: that entry isn't listed.
    expect(screen.queryByRole("button", { name: /英語なし/ })).toBeNull();
  });


  describe("the switch between chats and coding", () => {
    const chat = (n: number, extra: Partial<SessionView> = {}) => s(`c${n}`, { kind: "coding", chat: {}, root: `home/Studio/.moss-chats/c${n}`, title: `Chat ${n}`, updatedAt: n, ...extra });
    const list = async () => [...SESSIONS, ...Array.from({ length: 11 }, (_, i) => chat(i + 1)), chat(20, { pinned: true, title: "Kept" }), chat(21, { computer: "Laptop", title: "From there" })];
    const rows = () => [...document.querySelectorAll("[data-session] .cl-sidebar__names > .cl-sidebar__title")].map((e) => e.textContent);
    const on = (side: "chat" | "code", session = "code-1", more: Parameters<typeof mount>[1] = {}) => { const to: string[] = []; return mount({ route: "agent", params: { session } }, { list, ...more, props: { side, onSide: (x) => to.push(x) } }).then((m) => ({ ...m, to })); };

    test("on the chats' side: the pinned, then Recent, the newest first, the rest behind Show all; no coding session in between", async () => {
      const { to, routes } = await on("chat", "c1");
      // (The one that is open stays in view, however old.)
      expect(rows()).toEqual(["Kept", "From there", "Chat 11", "Chat 10", "Chat 9", "Chat 8", "Chat 7", "Chat 6", "Chat 5", "Chat 1"]);
      expect(screen.getByLabelText("On Laptop")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Show all" }));
      expect(rows()).toHaveLength(13);
      fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
      expect(rows()).toHaveLength(10);
      fireEvent.click(screen.getByRole("button", { name: "New chat" }));
      expect(routes).toEqual([{ route: "new", params: { chat: "1" } }]);
      fireEvent.click(screen.getByRole("button", { name: "Code" }));
      expect(to).toEqual(["code"]);
    });

    test("a chat's versions are one row: the one shown, else the one last spoken in", async () => {
      const versions = [chat(1, { title: "Words" }), chat(2, { title: "Words", chat: { version: { root: "c1", from: "c1", at: 4 } } }), chat(3, { title: "Other" })];
      await on("chat", "c1", { list: async () => versions });
      expect(rows()).toEqual(["Other", "Words"]);
      expect(document.querySelector('[data-session="c1"]')?.getAttribute("aria-current")).toBe("page");
      cleanup();
      await on("chat", "c3", { list: async () => versions });
      expect([...document.querySelectorAll("[data-session]")].map((e) => e.getAttribute("data-session"))).toEqual(["c3", "c2"]);
    });

    test("on the coding side: the folders as they were, and no chat", async () => {
      const { routes, to } = await on("code");
      expect(rows()).toEqual(expect.arrayContaining(["The panels", "The docs", "Spreads", "Fix the dates"]));
      expect(rows()).toHaveLength(4);
      expect(screen.queryByText("Recent")).toBeNull();
      expect(screen.getByRole("button", { name: "Code" }).getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Chats" }));
      expect(to).toEqual(["chat"]);
      fireEvent.click(screen.getByRole("button", { name: "New session" }));
      expect(routes).toEqual([{ route: "new", params: {} }]);
    });

    test("what waits on the other side is still counted, and its half of the switch says so", async () => {
      const told: number[] = [];
      await mount(undefined, { list: async () => [...SESSIONS, chat(1, { needsYou: { cards: 1, questions: 0 } })], props: { side: "code", onSide: () => undefined, onNotice: (n) => told.push(n) } });
      expect(told.at(-1)).toBe(1);
      expect(screen.getByRole("button", { name: "Chats: something waits for you" })).toBeTruthy();
    });

    test("the projects are reached from both sides; the routines are coding's", async () => {
      const { routes } = await on("chat", "c1");
      expect(screen.queryByRole("button", { name: "Routines" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Projects" }));
      expect(routes).toEqual([{ route: "projects", params: {} }]);
      cleanup();
      await on("code");
      expect(screen.getByRole("button", { name: "Projects" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Routines" })).toBeTruthy();
    });

    test("the library stands on both sides", async () => {
      for (const side of ["chat", "code"] as const) {
        const { routes } = await on(side, side === "chat" ? "c1" : "code-1");
        fireEvent.click(screen.getByRole("button", { name: "Library" }));
        expect(routes).toEqual([{ route: "library", params: { title: "Library" } }]);
        cleanup();
      }
    });

    test("a chat with a label stands under it on the chats' side, a session with the same one on the coding side", async () => {
      const both = { list: async () => [...SESSIONS, chat(1), chat(2, { label: "Trip" }), s("code-t", { kind: "coding", root: "home/Studio/web", title: "Trip page", label: "Trip" })] };
      await on("chat", "c1", both);
      expect(rows()).toEqual(["Chat 2", "Chat 1"]);
      expect(screen.getByRole("button", { name: /Trip$/ })).toBeTruthy();
      cleanup();
      await on("code", "code-1", both);
      expect(rows()).toContain("Trip page");
      expect(rows()).not.toContain("Chat 2");
    });

    test("with no chats yet, Recent says so", async () => {
      await on("chat", "none", { list: async () => SESSIONS });
      expect(screen.getByText("No chats yet")).toBeTruthy();
      expect(rows()).toEqual([]);
    });
  });

  test("chats stand together in one group, not each under its own folder", async () => {
    await mount(undefined, { list: async () => [...SESSIONS, ...["c1", "c2"].map((id) => s(id, { kind: "coding", chat: {}, root: `home/Studio/.moss-chats/${id}`, ...(id === "c1" ? { title: "Costs of the trip" } : {}) }))] });
    const group = screen.getByRole("button", { name: /Chats$/ });
    expect(group.closest("section, li, div.cl-sidebar__project")!.querySelectorAll("[data-session]").length).toBe(2);
    expect(screen.queryByText(".moss-chats")).toBeNull();
    // One with no title yet is a chat, not a session.
    expect(screen.getByText("New chat")).toBeTruthy();
  });

  test("code sessions are grouped by their folder; a coding session's tab opens on it", async () => {
    const { routes } = await mount({ route: "agent", params: { session: "code-1" } });
    expect(screen.getByRole("button", { name: /The panels/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /The docs/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fold tarot" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Spreads/ }));
    expect(routes).toEqual([{ route: "agent", params: { session: "code-3" } }]);
  });

});

describe("the sidebar lists its sessions again when the first listing fails", () => {
  const warn = console.warn;
  afterEach(() => { console.warn = warn; });
  const quiet = () => { const said: string[] = []; console.warn = (m: unknown) => { said.push(String(m)); }; return said; };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("a first listing that fails and then succeeds ends with the sessions shown, one warning per failed attempt", async () => {
    const said = quiet();
    const real = LISTING.delayMs;
    LISTING.delayMs = () => 5;
    try {
      let calls = 0;
      await mount(undefined, { list: async () => { if (++calls < 3) throw new Error("busy"); return SESSIONS; } });
      await act(() => wait(60));
      expect(screen.getByText("The panels")).toBeTruthy();
      expect(calls).toBe(3);
      expect(said.length).toBe(2);
      expect(said[0]).toContain("attempt 1 of 5");
      expect(said[1]).toContain("busy");
    } finally { LISTING.delayMs = real; }
  });

  test("a session the watch delivered before the listing succeeds is kept, and its newer view wins over the listing's", async () => {
    quiet();
    const real = LISTING.delayMs;
    LISTING.delayMs = () => 5;
    try {
      let calls = 0;
      let push: ((v: SessionView) => void) | undefined;
      await mount(undefined, { onWatch: (l) => { push = l as (v: SessionView) => void; }, list: async () => { if (++calls < 2) throw new Error("busy"); return SESSIONS; } });
      await act(async () => { push!(s("code-9", { kind: "coding", root: "home/Studio/projects/moss", title: "From the watch" })); push!(s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "Renamed by the watch" })); });
      await act(() => wait(60));
      expect(screen.getByText("From the watch")).toBeTruthy();
      expect(screen.getByText("Renamed by the watch")).toBeTruthy();
      expect(screen.queryByText("The panels")).toBeNull();
      expect(screen.getByText("The docs")).toBeTruthy();
    } finally { LISTING.delayMs = real; }
  });

  test("a watch that opens late: the sessions are listed again when its open settles, and a title it delivers shows on the row", async () => {
    quiet();
    const real = LISTING.delayMs;
    const realLate = LISTING.lateMs;
    LISTING.delayMs = () => 5;
    LISTING.lateMs = 10;
    try {
      let lists = 0;
      let open!: () => void;
      const gate = new Promise<void>((r) => { open = r; });
      let opened = false;
      let deliver: ((v: SessionView) => void) | undefined;
      await mount(undefined, {
        list: async () => { lists++; return SESSIONS; },
        watch: (l) => {
          // Nothing it is handed is called until it opens (the SDK opens it again by itself).
          deliver = (v) => { if (opened) l(v); };
          return Object.assign(() => undefined, { opened: gate.then(() => { opened = true; }), ended: new Promise<string>(() => undefined) });
        },
      });
      await act(() => wait(20));
      expect(lists).toBe(1);
      open();
      await act(() => wait(20));
      expect(lists).toBe(2);
      await act(async () => deliver!(s("code-1", { kind: "coding", root: "home/Studio/projects/moss", title: "Named by the late watch" })));
      expect(screen.getByText("Named by the late watch")).toBeTruthy();
    } finally { LISTING.delayMs = real; LISTING.lateMs = realLate; }
  });

  test("a watch that opens on its first try (a few milliseconds) leaves the listing at one call: the sessions are not read again", async () => {
    quiet();
    let lists = 0;
    await mount(undefined, {
      list: async () => { lists++; return SESSIONS; },
      watch: () => Object.assign(() => undefined, { opened: wait(5), ended: new Promise<string>(() => undefined) }),
    });
    await act(() => wait(60));
    expect(lists).toBe(1);
  });
});

describe("the link to the main environment", () => {
  const laptop = computerView("Laptop", { device: "d1", link: "self", isMain: false });
  const studio = (extra: Partial<ComputerView>) => computerView("Studio", { device: "d2", link: "lan", isMain: true, ...extra });
  const banner = () => screen.queryByText(/Paused: can't reach/);

  test("the main environment offline shows its name, and the banner goes when it is back", async () => {
    let push: (c: ComputerView) => void = () => undefined;
    await mount(undefined, { computers: [laptop, studio({ state: "offline" })], onComputers: (l) => { push = l; } });
    expect(banner()?.textContent).toContain("Studio");
    await act(async () => { push(studio({ state: "online" })); await settle(); });
    expect(banner()).toBeNull();
    expect(screen.queryByText("Running on Studio")).toBeTruthy();
  });

  test("a main that goes offline while the window is open shows the banner; asleep reads the same", async () => {
    let push: (c: ComputerView) => void = () => undefined;
    await mount(undefined, { computers: [laptop, studio({})], onComputers: (l) => { push = l; } });
    expect(banner()).toBeNull();
    await act(async () => { push(studio({ state: "asleep" })); await settle(); });
    expect(banner()?.textContent).toContain("Studio");
  });

  test("a listing that lands after the watch doesn't put the older view of the main back", async () => {
    let push: (c: ComputerView) => void = () => undefined;
    let release: () => void = () => undefined;
    const late = new Promise<void>((r) => { release = r; });
    // The listing answers only after the watch has said the main is back online.
    await mount(undefined, { computers: [laptop, studio({ state: "offline" })], onComputers: (l) => { push = l; }, listGate: late });
    await act(async () => { push(studio({ state: "online" })); await settle(); });
    await act(async () => { release(); await settle(); });
    expect(banner()).toBeNull();
  });

  test("a single environment that is its own main shows none", async () => {
    await mount(undefined, { computers: [computerView("Studio", { device: "d1", link: "self", isMain: true })] });
    expect(banner()).toBeNull();
  });
});

describe("a hidden sidebar", () => {
  const WAITING = [
    ...SESSIONS,
    s("code-4", { kind: "coding", root: "home/Studio/projects/moss", title: "Waits for you", needsYou: { cards: 1, questions: 0 } }),
    s("code-5", { kind: "coding", root: "home/Laptop/code/tarot", title: "Also waits", needsYou: { cards: 0, questions: 1 } }),
  ];

  test("draws nothing at all: no rail, no strip of icons", async () => {
    await mount({ route: "agent", params: { session: "code-1" } }, { props: { collapsed: true } });
    expect(document.querySelector(".cl-sidebar")).toBeNull();
    expect(document.body.textContent).toBe("");
  });

  test("tells how many sessions need an answer, the one shown not counted: its own card is in view", async () => {
    const told: number[] = [];
    await mount({ route: "agent", params: { session: "code-4" } }, { list: async () => WAITING, props: { collapsed: true, onNotice: (n) => told.push(n) } });
    expect(told.at(-1)).toBe(1);
    expect(document.querySelector(".cl-sidebar")).toBeNull();
  });

  test("counts the link being down, and says none when nothing waits", async () => {
    const told: number[] = [];
    await mount({ route: "agent", params: { session: "code-1" } }, { props: { collapsed: true, onNotice: (n) => told.push(n) } });
    expect(told.at(-1)).toBe(0);
    const offline: ComputerView[] = [computerView("Laptop", { device: "d1", link: "self", isMain: false }), computerView("Studio", { device: "d2", link: "lan", isMain: true, state: "offline" })];
    const again: number[] = [];
    cleanup();
    await mount({ route: "agent", params: { session: "code-1" } }, { computers: offline, props: { collapsed: true, onNotice: (n) => again.push(n) } });
    expect(again.at(-1)).toBe(1);
  });

  test("shown again, it is the whole sidebar as before", async () => {
    await mount({ route: "agent", params: { session: "code-1" } }, { props: { collapsed: false } });
    expect(document.querySelector(".cl-sidebar")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Hide the sidebar" })).toBeTruthy();
  });
});

test("a session with no folder uses the same page, and a button opens it: Move here for the environment the person sits at", async () => {
  const asked: [string, unknown][] = [];
  const call = async (method: string, params: unknown) => { asked.push([method, params]); return method === "session.moveStatus" ? { state: "ready", computer: "Studio", agent: "unasked", size: 2_000, free: 9_000_000, things: [] } : { ok: true }; };
  function Chat() {
    const move = useMoveSession({ call, aside: false, onOpen: () => undefined });
    return <><MoveButton to="Studio" here onPress={(to) => move.open("chat-1", "Trip ideas", to)} /><MoveButton to="Laptop" here={false} onPress={() => undefined} />{move.page}</>;
  }
  render(<Chat />);
  expect(screen.getByRole("button", { name: "Move to Laptop" })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Move here" })); await settle(); });
  const page = screen.getByRole("dialog");
  expect(page.textContent).toContain("The whole conversation goes to Studio.");
  expect(page.textContent).not.toContain("folder");
  // The shared window, with the keyboard in it.
  expect([page.classList.contains("cl-over"), document.activeElement === page]).toEqual([true, true]);
  await act(async () => { fireEvent.click(within(page).getByRole("button", { name: "Move to Studio" })); await settle(); });
  expect(asked.find(([m]) => m === "session.moveGo")).toEqual(["session.moveGo", { id: "chat-1", take: [] }]);
});

test("a project is one row for all its sessions: it says what any of them needs, and is the chosen one while one of them shows", async () => {
  const project = { id: "store", name: "Store" };
  const list = async () => [
    ...SESSIONS,
    s("ui", { kind: "coding", root: "home/Studio/web", title: "Design", project, needsYou: { cards: 1, questions: 0 } }),
    s("store", { kind: "coding", root: "home/Studio/projects/moss", title: "Store", project }),
  ];
  const { routes } = await mount(undefined, { list });
  const group = screen.getByText("Projects", { selector: ".cl-sidebar__project-name *, .cl-sidebar__project-name" }).closest("li")!;
  expect(group.querySelectorAll("[data-session]").length).toBeGreaterThan(0);
  expect([...new Set([...group.querySelectorAll("button[data-session]")].map((e) => e.getAttribute("data-session")))]).toEqual(["store"]);
  expect(screen.queryByText("Design")).toBeNull();
  expect(group.querySelector('.cl-sidebar__state[data-status="needs-you"]')).not.toBeNull();
  fireEvent.click(screen.getByText("Store"));
  expect(routes).toEqual([{ route: "agent", params: { session: "store" } }]);
  cleanup();
  await mount({ route: "agent", params: { session: "ui" } }, { list });
  expect(screen.getByText("Store").closest("button")!.getAttribute("aria-current")).toBe("page");
});

test("with no project yet a session's Move makes one that takes it in", async () => {
  const { routes } = await mount(undefined, { list: async () => [s("alone", { kind: "coding", title: "Alone" })], calls: { "projects.list": () => ({ projects: [] }) } });
  await act(() => settle());
  fireEvent.click(document.querySelector('button[data-session-menu="alone"]')!);
  fireEvent.click(screen.getByRole("menuitem", { name: "Move" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "New project" }));
  expect(routes).toEqual([{ route: "projects", params: { new: "1", join: "alone" } }]);
});

test("a press in a row's menu that the engine refuses says why, or that it didn't work", async () => {
  const answers = [new Error("Studio can't be reached now."), new Error("")];
  await mount(undefined, { list: async () => [s("alone", { kind: "coding", title: "Alone" })], calls: { "session.delete": () => { throw answers.shift(); } } });
  await act(() => settle());
  const remove = async () => {
    fireEvent.click(document.querySelector('button[data-session-menu="alone"]')!);
    await act(() => settle());
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await act(() => settle(4));
  };
  await remove();
  expect(screen.getByText("Studio can't be reached now.")).toBeTruthy();
  await remove();
  expect(screen.getByText("That didn't work.")).toBeTruthy();
  expect(screen.queryByText("Studio can't be reached now.")).toBeNull();
});

test("a session goes into a project from its row's menu, and a refusal is said; one in a project and a finished project aren't offered", async () => {
  const answers: object[] = [{ refused: { about: "environment", why: "Studio can't be reached now, and this project is there." } }, { ok: true }];
  const { core } = await mount(undefined, { list: async () => [s("alone", { kind: "coding", title: "Alone" }), s("store", { kind: "coding", title: "Store", project: { id: "store", name: "Store" } })], calls: {
    "projects.list": () => ({ projects: [{ id: "store", name: "Storefront", computer: "Studio" }, { id: "old", name: "Old shop", finishedAt: 5, computer: "Studio" }] }), "projects.moveSession": () => answers.shift(),
  } });
  await act(() => settle());
  const menu = (id: string) => { fireEvent.click(document.querySelector(`button[data-session-menu="${id}"]`)!); return screen.getAllByRole("menuitem").map((e) => e.textContent); };
  expect(menu("store")).not.toContain("Move");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  const move = async () => { menu("alone"); fireEvent.click(screen.getByRole("menuitem", { name: "Move" })); expect(screen.queryByRole("menuitem", { name: "Old shop" })).toBeNull(); fireEvent.click(screen.getByRole("menuitem", { name: "Storefront" })); await act(() => settle()); };
  await move();
  expect(screen.getByText(/Studio can't be reached now/)).toBeTruthy();
  await move();
  expect(screen.queryByText(/Studio can't be reached now/)).toBeNull();
  expect(core.calls.filter((c) => c.method === "projects.moveSession").map((c) => c.params)).toEqual([{ session: "alone", project: "store" }, { session: "alone", project: "store" }]);
});

test("a side chat of a project's main conversation that waits is told on the project's row, and a press opens it", async () => {
  const { routes } = await mount(undefined, { list: async () => [
    s("store", { kind: "coding", title: "Store", project: { id: "store", name: "Store" } }),
    s("aside", { kind: "coding", title: "Aside", sideOf: "store", needsYou: { cards: 1, questions: 0 } }),
  ] });
  const row = screen.getByText("Store").closest("button")!;
  expect(row.querySelector('.cl-sidebar__state[data-status="needs-you"]')).not.toBeNull();
  fireEvent.click(row);
  expect(routes).toEqual([{ route: "agent", params: { session: "aside" } }]);
});

test("pinned projects stand first under Pinned with their own marks, one kept elsewhere is brought here as it is opened, and the Projects page has a row", async () => {
  const of = (id: string, name: string) => ({ id, name }), asked: unknown[] = [];
  const { routes } = await mount(undefined, { list: async () => [
    s("shop", { kind: "coding", title: "Shop", project: of("shop", "Shop") }), s("store", { kind: "coding", title: "Store", project: of("store", "Store"), pinned: true }), s("ui", { kind: "coding", title: "Design", project: of("store", "Store") }), s("notes", { kind: "coding", title: "Notes", pinned: true }),
  ], calls: { "projects.list": () => ({ projects: [
    { id: "store", name: "Storefront", icon: "leaf", colour: "teal", pinned: true, computer: "Studio" }, { id: "garden", name: "Garden", pinned: true, computer: "Laptop" }, { id: "shop", name: "Shop", computer: "Studio" },
  ] }), "projects.openSession": (p: { id: string }) => { asked.push(p); return { ok: true }; } } });
  await act(() => settle());
  const rows = (name: string) => [...new Set([...screen.getByText(name).closest(".cl-sidebar__project")!.querySelectorAll("button[data-session]")].map((e) => e.getAttribute("data-session")))];
  expect(rows("Storefront")).toEqual(["garden", "store", "notes"]);
  expect(rows("Shop")).toEqual(["shop"]);
  expect(screen.getByText("Storefront").closest("button")!.querySelector("[data-project-mark]")!.getAttribute("data-project-mark")).toBe("teal");
  fireEvent.click(screen.getByText("Garden"));
  await act(() => settle());
  expect(asked).toEqual([{ project: "garden", session: "garden" }]);
  expect(routes.at(-1)).toEqual({ route: "agent", params: { session: "garden" } });
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  expect(routes.at(-1)!.route).toBe("projects");
});

test("the runs of a routine stand under it, folded, the newest first; one that needs the person comes forward", async () => {
  const run = (id: string, startedAt: number, more: Partial<SessionView> = {}) => s(id, { kind: "coding", title: "Check the shop", startedAt, startedBy: { kind: "routine", routine: "r_shop0001" }, ...more });
  const at = (h: number) => new Date(2026, 5, 1, h).getTime();
  const { routes } = await mount(undefined, { list: async () => [...SESSIONS, run("one", at(8)), run("two", at(10)), run("three", at(9), { needsYou: { cards: 1, questions: 0 } })],
    calls: { "coderoutines.list": () => ({ routines: [{ id: "r_shop0001", name: "Shop, every morning", computer: "Studio", running: "three", needsYou: true, needsYouSince: at(9) + 5 * 60_000 }] }) } });
  await act(() => settle());
  const group = () => screen.getByText("Shop, every morning").closest("li")!;
  const rows = () => [...group().querySelectorAll("[data-session]")].map((e) => e.getAttribute("data-session"));
  expect(group().previousElementSibling).toBeNull();
  expect(group().textContent).toContain("Needs you since Jun 1 9:05 AM");
  expect(rows().filter((id, i, all) => all.indexOf(id) === i)).toEqual(["three"]);
  fireEvent.click(screen.getByRole("button", { name: /Shop, every morning/ }));
  expect(rows().filter((id, i, all) => all.indexOf(id) === i)).toEqual(["two", "three", "one"]);
  expect(group().textContent).toContain("Check the shop · Jun 1 at 10:00 AM");
  fireEvent.click(screen.getByRole("button", { name: "Routines" }));
  expect(routes.at(-1)!.route).toBe("routines");
});

const found = () => [...document.querySelectorAll('[role=menu][aria-label="Sessions started outside MOSS"] [role=menuitem]')].map((e) => [e.querySelector(".cl-menu__label")!.textContent, e.querySelector(".cl-menu__value")!.textContent]);

test("one quiet row finds the sessions agents had outside MOSS: listed beside the sidebar, never in it, and a pick takes one in", async () => {
  const { core, routes } = await mount(undefined, { outside: true });
  expect(core.calls.some((c) => c.method === "agent.listOutside")).toBe(false);
  const before = [...document.querySelectorAll(".cl-sidebar__projects [data-session]")].length;
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find other sessions" })); await settle(); });
  // All agents at once, the last used first; with one agent it isn't named.
  expect(core.calls.filter((c) => c.method === "agent.listOutside").map((c) => c.params)).toEqual([{}]);
  expect(found()).toEqual([["Budget", expect.stringMatching(/^moss · .*2025/)], ["Review", "studio"]]);
  expect(document.querySelectorAll(".cl-sidebar__projects [data-session]")).toHaveLength(before);
  expect(document.querySelector(".cl-sidebar__projects")!.textContent).not.toContain("Budget");
  fireEvent.change(screen.getByRole("textbox", { name: "Search sessions" }), { target: { value: "studio" } });
  expect(found().map(([title]) => title)).toEqual(["Review"]);
  fireEvent.change(screen.getByRole("textbox", { name: "Search sessions" }), { target: { value: "" } });
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /Budget/ })); await settle(); });
  expect(core.calls.find((c) => c.method === "agent.adoptOutside")?.params).toEqual({ token: "row1" });
  expect(routes.at(-1)).toEqual({ route: "agent", params: { session: "adopted" } });
  expect(found()).toEqual([]);
});

test("the list says that it looks, that nothing was found, and which agent couldn't be asked; with several, each row names its own", async () => {
  const backends = () => ({ backends: ["OpenCode", "Codex"].map((name) => ({ id: name.toLowerCase(), name, outsideSessions: true, computers: [{ computer: "Studio", installed: true }] })) });
  const answers: ((v: unknown) => void)[] = [];
  await mount(undefined, { calls: { "agent.backends": backends, "agent.listOutside": () => new Promise((r) => answers.push(r)) } });
  const press = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find other sessions" })); await settle(); });
  const said = () => document.querySelector(".cl-menu__note")?.textContent;
  await press();
  expect(said()).toBe("Looking for sessions");
  await act(async () => { answers[0]!({ sessions: [], failed: [] }); await settle(); });
  expect(said()).toBe("No other sessions found");
  await press();
  await press();
  await act(async () => { answers[1]!({ sessions: [], failed: ["codex"] }); await settle(); });
  expect(said()).toBe("Codex couldn't be asked.");
  await press();
  await press();
  await act(async () => { answers[2]!({ sessions: [{ token: "a", title: "One", folder: "a", updatedAt: 1, backend: "codex" }, { token: "b", title: "Two", folder: "b", updatedAt: 2, backend: "opencode" }] }); await settle(); });
  expect(found().map(([title, where]) => [title, where!.split(" · ").slice(0, 2).join(" · ")])).toEqual([["Two", "OpenCode · b"], ["One", "Codex · a"]]);
  expect(said()).toBeUndefined();
});

test("an answer that comes once the list was closed is there at the next press, without asking again", async () => {
  const answers: ((v: unknown) => void)[] = [];
  const { core } = await mount(undefined, { outside: true, calls: { "agent.listOutside": () => new Promise((r) => answers.push(r)) } });
  const press = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find other sessions" })); await settle(); });
  await press();
  await press();
  await act(async () => { answers[0]!({ sessions: [{ token: "a", title: "One", folder: "a" }] }); await settle(); });
  expect(found()).toEqual([]);
  await press();
  expect(found()).toEqual([["One", "a"]]);
  expect(core.calls.filter((c) => c.method === "agent.listOutside")).toHaveLength(1);
});

test("the window's search gets the way to the list while an agent can be asked: it brings the sidebar and its code side back, and asks once", async () => {
  let find: (() => void) | undefined;
  const went: unknown[] = [];
  const props = { onFinds: (f: (() => void) | undefined) => { find = f; }, collapsed: true, onCollapsedChange: (c: boolean) => went.push(c), side: "chat" as const, onSide: (s: string) => went.push(s) };
  await mount(undefined, { props });
  expect(find).toBeUndefined();
  cleanup();
  const { core } = await mount(undefined, { outside: true, props });
  await act(async () => { find!(); await settle(); });
  expect([went, core.calls.filter((c) => c.method === "agent.listOutside").length]).toEqual([[false, "code"], 1]);
});

test("a session whose upper one is archived or went into a project stands at the top level, with no way up to offer", async () => {
  const at = (id: string, more: Partial<SessionView> = {}) => s(id, { kind: "coding", root: "home/Studio/moss", title: id, ...more });
  await mount(undefined, { list: async () => [at("upper"), at("stays", { under: "upper" }), at("away", { archived: true }), at("left", { under: "away" }), at("inside", { project: { id: "inside", name: "P" } }), at("behind", { under: "inside" })] });
  const depth = (id: string) => document.querySelector(`[data-session="${id}"]`)!.closest(".cl-sidebar__agent")!.getAttribute("data-depth");
  expect(["upper", "stays", "left", "behind"].map(depth)).toEqual([null, "1", null, null]);
});

test("the session menus mark a limited result and reach the last of 2,000 by folder", () => {
  const all = Array.from({ length: 2_000 }, (_, i) => ({ title: "Work", folder: `notes-${i}` }));
  const first = sessionsFound(all, "work", s => s.folder);
  expect(first.limited).toBe(true);
  expect(first.rows).toHaveLength(100);
  expect(sessionsFound(first.rows, "", s => s.folder).limited).toBe(false);
  expect(sessionsFound(all, "notes-1999", s => s.folder)).toEqual({ rows: all.slice(-1), limited: false });
});

test("Nest under: a list beside the menu, the last used first, without itself and what stands below it; a pick and the way back", async () => {
  const at = (id: string, updatedAt: number, more: Partial<SessionView> = {}) => s(id, { kind: "coding", root: `home/Studio/${id}`, title: id, updatedAt, ...more });
  const { core } = await mount(undefined, { list: async () => [at("lead", 1), at("docs", 5), at("child", 9, { parent: "lead" }), at("away", 8, { archived: true }), at("plan", 7, { project: { id: "p", name: "P" } as never })],
    calls: { "session.organize": () => ({}) } });
  const nest = async (id: string) => {
    fireEvent.contextMenu(document.querySelector(`[data-session="${id}"]`)!);
    await act(() => settle());
    fireEvent.click(screen.getByRole("menuitem", { name: "More" }));
  };
  const listed = () => [...document.querySelectorAll('[role=menu][aria-label="Nest under"] [role=menuitemradio]')].map((e) => [e.querySelector(".cl-menu__label")!.textContent, e.querySelector(".cl-menu__value")!.textContent]);
  await nest("lead");
  expect(screen.queryByRole("menuitem", { name: "Move to top level" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Nest under" }));
  expect(listed()).toEqual([["docs", "docs"]]);
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search sessions" }));
  await act(async () => { fireEvent.click(screen.getByRole("menuitemradio", { name: /docs/ })); await settle(); });
  await nest("child");
  fireEvent.click(screen.getByRole("menuitem", { name: "Nest under" }));
  expect(listed().map(([t]) => t)).toEqual(["docs", "lead"]);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement!.textContent).toBe("Nest under");
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Move to top level" })); await settle(); });
  expect(core.calls.filter((c) => c.method === "session.organize").map((c) => c.params)).toEqual([{ id: "lead", edit: { under: "docs" } }, { id: "child", edit: { under: null } }]);
});

test("the session the person talks with is marked from the engine's word, and a press on the mark ends the talk", async () => {
  const talk = { id: "talk_1", session: "code-1", environment: "Studio", plugin: "moss/voice", since: 0, until: 1 };
  const { core, routes } = await mount(undefined, { calls: { "talk.list": () => ({ talks: [], on: true }), "talk.end": () => ({ ok: true }) } });
  expect(screen.queryByRole("img", { name: "You are talking with it" })).toBeNull();
  await act(async () => { core.emit("talks_changed", { talks: [talk], on: true }); await settle(); });
  fireEvent.click(screen.getByRole("button", { name: "End the talk" }));
  await act(() => settle());
  expect([core.calls.filter((c) => c.method === "talk.end").map((c) => c.params), routes]).toEqual([[{ id: "talk_1" }], []]);
  await act(async () => { core.emit("talks_changed", { talks: [], on: true }); await settle(); });
  expect(screen.queryByRole("img", { name: "You are talking with it" })).toBeNull();
});
