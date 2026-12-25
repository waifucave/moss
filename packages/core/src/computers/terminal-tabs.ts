// The terminal tabs beside a session, as its agent may read them: which there are, and what stands in each. The person
// opens them (`app-terminals.ts`), or the agent does (`agent-terminals.ts`); nothing here opens, writes to or closes one.
//
// What is kept is the end of each terminal's output, in memory, for as long as its tab is there: never on disk, never in
// a log. A tab belongs to one session, and only that session's agent sees it.
import { ContractError } from "../contracts/common";

/** How much of a terminal's output is kept, and the most lines one read gives. */
export const TAB_KEPT_CHARS = 200_000;
export const TAB_LINES_DEFAULT = 200;
export const TAB_LINES_MAX = 1_000;
export const TAB_WAIT_MAX_MS = 60_000;
/** Once new output came, how long it must be quiet before a waiting read answers. */
const SETTLE_MS = 300;

export interface TerminalTabView {
  id: string;
  title: string;
  /** Where it was opened: a folder of the tree, as the person's window named it. */
  folder?: string;
  /** The agent opened it itself (`agent-terminals.ts`): it may stop and close it. */
  yours?: true;
  /** A command the person ran from a reply. */
  line?: true;
  running: boolean;
  exitCode?: number | null;
}

interface Tab {
  id: string;
  session: string;
  folder?: string;
  title?: string;
  /** The agent's own tab, by the name it gave it: what a program calls itself doesn't change it. */
  named?: string;
  /** The person ran it from a reply (`named` is its line): not the agent's own. */
  line?: true;
  raw: string;
  exited?: { code: number | null };
  /** What the sandbox of the agent's own command said with its end: for the agent, not a word of the terminal's. */
  note?: string;
  heard: Set<() => void>;
}

/** The last window title a piece of output sets (OSC 0 and 2). */
function titleIn(data: string): string | undefined {
  let last: string | undefined;
  for (const m of data.matchAll(/\u001b\][02];([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g)) last = m[1]!.trim();
  return last === "" ? undefined : last;
}

/** A terminal's output as it reads: escapes gone, a line written over (`\r`, a backspace, "erase to the end") as it ended up. */
export function plainOutput(raw: string): string {
  const text = raw
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|$)/g, "")
    .replace(/\u001b[PX^_][\s\S]*?(?:\u001b\\|$)/g, "")
    // "Erase in line" is kept as one mark, for the line below; every other control sequence goes.
    .replace(/\u001b\[0?K/g, "\u0000")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*$/, "")
    .replace(/\u001b[ -/]*[0-~]?/g, "");
  return text.split("\n").map((line) => {
    const cells: string[] = [];
    let at = 0;
    for (const c of line.replace(/\r+$/, "")) {
      if (c === "\r") at = 0;
      else if (c === "\b") at = Math.max(0, at - 1);
      else if (c === "\u0000") cells.length = Math.min(cells.length, at);
      else if (c === "\t" || c >= " ") { while (cells.length < at) cells.push(" "); cells[at++] = c; }
    }
    return cells.join("").trimEnd();
  }).join("\n");
}

const lastPart = (path: string | undefined) => path?.split(/[\\/]+/).filter(Boolean).at(-1);

export class TerminalTabs {
  readonly #tabs = new Map<string, Tab>();

  /** A terminal the window opened beside a session. One opened beside none is nobody's to read. */
  opened(id: string, session: string | undefined, folder?: string, named?: string, line = false): void {
    if (session === undefined) return;
    this.#tabs.set(id, { id, session, raw: "", heard: new Set(), ...(folder === undefined ? {} : { folder }), ...(named === undefined ? {} : { named }), ...(line ? { line } : {}) });
  }

  /** The next command in a tab that holds one. */
  again(id: string, named: string): void {
    const t = this.#tabs.get(id);
    if (t === undefined) return;
    t.named = named;
    delete t.exited;
    delete t.note;
  }

  /** What the sandbox of the agent's own command says with its end (`Tab.note`). */
  noted(id: string, note: string): void {
    const t = this.#tabs.get(id);
    if (t !== undefined) t.note = note;
  }

  /** All that is kept of a tab, as it came: for a window that joins it. */
  kept(session: string, id: string): { data: string; exited?: { code: number | null } } | undefined {
    const t = this.#tabs.get(id);
    return t === undefined || t.session !== session ? undefined : { data: t.raw, ...(t.exited === undefined ? {} : { exited: t.exited }) };
  }

  output(o: { terminalId: string; data: string; exited?: { code: number | null } }): void {
    const t = this.#tabs.get(o.terminalId);
    if (t === undefined) return;
    if (o.data !== "") {
      t.title = titleIn(o.data) ?? t.title;
      t.raw += o.data;
      if (t.raw.length > TAB_KEPT_CHARS) {
        // Cut at a line's start, so no half line or half escape stands first.
        const cut = t.raw.slice(-TAB_KEPT_CHARS);
        const line = cut.indexOf("\n");
        t.raw = line < 0 || line > cut.length / 2 ? cut : cut.slice(line + 1);
      }
    }
    if (o.exited !== undefined) t.exited = { code: o.exited.code };
    for (const fn of [...t.heard]) fn();
  }

  closed(id: string): void {
    const t = this.#tabs.get(id);
    this.#tabs.delete(id);
    if (t !== undefined) for (const fn of [...t.heard]) fn();
  }

  list(session: string): TerminalTabView[] {
    return [...this.#tabs.values()].filter((t) => t.session === session).map((t) => ({
      id: t.id, ...(t.line === true ? { line: true as const } : t.named === undefined ? {} : { yours: true as const }), title: t.named ?? t.title ?? lastPart(t.folder) ?? "Terminal", running: t.exited === undefined,
      ...(t.folder === undefined ? {} : { folder: t.folder }), ...(t.exited === undefined ? {} : { exitCode: t.exited.code }),
    }));
  }

  /** The last `lines` of a tab. `waitMs`: first waits, at most that long, for new output to come and settle, or for its end. */
  async read(session: string, id: string, o: { lines?: number; waitMs?: number; signal?: AbortSignal } = {}): Promise<TerminalTabView & { text: string; more: boolean; note?: string }> {
    const mine = () => {
      const t = this.#tabs.get(id);
      if (t === undefined || t.session !== session) throw new ContractError("not_found", "no such terminal tab beside this conversation; list them to see which there are");
      return t;
    };
    const wait = Math.min(Math.max(o.waitMs ?? 0, 0), TAB_WAIT_MAX_MS);
    const t = mine();
    if (wait > 0 && t.exited === undefined) await this.#newOutput(t, wait, o.signal);
    const all = plainOutput(mine().raw).trimEnd().split("\n");
    const lines = Math.min(Math.max(Math.trunc(o.lines ?? TAB_LINES_DEFAULT), 1), TAB_LINES_MAX);
    return { ...this.list(session).find((x) => x.id === id)!, text: all.slice(-lines).join("\n"), more: all.length > lines, ...(t.note === undefined ? {} : { note: t.note }) };
  }

  #newOutput(t: Tab, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const end = () => { clearTimeout(quiet); clearTimeout(limit); t.heard.delete(heard); signal?.removeEventListener("abort", end); resolve(); };
      const heard = () => {
        if (t.exited !== undefined || !this.#tabs.has(t.id)) return end();
        clearTimeout(quiet);
        quiet = setTimeout(end, SETTLE_MS);
      };
      const limit = setTimeout(end, ms);
      t.heard.add(heard);
      signal?.addEventListener("abort", end, { once: true });
      if (signal?.aborted) end();
    });
  }
}
