// The session driver for an ACP agent (spine `SessionDriver`, contracts/session-host.ts): the session host keeps the
// agent's state, log, queue and task notifications; this runs its turns on the agent.
//
// * It can't fold (`canFold: false`): ACP has no standard mid-turn input, so the host queues a message that arrives
//   during a turn and sends it as the next prompt (S5 §8). Where the agent's quirks name a way to reach a running turn
//   (`turns.steering`, Codex's adapter), the person's message is steered into it instead (`canSteer`, `steer`); one the
//   agent refuses waits for the next turn as before.
// * The agent starts lazily, in the first turn, so `Agent` returns at once (§9.3 "starts a background agent and
//   returns at once"). A sign-in the agent needs, a crash, or a stall ends the turn `failed` with that reason, and the
//   agent's process is ended with it, since the host gives a failed session no further turns.
// * The agent's events are recorded in the session's log as the driver's own (`ctl.record`): text and thinking
//   coalesced into runs of at most a quarter second (a thought is one run until the kind of output switches, shown live as
//   `thinking_delta`), tool calls and their updates as they come. That log is the live
//   transcript a client follows (`session.attach`); `acp.ndjson` is the raw wire.
// * The user's interrupt is ACP's `session/cancel`; `stop` cancels, then ends the agent's process group.
// * Everything recorded and the turn's final text pass `redact` first (review 9): the bridge's token must not reach the
//   session's log through the agent's own words or a tool call's input.
import type { PromptPicture } from "./acp/session";
import { EDIT_LINES_EVENT, EDIT_LINES_MAX } from "../diffs/edit-lines";
import { CONTEXT_EVENT } from "../sessions/context-kept";
import { AGENT_STALL_MS, type AgentCommand, type AgentEvent, type AgentSession, type AgentTurnEnd, type SteerOutcome } from "../contracts/agent-backend";
import { ContractError, isContractError } from "../contracts/common";
import type { SessionDriver, TurnControl, TurnEnd, TurnInput } from "../contracts/session-host";
import { THINKING_TEXT_MAX_LENGTH, type FileEdit, type ToolApp, type ToolDisplay, type SessionContextFill, type TurnOrigin } from "@waifucave/moss-protocol";
import { START_EXITED, START_TIMEOUT } from "../projector/errors";
import { AGENT_GONE, CHOOSE_ANOTHER, agentFailureWords, failureWords } from "../projector/failure-words";
import { ThinkingBlocks, sliceUnits, type ReasoningProgressFrame } from "../projector/thinking";

/** The task name of the input that starts a turn for an agent's answer given after its last turn (`lateResult`). */
export const LATE_RESULT_TASK = "late-result";

/** What that turn's prompt says: the answer itself reaches the bot with this turn's end (the session's carry-over), so it
 *  is not repeated here. */
export const LATE_RESULT_TEXT = "Your background work finished after your last turn ended, and what you said then goes to whoever started you with this turn's report. Add only what is still needed, briefly.";
/** What stands over such a turn in a session of the person's own. */
export const LATE_RESULT_NOTE = { label: "", text: "Background work finished" };

/** A session that keeps an answer its runtime gave on its own after a turn (the in-process agent): it says when one
 *  waits, so a turn starts and that answer reaches the bot. */
interface LateResults {
  onLate(fn: () => void): () => void;
  hasLate(): boolean;
  /** The background tasks it is about, by id. */
  lateTasks?(): readonly string[];
}

export function lateResultsOf(s: AgentSession): LateResults | undefined {
  const l = s as Partial<LateResults>;
  return typeof l.onLate === "function" && typeof l.hasLate === "function" ? (l as LateResults) : undefined;
}

/** How long an agent started early (`AgentDriver.warm`) waits for the first message of its session. A session the person
 *  opened and never wrote in must not keep an agent process running for good: after this, the process is stopped, and the
 *  first message (whenever it comes) starts it as it always did. */
export const WARM_IDLE_MS = 10 * 60_000;

