// What goes with a card's answer in MOSS Code's conversation: the key that allows it, the note the person adds, and the step to the session's next
// higher level. None of it answers a card: the answer is the sealed button's own (sealed-pages.ts), pressed by the person.
import { stepWords } from "./card-summary";
import { LEVELS, type Level } from "@waifucave/moss-protocol";
import { LEVEL_WORDS } from "@waifucave/moss-plugin-sdk/level-words";

/** How long after the key went down the window may ask for it: the same press, not a later moment. */
export const KEY_MS = 1_000;
/** The longest note. */
export const NOTE_MAX = 4_000;

/** Whether a key press is the one that allows a card: Command with Return on a Mac, Ctrl with Return elsewhere, nothing else held, not a repeat. */
export function isCardKey(input: { key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean; isAutoRepeat?: boolean }, mac: boolean): boolean {
  return input.key === "Enter" && !input.alt && !input.shift && input.isAutoRepeat !== true && (mac ? input.meta && !input.control : input.control && !input.meta);
}

/** The presses of that key the main process saw itself, by window and by the frame each came to: one press, one card. */
export class CardKeys {
  readonly #down = new Map<number, { frame: string; at: number }>();
  constructor(private readonly now: () => number = Date.now) {}
  saw(windowId: number, frame: string): void { this.#down.set(windowId, { frame, at: this.now() }); }
  take(windowId: number, frame: string): boolean {
    const d = this.#down.get(windowId);
    if (d === undefined || d.frame !== frame || this.now() - d.at > KEY_MS) return false;
    this.#down.delete(windowId);
    return true;
  }
}

/** What the person wrote to go with their answer, by card, until they answer it. */
export class CardNotes {
  readonly #notes = new Map<string, string>();
  set(card: string, text: string): void {
    const t = text.trim().slice(0, NOTE_MAX);
    if (t === "") this.#notes.delete(card);
    else this.#notes.set(card, t);
    if (this.#notes.size > 50) this.#notes.delete(this.#notes.keys().next().value!);
  }
  get(card: string): string | undefined { return this.#notes.get(card); }
  drop(card: string): void { this.#notes.delete(card); }
}

/** What the agent said a command is for, from its newest call of that very command; undefined where it said nothing or no call has the command as the
 *  card shows it. */
export function stepOf(command: string, events: readonly { type?: string; argsJson?: string }[]): string | undefined {
  for (const e of [...events].reverse()) {
    if (e.type !== "tool_call" || e.argsJson === undefined) continue;
    let args: unknown;
    try { args = JSON.parse(e.argsJson); } catch { continue; }
    if (args !== null && typeof args === "object" && (args as { command?: unknown }).command === command) return stepWords((args as { description?: unknown }).description);
  }
  return undefined;
}

export interface NextLevel { level: Level; label: string; says: string }

/** What the next higher level does, in a line. */
const DOES: Partial<Record<Level, string>> = {
  "ask-risky": "It asks only before risky actions.",
  "accept-edits": "It edits files without asking, and asks before other risky actions.",
  automatic: "It doesn't ask any more in this session.",
};

/** The level above `now`, as a menu names it; none above the highest, and none out of read-only (a card there allows nothing by itself). */
export function nextLevel(now: string | undefined): NextLevel | undefined {
  const at = (LEVELS as readonly string[]).indexOf(now ?? "");
  const level = at < 1 ? undefined : LEVELS[at + 1];
  const says = level === undefined ? undefined : DOES[level];
  return level === undefined || says === undefined ? undefined : { level, label: `Allow and switch to ${LEVEL_WORDS[level]!.short}`, says };
}
