// One key for a new session, wherever the person is on this environment (Settings, Appearance: `newSessionKey`). The program that shows
// the menu bar icon holds it, MOSS Code or its host. A key another program has is left to it: nothing is taken, Settings says so, and it
// is asked for again now and then, for when that program ends. A Mac gives one key to every program that asks and tells none of them,
// so there it is off until the person picks a letter.
import type { UiSettings } from "@waifucave/moss-protocol";

const AGAIN_MS = 30_000;

export function systemKey(choice: UiSettings["newSessionKey"], platform: NodeJS.Platform): string | undefined {
  if (platform === "darwin") return choice === undefined || choice === "off" ? undefined : `Command+Option+Shift+${choice}`;
  return choice === "off" ? undefined : `Control+Alt+Shift+${choice ?? "N"}`;
}

export class SystemKey {
  #wanted: string | undefined;
  #held: string | undefined;
  #again: ReturnType<typeof setInterval> | undefined;
  #said: boolean | undefined;

  constructor(private readonly o: { register(key: string, press: () => void): boolean; unregister(key: string): void; press(): void; /** Whether another program has the wanted key. */ taken?(taken: boolean): void }) {}

  set(key: string | undefined): void {
    if (key === this.#wanted) return;
    this.close();
    this.#wanted = key;
    if (key === undefined) this.#say(false);
    this.#take();
    if (key !== undefined && this.#held === undefined) { this.#again = setInterval(() => this.#take(), AGAIN_MS); this.#again.unref?.(); }
  }

  #take(): void {
    if (this.#wanted === undefined || this.#held !== undefined) return;
    try { if (this.o.register(this.#wanted, this.o.press)) this.#held = this.#wanted; } catch { /* a key this system doesn't know */ }
    if (this.#held !== undefined) clearInterval(this.#again);
    this.#say(this.#held === undefined);
  }

  #say(taken: boolean): void {
    if (this.#said === taken) return;
    this.#said = taken;
    this.o.taken?.(taken);
  }

  /** What was said last, for an engine that wasn't there to hear it. */
  get isTaken(): boolean | undefined { return this.#said; }

  close(): void {
    clearInterval(this.#again);
    if (this.#held !== undefined) this.o.unregister(this.#held);
    this.#held = this.#wanted = undefined;
  }
}
