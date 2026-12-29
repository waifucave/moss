// The sessions an agent or a bot asked to hear of: with `Sessions`, watch, and with `SendMessage`'s `notifyWhenIdle` (`sessions/send-message.ts`).
// When one of them has done what it is at, whoever began it, the asking session gets one message, and that ends it. The session's view says it
// (`sessionMotion`), here or on the environment that keeps it, so that one is asked nothing and an older MOSS there will do. Kept with the asking
// session, so a restart and a move lose none: what ended meanwhile is said then.
//
// (A session an agent started tells its starter by itself, `reportsTurns`: this is for the others.)
//
// **A notice (`notifyWhenIdle`) always comes** (the owner, 2026-12-27: nothing may leave a session hanging for ever). Beside the end of the work it
// says, once and then it is over, that the session
// * was stopped, failed, or is gone (deleted, archived with its bot);
// * waits for the person (a question or a card open for `PERSON_MS`): most are answered at once and are no news;
// * is on an environment that has been off for `OFF_MS`;
// * hasn't begun on what waits for it after `HELD_MS` (paused, its program missing), or never showed that it took the message.
// It counts from the turn that takes the message it was asked with, and carries a depth of its own (`exchange-depth.ts`): it is one message further
// than the one it answers.
import type { TellsMissing } from "./missing";
import { sessionMotion, type SessionView } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import type { Unsubscribe } from "../contracts/common";
import type { DeliveredInput, TurnEnd } from "../contracts/session-host";
import { sessionFileStem } from "./ids";

export const HEARD_MAX = 20;
/** How long a question or a card stands open before it is told; the same minute after which a bot hears that its agent waits for the person. */
export const PERSON_MS = 60_000;
export const OFF_MS = 10 * 60_000;
export const HELD_MS = 10 * 60_000;
/** A session of another environment rests between two turns for a moment, and its view says no more: it is done once it has rested this long. */
export const SETTLES_MS = 3_000;
/** How often one that is asked about is looked at where no change of its view would say it (its environment went off, it was put away). */
const LOOK_MS = 60_000;
/** The label the conversation shows the notice under. */
export const NOTICE_LABEL = "A session you wrote to";

/** A notice asked for: of which session, when, and how far the exchange is when it comes. */
export interface IdleNotice {
  session: string; at: number; depth: number;
  /** It counts from the turn that takes a message sent then: when that session's view had last changed by then, by its own environment's clock. */
  seen?: number;
  /** That session tells the asking one by itself what comes of it (its report): the notice only stands by for what no report says. */
  reports?: true;
}

export const isIdleNotice = (v: unknown): v is IdleNotice => {
  const n = v as Partial<IdleNotice> | null;
  return typeof n === "object" && n !== null && typeof n.session === "string" && n.session.length > 0 && n.session.length <= 200 && Number.isFinite(n.at) && Number.isInteger(n.depth) && n.depth! >= 0 && (n.seen === undefined || Number.isFinite(n.seen)) && (n.reports === undefined || n.reports === true);
};

export interface SessionWatchesHost extends TellsMissing {
  list(): readonly SessionView[];
  get(id: string): SessionView | undefined;
  watch(fn: (view: SessionView) => void): Unsubscribe;
  keptHere(id: string): boolean;
  watchedSessions(id: string): readonly string[];
  /** `notices`: which of them are asked for with `SendMessage`; left out, those of `sessions` that were stay. */
  setWatchedSessions(id: string, sessions: readonly string[], notices?: readonly IdleNotice[]): void;
  idleNotices?(id: string): readonly IdleNotice[];
  /** How many inputs wait for its next turn. */
  waiting?(id: string): number;
  /** Whether its turns run here: its view is as it is now. */
  runsNowHere?(id: string): boolean;
  /** How its last turn ended, as far as its record here says. */
  lastEnd?(id: string): TurnEnd | undefined;
  stopReasonOf?(id: string): string | undefined;
  deliver(id: string, input: DeliveredInput): Promise<unknown>;
}

