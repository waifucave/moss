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
  readonly #ids = new Set<string>();

  /** The message `clientMessageId` came from a window of MOSS Code. */
  heard(clientMessageId: string): void {
    this.#ids.delete(clientMessageId);
    this.#ids.add(clientMessageId);
    while (this.#ids.size > KEPT) this.#ids.delete(this.#ids.values().next().value!);
  }

  has(clientMessageId: string): boolean { return this.#ids.has(clientMessageId); }

  /** Whether a turn, or what joins one, is the person's own words from there. One another of their environments passed on counts too, signed or not: that
   *  environment's engine heard it in its window and says so with it (`KeptAct.window`), and it decides only whether a page may stand for the work. */
  from(input: TurnInput): boolean { return input.from === "user" && this.has(input.clientMessageId); }
}

/** This engine's one record of them. */
export const windowWords = new WindowWords();
