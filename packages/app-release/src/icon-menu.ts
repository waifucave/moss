// The menu on an app's own icon: the Mac's Dock menu and Windows' tasks (a second click on the icon in the taskbar or the Start
// menu). One line that makes something new, then the app's places, those that have news for the person first. A line only opens a
// place: nothing is sent, answered or changed by it. Linux has no such menu an app may change while it runs (its launcher's own
// actions are in electron-builder.yml).
//
// Pure: the app hands in what sets the menu, and calls `show` when it hears of a change; the system is told only when a line
// changed. Windows keeps the tasks while the app is closed and starts it with a flag (`iconAsk` reads it back).

export interface IconRow {
  id: string;
  title: string;
  /** What is new there, in a word or two. */
  news?: string;
}

/** What a line of the menu asked for. */
export type IconAsk = { open: string } | { create: true };

/** The line's flags, for Windows' tasks and Linux's launcher actions. */
export interface IconFlags {
  open: string;
  create: string;
}
export const MOSS_ICON_FLAGS: IconFlags = { open: "--open-bot", create: "--new-bot" };
export const CODE_ICON_FLAGS: IconFlags = { open: "--open-session", create: "--new-session" };

/** Windows shows ten lines of a jump list; the first makes something new. */
export const ICON_ROWS_MAX = 9;
const TITLE_MAX = 60;
/** A bot's or a session's id as the protocol has it: nothing in it needs quoting on a command line. */
const ID = /^[A-Za-z0-9._:/-]{1,128}$/;

/** What an app started (or started a second time) by a line of the menu is asked for. An id is only ever looked up. */
export function iconAsk(argv: readonly string[], flags: IconFlags): IconAsk | undefined {
  if (argv.includes(flags.create)) return { create: true };
  const id = argv.find((a) => a.startsWith(`${flags.open}=`))?.slice(flags.open.length + 1);
  return id !== undefined && ID.test(id) ? { open: id } : undefined;
}

export interface DockItem {
  label?: string;
  type?: "separator";
  click?: () => void;
}

export interface IconTask {
  program: string;
  arguments: string;
  title: string;
  description: string;
  iconPath: string;
  iconIndex: number;
}

/** One line's words: the person's own title on one line, not longer than a menu can show. */
export function iconWords(row: Pick<IconRow, "title" | "news">): string {
  const flat = row.title.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  const title = chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("").trimEnd()}…` : flat;
  return row.news === undefined ? title : `${title} · ${row.news}`;
}

/** Those with news first; both parts keep their order. */
export function newsFirst(rows: readonly IconRow[]): IconRow[] {
  return [...rows.filter((r) => r.news !== undefined), ...rows.filter((r) => r.news === undefined)];
}

export function dockItems(createWords: string, rows: readonly IconRow[], go: (ask: IconAsk) => void): DockItem[] {
  return [
    { label: createWords, click: () => go({ create: true }) },
    ...(rows.length > 0 ? [{ type: "separator" as const }] : []),
    // A menu reads one & as the mark of a shortcut's letter.
    ...rows.map((r) => ({ label: iconWords(r).replace(/&/g, "&&"), click: () => go({ open: r.id }) })),
  ];
}

export function iconTasks(createWords: string, rows: readonly IconRow[], flags: IconFlags, program: string): IconTask[] {
  const task = (title: string, args: string): IconTask => ({ program, arguments: args, title, description: title, iconPath: program, iconIndex: 0 });
  return [task(createWords, flags.create), ...rows.filter((r) => ID.test(r.id)).map((r) => task(iconWords(r), `${flags.open}=${r.id}`))];
}

export interface IconMenuDeps {
  platform: NodeJS.Platform;
  /** "New bot", "New session". */
  createWords: string;
  flags: IconFlags;
  /** The app's own program, for Windows' tasks; none in a run from source (they would start Electron itself). */
  program?: string;
  setDock(items: DockItem[]): void;
  setTasks(tasks: IconTask[]): void;
  go(ask: IconAsk): void;
  log(line: string): void;
}

export class IconMenu {
  #said: string | undefined;

  constructor(private readonly deps: IconMenuDeps) {}

  /** The places as they are now, in the app's order. True when the system was told. */
  show(all: readonly IconRow[]): boolean {
    const { platform, createWords, flags, program } = this.deps;
    if (platform !== "darwin" && (platform !== "win32" || program === undefined)) return false;
    const rows = newsFirst(all).slice(0, ICON_ROWS_MAX);
    const now = JSON.stringify([createWords, ...rows.map((r) => [r.id, iconWords(r)])]);
    if (now === this.#said) return false;
    this.#said = now;
    try {
      if (platform === "darwin") this.deps.setDock(dockItems(createWords, rows, (ask) => this.deps.go(ask)));
      else this.deps.setTasks(iconTasks(createWords, rows, flags, program!));
    } catch (err) {
      this.deps.log(`icon menu: not set (${err instanceof Error ? err.message : String(err)})`);
    }
    return true;
  }
}
