// Which of the person's messages were written in a window of MOSS Code: the one place a tool's page (MCP Apps) can be drawn and pressed.
//
// A server that is told a page can be shown may do less and leave the rest to the page: GitHub's own hands back a form in place of the
// issue. So it is told only while somebody sits in front of that window: in a turn the person began there, and that nothing else joined.
// A routine, another session's message, a phone, the command line, a message this engine doesn't know the way of: no, and the work is done
// as it always was.
//
// By the message's own id, in memory: one that waited across a restart is not known, which is a no. A message carried to another of the
// person's environments says it there again (`KeptAct.window`).
import type { TurnInput } from "../contracts/session-host";

const KEPT = 2_000;

export class WindowWords {
  /** By message: whether it was a window of MOSS Code, or another place that shows pages (MOSS's window, a phone). */
  readonly #ids = new Map<string, "window" | "pages">();

  /** The message `clientMessageId` came from a place that can show a page. */
  heard(clientMessageId: string, where: "window" | "pages" = "window"): void {
    this.#ids.delete(clientMessageId);
    this.#ids.set(clientMessageId, where);
    while (this.#ids.size > KEPT) this.#ids.delete(this.#ids.keys().next().value!);
  }

  /** How it says so to another environment. One that is older knows MOSS Code's window alone, and would hand a phone a page the phone can't open there:
   *  it reads past `pages`, and the work is done as it always was. */
  carried(clientMessageId: string): { window?: true; pages?: true } {
    const where = this.#ids.get(clientMessageId);
    return where === undefined ? {} : where === "window" ? { window: true } : { pages: true };
  }

  has(clientMessageId: string): boolean { return this.#ids.has(clientMessageId); }

  /** Whether a turn, or what joins one, is the person's own words from there. One another of their environments passed on counts too, signed or not: that
   *  environment's engine heard it in its window and says so with it (`KeptAct.window`), and it decides only whether a page may stand for the work. */
  from(input: TurnInput): boolean { return input.from === "user" && this.has(input.clientMessageId); }
}

/** This engine's one record of them. */
export const windowWords = new WindowWords();
