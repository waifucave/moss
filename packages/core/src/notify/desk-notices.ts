// The notices of coding sessions on this computer's desktop (the owner, 2026-12-26): the system's own notification says which session, by its title, and
// what in a few words: it has a question, needs an OK, is done or failed. Never anything of the conversation. A press opens that session.
//
// * **From what the session list says** (`SessionHost.watch`), so a session that another of the person's environments keeps is told here too.
// * **Not one in sight**: the window in front shows it (the windows' own reports, `surfaces/card-router.ts`). One that comes into sight, is answered,
//   works on or was read on another device takes its notice away.
// * **Only what stays so** for `SETTLE_MS`: a session that goes on by itself, or whose card is answered at once, says nothing. One that waits for its
//   sessions, its background work or its own next message isn't done yet.
// * **Several at once are one** (`GATHER_MS`).
// * **A nested session's end goes to the session that started it**, not to the person; that it needs them does go to them. So with a routine's run
//   and a project's member. A side chat and a private chat say nothing.
// * **Never urgent**: whether the system shows it while the person wants quiet is the system's to say, and theirs.
// * **One thing once at one desk.** While the person is at this computer with MOSS Code open, or at another environment that tells them (`elsewhere`), a session's push to
//   their phones is held; it goes once they have left without looking (`phone`). So is a bot's, which the notifier shows here. Where nobody is while they are at another one, nothing is shown.
import { createHash } from "node:crypto";
import { sessionMotion, type SessionView } from "@waifucave/moss-protocol";
import type { Clock, TimerHandle } from "../contracts/clock";
import type { Unsubscribe } from "../contracts/common";
import type { SessionHost } from "../contracts/session-host";
import type { CoreNoticeSink, PhoneHow } from "./core-updates";
import { notifyLine, type DesktopPort } from "./service";

/** What the person is told of on this computer: `all`, when a session needs them and when it is done; `needs`, only that it needs them. */
export type DeskLevel = "all" | "needs" | "none";
export const DESK_LEVELS: readonly { value: DeskLevel; title: string }[] = [{ value: "all", title: "Needs me and done" }, { value: "needs", title: "Needs me" }, { value: "none", title: "None" }];
/** The one reader of `settings.coding.notices`. */
export const deskLevelFrom = (settings: { coding?: { notices?: string | undefined } | undefined } | null | undefined): DeskLevel => DESK_LEVELS.find((l) => l.value === settings?.coding?.notices)?.value ?? "all";

/** How long it must stay so before it is told. */
export const SETTLE_MS = 4_000;
/** What comes due in this time is one notice. */
export const GATHER_MS = 1_500;
/** How long a phone's push is held before it is looked at again, and how often that is done for a session that is done (one that needs the person: until
 *  they have answered). */
export const HOLD_MS = 60_000;
export const HOLDS = 30;
/** The sessions a notice for several names. */
const NAMED = 3;

type What = "question" | "card" | "failed" | "done";
const WORDS: Record<What, string> = { question: "Has a question for you", card: "Needs your OK", failed: "Failed", done: "Is done" };
const NEEDS: ReadonlySet<What> = new Set(["question", "card"]);
type Update = Parameters<CoreNoticeSink["core"]>[0];

interface Known {
  title?: string;
  busy: boolean;
  /** The person stopped the turn that runs. */
  stopped: boolean;
  cards: number;
  questions: number;
  unread: boolean;
  /** How its last turn ended, until the person looked. */
  ended?: "done" | "failed";
  timer?: TimerHandle;
}

export interface DeskNoticesOptions {
  host: Pick<SessionHost, "watch" | "list" | "get">;
  clock: Pick<Clock, "setTimeout" | "clearTimeout">;
  desktop: DesktopPort;
  level(): DeskLevel;
  /** Without a sound: the person's switch. */
  silent(): Promise<boolean>;
  /** Whether the window in front shows the session, and each change of what it shows. */
  inSight(session: string): boolean;
  watchSight(fn: () => void): Unsubscribe;
  /** Whether the person is at this computer now. */
  atDesk(): Promise<boolean>;
  /** Whether MOSS Code has a window open here: with it closed their phone is told at once, whatever the desktop shows. */
  open(): boolean;
  /** What another environment of theirs tells them of, while they are at it. */
  elsewhere(): DeskLevel | undefined;
  /** A bot's messages, cards and questions, which this desktop shows by the notifier. */
  bots?: {
    /** Whether it shows them this one, here or at another environment, while they are at it. */
    told(update: Update): Promise<boolean>;
    /** Whether what it told of still waits for them. */
    stands(update: Update): boolean;
  };
}

export class DeskNotices {
  readonly #known = new Map<string, Known>();
  /** Due, waiting for the others that come at the same time. */
  readonly #due = new Set<string>();
  #gather: TimerHandle | undefined;
  /** What each notice on the desktop is about, by its id. */
  readonly #shown = new Map<string, Set<string>>();
  readonly #holds = new Set<() => void>();
  /** A delayed push names the session and kind, not an individual card. */
  readonly #pendingPush = new Map<string, symbol>();
  readonly #off: Unsubscribe[];
  #closed = false;