/** What `SendMessage` asks of it (`sessions/send-message.ts`). */
export interface IdleNotices {
  /** Whether one more can be asked for. */
  room(asking: string, session: string): boolean;
  /** Whether that session has nothing to do now. */
  atRest(session: string): boolean;
  /** The environment it runs on, while that can't be reached. */
  offAt(session: string): string | undefined;
  /** Before a message goes: the notice about the turn that takes it. `sent`: it went; `reports`: what comes of it is reported to `asking` anyway, so
   *  the notice says only what no report does. `drop`: none after all. */
  expect(asking: string, session: string, o: { depth: number }): { sent(reports?: boolean): void; drop(): void };
  /** About what it is at now. False: it is at rest. */
  ask(asking: string, session: string, o: { depth: number; reports?: boolean }): boolean;
}

/** It is at something: a turn, or what will wake it. */
export const atWork = (v: SessionView): boolean => { const m = sessionMotion(v); return m === "running" || m === "waiting" || (v.queued ?? 0) > 0; };

const why = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const minutes = (ms: number): string => `${Math.round(ms / 60_000)} minutes`;
type Told = { how: string; status: "completed" | "failed" | "stopped" | "event" };

export class SessionWatches implements IdleNotices {
  /** Who asked, by the session asked about: a view changes far more often than one is asked for. */
  readonly #by = new Map<string, Set<string>>();
  readonly #telling = new Set<string>();
  /** How far the exchange is when a watched session's end is told, by asker and session. As the depths themselves, not kept over a restart. */
  readonly #depths = new Map<string, number>();
  /** Notices whose message is on its way. */
  readonly #sending = new Set<string>();
  /** Since when what may end a notice early has been so, by asker and session. */
  readonly #since = new Map<string, { what: string; at: number }>();
  readonly #off: Unsubscribe;
  #timer: { handle: ReturnType<Clock["setTimeout"]>; at: number } | undefined;
  #closed = false;

