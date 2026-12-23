// One key for a new session, wherever the person is on this environment (Settings, Appearance: `newSessionKey`). The program that shows
// the menu bar icon holds it, MOSS Code or its host. A key another program has is left to it: nothing is taken, Settings says so, and it
// is asked for again now and then, for when that program ends.
import { createRequire } from "node:module";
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

/** The Mac's word on a key another program has (`keyTaken` in native/input/macos/screen.mm); elsewhere asking for the key says it. */
export function takenOnMac(path: string, platform: NodeJS.Platform = process.platform): ((key: string) => boolean) | undefined {
  if (platform !== "darwin") return undefined;
  try {
    const m = createRequire(import.meta.url)(path) as { keyTaken?: (letter: number) => unknown };
    return typeof m.keyTaken === "function" ? (key) => m.keyTaken!(key.charCodeAt(key.length - 1)) === 1 : undefined;
  } catch { return undefined; }
}
