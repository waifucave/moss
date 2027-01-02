// The engine's reading of the sessions into the activity feed (spec revision 19, §3.6, G4). It reads the session host's own
// views and records and writes `ActivityView`s, which hold a state, a name and a tool's wire name and nothing else: what
// was said, a tool's arguments and a card's words are never read into a value that is kept.
//
// * A code session (a coding session or a background agent) is a subject of kind `sessions`; its `name` is its TITLE, which
//   can come from the conversation (the session's first message names it), so a reader of code sessions reads that much of
//   what was said. A bot is a subject of kind `bots`: all its sessions (its main conversation, its side threads) and its
//   coding tasks as one, named by the bot's own name.
// * The states: `asking` (a card or a question waits for the person), `stuck` (the session failed), `working` (a tool is
//   running; its wire name goes with it), `thinking` (a turn is running with no tool), `listening` (the person is
//   speaking or typing to that bot), `done` (a turn just ended, for DONE_MS), `idle`, `asleep` (paused or environment off).
// * A tool's name is the runtime's own (`mcp__<namespace>__<Tool>`) or an ACP agent's `kind` (read, edit, execute…); an
//   ACP tool's `title`, which is free text, is never read.
import type { ActivityState, ActivitySubject, SessionView } from "@waifucave/moss-protocol";
import { dataKindOfSession } from "@waifucave/moss-protocol";
import type { SessionHost, SessionRecord } from "../contracts/session-host";
import type { Unsubscribe } from "../contracts/common";
import type { EngineActivityFeed } from "./feed";

/** How long a finished turn shows as `done` before the subject is `idle` again. */
export const DONE_MS = 30_000;

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

interface Tracked {
  view: SessionView;
  running: Map<string, string | undefined>;
  inTurn: boolean;
  doneAt: number | undefined;
  /** The session's last state was heard, and it left the feed: nothing more is published for it. */
  left?: boolean;
  off: Unsubscribe;
}

export interface ActivityTrackerOptions {
  host: Pick<SessionHost, "list" | "get" | "watch" | "subscribe"> & { isAsleep?(id: string): boolean; watchAsleep?(fn: () => void): Unsubscribe };
  feed: EngineActivityFeed;
  now(): number;
  /** A bot's name (its own, never anything said); undefined for a bot that isn't there. */
  botName(id: string): string | undefined;
  /** All known bot ids (so paused/asleep bots publish even before a session arrives). */
  botIds?(): readonly string[];
  /** Whether the pause switch is currently on. */
  isPaused?(): boolean;
  /** Whether a bot's environment (runner computer) is off or unreachable. */
  isBotAsleep?(id: string): boolean;
  /** Fires when pause state or environment availability changes so the feed republishes immediately. */
  watchAvailability?(fn: () => void): Unsubscribe;
  /** A bot was removed (true), or is there again. */
  watchBots?(fn: (bot: string, gone: boolean) => void): Unsubscribe;
  /** A session stopped or failed: its pictures end with it. */
  onSessionEnded?(id: string): void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
}

export class ActivityTracker {
  readonly #o: ActivityTrackerOptions;
  readonly #sessions = new Map<string, Tracked>();
  readonly #timers = new Map<string, unknown>();
  readonly #listening = new Set<string>();
  #off: Unsubscribe | undefined;
  #offAsleep: Unsubscribe | undefined;
  #offAvailability: Unsubscribe | undefined;
  #offBots: Unsubscribe | undefined;
  /** Bots that were removed: a session of theirs that still ends brings none of them back. */
  readonly #gone = new Set<string>();

  constructor(o: ActivityTrackerOptions) {
    this.#o = o;
  }

