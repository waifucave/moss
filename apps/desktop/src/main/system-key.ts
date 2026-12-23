// One key for a new session, wherever the person is on this environment (Settings, Appearance: `newSessionKey`). The program that shows
// the menu bar icon holds it; MOSS Code and its host both ask, and the one that didn't get it asks again now and then, for when the other ends.
import type { UiSettings } from "@waifucave/moss-protocol";

const AGAIN_MS = 30_000;

export function systemKey(choice: UiSettings["newSessionKey"], platform: NodeJS.Platform): string | undefined {
  if (choice === "off") return undefined;
  return `${platform === "darwin" ? "Command+Option+Shift" : "Control+Alt+Shift"}+${choice ?? "N"}`;
}

export class SystemKey {
  #wanted: string | undefined;
  #held: string | undefined;
  #again: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly o: { register(key: string, press: () => void): boolean; unregister(key: string): void; press(): void }) {}

  set(key: string | undefined): void {
    if (key === this.#wanted) return;
    this.close();
    this.#wanted = key;
    this.#take();
    if (key !== undefined && this.#held === undefined) { this.#again = setInterval(() => this.#take(), AGAIN_MS); this.#again.unref?.(); }
  }

  #take(): void {
    if (this.#wanted === undefined || this.#held !== undefined) return;
    try { if (this.o.register(this.#wanted, this.o.press)) this.#held = this.#wanted; } catch { /* a key this system doesn't know */ }
    if (this.#held !== undefined) clearInterval(this.#again);
  }

  close(): void {
    clearInterval(this.#again);
    if (this.#held !== undefined) this.o.unregister(this.#held);
    this.#held = this.#wanted = undefined;
  }
}
