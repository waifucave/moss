// One ACP agent session: MOSS's client side of one delegation (spec §9.3, spike S5 §7 "Connection", "Handlers",
// "AgentSession"). It implements the spine's `AgentSession` (packages/core/src/contracts/agent-backend.ts) over a
// JSON-RPC peer, reading the backend's quirks instead of its name.
//
// What it does that the protocol alone doesn't:
// * **Reattach replays are dropped** (S5 edit 8): updates that arrive between a `session/load` or `session/resume` request and
//   its response are counted in `droppedReplay`, marked `replay` on the wire tap (the transcript skips them) and never
//   become events. Only the initial adoption collects display text, separately from live events.
// * **Permissions** go to the host's handler (the ApprovalBroker). The answer is `allow_once`, `reject_once` or
//   `cancelled`, never an "always" (S5 edit 5): a handler that picks one is held to the matching "once" option. An
//   MCP call's server and tool are read from the tool call's structured input where the quirks say (Cursor's
//   `rawInput.providerIdentifier` and `toolName`, which arrive in an update before the request), never the title.
//   Pending requests are answered `cancelled` on a cancel, as ACP requires of a client.
// * **MOSS's own record of each tool call**: a refused call is recorded refused whatever the agent reports
//   (Cursor says `completed`), and calls a cancel leaves open are closed by MOSS (`closedByMoss`).
// * **How a turn ends**: a refusal that ends the turn with no reply (Antigravity reports `end_turn`) is `refusal`; the
//   final text is the agent's text after its last tool call, unchanged; usage is passed on where the agent reports it.
// * **Model and effort** through `session/set_config_option`. Where a choice persists into the user's own settings
//   (Cursor, S5 edit 11), the backend's one record of the user's own selection (`UserSelections`) is set back when the
//   last delegation that changed it ends, after a crash or a restart too (review 10).
// * **Read-only** (spec §9.3 [P], item 78): an agent that acts without asking starts in its read-only mode (Cursor's
//   `ask` or `plan`), or not at all; `setReadOnly` switches it at a later turn when its computer's level changes, and
//   back to the mode it had.
// * **Progress** for the stall watchdog: any message from the agent, stamped on the session's clock. While a
//   permission request waits on the user, the session is waiting on them, not stalled (review 3).
// * **A hostile agent's limits** (review 12): at most `MAX_OPEN_ASKS` permission requests at once (more are refused
//   without a card), a `rawInput` over `MAX_RAW_INPUT_CHARS` is cut to a preview, and requests during a replay are
//   cancelled.
//
// The client advertises neither `fs` nor `terminal`: agents use their own tools, inside their own sandbox (§9.3).
// Reaching the folder tree and Bash under the fence through those doors comes with Gemini CLI, which uses them (M2).
import { isTurnUsage } from "../../usage/counter";
import type { FileEdit, Level, SessionContextFill } from "@waifucave/moss-protocol";
import type {
  AgentCommand, AgentEvent, AgentPermissionAnswer, AgentPermissionAsk, AgentQuirks, AgentSession, AgentSessionState, AgentTurnEnd, AnswerPoint, SessionFork, SteerOutcome,
} from "../../contracts/agent-backend";
import { AGENT_CANCEL_WAIT_MS, AGENT_COMMANDS_MAX } from "../../contracts/agent-backend";
import type { AgentPermissionOption } from "../../contracts/approval-broker";
import type { Clock } from "../../contracts/clock";
import { afterRunning } from "../../clock/running-time";
import { ContractError, Listeners, type Unsubscribe } from "../../contracts/common";
import { historyDetail } from "../../projector/errors";
import { agentFailure, providerOfModel } from "../../projector/failure-words";
import { RPC_INVALID_PARAMS, RPC_METHOD_NOT_FOUND, RpcError, RpcPeer, type JsonRpcMessage } from "@waifucave/clover-agent-sdk/acp";
import { listOutside, type OutsideSession, type OutsideHistory } from "./outside";
import { UserSelections } from "./selections";
import { editsOfCall, linesOfCall, type MadeLines } from "../edits";
import { questionInAsk, readForm, readPage, type AgentForm, type AgentPage, type FormAnswer } from "../agent-questions";
import { modeAbove, type LevelModes } from "../level-modes";
import { ownedByMoss } from "../session-options";
import { metaParentCall, metaToolName, subagentOf } from "../subagents";
import {
  ACP_PROTOCOL_VERSION, type AgentCaps, type ConfigOption, type StdioMcpServer, arr, at, isAuthRequired, obj, pathsOf, readCaps,
  readConfigOptions, readPermissionOptions, readToolStatus, str, textOf, type Obj, type ToolStatus,
} from "@waifucave/clover-agent-sdk/acp";

/** Where the raw wire goes: the transcript, which skips what is marked `replay`. */
export type WireTap = (dir: "in" | "out", msg: JsonRpcMessage, replay: boolean) => void;

/** The process under the session, as the session uses it. */
export interface AgentProcess {
  readonly pid: number;
  readonly exited: Promise<unknown>;
  write(line: string): void;
  onData(fn: (chunk: Uint8Array) => void): void;
  stop(graceMs?: number): Promise<void>;
}

/** MOSS's own record of one tool call. */
export interface ToolCallRecord {
  id: string;
  kind: string;
  title: string;
  status: ToolStatus;
  rawInput?: unknown;
  /** The update's other structured fields (`locations`, `content`), for paths. */
  fields: Obj;
  /** Wall-clock start, for the watchdog's process check (the process table is on wall time). */
  startedAtWall: number;
  decision?: "allowed" | "refused" | "cancelled";
  closedByMoss?: boolean;
  /** The tool's own name, where the `subagents` quirk reads it from the update's `_meta`. */
  toolName?: string;
  /** A step of an agent in the background. */
  away?: true;
  /** The subagent this call started, as last said (§9.5 "Subagents"). */
  subagent?: { name: string; model?: string };
  /** The files it changed, as last said, and its output with them. */
  edits?: FileEdit[];
  output?: string;
}

/** The kinds of picture a prompt carries. */
const IN_PROMPT: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** A picture of the person's message: its data for an agent that takes pictures, and where it lies for one that doesn't. */
export interface PromptPicture { mimeType: string; data: string; n?: number; path?: string }

/** Only the in-process coding worker, while opening a saved session for a waiting message. */
export interface SavedOpening {
  signal: AbortSignal;
  clock: Clock;
  step: string;
  replacing: boolean;
  /** Work may have started, the saved record is missing, or shutdown failed. */
  unsafeToRepeat: boolean;
}

/** Issued by our own deadline only. An error reply, even with identical words, is not silence. */
export class SilentConfig extends ContractError {
  constructor() {
    super("failed", `session/set_config_option got no answer within ${CONFIG_TIMEOUT_MS} ms`, { method: "session/set_config_option" });
  }
}

export interface OpenOptions {
  opening?: SavedOpening;
  /** Nobody waits for it any more: its program is ended. */
  over?: AbortSignal;
  /** Discovery has no prompt or bridge. A load check names just the imported session. */
  listing?: OutsideSession[] | { load: string };
  importHistory?: OutsideHistory;
  quirks: AgentQuirks;
  clock: Clock;
  process: AgentProcess;
  cwd: string;
  /** More folders to work in, for an agent that says it takes them (`sessionCapabilities.additionalDirectories`). */
  folders?: readonly string[];
  mcpServers: StdioMcpServer[];
  /** The bridge's essentials (S5 edit 3): the system prompt where the backend lets a client add to it, else the first
   *  prompt. */
  instructions?: string;
  /** More `_meta` for `session/new`, `load` and `resume`: a sandbox writer's (the Claude adapter's options). */
  meta?: Obj;
  reattach?: { agentSessionId: string };
  /** Start on a copy of another of the agent's sessions. */
  fork?: SessionFork;
  model?: string;
  effort?: string;
  tap?: WireTap;
  clientInfo?: { name: string; version: string };
  /** How long `initialize` and `session/new` may take. */
  startTimeoutMs?: number;
  /** The backend's record of the user's own selections, where a choice persists (`choicePersists`). */
  selections?: { keeper: UserSelections; backend: string };
  /** The agent's read-only mode: the config option, and its values in order of preference (its quirks file's `readOnlyMode`). */
  readOnlyMode?: { option: string; values: readonly string[] };
  /** Start in the read-only mode; the session fails `refused` when the agent offers none of its values. */
  readOnly?: boolean;
  /** Modes the session may not be in, by level (its sandbox writer's): one it starts in, from the user's own settings
   *  (Claude Code's `permissions.defaultMode`), is switched to the floor's `fallback`, or the session fails `refused`.
   *  Held again at every turn against the level then (`setLevel`). */
  modeFloor?: ModeFloorFor;
  /** Which of the agent's own modes fits each level (its quirks file's `levelModes`); set at the start and by `setLevel`. */
  levelModes?: LevelModes;
  /** The session's level at its start, for `modeFloor` and `levelModes`. */
  level?: Level;
  /** How long a mode switch may take to be confirmed (`MODE_CONFIRM_MS`). */
  modeConfirmMs?: number;
  /** For an agent whose permission requests don't name an MCP call's server and tool (`mcpNames: null`), the agent's
   *  own side can: the call's server and tool by its tool call id and the request's own title and kind, or undefined
   *  (moss-code, in the daemon, gives a plugin tool on its own bridge, from the runtime's real tool name). */
  mcpCallOf?: (toolCallId: string, asked: { title?: string; kind?: string }) => { server: string; tool: string } | undefined;
  scripts?: import("../../projector/script-calls").ScriptCalls;
  /** A request MOSS has no answer for; it is answered as not supported. */
  unknownRequest?: (method: string) => void;
  /** What a finished call did to files, for an agent whose updates hold no diff (MOSS's own, `EditWatch`). */
  editsOf?: (toolCallId: string, call: { kind: string; rawInput?: unknown }) => FileEdit[] | undefined;
  /** The lines those edits changed, asked right after `editsOf`. */
  linesOf?: (toolCallId: string) => MadeLines[];
  /** Names each step of the start that ends (`initialize`, `session/new`, ...), for the start's timing line. */
  mark?: (step: string) => void;
}

/** A writer's mode floor at a level (absent: the strictest). */
export type ModeFloorFor = (level: Level | undefined) => ModeFloor;

/** Modes a session may not be in, and the one to switch to instead. */
export interface ModeFloor {
  /** Only these modes, where given: the ones the live gates showed keep the sandbox (a mode that is a sandbox preset of
   *  its own may replace the writer's profile). Empty: none yet, so no session holds the floor. With a list, a session
   *  that reports no mode isn't counted on either. */
  allowed?: readonly string[];
  /** Never these modes. */
  refused?: readonly string[];
  /** The mode a refused one is switched to; none: no switch is tried, and the session is refused or ended. */
  fallback?: string;
}

/** Whether a floor allows a mode. */
export function floorAllows(floor: ModeFloor, mode: string): boolean {
  return (floor.allowed === undefined || floor.allowed.includes(mode)) && !(floor.refused ?? []).includes(mode);
}

