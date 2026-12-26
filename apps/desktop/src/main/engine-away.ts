// The engine went while the app was open (it crashed, or was started anew). A window goes on showing what it had, and nothing it followed is alive
// any more: that is said over it once it lasts (a new start takes a moment), and once an engine answers again the windows are drawn anew.
import type { PairState } from "./pair/pair";

/** A shorter time away is nobody's business. */
export const AWAY_SAID_MS = 2_000;

export class EngineAway {
  /** An engine answered before; the time without one is worth a word only then (the first start has its own page). */
  #had = false;
  #lost = false;
  #away = false;
  #stop: (() => void) | undefined;

  constructor(private readonly o: { later(fn: () => void, ms: number): () => void; changed(): void; }) {}

  /** The engine has been away long enough to say so. */
  get away(): boolean { return this.#away; }

  said(kind: PairState["kind"]): void {
    if (kind === "connected") {
      this.#stop?.();
      this.#stop = undefined;
      this.#had = true;
      this.#away = false;
      return;
    }
    // The app is on its way out: nothing to say.
    if (kind === "quitting" || kind === "stopped") { this.#stop?.(); this.#stop = undefined; this.#had = false; this.#lost = false; return; }
    if (!this.#had) return;
    this.#lost = true;
    this.#stop ??= this.o.later(() => { this.#away = true; this.o.changed(); }, AWAY_SAID_MS);
  }

  /** Whether the connection there is now came after one was lost; asked once. */
  takeBack(): boolean {
    const was = this.#lost;
    this.#lost = false;
    return was;
  }
}