export interface AgentDriverOptions {
  stopChildren?(): void;
  /** The agent's conversation can be compacted on the person's word (`AgentBackend.compacts`). */
  compacts?: true;
  /** Runs `fn` once after `ms` (the manager's clock) and gives the way to cancel it. Absent: an agent started early
   *  is never stopped for waiting. */
  after?(ms: number, fn: () => void): () => void;
  /** How long `warm`'s agent may wait for the first message. Default `WARM_IDLE_MS`. */
  warmIdleMs?: number;
  /** Starts the agent (or reattaches to it); called by the first turn, or before it by `warm` (`warm: true`: the session
   *  was opened and nobody has typed yet, so a start that would ask the person anything fails instead of asking). `over`: nobody
   *  waits for it any more (the person's Stop, the session's end), so one that hangs is given up. */
  start(o?: { warm?: boolean; over?: AbortSignal }): Promise<AgentSession>;
  /** Its waiting notes go to the agent with its next turn (`SessionDriver.keepsNotes`): a project's main agent. */
  keepsNotes?(): boolean;
  /** The prompt a turn's input becomes. */
  promptOf(input: TurnInput): Promise<{ text: string; images?: PromptPicture[] }>;
  /** The agent started (each time it does): what it reported of itself, for the per-agent memory of its models. */
  started?(session: AgentSession): void;
  /** A chosen effort was removed at startup. Say so on the first turn, even after a warm start. */
  takeEffortNotice?(): boolean;
  /** Called once the agent's process is gone for good: revoke the token, stop watching. */
  ended?(): void;
  /** A turn failed and the agent's process was stopped, but the session stays open: revoke the token, stop watching,
   *  clear what belonged to that process. The next turn's `start()` brings a new one. */
  released?(): void;
  /** The model the session runs on now, its default for one with none of its own; and what fills its context, each time the agent says it. */
  runsOn?(): string | undefined;
  filled?(fill: SessionContextFill): void;
  /** How long text may wait before it is recorded. */
  coalesceMs?: number;
  /** The session's id: the thread its live thinking events are on (the wire reads an ACP session's events on its own id). */
  threadId?: string;
  /** Whether the lines of a file the agent changed may be kept for the person's view of the turn: never those of a file the session's
   *  read rules keep closed. Absent: none are kept. */
  keepsLines?(file: string): boolean;
  /** Applied to every record and to each turn's text before they leave the driver. */
  redact?: <T>(value: T) => T;
  /** Before each prompt: what changed since the last turn reaches the agent (the pause switch, its computer's level).
   *  It may wait (paused); a `refused` error refuses the turn and keeps the agent. */
  beforeTurn?(session: AgentSession): Promise<AgentSession | void>;
  /** A line the person should read before this turn runs (the agent keeps the plugin tools it started with): recorded
   *  in the session's log as a notice, never sent to the agent. Asked after `beforeTurn`; undefined says nothing. */
  noticeBeforeTurn?(): string | undefined;
  /** A project warning belongs in the conversation even if this turn succeeds. */
  rulesBeforeTurn?(): string | undefined;
  /** A turn starts, from this input and origin (before the agent is started or asked anything): what the conversation
   *  saw, as a bot's turn reports it (the addresses the user gave, the fetch budget's reset). */
  turnStarted?(input: TurnInput, origin: TurnOrigin | undefined): void;
  /** An input joined the running turn (`steer`). */
  turnJoined?(input: TurnInput): void;
  /** A turn has ended, whatever way (the session is idle again unless another begins): a raise of the approval level that waited for
   *  this moment takes effect. */
  turnEnded?(): void;
  /** The session is set to another model from now on, the one that takes the place of its own, which has ended. */
  moved?(to: { model: string; effort?: string }): void;
  /** The agent answered on its own after its last turn, with no turn running (its background work finished): start a
   *  turn for it (an input of task `LATE_RESULT_TASK`), whose end carries that answer to the bot. Absent: the answer
   *  waits for the next turn. */
  lateResult?(): void;
  /** An event of an agent in the background, for the session's record whether a turn runs or not. */
  apart?(event: AgentLogEvent): void;
  /** What the conversation shows of a plugin tool's call beside its name, as a bot's turn shows it: the tool's declared
   *  title by the call's title (`tool_call.displayTitle`), and what its successful result showed, taken once
   *  (`tool_result.display`). Display only. */
  toolShows?: AgentToolShows;
  /** THE ONE HONEST GUARD (`bridge/attached.ts`): while the session is attached to another computer, a call the agent made with its
   *  OWN tool (an ACP call of kind execute, edit, delete or move that isn't one of MOSS's group) is shown with this plain
   *  word beside it (`ran on this computer`). Display only: nothing is blocked, hidden or rerouted. Undefined: nothing extra. */
  ownCallNote?(call: { kind: string; title: string }): string | undefined;
}

/** How a session's agent calls find their plugin tool's display (the manager's, from the bridge). */
export interface AgentToolShows {
  /** The plugin tool's declared title for a call titled so (`mcp__moss_<hex>__<tool>`, …), or none; a `run_tool` call's is its
   *  inner tool "on <Environment>" (read from `rawInput`). */
  title(callTitle: string, rawInput?: unknown): string | undefined;
  /** What the call's result showed, by its title and input, taken once; none for a call with no display. */
  take(callTitle: string, rawInput: unknown): ToolDisplay | undefined;
  /** MCP Apps: the page a plugin tool's call named, bound under the agent's call id; taken once. */
  takeApp?(callTitle: string, rawInput: unknown, callId: string): ToolApp | undefined;
}

/** The most calls whose title and input the driver keeps for their end. */
const CALLS_KEPT = 256;

/** What the driver records in the session's log. */
export type AgentLogEvent =
  | { type: "agent_error"; code: string; message: string; detail?: string }
  /** A piece of the agent's reply. With `reply` it is one of several the reply was recorded in as it came (a crash keeps what
   *  was said); the reply's `agent_text_end` closes it. With none it is the whole reply (a short one, or a log from before). */
  | { type: "agent_text"; text: string; reply?: string }
  /** The end of a reply recorded in pieces: its whole text, one message on the wire (the pieces show live as streaming text). */
  | { type: "agent_text_end"; reply: string; text: string }
  /** One thought, closed where the agent's kind of output switched; `blockId` is the live `thinking_delta`s' block. */
  | { type: "agent_thought"; text: string; blockId?: string; truncated?: boolean; durationMs?: number }
  /** The live half of a thought (TRANSIENT: the host broadcasts it and never stores it); the wire shows the stored
   *  `agent_thought` as the block's `thinking_block`. */
  | { type: "thinking_delta"; [key: string]: unknown }
  /** `subagent`: the call that started the subagent this call is a step of. */
  | { type: "agent_tool_call"; id: string; parentCallId?: string; subagent?: string; away?: true; kind: string; title: string; status: string; rawInput?: unknown; displayTitle?: string }
  | { type: "agent_tool_call_update"; id: string; parentCallId?: string; status: string; background?: true; refused?: boolean; closedByMoss?: boolean; output?: string; display?: ToolDisplay; app?: ToolApp; edits?: FileEdit[] }
  /** The lines file `n` of the call changed: never in the log, kept beside it. */
  | { type: typeof EDIT_LINES_EVENT; call: string; n: number; path: string; patch?: string }
  /** What fills the context as the turn ends: never in the log, kept beside it. */
  | { type: typeof CONTEXT_EVENT; fill: SessionContextFill | null }
  | { type: "agent_usage"; inputTokens: number; outputTokens: number }
  /** The call `id` started a subagent of the agent's own (§9.5): the session's view lists it as a row (the host's
   *  graph); never sent to clients as an event of its own. */
  | { type: "agent_subagent"; id: string; name: string; model?: string }
  | { type: "agent_started"; agentSessionId: string; noEffort?: true }
  /** MOSS's own word to the person about this agent, not the agent's (`hook_notice` on the wire). */
  | { type: "agent_notice"; text: string; warning?: string };