/** How long an agent has to confirm a mode the floor switched it to (its `current_mode_update`) before a running turn is
 *  cancelled, or a session between turns ended. */
export const MODE_CONFIRM_MS = 5_000;

/** The most permission requests one agent may have open at once; more wait for their place. */
export const MAX_OPEN_ASKS = 8;
/** A tool call's `rawInput` longer than this, as JSON, is kept as a preview. */
export const MAX_RAW_INPUT_CHARS = 256 * 1024;

export const CLIENT_INFO = { name: "moss", title: "MOSS", version: "0.0.0" };
const DEFAULT_START_TIMEOUT_MS = 120_000;
const CONFIG_TIMEOUT_MS = 30_000;
/** How long a steer waits for the agent's answer before it counts as unclear (never sent again). */
export const STEER_TIMEOUT_MS = 30_000;

interface Turn {
  /** Text since the last tool call: the final text. */
  text: string;
  abort: AbortController;
  toolIds: Set<string>;
  /** The last permission answer was a refusal, and no text came after it. */
  endedOnRefusal: boolean;
  usage?: { inputTokens: number; outputTokens: number };
  /** The context the agent last said it uses in this turn (`usage_update`'s `used`). */
  contextTokens?: number;
}

/** What MOSS's own agent does beside ACP (`moss-code/mid-turn.ts`). */
export interface InProcessAgent {
  /** The agent has begun a turn of its own (background work ended), held until one of the session's covers it. */
  onLate(fn: () => void): Unsubscribe;
  hasLate(): boolean;
  /** The background tasks that answer is about, by id. */
  lateTasks?(): readonly string[];
  /** The next prompt is only that turn's. */
  takeLate(): void;
  canSteer(): boolean;
  steer(text: string, images?: PromptPicture[]): Promise<SteerOutcome>;
  compact(signal: AbortSignal): Promise<{ compacted: boolean; nothing?: true }>;
  contextUsage(): Promise<SessionContextFill | null>;
  /** The model it was started on, by its key. */
  model?: string;
}

/** The request agents take a message mid-turn by; one that has it says so at `initialize`. */
const STEERING = "_session/steering";

