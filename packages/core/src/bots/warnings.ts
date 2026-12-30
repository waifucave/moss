// WHAT A BOT CAN'T SAY ITSELF, BEHIND THE BELL: that there is no internet, that an allowance or a plan is used up, that its model has ended. Its
// conversation shows each as a card, which the next message takes away; here it stays for as long as it lasts (the owner, 2026-12-27: "they should also be
// in the notifications"). One of each for all the bots, however often it is said, and one that was dismissed doesn't come back while the same thing lasts.
// A coding session keeps its lines and has none here. How long each stays is `sayer` and `ended` below, and nowhere else.
import { createHash } from "node:crypto";
import type { EngineNotice } from "@waifucave/moss-protocol";
import type { EngineNoticeStore } from "../engine-notices/store";

/** `title`: its few words; `said`: the sentence under them. `of`: what tells one from another of its kind (a provider, a plan's window, a model);
 *  `until`: when it is over by itself; `words`: both again as they are at another time ("until tomorrow at 09:00" is "until 09:00" after midnight). */
export interface BotWarning { warning: NonNullable<EngineNotice["warning"]>; title: string; said: string; of?: string; until?: number; words?: () => { title: string; said: string } }
export type SayWarning = (w: BotWarning) => void;

const kindOf = (w: Pick<BotWarning, "warning" | "of">): string =>
  `warning.${w.warning}${w.warning === "model_ended" ? `.${createHash("sha256").update(w.of ?? "").digest("hex").slice(0, 12)}` : ""}`;
const NO_INTERNET = kindOf({ warning: "waiting_for_internet" }), LOCAL = kindOf({ warning: "local_model" }), ALLOWANCE = kindOf({ warning: "waiting_for_allowance" });
/** A computer that slept notices a time that passed at most this late. */
const LOOK_MS = 10 * 60_000;

export interface BotWarningsDeps {
  notices: EngineNoticeStore;
  /** Calls `fn` once, when the connection is back. */
  whenBack(fn: () => void): void;
  /** Whether there is no connection now. */
  noInternet(): Promise<boolean>;
  now?(): number;
}

export class BotWarnings {
  readonly #d: BotWarningsDeps;
  #watched = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The ones whose words follow the time, by kind. */
  readonly #timed = new Map<string, BotWarning>();

  constructor(d: BotWarningsDeps) { this.#d = d; }

  /** What the engine before this one left: a connection that is back, an allowance that is new. */
  async start(): Promise<void> {
    this.look();
    if (!this.#d.notices.stands(NO_INTERNET) && !this.#d.notices.stands(LOCAL)) return;
    if (await this.#d.noInternet()) this.#watch(); else this.#back();
  }

  readonly say: SayWarning = (w) => {
    const { warning } = w;
    this.#stand(w, w);
    if (w.words !== undefined) this.#timed.set(kindOf(w), w); else this.#timed.delete(kindOf(w));
    // Once the local model answers, nothing waits for the connection.
    if (warning === "local_model") this.#d.notices.drop(NO_INTERNET);
    if (warning === "waiting_for_internet" || warning === "local_model") this.#watch();
    this.look();
  };

  /** The account changed, or the provider was turned on or off. */
  forget(provider: string): void { if (this.#d.notices.stands(ALLOWANCE)?.of === provider) this.#d.notices.ended(ALLOWANCE); }

  close(): void { clearTimeout(this.#timer); this.#timer = undefined; }

  #stand(w: BotWarning, { title, said }: { title: string; said: string }): void {
    this.#d.notices.stand({ kind: kindOf(w), text: title, said, warning: w.warning }, { of: w.of ?? "", ...(w.until === undefined ? {} : { until: w.until }) });
  }

  #watch(): void {
    if (this.#watched) return;
    this.#watched = true;
    this.#d.whenBack(() => { this.#watched = false; this.#back(); });
  }

  #back(): void { for (const kind of [NO_INTERNET, LOCAL]) this.#d.notices.ended(kind); }

  /** Ends what is over and says the rest as it is now; it looks again by itself. */
  look(): void {
    this.close();
    const next = this.#d.notices.endPassed(this.#d.now?.() ?? Date.now());
    for (const [kind, w] of this.#timed) {
      if (this.#d.notices.stands(kind)?.of === (w.of ?? "")) this.#stand(w, w.words!()); else this.#timed.delete(kind);
    }
    if (next === undefined) return;
    this.#timer = setTimeout(() => this.look(), Math.min(Math.max(next - (this.#d.now?.() ?? Date.now()), 1_000), LOOK_MS));
    (this.#timer as { unref?: () => void }).unref?.();
  }
}