/** A turn's usage as the session records it: the agent's counts, and the context it says it uses (`contextTokens`, which
 *  the session's context reads), either alone. */
export function usageOf(end: AgentTurnEnd): { usage?: { inputTokens: number; outputTokens: number; contextTokens?: number } } {
  if (end.usage === undefined && end.contextTokens === undefined) return {};
  return { usage: { inputTokens: end.usage?.inputTokens ?? 0, outputTokens: end.usage?.outputTokens ?? 0, ...(end.contextTokens === undefined ? {} : { contextTokens: end.contextTokens }) } };
}

/** How long a turn's end waits for what fills the context. */
const CONTEXT_MS = 3_000;

/** What fills the agent's context now; null where it can't say, undefined for an agent that never does. */
async function contextOf(session: AgentSession, model: string | undefined): Promise<SessionContextFill | null | undefined> {
  if (session.contextUsage === undefined) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), CONTEXT_MS); });
  try {
    const fill = await Promise.race([session.contextUsage(), late]);
    return fill === null || model === undefined ? fill : { ...fill, model };
  } catch { return null; } finally { clearTimeout(timer); }
}

/** A note as the agent reads it, before the turn's own words. */
const noteText = (n: TurnInput): string => (n.from === "note" || n.from === "notice" ? `[${n.label}] ${n.text}` : "text" in n ? n.text : "");

