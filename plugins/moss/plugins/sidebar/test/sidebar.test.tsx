import { fullest, planLine, planName } from "../client/AccountMenu";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Sidebar } from "../client/Sidebar";
import type { SidebarProject, SidebarProps } from "../client/types";
import { ACCOUNT, APPS, PROJECTS } from "../gallery/fixtures";

afterEach(cleanup);

/** The document goes with no unmount (a reload runs no cleanup): the window's session storage as it was. */
const reload = (again: () => void) => {
  const atReload = Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).map((k) => [k, sessionStorage.getItem(k)!]));
  cleanup();
  for (const [k, v] of Object.entries(atReload)) sessionStorage.setItem(k, v);
  again();
};

function setup(props: Partial<SidebarProps> = {}) {
  const handlers = {
    onNavigate: mock((_r: unknown) => undefined),
    onOpenSettings: mock(() => undefined),
    onNew: mock(() => undefined),
    onSearch: mock(() => undefined),
    onOutputs: mock(() => undefined),
    onPlugins: mock(() => undefined),
    onMore: mock(() => undefined),
    onNewSession: mock((_p: string) => undefined),
    onCloseAgent: mock((_id: string) => undefined),
  };
  const result = render(
    <Sidebar route={{ kind: "agent", agentId: "session-panels" }} projects={PROJECTS} apps={APPS} account={ACCOUNT} {...handlers} {...props} />,
  );
  return { ...result, ...handlers };
}