  /** Reads every session now and follows the host from here. */
  start(): void {
    if (this.#off !== undefined) return;
    this.#off = this.#o.host.watch((view) => this.#see(view));
    this.#offAsleep = this.#o.host.watchAsleep?.(() => this.#republishAll());
    this.#offAvailability = this.#o.watchAvailability?.(() => this.#republishAll());
    this.#offBots = this.#o.watchBots?.((bot, gone) => {
      if (gone === this.#gone.has(bot)) return;
      if (!gone) { this.#gone.delete(bot); return this.#publishBot(bot, this.#o.now()); }
      this.#gone.add(bot);
      this.#listening.delete(bot);
      this.#o.feed.remove({ kind: "bots", id: bot });
    });
    for (const view of this.#o.host.list()) this.#see(view);
    if (this.#o.botIds !== undefined) this.#republishBots();
  }

  stop(): void {
    this.#off?.();
    this.#off = undefined;
    this.#offAsleep?.();
    this.#offAsleep = undefined;
    this.#offAvailability?.();
    this.#offAvailability = undefined;
    this.#offBots?.();
    this.#offBots = undefined;
    for (const t of this.#sessions.values()) t.off();
    this.#sessions.clear();
    this.#listening.clear();
    const clear = this.#o.clearTimeout ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
    for (const t of this.#timers.values()) clear(t);
    this.#timers.clear();
  }

  /** Marks whether the person is actively speaking or typing to `bot`. */
  setListening(bot: string, listening: boolean): void {
    const had = this.#listening.has(bot);
    if (listening === had) return;
    if (listening) this.#listening.add(bot);
    else this.#listening.delete(bot);
    this.#publishBot(bot, this.#o.now());
  }

  #republishAll(): void {
    const now = this.#o.now();
    for (const t of this.#sessions.values()) {
      const view = t.view;
      const over = view.status === "stopped" || view.status === "failed";
      if (dataKindOfSession(view) === "sessions" && (!over || !t.left)) {
        const { state, tool } = this.#stateOf(t);
        const subject: ActivitySubject = { kind: "sessions", id: view.id, ...(view.bot !== undefined ? { bot: view.bot } : {}) };
        this.#o.feed.set({ subject, state, ...(view.title !== undefined && view.title !== "" ? { name: view.title.slice(0, 200) } : {}), ...(tool !== undefined ? { tool } : {}), since: now });
      }
    }
    this.#republishBots(now);
  }

  #republishBots(now = this.#o.now()): void {
    const bots = new Set<string>(this.#o.botIds?.() ?? []);
    for (const t of this.#sessions.values()) if (t.view.bot !== undefined) bots.add(t.view.bot);
    for (const bot of bots) this.#publishBot(bot, now);
  }

  #see(view: SessionView): void {
    // A side chat isn't a session at work: nobody counts it.
    if (view.sideOf !== undefined) return;
    let t = this.#sessions.get(view.id);
    if (t === undefined) {
      const tracked: Tracked = { view, running: new Map(), inTurn: false, doneAt: undefined, off: () => {} };
      tracked.off = this.#o.host.subscribe(view.id, (record) => this.#record(view.id, record));
      this.#sessions.set(view.id, tracked);
      t = tracked;
    }
    const wasEnded = t.view.status === "stopped" || t.view.status === "failed";
    t.view = view;
    const ended = view.status === "stopped" || view.status === "failed";
    if (ended) {
      t.running.clear();
      t.inTurn = false;
    }
    if (ended && wasEnded) return;
    this.#publish(view);
    if (ended) {
      // A session that ended is heard once, in its last state, and then leaves the feed (a bot's own state goes on without it).
      if (dataKindOfSession(view) === "sessions") this.#o.feed.remove({ kind: "sessions", id: view.id });
      this.#o.onSessionEnded?.(view.id);
    }
  }

  #record(id: string, record: SessionRecord): void {
    const t = this.#sessions.get(id);
    if (t === undefined) return;
    if (record.type === "turn_started") {
      t.inTurn = true;
      t.doneAt = undefined;
    } else if (record.type === "turn_ended") {
      t.inTurn = false;
      t.running.clear();
      t.doneAt = this.#o.now();
      this.#doneTimer(t.view);
    } else if (record.type === "driver") {
      const e = record.event;
      const callId = typeof e["callId"] === "string" ? e["callId"] : typeof e["id"] === "string" ? e["id"] : undefined;
      if (callId === undefined) return;
      if (e.type === "tool_call") t.running.set(callId, typeof e["name"] === "string" && TOOL_NAME.test(e["name"]) ? e["name"] : undefined);
      else if (e.type === "agent_tool_call") t.running.set(callId, typeof e["kind"] === "string" && TOOL_NAME.test(e["kind"]) ? e["kind"] : undefined);
      else if (e.type === "tool_result") t.running.delete(callId);
      else if (e.type === "agent_tool_call_update" && (e["status"] === "completed" || e["status"] === "failed")) t.running.delete(callId);
    } else return;
    this.#publish(t.view);
  }

  #doneTimer(view: SessionView): void {
    const set = this.#o.setTimeout ?? ((fn: () => void, ms: number) => { const h = setTimeout(fn, ms); (h as { unref?: () => void }).unref?.(); return h; });
    const clear = this.#o.clearTimeout ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
    const old = this.#timers.get(view.id);
    if (old !== undefined) clear(old);
    this.#timers.set(view.id, set(() => {
      this.#timers.delete(view.id);
      const t = this.#sessions.get(view.id);
      if (t !== undefined) {
        t.doneAt = undefined;
        this.#publish(t.view);
      }
    }, DONE_MS));
  }

  /** A session's own state and the tool it is using. */
  #stateOf(t: Tracked): { state: ActivityState; tool?: string } {
    const v = t.view;
    if ((v.needsYou?.cards ?? 0) + (v.needsYou?.questions ?? 0) > 0) return { state: "asking" };
    // A session that failed (ended), or whose last turn failed and which stays open (a coding session): stuck until a turn ends well.
    if (v.status === "failed" || (v.failure !== undefined && v.status === "idle")) return { state: "stuck" };
    if (v.status === "stopped") return { state: "done" };
    if (this.#o.host.isAsleep?.(v.id) === true) return { state: "asleep" };
    const tool = [...t.running.values()].find((n) => n !== undefined);
    if (t.running.size > 0) return { state: "working", ...(tool !== undefined ? { tool } : {}) };
    if (t.inTurn || v.status === "prompting" || v.status === "cancelling") return { state: "thinking" };
    if (t.doneAt !== undefined) return { state: "done" };
    return { state: "idle" };
  }

  #publish(view: SessionView): void {
    const t = this.#sessions.get(view.id);
    if (t === undefined) return;
    const now = this.#o.now();
    const over = view.status === "stopped" || view.status === "failed";
    if (dataKindOfSession(view) === "sessions" && (!over || !t.left)) {
      t.left = over;
      const { state, tool } = this.#stateOf(t);
      const subject: ActivitySubject = { kind: "sessions", id: view.id, ...(view.bot !== undefined ? { bot: view.bot } : {}) };
      this.#o.feed.set({ subject, state, ...(view.title !== undefined && view.title !== "" ? { name: view.title.slice(0, 200) } : {}), ...(tool !== undefined ? { tool } : {}), since: now });
    }
    // A bot's own state is every session it has (its conversation, its side threads, its coding tasks) as one.
    if (view.bot !== undefined) this.#publishBot(view.bot, now);
  }

  #publishBot(bot: string, now: number): void {
    if (this.#gone.has(bot)) return;
    const name = this.#o.botName(bot);
    // Paused or environment off: the bot is asleep.
    let mainAsleep = false;
    for (const t of this.#sessions.values()) {
      if (t.view.bot === bot && t.view.kind === "bot" && this.#o.host.isAsleep?.(t.view.id) === true) mainAsleep = true;
    }
    if (this.#o.isPaused?.() === true || this.#o.isBotAsleep?.(bot) === true || mainAsleep) {
      this.#o.feed.set({ subject: { kind: "bots", id: bot }, state: "asleep", ...(name !== undefined ? { name: name.slice(0, 200) } : {}), since: now });
      return;
    }
    const rank: Record<ActivityState, number> = { asking: 7, stuck: 6, working: 5, thinking: 4, listening: 3, done: 2, idle: 1, asleep: 0 };
    let best: { state: ActivityState; tool?: string } = { state: "idle" };
    for (const t of this.#sessions.values()) {
      if (t.view.bot !== bot) continue;
      const s = this.#stateOf(t);
      // A bot's stopped side thread or finished task is not the bot being done; only a turn that just ended is.
      const state = t.view.status === "stopped" ? ({ state: "idle" } as const) : s;
      if (rank[state.state] > rank[best.state]) best = state;
    }
    if (this.#listening.has(bot) && rank.listening > rank[best.state]) best = { state: "listening" };
    this.#o.feed.set({ subject: { kind: "bots", id: bot }, state: best.state, ...(name !== undefined ? { name: name.slice(0, 200) } : {}), ...(best.tool !== undefined ? { tool: best.tool } : {}), since: now });
  }
}