export class AgentDriver implements SessionDriver {
  readonly canFold = false;
  keepsNotes(): boolean { return this.#opts.keepsNotes?.() === true; }
  readonly #opts: AgentDriverOptions;
  #session: AgentSession | undefined;
  #starting: Promise<AgentSession> | undefined;
  /** Gives up the start that runs. */
  #startOver: AbortController | undefined;
  #origin: TurnOrigin | undefined;
  #signal: AbortSignal | undefined;
  #ctl: TurnControl | undefined;
  #retriedStart = false;
  #stopping = false;
  #stalled = false;
  /** The limit the watchdog found run out, for the turn's end. */
  #stalledMs = AGENT_STALL_MS;
  #ended = false;
  #pendingModel: { model: string; effort?: string } | undefined;
  /** The `agent_started` record of the running process was made (by the first turn that ran on it). */
  #announced = false;
  /** Cancels the stop of an agent started early that nobody has written to. */
  #idleOff: (() => void) | undefined;
  /** The calls seen, by id, for their end's display. */
  readonly #calls = new Map<string, { title: string; rawInput: unknown }>();
  /** A turn for a late answer was asked for and hasn't begun; and the watch on the running session's late answers. */
  #lateAsked = false;
  #failureCode: string | undefined;
  #failureDetail: string | undefined;
  #offLate: (() => void) | undefined;
  /** The running agent is being let go (`#release`): until that is done nothing else is started for the session. */
  #lettingGo: Promise<void> | undefined;

  constructor(opts: AgentDriverOptions) {
    this.#opts = opts;
    if (opts.compacts) this.compact = async ({ signal }) => {
      this.#cancelIdle();
      const session = await this.#ensure();
      if (signal.aborted || session.compact === undefined) return { compacted: false };
      const done = await session.compact(signal);
      const fill = done.compacted ? await this.#context(session) : undefined;
      return fill === undefined ? done : { ...done, fill };
    };
  }

  /** There only for an agent whose conversation MOSS can compact: the session host reads its presence. */
  readonly compact?: NonNullable<SessionDriver["compact"]>;

  async #context(session: AgentSession): Promise<SessionContextFill | null | undefined> {
    const fill = await contextOf(session, this.#opts.runsOn?.());
    if (fill) this.#opts.filled?.(fill);
    return fill;
  }

  get session(): AgentSession | undefined {
    return this.#session;
  }

  /** The running turn's origin, for the approval request: only the user's own turn makes a card wait (§5.5). */
  currentOrigin(): TurnOrigin | undefined {
    return this.#origin;
  }

  /** MOSS's word to the person while the running turn's agent is still starting: what it waits for. Nothing without a turn. */
  say(text: string): void {
    if (this.#ctl !== undefined) this.#record(this.#ctl, { type: "agent_notice", text });
  }

  /** The running turn's signal: a request the turn made is withdrawn with it. */
  currentSignal(): AbortSignal | undefined {
    return this.#signal;
  }

  /** One budget for a cold start and any before-prompt tool refreshes in this same turn. */
  takeStartRetry(): boolean {
    if (this.#retriedStart || this.#stopping || this.#signal?.aborted !== false) return false;
    this.#retriedStart = true;
    return true;
  }

  busy(): boolean {
    return this.#origin !== undefined;
  }

  /** Explicitly adopted history needs its load now. Report any refusal to the picker. */
  async loadOutside(): Promise<void> {
    await this.#ensure();
  }

  /** Starts the agent now, before the first message, for a session opened and not typed into yet: the first message then
   *  finds it running. Never asks anything (the start fails where it would need a card) and never throws: a start that
   *  fails here is simply made again, as it always was, by the first turn. */
  async warm(): Promise<void> {
    if (this.#stopping || this.#ended || this.#session || this.#starting) return;
    const ok = await this.#ensure(true).then(() => true, () => false);
    // Nobody has typed: it is let go after `WARM_IDLE_MS` if no turn has begun by then.
    // Never after a stop or the daemon's close (`detach`): the Clock has no unref, so a timer armed then would hold the
    // engine's event loop for the whole wait. `stop`, `detach` and the first turn cancel it.
    if (ok && !this.#stopping && !this.#ended && this.#origin === undefined && !this.#announced && this.#opts.after !== undefined) {
      this.#idleOff?.();
      this.#idleOff = this.#opts.after(this.#opts.warmIdleMs ?? WARM_IDLE_MS, () => {
        this.#idleOff = undefined;
        if (this.#origin === undefined && !this.#announced) void this.#release();
      });
    }
  }

  #cancelIdle(): void {
    this.#idleOff?.();
    this.#idleOff = undefined;
  }

  async #ensure(warm = false): Promise<AgentSession> {
    // An agent on its way out takes its bridge token, its setup folder and its cards along (`released`): one started before that is done
    // would lose its own to it, and run without MOSS's tools from then on.
    while (this.#lettingGo) await this.#lettingGo;
    // (A stop that came meanwhile finds nothing to end: nothing is started after it.)
    if (this.#stopping) throw new ContractError("closed", "this agent's session has ended");
    if (this.#session) {
      // An agent whose process died while it sat idle is not asked: it is let go and started again on its saved
      // session, so the message that finds it dead runs instead of failing the turn and being used up.
      // (Nor is one still in a turn the host gave up on: it never ended it after the person's Stop, and would refuse this one.)
      const state = this.#session.state();
      if (state === "starting" || state === "ready" || state === "idle") return this.#session;
      const dead = this.#session;
      this.#offLate?.();
      this.#offLate = undefined;
      this.#session = undefined;
      this.#starting = undefined;
      this.#announced = false;
      await dead.stop().catch(() => {});
      this.#opts.released?.();
    }
    // A start already running (a turn, or `warm`) is joined, never made twice.
    if (this.#starting) return this.#starting;
    const over = (this.#startOver = new AbortController());
    const starting: Promise<AgentSession> = this.#opts.start({ ...(warm ? { warm: true } : {}), over: over.signal }).then(async (s) => {
      this.#session = s;
      this.#watchLate(s);
      try { this.#opts.started?.(s); } catch { /* a memory that can't be written never stops a session */ }
      if (this.#pendingModel) {
        const m = this.#pendingModel;
        this.#pendingModel = undefined;
        await s.setConfig("model", m.model);
        if (m.effort !== undefined && s.takesEffort?.() !== false) await s.setConfig("effort", m.effort).catch(() => {});
      }
      return s;
    }).catch((err: unknown) => {
      // A start that failed is not kept: the next try starts again.
      if (this.#starting === starting) this.#starting = undefined;
      throw err;
    });
    this.#starting ??= starting;
    return this.#starting;
  }

  /** A late answer with no turn running asks the host for one (once until it begins); during a turn, its end carries
   *  the answer. */
  #watchLate(s: AgentSession): void {
    this.#offLate?.();
    this.#offLate = undefined;
    // What its agents in the background do is said beside the turns, whether one runs or not.
    const offAway = this.#opts.apart === undefined ? undefined : s.onEvent((e) => {
      const made = "away" in e && e.away === true ? recordOf(e) : undefined;
      if (made === undefined) return;
      const shown = this.#shown(made);
      this.#opts.apart?.(this.#opts.redact ? this.#opts.redact(shown) : shown);
    });
    this.#offLate = offAway;
    const late = lateResultsOf(s);
    if (late === undefined || this.#opts.lateResult === undefined) return;
    const offLate = late.onLate(() => { if (this.#session === s && this.#origin === undefined) this.#askLate(); });
    this.#offLate = () => { offAway?.(); offLate(); };
  }

  #askLate(): void {
    if (this.#lateAsked || this.#stopping || this.#ended) return;
    this.#lateAsked = true;
    try { this.#opts.lateResult?.(); } catch { this.#lateAsked = false; }
  }

  async turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    // Any turn's end carries a late answer, so one asked for may be asked for again after it.
    this.#lateAsked = false;
    // The turn asked for a late answer, when another turn already carried it: nothing to ask the agent.
    if (input.from === "task" && input.task === LATE_RESULT_TASK && this.#session !== undefined && lateResultsOf(this.#session)?.hasLate() === false) {
      return { reason: "end_turn", text: "(Its background work's answer went with its previous report.)" };
    }
    this.#failureCode = undefined;
    this.#failureDetail = undefined;
    const end = await this.#turn(input, ctl);
    // One that came while this turn was ending: it asked no one then.
    if (this.#session !== undefined && lateResultsOf(this.#session)?.hasLate() === true) this.#askLate();
    try { this.#opts.turnEnded?.(); } catch { /* the level's follow-up never changes how a turn ended */ }
    // A failed turn says why in the conversation (the wire's turn end carries no text): the provider's own words, or MOSS's, as a
    // notice the person reads before they send again. The session is open, so what to do next is theirs to see.
    const why = end.reason === "failed" ? end.said ?? agentFailureWords(end.text?.trim() ?? "") : "";
    if (why !== "") this.#record(ctl, this.#failureCode === undefined
      ? { type: "agent_notice", text: why.slice(0, 600) }
      : { type: "agent_error", code: this.#failureCode, message: why.slice(0, 600), ...(this.#failureDetail ? { detail: this.#failureDetail } : {}) });
    return this.#opts.redact && end.text !== undefined ? { ...end, text: this.#opts.redact(end.text), ...(end.said === undefined ? {} : { said: this.#opts.redact(end.said) }) } : end;
  }

  /** What an edit changed, to the host file by file: it keeps them beside the session's record (`diffs/edit-lines.ts`). */
  #lines(ctl: TurnControl, e: Extract<AgentEvent, { type: "edit_lines" }>): void {
    let n = 0;
    for (const { file, path, patch } of e.lines) {
      if (this.#opts.keepsLines?.(file) !== true) continue;
      this.#record(ctl, { type: EDIT_LINES_EVENT, call: e.id, n: n++, path, ...(patch === undefined || Buffer.byteLength(patch) > EDIT_LINES_MAX ? {} : { patch }) });
    }
  }

  #record(ctl: TurnControl, e: AgentLogEvent): void {
    const shown = this.#shown(e);
    ctl.record(this.#opts.redact ? this.#opts.redact(shown) : shown);
  }

  /** The record as the conversation shows it: a plugin tool's title and result (`toolShows`), and the guard's word on a call the
   *  agent made with its own tool while the session is attached elsewhere (`ownCallNote`). */
  #shown(e: AgentLogEvent): AgentLogEvent {
    const out = this.#shownByPlugin(e);
    if (e.type !== "agent_tool_call" || out.type !== "agent_tool_call" || out.displayTitle !== undefined || this.#opts.ownCallNote === undefined) return out;
    try {
      const note = this.#opts.ownCallNote({ kind: e.kind, title: e.title });
      if (note === undefined) return out;
      const suffix = ` — ${note}`;
      const title = e.title.replace(/\s+/g, " ").trim();
      const room = 60 - suffix.length;
      return { ...out, displayTitle: `${title.length > room ? title.slice(0, Math.max(1, room)).replace(/[\uD800-\uDBFF]$/, "") : title}${suffix}` };
    } catch {
      return out;
    }
  }

  /** A plugin tool's call with its title, and its successful end with what it showed (`toolShows`). */
  #shownByPlugin(e: AgentLogEvent): AgentLogEvent {
    const shows = this.#opts.toolShows;
    if (shows === undefined) return e;
    try {
      if (e.type === "agent_tool_call") {
        this.#calls.delete(e.id);
        this.#calls.set(e.id, { title: e.title, rawInput: e.rawInput });
        while (this.#calls.size > CALLS_KEPT) this.#calls.delete(this.#calls.keys().next().value!);
        const title = shows.title(e.title, e.rawInput);
        return title === undefined ? e : { ...e, displayTitle: title };
      }
      if (e.type === "agent_tool_call_update" && (e.status === "completed" || e.status === "failed")) {
        const call = this.#calls.get(e.id);
        this.#calls.delete(e.id);
        if (call === undefined || e.refused === true) return e;
        // A failed call keeps what the group showed beside it too (a plugin tool's display is put only on success, so none waits for it).
        const display = shows.take(call.title, call.rawInput);
        const app = shows.takeApp?.(call.title, call.rawInput, e.id);
        return display === undefined && app === undefined ? e : { ...e, ...(display === undefined ? {} : { display }), ...(app === undefined ? {} : { app }) };
      }
    } catch {
      // Display only: a lookup that throws shows nothing more.
    }
    return e;
  }

  /** The turn is over. One the host gave up on may end after the next has begun: what is said of that one stays. */
  #over(ctl: TurnControl): void {
    if (this.#signal !== ctl.signal) return;
    this.#origin = undefined;
    this.#signal = undefined;
    this.#ctl = undefined;
  }

  async #turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    if (this.#stopping) return { reason: "stopped" };
    this.#cancelIdle();
    this.#origin = ctl.origin;
    this.#signal = ctl.signal;
    this.#ctl = ctl;
    this.#retriedStart = false;
    try { this.#opts.turnStarted?.(input, ctl.origin); } catch { /* an observer never stops a turn */ }
    let session: AgentSession;
    const giveUp = () => this.#startOver?.abort();
    ctl.signal.addEventListener("abort", giveUp, { once: true });
    try {
      // The agent that cannot be started is tried once more before the turn says so.
      // (Not one that was waited for to its limit: the person's next message tries that again.)
      session = await this.#ensure().catch((err: unknown) => {
        if (isContractError(err, "refused") || (isContractError(err) && err.detail?.waited === true) || !this.takeStartRetry()) throw err;
        return this.#ensure();
      });
      // Said once per process, by the first turn on it (the process may have been started before that turn, by `warm`).
      if (!this.#announced) {
        this.#announced = true;
        const cleared = this.#opts.takeEffortNotice?.();
        this.#record(ctl, { type: "agent_started", agentSessionId: session.agentSessionId, ...(cleared ? { noEffort: true as const } : {}) });
      }
    } catch (err) {
      this.#over(ctl);
      if (this.#stopping) return { reason: "stopped", unread: true };
      if (ctl.signal.aborted) { await this.#release(); return { reason: "interrupted" }; }
      const end = await this.#fail(err, true);
      // (A start the person said no to isn't one that failed.)
      return isContractError(err, "refused") ? end : { ...end, unread: true };
    } finally {
      ctl.signal.removeEventListener("abort", giveUp);
    }
    if (this.#opts.beforeTurn) {
      try {
        // It may hand back the agent restarted under a new bridge token (a token nearing its expiry).
        const replaced = await this.#opts.beforeTurn(session);
        if (replaced) {
          this.#session = replaced;
          session = replaced;
          this.#watchLate(replaced);
        }
      } catch (err) {
        this.#over(ctl);
        if (ctl.signal.aborted) { await this.#release(); return { reason: "interrupted" }; }
        if (isContractError(err, "refused")) return { reason: "refusal", text: err instanceof Error ? err.message : String(err) };
        return this.#fail(err);
      }
      if (ctl.signal.aborted) {
        this.#over(ctl);
        return { reason: "interrupted" };
      }
    }
    const rules = this.#opts.rulesBeforeTurn?.();
    if (rules) this.#record(ctl, { type: "agent_notice", warning: "project_rules_unfinished", text: rules });
    const notice = this.#opts.noticeBeforeTurn?.();
    if (notice !== undefined) this.#record(ctl, { type: "agent_notice", text: notice });
    const flusher = new TextRuns((e) => this.#record(ctl, e), this.#opts.coalesceMs ?? 250, this.#opts.threadId);
    let heard = false;
    const off = session.onEvent((e) => { if ("away" in e && e.away === true) return; if (e.type === "written") { ctl.written?.(e.tokens); return; } if (e.type === "cost") { for (const row of e.rows) ctl.record({ ...row }); return; } if (e.type !== "progress") heard = true; flusher.push(e); if (e.type === "edit_lines") this.#lines(ctl, e); if (e.type === "notice" && e.moved !== undefined) this.#opts.moved?.(e.moved); });
    const onAbort = () => {
      this.#opts.stopChildren?.();
      if (!this.#stopping) void session.cancel();
    };
    ctl.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const made = await this.#opts.promptOf(input);
      // Stopped while the prompt was made: nothing is sent (the cancel above found no prompt to cancel).
      if (this.#stopping) return { reason: "stopped" };
      if (ctl.signal.aborted) return { reason: "interrupted" };
      // Only for what the agent began on its own: no words of the session's go with it.
      const late = input.from === "task" && input.task === LATE_RESULT_TASK;
      // (A command's words are its own: what waits goes with the next message.)
      const command = input.from === "user" && input.text.trimStart().startsWith("/");
      const notes = late || command ? [] : ctl.takeNotes?.() ?? [];
      // (And what of its background commands was stopped since it last heard, ahead of them all.)
      const stopped = late || command ? undefined : ctl.takeStopped?.();
      const ahead = [...(stopped === undefined ? [] : [stopped]), ...notes.map(noteText)];
      const prompt = ahead.length === 0 ? made : { ...made, text: [...ahead, made.text].join("\n\n") };
      const end = await session.prompt(input.from === "user" ? { ...prompt, byUser: true } : late ? { ...prompt, late: true } : prompt);
      flusher.flush();
      if (this.#stalled) return await this.#failStalled();
      if (this.#stopping) return { reason: "stopped", text: end.text };
      const fill = await this.#context(session);
      if (fill !== undefined) this.#record(ctl, { type: CONTEXT_EVENT, fill });
      switch (end.stopReason) {
        case "cancelled":
          if (end.held === true && !ctl.signal.aborted) return { reason: "interrupted", held: true };
          return ctl.signal.aborted ? { reason: "interrupted", text: end.text } : { reason: "cancelled", text: end.text, ...usageOf(end) };
        case "refusal":
          return { reason: "refusal", text: end.text, ...usageOf(end) };
        case "error":
          await this.#release();
          this.#failureCode = end.failureCode;
          this.#failureDetail = end.failureDetail;
          // (An agent that gives no reason: the person is told that much.)
          if ((end.said ?? end.text).trim() === "") {
            this.#failureCode = "unknown_error";
            return { reason: "failed", failure: "error", text: end.text, said: failureWords("unknown_error") };
          }
          return { reason: "failed", failure: "error", text: end.text, said: end.said ?? agentFailureWords(end.text) };
        default:
          // A turn that ends with no word, no event of any kind and no tokens never reached the model (an end the agent
          // took from something else than this message): the person typed and nothing came back. It is said, and the agent
          // starts afresh for the next message, instead of a silent end.
          if (!heard && end.text === "" && end.usage === undefined) {
            await this.#release();
            return { reason: "failed", failure: "error", text: "The agent ended the turn without answering. Send your message again." };
          }
          return { reason: "end_turn", text: end.text, ...usageOf(end) };
      }
    } catch (err) {
      flusher.flush();
      if (this.#stalled) return await this.#failStalled();
      if (this.#stopping) return { reason: "stopped" };
      return this.#fail(err);
    } finally {
      off();
      ctl.signal.removeEventListener("abort", onAbort);
      this.#over(ctl);
    }
  }

  #gone(words: string): string {
    this.#failureCode = "process_death";
    return words;
  }

  async #failStalled(): Promise<TurnEnd> {
    await this.#release();
    return { reason: "failed", failure: "stalled", text: `The agent made no progress for ${Math.round(this.#stalledMs / 60_000)} minutes, so MOSS stopped it.` };
  }

  /** `starting`: it never came up. What the person reads of an agent that is gone has a code, so every app says it in their language. */
  async #fail(err: unknown, starting = false): Promise<TurnEnd> {
    await this.#release();
    const text = err instanceof Error ? err.message : String(err);
    if (isContractError(err, "sign_in")) return { reason: "failed", failure: "sign-in", text };
    if (isContractError(err, "closed")) return { reason: "failed", failure: "crashed", text: "The agent's process exited.", said: this.#gone(starting ? START_EXITED : AGENT_GONE) };
    // (It said nothing to a step of its start, to that step's limit.)
    if (starting && isContractError(err) && err.detail?.waited === true && err.detail.method !== undefined) return { reason: "failed", failure: "error", text, said: this.#gone(START_TIMEOUT) };
    if (starting && isContractError(err) && err.detail?.notTaken !== undefined) {
      this.#failureCode = "bad_request";
      this.#failureDetail = text;
      return { reason: "failed", failure: "error", text, said: CHOOSE_ANOTHER };
    }
    return { reason: "failed", failure: "error", text };
  }

  async interrupt(): Promise<void> {
    this.#opts.stopChildren?.();
    await this.#session?.cancel();
  }

  /** The watchdog found no progress for `limitMs` (10 minutes by default): the turn ends `failed`, `stalled`. */
  async stall(limitMs: number = AGENT_STALL_MS): Promise<void> {
    if (this.#stopping || this.#ended) return;
    this.#stalled = true;
    this.#stalledMs = limitMs;
    await this.#session?.stop();
  }

  /** Whether the person's message can be steered into the running turn now: a turn runs on an agent whose session can. */
  canSteer(): boolean {
    return this.#origin !== undefined && !this.#stopping && !this.#stalled && this.#session?.steer !== undefined && this.#session.canSteer?.() === true;
  }

  /** Whether the agent takes a message mid-turn, as far as its running session says; undefined before it runs. */
  takesMidTurn(): boolean | undefined {
    return this.#session === undefined ? undefined : this.#session.takesMidTurn?.() ?? this.#session.steer !== undefined;
  }

  /** The agent's own commands; undefined before it runs. */
  commands(): readonly AgentCommand[] | undefined { return this.#session?.commands?.(); }

  /** Steers the person's message into the running turn (`canSteer`). A turn that ended meanwhile, or a session that
   *  can't, is `refused`: nothing reached the agent, so the host puts it in line for the next turn. */
  async steer(input: TurnInput): Promise<SteerOutcome> {
    const session = this.#session;
    if (!this.canSteer() || session?.steer === undefined) return "refused";
    let prompt: Awaited<ReturnType<AgentDriverOptions["promptOf"]>>;
    try { prompt = await this.#opts.promptOf(input); } catch { return "refused"; }
    if (!this.canSteer() || this.#session !== session) return "refused";
    try { this.#opts.turnJoined?.(input); } catch { /* an observer never stops a message */ }
    return await session.steer(prompt).catch((): SteerOutcome => "unclear");
  }

  /** `noEffort`: the model has no efforts, so the one kept from the model before went with it. */
  async setModel(model: string, effort?: string): Promise<{ noEffort: true } | void> {
    if (!this.#session) {
      this.#pendingModel = { model, ...(effort === undefined ? {} : { effort }) };
      return;
    }
    const session = this.#session;
    const before = session.configOptions?.().find((o) => o.category === "model")?.currentValue;
    await session.setConfig("model", model);
    if (before !== undefined && before !== model && session.takesEffort?.() === false) return { noEffort: true };
    if (effort === undefined) return;
    try {
      await session.setConfig("effort", effort);
    } catch (err) {
      // Refused whole: it doesn't work on with a model the session isn't said to be on.
      if (before !== undefined && before !== model) await session.setConfig("model", before).catch(() => {});
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.#opts.stopChildren?.();
    this.#cancelIdle();
    this.#stopping = true;
    this.#startOver?.abort();
    await this.#shutdown();
  }

  /** The daemon is closing: the agent's process ends, and the session isn't ended (no `ended`), so a later daemon
   *  can reattach it. */
  async detach(): Promise<void> {
    this.#cancelIdle();
    this.#stopping = true;
    this.#ended = true;
    this.#startOver?.abort();
    this.#offLate?.();
    this.#offLate = undefined;
    if (this.#lettingGo) await this.#lettingGo;
    const s = this.#session ?? (await this.#starting?.catch(() => undefined));
    await s?.stop().catch(() => {});
  }

  /** A failed turn: the agent's process stops and what belonged to it is let go, and the session stays open: the next
   *  turn starts the agent again (by its history if it has said anything, afresh if not). A real end is `#shutdown`'s. */
  async #release(): Promise<void> {
    if (this.#stopping || this.#ended) return;
    const going = this.#letGo().finally(() => { if (this.#lettingGo === gone) this.#lettingGo = undefined; });
    const gone = going.catch(() => {});
    this.#lettingGo = gone;
    await going;
  }

  async #letGo(): Promise<void> {
    const s = this.#session ?? (await this.#starting?.catch(() => undefined));
    this.#offLate?.();
    this.#offLate = undefined;
    this.#session = undefined;
    this.#starting = undefined;
    this.#announced = false;
    this.#stalled = false;
    await s?.stop().catch(() => {});
    this.#opts.released?.();
  }

  async #shutdown(): Promise<void> {
    if (this.#lettingGo) await this.#lettingGo;
    this.#offLate?.();
    this.#offLate = undefined;
    const s = this.#session ?? (await this.#starting?.catch(() => undefined));
    await s?.stop().catch(() => {});
    if (!this.#ended) {
      this.#ended = true;
      this.#opts.ended?.();
    }
  }
}

/** The most one reply's message holds. */
const REPLY_MAX = 200_000;

/** What the record says of an event that isn't said in pieces. */
function recordOf(e: AgentEvent): AgentLogEvent | undefined {
  switch (e.type) {
    case "tool_call":
      return { type: "agent_tool_call", id: e.id, ...(e.parentCallId ? { parentCallId: e.parentCallId } : {}), kind: e.kind, title: e.title, status: e.status, ...(e.rawInput === undefined ? {} : { rawInput: e.rawInput }), ...(e.subagent === undefined ? {} : { subagent: e.subagent }), ...(e.away === true ? { away: true } : {}) };
    case "tool_call_update":
      return { type: "agent_tool_call_update", id: e.id, ...(e.parentCallId ? { parentCallId: e.parentCallId } : {}), status: e.status, ...(e.background === true ? { background: true } : {}), ...(e.refused ? { refused: true } : {}), ...(e.closedByMoss ? { closedByMoss: true } : {}), ...(e.output !== undefined ? { output: e.output } : {}), ...(e.edits !== undefined ? { edits: e.edits } : {}) };
    case "usage":
      return { type: "agent_usage", inputTokens: e.inputTokens, outputTokens: e.outputTokens };
    case "subagent":
      return { type: "agent_subagent", id: e.id, name: e.name, ...(e.model === undefined ? {} : { model: e.model }) };
    case "notice":
      return { type: "agent_notice", text: e.text, warning: e.warning };
    default:
      return undefined;
  }
}

/** Coalesces text and thinking chunks into runs, so the log isn't one record per word. */
class TextRuns {
  #kind: "agent_text" | "agent_thought" | undefined;
  #text = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The thought being shown live: its block's id, and the state that titles it as a runtime's thinking is titled. */
  #block: { id: string; blocks: ThinkingBlocks } | undefined;
  #blocksMade = 0;
  #startedAt = 0;
  #truncated = false;
  /** The reply being said: its id, the pieces recorded so far, and all its text. */
  #reply: { id: string; pieces: number; whole: string } | undefined;
  #repliesMade = 0;

  constructor(
    readonly record: (e: AgentLogEvent) => void,
    readonly ms: number,
    readonly threadId?: string,
  ) {}

  #frame(id: string, phase: ReasoningProgressFrame["phase"], text?: string): ReasoningProgressFrame {
    return {
      type: "system", subtype: "reasoning_progress", block_id: id, phase, kind: "summary",
      ...(text === undefined ? {} : { text }), ...(this.threadId === undefined ? {} : { parent_tool_use_id: this.threadId }),
    };
  }

  /** A thought's chunk: shown live as the runtime's thinking is, kept whole (never cut on the timer) until the kind
   *  switches or the turn ends, so one thought is one block. */
  #thought(text: string): void {
    if (text === "") return;
    if (this.#block === undefined) {
      this.#startedAt = Date.now();
      this.#truncated = false;
      const id = `acp-th-${Date.now().toString(36)}-${++this.#blocksMade}`;
      this.#block = { id, blocks: new ThinkingBlocks(this.threadId ?? "", () => Date.now()) };
      for (const e of this.#block.blocks.start(this.#frame(id, "start"))) this.record(e as unknown as AgentLogEvent);
    }
    const room = THINKING_TEXT_MAX_LENGTH - this.#text.length;
    if (room > 0) this.#text += sliceUnits(text, room);
    if (text.length > room) this.#truncated = true;
    for (const e of this.#block.blocks.delta(this.#frame(this.#block.id, "delta", text))) this.record(e as unknown as AgentLogEvent);
  }

  push(e: AgentEvent): void {
    if (e.type === "text" || e.type === "thought") {
      const kind = e.type === "text" ? "agent_text" : "agent_thought";
      if (this.#kind !== kind) this.flush();
      this.#kind = kind;
      if (kind === "agent_thought") {
        this.#thought(e.text);
        return;
      }
      if (e.text === "") return;
      this.#reply ??= { id: `acp-r-${Date.now().toString(36)}-${++this.#repliesMade}`, pieces: 0, whole: "" };
      this.#reply.whole += e.text;
      this.#text += e.text;
      // A reply is one message of at most this much (then the next words are a new one), so what the host keeps stays bounded.
      if (this.#reply.whole.length >= REPLY_MAX) this.flush();
      else if (this.#text.length >= 4096) this.#piece();
      else this.#timer ??= setTimeout(() => this.#piece(), this.ms);
      return;
    }
    // Only what the person reads in order closes a reply: a tool call or its end, a subagent. Usage and progress don't.
    if (e.type === "tool_call" || (e.type === "tool_call_update" && e.late !== true) || e.type === "subagent" || e.type === "notice") this.flush();
    const made = recordOf(e);
    if (made !== undefined) this.record(made);
  }

  /** The text said since the last piece, recorded as a piece of the open reply (what a crash keeps; the app shows it as
   *  streaming text). The reply stays open. */
  #piece(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#reply === undefined || this.#text === "") return;
    this.#reply.pieces++;
    this.record({ type: "agent_text", text: this.#text, reply: this.#reply.id });
    this.#text = "";
  }

  /** Closes what is open: a thought's block, or a reply (one record if it was said in one piece, else its last piece and
   *  its end with the whole text). */
  flush(): void {
    if (this.#kind === "agent_text" && this.#reply !== undefined) {
      if (this.#timer) clearTimeout(this.#timer);
      this.#timer = undefined;
      if (this.#reply.pieces === 0) {
        if (this.#text !== "") this.record({ type: "agent_text", text: this.#text });
      } else {
        this.#piece();
        this.record({ type: "agent_text_end", reply: this.#reply.id, text: this.#reply.whole });
      }
      this.#reply = undefined;
      this.#kind = undefined;
      this.#text = "";
      return;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#kind && this.#text) this.record(this.#kind === "agent_thought" && this.#block !== undefined ? { type: "agent_thought", text: this.#text, blockId: this.#block.id, ...(this.#truncated ? { truncated: true } : {}), durationMs: Math.max(0, Date.now() - this.#startedAt) } : { type: this.#kind, text: this.#text });
    this.#block = undefined;
    this.#kind = undefined;
    this.#text = "";
  }
}
