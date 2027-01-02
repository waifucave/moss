// NO INTERNET: what a turn does whose own model can't be reached because this computer has no connection (the owner, 2026-12-22: ask, "allow/wait",
// or decided once in Settings). One per engine, so he is asked once, whatever number of bots wait:
//
//   * **Ask** (the default): one card, "No internet. Use the local model instead?", in the chat that asked; it follows him to the chat he writes in
//     next. Allow and Wait both count for the whole time without a connection, for every chat on this computer, a restart of the engine included.
//   * **Always**: the local model answers, and the chat says so. **Never**: as Wait, unasked.
//   * **Waiting** is done by the session host, not by a running turn: the turn ends `held`, its message goes back in line, and the session's start gate
//     (`mayStart`) stays shut until the connection is back or the local model may answer. A restart finds the message in line as it left it.
//   * **Without the local model** (turned off, not in this build, too little memory) there is nothing to ask: the message waits just the same.
//   * **The connection back** closes the card, forgets the answer and lets everything go on, on the person's own model.
//
// It looks for the connection only while something waits for it or an answer stands (`link.ts` says how).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../sessions/atomic-file";
import { needsInternet, onAnyNetwork, noConnectionTo, type LinkDeps } from "./link";

export const WHEN_OFFLINE = ["ask", "always", "never"] as const;
export type WhenOffline = (typeof WHEN_OFFLINE)[number];
/** What a routine does then: it is skipped, and its bot told once the connection is back (`routines/not-run.ts`), or it runs on the local model. */
export const ROUTINES_OFFLINE = ["skip", "local"] as const;
export type RoutineOffline = (typeof ROUTINES_OFFLINE)[number];

/** The record that says a message waits for the connection (`continuity_warning`'s `warning`). */
export const WAITING_NOTE = "waiting_for_internet";
export const WAITING_TEXT = "No internet. This is sent when the connection is back.";

const LOOK_MS = 5_000;

export interface OfflineDeps {
  home: string;
  setting(): WhenOffline;
  /** Whether the local model can answer now: without it nothing is asked. */
  canAnswer(): boolean;
  /** Shows the card in a session's chat; `answered`: true for Allow, false for Wait, undefined when it ended otherwise. */
  ask(session: string, answered: (allow: boolean | undefined) => void): string | undefined;
  withdraw(card: string): void;
  /** Starts what waits in every session whose gate is open now. */
  resume(): void;
  /** Whether a held session still has something to run. */
  stillWaits(session: string): boolean;
  /** Whether a message of his is in line there, behind what the session is held by. */
  heWaits?(session: string): boolean;
  /** Whether a routine's turns go on the local model now. */
  routines?(): boolean;
  link?: LinkDeps;
  /** A test's: how often the connection is looked for. */
  lookMs?: number;
  log?(line: string): void;
}

interface Outage {
  endpoint: string | undefined;
  answer?: "local" | "wait";
  card?: { id: string; session: string };
  /** A dismissed card stays dismissed until the choice or the model's availability changes. */
  offered?: true;
  timer: ReturnType<typeof setInterval>;
}

export class Offline {
  readonly #d: OfflineDeps;
  #outage: Outage | undefined;
  /** The sessions whose message waits, and where each one's model is reached now (the person may pick another meanwhile). */
  readonly #held = new Map<string, { endpoint: () => string | undefined; /** A routine's turn: what he decided for his chats says nothing of it. */ routine?: true }>();
  readonly #whenBack = new Set<() => void>();
  #looking: Promise<void> | undefined;
  #closed = false;

