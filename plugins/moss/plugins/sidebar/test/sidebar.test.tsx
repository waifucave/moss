import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Sidebar } from "../client/Sidebar";
import type { SidebarProps } from "../client/types";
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
      ["Outputs", h.onOutputs],
      ["Plugins", h.onPlugins],
      ["More", h.onMore],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  test("the account and the gear at the bottom open settings", () => {
    const h = setup();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Account: Sam" }));
    expect(h.onOpenSettings).toHaveBeenCalledTimes(2);
  });
});

describe("the code side", () => {
  test("sessions sit under their project folder, with their branch and change count", () => {
    const h = setup({ route: { kind: "agent", agentId: "session-panels" } });
    const row = screen.getByRole("button", { name: /The panels as plugins/ });
    expect(row.getAttribute("aria-current")).toBe("page");
    // The row names its session by id (what never changes as its title lands), for whatever finds it.
    expect(row.getAttribute("data-session")).toBe("session-panels");
    expect(within(row).getByLabelText("On lane/f-m1, 14 files changed").textContent).toBe("14");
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

  test("coding sessions draw their agent mark at 16 px, keep needs-you and stalled distinct as lower-right badges, and stop motion under reduced motion or off screen", () => {
    const { container } = setup({ projects: [...PROJECTS, { id: "stuck", name: "stuck", path: "home/Studio/stuck", sessions: [{ id: "st", title: "Stuck", status: "stalled" as const }] }] });
    const running = container.querySelector('[data-session="session-panels"] .cl-sidebar__shard') as HTMLElement | null;
    expect(running).not.toBeNull();
    expect(running!.querySelector("[data-agent-mark]")).not.toBeNull();
    expect(container.querySelector("[data-session] [data-shard]")).toBeNull();
    expect(container.querySelectorAll('[data-shard="session-5"]')).toHaveLength(1);
    expect(running!.style.width).toBe("16px");
    expect(running!.getAttribute("data-mood")).toBe("thinking");
    expect(running!.querySelector("[data-shard-badge]")).toBeNull();

    const needsYou = container.querySelector('[data-session="session-hub"] .cl-sidebar__shard')!;
    const needsBadge = needsYou.querySelector('[data-shard-badge][data-status="needs-you"]') as HTMLElement | null;
    expect(needsBadge).not.toBeNull();
    expect(needsBadge!.style.background).toContain("--moss-color-attention");
    expect(needsBadge!.style.boxShadow).toContain("--moss-shard-ring");

    const stalled = container.querySelector('[data-session="st"] .cl-sidebar__shard')!;
    const stalledBadge = stalled.querySelector('[data-shard-badge][data-status="stalled"]') as HTMLElement | null;
    expect(stalledBadge).not.toBeNull();
    expect(stalledBadge!.style.borderColor).toContain("--moss-color-danger");

    // Reduced motion stops animations (still SVG, no @keyframes).
    cleanup();
    const origMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof globalThis.matchMedia;
    try {
      const reduced = setup();
      const still = reduced.container.querySelector('[data-session="session-panels"] .cl-sidebar__shard')!;
      expect(still.hasAttribute("data-still")).toBe(true);
      expect(still.innerHTML).not.toContain("@keyframes");
    } finally {
      globalThis.matchMedia = origMatchMedia;
    }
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
