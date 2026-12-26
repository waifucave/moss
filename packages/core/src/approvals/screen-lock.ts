// A bot or an agent that needs an app or the screen here while the screen is locked. The act is refused in one plain line, the conversation shows that it
// waits, and it hears once when the person has unlocked the screen (screen/display.ts looks). Not a routine's own run, which nobody reads by then.
// A conversation of another environment shows and hears it where it is (`AccessThere.word`, app-access-link.ts).
import { APP_ACCESS_OWN_BROWSER } from "@waifucave/moss-protocol";
import type { DisplayState } from "../screen/display";
import type { AccessAsker } from "./app-access";

/** What the act is refused with. `told`: the conversation hears later that the screen is unlocked. */
export const lockedLine = (computer: string, told: boolean): string =>
  `${computer} is locked, and only the person can unlock it. Nothing was done, and none of its apps can be used until then: don't try again, and never ask for their password. Files, commands and MOSS's built-in browser still work. ${
    told ? "Tell the person in one line that you wait for them to unlock it, then do something else or end the turn: a message tells you when it is unlocked." : "Tell the person in one line what you couldn't do."}`;

export const unlockedLine = (computer: string): string => `${computer} is unlocked now. Look at it again and go on where you were.`;

/** Whether a call's code names the screen itself: OpenSky looks at what is in front there before it asks about it, so the display is woken before the call. */
export const namesScreen = (code: unknown): boolean => typeof code === "string" && /\bcua\s*\??\.\s*screen\b/.test(code);

export interface ScreenLockOptions {
  display: { need(session: string): Promise<DisplayState>; waitFor(session: string): void; forget(session: string): void };
  computer(): string;
  tell(session: string, text: string): void;
  /** The conversation waits for the person to unlock this environment, or no longer. */
  waits(session: string, computer: string | undefined): void;
}

export class ScreenLock {
  readonly #o: ScreenLockOptions;
  readonly #who = new Map<string, AccessAsker>();
  constructor(o: ScreenLockOptions) { this.#o = o; }

  /** The display is on for this act when it resolves; the line it is refused with when the screen is locked. `about`: the app's id. The person's own
   *  browser through its extension needs no display. */
  async ready(about: string, who: AccessAsker): Promise<string | undefined> {
    if (about === APP_ACCESS_OWN_BROWSER || await this.#o.display.need(who.session) !== "locked") return undefined;
    const heard = who.quiet !== true && (who.there === undefined || who.there.lock !== undefined);
    if (heard) {
      this.#o.display.waitFor(who.session);
      this.#who.set(who.session, who);
      if (who.there === undefined) this.#o.waits(who.session, this.#o.computer());
      else who.there.lock!(true);
    }
    return lockedLine(this.#o.computer(), heard);
  }

  /** `really`: the person unlocked it; else nobody looks any more. */
  unlocked(session: string, really: boolean): void {
    const who = this.#who.get(session);
    if (who === undefined) return;
    this.#who.delete(session);
    if (who.there !== undefined) { who.there.lock!(false, really); return; }
    this.#o.waits(session, undefined);
    if (really) this.#o.tell(session, unlockedLine(this.#o.computer()));
  }

  sessionEnded(session: string): void {
    if (this.#who.delete(session)) this.#o.display.forget(session);
  }
}