describe("the actions (no bots in MOSS Code's window)", () => {
  test("no switch to a bots side and no bot anywhere; each action reaches the host, New starts a session", () => {
    const h = setup();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText("Bots")).toBeNull();
    expect(document.querySelector(".cl-sidebar__bot, .cl-sidebar__portrait")).toBeNull();
    for (const [name, fn] of [
      ["New session", h.onNew],
      ["Search", h.onSearch],
      ["Library", h.onOutputs],
      ["Plugins", h.onPlugins],
      ["More", h.onMore],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  test("back and forward stand at the top where the window has a way to walk, each grey with nowhere to go", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    cleanup();
    const back = mock(() => undefined);
    setup({ onToggleCollapsed: () => undefined, places: { back } });
    const top = [...document.querySelectorAll<HTMLButtonElement>(".cl-sidebar__top button")];
    expect(top.map((b) => [b.getAttribute("aria-label"), b.disabled])).toEqual([["Hide the sidebar", false], ["Back", false], ["Forward", true]]);
    fireEvent.click(top[1]!);
    expect(back).toHaveBeenCalledTimes(1);
  });

  test("the account at the bottom opens its menu, with Settings and Usage; the gear opens settings at once", () => {
    const onOpenUsage = mock(() => undefined);
    const h = setup({ onOpenUsage });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const account = screen.getByRole("button", { name: "Account: Sam" });
    fireEvent.click(account);
    expect([...document.querySelectorAll("[role=menuitem] .cl-menu__label")].map((e) => e.textContent)).toEqual(["Settings", "Usage"]);
    // The window's own key stands beside it.
    expect(["⌘,", "Ctrl+,"]).toContain(document.querySelector("[role=menuitem] .cl-menu__end")!.textContent!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    expect([h.onOpenSettings.mock.calls.length, document.querySelector("[role=menu]")]).toEqual([2, null]);
    fireEvent.click(account);
    fireEvent.click(screen.getByRole("menuitem", { name: "Usage" }));
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
  });

  test("the account's menu: what MOSS has of it, each row with its place; one it isn't given has no row", () => {
    const links = { onLanguage: mock(() => undefined), onDevices: mock(() => undefined), onKeys: mock(() => undefined), onHelp: mock(() => undefined), onApps: mock(() => undefined) };
    setup({ onOpenUsage: () => undefined, accountLinks: links });
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Account: Sam" }));
    open();
    expect([...document.querySelectorAll("[role=menuitem] .cl-menu__label")].map((e) => e.textContent)).toEqual(["Settings", "Usage", "Language", "Help", "Get the apps", "Devices", "Keys and sign-ins"]);
    for (const [name, on] of [["Language", links.onLanguage], ["Help", links.onHelp], ["Get the apps", links.onApps], ["Devices", links.onDevices], ["Keys and sign-ins", links.onKeys]] as const) {
      if (document.querySelector("[role=menu]") === null) open();
      fireEvent.click(screen.getByRole("menuitem", { name }));
      expect(on).toHaveBeenCalledTimes(1);
    }
  });

  test("with a plan read, a ring stands at the foot and opens Usage; the menu says how much is used", () => {
    const onOpenUsage = mock(() => undefined);
    setup({ onOpenUsage, plan: { usedPercent: 43.2 } });
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Plan: 43%" }));
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Account: Sam" }));
    expect(screen.getByRole("menuitem", { name: /Usage/ }).textContent).toBe("Usage43%");
  });

  test("beside the name stands the plan the ring is of; the environment's name only where no plan is known", () => {
    const words = () => document.querySelector(".cl-sidebar__account-names")!.textContent;
    setup({ account: { name: "Sam", detail: "Studio" }, plan: { source: "codex", plan: "pro", usedPercent: 43 }, onOpenUsage: () => undefined });
    expect(words()).toBe("Sam· Pro");
    cleanup();
    setup({ account: { name: "Sam", detail: "Studio" }, plan: { source: "codex", plan: "codex", usedPercent: 43 }, onOpenUsage: () => undefined });
    expect(words()).toBe("Sam· Studio");
    expect([planName(undefined), planName({ usedPercent: 1 }), planName({ source: "a", plan: "Max 20x", usedPercent: 1 })]).toEqual([undefined, undefined, "Max 20x"]);
  });

  test("the fullest window that still runs is the one shown", () => {
    const now = 1_000_000;
    expect(fullest([{ usedPercent: 99, resetsAt: now - 1 }, { usedPercent: 20 }, { usedPercent: 61, resetsAt: now + 1 }], now)).toEqual({ usedPercent: 61, resetsAt: now + 1 });
    expect(fullest([], now)).toBeUndefined();
    // What everybody together uses isn't the person's.
    expect(fullest([{ usedPercent: 81, window: "other:everyone, this month" }, { usedPercent: 20, window: "other@1440" }], now)?.usedPercent).toBe(20);
    // A day of the week names one within the week alone.
    expect(planLine({ usedPercent: 5, resetsAt: Date.UTC(2026, 11, 24, 12) }, Date.UTC(2026, 11, 3, 12))).toBe("5% · resets Dec 24");
    expect(planLine({ usedPercent: 60.6, resetsAt: now + 200_000_000 }, now)).toMatch(/^61% · resets \S+$/);
  });
});

describe("the code side", () => {
  test("the page that is open is marked: Plugins while its page is, New session while its is", () => {
    setup({ route: { kind: "plugins" }, onPlugins: () => undefined });
    const marked = () => [...document.querySelectorAll(".cl-sidebar__action[aria-current]")].map((b) => b.textContent);
    expect(marked()).toEqual(["Plugins"]);
    cleanup();
    setup({ route: { kind: "new" }, onPlugins: () => undefined });
    expect(marked()).toEqual(["New session"]);
  });

  test("sessions sit under their project folder, with their branch and change count", () => {
    const h = setup({ route: { kind: "agent", agentId: "session-panels" } });
    const row = screen.getByRole("button", { name: /The panels as plugins/ });
    expect(row.getAttribute("aria-current")).toBe("page");
    // The row names its session by id (what never changes as its title lands), for whatever finds it.
    expect(row.getAttribute("data-session")).toBe("session-panels");
    expect(document.querySelector('[title$="On lane/f-m1, 14 files changed"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New session in moss" }));
    expect(h.onNewSession).toHaveBeenCalledWith("moss");
    expect(screen.getByText("No sessions here yet")).toBeTruthy();
  });

  test("a project folds and unfolds", () => {
    setup({ initialFoldedProjects: ["tarot"] });
    expect(screen.queryByText("Three-card spread layout")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Unfold tarot-panel" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByText("Three-card spread layout")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fold moss" }));
    expect(screen.queryByText("The panels as plugins")).toBeNull();
  });
});

describe("a row's end", () => {
  const row = (id: string, more: Partial<SidebarProject["sessions"][number]> = {}) => ({ id, title: id, status: "idle" as const, ...more });
  const group = (sessions: SidebarProject["sessions"]) => [{ id: "p", name: "p", path: "home/Studio/p", sessions }];
  const end = (id: string) => document.querySelector<HTMLElement>(`[data-session="${id}"] .cl-sidebar__end`)!;

  test("one mark, never a number beside it: what asks for the person, else that it can't be reached, else that it is new", () => {
    setup({ projects: group([
      row("asks", { status: "needs-you", needsYou: { cards: 2, questions: 1 }, offline: true, computer: "Laptop" }),
      row("away", { offline: true, unread: true, computer: "Laptop" }), row("new", { unread: true }), row("quiet"),
    ]) });
    expect(document.querySelector("[data-session] .cl-sidebar__count")).toBeNull();
    expect(["asks", "away", "new", "quiet"].map((id) => end(id).childElementCount)).toEqual([1, 1, 1, 1]);
    expect([end("asks").querySelector("[data-status=needs-you]"), end("away").querySelector(".cl-sidebar__offline"), end("new").querySelector("[data-unread]")].every((e) => e !== null)).toBe(true);
    expect([end("new").hasAttribute("data-empty"), end("quiet").hasAttribute("data-empty")]).toEqual([false, true]);
  });

  test("a session with sessions of its own folds them away with its arrow, all the levels; one that waits in there is told on its row", () => {
    sessionStorage.clear();
    const list = group([row("lead"), row("one", { depth: 1 }), row("deep", { depth: 2, needsYou: { cards: 1, questions: 0 } }), row("two", { depth: 1 }), row("other")]);
    const h = setup({ projects: list });
    const shown = () => [...document.querySelectorAll("[data-session]")].map((e) => e.getAttribute("data-session"));
    expect(screen.getAllByRole("button", { name: /^Fold (lead|one|deep|two|other)$/ }).map((e) => e.getAttribute("aria-label"))).toEqual(["Fold lead", "Fold one"]);
    fireEvent.click(screen.getByRole("button", { name: "Fold one" }));
    expect(shown()).toEqual(["lead", "one", "two", "other"]);
    expect([end("one"), end("lead")].map((e) => e.querySelector("[data-status=needs-you]") !== null)).toEqual([true, false]);
    fireEvent.click(screen.getByRole("button", { name: "Fold lead" }));
    expect(shown()).toEqual(["lead", "other"]);
    expect(end("lead").querySelector("[data-status=needs-you]")).not.toBeNull();
    expect(h.onNavigate).not.toHaveBeenCalled();
    // Kept across a reload; opened again, the one inside is still folded.
    reload(() => void setup({ projects: list }));
    fireEvent.click(screen.getByRole("button", { name: "Unfold lead" }));
    expect(shown()).toEqual(["lead", "one", "two", "other"]);
    fireEvent.click(screen.getByRole("button", { name: "Unfold one" }));
    expect(shown()).toEqual(["lead", "one", "deep", "two", "other"]);
  });
});

describe("a label inside a folder's list", () => {
  test("its name stands over its sessions and folds them; folded, it says that one of them waits; the others stay", () => {
    sessionStorage.clear();
    const row = (id: string, more: Partial<SidebarProject["sessions"][number]> = {}) => ({ id, title: id, status: "idle" as const, ...more });
    setup({ projects: [{ id: "p", name: "p", path: "home/Studio/p", sessions: [
      row("label:p:work in progress", { title: "Work in progress", heading: true }), row("one", { depth: 1 }), row("two", { depth: 1, status: "needs-you", needsYou: { cards: 1, questions: 0 } }), row("alone"),
    ] }] });
    const shown = () => [...document.querySelectorAll("[data-session]")].map((e) => e.getAttribute("data-session"));
    expect(shown()).toEqual(["one", "two", "alone"]);
    const fold = screen.getByRole("button", { name: "Fold Work in progress" });
    expect([fold.getAttribute("aria-expanded"), fold.querySelector("[data-status=needs-you]")]).toEqual(["true", null]);
    fireEvent.click(fold);
    expect(shown()).toEqual(["alone"]);
    expect(screen.getByRole("button", { name: "Unfold Work in progress" }).querySelector("[data-status=needs-you]")).not.toBeNull();
  });
});

describe("banners and the rail", () => {
  test("safe mode, the pause switch and the link each say so, with their action", () => {
    const onResume = mock(() => undefined);
    const onOpenPluginManager = mock(() => undefined);
    setup({ safeMode: true, paused: true, onResume, onOpenPluginManager, link: { state: "unreachable", main: "Studio" } });
    expect(screen.getByText("Safe mode: only MOSS's own plugins are running.")).toBeTruthy();
    expect(screen.getByText("Paused: can't reach Studio.")).toBeTruthy();
    // Behind the question mark: the bots carry on when it is back, and how to run them here instead.
    fireEvent.click(screen.getByRole("button", { name: "More about this" }));
    expect(screen.getByRole("tooltip").textContent).toContain("carry on here as soon as Studio is back");
    expect(screen.getByRole("tooltip").textContent).toContain("make this environment the main one in Settings, under Devices");
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    fireEvent.click(screen.getByRole("button", { name: "Open the plugin manager" }));
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onOpenPluginManager).toHaveBeenCalledTimes(1);
  });

  test("another environment online running the bots is one quiet line, with no question mark", () => {
    setup({ link: { state: "running", main: "Studio" } });
    expect(screen.getByText("Running on Studio")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More about this" })).toBeNull();
  });

  test("it has one form: the whole list, with a button that asks the window to hide it, and no rail", () => {
    const onToggle = mock(() => undefined);
    const { container } = setup({ onToggleCollapsed: onToggle, paused: true, link: { state: "offline" } });
    fireEvent.click(screen.getByRole("button", { name: "Hide the sidebar" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-collapsed], .cl-sidebar__marks, .cl-sidebar__rail-toggle")).toBeNull();
    expect(screen.getByText("Every bot and routine is paused.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Fold moss/ })).toBeTruthy();
  });
});

describe("the room for the window's controls, and ids", () => {
  test("the first row leaves the window's controls their room, and the window drags by it", () => {
    const { container } = setup({ onToggleCollapsed: () => undefined });
    const top = container.querySelector<HTMLElement>(".cl-sidebar__top")!;
    expect(top.firstElementChild?.className).toBe("cl-sidebar__controls");
    expect(top.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("button", { name: "Hide the sidebar" }).parentElement).toBe(top);
  });

  test("a project's list gets an id from React, so a project id with a space never breaks aria-controls", () => {
    const projects = [{ id: "my project", name: "my project", path: "home/Studio/my project", sessions: [{ id: "s1", title: "One", status: "idle" as const }] }];
    setup({ projects });
    const toggle = screen.getByRole("button", { name: "Fold my project" });
    const controls = toggle.getAttribute("aria-controls")!;
    expect(controls).not.toContain(" ");
    expect(document.getElementById(controls)?.textContent).toContain("One");
  });

  test("a finished row has a close button, a stalled one too, a running one none; without onCloseAgent none at all", () => {
    const projects = [{ id: "p", name: "p", path: "home/Studio/p", sessions: [
      { id: "st", title: "Stuck", status: "stalled" as const },
      { id: "dn", title: "Done", status: "completed" as const },
      { id: "rn", title: "Busy", status: "running" as const },
    ] }];
    const h = setup({ projects });
    expect(screen.queryByRole("button", { name: /^Close Busy/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Close Done/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Close Stuck/ }));
    expect(h.onCloseAgent).toHaveBeenCalledWith("st");
    cleanup();
    setup({ projects, canCloseAgent: (id) => id === "dn" });
    expect(screen.queryByRole("button", { name: /^Close Stuck/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Close Done/ })).toBeTruthy();
    cleanup();
    setup({ projects, onCloseAgent: undefined });
    expect(screen.queryByRole("button", { name: /^Close Stuck/ })).toBeNull();
  });

  test("a coding session's row is its name: no shard and no agent icon, one state dot, and the agent and environment in its tooltip", () => {
    const { container } = setup({ projects: [...PROJECTS, { id: "stuck", name: "stuck", path: "home/Studio/stuck", sessions: [{ id: "st", title: "Stuck", status: "stalled" as const }] }] });
    // No mark of any kind inside a session's row, and none beside the Sessions heading.
    expect(container.querySelector("[data-session] [data-agent-mark]")).toBeNull();
    expect(container.querySelector("[data-session] [data-shard]")).toBeNull();
    expect(container.querySelector(".cl-sidebar__heading [data-shard]")).toBeNull();
    // The one shard the person made sits at the top of the sidebar.
    expect(container.querySelector(".cl-sidebar__brand [data-shard]")).not.toBeNull();

    const running = container.querySelector('[data-session="session-panels"] .cl-sidebar__state') as HTMLElement | null;
    expect(running).not.toBeNull();
    expect(running!.getAttribute("data-mood")).toBe("thinking");
    expect(running!.hasAttribute("data-status")).toBe(false);
    expect(running!.getAttribute("role")).toBe("img");

    const needsYou = container.querySelector('[data-session="session-hub"] .cl-sidebar__state')!;
    expect(needsYou.getAttribute("data-status")).toBe("needs-you");
    const stalled = container.querySelector('[data-session="st"] .cl-sidebar__state')!;
    expect(stalled.getAttribute("data-status")).toBe("stalled");

    // The name is always there; agent and environment are in the tooltip, and in the row for a screen reader.
    const row = container.querySelector('[data-session="session-panels"]')!;
    expect(row.querySelector(".cl-sidebar__names > .cl-sidebar__title")).not.toBeNull();
  });
});

describe("the sidebar across a reload of the window's document (a plugin with its own layer installed)", () => {
  test("a folded project stays folded, and the list's scroll comes back once the rows are tall enough", () => {
    sessionStorage.clear();
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Fold moss" }));
    expect(screen.queryByText("The panels as plugins")).toBeNull();
    reload(() => void setup());
    expect(screen.getByRole("button", { name: "Unfold moss" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("The panels as plugins")).toBeNull();
  });

  test("the actions scroll with the list, so a long one has the whole height; the first row and the person's stay", () => {
    setup();
    const scroller = document.querySelector(".cl-sidebar__scroll")!;
    expect(scroller.contains(screen.getByRole("button", { name: "New session" }))).toBe(true);
    expect(scroller.contains(document.querySelector(".cl-sidebar__projects"))).toBe(true);
    expect(scroller.contains(document.querySelector(".cl-sidebar__top"))).toBe(false);
    expect(scroller.contains(document.querySelector(".cl-sidebar__footer"))).toBe(false);
  });

  test("the scroll position is written after a scroll and put back in a document loaded again", async () => {
    sessionStorage.clear();
    // happy-dom lays nothing out: the list is 2000 tall in a 500 window.
    const proto = HTMLElement.prototype;
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 500 });
    try {
      setup();
      const scroller = document.querySelector<HTMLElement>(".cl-sidebar__scroll")!;
      scroller.scrollTop = 640;
      fireEvent.scroll(scroller);
      await new Promise((done) => setTimeout(done, 250));
      reload(() => void setup());
      expect(document.querySelector<HTMLElement>(".cl-sidebar__scroll")!.scrollTop).toBe(640);
    } finally {
      delete (proto as { scrollHeight?: number }).scrollHeight;
      delete (proto as { clientHeight?: number }).clientHeight;
    }
  });
});

test("the session the person talks with has the wave as its mark, and a press on it ends the talk; what asks for them comes first", () => {
  const onEndTalk = mock(() => undefined);
  const withTalk = (needsYou: boolean) => PROJECTS.map((p) => ({ ...p, sessions: p.sessions.map((s) => (s.id === "session-panels" ? { ...s, talks: true as const, ...(needsYou ? { needsYou: { cards: 1, questions: 0 } } : { needsYou: undefined }) } : s)) })) as SidebarProject[];
  const h = setup({ projects: withTalk(false), onEndTalk });
  expect(screen.getByRole("img", { name: "You are talking with it" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "End the talk" }));
  expect(onEndTalk).toHaveBeenCalledTimes(1);
  expect(h.onNavigate).not.toHaveBeenCalled();
  cleanup();
  setup({ projects: withTalk(true), onEndTalk });
  expect(screen.queryByRole("img", { name: "You are talking with it" })).toBeNull();
});