  constructor(d: OfflineDeps) { this.#d = d; }

  /** Whether it is known without asking anyone: no network at all, or an outage that hasn't ended. */
  likely(): boolean { return this.#outage !== undefined || !onAnyNetwork(this.#d.link?.interfaces?.()); }

  /** Whether there is no way out to a model's provider now. */
  none(endpoint: string | undefined): Promise<boolean> { return noConnectionTo(endpoint, this.#d.link); }

  /** A turn found no connection: whether the local model answers it, or it waits. `asks`: the person wrote it here, so the card goes where he is. */
  decide(o: { session: string; endpoint: () => string | undefined; asks: boolean }): "local" | "wait" {
    const at = this.#begin(o.endpoint());
    if (this.#allowed(at)) return "local";
    this.#held.set(o.session, { endpoint: o.endpoint });
    if (this.#d.canAnswer() && this.#d.setting() === "ask" && at.answer === undefined && (at.card === undefined || (o.asks && at.card.session !== o.session))) this.#ask(at, o.session);
    return "wait";
  }

  /** A turn that asks nobody (a routine's, or his bot's on its report): it waits for the connection. With a message of his behind it, what he decided goes
   *  for both, or he is asked: `his` then says that they wait. */
  hold(session: string, endpoint: () => string | undefined): "local" | "wait" | "his" {
    if (this.#d.heWaits?.(session) === true) return this.decide({ session, endpoint, asks: true }) === "local" ? "local" : "his";
    this.#begin(endpoint());
    this.#held.set(session, { endpoint, routine: true });
    return "wait";
  }

  /** The host's start gate. */
  mayStart(session: string): boolean { return !this.#held.has(session); }

  /** The person writes in a chat that waits: what his message is told, that it waits too. Where only a routine's turn waits there and the local model may
   *  answer him, or he can be asked, that turn is let go first, and is answered or says that it waits as his own do. */
  waits(session: string): { warning: string; text: string } | undefined {
    const held = this.#held.get(session), at = this.#outage;
    if (held === undefined) return undefined;
    if (held.routine === true && at !== undefined && (this.#allowed(at) || (this.#d.canAnswer() && this.#d.setting() === "ask" && at.answer === undefined))) {
      this.#held.delete(session);
      return undefined;
    }
    return { warning: WAITING_NOTE, text: WAITING_TEXT };
  }

  /** He presses Send now on a message that waits, or writes another: the connection is looked for at once. (While there is none
   *  the message waits on, as its conversation says.) */
  async tryNow(session: string): Promise<void> { if (this.#held.has(session)) await this.look(); }

  /** Calls `fn` once, when the connection is back. */
  whenBack(endpoint: string | undefined, fn: () => void): void {
    this.#begin(endpoint);
    this.#whenBack.add(fn);
  }

  close(): void {
    this.#closed = true;
    if (this.#outage !== undefined) clearInterval(this.#outage.timer);
  }

  #allowed(at: Outage): boolean {
    const now = this.#d.setting();
    return this.#d.canAnswer() && (now === "always" || (now === "ask" && at.answer === "local"));
  }

  #begin(endpoint: string | undefined): Outage {
    if (this.#outage !== undefined) return this.#outage;
    const answer = this.#kept();
    const timer = setInterval(() => void this.look(), this.#d.lookMs ?? LOOK_MS);
    timer.unref?.();
    this.#d.log?.("no internet: the person's own models can't be reached");
    return (this.#outage = { endpoint, timer, ...(answer === undefined ? {} : { answer }) });
  }

  #ask(at: Outage, session: string): void {
    const old = at.card;
    delete at.card;
    if (old !== undefined) this.#d.withdraw(old.id);
    let id: string | undefined;
    id = this.#d.ask(session, (allow) => {
      if (this.#outage !== at || at.card?.id !== id) return;
      delete at.card;
      if (allow === undefined) return;
      at.answer = allow ? "local" : "wait";
      try { writeJsonAtomic(this.#file(), { answer: at.answer }); } catch { /* asked again after a restart */ }
      if (allow) this.#release();
    });
    if (id !== undefined) { at.card = { id, session }; at.offered = true; }
  }

  /** Lets go what waits: his own messages, or `all`, a routine's turns too. */
  #release(all = false): void {
    for (const [s, h] of [...this.#held]) if (all || this.#his(s, h)) this.#held.delete(s);
    this.#d.resume();
  }

  /** Whether a message of his waits there, not only a routine's turn. */
  #his(session: string, h: { routine?: true }): boolean { return h.routine !== true || this.#d.heWaits?.(session) === true; }
  #heWaits(): boolean { return [...this.#held].some(([s, h]) => this.#his(s, h)); }

  /** One look: is the connection back, does anything still wait, has the setting changed? */
  look(): Promise<void> {
    return (this.#looking ??= this.#lookOnce().finally(() => { this.#looking = undefined; }));
  }

  async #lookOnce(): Promise<void> {
    const at = this.#outage;
    if (at === undefined || this.#closed) return;
    if (!(await this.none(at.endpoint))) {
      if (this.#outage !== at || this.#closed) return;
      this.#d.log?.("the internet is back");
      clearInterval(at.timer);
      this.#outage = undefined;
      rmSync(this.#file(), { force: true });
      if (at.card !== undefined) this.#d.withdraw(at.card.id);
      const back = [...this.#whenBack];
      this.#whenBack.clear();
      this.#release(true);
      for (const fn of back) fn();
      return;
    }
    let gone = false;
    const routines = this.#d.canAnswer() && this.#d.routines?.() === true;
    for (const [s, h] of [...this.#held]) if (!this.#d.stillWaits(s) || !needsInternet(h.endpoint()) || (h.routine === true && routines)) { this.#held.delete(s); gone = true; }
    const setting = this.#d.setting();
    if (at.card !== undefined && (setting !== "ask" || !this.#d.canAnswer() || !this.#heWaits())) { const { id } = at.card; delete at.card; this.#d.withdraw(id); }
    if (setting !== "ask" || !this.#d.canAnswer()) delete at.offered;
    else if (!at.offered && at.card === undefined && at.answer === undefined) {
      // A message held before the model became available hasn't had its question yet.
      const waiting = [...this.#held].findLast(([id, h]) => this.#his(id, h));
      if (waiting) this.#ask(at, waiting[0]);
    }
    if (this.#allowed(at) && this.#heWaits()) this.#release();
    else if (gone) this.#d.resume();
  }

  #file(): string { return join(this.#d.home, "run", "no-internet.json"); }

  /** The answer given before the engine started again, in the same time without a connection. */
  #kept(): Outage["answer"] {
    try {
      const { answer } = JSON.parse(readFileSync(this.#file(), "utf8")) as { answer?: unknown };
      return answer === "local" || answer === "wait" ? answer : undefined;
    } catch { return undefined; }
  }

  /** At the engine's start: an answer kept from before counts only if there is still no connection. */
  async start(endpoint: string | undefined): Promise<void> {
    if (this.#kept() === undefined) return;
    if (await this.none(endpoint)) this.#begin(endpoint);
    else rmSync(this.#file(), { force: true });
  }
}