/** An agent's own commands, held to what a menu shows: a name of one word, its sentence, what may follow it. */
export function readCommands(raw: unknown): AgentCommand[] {
  const out = new Map<string, AgentCommand>();
  for (const c of arr(raw)) {
    const o = obj(c);
    const name = str(o?.["name"])?.replace(/^\//, "") ?? "";
    if (out.size >= AGENT_COMMANDS_MAX || name === "" || name.length > 128 || /[\s\p{C}]/u.test(name) || out.has(name)) continue;
    const line = (v: unknown, max: number) => (str(v) ?? "").replace(/[\s\p{C}]+/gu, " ").trim().slice(0, max);
    const hint = line(obj(o?.["input"])?.["hint"], 200);
    out.set(name, { name, description: line(o?.["description"], 500), ...(hint === "" ? {} : { hint }) });
  }
  return [...out.values()];
}

/** ACP's plan mode, by the name every agent that has one gives it. */
const PLAN_MODE = { option: "mode", values: ["plan"] } as const;

export class AcpAgentSession implements AgentSession {
  #saysSteering = false;
  #inProcess: InProcessAgent | undefined;
  /** The model set since (`setConfig`). */
  #model: string | undefined;
  #commands: readonly AgentCommand[] = [];
  readonly #quirks: AgentQuirks;
  readonly #clock: Clock;
  readonly #proc: AgentProcess;
  readonly #peer: RpcPeer;
  readonly #events = new Listeners<AgentEvent>();
  readonly #calls = new Map<string, ToolCallRecord>();
  #agentSessionId = "";
  #state: AgentSessionState = "starting";
  #opening: SavedOpening | undefined;
  #caps: AgentCaps | undefined;
  #config: ConfigOption[] = [];
  #labels = new Map<string, { name?: string; values: Map<string, string> }>();
  /** Its model option, where it lists its models apart (`#takeModels`): the same object as in `#config`. */
  #modelsApart: ConfigOption | undefined;
  /** The backend's record of the user's own selections, and the options this session changed. */
  readonly #selections: { keeper: UserSelections; backend: string };
  readonly #held = new Set<string>();
  /** Permission requests waiting on their answer. */
  #asking = 0;
  readonly #readOnlyMode: { option: string; values: readonly string[] } | undefined;
  /** The mode `setReadOnly` switches to now: the backend's read-only one, or while the session plans the agent's plan mode. */
  #heldMode: { option: string; values: readonly string[] } | undefined;
  #planning = false;
  readonly #modeFloor: ModeFloorFor | undefined;
  readonly #levelModes: LevelModes | undefined;
  /** The mode it was last asked into and answered for without naming any since. `#modes.current` stays the last one it named: what
   *  the level and the floor hold it to. */
  #modeAsked: string | undefined;
  /** How often it has named its mode. */
  #modeWords = 0;
  /** The mode it began in, its own default: where it goes back to at a level it lists no mode for. */
  #ownMode: string | undefined;
  #levelWork: Promise<void> = Promise.resolve();
  #level: Level | undefined;
  readonly #modeConfirmMs: number;
  readonly #mcpCallOf: OpenOptions["mcpCallOf"];
  readonly #scripts: OpenOptions["scripts"];
  readonly #unknownRequest: OpenOptions["unknownRequest"];
  readonly #away = new Set<string>();
  /** Agents in the background whose question waits for its place (`MAX_OPEN_ASKS`). */
  readonly #askNext: (() => void)[] = [];
  readonly #editsOf: OpenOptions["editsOf"];
  readonly #linesOf: OpenOptions["linesOf"];
  readonly #root: string;
  /** Waiting on the agent's `current_mode_update`. */
  readonly #modeWaiters = new Set<() => void>();
  #readOnly = false;
  /** The mode before the read-only one, to switch back to. */
  #modeBefore: string | undefined;
  #ownModel: string | undefined;
  /** ACP's session modes (`modes` at `session/new`, `current_mode_update`), for agents that offer no `mode` option. */
  #modes: { available: string[]; current?: string } | undefined;
  #permission: ((ask: AgentPermissionAsk, childSignal?: AbortSignal) => Promise<AgentPermissionAnswer>) | undefined;
  #question: ((form: AgentForm, signal: AbortSignal | undefined) => Promise<FormAnswer>) | undefined;
  #page: ((page: AgentPage, signal: AbortSignal | undefined) => Promise<boolean>) | undefined;
  #turn: Turn | undefined;
  #turnDone: Promise<unknown> | undefined;
  #replaying = false;
  #import?: OutsideHistory;
  #stopping = false;
  #exited = false;
  /** Its link is closed: it was stopped, or its program ended. */
  readonly #gone = new AbortController();
  /** Ended by a Stop, new with the next prompt: what it asks for with no turn running is answered `cancelled` in between. */
  #apart = new AbortController();
  #lastProgress: number;
  #preamble: string | undefined;
  /** Updates a load or replaying resume sent, dropped (S5 edit 8). */
  droppedReplay = 0;
  reattachedWith: "resume" | "load" | undefined;

  private constructor(opts: OpenOptions) {
    this.#quirks = opts.quirks;
    this.#clock = opts.clock;
    this.#proc = opts.process;
    this.#lastProgress = opts.clock.now();
    this.#selections = opts.selections ?? { keeper: new UserSelections(), backend: "agent" };
    this.#readOnlyMode = opts.readOnlyMode;
    this.#heldMode = opts.readOnlyMode;
    this.#modeFloor = opts.modeFloor;
    this.#levelModes = opts.levelModes;
    this.#level = opts.level;
    this.#modeConfirmMs = opts.modeConfirmMs ?? MODE_CONFIRM_MS;
    this.#mcpCallOf = opts.mcpCallOf;
    this.#scripts = opts.scripts;
    this.#unknownRequest = opts.unknownRequest;
    this.#editsOf = opts.editsOf;
    this.#linesOf = opts.linesOf;
    this.#root = opts.cwd;
    const tap = opts.tap;
    this.#peer = new RpcPeer({
      write: (line) => this.#proc.write(line),
      tap: (dir, msg) => {
        if (dir === "in") this.#lastProgress = this.#clock.now();
        tap?.(dir, msg, dir === "in" && this.#replaying && msg.method === "session/update");
      },
      onRequest: (method, params) => this.#onRequest(method, params),
      onNotification: (method, params) => {
        if (method === "session/update") this.#onUpdate(params);
      },
      onClose: () => this.#gone.abort(),
    });
    const clean = firstWords();
    this.#proc.onData((chunk) => { const c = clean(chunk); if (c !== undefined) this.#peer.feed(c); });
    void this.#proc.exited.then(() => {
      this.#exited = true;
      // No live session to set the user's selection back through: the record stays for the next delegation.
      if (!this.#stopping) this.#release(false);
      this.#peer.close(new ContractError("closed", "the agent's process exited"));
      if (!this.#stopping && this.#state !== "stopped") this.#state = "failed";
    });
  }

  /** Starts the ACP session on a launched process: `initialize`, then `session/new` or a reattach, then model and
   *  effort. A signed-out agent fails `sign_in`; the user signs in to it themselves, never through MOSS. */
  static async open(opts: OpenOptions): Promise<AcpAgentSession> {
    const s = new AcpAgentSession(opts);
    const opening = opts.opening;
    s.#opening = opening;
    const stopped = opening && Promise.withResolvers<void>();
    const cancel = () => {
      s.#peer.close(new ContractError("closed", "The opening was stopped."));
      stopped?.resolve();
    };
    opening?.signal.addEventListener("abort", cancel, { once: true });
    opts.over?.addEventListener("abort", cancel, { once: true });
    try {
      if (opening?.signal.aborted || opts.over?.aborted) cancel();
      await s.#start(opts);
      return s;
    } catch (err) {
      s.#stopping = true;
      s.#state = "failed";
      s.#peer.close();
      if (opening) opening.step = "the worker to close";
      const closed = opts.process.stop().catch(() => { if (opening) opening.unsafeToRepeat = true; });
      // Only Stop can leave the shutdown draining. The embedded host also fences the next start on worker exit.
      if (stopped) await Promise.race([closed, stopped.promise]);
      else await closed;
      throw err;
    } finally {
      opening?.signal.removeEventListener("abort", cancel);
      opts.over?.removeEventListener("abort", cancel);
      s.#opening = undefined;
    }
  }

  get agentSessionId(): string {
    return this.#agentSessionId;
  }

  get pid(): number {
    return this.#proc.pid;
  }

  get caps(): AgentCaps | undefined {
    return this.#caps;
  }

  /** The tool calls still running, for the stall watchdog. */
  openCalls(): ToolCallRecord[] {
    return [...this.#calls.values()].filter((c) => c.status === "pending" || c.status === "in_progress");
  }

  toolCall(id: string): ToolCallRecord | undefined {
    return this.#calls.get(id);
  }

  configOptions(): readonly ConfigOption[] {
    return this.#config;
  }

  ownModel(): string | undefined {
    return this.#ownModel;
  }

  /** The options as the agent names them: its own name for each option and each value (the SDK's `ConfigOption` keeps
   *  only ids), for a picker. Read from the same answers as `configOptions`. */
  optionLabels(): ReadonlyMap<string, { name?: string; values: ReadonlyMap<string, string> }> {
    return this.#labels;
  }

  /** The config options an answer carries, and their names. */
  #takeConfig(given: unknown): void {
    const raw = ungrouped(given);
    const read = readConfigOptions(raw);
    if (read === undefined) return;
    this.#config = this.#modelsApart === undefined || read.some((c) => c.category === "model") ? read : [...read, this.#modelsApart];
    const list = Array.isArray(obj(raw)?.["configOptions"]) ? (obj(raw)!["configOptions"] as unknown[]) : Array.isArray(raw) ? raw : [];
    const labels = new Map<string, { name?: string; values: Map<string, string> }>();
    for (const o of list.slice(0, 64)) {
      const c = obj(o);
      const id = str(c?.["id"]);
      if (id === undefined || id === "") continue;
      const values = new Map<string, string>();
      for (const v of (Array.isArray(c?.["options"]) ? (c!["options"] as unknown[]) : []).slice(0, 512)) {
        const x = obj(v);
        const value = str(x?.["value"]);
        const name = str(x?.["name"]);
        if (value !== undefined && name !== undefined && name.length <= 120) values.set(value, name);
      }
      const name = str(c?.["name"]);
      labels.set(id, { ...(name !== undefined && name.length <= 120 ? { name } : {}), values });
    }
    if (this.#modelsApart !== undefined && !labels.has(this.#modelsApart.id)) labels.set(this.#modelsApart.id, this.#labels.get(this.#modelsApart.id) ?? { values: new Map() });
    this.#labels = labels;
  }

  /** The models of an agent that lists them apart from its options (ACP's `models`, set by `session/set_model`: Gemini CLI), as its model
   *  option. Only where it reports no such option. */
  #takeModels(raw: unknown): void {
    const said = obj(raw);
    if (said === undefined || this.#config.some((c) => c.category === "model")) return;
    const models = arr(said["availableModels"]).slice(0, 512).flatMap((m) => { const id = str(obj(m)?.["modelId"]); return id ? [{ id, name: str(obj(m)?.["name"]) }] : []; });
    if (models.length === 0) return;
    const current = str(said["currentModelId"]);
    this.#modelsApart = { id: this.#quirks.config.modelOption ?? "model", category: "model", ...(current ? { currentValue: current } : {}), values: models.map((m) => m.id) };
    this.#config = [...this.#config, this.#modelsApart];
    this.#labels.set(this.#modelsApart.id, { values: new Map(models.flatMap((m) => (m.name !== undefined && m.name.length <= 120 ? [[m.id, m.name] as const] : []))) });
  }

  state(): AgentSessionState {
    return this.#state;
  }

  lastProgressAt(): number {
    return this.#lastProgress;
  }

  /** A permission request is waiting on its answer (a card, for the user): the watchdog doesn't count the wait. */
  waitingOnUser(): boolean {
    return this.#asking > 0;
  }

  onPermission(fn: (ask: AgentPermissionAsk, childSignal?: AbortSignal) => Promise<AgentPermissionAnswer>): void {
    this.#permission = fn;
  }

  /** Who answers its questions (`agent-questions.ts`), and its pages to open. With nobody, both are declined. */
  onQuestion(fn: (form: AgentForm, signal: AbortSignal | undefined) => Promise<FormAnswer>): void { this.#question = fn; }
  onPage(fn: (page: AgentPage, signal: AbortSignal | undefined) => Promise<boolean>): void { this.#page = fn; }

  onEvent(fn: (event: AgentEvent) => void): Unsubscribe {
    return this.#events.add(fn);
  }

  async #start(opts: OpenOptions): Promise<void> {
    const timeoutMs = opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    const init = await this.#call("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      // (Its questions come as forms, which an agent that can't send one leaves out or squeezes into a permission request.)
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {}, url: {} } },
      clientInfo: opts.clientInfo ? { ...CLIENT_INFO, ...opts.clientInfo } : CLIENT_INFO,
    }, timeoutMs);
    opts.mark?.("acp.initialize");
    const caps = readCaps(init);
    this.#caps = caps;
    this.#saysSteering = obj(obj(obj(init)?.["_meta"])?.["steering"])?.["supported"] === true;
    if (caps.protocolVersion !== undefined && caps.protocolVersion !== ACP_PROTOCOL_VERSION) {
      throw new ContractError("refused", `the agent speaks ACP version ${caps.protocolVersion}; MOSS speaks ${ACP_PROTOCOL_VERSION}`);
    }
    if (opts.listing) {
      if (!Array.isArray(opts.listing)) {
        if (!this.#quirks.sessions.load.supported || !caps.loadSession) throw new ContractError("refused", "This agent cannot open a saved session.");
        this.#agentSessionId = opts.listing.load;
        this.#replaying = true;
        try {
          await this.#call("session/load", { sessionId: this.#agentSessionId, cwd: opts.cwd, mcpServers: [] }, timeoutMs);
        } finally {
          this.#replaying = false;
        }
        return;
      }
      const capabilities = obj(obj(init)?.agentCapabilities);
      if (!this.#quirks.sessions.list || !caps.loadSession || !obj(obj(capabilities?.sessionCapabilities)?.list)) {
        throw new ContractError("refused", "This agent does not offer both session listing and loading.");
      }
      opts.listing.push(...await listOutside(params => this.#call("session/list", params, timeoutMs)));
      return;
    }
    const promptMeta = this.#systemPromptMeta(opts.instructions);
    if (opts.instructions && !promptMeta) this.#preamble = opts.instructions;
    const meta = promptMeta || opts.meta ? mergeMeta(promptMeta ?? {}, opts.meta ?? {}) : undefined;
    const takesFolders = obj(obj(obj(init)?.["agentCapabilities"])?.["sessionCapabilities"])?.["additionalDirectories"] != null;
    const base = { cwd: opts.cwd, ...(takesFolders && opts.folders?.length ? { additionalDirectories: [...opts.folders] } : {}), mcpServers: opts.mcpServers, ...(meta ? { _meta: meta } : {}) };
    let result: unknown;
    if (opts.reattach) {
      const q = this.#quirks.sessions;
      const honestResume = !opts.importHistory && q.resume.supported && !q.resume.replays && caps.resume;
      const load = q.load.supported && caps.loadSession;
      if (!honestResume && !load) throw new ContractError("refused", "this agent can't reattach to a session", { reopens: false });
      this.#agentSessionId = opts.reattach.agentSessionId;
      this.reattachedWith = honestResume ? "resume" : "load";
      this.#import = opts.importHistory;
      this.#replaying = true;
      try {
        result = await this.#call(honestResume ? "session/resume" : "session/load", { sessionId: this.#agentSessionId, ...base }, timeoutMs);
      } finally {
        this.#import = undefined;
        this.#replaying = false;
      }
      // A later prompt is the agent's next turn; the bridge's essentials are already in its history.
      opts.importHistory?.check();
      if (!opts.importHistory) this.#preamble = undefined;
    } else {
      const { fork } = opts;
      if (fork !== undefined && (this.#quirks.sessions.fork === undefined || !obj(obj(obj(obj(init)?.["agentCapabilities"])?.["sessionCapabilities"])?.["fork"]))) {
        throw new ContractError("refused", "The installed version of this agent can't copy a conversation. Update it, then try again.");
      }
      const method = fork === undefined ? "session/new" : "session/fork";
      result = await this.#call(method, fork === undefined ? base : { ...base, sessionId: fork.from, ...(fork.at === undefined ? {} : { _meta: mergeMeta(meta ?? {}, forkPointMeta(fork.at)) }) }, timeoutMs);
      const id = str(obj(result)?.["sessionId"]);
      if (!id) throw new ContractError("failed", `the agent answered ${method} without a session id`);
      this.#agentSessionId = id;
    }
    opts.mark?.(opts.reattach ? "acp.session-resume" : opts.fork ? "acp.session-fork" : "acp.session-new");
    this.#takeConfig(obj(result)?.["configOptions"]);
    this.#takeModels(obj(result)?.["models"]);
    const modes = obj(obj(result)?.["modes"]);
    if (modes) {
      const available = (Array.isArray(modes["availableModes"]) ? modes["availableModes"] : []).map((m) => str(obj(m)?.["id"])).filter((x): x is string => !!x);
      const current = str(modes["currentModeId"]);
      this.#modes = { available, ...(current ? { current } : {}) };
    }
    await this.#setBackLeftovers();
    // What the agent chose for a new session, before MOSS sets anything: its own default.
    if (!opts.reattach) this.#ownModel = this.#config.find((c) => (this.#quirks.config.modelOption !== null && c.id === this.#quirks.config.modelOption) || c.category === "model")?.currentValue;
    this.#ownMode = this.#currentModes()[0];
    if (this.#modeFloor) await this.#holdModeFloor(this.#modeFloor(this.#level));
    if (opts.readOnly) await this.setReadOnly(true);
    // One it doesn't take (gone since it was chosen) is said as that: nothing but another choice helps.
    const choose = (option: "model" | "effort", value: string) => this.setConfig(option, value).catch((err: unknown) => {
      throw err instanceof ContractError && err.code === "failed" && err.detail?.code !== undefined && err.detail.waited !== true ? new ContractError("failed", err.message, { ...err.detail, notTaken: option }) : err;
    });
    if (opts.model !== undefined) await choose("model", opts.model);
    // (One kept from an earlier model goes with no model that has none: the agent then reports no such option.)
    if (opts.effort !== undefined && this.takesEffort()) await choose("effort", opts.effort);
    // Its mode for the level after its model: some modes are there with some models only (Claude Code's auto).
    if (this.#levelModes && this.#level !== undefined) await this.#holdLevelModes(this.#levelModes, this.#level);
    opts.mark?.("acp.settings");
    this.#state = "ready";
  }

  #systemPromptMeta(instructions: string | undefined): Obj | undefined {
    if (!instructions) return undefined;
    switch (this.#quirks.mcp.systemPromptChannel) {
      case "_meta.antigravity.systemPrompt.append":
        return this.#caps?.systemPromptAppend ? { antigravity: { systemPrompt: { append: instructions } } } : undefined;
      case "_meta.systemPrompt":
        return { systemPrompt: { append: instructions } };
      default:
        // `acp.systemPrompt` is a draft field no agent S5 ran offers; the first prompt carries the essentials.
        return undefined;
    }
  }

  /** A request whose error answer becomes a contract error: `sign_in` when the agent needs its own login. */
  async #call(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const opening = this.#opening;
    if (opening) {
      const id = obj(params)?.["configId"];
      opening.step = method + (id === "model" || id === "thought_level" || id === "mode" ? ` (${id})` : "");
    }
    try {
      if (opening && method === "session/set_config_option") {
        const deadline = new AbortController();
        const cancelTimeout = afterRunning(CONFIG_TIMEOUT_MS, () => deadline.abort(new SilentConfig()), opening.clock);
        try {
          return await this.#peer.request(method, params, { signal: deadline.signal });
        } finally {
          cancelTimeout();
        }
      }
      return await this.#peer.request(method, params, timeoutMs === undefined ? {} : { timeoutMs });
    } catch (err) {
      if (err instanceof RpcError) {
        if (isAuthRequired(err, this.#quirks.auth.requiredError)) {
          throw new ContractError("sign_in", "this agent needs its own sign-in: sign in to it yourself, then try again", { method });
        }
        if (timeoutMs !== undefined && err.message === `${method} got no answer within ${timeoutMs} ms`) throw new ContractError("failed", err.message, { method, code: err.code, waited: true });
        throw new ContractError("failed", `the agent refused ${method}: ${err.message}`, { method, code: err.code });
      }
      if (err instanceof ContractError) throw err;
      throw new ContractError(this.#exited ? "closed" : "failed", err instanceof Error ? err.message : String(err), { method });
    }
  }

  async prompt(input: { text: string; images?: PromptPicture[]; late?: boolean }): Promise<AgentTurnEnd> {
    if (this.#state === "stopped" || this.#state === "failed") throw new ContractError("closed", "the agent's session has ended");
    if (this.#state === "prompting" || this.#state === "cancelling") throw new ContractError("conflict", "a turn is running; the host queues the next prompt");
    if (this.#state === "starting") throw new ContractError("conflict", "the agent is still starting");
    // A mode the agent switched itself into since (a `current_mode_update`) is held to the floor before each turn.
    if (this.#modeFloor) await this.#holdFloorOrStop();
    if (this.#apart.signal.aborted) this.#apart = new AbortController();
    const turn: Turn = { text: "", abort: new AbortController(), toolIds: new Set(), endedOnRefusal: false };
    this.#turn = turn;
    this.#state = "prompting";
    const said = this.#withPictures(input);
    const text = this.#preamble ? `${this.#preamble}\n\n---\n\n${said}` : said;
    this.#preamble = undefined;
    const blocks: Obj[] = [{ type: "text", text }];
    if (this.#caps?.image) for (const img of input.images ?? []) if (IN_PROMPT.has(img.mimeType)) blocks.push({ type: "image", mimeType: img.mimeType, data: img.data });
    if (input.late === true) this.#inProcess?.takeLate();
    const run = (async (): Promise<AgentTurnEnd> => {
      let stopReason: AgentTurnEnd["stopReason"];
      let errorText: string | undefined;
      try {
        const result = obj(await this.#peer.request("session/prompt", { sessionId: this.#agentSessionId, prompt: blocks }));
        stopReason = mapStopReason(str(result?.["stopReason"]));
        const usage = obj(result?.["usage"]);
        const inTok = usage ? Number(usage["inputTokens"]) : NaN;
        const outTok = usage ? Number(usage["outputTokens"]) : NaN;
        if (this.#quirks.turns.reportsUsage && Number.isFinite(inTok) && Number.isFinite(outTok)) {
          turn.usage = { inputTokens: inTok, outputTokens: outTok };
          this.#emit({ type: "usage", inputTokens: inTok, outputTokens: outTok });
        }
      } catch (err) {
        if (this.#stopping || turn.abort.signal.aborted) stopReason = "cancelled";
        else if (err instanceof RpcError && isAuthRequired(err, this.#quirks.auth.requiredError)) {
          throw new ContractError("sign_in", "this agent needs its own sign-in: sign in to it yourself, then try again");
        } else if (this.#exited || this.#peer.closed || (err instanceof ContractError && err.code === "closed")) {
          throw new ContractError("closed", "the agent's process exited during the turn", { crashed: true });
        } else {
          stopReason = "error";
          errorText = err instanceof Error ? err.message : String(err);
        }
      }
      if (stopReason === "end_turn" && this.#quirks.turns.refusal === "ends-turn" && turn.endedOnRefusal) stopReason = "refusal";
      if (stopReason === "cancelled") this.#closeOpenCalls(turn);
      const failed = errorText ? agentFailure(errorText, this.#asks()) : undefined;
      const detail = failed?.code === "malformed_request" ? historyDetail(errorText) : undefined;
      return { stopReason, text: turn.text || (errorText ?? ""), ...(failed ? { said: failed.words, ...(failed.code === undefined ? {} : { failureCode: failed.code }), ...(detail === undefined ? {} : { failureDetail: detail }), ...(turn.text ? { error: errorText } : {}) } : {}), ...(turn.usage ? { usage: turn.usage } : {}), ...(turn.contextTokens === undefined ? {} : { contextTokens: turn.contextTokens }) };
    })();
    this.#turnDone = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      turn.abort.abort();
      if (this.#turn === turn) {
        this.#scripts?.clear();
        this.#turn = undefined;
      }
      if (this.#state === "prompting" || this.#state === "cancelling") this.#state = this.#exited || this.#stopping ? "failed" : "idle";
    }
  }

  /** The person's message into the running turn (`turns.steering`: Codex's adapter's `_session/steering`). Asked to leave an
   *  idle session alone (`idleBehavior: "promptRequired"`), so it never starts a turn MOSS isn't running. `delivered` when
   *  the agent took it (`injected`, or `startedNewTurn`); `refused` when it took nothing (`failed`, `promptRequired`, an
   *  error answer, or no turn running here); `unclear` when no answer came (the time ran out, the link dropped): it may
   *  have reached the agent, so it is never sent again. Never throws. */
  canSteer(): boolean {
    return this.takesMidTurn() && this.#state === "prompting" && this.#turn !== undefined && !this.#peer.closed;
  }

  /** Whether it takes a message while it works, running or not: the agent said so as it started (`_meta.steering.supported`), its quirks
   *  name the way, or MOSS's own agent runs in this process. */
  takesMidTurn(): boolean {
    return this.#inProcess?.canSteer() ?? (this.#quirks.turns.steering !== undefined || this.#saysSteering);
  }

  /** MOSS's own agent: what the person says mid-turn and a compaction go to its runtime itself, not over ACP. */
  serveInProcess(o: InProcessAgent): void { this.#inProcess = o; }
  /** The provider MOSS's own agent asks now; another maker's agent doesn't say. */
  #asks(): string | undefined {
    const model = this.#inProcess === undefined ? undefined : this.#model ?? this.#inProcess.model;
    return model === undefined ? undefined : providerOfModel(model);
  }

  /** The agent the call `id` sent off works in the background from now on, or has ended. */
  agentAway(id: string, on: boolean): void { if (on) this.#away.add(id); else this.#away.delete(id); }
  /** Whether the call `id` is a step of an agent in the background. */
  ofAgentAway(id: string): boolean { const by = this.#scripts?.agentOf(id); return by !== undefined && (this.#away.has(by) || this.ofAgentAway(by)); }

  /** Of a step of an agent in the background: what the session itself did to send it off (its call; of many at once, their task), through the agents that sent
   *  each other off. */
  sentOffBy(id: string | undefined): string | undefined {
    if (id === undefined || !this.ofAgentAway(id)) return undefined;
    let by = this.#scripts!.agentOf(id)!;
    for (let up = this.#scripts!.agentOf(by); up !== undefined; up = this.#scripts!.agentOf(by)) by = up;
    return by;
  }

  /** What `driver.ts` starts a turn for (MOSS's own agent's alone). */
  onLate(fn: () => void): Unsubscribe { return this.#inProcess?.onLate(fn) ?? (() => {}); }
  hasLate(): boolean { return this.#inProcess?.hasLate() ?? false; }
  lateTasks(): readonly string[] { return this.#inProcess?.lateTasks?.() ?? []; }

  /** Compacts the idle conversation now (MOSS's own agent's alone). */
  async compact(signal: AbortSignal): Promise<{ compacted: boolean; nothing?: true }> {
    return await this.#inProcess?.compact(signal) ?? { compacted: false };
  }

  /** What fills its context (MOSS's own agent's alone). */
  get contextUsage(): (() => Promise<SessionContextFill | null>) | undefined {
    const own = this.#inProcess;
    return own === undefined ? undefined : () => own.contextUsage();
  }

  /** The commands the agent last said it takes, written after a `/` (ACP's `available_commands_update`). */
  commands(): readonly AgentCommand[] { return this.#commands; }

  /** The words, and where each picture lies for an agent that takes none in its prompt: it opens them with its own tools, as a
   *  bot does. One of a kind no prompt carries (an iPhone's HEIC) is named for any agent. MOSS's own agent sees the picture and is
   *  told as well: the file may be what the person wants used. */
  #withPictures(input: { text: string; images?: PromptPicture[] }): string {
    const named = (input.images ?? []).flatMap((img, i) => (this.#inProcess === undefined && this.#caps?.image && IN_PROMPT.has(img.mimeType) ? [] : [img.path === undefined ? `[Image #${img.n ?? i + 1} couldn't be put where you can open it.]` : `[Image #${img.n ?? i + 1}: ${img.path}]`]));
    const extra = named.filter((line) => !input.text.includes(line));
    return extra.length === 0 ? input.text : `${input.text}\n\n${extra.join("\n")}`;
  }

  async steer(input: { text: string; images?: PromptPicture[] }): Promise<SteerOutcome> {
    if (!this.canSteer()) return "refused";
    if (this.#inProcess !== undefined) {
      const images = this.#caps?.image ? input.images?.filter((img) => IN_PROMPT.has(img.mimeType)) : undefined;
      return this.#inProcess.steer(this.#withPictures(input), images);
    }
    const method = this.#quirks.turns.steering ?? STEERING;
    const blocks: Obj[] = [{ type: "text", text: this.#withPictures(input) }];
    if (this.#caps?.image) for (const img of input.images ?? []) if (IN_PROMPT.has(img.mimeType)) blocks.push({ type: "image", mimeType: img.mimeType, data: img.data });
    const gaveUp = new AbortController();
    const cancelTimeout = afterRunning(STEER_TIMEOUT_MS, () => gaveUp.abort(new Error("no answer in time")), this.#clock);
    try {
      const result = obj(await this.#peer.request(method, { sessionId: this.#agentSessionId, prompt: blocks, _meta: { steering: { idleBehavior: "promptRequired" } } }, { signal: gaveUp.signal }));
      const outcome = str(result?.["outcome"]);
      if (outcome === "injected" || outcome === "startedNewTurn") return "delivered";
      if (outcome === "failed" || outcome === "promptRequired") return "refused";
      return "unclear";
    } catch (err) {
      // An error answer is the agent's word that it took nothing; anything else (the time, the link) says nothing.
      return err instanceof RpcError ? "refused" : "unclear";
    } finally {
      cancelTimeout();
    }
  }

  async cancel(): Promise<void> {
    this.#apart.abort();
    const turn = this.#turn;
    if (this.#state !== "prompting" || !turn) return;
    this.#state = "cancelling";
    this.#peer.notify("session/cancel", { sessionId: this.#agentSessionId });
    // Pending permission requests are answered `cancelled` (ACP requires it of a client).
    turn.abort.abort();
    const done = this.#turnDone;
    if (!done) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([done, new Promise((r) => (timer = setTimeout(r, AGENT_CANCEL_WAIT_MS)))]);
    clearTimeout(timer);
    // Another maker's agent that doesn't end its turn when told to is ended itself: it would work on after the Stop, and take no other message.
    // (MOSS's own holds its background work too: only the next message ends it, where it still hangs then.)
    if (this.#turn === turn && !this.#stopping && this.#inProcess === undefined) await this.stop();
  }

  /** Whether an effort can be set on the model in use: the agent reports an option for it (one that reports no options at all has the one its
   *  plugin names). An adapter leaves it out for a model with no efforts. */
  takesEffort(): boolean {
    const q = this.#quirks.config;
    if (q.effortInModel) return false;
    return this.#config.length === 0 ? q.effortOption !== null : this.#config.some((c) => c.id === q.effortOption || c.category === "thought_level");
  }

  async setConfig(option: "model" | "effort", value: string): Promise<void> {
    if (this.#state === "stopped" || this.#state === "failed") throw new ContractError("closed", "the agent's session has ended");
    const q = this.#quirks.config;
    const category = option === "model" ? "model" : "thought_level";
    // (One the plugin names none for is set where the agent reports one, as it is offered there: `reportedModels`.)
    const named = (option === "model" ? q.modelOption : q.effortOption) ?? (option === "effort" && q.effortInModel ? undefined : this.#config.find((c) => c.category === category)?.id);
    if (named === undefined) {
      throw new ContractError("refused", `this agent takes no ${option} option${option === "effort" && q.effortInModel ? "; its effort is part of the model" : ""}`);
    }
    // The id sent is the AGENT'S OWN id for that option: the one the plugin names when the agent reports an option under it,
    // else the reported option of that category. A plugin may name the category where the agent's id differs: Codex reports
    // its effort as `reasoning_effort` in the category `thought_level`, and a set under `thought_level` is refused as invalid
    // params, which failed every turn of a session that had an effort (the owner's installed build, 2026-11-23).
    const reported = this.#config.find((c) => c.id === named) ?? this.#config.find((c) => c.category === category);
    if (reported !== undefined && reported === this.#modelsApart) {
      if (!reported.values.includes(value)) throw new ContractError("failed", `the agent has no model ${value.slice(0, 128)}`, { method: "session/set_model", code: RPC_INVALID_PARAMS });
      await this.#call("session/set_model", { sessionId: this.#agentSessionId, modelId: value }, CONFIG_TIMEOUT_MS);
      reported.currentValue = value;
    } else await this.#setOption(reported?.id ?? named, value);
    if (option !== "model") return;
    this.#model = value;
    // A model without the mode it was in takes the agent to another (Claude Code: out of `auto`, into `acceptEdits`): the level's own again, at once.
    if (this.#level !== undefined && this.#state !== "starting" && this.#pastLevel(this.#level)) await this.setLevel(this.#level);
  }

  /** Whether the agent names a mode the level, or its floor, doesn't allow. */
  #pastLevel(level: Level): boolean {
    const modes = this.#levelModes, floor = this.#modeFloor?.(level);
    return this.#currentModes().some((m) => (modes !== undefined && modeAbove(modes, m, level)) || (floor !== undefined && !floorAllows(floor, m)));
  }

  /** The person's pick of one of the agent's other options (never the model, the effort or the approval level's mode:
   *  MOSS has controls and rules of its own for those): the option must be one the agent reports, with a fixed list of
   *  values that holds the one asked for. The agent may still refuse it, which is the caller's to show. */
  async setOption(id: string, value: string): Promise<void> {
    if (this.#state === "stopped" || this.#state === "failed") throw new ContractError("closed", "the agent's session has ended");
    const q = this.#quirks.config;
    const option = this.#config.find((c) => c.id === id);
    if (option === undefined) throw new ContractError("refused", `the agent reports no option ${id.slice(0, 64)}`);
    if (ownedByMoss(option, { modelOption: q.modelOption, effortOption: q.effortOption, ...(this.#levelModes?.options ? { levelOptions: this.#levelModes.options.map((o) => o.id) } : {}), ...(this.#readOnlyMode ? { readOnlyOption: this.#readOnlyMode.option } : {}) })) {
      throw new ContractError("refused", `${id.slice(0, 64)} is changed by MOSS's own control, not here`);
    }
    if (!option.values.includes(value)) throw new ContractError("refused", `${id.slice(0, 64)} has no value ${value.slice(0, 64)}`);
    await this.#setOption(id, value);
  }

  /** A choice an earlier delegation left in the user's own settings (its process crashed before it could set it
   *  back): set back now, before anything else (check 2's minor 4). */
  async #setBackLeftovers(): Promise<void> {
    if (!this.#quirks.config.choicePersists) return;
    const { keeper, backend } = this.#selections;
    for (const c of [...this.#config]) {
      const user = keeper.leftover(backend, c.id, c.currentValue);
      if (user === undefined || user === c.currentValue) {
        if (user !== undefined) keeper.restored(backend, c.id);
        continue;
      }
      const result = await this.#call("session/set_config_option", { sessionId: this.#agentSessionId, configId: c.id, value: user }, CONFIG_TIMEOUT_MS).catch(() => undefined);
      if (result === undefined) continue;
      keeper.restored(backend, c.id);
      this.#takeConfig(result);
    }
  }

  /** The level as it is now (the manager's, at every turn): the mode floor follows it, so a mode the level allowed
   *  when the session started (`acceptEdits` at accept-edits) is switched to the floor's fallback when it drops. */
  async setLevel(level: Level): Promise<void> {
    this.#level = level;
    const modes = this.#levelModes;
    if (!this.#modeFloor && !modes) return;
    if (this.#state === "ready" || this.#state === "idle") {
      if (modes) await this.#orStop(() => this.#holdLevelModes(modes, level));
      if (this.#modeFloor) await this.#holdFloorOrStop();
      return;
    }
    // A running turn (the manager pushes a level change straight away): the mode is switched under it, since an agent
    // in a mode the level no longer allows (Claude Code's acceptEdits) would edit without asking until the turn ends.
    // Not confirmed in time, the turn is cancelled; the next turn's floor then ends a session that still hasn't left it.
    if (this.#state === "prompting") {
      const held = await (async () => {
        if (modes) await this.#holdLevelModes(modes, level);
        if (this.#modeFloor) await this.#holdModeFloor(this.#modeFloor(level));
      })().then(() => true, () => false);
      if (!held && this.#state === "prompting") await this.cancel();
    }
  }

  /** The floor at the current level on a running session: an agent that doesn't leave a refused mode is stopped. */
  #holdFloorOrStop(): Promise<void> {
    return this.#orStop(() => this.#holdModeFloor(this.#modeFloor!(this.#level)));
  }

  async #orStop(hold: () => Promise<void>): Promise<void> {
    try {
      await hold();
    } catch (err) {
      await this.stop().catch(() => {});
      this.#state = "failed";
      throw err;
    }
  }

  /** The modes the agent says it is in: its `mode` config option and ACP's session modes. */
  #currentModes(): string[] {
    return [this.#config.find((c) => c.id === "mode")?.currentValue, this.#modes?.current].filter((m): m is string => m !== undefined);
  }

  /** Whether the ACP session mode the agent named, with no other switch answered since, is one `ok` accepts. */
  #saysMode(ok: (mode: string) => boolean): boolean {
    return this.#modeAsked === undefined && this.#modes?.current !== undefined && ok(this.#modes.current);
  }

  /** Waits for the agent's `current_mode_update` to report a mode `ok` accepts, up to the confirm time. */
  #confirmMode(ok: (mode: string) => boolean): Promise<boolean> {
    if (this.#saysMode(ok)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        this.#modeWaiters.delete(check);
        resolve(v);
      };
      const check = () => {
        if (this.#saysMode(ok)) done(true);
      };
      const timer = setTimeout(() => done(false), this.#modeConfirmMs);
      this.#modeWaiters.add(check);
    });
  }

  /** Puts the agent into its own mode for `level` (level-modes.ts): the first the agent itself lists and then says it is in. It lists
   *  none: it goes back to its own default, and MOSS's answers are the level. While it plans or is held at read-only, that mode is
   *  its. Throws `refused` only where it stays in a mode of a level above this one; anything else costs nothing. */
  #holdLevelModes(m: LevelModes, level: Level): Promise<void> {
    // One after another: the level's change and the next turn's start both come here, and the second finds it done.
    const next = this.#levelWork.catch(() => {}).then(() => this.#setLevelModes(m, level));
    this.#levelWork = next;
    return next;
  }

  async #setLevelModes(m: LevelModes, level: Level): Promise<void> {
    if (this.#planning || (this.#readOnly && level === "read-only")) return;
    for (const o of m.options ?? []) {
      const option = this.#config.find((c) => c.id === o.id);
      const value = o.values[level]?.find((v) => option?.values.includes(v));
      if (option === undefined || value === undefined || option.currentValue === value) continue;
      await this.#setOption(option.id, value);
      if (this.#config.find((c) => c.id === o.id)?.currentValue !== value && level !== "automatic") throw new ContractError("refused", `the agent didn't confirm its ${o.id.slice(0, 64)} for this level, so its session was ended`);
    }
    const offered = this.offeredModes();
    const wanted = (m.modes?.[level] ?? []).filter((v) => offered.includes(v));
    const tries = wanted.length > 0 ? wanted : this.#ownMode !== undefined && offered.includes(this.#ownMode) && !modeAbove(m, this.#ownMode, level) ? [this.#ownMode] : [];
    const above = () => this.#currentModes().find((v) => modeAbove(m, v, level));
    for (const to of tries) {
      const now = await this.#toMode(to);
      if (now === "said") return;
      // One that answers a switch and never names the mode after it (Gemini) is taken at its answer; not where the last mode it named is one
      // above this level: that one stays remembered, and the switch is asked for again.
      if (now === "answered" && above() === undefined) {
        this.#modeAsked = to;
        return;
      }
    }
    const stays = above() ?? (this.#modeAsked !== undefined && modeAbove(m, this.#modeAsked, level) ? this.#modeAsked : undefined);
    if (stays !== undefined) throw new ContractError("refused", `the agent is in its ${stays.slice(0, 64)} mode, which this level doesn't allow, and didn't confirm leaving it, so its session was ended`);
  }

  /** Switches the agent to `to`: `said`, it then names it as the one it is in; `answered`, it took the switch and has named none since. */
  async #toMode(to: string): Promise<"said" | "answered" | undefined> {
    const option = this.#config.find((c) => c.id === PLAN_MODE.option);
    if (option !== undefined) {
      if (option.currentValue !== to) await this.#setOption(option.id, to).catch((err: unknown) => { if (this.#exited || this.#peer.closed) throw err; });
      return this.#config.find((c) => c.id === option.id)?.currentValue === to ? "said" : undefined;
    }
    if (this.#saysMode((v) => v === to)) return "said";
    if (this.#modeAsked === to) return "answered";
    const words = this.#modeWords;
    const confirmed = this.#confirmMode((v) => v === to);
    const taken = await this.#call("session/set_mode", { sessionId: this.#agentSessionId, modeId: to }, CONFIG_TIMEOUT_MS).then(() => true, (err: unknown) => { if (this.#exited || this.#peer.closed) throw err; return false; });
    if (!taken) return undefined;
    if (await confirmed) return "said";
    return this.#modeWords === words ? "answered" : undefined;
  }

  /** Holds the floor: a mode it doesn't allow is switched to its fallback (the `mode` config option, whose answer
   *  carries the new value, or ACP's `session/set_mode`, confirmed only by the agent's own `current_mode_update`), and
   *  this throws `refused` unless the agent then reports only modes the floor allows. With an allow-list, a session
   *  that reports no mode at all is refused too. */
  async #holdModeFloor(floor: ModeFloor): Promise<void> {
    const bad = () => this.#currentModes().filter((m) => !floorAllows(floor, m));
    const refuse = (why: string): never => {
      throw new ContractError("refused", `the agent ${why}, which this level doesn't allow, so its session was ended`);
    };
    if (floor.allowed !== undefined && this.#currentModes().length === 0) refuse("reports no mode MOSS has checked");
    if (bad().length === 0) return;
    const was = bad()[0]!;
    const to = floor.fallback;
    if (to === undefined || !floorAllows(floor, to)) refuse(`is in its ${was} mode and MOSS has no mode to switch it to`);
    const o = this.#config.find((c) => c.id === "mode");
    if (o && !floorAllows(floor, o.currentValue ?? "") && o.values.includes(to!)) await this.#setOption(o.id, to!);
    if (this.#modes?.current !== undefined && !floorAllows(floor, this.#modes.current) && this.#modes.available.includes(to!)) {
      const confirmed = this.#confirmMode((m) => floorAllows(floor, m));
      await this.#call("session/set_mode", { sessionId: this.#agentSessionId, modeId: to }, CONFIG_TIMEOUT_MS);
      await confirmed;
    }
    if (bad().length > 0) refuse(`is in its ${was} mode and didn't confirm leaving it`);
  }

  /** Switches the agent into its read-only mode, or back to the mode it had: its `mode` config option, else ACP's
   *  `session/set_mode`. Refused when it offers no read-only mode, or its answer doesn't show the mode set (check 1's
   *  minor 11: MOSS counts on the agent's own word only once it says so). */
  async setReadOnly(on: boolean): Promise<void> {
    if (on === this.#readOnly) return;
    const mode = this.#heldMode;
    const option = mode ? this.#config.find((c) => c.id === mode.option) : undefined;
    const refuse = (why: string): never => {
      throw new ContractError("refused", `this agent acts without asking and ${why}, so it can't run at read-only`);
    };
    // An unconfirmed switch on a running session ends it, as the mode floor does: MOSS never counts on a read-only
    // mode the agent hasn't reported itself (its config option's answer, or its own `current_mode_update`).
    const unconfirmed = async (): Promise<never> => {
      if (this.#state === "ready" || this.#state === "idle") {
        await this.stop().catch(() => {});
        this.#state = "failed";
      }
      return refuse("didn't confirm its read-only mode");
    };
    // A read-only value the sandbox writer's floor doesn't allow (Codex's own read-only preset, which may replace the
    // writer's profile) is never picked.
    const allowed = (v: string) => !this.#modeFloor || floorAllows(this.#modeFloor(this.#level), v);
    if (on) {
      if (option) {
        const value = mode!.values.find((v) => option.values.includes(v) && allowed(v));
        if (value === undefined) refuse("offers no read-only mode");
        this.#modeBefore = option.currentValue;
        if (option.currentValue !== value) await this.#setOption(option.id, value!);
        if (this.#config.find((c) => c.id === option.id)?.currentValue !== value) await unconfirmed();
      } else {
        const value = mode?.values.find((v) => this.#modes?.available.includes(v) && allowed(v));
        if (value === undefined) refuse("offers no read-only mode");
        this.#modeBefore = this.#modes!.current;
        if (!this.#saysMode((m) => m === value)) {
          const confirmed = this.#confirmMode((m) => m === value);
          await this.#call("session/set_mode", { sessionId: this.#agentSessionId, modeId: value }, CONFIG_TIMEOUT_MS);
          if (!(await confirmed)) await unconfirmed();
        }
      }
      this.#readOnly = true;
      return;
    }
    if (this.#modeBefore !== undefined) {
      if (option && option.currentValue !== this.#modeBefore) await this.#setOption(option.id, this.#modeBefore);
      else if (!option && this.#modes && !this.#saysMode((m) => m === this.#modeBefore)) {
        // Back to the mode it had: its own `current_mode_update` moves `#modes.current`; unconfirmed, it stays read-only,
        // which costs nothing.
        const back = this.#modeBefore;
        const confirmed = this.#confirmMode((m) => m === back);
        await this.#call("session/set_mode", { sessionId: this.#agentSessionId, modeId: back }, CONFIG_TIMEOUT_MS);
        await confirmed;
      }
    }
    this.#readOnly = false;
  }

  /** The modes the agent offers. */
  offeredModes(): readonly string[] {
    return this.#config.find((c) => c.id === PLAN_MODE.option)?.values ?? this.#modes?.available ?? [];
  }

  /** The agent has a plan mode (`session.offers`' `plans`). */
  get plans(): boolean {
    return this.offeredModes().includes("plan");
  }

  /** Into the agent's plan mode, or back to the mode it had: as `setReadOnly` switches, and as strict about the agent saying so itself. */
  async setPlanning(on: boolean): Promise<void> {
    if (on === this.#planning) return;
    if (on) {
      if (this.#readOnly && !this.#currentModes().includes("plan")) await this.setReadOnly(false);
      this.#heldMode = PLAN_MODE;
      await this.setReadOnly(true);
      // It was in it already (its own default): it goes on in the mode that asks.
      if (this.#modeBefore === "plan" || this.#modeBefore === undefined) this.#modeBefore = this.offeredModes().includes("default") ? "default" : this.#modeBefore;
      this.#planning = true;
      return;
    }
    await this.setReadOnly(false);
    this.#planning = false;
    this.#heldMode = this.#readOnlyMode;
  }

  async #setOption(id: string, value: string): Promise<void> {
    const persists = this.#quirks.config.choicePersists;
    const { keeper, backend } = this.#selections;
    if (persists && !this.#held.has(id)) {
      keeper.begin(backend, id, this, this.#config.find((c) => c.id === id)?.currentValue);
      this.#held.add(id);
    }
    const result = await this.#call("session/set_config_option", { sessionId: this.#agentSessionId, configId: id, value }, CONFIG_TIMEOUT_MS);
    if (persists) keeper.set(backend, id, value);
    this.#takeConfig(result);
  }

  /** Lets go of the options this session changed; the last holder sets the user's own value back when it can. */
  #release(canRestore: boolean): Promise<void>[] {
    const { keeper, backend } = this.#selections;
    const sets: Promise<void>[] = [];
    for (const id of this.#held) {
      const user = keeper.end(backend, id, this, canRestore);
      if (user === undefined || !canRestore) continue;
      sets.push(this.#peer.request("session/set_config_option", { sessionId: this.#agentSessionId, configId: id, value: user }, { timeoutMs: 5_000 })
        .then(() => keeper.restored(backend, id), () => {}));
    }
    this.#held.clear();
    return sets;
  }

  async stop(): Promise<void> {
    if (this.#state === "stopped") return;
    this.#stopping = true;
    if (this.#state === "prompting") await this.cancel();
    // A delegation's choice became the user's own selection: the last one to end sets it back (S5 edit 11).
    await Promise.all(this.#release(!this.#exited));
    this.#peer.close(new ContractError("closed", "the agent's session was stopped"));
    await this.#proc.stop();
    this.#state = "stopped";
  }

  async #onRequest(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "session/request_permission":
        return { outcome: await this.#onPermission(obj(params)) };
      case "elicitation/create":
      case "session/elicitation":
        return this.#onElicitation(params);
      default:
        this.#unknownRequest?.(method);
        throw new RpcError(RPC_METHOD_NOT_FOUND, `MOSS's client doesn't offer ${method}`);
    }
  }

  /** Waits on `ask` as on a permission's card: the turn's end ends it, and the watchdog doesn't count it. */
  async #asked<T>(ask: (signal: AbortSignal | undefined) => Promise<T>, over: T): Promise<T | undefined> {
    const signal = this.#turn?.abort.signal ?? AbortSignal.any([this.#gone.signal, this.#apart.signal]);
    if (signal.aborted) return undefined;
    if (this.#replaying) return over;
    this.#asking++;
    try {
      const gone = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      return await Promise.race([ask(signal).catch(() => over), gone]);
    } finally {
      this.#asking--;
      this.#askNext.shift()?.();
      this.#lastProgress = this.#clock.now();
    }
  }

  async #onElicitation(params: unknown): Promise<Obj> {
    const page = readPage(params);
    if (page !== undefined) {
      const open = await this.#asked(async (signal) => (await this.#page?.(page, signal)) === true, false);
      return { action: open === undefined ? "cancel" : open ? "accept" : "decline" };
    }
    const form = readForm(params);
    const answer = form === undefined || this.#question === undefined ? { action: "decline" as const } : await this.#asked<FormAnswer>((signal) => this.#question!(form, signal), { action: "decline" });
    return answer === undefined ? { action: "cancel" } : { ...answer };
  }

  async #onPermission(params: Obj | undefined): Promise<AgentPermissionAnswer> {
    const toolCall = obj(params?.["toolCall"]);
    const id = str(toolCall?.["toolCallId"]) ?? "";
    const record = this.#merge(id, toolCall, false);
    const options = readPermissionOptions(params?.["options"]);
    const turn = this.#turn;
    const names = this.#quirks.permissions.mcpNames;
    // The request's own title and kind (never the merged record's): what the call it names was asked as.
    const own = names ? undefined : this.#mcpCallOf?.(id, { ...(str(toolCall?.["title"]) === undefined ? {} : { title: str(toolCall?.["title"])! }), ...(str(toolCall?.["kind"]) === undefined ? {} : { kind: str(toolCall?.["kind"])! }) });
    // (`_meta` is the request's own: what the agent's program says of the call, never kept in the record.)
    const named = names ? { ...record, _meta: toolCall?.["_meta"] } : undefined;
    const server = names ? str(at(named, names.server)) : own?.server;
    const whole = names ? str(at(named, names.tool)) : own?.tool;
    const tool = server !== undefined && whole?.startsWith(`mcp__${server}__`) === true ? whole.slice(`mcp__${server}__`.length) : whole;
    const ask: AgentPermissionAsk = {
      toolCallId: id,
      toolKind: record.kind,
      title: record.title,
      ...(record.rawInput === undefined ? {} : { rawInput: record.rawInput }),
      ...(server && tool ? { mcp: { server, tool } } : {}),
      options,
      paths: pathsOf(record.fields, record.rawInput),
    };
    // Its own question in a permission request's clothes: no level answers it.
    const form = questionInAsk(this.#quirks.permissions.questions, ask, { meta: toolCall?.["_meta"], content: toolCall?.["content"] });
    if (form !== undefined) {
      const said = this.#question === undefined ? undefined : await this.#asked<FormAnswer>((signal) => this.#question!(form, signal), { action: "decline" });
      if (said === undefined && this.#question !== undefined) return { outcome: "cancelled" };
      const picked = said?.action === "accept" ? options.find((o) => o.optionId === said.content["answer"]) : undefined;
      const no = options.find((o) => o.kind === "reject_once");
      return picked !== undefined ? { outcome: "selected", optionId: picked.optionId } : no !== undefined ? { outcome: "selected", optionId: no.optionId } : { outcome: "cancelled" };
    }
    // Asked with no turn running (its own work in the background goes on after its answer): a card all the same, for as long as its program runs
    // and nobody presses Stop.
    if (turn === undefined && this.#state !== "starting") return this.#judged(record, ask, undefined, AbortSignal.any([this.#gone.signal, this.#apart.signal]), true);
    return this.#judged(record, ask, turn, turn?.abort.signal, false);
  }

  /** A step of an agent in the background asks: the turn it was sent off in may be over, so it has the agent's own lifetime (`signal`). */
  async agentPermission(call: { id: string; name: string; kind: string; input: unknown }, signal: AbortSignal): Promise<boolean> {
    if (this.#stopping || this.#exited || this.#state === "failed" || this.#state === "stopped") return false;
    const r = this.#calls.get(call.id) ?? this.#merge(call.id, { title: call.name, kind: call.kind, rawInput: call.input }, true);
    const mcp = this.#mcpCallOf?.(call.id, { title: r.title, kind: r.kind });
    const options: AgentPermissionAsk["options"] = [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "allow_always", name: "Always allow", kind: "allow_always" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
    const answer = await this.#judged(r, { toolCallId: call.id, toolKind: r.kind, title: r.title, rawInput: call.input, ...(mcp === undefined ? {} : { mcp }), options, paths: pathsOf(r.fields, call.input) }, undefined, signal, true);
    return answer.outcome === "selected" && options.find((o) => o.optionId === answer.optionId)?.kind !== "reject_once";
  }

  async #judged(record: ToolCallRecord, ask: AgentPermissionAsk, turn: Turn | undefined, signal: AbortSignal | undefined, apart: boolean): Promise<AgentPermissionAnswer> {
    const answer = await this.#decide(ask, signal, apart);
    const { options } = ask;
    const kind = answer.outcome === "selected" ? options.find((o) => o.optionId === answer.optionId)?.kind : undefined;
    record.decision = answer.outcome === "cancelled" ? "cancelled" : kind === "allow_once" ? "allowed" : "refused";
    // An allowed command starts now, for the watchdog's command limit.
    if (record.decision === "allowed") record.startedAtWall = Date.now();
    if (turn) turn.endedOnRefusal = record.decision !== "allowed";
    return answer;
  }

  /** Only the embedded bridge can supply this call record. It has its own
   *  lifetime and never consumes or updates the foreground turn's records. */
  async backgroundPermission(id: string, title: string, input: unknown, signal: AbortSignal): Promise<boolean> {
    const mcp = this.#mcpCallOf?.(id, { kind: "other", title });
    if (!mcp || this.#stopping || this.#exited || this.#state === "failed" || this.#state === "stopped") return false;
    const answer = await this.#decide({
      toolCallId: id, toolKind: "other", title, rawInput: input, paths: pathsOf({}, input), mcp,
      options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
    }, signal, true);
    return answer.outcome === "selected" && answer.optionId === "allow";
  }

  #askPlace(signal: AbortSignal): Promise<void> {
    return new Promise((next) => {
      const over = () => { const at = this.#askNext.indexOf(go); if (at >= 0) this.#askNext.splice(at, 1); next(); };
      const go = () => { signal.removeEventListener("abort", over); next(); };
      this.#askNext.push(go);
      signal.addEventListener("abort", over, { once: true });
    });
  }

  async #decide(ask: AgentPermissionAsk, signal: AbortSignal | undefined, child = false): Promise<AgentPermissionAnswer> {
    const { options } = ask;
    let answer: AgentPermissionAnswer = { outcome: "cancelled" };
    // Many at once: each waits for its place among the open ones, so no more than so many cards stand, and none is refused for the crowd.
    while (this.#asking >= MAX_OPEN_ASKS && signal?.aborted === false) await this.#askPlace(signal);
    if (this.#permission && signal && !signal.aborted && !this.#replaying) {
      const cancelled = new Promise<AgentPermissionAnswer>((resolve) => {
        signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }), { once: true });
      });
      this.#asking++;
      try {
        const request = child ? this.#permission(ask, signal) : this.#permission(ask);
        answer = await Promise.race([request.catch((): AgentPermissionAnswer => ({ outcome: "cancelled" })), cancelled]);
      } finally {
        this.#asking--;
        this.#askNext.shift()?.();
        // The stall window starts again from the answer: the wait was the user's, not the agent's.
        this.#lastProgress = this.#clock.now();
      }
      if (signal.aborted) answer = { outcome: "cancelled" };
    }
    return onceOnly(answer, options);
  }

  #onUpdate(params: unknown): void {
    if (this.#replaying) {
      if (this.#import) this.#import.update(params, this.#agentSessionId);
      else this.droppedReplay++;
      return;
    }
    const update = obj(obj(params)?.["update"]);
    const turn = this.#turn;
    switch (str(update?.["sessionUpdate"])) {
      case "agent_message_chunk": {
        const text = textOf(update?.["content"]);
        if (!text) return;
        if (turn) {
          turn.text += text;
          turn.endedOnRefusal = false;
        }
        this.#emit({ type: "text", text });
        return;
      }
      case "agent_thought_chunk": {
        const text = textOf(update?.["content"]);
        if (text) this.#emit({ type: "thought", text });
        return;
      }
      case "tool_call": {
        const id = str(update?.["toolCallId"]);
        if (!id) return;
        const before = this.#calls.get(id)?.status;
        const r = this.#merge(id, update, true);
        const over = r.status === "completed" || r.status === "failed";
        // Said whole once more after its end: it isn't begun again.
        if (over && r.status === before) {
          this.#sayStatus(id, r, before, update);
          return;
        }
        // (MOSS's own agent's say it apart, and are shown under the call that sent the agent off.)
        const own = this.#scripts?.agentOf(id);
        const subagent = metaParentCall(this.#quirks.subagents, update) ?? own;
        if (own !== undefined && (this.#away.has(own) || this.#calls.get(own)?.away === true)) r.away = true;
        if (turn && r.away !== true) {
          turn.text = "";
          turn.toolIds.add(id);
        }
        this.#emit({ type: "tool_call", id, kind: r.kind, title: r.title, status: r.status, ...(r.rawInput === undefined ? {} : { rawInput: r.rawInput }), ...(subagent === undefined ? {} : { subagent }), ...(own === undefined ? {} : { parentCallId: own }), ...(r.away === true ? { away: true } : {}) });
        this.#saySubagent(r);
        // One said for the first time when it is over (its output and its diff in the one update) has its end here too.
        if (over) this.#sayStatus(id, r, before, update);
        return;
      }
      case "tool_call_update": {
        const id = str(update?.["toolCallId"]);
        if (!id) return;
        const before = this.#calls.get(id)?.status;
        const r = this.#merge(id, update, false);
        if (turn && r.away !== true) turn.toolIds.add(id);
        // Its input arrives here when the agent streamed the call (Claude Code's adapter): the subagent's name with it.
        this.#saySubagent(r);
        this.#sayStatus(id, r, before, update);
        return;
      }
      default:
        // Plans, commands, modes, titles, config and usage updates: progress, recorded on the wire. A usage update's
        // `used` (the tokens in its context now) is what the session's context reads at the turn's end.
        if (str(update?.["sessionUpdate"]) === "usage_update" && turn) {
          const used = Number(update?.["used"]);
          if (Number.isInteger(used) && used >= 0) turn.contextTokens = used;
          const written = Number(obj(obj(update?.["_meta"])?.["moss"])?.["written"]);
          if (Number.isInteger(written) && written > 0) this.#emit({ type: "written", tokens: written });
          const cost = obj(obj(update?.["_meta"])?.["moss"])?.["cost"];
          const rows = Array.isArray(cost) ? cost.filter(isTurnUsage) : [];
          if (rows.length > 0) this.#emit({ type: "cost", rows });
        }
        if (str(update?.["sessionUpdate"]) === "available_commands_update") this.#commands = readCommands(update?.["availableCommands"]);
        if (str(update?.["sessionUpdate"]) === "config_option_update") this.#takeConfig(update?.["configOptions"]);
        if (str(update?.["sessionUpdate"]) === "current_mode_update" && this.#modes) {
          const id = str(update?.["currentModeId"]) ?? str(update?.["modeId"]);
          if (id) {
            this.#modes.current = id;
            this.#modeAsked = undefined;
            this.#modeWords++;
            for (const w of [...this.#modeWaiters]) w();
            // The agent left its read-only mode on its own: MOSS no longer counts on it.
            if (this.#readOnly && !this.#heldMode?.values.includes(id)) {
              this.#readOnly = false;
              this.#planning = false;
              this.#heldMode = this.#readOnlyMode;
            }
          }
        }
        return;
    }
  }

  /** Says a call's status where it changed, with what the call came to at its end. */
  #sayStatus(id: string, r: ToolCallRecord, before: ToolStatus | undefined, update: Obj | undefined): void {
    // (An agent the person's stop cut off isn't done, whatever its call answers then.)
    const told = readToolStatus(update?.["status"]);
    const status = told === "completed" && r.subagent !== undefined && this.#turn?.abort.signal.aborted === true ? "failed" : told;
    if (status && status !== before) {
      const ended = status === "completed" || status === "failed";
      const refused = r.decision === "refused" && ended;
      if (status === "completed" && !refused) r.edits = this.#editsOf === undefined ? editsOfCall(r, this.#root) : this.#editsOf(id, r);
      // A diff that was counted is not also said as its kind (`[diff]`): the call's own words are its output.
      const content = r.edits !== undefined && Array.isArray(r.fields["content"]) ? r.fields["content"].filter((c) => obj(c)?.["type"] !== "diff") : r.fields["content"];
      const output = ended ? (toolOutputOf(content) ?? rawOutputText(r.fields["rawOutput"])) : undefined;
      if (output && r.edits !== undefined) r.output = output;
      this.#emit({ type: "tool_call_update", id, status, ...(r.away === true ? { away: true } : {}), ...(status === "completed" && this.#away.has(id) ? { background: true } : {}), ...(refused ? { refused: true } : {}), ...(output ? { output } : {}), ...(r.edits?.length ? { edits: r.edits } : {}) });
      if (r.edits?.length) this.#sayLines(id, r, r.edits);
    } else if (before === "completed" && r.edits !== undefined && this.#editsOf === undefined && update?.["content"] !== undefined) {
      // What the edit did, after the call's end (Claude Code's adapter sends it on its own): until now its numbers were of what was asked.
      const edits = editsOfCall(r, this.#root) ?? [];
      if (JSON.stringify(edits) !== JSON.stringify(r.edits)) {
        r.edits = edits;
        this.#emit({ type: "tool_call_update", id, status: "completed", late: true, ...(r.output === undefined ? {} : { output: r.output }), ...(edits.length > 0 ? { edits } : {}) });
      }
      if (edits.length > 0) this.#sayLines(id, r, edits);
    }
  }

  /** Merges a `tool_call`, a `tool_call_update` or a permission request's `toolCall` into MOSS's record. */
  #merge(id: string, src: Obj | undefined, created: boolean): ToolCallRecord {
    let r = this.#calls.get(id);
    if (!r) {
      r = { id, kind: "other", title: "", status: "pending", fields: {}, startedAtWall: Date.now() };
      this.#calls.set(id, r);
    } else if (created) {
      r.startedAtWall = Date.now();
    }
    if (!src) return r;
    const kind = str(src["kind"]);
    if (kind) r.kind = kind;
    const title = str(src["title"]);
    if (title) r.title = title;
    const status = readToolStatus(src["status"]);
    if (status) r.status = status;
    if (src["rawInput"] !== undefined && !(isEmptyObject(src["rawInput"]) && r.rawInput !== undefined)) r.rawInput = capRawInput(src["rawInput"]);
    for (const key of ["locations", "content", "rawOutput"]) if (src[key] !== undefined) r.fields[key] = src[key];
    const toolName = metaToolName(this.#quirks.subagents, src);
    if (toolName !== undefined) r.toolName = toolName;
    return r;
  }

  /** What a call's edits changed, line by line: kept beside the session's record, never in it. */
  #sayLines(id: string, r: ToolCallRecord, edits: readonly FileEdit[]): void {
    const lines = this.#editsOf === undefined ? linesOfCall(r, this.#root, edits) : this.#linesOf?.(id) ?? [];
    if (lines.length > 0) this.#emit({ type: "edit_lines", id, lines });
  }

  /** A call that starts a subagent of the agent's own (its `subagents` quirk) is said, and said again when its name or
   *  model changes. Never for a call that has ended. */
  #saySubagent(r: ToolCallRecord): void {
    if (this.#quirks.subagents === undefined || this.#quirks.subagents === null) return;
    const sub = subagentOf(this.#quirks.subagents, { ...(r.toolName === undefined ? {} : { toolName: r.toolName }), title: r.title, kind: r.kind, rawInput: r.rawInput });
    if (sub === undefined) return;
    if (r.subagent !== undefined && r.subagent.name === sub.name && r.subagent.model === sub.model) return;
    if (r.subagent === undefined && (r.status === "completed" || r.status === "failed")) return;
    r.subagent = sub;
    this.#emit({ type: "subagent", id: r.id, ...(r.away === true ? { away: true } : {}), ...sub });
  }

  #closeOpenCalls(turn: Turn): void {
    for (const id of turn.toolIds) {
      const r = this.#calls.get(id);
      if (!r || (r.status !== "pending" && r.status !== "in_progress")) continue;
      r.status = "failed";
      r.closedByMoss = true;
      this.#emit({ type: "tool_call_update", id, status: "failed", closedByMoss: true });
    }
  }

  #emit(event: AgentEvent): void {
    if (this.#scripts && (event.type === "tool_call" || event.type === "tool_call_update")) {
      const action = this.#scripts.action(event.id, event.status === "completed" || event.status === "failed");
      if (action) {
        event.parentCallId = action.parentCallId;
        if (event.type === "tool_call") event.title = action.name;
      }
    }
    this.#events.emit(event);
  }
}

/** The most a program may print before its first message. */
const BEFORE_FIRST_MAX = 1024 * 1024;

/** An agent's output up to its first message, without what stands before that on its line: a banner or a terminal's title printed with no end
 *  of line would take the message with it, and the start would wait for its answer to the end. Lines with no message in them are left out. */
function firstWords(): (chunk: Uint8Array) => Uint8Array | undefined {
  let held: Buffer | undefined = Buffer.alloc(0);
  return (chunk) => {
    if (held === undefined) return chunk;
    held = Buffer.concat([held, chunk]);
    let from = 0;
    for (let end = held.indexOf(0x0a); end >= 0; from = end + 1, end = held.indexOf(0x0a, from)) {
      for (let at = held.indexOf(0x7b, from), n = 0; at >= 0 && at < end && n < 64; at = held.indexOf(0x7b, at + 1), n++) {
        try {
          if (obj(JSON.parse(held.toString("utf8", at, end))) === undefined) continue;
        } catch { continue; }
        const rest = held.subarray(at);
        held = undefined;
        return rest;
      }
    }
    held = held.subarray(from);
    if (held.length <= BEFORE_FIRST_MAX) return undefined;
    const all = held;
    held = undefined;
    return all;
  };
}

/** Config options with every value in one list: ACP lets an agent put an option's values in groups (its models by who makes them). */
function ungrouped(raw: unknown): unknown {
  const flat = (list: unknown[]) => list.map((o) => {
    const c = obj(o);
    return Array.isArray(c?.["options"]) ? { ...c, options: c["options"].flatMap((v: unknown) => (Array.isArray(obj(v)?.["options"]) ? (obj(v)!["options"] as unknown[]) : [v])) } : o;
  });
  if (Array.isArray(raw)) return flat(raw);
  const o = obj(raw);
  return Array.isArray(o?.["configOptions"]) ? { ...o, configOptions: flat(o["configOptions"]) } : raw;
}

/** A deep merge of two `_meta` objects; the second wins on a clash of plain values. */
/** The answer a copied conversation stops at, as the Claude Code and Codex adapters both take it: by its words, where the id isn't
 *  one of theirs. */
function forkPointMeta(at: AnswerPoint): Obj {
  return { jetbrains: { air: { fork: { version: 1, messageId: "moss-answer", messageFingerprint: `sha256:${at.sha256}`, messageOccurrence: at.nth } } } };
}

function mergeMeta(a: Obj, b: Obj): Obj {
  const out: Obj = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = obj(v) && obj(out[k]) ? mergeMeta(out[k] as Obj, v as Obj) : v;
  return out;
}

/** A `rawInput` too long to keep whole becomes a preview of its JSON (review 12); with no `command` left, a card for
 *  it offers no "always". */
export function capRawInput(v: unknown): unknown {
  let json: string;
  try {
    json = JSON.stringify(v) ?? "";
  } catch {
    return { moss_unreadable: true };
  }
  return json.length <= MAX_RAW_INPUT_CHARS ? v : { moss_truncated: json.slice(0, 4096), length: json.length };
}

function isEmptyObject(v: unknown): boolean {
  const o = obj(v);
  return o !== undefined && Object.keys(o).length === 0;
}

function mapStopReason(s: string | undefined): AgentTurnEnd["stopReason"] {
  switch (s) {
    case "end_turn":
    case "refusal":
    case "cancelled":
    case "max_tokens":
      return s;
    case "max_turn_requests":
      return "max_tokens";
    default:
      return "end_turn";
  }
}

/** Holds an answer to a "once" option (S5 edit 5): an "always" becomes the matching "once", a refusal with no
 *  `reject_once` becomes `cancelled`, and an option the agent didn't offer becomes `cancelled`. */
export function onceOnly(answer: AgentPermissionAnswer, options: readonly AgentPermissionOption[]): AgentPermissionAnswer {
  if (answer.outcome !== "selected") return answer;
  const picked = options.find((o) => o.optionId === answer.optionId);
  if (!picked) return { outcome: "cancelled" };
  if (picked.kind === "allow_once" || picked.kind === "reject_once") return answer;
  const want = picked.kind === "allow_always" ? "allow_once" : "reject_once";
  const once = options.find((o) => o.kind === want);
  if (once) return { outcome: "selected", optionId: once.optionId };
  const reject = options.find((o) => o.kind === "reject_once");
  return reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" };
}

/** The most of an agent's tool output kept for the conversation (an outside agent's update is not ours to bound). */
export const AGENT_TOOL_OUTPUT_MAX = 200_000;

/** The text of a tool's `rawOutput` when its `content` held none (an MCP tool's result: a string, or `{content: [{type: "text", text}]}`, or a
 *  `structuredContent`/`stdout`/`output` field), cut at `AGENT_TOOL_OUTPUT_MAX`. Only read when the update's content gave no text. */
export function rawOutputText(raw: unknown): string | undefined {
  const cut = (t: string) => (t === "" ? undefined : t.slice(0, AGENT_TOOL_OUTPUT_MAX));
  if (typeof raw === "string") return cut(raw);
  if (raw === null || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const textOf = (v: unknown): string => {
    if (!Array.isArray(v)) return "";
    return v.map((c) => (c !== null && typeof c === "object" && (c as { type?: unknown }).type === "text" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("");
  };
  // codex-acp's completed MCP call: `{ result: { content: [{ type: "text", text }], structuredContent }, error }`; a failure has a non-null `error`.
  const err = o["error"];
  if (err !== undefined && err !== null && err !== "") return cut(`[error] ${typeof err === "string" ? err : (() => { try { return JSON.stringify(err); } catch { return String(err); } })()}`);
  const inner = o["result"] !== null && typeof o["result"] === "object" ? (o["result"] as Record<string, unknown>) : o;
  const text = textOf(inner["content"]);
  if (text !== "") return cut(text);
  for (const k of ["output", "stdout", "text"]) if (typeof inner[k] === "string" && inner[k] !== "") return cut(inner[k] as string);
  const structured = inner["structuredContent"];
  if (structured !== undefined && structured !== null) { try { return cut(JSON.stringify(structured)); } catch { return undefined; } }
  return undefined;
}

/** A tool call's text output from its ACP `content` (`{type:"content", content:{type:"text", text}}` items; a diff or a
 *  terminal shows as its kind), cut at `AGENT_TOOL_OUTPUT_MAX`. */
export function toolOutputOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  let out = "";
  for (const item of content) {
    if (item === null || typeof item !== "object") continue;
    const it = item as { type?: unknown; content?: unknown };
    const inner = it.content as { type?: unknown; text?: unknown } | undefined;
    if (it.type === "content" && inner !== undefined && inner !== null && inner.type === "text" && typeof inner.text === "string") out += inner.text;
    else if (typeof it.type === "string" && it.type !== "content") out += `[${it.type}]`;
    if (out.length > AGENT_TOOL_OUTPUT_MAX) return out.slice(0, AGENT_TOOL_OUTPUT_MAX);
  }
  return out === "" ? undefined : out;
}
