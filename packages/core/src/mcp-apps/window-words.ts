// Which of the person's messages were written in a place where a tool's page (MCP Apps) can be drawn and pressed: a window of MOSS Code, a phone that
// says it shows pages, or MOSS's window. The last draws the pages a bot sends and no others, so it counts for a bot's conversation alone.
//
// A server that is told a page can be shown may do less and leave the rest to the page: GitHub's own hands back a form in place of the
// issue. So it is told only while somebody sits in front of such a place: in a turn the person began there, and that nothing else joined.
// A routine, another session's message, the command line, a message this engine doesn't know the way of: no, and the work is done
// as it always was.
//
// By the message's own id, in memory: one that waited across a restart is not known, which is a no. A message carried to another of the
// person's environments says it there again (`KeptAct.window`, `pages`).
import type { Caller } from "@waifucave/moss-protocol";
import { isPhoneCaller } from "../rpc/phone-door";
import type { TurnInput } from "../contracts/session-host";

const KEPT = 2_000;

/** MOSS Code's window, a phone, or MOSS's window. */
export type Place = "window" | "phone" | "moss";

/** Where a call came from, of those; undefined: from none that shows a page. */
export const pagePlaceOf = (c: { caller: Caller; window?: true | undefined; pages?: true | undefined }): Place | undefined =>
  c.window === true ? "window" : c.pages !== true ? undefined : isPhoneCaller(c.caller) ? "phone" : "moss";

export class WindowWords {
  readonly #ids = new Map<string, Place>();

  /** The message `clientMessageId` came from a place that can show a page. */
  heard(clientMessageId: string, where: Place = "window"): void {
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

  /** Whether a turn, or what joins one, is the person's own words from a place that shows this conversation's pages (`bot`: a bot's own). One another of
   *  their environments passed on counts too, signed or not: that environment's engine heard it and says so with it, and it decides only whether a page
   *  may stand for the work. */
  from(input: TurnInput, bot = false): boolean {
    const where = input.from === "user" ? this.#ids.get(input.clientMessageId) : undefined;
    return where !== undefined && (bot || where !== "moss");
  }
}

/** This engine's one record of them. */
export const windowWords = new WindowWords();
