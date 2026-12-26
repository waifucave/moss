// The menu on the app's icon (src/icon-menu.ts): what stands in it, in which order, what a line opens, and that the system is told only
// when a line changed.
import { describe, expect, test } from "bun:test";
import { CODE_ICON_FLAGS, dockItems, ICON_ROWS_MAX, iconAsk, IconMenu, iconTasks, iconWords, MOSS_ICON_FLAGS, type DockItem, type IconAsk, type IconMenuDeps, type IconTask } from "../src/icon-menu";

const EXE = "C:\\Program Files\\MOSS\\MOSS.exe";

function menu(platform: NodeJS.Platform, more: Partial<IconMenuDeps> = {}) {
  const docks: DockItem[][] = [], tasks: IconTask[][] = [], asked: IconAsk[] = [], said: string[] = [];
  const m = new IconMenu({
    platform, createWords: "New bot", flags: MOSS_ICON_FLAGS, program: EXE,
    setDock: (items) => { docks.push(items); }, setTasks: (t) => { tasks.push(t); }, go: (ask) => { asked.push(ask); }, log: (line) => { said.push(line); }, ...more,
  });
  return { m, docks, tasks, asked, said };
}

describe("the Dock's menu", () => {
  test("something new first, then the places, those with news on top; a line opens its place", () => {
    const { m, docks, asked } = menu("darwin");
    m.show([{ id: "alpha", title: "Alpha" }, { id: "luna", title: "Luna", news: "new" }, { id: "fig", title: "Fig" }]);
    expect(docks[0]!.map((i) => i.label ?? i.type)).toEqual(["New bot", "separator", "Luna · new", "Alpha", "Fig"]);
    docks[0]![0]!.click!();
    docks[0]![2]!.click!();
    expect(asked).toEqual([{ create: true }, { open: "luna" }]);
  });

  test("with no places there is only the line for a new one", () => {
    expect(dockItems("New bot", [], () => {}).map((i) => i.label ?? i.type)).toEqual(["New bot"]);
  });

  test("the system is told when a line changed, and not again while nothing does", () => {
    const { m, docks } = menu("darwin");
    expect(m.show([{ id: "alpha", title: "Alpha" }])).toBe(true);
    expect(m.show([{ id: "alpha", title: "Alpha" }])).toBe(false);
    expect(m.show([{ id: "alpha", title: "Alpha", news: "new" }])).toBe(true);
    expect(m.show([{ id: "alpha", title: "Alpha" }])).toBe(true);
    expect(docks).toHaveLength(3);
  });

  test("a title is one line, cut where it is long, and its & stays a &", () => {
    expect(iconWords({ title: "  Two\n lines " })).toBe("Two lines");
    const long = iconWords({ title: "x".repeat(200), news: "needs you" });
    expect(long).toBe(`${"x".repeat(59)}… · needs you`);
    expect(dockItems("New bot", [{ id: "a", title: "Salt & Pepper" }], () => {})[2]!.label).toBe("Salt && Pepper");
  });
});

describe("Windows' tasks", () => {
  test("each starts the app's own program with a flag the app reads back", () => {
    const { m, tasks } = menu("win32");
    m.show([{ id: "luna", title: "Luna", news: "needs you" }]);
    expect(tasks[0]).toEqual([
      { program: EXE, arguments: "--new-bot", title: "New bot", description: "New bot", iconPath: EXE, iconIndex: 0 },
      { program: EXE, arguments: "--open-bot=luna", title: "Luna · needs you", description: "Luna · needs you", iconPath: EXE, iconIndex: 0 },
    ]);
    expect(iconAsk([EXE, tasks[0]![0]!.arguments], MOSS_ICON_FLAGS)).toEqual({ create: true });
    expect(iconAsk([EXE, "--allow-file-access-from-files", tasks[0]![1]!.arguments], MOSS_ICON_FLAGS)).toEqual({ open: "luna" });
  });

  test("no more lines than Windows shows", () => {
    const { m, tasks } = menu("win32");
    m.show(Array.from({ length: 30 }, (_, i) => ({ id: `b${i}`, title: `Bot ${i}` })));
    expect(tasks[0]).toHaveLength(ICON_ROWS_MAX + 1);
  });

  test("an id that doesn't look like one gets no task and asks for nothing", () => {
    expect(iconTasks("New session", [{ id: "a b\" c", title: "Odd" }], CODE_ICON_FLAGS, EXE)).toHaveLength(1);
    expect(iconAsk(["moss-code", "--open-session=a b"], CODE_ICON_FLAGS)).toBeUndefined();
    expect(iconAsk(["moss-code", "--open-session="], CODE_ICON_FLAGS)).toBeUndefined();
    expect(iconAsk(["moss-code", "--quit"], CODE_ICON_FLAGS)).toBeUndefined();
  });

  test("a run from source and Linux set none", () => {
    const source = menu("win32", { program: undefined });
    expect(source.m.show([{ id: "a", title: "A" }])).toBe(false);
    const linux = menu("linux");
    expect(linux.m.show([{ id: "a", title: "A" }])).toBe(false);
    expect([source.tasks, linux.tasks, linux.docks]).toEqual([[], [], []]);
  });

  test("a system that refuses the menu is logged, and the app goes on", () => {
    const { m, said } = menu("win32", { setTasks: () => { throw new Error("no shell"); } });
    expect(m.show([{ id: "a", title: "A" }])).toBe(true);
    expect(said).toEqual(["icon menu: not set (no shell)"]);
  });
});