  constructor(private readonly o: {
    host: SessionWatchesHost; log?(line: string): void; clock?: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
    /** The other environment a session runs on, by name, while that can't be reached. */
    off?(v: SessionView): string | undefined;
  }) {
    for (const v of o.host.list()) this.#index(v.id);
    // What was kept is looked at soon even where nobody calls `start`.
    if (this.#by.size > 0) this.#again(LOOK_MS);
    this.#off = o.host.watch(({ id }) => {
      // As it stands by now: what was told may have been overtaken (its next turn began as this one ended).
      const v = this.o.host.get(id);
      if (v === undefined) return;
      // (One that came from another environment brings its own.)
      this.#index(v.id);
      if (this.#by.has(v.id)) this.#look(v.id, v);
      // It can be told again (started again, taken out of the archive): what was kept for it meanwhile.
      for (const n of this.#noticesOf(v.id)) if (this.#mayTell(v.id)) this.#lookFor(v.id, n, this.o.host.get(n.session));
    });
  }

  close(): void {
    this.#closed = true;
    this.#off();
    if (this.#timer !== undefined) this.o.clock?.clearTimeout(this.#timer.handle);
    this.#timer = undefined;
  }

  /** What ended while the engine was down. */
  start(): void { for (const id of [...this.#by.keys()]) this.#look(id, this.o.host.get(id)); }

  /** False: that session is at rest already. `depth`: how far the exchange is when it is told (`exchange-depth.ts`). */
  watch(asking: string, session: string, depth?: number): boolean {
    const v = this.o.host.get(session);
    if (v === undefined || !atWork(v)) return false;
    const notices = new Set(this.#noticesOf(asking).map((n) => n.session));
    const plain = [...this.o.host.watchedSessions(asking).filter((s) => s !== session && !notices.has(s)), ...(notices.has(session) ? [] : [session])].slice(-HEARD_MAX);
    this.o.host.setWatchedSessions(asking, [...notices, ...plain]);
    const key = `${asking} ${session}`, notice = this.#noticesOf(asking).find((n) => n.session === session);
    if (notice !== undefined && depth !== undefined && depth > notice.depth) this.#keep(asking, { ...notice, depth });
    else if (notice === undefined && depth !== undefined) this.#depths.set(key, Math.max(depth, this.#depths.get(key) ?? 0));
    this.#index(asking);
    return true;
  }

  unwatch(asking: string, session: string): boolean {
    const had = this.o.host.watchedSessions(asking), rest = had.filter((s) => s !== session);
    this.#since.delete(`${asking} ${session}`);
    this.#depths.delete(`${asking} ${session}`);
    if (rest.length === had.length) return false;
    this.o.host.setWatchedSessions(asking, rest);
    return true;
  }

  // ---- `SendMessage`'s ----

  room(asking: string, session: string): boolean {
    const had = this.#noticesOf(asking);
    return had.length < HEARD_MAX || had.some((n) => n.session === session);
  }

  atRest(session: string): boolean {
    const v = this.o.host.get(session);
    return v === undefined || !this.#busy(v);
  }

  offAt(session: string): string | undefined {
    const v = this.o.host.get(session);
    return v === undefined ? undefined : this.o.off?.(v);
  }

  expect(asking: string, session: string, o: { depth: number }): { sent(reports?: boolean): void; drop(): void } {
    const key = `${asking} ${session}`, before = this.#noticesOf(asking).find((n) => n.session === session), watched = this.o.host.watchedSessions(asking).includes(session);
    this.#sending.add(key);
    this.#keep(asking, { session, at: this.#asked(), depth: o.depth, seen: this.o.host.get(session)?.updatedAt ?? 0 });
    const settle = (): void => { this.#sending.delete(key); if (this.#by.has(session)) this.#look(session, this.o.host.get(session)); };
    return {
      sent: (reports) => {
        const n = reports === true ? this.#noticesOf(asking).find((x) => x.session === session) : undefined;
        if (n !== undefined) this.#keep(asking, { ...n, reports: true });
        settle();
      },
      // What was asked for before stands as it was.
      drop: () => {
        if (before !== undefined) this.#keep(asking, before);
        else if (watched) this.o.host.setWatchedSessions(asking, this.o.host.watchedSessions(asking), this.#noticesOf(asking).filter((n) => n.session !== session));
        else this.unwatch(asking, session);
        settle();
      },
    };
  }

  ask(asking: string, session: string, o: { depth: number; reports?: boolean }): boolean {
    if (this.atRest(session)) return false;
    // (One that still waits for its message's turn goes on waiting for it.)
    const before = this.#noticesOf(asking).find((n) => n.session === session);
    this.#keep(asking, before === undefined ? { session, at: this.#asked(), depth: o.depth, ...(o.reports === true ? { reports: true as const } : {}) } : { ...before, depth: Math.max(before.depth, o.depth) });
    this.#look(session, this.o.host.get(session));
    return true;
  }

  /** The person's engine heard that a message didn't reach `session` after all, and told `asking` so: with nothing else to wait for there, that ends its notice. */
  undelivered(asking: string, session: string): void {
    const n = this.#noticesOf(asking).find((x) => x.session === session);
    if (n?.seen !== undefined && this.o.host.unsure?.(session) !== true && this.atRest(session)) this.unwatch(asking, session);
  }

  // ---- inside ----

  #now(): number { return this.o.clock?.now() ?? Date.now(); }
  /** When one is asked for, never the same twice: its delivery is known by it. */
  #asked(): number { return (this.#lastAsked = Math.max(Math.round(this.#now()), this.#lastAsked + 1)); }
  #lastAsked = 0;
  #noticesOf(asking: string): readonly IdleNotice[] { return this.o.host.idleNotices?.(asking) ?? []; }
  #here(id: string): boolean { return this.o.host.runsNowHere?.(id) ?? true; }

  #keep(asking: string, n: IdleNotice): void {
    this.#since.delete(`${asking} ${n.session}`);
    this.o.host.setWatchedSessions(asking, [...this.o.host.watchedSessions(asking).filter((s) => s !== n.session), n.session], [...this.#noticesOf(asking).filter((x) => x.session !== n.session), n]);
    this.#index(asking);
  }

  #busy(v: SessionView): boolean { return atWork(v) || (this.o.host.waiting?.(v.id) ?? 0) > 0; }

  /** Whether the asking session can be told now: it is kept here (a bot's conversation goes where its bot runs, by `deliver`), open and not put away. */
  #mayTell(asking: string): boolean {
    const v = this.o.host.get(asking);
    return v !== undefined && v.archived !== true && v.status !== "stopped" && v.status !== "failed" && (v.kind === "bot" || this.o.host.keptHere(asking));
  }

  #index(asking: string): void {
    for (const s of this.o.host.watchedSessions(asking)) this.#by.set(s, (this.#by.get(s) ?? new Set()).add(asking));
  }

  #look(session: string, v: SessionView | undefined): void {
    for (const asking of [...(this.#by.get(session) ?? [])]) {
      if (!this.o.host.watchedSessions(asking).includes(session)) { this.#gone(session, asking); continue; }
      const notice = this.#noticesOf(asking).find((n) => n.session === session);
      if (notice !== undefined) { if (this.#mayTell(asking)) this.#lookFor(asking, notice, v); continue; }
      if (v !== undefined && !atWork(v) && this.o.host.keptHere(asking) && this.o.host.get(asking)?.archived !== true) void this.#tell(asking, v);
    }
  }

  /** One notice, against how its session stands: told now, or looked at again when that may have changed. */
  #lookFor(asking: string, n: IdleNotice, v: SessionView | undefined): void {
    const key = `${asking} ${n.session}`;
    if (this.#closed || this.#sending.has(key) || this.#telling.has(key)) return;
    /** Its end is in its report. */
    const reported = (): void => { this.unwatch(asking, n.session); this.#gone(n.session, asking); };
    /** Tells it once it has been so for `ms`. `end`: it is the end of its work, which a report says. */
    const once = (what: string, ms: number, told: () => Told, end?: true): void => {
      const was = this.#since.get(key), at = was?.what === what ? was.at : this.#now(), left = at + ms - this.#now();
      if (was?.what !== what) this.#since.set(key, { what, at });
      if (left <= 0 || this.o.clock === undefined) void (end === true && n.reports === true ? reported() : this.#notice(asking, n, v, told()));
      else this.#again(Math.min(left, LOOK_MS));
    };
    const unknown = (): Told => ({ how: "has nothing left to do as far as is known here; it never showed that it took your message", status: "event" });
    // (Here, but it can't be read now: looked at again.)
    if (v === undefined && this.o.host.unsure?.(n.session) === true) return this.#again(LOOK_MS);
    // (A bot's conversation may not be listed here yet when it is written to.)
    if (v === undefined) return n.seen === 0 ? once("unheard", HELD_MS, unknown) : void this.#notice(asking, n, v, { how: "isn't there any more", status: "stopped" });
    const off = this.o.off?.(v), here = this.#here(v.id);
    if (off !== undefined) return once("off", OFF_MS, () => ({ how: `can't be reached: ${off} has been off for ${minutes(OFF_MS)}, so whether it finished isn't known`, status: "event" }));
    // Nothing of the message has shown there yet: how it stood before says nothing.
    const unheard = !here && n.seen !== undefined && v.updatedAt <= n.seen;
    if (!unheard && (v.status === "stopped" || v.status === "failed")) {
      if (n.reports === true && this.o.host.stopReasonOf?.(v.id) !== "deleted") return reported();
      const how = v.status === "failed" ? "has failed" : this.o.host.stopReasonOf?.(v.id) === "deleted" ? "was deleted" : "was stopped";
      return void this.#notice(asking, n, v, { how, status: v.status });
    }
    if (this.#busy(v)) {
      // (Of an agent of its own that waits for the person a bot hears by itself.)
      if (!(n.reports === true && v.kind === "agent") && ((v.needsYou?.cards ?? 0) + (v.needsYou?.questions ?? 0) > 0 || v.waiting?.locked === true)) return once("person", PERSON_MS, () => ({ how: "waits for the user (a question or an approval of theirs is open), so it isn't done", status: "event" }));
      if (sessionMotion(v) === "still") return once("held", HELD_MS, () => ({ how: `hasn't begun on what waits for it after ${minutes(HELD_MS)}: it is paused, or its program isn't there`, status: "event" }));
      this.#since.delete(key);
      return this.#again(LOOK_MS);
    }
    if (unheard) return once("unheard", HELD_MS, unknown, true);
    if (!here) return once("rests", SETTLES_MS, () => this.#ended(v), true);
    if (n.reports === true) return reported();
    void this.#notice(asking, n, v, this.#ended(v));
  }

  /** How a session that has nothing left to do ended its last turn. */
  #ended(v: SessionView): Told {
    const end = this.o.host.lastEnd?.(v.id), open = (v.needsYou?.questions ?? 0) > 0 ? "; it has a question open for the user" : "";
    const done = (how: string, status: Told["status"]): Told => ({ how: `has nothing left to do${how}${open}`, status });
    if (v.failure !== undefined || end?.reason === "failed") return done(`: its last turn failed (${v.failure ?? end?.failure ?? "error"})`, "failed");
    if (end?.reason === "refusal") return done(": its last turn ended as its model refused", "failed");
    if (end?.reason === "interrupted" || end?.reason === "cancelled" || end?.reason === "stopped") return done(": its last turn was interrupted", "stopped");
    return done(end === undefined ? "" : ": its last turn is finished", "completed");
  }

  #again(ms: number): void {
    const { clock } = this.o, at = this.#now() + ms;
    if (clock === undefined || this.#closed || (this.#timer !== undefined && this.#timer.at <= at)) return;
    if (this.#timer !== undefined) clock.clearTimeout(this.#timer.handle);
    this.#timer = { at, handle: clock.setTimeout(() => { this.#timer = undefined; this.start(); }, ms) };
  }

  #nameOf(id: string, v: SessionView | undefined): string {
    return `The ${v?.kind === "bot" ? "bot" : "session"} ${v?.title === undefined ? id : `${JSON.stringify(v.title.slice(0, 120))} (${id})`}`;
  }

  /** The one message a notice brings; it wakes its session as a finished background task does. */
  async #notice(asking: string, n: IdleNotice, v: SessionView | undefined, t: Told): Promise<void> {
    const key = `${asking} ${n.session}`;
    if (this.#telling.has(key)) return;
    this.#telling.add(key);
    const text = `${this.#nameOf(n.session, v)} ${t.how}. This is the one notice you asked for with notifyWhenIdle.`;
    // Keep the entire request time: two notices about a long id must remain distinct.
    const full = `idle-${n.session}-${n.at}`, deliveryId = full.length <= 128 ? full : `idle-${sessionFileStem(n.session)}-${n.at}`;
    try {
      // (A bot's conversation that runs on another environment by now takes the engine's word there, which has no other form over the link.)
      await this.o.host.deliver(asking, this.#here(asking) ? { from: "task", task: `session:${n.session}`, status: t.status, label: NOTICE_LABEL, text, depth: n.depth, deliveryId } : { from: "notice", label: NOTICE_LABEL, text, deliveryId });
      // One asked for again meanwhile stands.
      const now = this.#noticesOf(asking).find((x) => x.session === n.session);
      if (now === undefined || now.at === n.at) { this.unwatch(asking, n.session); this.#gone(n.session, asking); }
    } catch (err) {
      this.o.log?.(`${asking}: that ${n.session} is done wasn't told: ${why(err)}`);
      this.#again(LOOK_MS);
    } finally { this.#telling.delete(key); }
  }

  async #tell(asking: string, v: SessionView): Promise<void> {
    const key = `${asking} ${v.id}`;
    if (this.#telling.has(key)) return;
    this.#telling.add(key);
    const name = v.title === undefined ? v.id : `${JSON.stringify(v.title.slice(0, 120))} (${v.id})`;
    const how = v.status === "failed" ? "has failed" : v.status === "stopped" ? "was stopped" : "is done with what it was at", depth = this.#depths.get(key);
    try {
      await this.o.host.deliver(asking, { from: "task", task: `session:${v.id}`, status: "event", label: "A session you watched", text: `The session ${name} ${how}. Read what it said with Sessions. You don't watch it any more.`, ...(depth === undefined ? {} : { depth }), deliveryId: `watched:${v.id}:${v.updatedAt}` });
      this.unwatch(asking, v.id);
      this.#gone(v.id, asking);
    } catch (err) {
      // Said again at the next change of its view.
      this.o.log?.(`${asking}: that ${v.id} is done wasn't told: ${why(err)}`);
    } finally { this.#telling.delete(key); }
  }

  #gone(session: string, asking: string): void {
    const set = this.#by.get(session);
    set?.delete(asking);
    if (set?.size === 0) this.#by.delete(session);
  }
}