  constructor(private readonly o: DeskNoticesOptions) {
    // (What was so before is no news.)
    for (const v of o.host.list()) this.#view(v, true);
    this.#off = [o.host.watch((v) => this.#view(v)), o.watchSight(() => { for (const id of [...this.#known.keys()]) if (this.o.inSight(id)) this.#looked(id); })];
  }

  close(): void {
    this.#closed = true;
    for (const off of this.#off) off();
    for (const k of this.#known.values()) if (k.timer !== undefined) this.o.clock.clearTimeout(k.timer);
    if (this.#gather !== undefined) this.o.clock.clearTimeout(this.#gather);
    for (const over of [...this.#holds]) over();
    this.#known.clear();
  }

  #view(v: SessionView, before = false): void {
    if ((v.kind !== "coding" && v.kind !== "agent") || v.sideOf !== undefined || v.private === true || v.archived === true || v.status === "stopped") return this.#forget(v.id);
    const was = this.#known.get(v.id), motion = sessionMotion(v);
    const now: Known = {
      ...(v.title === undefined ? {} : { title: v.title }), busy: motion === "running" || motion === "waiting" || (v.queued ?? 0) > 0,
      stopped: v.status === "cancelling" || (was?.stopped === true && motion === "running"), cards: v.needsYou?.cards ?? 0, questions: v.needsYou?.questions ?? 0, unread: v.unread === true,
      ...(was?.timer === undefined ? {} : { timer: was.timer }), ...(was?.ended === undefined ? {} : { ended: was.ended }),
    };
    this.#known.set(v.id, now);
    if (was === undefined || before) return;
    const needsMore = now.cards > was.cards || now.questions > was.questions, rests = was.busy && !now.busy;
    if (now.busy) delete now.ended;
    // (Read on another device: the person knows.)
    else if (was.unread && !now.unread) delete now.ended;
    else if (rests && !was.stopped && theirOwn(v)) now.ended = v.status === "failed" || v.failure !== undefined ? "failed" : "done";
    // Questions take precedence on the banner. Once the last one is answered,
    // a still-visible notice must describe the approval left behind it.
    const approvalLeft = was.questions > 0 && now.questions === 0 && now.cards > 0
      && [...this.#shown.values()].some((sessions) => sessions.has(v.id));
    if (approvalLeft) this.#away(v.id);
    if (approvalLeft || needsMore || (rests && now.ended !== undefined)) this.#settle(v.id, now);
    if (this.#what(v.id) === undefined) this.#away(v.id);
  }

  #forget(id: string): void {
    const k = this.#known.get(id);
    if (k?.timer !== undefined) this.o.clock.clearTimeout(k.timer);
    this.#known.delete(id);
    this.#away(id);
  }

  /** What there is to tell of it now, whatever the switch says. */
  #open(id: string): What | undefined {
    const k = this.#known.get(id);
    return k === undefined ? undefined : k.questions > 0 ? "question" : k.cards > 0 ? "card" : k.ended;
  }

  #what(id: string): What | undefined {
    const what = this.#open(id), level = this.o.level();
    return what === undefined || level === "none" || (level === "needs" && !NEEDS.has(what)) ? undefined : what;
  }

  /** The person has it before them. */
  #looked(id: string): void {
    delete this.#known.get(id)?.ended;
    this.#away(id);
  }

  #settle(id: string, k: Known): void {
    if (k.timer !== undefined) this.o.clock.clearTimeout(k.timer);
    k.timer = this.o.clock.setTimeout(() => {
      const now = this.#known.get(id);
      if (now === undefined) return;
      delete now.timer;
      if (this.o.inSight(id)) return this.#looked(id);
      if (this.#what(id) === undefined) return;
      this.#due.add(id);
      this.#gather ??= this.o.clock.setTimeout(() => { this.#gather = undefined; void this.#tell(); }, GATHER_MS);
    }, SETTLE_MS);
  }

  async #tell(): Promise<void> {
    const due = [...this.#due];
    this.#due.clear();
    const [silent, here] = await Promise.all([this.o.silent().catch(() => false), this.o.elsewhere() === undefined ? true : this.o.atDesk().catch(() => false)]);
    if (this.#closed) return;
    const other = this.o.elsewhere();
    const tell = due.flatMap((id) => {
      const what = this.#what(id);
      if (what === undefined || this.o.inSight(id) || (!here && tells(other, what))) return [];
      return [{ id, what, title: notifyLine(this.#known.get(id)?.title ?? "", 120) || "A coding session" }];
    }).sort((a, b) => Number(NEEDS.has(b.what)) - Number(NEEDS.has(a.what)));
    const [first] = tell;
    if (first === undefined) return;
    for (const { id } of tell) this.#away(id);
    // (The same sessions together are the same notice again.)
    const notice = tell.length === 1 ? `code:${first.id}` : `code:${createHash("sha256").update(tell.map((t) => t.id).sort().join(" ")).digest("hex").slice(0, 16)}`;
    const shown = this.o.desktop.notify({
      id: notice, session: first.id, ...(silent ? { silent: true } : {}),
      ...(tell.length === 1 ? { title: first.title, body: WORDS[first.what] }
        : { title: `${tell.length} coding sessions`, body: [...tell.slice(0, NAMED).map((t) => `${t.title}: ${WORDS[t.what].toLowerCase().replace(/\bok\b/, "OK")}`), ...(tell.length > NAMED ? [`and ${tell.length - NAMED} more`] : [])].join("\n") }),
    }, tell.filter((t) => NEEDS.has(t.what)).map((t) => t.id), tell.filter((t) => !NEEDS.has(t.what)).map((t) => t.id));
    if (shown) this.#shown.set(notice, new Set(tell.map((t) => t.id)));
  }

  /** Nothing is to be told of it any more: its notice goes, one for several once that is so of each. */
  #away(id: string): void {
    this.#due.delete(id);
    for (const [notice, of] of [...this.#shown]) {
      if (!of.delete(id) || of.size > 0) continue;
      this.#shown.delete(notice);
      this.o.desktop.close(notice);
    }
  }

  /** What this computer tells the person of while they are at it; undefined while they aren't, with MOSS Code closed, or when it tells nothing. */
  async telling(): Promise<DeskLevel | undefined> {
    const level = this.o.level();
    return level !== "none" && this.o.open() && await this.o.atDesk().catch(() => false) ? level : undefined;
  }

  /** `send`: a push to the person's phones. It waits while a desktop they are at tells them the same (`how.desk`), and isn't sent once they have looked. */
  async phone(update: Update, send: () => void, how: PhoneHow = {}): Promise<void> {
    const { session, kind } = update;
    if (update.sessionKind === "bot" && how.desk === true && this.o.bots !== undefined) return this.#botsPhone(this.o.bots, update, send);
    if (session === undefined || (update.sessionKind !== "coding" && update.sessionKind !== "agent") || !["card", "question", "agent-finished"].includes(kind)) return send();
    const needs = kind !== "agent-finished";
    const key = `${kind}:${session}`, push = Symbol();
    if (needs) this.#pendingPush.set(key, push);
    try {
      for (let n = 0; needs || n < HOLDS; n++) {
        const here = await this.telling();
        if (this.#closed) return;
        if (needs) {
          if (this.#pendingPush.get(key) !== push) return;
          const now = this.#known.get(session);
          // Archiving hides a session from desktop notices, but doesn't stop
          // its running work. Its phone is still needed while the request stands.
          if (now === undefined) {
            const view = this.o.host.get(session);
            if (view?.archived && view.status !== "stopped" && view.status !== "failed" &&
              (view.needsYou?.[kind === "card" ? "cards" : "questions"] ?? 0) > 0) send();
            return;
          }
          if ((kind === "card" ? now.cards : now.questions) === 0) return;
        } else if (n > 0) {
          const open = this.#open(session);
          if (open === undefined || NEEDS.has(open)) return;
        }
        if (!tells(here, needs ? "card" : "done") && !tells(this.o.elsewhere(), needs ? "card" : "done")) return send();
        await this.#hold();
      }
    } finally { if (this.#pendingPush.get(key) === push) this.#pendingPush.delete(key); }
  }

  /** The newest about each thing of a bot goes, once the person has left with it still waiting. */
  async #botsPhone(bots: NonNullable<DeskNoticesOptions["bots"]>, update: Update, send: () => void): Promise<void> {
    const key = `${update.kind}:${update.session}`, push = Symbol();
    this.#pendingPush.set(key, push);
    try {
      for (let n = 0; ; n++) {
        const told = await bots.told(update).catch(() => false);
        if (this.#closed || this.#pendingPush.get(key) !== push || (n > 0 && !bots.stands(update))) return;
        if (!told) return send();
        await this.#hold();
      }
    } finally { if (this.#pendingPush.get(key) === push) this.#pendingPush.delete(key); }
  }

  #hold(): Promise<void> {
    return new Promise<void>((over) => {
      const done = () => { this.o.clock.clearTimeout(timer); this.#holds.delete(done); over(); }, timer = this.o.clock.setTimeout(done, HOLD_MS);
      this.#holds.add(done);
    });
  }
}

const tells = (level: DeskLevel | undefined, what: What): boolean => level === "all" || (level === "needs" && NEEDS.has(what));

/** Whether its end is the person's to hear: they started it. */
const theirOwn = (v: SessionView): boolean => (v.startedBy !== undefined ? v.startedBy.kind === "user" : v.parent === undefined && v.bot === undefined) && (v.project === undefined || v.project.id === v.id);
