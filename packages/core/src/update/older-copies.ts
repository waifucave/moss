// An older copy of a window program that a newer copy of it replaced (the surface door's `stop` list, ipc/moss.ts) is told to
// leave (`app.quit{update}`). It asks its person first when a panel holds unsaved work: "Quit anyway" leaves as before, nothing unsaved
// leaves at once, and "Keep open" answers `kept` and stays up. The engine then tells the NEW copy, in one plain line (a desktop
// notice through `app.notify`, naming the program and nothing else: never a file), and does not ask that copy again while it lives.
import type { Program } from "@waifucave/moss-protocol";

/** How long the old copy may take to answer: its person is deciding. */
export const OLDER_QUIT_ASK_MS = 10 * 60_000;

export interface OlderCopiesDeps {
  /** `app.quit{update}` to the older connection, answered by it. */
  ask(connId: number, method: "app.quit", params: { reason: "update" }, timeoutMs: number): Promise<unknown>;
  /** A desktop notice for the newer copy's person (`app.notify`'s params). */
  tell(connId: number, params: { id: string; title: string; body: string }): void;
  log?(line: string): void;
}

/** The one plain line: which program's window is still open, with unsaved work. No file, no folder. */
export function olderOpenNotice(program: Program | undefined): { id: string; title: string; body: string } {
  const name = program === "moss" ? "MOSS" : "MOSS Code";
  return { id: "older-window-open", title: name, body: `Another ${name} window is still open with unsaved work.` };
}

export class OlderCopies {
  readonly #asking = new Set<number>();
  readonly #kept = new Set<number>();
  constructor(private readonly d: OlderCopiesDeps) {}

  /** `older` is told to leave for the newer copy on `newerConnId`. Asked once: not again while it answers, and not after it kept itself open. */
  retire(older: { connId: number; program: Program | undefined }, newerConnId: number): void {
    if (this.#asking.has(older.connId) || this.#kept.has(older.connId)) return;
    this.#asking.add(older.connId);
    void this.d.ask(older.connId, "app.quit", { reason: "update" }, OLDER_QUIT_ASK_MS)
      .then((answer) => {
        if ((answer as { kept?: unknown } | null)?.kept !== true) return;
        this.#kept.add(older.connId);
        this.d.log?.(`[moss] an older ${older.program ?? "app"} window kept itself open (unsaved work); the newer copy was told`);
        this.d.tell(newerConnId, olderOpenNotice(older.program));
      })
      .catch(() => { /* gone, or never answered: nothing more to do */ })
      .finally(() => { this.#asking.delete(older.connId); });
  }

  /** A connection closed: nothing more is remembered about it. */
  closed(connId: number): void {
    this.#asking.delete(connId);
    this.#kept.delete(connId);
  }
}
