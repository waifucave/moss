// Agents on other computers (spec §9.3 "which computer", "[P] Local placement: the daemon on the chosen computer starts
// the agent's ACP process there and streams its events back to the bot"; plan §4 K-M3, with lane J's link). A bot on
// one computer (A, the computer running it) delegates to an agent on another (B):
//
// This is the way to an environment whose MOSS is older, and of the agents that were started by it. Any other agent is a session of the environment
// it runs on, which A follows (hand-over.ts `beginAgent`): a lost link neither holds nor ends it, its report waits for the link, and the pause is
// that environment's own switch, which is one on all of the person's environments (bots/gate.ts `syncedPause`).
//
// * **The session lives on A.** A's host keeps the agent's session with a `RemoteAgentDriver`, so the task
//   notification, `ListAgents`, `TaskStop`, `SendMessage` into the bot, the live tab and the model picker work as for a
//   local agent. A writes the transcript under its own `bots/<bot>/agents/` (§6.5: it resolves to the computer running
//   the bot), from the lines B streams back, through the transcript's no-follow writer; B writes none.
// * **B runs the agent with its own manager:** its backends, its root (the root must be in B's home), its fence and
//   sandbox, its bridge (the token bound to the agent's process on B), its level and its cards for what the agent does
//   (the computer where the act happens judges it, as the tree's R1). The start itself is judged where the bot lives
//   (the controller's ruling): A's level and A's card for the bot's `Agent` call; B raises no card of its own to open an
//   agent A placed there (`openForPeer`). The bridge's `SendMessage` comes back to A, where it may reach only the bot's
//   own sessions. A level A sends for a routine counts only when it isn't above B's own (a raised level never crosses
//   on a peer's word), and a turn the user started on A is a `peer` turn on B.
// * **The pause (the controller's ruling):** A forwards its pause switch (`agent.pause`, and the state on every
//   `agent.open` and `agent.turn`); B holds an agent's tool calls while either switch says paused. A dropped link reads
//   as paused (fail closed), until A says otherwise again: the turn isn't cancelled, its tool calls wait, and what B
//   reports meanwhile waits in an ordered outbox. A's turn waits for the link up to `LINK_GRACE_MS`, then ends.
// * **Who may ask:** B serves only paired devices that run a core (`mayCall`), and only for an agent the asking device
//   opened. Another device (a new main after a takeover) drives it only by opening it again (`agent.open`), which
//   cancels the turn the old one had running.
// * **Every act carries the fencing token** (lane J's #237, `ActFence`), both ways, and the receiver judges it: a
//   computer whose view of the group's lease is behind can't drive an agent or reach a bot through one.
// * **Bounds:** A takes a streamed line only for an agent it opened on that device, up to `MAX_STREAM_LINE` per line
//   and `MAX_STREAM_TURN` per turn; past that, one record says so and the rest of the turn's lines are dropped.
//
// Wire (all `control`, so a turn's end never overtakes its events): A → B `agent.look` and `agent.startOptions` (before a start is
// put to the person: the folder and the models there), `agent.open`, `agent.turn` (answered at once),
// `agent.interrupt`, `agent.stop`, `agent.setModel`, `agent.turnState` (requests) and `agent.pause` (a notice); B → A
// `agent.event`, `agent.transcript`, `agent.turnEnded`, `agent.truncated`, `agent.late` (notices) and `agent.message` (a
// request). A turn's notices carry the run (the opener's daemon) that sent it.
import type { PromptPicture } from "./acp/session";
import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AgentBackendOptions, BotId, FencingToken, Level, levelAbove, SEND_SUMMARY_MAX, SESSIONS_METHODS, SessionFailure as SessionFailureSchema, SessionId, TreePath, TurnOrigin, type SessionFailure } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { SessionDriver, TurnControl, TurnEnd, TurnInput } from "../contracts/session-host";
import type { StartLook, StartPlace } from "./start-check";
import type { AgentManager, AgentOffers, AgentPauseGate, MessageMore, PeerHostedAgent, RemoteAgentEntry } from "./manager";
import { checkActFence, fenceParam, type ActFence } from "../tree/fencing";
import { servesNo } from "../links/bot-relay";
import { isFileId } from "../sessions/file-by-id";
import { forgetPlaced } from "../deletion/agent-sessions";
import { openerOf } from "./records";
import { OUTBOX_OFFLINE_WINDOW_MS } from "../links/outbox";
import { blocking } from "../loop-watch";
import { EDIT_LINES_EVENT } from "../diffs/edit-lines";
import { reportWords } from "../projector/failure-words";


// -------------------------------------------------------------------------------------------------
// Bounds and schemas
// -------------------------------------------------------------------------------------------------

/** The most one streamed transcript line may carry, and one turn's lines together. */
export const MAX_STREAM_LINE = 1024 * 1024;
export const MAX_STREAM_TURN = 64 * 1024 * 1024;
/** The most one streamed log event may carry, as JSON. */
export const MAX_STREAM_EVENT = 256 * 1024;
/** A prompt's text and its images together. */
const MAX_PROMPT = 32 * 1024 * 1024;
/** What B keeps for one device while its link is down. */
export const OUTBOX_BYTES = 16 * 1024 * 1024;
/** How long A's turn waits for a dropped link to come back before it ends: the stall watchdog's window. */
export const LINK_GRACE_MS = 10 * 60_000;
/** The longest wait between asks for a device's state after its link came back. */
const RESYNC_MAX_MS = 30_000;
/** How long one ask for a device's state waits for its answer: a half-open connection can't hold the next ask back. */
export const STATE_TIMEOUT_MS = 10_000;

const Fence = { fence: FencingToken.optional() };
/** The daemon on the opener's side that sent a turn (its link epoch's base): B echoes it on the turn's notices, so a
 *  restarted opener, whose turns count from 1 again, never takes an earlier daemon's turn for its own. */
const Run = { run: z.string().min(1).max(64).optional() };
/** An agent's session id, as the manager makes them (`agent_` and base64url). */
const AgentId = SessionId.regex(/^agent_[A-Za-z0-9_-]{6,64}$/);
const Model = z.string().min(1).max(256);
const Prompt = z.object({
  text: z.string().max(MAX_PROMPT),
  images: z.array(z.object({ mimeType: z.string().min(1).max(128), data: z.string().max(MAX_PROMPT), n: z.number().int().positive().optional() })).max(64).optional(),
}).refine((p) => p.text.length + (p.images ?? []).reduce((n, i) => n + i.data.length, 0) <= MAX_PROMPT, "the prompt is too large");

/** What the person sets of a session whose agent runs here, and what they may set. */
const OFFERS = "agent.offers";
const SET_FOLDER = "agent.setFolder";
const SET_STYLE = "agent.setStyle";
const SET_MANY = "agent.setManyAgents";
const SET_COMPACT_AT = "agent.setCompactAt";
const CompactAt = z.number().min(0.3).max(0.95);
const CompactSize = z.number().int().min(1_000).max(100_000_000);
const Style = z.string().min(1).max(128);
const OpenParams = z.object({
  id: AgentId, backend: z.string().min(1).max(128), root: TreePath, projectMember: z.literal(true).optional(),
  bot: BotId.optional(), parent: SessionId.optional(), level: Level.optional(), chosen: Level.optional(),
  model: Model.optional(), effort: Model.optional(), reattach: z.string().min(1).max(256).optional(),
  /** With `reattach`: the agent has said something on that saved session, so it is never replaced by an empty one. */
  heard: z.boolean().optional(),
  /** An older saved session of it to go back to first (`placeTaken`). */
  back: z.string().min(1).max(256).optional(),
  /** On a re-open: the plugin whose backend ran it, which must still be the one (#233's review). */
  pluginId: z.string().min(1).max(256).optional(), visual: z.literal(true).optional(),
  /** What the person gave the session, which its opener keeps: more folders there, an answer style, where its conversation is made short. */
  folders: z.array(TreePath).max(20).optional(), style: Style.optional(), manyAgents: z.literal(true).optional(), compactAt: CompactAt.optional(), compactSize: CompactSize.optional(),
  paused: z.boolean(), epoch: z.string().min(1).max(64), ...Fence,
});
export type PeerOpen = Omit<z.infer<typeof OpenParams>, "paused" | "epoch" | "fence">;
/** A asks before a bot's start is put to the person: is this agent here, and may it work in this folder (none: the bot's own work
 *  folder here). Read-only but for making that work folder; it opens nothing. */
const LookParams = z.object({ backend: z.string().min(1).max(128), bot: BotId, root: z.string().min(1).max(4096).optional(), ...Fence });
/** B asks A, which keeps the session, for the conversation as A keeps it: for an agent that goes on without its own record of it. */
/** Whether a file of the library was given to the agent: its conversation, kept on A, names it. */
const GivenParams = z.object({ id: AgentId, file: z.string().refine(isFileId), ...Fence });
const KeptParams = z.object({ id: AgentId, after: z.string().min(1).max(256).optional(), ...Fence });
/** A has deleted the session whose agent ran here: what the runtime keeps of that agent goes too. */
const ForgetParams = z.object({ id: AgentId, saved: z.array(z.string().min(1).max(256)).max(1_000), ...Fence });
const LookReply = z.object({ computer: z.string().min(1).max(256), root: TreePath, own: z.literal(true).optional() });
const OptionsParams = z.object({ backend: z.string().min(1).max(128), ...Fence });
/** How long A waits for either: an agent's own list command may run there. */
const LOOK_TIMEOUT_MS = 40_000;
const TurnParams = z.object({ id: AgentId, turn: z.number().int().positive(), prompt: Prompt, origin: TurnOrigin, paused: z.boolean(), epoch: z.string().min(1).max(64), ...Fence });
const IdParams = z.object({ id: AgentId, ...Fence });
const IdParamsLoose = z.object({ ...Fence });
/** `closed`: the opener already ended this turn on its side (at the link's grace), so nothing more of it may run. */
const InterruptParams = z.object({ id: AgentId, turn: z.number().int().positive().optional(), closed: z.boolean().optional(), ...Fence });
const TruncatedParams = z.object({ id: AgentId, turn: z.number().int().positive(), ...Run, ...Fence });
/** A asks where a turn it waits on stands there (after its link came back): running (or its end still queued), ended
 *  (B keeps each agent's last end), or unknown (B no longer has the agent or that turn: it restarted). */
const TurnStateParams = z.object({ id: AgentId, turn: z.number().int().positive(), ...Run, ...Fence });
const ModelParams = z.object({ id: AgentId, model: Model, effort: Model.optional(), ...Fence });
/** `level: null`: none of its own, it follows this computer's level. */
const LevelParams = z.object({ id: AgentId, level: Level.nullable(), ...Fence });
const FolderParams = z.object({ id: AgentId, folder: TreePath, on: z.boolean(), ...Fence });
const FolderReply = z.object({ folders: z.array(TreePath).max(20) });
const StyleParams = z.object({ id: AgentId, style: Style, ...Fence });
const ManyParams = z.object({ id: AgentId, on: z.boolean(), ...Fence });
const CompactAtParams = z.object({ id: AgentId, size: CompactSize.nullable(), ...Fence });
/** An older MOSS says the place another way: the rest of its answer holds. */
const OffersReply = SESSIONS_METHODS.sessionOffers.result.omit({ waiting: true }).extend({ compactAt: SESSIONS_METHODS.sessionOffers.result.shape.compactAt.catch(undefined) });
const PauseParams = z.object({ paused: z.boolean(), epoch: z.string().min(1).max(64), ...Fence });
const StateReply = z.object({ paused: z.boolean(), epoch: z.string().min(1).max(64) });
const EventParams = z.object({ id: AgentId, turn: z.number().int().positive(), event: z.record(z.string(), z.unknown()), ...Run, ...Fence });
const TranscriptParams = z.object({ id: AgentId, turn: z.number().int().positive(), file: z.string().min(1).max(64), text: z.string(), ...Run, ...Fence });
const TurnEndSchema = z.object({
  reason: z.enum(["end_turn", "refusal", "interrupted", "cancelled", "stopped", "failed"]),
  text: z.string().max(4 * 1024 * 1024).optional(),
  usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), contextTokens: z.number().int().nonnegative().optional() }).optional(),
  failure: SessionFailureSchema.optional(),
  /** The sentence the person reads for a failure (`TurnEnd.said`); an older MOSS sends none, and leaves it out of one it gets. */
  said: z.string().max(4 * 1024 * 1024).optional(),
  unread: z.literal(true).optional(),
});
const TurnEndedParams = z.object({ id: AgentId, turn: z.number().int().positive(), end: TurnEndSchema, ...Run, ...Fence });
const TurnStateReply = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running") }),
  z.object({ state: z.literal("ended"), end: TurnEndSchema }),
  z.object({ state: z.literal("unknown") }),
]);
/** What A tells the bot when the computer running its agent no longer knows the turn (ruling: never silent, never
 *  resumed by itself). */
export function cutOffText(computer: string): string {
  return `cut off: ${computer} restarted while it ran`;
}
/** B → A: the agent answered on its own after its last turn (an in-process agent's background work finished): its session
 *  on A starts a turn for it, whose end carries that answer. */
const LateParams = z.object({ id: AgentId, ...Fence });
const MessageParams = z.object({ id: AgentId, /** Left out: only the notice is asked for. */ text: z.string().min(1).max(MAX_STREAM_LINE).optional(), to: SessionId.optional(), summary: z.string().min(1).max(SEND_SUMMARY_MAX).optional(), notifyWhenIdle: z.boolean().optional(), ...Fence });

/** What an agent is told that asked for a notice of an environment whose MOSS knows none. */
export const OLDER_NO_NOTICE = "No notice comes: MOSS on your bot's environment is older and has none. Look with ListSessions when you need to know.";

/** What an agent is told whose bot's environment can't say which files it was given. */
export const OLDER_NO_FILES = "MOSS on your bot's environment is older and can't say which files you were given. Ask your bot to send the file to this environment.";

function parse<T>(schema: z.ZodType<T>, raw: unknown, what: string): T {
  const p = schema.safeParse(raw);
  if (!p.success) throw new ContractError("invalid", `${what}: ${p.error.issues[0]?.message ?? "bad params"}`);
  return p.data;
}

/** What B's driver is handed for a turn: the prompt A built from the turn's input (its images read on A). */
interface PeerPromptInput {
  from: "peer-prompt";
  prompt: { text: string; images?: PromptPicture[] };
}

/** The prompt of a turn A sent, or undefined for any other input (the manager's `promptOf` then applies). */
export function peerPromptOf(input: TurnInput): { text: string; images?: PromptPicture[] } | undefined {
  const i = input as unknown as Partial<PeerPromptInput>;
  return i.from === "peer-prompt" && i.prompt !== undefined ? i.prompt : undefined;
}

/** A turn A's user started is a `peer` turn on B: B can't check that the user sent it. */
function originOnPeer(origin: TurnOrigin): TurnOrigin {
  return origin === "user" ? "peer" : origin;
}

/** The level an agent B runs for A is judged at: A's routine level only when it isn't above B's own. */
export function peerLevel(asked: Level | undefined, own: Level): Level {
  return asked === undefined || levelAbove(asked, own) ? own : asked;
}

// -------------------------------------------------------------------------------------------------
// The link
// -------------------------------------------------------------------------------------------------

export interface AgentPeersOptions {
  transport: LinkTransport;
  /** A computer's device and whether its link is up (lane J's registry). */
  computer(name: string): { device: string; online: boolean } | undefined;
  /** Paired devices that run a core (lane J's node's `mayCall`). */
  mayCall(device: string): boolean;
  /** This computer's lease fence (#237); left out, nothing is carried or judged. */
  fence?: ActFence;
  /** This computer's pause switch, forwarded to the computers running its bots' agents. */
  pause?: AgentPauseGate;
  clock: Pick<Clock, "now">;
  /** The MOSS home: its fenced run folder keeps the boot counter the link epoch's base orders by. */
  home: string;
  /** How long a turn waits for a dropped link (`LINK_GRACE_MS`); tests shorten it. */
  linkGraceMs?: number;
  /** The first delay before asking a device for its state again (1 s, doubling to `RESYNC_MAX_MS`); tests shorten it. */
  resyncBaseMs?: number;
  /** What the outbox keeps for one device (`OUTBOX_BYTES`); tests shrink it. */
  outboxBytes?: number;
  /** How long a stop or an interrupt is tried for a computer out of reach before it is given up
   *  (`OUTBOX_OFFLINE_WINDOW_MS`); tests shorten it. */
  offlineWindowMs?: number;
  log?: (line: string) => void;
}

interface RunningTurn {
  turn: number;
  /** The opener's daemon that sent it (`Run`), echoed on its notices. */
  key?: string;
  device: string;
  abort: AbortController;
  /** The opener ended this turn on its side (at the link's grace) or lost it: nothing more of it is sent. */
  closed: boolean;
  /** Its reports overflowed the outbox: it was interrupted, and nothing more of it is queued but its end. */
  overflowed: boolean;
  /** How it ends when this side ended it (its opener away past the grace), in place of the driver's `interrupted`. */
  endAs?: TurnEnd;
}

/** Both sides of agents on other computers, for one daemon: A's drivers for the agents it placed elsewhere, and B's
 *  service for the agents other computers placed here. */
export class AgentPeers {
  readonly #o: AgentPeersOptions;
  readonly #manager: AgentManager;
  readonly #offs: Unsubscribe[] = [];
  /** B: the pause state each asking device last sent; a dropped link reads as paused. */
  readonly #peerPaused = new Map<string, boolean>();
  readonly #pauseWatchers = new Set<(device: string) => void>();
  /** B: the turn running for each agent, and when its last turn has wound down. */
  readonly #running = new Map<string, RunningTurn>();
  readonly #settled = new Map<string, Promise<void>>();
  /** B: each agent's last turn end that went to its opener, kept for `agent.turnState` (a notice can be lost with the
   *  link after it left the outbox). */
  readonly #lastEnd = new Map<string, { device: string; turn: number; key?: string; end: TurnEnd }>();
  /** B: a turn interrupted here and still winding down: its end isn't queued yet, so it still counts as running. */
  readonly #ending = new Map<string, RunningTurn>();
  /** A: each remote agent's driver. */
  readonly #drivers = new Map<string, RemoteAgentDriver>();
  /** A: the link epoch's base and each device's count; B: each device's last epoch, and the one in force at its drop. */
  readonly #epochBase: string;
  readonly #epochN = new Map<string, number>();
  readonly #lastEpoch = new Map<string, string>();
  readonly #staleEpoch = new Map<string, string>();
  /** B: each device's highest-ranked base seen. A direct reply can take over with an older-ranked base; the bases it
   *  replaced, up to this one, stay retired for messages. */
  readonly #highBase = new Map<string, string>();
  /** B: devices whose state it has taken since their link last came back, and those it is asking again. */
  readonly #accepted = new Set<string>();
  readonly #resyncing = new Set<string>();
  /** B: each device's link generation, one up at each drop: a reply counts as direct only on the generation it was
   *  asked on. */
  readonly #linkGen = new Map<string, number>();
  readonly #asking = new Set<string>();
  #closed = false;
  /** Devices whose link is down, and each device's notices waiting for it. */
  readonly #down = new Set<string>();
  /** B: devices whose link came back but which haven't said their state yet: their notices wait, so a turn they
   *  closed meanwhile (`agent.interrupt`, closed) is taken out before anything of it goes. */
  readonly #awaitingState = new Set<string>();
  readonly #outbox = new Map<string, { items: { method: string; params: Record<string, unknown>; size: number }[]; bytes: number; sending: boolean }>();
  /** B: a device whose link is down past the grace has its agents' turns ended. */
  readonly #downTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** A: stops of agents placed on another computer that are being tried now, through the offline window
   *  (`stopAgent`); in memory only: one that computer doesn't take within it is given up, never kept for later. While
   *  one is tried, that computer holds this side's agents (paused). */
  readonly #stops = new Map<string, { device: string; computer: string }>();
  readonly #sendingStops = new Map<string, Promise<boolean>>();
  /** A: why each stop's last try failed: the computer couldn't be reached, or it didn't confirm (a timeout, a lease
   *  briefly behind). */
  readonly #stopFail = new Map<string, "unreachable" | "unconfirmed">();
  /** A: each stop being tried, and the stops given up (until a TaskStop tries again): where it went, and why. */
  readonly #stopping = new Map<string, Promise<boolean>>();
  readonly #stopGivenUp = new Map<string, { device: string; computer: string; why: "unreachable" | "unconfirmed" }>();
  /** When each device's link went down, and who waits for it to come back. */
  readonly #downAt = new Map<string, number>();
  /** A device with no link up and no drop seen this run (off when MOSS started): when a dial to it first failed. */
  readonly #unreachedAt = new Map<string, number>();
  /** Devices with a dial going in the background (one off past its window), so its link coming up is heard. */
  readonly #dialing = new Set<string>();
  readonly #upWaiters = new Map<string, Set<() => void>>();
  /** A: devices whose owed stops and interrupts are tried again while the link is up, and the wake for each wait. */
  readonly #owedLoops = new Set<string>();
  readonly #owedKick = new Map<string, () => void>();

  /** Serves the link's `agent.*` methods and hands the manager this side (`attachPeers`). */
  constructor(manager: AgentManager, o: AgentPeersOptions) {
    this.#o = o;
    this.#manager = manager;
    // This daemon's base, from the boot counter in its home, before any link comes up.
    this.#epochBase = nextBootBase(o.home);
    dropPendingStops(o.home, o.log);
    const t = o.transport;
    const guard = (from: string) => {
      if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
    };
    // ---- B: agents other computers place here ----
    this.#offs.push(t.handle("agent.open", async (raw, from) => {
      guard(from);
      const p = parse(OpenParams, raw, "agent.open");
      checkActFence(o.fence, p.fence, "agent.open", from);
      this.#heard(from);
      // Another device opening an agent it didn't open is a takeover: a current token proves only that its view of the
      // lease is current, so it must also be the lease's holder by this computer's own lease (the controller's ruling),
      // past its record's end the holder whose acts this computer takes through the exception (`token`).
      const have = this.#manager.peerHosted(p.id);
      if (have && have.peer.device !== from && this.#o.fence?.token()?.holder !== from) {
        throw new ContractError("refused", "only the main environment may take over an agent another environment opened");
      }
      // A running turn never outlives a fresh open from its own opener (the controller's ruling): an opener opens only
      // from a new driver (a restart, a crash, a graceful close) or after `not_found`, so it has no turn running here,
      // and one still running is one it lost, its closing interrupt included. It ends closed, before the open's state
      // can let it go on.
      if (have) this.#abortTurn(p.id, true);
      this.#stateFrom(from, p.epoch, p.paused);
      const { paused: _paused, epoch: _epoch, fence: _fence, ...open } = p;
      if (p.projectMember) await this.#manager.checkPeerMember(p.root, p.backend);
      const { rebound, pluginId } = this.#manager.openForPeer(open, from);
      // The old opener's turn ends here, and nothing more of it is sent; a hold looks at the new opener's switch.
      if (rebound) {
        this.#abortTurn(p.id, true);
        for (const fn of this.#pauseWatchers) fn(from);
      }
      return { ok: true, pluginId };
    }));
    this.#offs.push(t.handle("agent.look", async (raw, from) => {
      guard(from);
      const { fence: _fence, ...q } = parse(LookParams, raw, "agent.look");
      checkActFence(o.fence, _fence, "agent.look", from);
      this.#heard(from);
      return this.#manager.lookForPeer({ backend: q.backend, bot: q.bot, ...(q.root === undefined ? {} : { root: q.root }) });
    }));
    this.#offs.push(t.handle("agent.startOptions", async (raw, from) => {
      guard(from);
      const p = parse(OptionsParams, raw, "agent.startOptions");
      checkActFence(o.fence, p.fence, "agent.startOptions", from);
      this.#heard(from);
      return (await this.#manager.startOptions(p.backend)) ?? { backend: p.backend, known: false, source: "unknown", models: [] };
    }));
    this.#offs.push(t.handle("agent.turn", (raw, from) => {
      guard(from);
      const p = parse(TurnParams, raw, "agent.turn");
      checkActFence(o.fence, p.fence, "agent.turn", from);
      this.#heard(from);
      const e = this.#own(p.id, from);
      this.#stateFrom(from, p.epoch, p.paused);
      if (this.#running.has(p.id)) throw new ContractError("conflict", "this agent is already running a turn");
      const abort = new AbortController();
      const key = parseEpoch(p.epoch)?.base;
      const run: RunningTurn = { turn: p.turn, ...(key === undefined ? {} : { key }), device: from, abort, closed: false, overflowed: false };
      const tag = key === undefined ? {} : { run: key };
      this.#running.set(p.id, run);
      const ctl: TurnControl = {
        origin: originOnPeer(p.origin),
        signal: abort.signal,
        onFold: () => () => {},
        record: (event) => this.#report(p.id, run, "agent.event", { id: p.id, turn: p.turn, ...tag, event }),
      };
      const input: PeerPromptInput = { from: "peer-prompt", prompt: p.prompt };
      // A turn starts only once the one before it has wound down (an interrupted turn's cancel may still be running).
      const before = this.#settled.get(p.id) ?? Promise.resolve();
      const settled = before
        .then(() => (abort.signal.aborted ? ({ reason: "interrupted" } as TurnEnd) : e.driver.turn(input as unknown as TurnInput, ctl)))
        .catch((err): TurnEnd => ({ reason: "failed", failure: "error", text: err instanceof Error ? err.message : String(err) }))
        .then((end) => {
          if (this.#running.get(p.id) === run) this.#running.delete(p.id);
          if (this.#ending.get(p.id) === run) this.#ending.delete(p.id);
          // A turn its opener closed, or another device took over, ends here; nobody is left to tell.
          if (!run.closed && e.peer.device === from) {
            const ended = run.endAs ?? end;
            this.#lastEnd.set(p.id, { device: from, turn: p.turn, ...(key === undefined ? {} : { key }), end: ended });
            this.#notify(from, "agent.turnEnded", { id: p.id, turn: p.turn, ...tag, end: ended });
          }
        });
      this.#settled.set(p.id, settled);
      void settled.then(() => { if (this.#settled.get(p.id) === settled) this.#settled.delete(p.id); });
      return { accepted: true };
    }));
    this.#offs.push(t.handle("agent.interrupt", async (raw, from) => {
      guard(from);
      const p = parse(InterruptParams, raw, "agent.interrupt");
      checkActFence(o.fence, p.fence, "agent.interrupt", from);
      this.#heard(from);
      this.#own(p.id, from);
      const run = this.#running.get(p.id);
      // A turn the opener already ended (at the link's grace) never goes on: it ends here, unreported.
      if (run && (p.turn === undefined || run.turn <= p.turn)) this.#abortTurn(p.id, p.closed === true);
      return { ok: true };
    }));
    this.#offs.push(t.handle("agent.stop", async (raw, from) => {
      guard(from);
      const p = parse(IdParams, raw, "agent.stop");
      checkActFence(o.fence, p.fence, "agent.stop", from);
      this.#heard(from);
      const e = this.#manager.peerHosted(p.id);
      // Stopping one that is already gone is done.
      if (!e) return { ok: true };
      if (e.peer.device !== from) throw new ContractError("refused", "only the environment that opened this agent may stop it");
      this.#lastEnd.delete(p.id);
      await e.driver.stop();
      return { ok: true };
    }));
    this.#offs.push(t.handle("agent.forget", async (raw, from) => {
      guard(from);
      const p = parse(ForgetParams, raw, "agent.forget");
      checkActFence(o.fence, p.fence, "agent.forget", from);
      this.#heard(from);
      const e = this.#manager.peerHosted(p.id);
      const opener = e?.peer.device ?? openerOf(o.home, p.id);
      // After a takeover the session is the new main's: only the one that opened its agent last deletes it.
      if (opener !== undefined && opener !== from) throw new ContractError("refused", "only the environment that opened this agent last may delete it");
      this.#lastEnd.delete(p.id);
      await e?.driver.stop();
      return { ok: true, whole: await forgetPlaced(o.home, p.id, p.saved) };
    }));
    this.#offs.push(t.handle("agent.setModel", async (raw, from) => {
      guard(from);
      const p = parse(ModelParams, raw, "agent.setModel");
      checkActFence(o.fence, p.fence, "agent.setModel", from);
      this.#heard(from);
      this.#own(p.id, from);
      const set = await this.#manager.setModel(p.id, p.model, p.effort);
      return { ok: true, ...set };
    }));
    this.#offs.push(t.handle("agent.setLevel", async (raw, from) => {
      guard(from);
      const p = parse(LevelParams, raw, "agent.setLevel");
      checkActFence(o.fence, p.fence, "agent.setLevel", from);
      this.#heard(from);
      this.#own(p.id, from);
      return { ok: true, applies: await this.#manager.setLevel(p.id, p.level) };
    }));
    this.#offs.push(t.handle(OFFERS, async (raw, from) => {
      guard(from);
      const p = parse(IdParams, raw, OFFERS);
      checkActFence(o.fence, p.fence, OFFERS, from);
      this.#heard(from);
      this.#own(p.id, from);
      return this.#manager.offers(p.id);
    }));
    this.#offs.push(t.handle(SET_FOLDER, async (raw, from) => {
      guard(from);
      const p = parse(FolderParams, raw, SET_FOLDER);
      checkActFence(o.fence, p.fence, SET_FOLDER, from);
      this.#heard(from);
      this.#own(p.id, from);
      await this.#manager.setFolder(p.id, p.folder, p.on);
      return { folders: (await this.#manager.offers(p.id)).folders ?? [] };
    }));
    this.#offs.push(t.handle(SET_STYLE, async (raw, from) => {
      guard(from);
      const p = parse(StyleParams, raw, SET_STYLE);
      checkActFence(o.fence, p.fence, SET_STYLE, from);
      this.#heard(from);
      this.#own(p.id, from);
      await this.#manager.setStyle(p.id, p.style);
      return { ok: true };
    }));
    this.#offs.push(t.handle(SET_MANY, async (raw, from) => {
      guard(from);
      const p = parse(ManyParams, raw, SET_MANY);
      checkActFence(o.fence, p.fence, SET_MANY, from);
      this.#heard(from);
      this.#own(p.id, from);
      await this.#manager.setManyAgents(p.id, p.on);
      return { ok: true };
    }));
    this.#offs.push(t.handle(SET_COMPACT_AT, async (raw, from) => {
      guard(from);
      const p = parse(CompactAtParams, raw, SET_COMPACT_AT);
      checkActFence(o.fence, p.fence, SET_COMPACT_AT, from);
      this.#heard(from);
      this.#own(p.id, from);
      await this.#manager.setCompactAt(p.id, p.size);
      return { ok: true };
    }));
    this.#offs.push(t.handle("agent.turnState", (raw, from) => {
      guard(from);
      const p = parse(TurnStateParams, raw, "agent.turnState");
      checkActFence(o.fence, p.fence, "agent.turnState", from);
      this.#heard(from);
      // No agent here (this daemon restarted, or it was stopped): said as data, so the opener tells it from a computer
      // that serves no such method.
      const e = this.#manager.peerHosted(p.id);
      if (!e) return { state: "unknown" };
      if (e.peer.device !== from) throw new ContractError("refused", "only the environment that opened this agent may drive it; another one opens it again first");
      const same = (turn: number, key: string | undefined) => turn === p.turn && (p.run === undefined || key === undefined || key === p.run);
      const r = this.#running.get(p.id);
      if (r && r.device === from && same(r.turn, r.key)) return { state: "running" };
      // Interrupted and still winding down: its end comes once the driver's turn settles.
      const w = this.#ending.get(p.id);
      if (w && !w.closed && w.device === from && same(w.turn, w.key)) return { state: "running" };
      // Its end still waits in the outbox: it goes, after the turn's lines, once the opener has said its state.
      const queued = this.#outbox.get(from)?.items.some((m) => m.method === "agent.turnEnded" && m.params["id"] === p.id && same(m.params["turn"] as number, m.params["run"] as string | undefined));
      if (queued) return { state: "running" };
      const last = this.#lastEnd.get(p.id);
      if (last && last.device === from && same(last.turn, last.key)) return { state: "ended", end: last.end };
      return { state: "unknown" };
    }));
    this.#offs.push(t.onNotify("agent.pause", (raw, from) => {
      if (!o.mayCall(from)) return;
      const p = PauseParams.safeParse(raw);
      if (!p.success || !this.#fenceOk(p.data.fence, "agent.pause", from)) return;
      this.#heard(from);
      this.#stateFrom(from, p.data.epoch, p.data.paused);
    }));
    // A: another computer running this one's agents asks for its state after its link came back (it may have seen a
    // drop this side didn't): a new epoch, and the state as it is now.
    this.#offs.push(t.handle("agent.state", (raw, from) => {
      guard(from);
      const p = parse(IdParamsLoose, raw, "agent.state");
      // The return leg of agents this computer placed there: taken in the exception's window only while it has one there.
      checkActFence(o.fence, p.fence, "agent.state", from, [...this.#drivers.values()].some((d) => d.device === from));
      this.#heard(from);
      this.#bumpEpoch(from);
      // That computer saw a drop this side may not have: a turn's end it sent then may be lost, so A asks after its turns.
      for (const d of this.#drivers.values()) if (d.device === from) void d.resyncTurn();
      // It hears this side again: what this side still owes it goes now rather than at the next wait's end.
      this.#retryOwed(from, true);
      return { paused: this.#pausedFor(from), epoch: this.epochFor(from) };
    }));
    // ---- A: agents this computer placed elsewhere ----
    this.#offs.push(t.handle("agent.kept", async (raw, from) => {
      guard(from);
      const p = parse(KeptParams, raw, "agent.kept");
      if (!this.#driverFrom(p.id, from)) throw new ContractError("not_found", `no agent ${p.id} of yours runs there`);
      const text = this.#manager.keptOf(p.id, p.after);
      return text === undefined ? {} : { text };
    }));
    this.#offs.push(t.handle("agent.given", async (raw, from) => {
      guard(from);
      const p = parse(GivenParams, raw, "agent.given");
      if (!this.#driverFrom(p.id, from)) throw new ContractError("not_found", `no agent ${p.id} of yours runs there`);
      return { given: await this.#manager.wasGiven(p.id, p.file) };
    }));
    this.#offs.push(t.handle("agent.message", async (raw, from) => {
      guard(from);
      const p = parse(MessageParams, raw, "agent.message");
      // An agent this computer placed there, reporting back: taken in the exception's window only for that agent.
      checkActFence(o.fence, p.fence, "agent.message", from, this.#driverFrom(p.id, from) !== undefined);
      this.#heard(from);
      const d = this.#driverFrom(p.id, from);
      if (!d) throw new ContractError("refused", "no agent this environment placed on yours has that id");
      // (An older MOSS there reads `ok` alone.)
      return { ok: true, ...(await this.#manager.remoteMessage(p.id, p.text, p.to, { ...(p.summary === undefined ? {} : { summary: p.summary }), ...(p.notifyWhenIdle === true ? { notifyWhenIdle: true } : {}) })) };
    }));
    this.#offs.push(t.onNotify("agent.event", (raw, from) => {
      if (!o.mayCall(from)) return;
      const p = EventParams.safeParse(raw);
      if (!p.success || !this.#fenceOk(p.data.fence, "agent.event", from, this.#driverFrom(p.data.id, from) !== undefined)) return;
      this.#heard(from);
      if (this.#ourRun(p.data.run)) this.#driverFrom(p.data.id, from)?.event(p.data.turn, p.data.event);
    }));
    this.#offs.push(t.onNotify("agent.transcript", (raw, from) => {
      if (!o.mayCall(from)) return;
      const p = TranscriptParams.safeParse(raw);
      if (!p.success || !this.#fenceOk(p.data.fence, "agent.transcript", from, this.#driverFrom(p.data.id, from) !== undefined)) return;
      this.#heard(from);
      if (this.#ourRun(p.data.run)) this.#driverFrom(p.data.id, from)?.transcriptLine(p.data.turn, p.data.file, p.data.text);
    }));
    this.#offs.push(t.onNotify("agent.turnEnded", (raw, from) => {
      if (!o.mayCall(from)) return;
      const p = TurnEndedParams.safeParse(raw);
      if (!p.success || !this.#fenceOk(p.data.fence, "agent.turnEnded", from, this.#driverFrom(p.data.id, from) !== undefined)) return;
      this.#heard(from);
      if (this.#ourRun(p.data.run)) this.#driverFrom(p.data.id, from)?.ended(p.data.turn, p.data.end as TurnEnd);
    }));
    this.#offs.push(t.onNotify("agent.truncated", (raw, from) => {
      if (!o.mayCall(from)) return;
      const p = TruncatedParams.safeParse(raw);
      if (!p.success || !this.#fenceOk(p.data.fence, "agent.truncated", from, this.#driverFrom(p.data.id, from) !== undefined)) return;
      this.#heard(from);
      if (this.#ourRun(p.data.run)) this.#driverFrom(p.data.id, from)?.truncatedThere(p.data.turn);
    }));
    this.#offs.push(t.onNotify("agent.late", (raw, from) => {
      if (!o.mayCall(from)) return;
      const p = LateParams.safeParse(raw);
      if (!p.success || !this.#fenceOk(p.data.fence, "agent.late", from, this.#driverFrom(p.data.id, from) !== undefined)) return;
      this.#heard(from);
      if (this.#driverFrom(p.data.id, from)) this.#manager.remoteLate(p.data.id);
    }));
    // ---- Both: the link to a device went down or came back ----
    this.#offs.push(t.watch((view) => {
      if (view.up) {
        this.#unreachedAt.delete(view.peer);
        this.#wakeUpWaiters(view.peer);
        this.#up(view.peer);
        // A stop being tried when no drop was seen here first goes now too.
        this.#retryStops(view.peer);
        return;
      }
      if (this.#down.has(view.peer)) return;
      this.#down.add(view.peer);
      this.#downAt.set(view.peer, Date.now());
      this.#linkGen.set(view.peer, (this.#linkGen.get(view.peer) ?? 0) + 1);
      // B: the epoch in force now is the old link's; nothing carrying it counts after this, and its state is asked for
      // again at the next link-up.
      this.#accepted.delete(view.peer);
      const last = this.#lastEpoch.get(view.peer);
      if (last !== undefined) this.#staleEpoch.set(view.peer, last);
      // B: the agents that computer opened are held, as if paused (fail closed), until it says again; their turns
      // stay, and what they report waits in the outbox. Past the grace, their turns end.
      this.#setPeerPaused(view.peer, true);
      const device = view.peer;
      this.#downTimers.set(device, setTimeout(() => {
        this.#downTimers.delete(device);
        // Ended, not closed: its end waits in the outbox, so the opener's turn ends when the link is back.
        for (const [id, r] of [...this.#running]) {
          if (r.device !== device) continue;
          // Cancelled, not failed: a failed session takes no more turns, and this one should go on once both are back.
          r.endAs = { reason: "cancelled", text: "The bot's environment was out of reach for too long, so this turn was stopped; message the agent to go on." };
          this.#abortTurn(id);
        }
      }, this.linkGraceMs));
      // A: a turn running there waits for the link, up to the grace.
      for (const d of this.#drivers.values()) if (d.device === view.peer) d.linkDown();
    }));
    // A: the pause switch moving reaches every computer running its agents.
    const off = o.pause?.watch?.(() => {
      for (const device of new Set([...this.#drivers.values()].map((d) => d.device))) this.#notify(device, "agent.pause", { paused: this.#pausedFor(device) });
    });
    if (off) this.#offs.push(off);
    manager.attachPeers(this);
  }

  /** The link to `device` is back: by the transport's word, or by an authenticated message from it that came first. */
  #up(device: string): void {
    if (!this.#down.delete(device)) return;
    this.#downAt.delete(device);
    this.#wakeUpWaiters(device);
    const timer = this.#downTimers.get(device);
    if (timer !== undefined) clearTimeout(timer);
    this.#downTimers.delete(device);
    // B: what it kept while the link was down goes once that computer has said its state (its closing interrupts come
    // first), in order.
    if ((this.#outbox.get(device)?.items.length ?? 0) > 0) this.#awaitingState.add(device);
    // A: a turn it ended at the grace is interrupted there first, then its pause state goes again, which lets the
    // agents there go on.
    const drivers = [...this.#drivers.values()].filter((d) => d.device === device);
    // A new link epoch, with or without agents there now (an agent opened or opened again later, as a message to a stopped one does,
    // says its state on this link): what this side says from now on is told apart from anything the old link still delivers.
    this.#bumpEpoch(device);
    if (drivers.length > 0 || this.#stopsFor(device)) {
      // A failed closing interrupt or owed stop sends no state: that computer stays held (fail closed), and the next
      // link-up, or the agent's next turn, tries it again. Each driver then asks after the turn it waits on.
      void Promise.all([this.#sendStops(device), ...drivers.map((d) => d.linkUp())]).then((ok) => {
        if (ok.every(Boolean)) this.#notify(device, "agent.pause", { paused: this.#pausedFor(device) });
        else this.#retryOwed(device);
        for (const d of drivers) void d.resyncTurn();
      });
    }
    // B: it asks the computer that opened agents here for its state as it is now, in case that side saw no drop.
    if (this.#manager.peerHostedBy(device)) void this.#resync(device);
  }

  /** B: asks `device` for its state until it takes one (1 s, doubling to 30 s), while it still holds that device's
   *  agents; it stops when the link goes down again, and starts over at the next link-up. */
  async #resync(device: string): Promise<void> {
    if (this.#resyncing.has(device)) return;
    this.#resyncing.add(device);
    let delay = this.#o.resyncBaseMs ?? 1_000;
    const go = () => !this.#closed && !this.#down.has(device) && !this.#accepted.has(device) && this.#manager.peerHostedBy(device);
    try {
      while (go()) {
        try {
          if (await this.#askState(device)) return;
        } catch {
          // Asked again after the delay.
        }
        if (!go()) return;
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, RESYNC_MAX_MS);
      }
    } finally {
      this.#resyncing.delete(device);
    }
  }

  /** B: asks `device` for its state on the link as it is now; its direct reply, if the link didn't drop meanwhile,
   *  takes over even when its base ranks older (the daemon there holds the lock and answers on the live link; a late
   *  message of an earlier daemon can't be a reply). True when a state was taken. */
  async #askState(device: string): Promise<boolean> {
    if (this.#asking.has(device)) return false;
    this.#asking.add(device);
    try {
      const gen = this.#linkGen.get(device) ?? 0;
      const r = StateReply.safeParse(await this.request<unknown>(device, "agent.state", {}, undefined, STATE_TIMEOUT_MS));
      if (!r.success || this.#down.has(device) || (this.#linkGen.get(device) ?? 0) !== gen) return false;
      return this.#stateFrom(device, r.data.epoch, r.data.paused, "direct");
    } finally {
      this.#asking.delete(device);
    }
  }

  // ---- The link epoch (the controller's ruling on #240's reconnect race) ----

  /** A: this computer's link epoch toward a device, on every message that carries its state: a base per daemon (its
   *  boot counter and 64 random bits, so bases order by daemon start whatever the wall clock does, and a restart never
   *  repeats one) and a count of this side's link-ups to that device. */
  epochFor(device: string): string {
    return `${this.#epochBase}:${this.#epochN.get(device) ?? 0}`;
  }

  #bumpEpoch(device: string): void {
    this.#epochN.set(device, (this.#epochN.get(device) ?? 0) + 1);
  }

  /** B: a state from `device` counts only when it is newer than anything of the old link: in the same daemon's base, a
   *  count past the one in force when the link last dropped and not below the last one seen; a base older than the
   *  last one seen (an earlier daemon's, seen before or not) never counts on a message, nor does one ranked at or
   *  below the highest base seen once a direct reply took over with an older-ranked one (the daemons it replaced are
   *  retired: a late, reordered message of theirs never ends the live daemon's turns). A newer base is a new daemon there (a
   *  restart or a crash): no turn of the old one goes on, so they end, closed, before its state applies (a running
   *  turn never outlives a fresh opener). A state never lifts a hold while the link is down (`#setPeerPaused`).
   *  True when it was taken. */
  #stateFrom(device: string, epoch: string, paused: boolean, how: "message" | "direct" = "message"): boolean {
    const e = parseEpoch(epoch);
    if (!e) return false;
    const last = parseEpoch(this.#lastEpoch.get(device));
    const stale = parseEpoch(this.#staleEpoch.get(device));
    const high = this.#highBase.get(device);
    const older = last !== undefined && last.base !== e.base && (compareBases(e.base, last.base) < 0 || (high !== undefined && compareBases(e.base, high) <= 0));
    if (older && how !== "direct") {
      // An older base on a message: an earlier daemon's late message, or a daemon whose counter went back. Only the
      // direct reply to this side's own question on the live link tells them apart (only the lock holder answers).
      if (!this.#down.has(device)) void this.#askState(device).catch(() => {});
      return false;
    }
    if (last && last.base === e.base && e.n < last.n) return false;
    if (stale && stale.base === e.base && e.n <= stale.n) return false;
    if (last && last.base !== e.base) {
      for (const [id, r] of [...this.#running]) if (r.device === device) this.#abortTurn(id, true);
    }
    this.#staleEpoch.delete(device);
    this.#lastEpoch.set(device, epoch);
    if (high === undefined || compareBases(e.base, high) > 0) this.#highBase.set(device, e.base);
    this.#accepted.add(device);
    this.#setPeerPaused(device, paused);
    return true;
  }

  /** An authenticated message from `device` (paired, its token judged): when this side still has its link down, the
   *  link-up steps run before anything the message says is applied, but only if the transport says the link is up
   *  right now (the controller's ruling): a message taken before a drop and handled after it proves nothing, so its
   *  content is still handled but the hold and the grace stay. */
  #heard(device: string): void {
    if (!this.#down.has(device)) return;
    if (this.#o.transport.links().some((l) => l.peer === device && l.up)) this.#up(device);
  }

  close(): void {
    this.#closed = true;
    for (const off of this.#offs.splice(0)) off();
    for (const r of this.#running.values()) r.abort.abort();
    this.#running.clear();
    for (const t of this.#downTimers.values()) clearTimeout(t);
    this.#downTimers.clear();
    for (const set of this.#upWaiters.values()) for (const fn of set) fn();
    this.#upWaiters.clear();
  }

  // ---- B ----

  /** Whether the computer that opened an agent here has its bots paused (a dropped link counts as paused). */
  peerPaused(device: string): boolean {
    return this.#peerPaused.get(device) ?? true;
  }

  /** Called when a device's forwarded pause state may have moved. */
  watchPeerPause(fn: (device: string) => void): Unsubscribe {
    this.#pauseWatchers.add(fn);
    return () => this.#pauseWatchers.delete(fn);
  }

  /** A: this computer's state, as a notice to a device. */
  sendState(device: string): void {
    this.#notify(device, "agent.pause", { paused: this.#pausedFor(device) });
  }

  /** B → A: one line of an agent's transcript (its secrets already replaced), only while a turn of that device runs
   *  and isn't closed. */
  sendTranscript(device: string, id: string, file: string, text: string): void {
    const run = this.#running.get(id);
    if (!run || run.device !== device) return;
    this.#report(id, run, "agent.transcript", { id, turn: run.turn, ...(run.key === undefined ? {} : { run: run.key }), file, text });
  }

  /** B → A: an agent's `SendMessage`, to its bot's computer, which checks where it may go. Answers in that computer's words; an older MOSS there
   *  sends the message and says only that it did, and knows no notice. */
  async sendMessage(device: string, id: string, text: string | undefined, to?: string, more: MessageMore = {}): Promise<void | { said: string }> {
    const link = await this.#o.transport.connect(device);
    let answer: { said?: unknown } | undefined;
    try {
      answer = await link.request<{ said?: unknown } | undefined>("agent.message", { id, ...(text === undefined ? {} : { text }), ...(to === undefined ? {} : { to }), ...more, ...fenceParam(this.#o.fence) });
    } catch (err) {
      if (text === undefined && err instanceof ContractError && err.code === "invalid") throw new ContractError("refused", OLDER_NO_NOTICE);
      throw err;
    }
    if (typeof answer?.said === "string") return { said: answer.said };
    return more.notifyWhenIdle === true ? { said: `Sent. ${OLDER_NO_NOTICE}` } : undefined;
  }

  #setPeerPaused(device: string, paused: boolean): void {
    // A state that arrived on a request the link has since dropped never lifts the hold: a dropped link reads as
    // paused until that computer says otherwise over the link that's back.
    if (!paused && this.#down.has(device)) return;
    // The opener said its state: what waited for it goes now.
    if (this.#awaitingState.delete(device)) this.#flush(device);
    if (this.#peerPaused.get(device) === paused) return;
    this.#peerPaused.set(device, paused);
    for (const fn of this.#pauseWatchers) fn(device);
  }

  #own(id: string, from: string): PeerHostedAgent {
    const e = this.#manager.peerHosted(id);
    if (!e) throw new ContractError("not_found", `no agent ${id} here; open it again`);
    if (e.peer.device !== from) throw new ContractError("refused", "only the environment that opened this agent may drive it; another one opens it again first");
    return e;
  }

  /** Interrupts an agent's running turn; `close`: its opener has ended it, so nothing more of it is sent. */
  #abortTurn(id: string, close = false): void {
    const r = this.#running.get(id);
    if (!r) return;
    if (close) {
      r.closed = true;
      // What it reported that hasn't gone yet never goes.
      const box = this.#outbox.get(r.device);
      if (box) {
        const keep = box.items.filter((m) => !(m.params["id"] === id && m.params["turn"] === r.turn && m.method !== "agent.turnEnded"));
        box.bytes = keep.reduce((n, m) => n + m.size, 0);
        box.items = keep;
      }
    }
    this.#running.delete(id);
    this.#ending.set(id, r);
    r.abort.abort();
  }

  /** B → A: a running turn's event or transcript line. Past the outbox's bound it fails closed: the turn is
   *  interrupted, one marker goes in its place, in order, and nothing more of it is queued but its end. */
  #report(id: string, run: RunningTurn, method: string, params: Record<string, unknown>): void {
    if (run.closed || run.overflowed) return;
    const size = sizeOf(params);
    const box = this.#box(run.device);
    // While the other environment is away the lines of edits wait only in the outbox's first half: they never cost the turn its place.
    if ((params["event"] as { type?: unknown } | undefined)?.type === EDIT_LINES_EVENT && box.bytes + size > (this.#o.outboxBytes ?? OUTBOX_BYTES) / 2) return;
    if (box.bytes + size > (this.#o.outboxBytes ?? OUTBOX_BYTES)) {
      run.overflowed = true;
      this.#notify(run.device, "agent.truncated", { id, turn: run.turn, ...(run.key === undefined ? {} : { run: run.key }) });
      if (this.#running.get(id) === run) run.abort.abort();
      return;
    }
    this.#notify(run.device, method, params);
  }

  // ---- A ----

  /** A remote agent's driver, made once per session. */
  driver(entry: RemoteAgentEntry): RemoteAgentDriver {
    let d = this.#drivers.get(entry.id);
    if (!d) {
      // A driver for an id whose agent was stopped (a message starts it again): a stop still being tried for the old one never
      // lands on the new, and its turns count on from the old one's.
      this.#stops.delete(entry.id);
      this.#stopping.delete(entry.id);
      this.#stopFail.delete(entry.id);
      d = new RemoteAgentDriver(this, entry, this.#lastTurn.get(entry.id) ?? 0);
      this.#drivers.set(entry.id, d);
    }
    return d;
  }

  /** A: an agent was opened again there: a stop given up for it earlier is moot (kept until then, so a refused open leaves it retryable). */
  opened(id: string): void {
    this.#stopGivenUp.delete(id);
  }

  /** A: the number of each agent's latest turn, kept across its drivers (this daemon's run). */
  readonly #lastTurn = new Map<string, number>();
  noteTurn(id: string, turn: number): void {
    this.#lastTurn.set(id, turn);
  }

  forget(id: string): void {
    this.#drivers.delete(id);
  }

  /** A turn notice of this daemon's (or of a peer that names none). */
  #ourRun(run: string | undefined): boolean {
    return run === undefined || run === this.#epochBase;
  }

  /** This daemon's base, which B echoes on a turn's notices. */
  get run(): string {
    return this.#epochBase;
  }

  isDown(device: string): boolean {
    return this.#down.has(device);
  }

  get resyncBaseMs(): number {
    return this.#o.resyncBaseMs ?? 1_000;
  }

  /** A computer's device whether or not it is online now. */
  knownDevice(computer: string): string | undefined {
    return this.#o.computer(computer)?.device;
  }

  /** A: stops an agent on another computer: tried until that computer takes it, through the offline window
   *  (`offlineWindowMs`: tried again when its link comes up, and on a backoff); true when it did. One it doesn't take
   *  within the window is given up, kept nowhere: the agent may still be running there (`stopSettled` says so). */
  stopAgent(id: string, device: string, computer: string): Promise<boolean> {
    const going = this.#stopping.get(id);
    if (going) return going;
    this.#stopGivenUp.delete(id);
    const run = this.#tryStop(id, device, computer).finally(() => {
      if (this.#stopping.get(id) === run) this.#stopping.delete(id);
    });
    this.#stopping.set(id, run);
    return run;
  }

  async #tryStop(id: string, device: string, computer: string): Promise<boolean> {
    const s = { device, computer };
    this.#stops.set(id, s);
    const deadline = Date.now() + this.offlineWindowMs;
    let delay = this.resyncBaseMs;
    for (;;) {
      // A send already under way to that computer began before this stop was asked: this one goes in the next.
      await this.#sendingStops.get(device)?.catch(() => false);
      const ok = await this.#sendStops(device);
      if (this.#stops.get(id) !== s) {
        if (ok) this.sendState(device);
        return true;
      }
      if (this.#closed || Date.now() >= deadline) break;
      // The link coming up ends the wait early (and sends it, `#retryStops`).
      await this.#untilUp(device, Math.min(delay, deadline - Date.now()));
      delay = Math.min(delay * 2, RESYNC_MAX_MS);
    }
    // Not taken within the window: given up, nothing kept. That computer's hold on this side's agents lifts with the
    // next state this side sends it.
    const why = this.#down.has(device) || this.#stopFail.get(id) !== "unconfirmed" ? "unreachable" : "unconfirmed";
    if (this.#stops.get(id) === s) this.#stops.delete(id);
    this.#stopFail.delete(id);
    this.#stopGivenUp.set(id, { device, computer, why });
    this.#o.log?.(`agents: the stop of ${id} on ${computer} was given up: ${computer} ${why === "unreachable" ? "is off" : "didn't confirm it"} (it may still be running there)`);
    if (!this.#down.has(device) && !this.#owes(device)) this.sendState(device);
    return false;
  }

  /** A: how the stop of `id` ended, once it has: undefined when that computer took it (or none was asked), else where it
   *  went and why it was given up. `again`: a stop given up earlier is tried once more, through a new window. */
  /** Whether a stop of `id` was given up, so that `stopSettled` with `again` sends it. */
  stopOwed(id: string): boolean { return this.#stopGivenUp.has(id); }

  async stopSettled(id: string, o: { again?: boolean } = {}): Promise<{ computer: string; why: "unreachable" | "unconfirmed" } | undefined> {
    const failed = this.#stopGivenUp.get(id);
    if (o.again === true && failed !== undefined && !this.#stopping.has(id)) await this.stopAgent(id, failed.device, failed.computer);
    else await this.#stopping.get(id);
    const now = this.#stopGivenUp.get(id);
    return now === undefined ? undefined : { computer: now.computer, why: now.why };
  }

  /** A: whether `device` can be reached, waiting for its link through what is left of its offline window: false once its
   *  link has been down that long, at once. A device the person removed (the transport refuses it as not paired here,
   *  or revoked by the other side) is refused at once, "Not delivered: <computer> was removed from your computers". */
  async reachable(device: string, computer: string = device): Promise<boolean> {
    if (this.#down.has(device)) {
      const deadline = (this.#downAt.get(device) ?? Date.now()) + this.offlineWindowMs;
      if (Date.now() < deadline) await this.#untilUp(device, deadline - Date.now());
      return !this.#down.has(device);
    }
    if (this.#o.transport.links().some((l) => l.peer === device && l.up)) return true;
    // No link up and no drop seen this run (it was off when MOSS started, or isn't dialled yet): a dial says. One that
    // fails starts the same window, from the first failed dial, and is tried again until it ends.
    let delay = this.resyncBaseMs;
    for (;;) {
      const since = this.#unreachedAt.get(device);
      if (since !== undefined && Date.now() >= since + this.offlineWindowMs) {
        // Off past the window: off now. A dial goes on in the background only, so its link coming up is heard.
        this.#dialLater(device);
        return false;
      }
      try {
        await this.#o.transport.connect(device);
        this.#unreachedAt.delete(device);
        return true;
      } catch (err) {
        // Removed: this side no longer has it paired, or the other side revoked this one (`detail.revoked`). A computer that
        // doesn't know this device yet (`detail.unpaired`, as one that just restarted can say) is tried through the window.
        if (isContractError(err, "refused") && err.detail?.revoked === true) {
          throw new ContractError("refused", `Not delivered: ${computer} was removed from your environments`, { computer, notDelivered: true, removed: true, why: `${computer} was removed from your environments` });
        }
        // Not reached: the window decides.
      }
      if (this.#closed) return false;
      if (!this.#unreachedAt.has(device)) this.#unreachedAt.set(device, Date.now());
      const left = this.#unreachedAt.get(device)! + this.offlineWindowMs - Date.now();
      if (left <= 0) return false;
      await this.#untilUp(device, Math.min(left, delay));
      delay = Math.min(delay * 2, RESYNC_MAX_MS);
    }
  }

  #dialLater(device: string): void {
    if (this.#dialing.has(device) || this.#closed) return;
    this.#dialing.add(device);
    void this.#o.transport.connect(device).then(() => void this.#unreachedAt.delete(device), () => {}).finally(() => this.#dialing.delete(device));
  }

  #wakeUpWaiters(device: string): void {
    const waiters = this.#upWaiters.get(device);
    this.#upWaiters.delete(device);
    for (const fn of waiters ?? []) fn();
  }

  get offlineWindowMs(): number {
    return this.#o.offlineWindowMs ?? OUTBOX_OFFLINE_WINDOW_MS;
  }

  /** Waits until `device`'s link comes up, or `ms` passed (or this side closed). */
  #untilUp(device: string, ms: number): Promise<void> {
    if (this.#closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let set = this.#upWaiters.get(device);
      if (set === undefined) this.#upWaiters.set(device, (set = new Set()));
      const done = () => {
        clearTimeout(t);
        set!.delete(done);
        resolve();
      };
      const t = setTimeout(done, Math.max(0, ms));
      set.add(done);
    });
  }

  /** A: waits for `device`'s link up to `ms` (an interrupt tried through its window). */
  untilUp(device: string, ms: number): Promise<void> {
    return this.#untilUp(device, ms);
  }

  /** B → A: an agent run here for `device` answered on its own after its last turn; in order with its other notices. */
  sendLate(device: string, id: string): void {
    this.#notify(device, "agent.late", { id });
  }

  /** The conversation as the computer that keeps the session has it; undefined when it has none, or can't say (an older MOSS). */
  async kept(device: string, id: string, after?: string): Promise<string | undefined> {
    const r = await this.request<{ text?: unknown }>(device, "agent.kept", { id, ...(after === undefined ? {} : { after }) }).catch(() => undefined);
    return typeof r?.text === "string" ? r.text.slice(0, MAX_PROMPT / 2) : undefined;
  }

  /** Whether an agent run here for `device` was given a file: the conversation is there. */
  async given(device: string, id: string, file: string): Promise<boolean> {
    try {
      return (await this.request<{ given?: unknown }>(device, "agent.given", { id, file }))?.given === true;
    } catch (err) {
      if (servesNo(err, "agent.given")) throw new ContractError("refused", OLDER_NO_FILES);
      throw err;
    }
  }

  /** Has `computer` delete what the runtime keeps there of an agent this one placed there (`agent.forget`). */
  async forgetThere(o: { id: string; computer: string; saved: readonly string[] }): Promise<boolean> {
    const there = this.#o.computer(o.computer);
    if (there === undefined) throw new ContractError("computer_offline", `${o.computer} isn't paired here`);
    try {
      return (await this.request<{ whole?: unknown }>(there.device, "agent.forget", { id: o.id, saved: o.saved.slice(0, 1_000) }, undefined, 60_000))?.whole === true;
    } catch (err) {
      if (servesNo(err, "agent.forget")) throw new ContractError("refused", `${o.computer}'s MOSS is older; it goes once it is updated`);
      throw err;
    }
  }

  #owes(device: string): boolean {
    return this.#stopsFor(device) || [...this.#drivers.values()].some((d) => d.device === device && d.interruptOutstanding);
  }

  /** Tries what is owed to `device` again, 1 s doubling to 30 s, while its link is up and until it is taken, then this
   *  side's state goes (which lets that computer's agents go on): a failure that isn't the link's (a timeout, a lease
   *  briefly behind after a wake) never holds that computer's agents until the next drop. `now`: that computer was just
   *  heard from (it asked for this side's state), so the wait ends early. */
  #retryOwed(device: string, now = false): void {
    if (this.#owedLoops.has(device)) {
      if (now) this.#owedKick.get(device)?.();
      return;
    }
    if (this.#closed || this.#down.has(device) || !this.#owes(device)) return;
    this.#owedLoops.add(device);
    void (async () => {
      let delay = now ? 0 : this.resyncBaseMs;
      try {
        while (!this.#closed && !this.#down.has(device) && this.#owes(device)) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, delay);
            this.#owedKick.set(device, () => { clearTimeout(t); resolve(); });
          });
          this.#owedKick.delete(device);
          if (this.#closed || this.#down.has(device)) return;
          const drivers = [...this.#drivers.values()].filter((d) => d.device === device);
          const ok = await Promise.all([this.#sendStops(device), ...drivers.map((d) => d.settleOwed())]);
          if (ok.every(Boolean)) {
            this.#notify(device, "agent.pause", { paused: this.#pausedFor(device) });
            return;
          }
          delay = Math.min(Math.max(delay, this.resyncBaseMs) * 2, RESYNC_MAX_MS);
        }
      } finally {
        this.#owedLoops.delete(device);
        this.#owedKick.delete(device);
      }
    })();
  }

  #stopsFor(device: string): boolean {
    for (const s of this.#stops.values()) if (s.device === device) return true;
    return false;
  }

  /** Sends every stop owed to `device`, one at a time; true when none is left owed. A computer that no longer has the
   *  agent (it restarted) or where another device took it over has nothing left to stop for this one. */
  #sendStops(device: string): Promise<boolean> {
    const going = this.#sendingStops.get(device);
    if (going) return going;
    const run = (async () => {
      let ok = true;
      for (const [id, s] of [...this.#stops]) {
        if (s.device !== device || this.#closed) continue;
        try {
          await this.request(device, "agent.stop", { id }, undefined, STATE_TIMEOUT_MS);
        } catch (err) {
          if (!isContractError(err, "refused")) {
            ok = false;
            this.#stopFail.set(id, isContractError(err, "offline") || isContractError(err, "computer_offline") || isContractError(err, "closed") ? "unreachable" : "unconfirmed");
            this.#o.log?.(`agents: the stop of ${id} on ${s.computer} isn't taken yet: ${err instanceof Error ? err.message : String(err)}`);
            continue;
          }
        }
        if (this.#stops.get(id) === s) {
          this.#stops.delete(id);
          this.#stopFail.delete(id);
        }
      }
      return ok;
    })().finally(() => this.#sendingStops.delete(device));
    this.#sendingStops.set(device, run);
    return run;
  }

  /** Owed stops to a device whose link is up, outside the link-up steps (a daemon that started with them owed). */
  #retryStops(device: string): void {
    if (!this.#stopsFor(device) || this.#down.has(device)) return;
    void this.#sendStops(device).then((ok) => { if (ok) this.sendState(device); else this.#retryOwed(device); });
  }

  /** The device a computer is on, or offline. */
  deviceOf(computer: string): string {
    const c = this.#o.computer(computer);
    if (!c) throw new ContractError("not_found", `no environment ${computer}`);
    if (!c.online) throw new ContractError("computer_offline", `${computer} is offline`, { computer });
    return c.device;
  }

  /** A: `agent.look` on `computer`; undefined when that environment is on a version that has none. */
  async lookAtStart(computer: string, q: StartLook): Promise<StartPlace | undefined> {
    const got = await this.#ask(computer, "agent.look", { ...q });
    if (got === undefined) return undefined;
    const p = LookReply.safeParse(got);
    if (!p.success || !p.data.root.startsWith(`home/${computer}/`)) throw new ContractError("failed", `${computer} didn't say whether the agent can start there; try again`);
    return { computer, root: p.data.root, ...(p.data.own === true ? { own: true as const } : {}) };
  }

  /** A: what an agent offers to start with on `computer`; undefined when that environment can't say. */
  async startOptions(computer: string, backend: string): Promise<AgentBackendOptions | undefined> {
    const p = AgentBackendOptions.safeParse(await this.#ask(computer, "agent.startOptions", { backend }));
    return p.success ? p.data : undefined;
  }

  /** One read-only question; undefined when that environment serves no such method (an earlier version). */
  async #ask(computer: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.request<unknown>(this.deviceOf(computer), method, params, undefined, LOOK_TIMEOUT_MS);
    } catch (err) {
      if (isContractError(err, "not_found") && err.message.includes(`serves no \`${method}\``)) return undefined;
      throw err;
    }
  }

  /** This computer's pause switch: true while its bots and their agents are paused. */
  #paused(): boolean {
    return this.#o.pause ? !this.#o.pause.mayAct() : false;
  }

  /** The state this computer tells a device: paused while its switch is, and while a turn it closed there hasn't
   *  been interrupted yet (fail closed). */
  #pausedFor(device: string): boolean {
    return this.#paused() || this.#stopsFor(device) || [...this.#drivers.values()].some((d) => d.device === device && d.interruptOutstanding);
  }

  pauseGate(): AgentPauseGate | undefined {
    return this.#o.pause;
  }

  get linkGraceMs(): number {
    return this.#o.linkGraceMs ?? LINK_GRACE_MS;
  }

  async request<R>(device: string, method: string, params: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<R> {
    const link = await this.#o.transport.connect(device, signal ? { signal } : {});
    const state = method === "agent.open" || method === "agent.turn" ? { paused: this.#pausedFor(device), epoch: this.epochFor(device) } : {};
    return link.request<R>(method, { ...params, ...state, ...fenceParam(this.#o.fence) }, { ...(signal ? { signal } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  }

  #driverFrom(id: string, from: string): RemoteAgentDriver | undefined {
    const d = this.#drivers.get(id);
    return d && d.device === from ? d : undefined;
  }

  // ---- Both ----

  #box(device: string) {
    let box = this.#outbox.get(device);
    if (!box) {
      box = { items: [], bytes: 0, sending: false };
      this.#outbox.set(device, box);
    }
    return box;
  }

  /** Notices to one device go in order through its outbox, kept while the link is down and sent when it is back.
   *  Nothing is dropped here: a turn's reports are bounded before they come in (`#report`), and the pause, a turn's
   *  end and the truncation marker are small and always kept. */
  #notify(device: string, method: string, params: Record<string, unknown>): void {
    const box = this.#box(device);
    // Only the latest pause state is worth sending, with this side's link epoch as it is now.
    if (method === "agent.pause") {
      params = { ...params, epoch: this.epochFor(device) };
      const keep = box.items.filter((m) => m.method !== "agent.pause");
      if (keep.length !== box.items.length) {
        box.items = keep;
        box.bytes = keep.reduce((n, m) => n + m.size, 0);
      }
    }
    const size = sizeOf(params);
    box.items.push({ method, params, size });
    box.bytes += size;
    this.#flush(device);
  }

  #flush(device: string): void {
    const box = this.#outbox.get(device);
    if (!box || box.sending || box.items.length === 0 || this.#down.has(device)) return;
    box.sending = true;
    void (async () => {
      try {
        const link = await this.#o.transport.connect(device);
        while (!this.#down.has(device)) {
          // While that computer hasn't said its state, only this one's own pause state goes (it is what the other
          // side waits for); reports wait.
          const i = this.#awaitingState.has(device) ? box.items.findIndex((m) => m.method === "agent.pause") : box.items.length > 0 ? 0 : -1;
          if (i < 0) break;
          const m = box.items[i]!;
          link.notify(m.method, { ...m.params, ...fenceParam(this.#o.fence) });
          // Taken off only once the link took it.
          box.items.splice(i, 1);
          box.bytes -= m.size;
        }
      } catch {
        // Offline: the rest waits for the link to come back.
      } finally {
        box.sending = false;
      }
    })();
  }

  /** `returnLeg`: the notice is for an agent this computer placed on `from` (by its id), so the holder takes it in the
   *  exception's window too (tree/fencing.ts). */
  #fenceOk(token: FencingToken | undefined, what: string, from: string, returnLeg = false): boolean {
    try {
      checkActFence(this.#o.fence, token, what, from, returnLeg);
      return true;
    } catch (err) {
      this.#o.log?.(`agents: dropped ${what}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  log(line: string): void {
    this.#o.log?.(line);
  }
}

// -------------------------------------------------------------------------------------------------
// A's driver for an agent on another computer
// -------------------------------------------------------------------------------------------------

interface ActiveTurn {
  turn: number;
  ctl: TurnControl;
  resolve(end: TurnEnd): void;
  /** Bytes of transcript streamed this turn. */
  streamed: number;
  truncated: boolean;
  /** The other computer took the turn (`agent.turn` answered): only then is it asked after (`resyncTurn`). */
  sent: boolean;
}

export class RemoteAgentDriver implements SessionDriver {
  readonly canFold = false;
  readonly #peers: AgentPeers;
  readonly #e: RemoteAgentEntry;
  #opened = false;
  #turn = 0;
  #active: ActiveTurn | undefined;
  #stopped = false;
  device: string;

  constructor(peers: AgentPeers, entry: RemoteAgentEntry, turnsSoFar = 0) {
    this.#peers = peers;
    this.#e = entry;
    this.#turn = turnsSoFar;
    this.device = entry.device;
  }

  /** Opens the agent on its computer (`agent.open`): a refused backend or root fails here, before any turn. */
  async open(): Promise<void> {
    const e = this.#e;
    this.device = this.#peers.deviceOf(e.computer);
    e.device = this.device;
    // A fresh driver says its state, with this daemon's epoch, before its first open.
    this.#peers.sendState(this.device);
    const reply = await this.#peers.request<{ pluginId?: unknown }>(this.device, "agent.open", {
      id: e.id, backend: e.backend, root: e.root,
      ...(e.daemon.projectMember ? { projectMember: true } : {}),
      ...(e.bot === undefined ? {} : { bot: e.bot }), ...(e.parent === undefined ? {} : { parent: e.parent }),
      ...(e.level === undefined ? {} : { level: e.level }), ...(e.daemon.chosen === undefined ? {} : { chosen: e.daemon.chosen }),
      ...(e.model === undefined ? {} : { model: e.model }), ...(e.effort === undefined ? {} : { effort: e.effort }),
      ...(e.daemon.agentSessionId === undefined ? {} : { reattach: e.daemon.agentSessionId, heard: e.heard() === true }),
      ...((back) => (back === undefined ? {} : { back }))(e.back()),
      ...(e.daemon.pluginId === undefined ? {} : { pluginId: e.daemon.pluginId }), ...(e.daemon.visual === true ? { visual: true } : {}),
      ...(e.daemon.folders === undefined ? {} : { folders: e.daemon.folders }), ...(e.daemon.style === undefined ? {} : { style: e.daemon.style }), ...(e.daemon.manyAgents === true ? { manyAgents: true } : {}), ...(e.daemon.compactAt === undefined ? {} : { compactAt: e.daemon.compactAt }), ...(e.daemon.compactSize === undefined ? {} : { compactSize: e.daemon.compactSize }),
    });
    if (typeof reply?.pluginId === "string") e.pinned(reply.pluginId);
    this.#opened = true;
    this.#peers.opened(e.id);
  }

  async turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    if (this.#stopped) return { reason: "stopped" };
    // This computer's pause holds the next prompt here too; B holds the calls of one already running.
    if (!(await holdWhilePaused(this.#peers.pauseGate(), ctl.signal))) return { reason: "interrupted" };
    let prompt: PeerPromptInput["prompt"];
    try {
      const { text, images } = await this.#e.promptOf(input);
      // Its pictures go as they are; where they lie here says nothing there.
      const carried = images?.map(({ path: _here, ...i }) => i) ?? [];
      prompt = { text, ...(carried.length === 0 ? {} : { images: carried }) };
    } catch (err) {
      return { reason: "failed", failure: "error", text: err instanceof Error ? err.message : String(err) };
    }
    const turn = ++this.#turn;
    this.#peers.noteTurn(this.#e.id, turn);
    let act!: ActiveTurn;
    const done = new Promise<TurnEnd>((resolve) => {
      act = { turn, ctl, resolve, streamed: 0, truncated: false, sent: false };
      this.#active = act;
    });
    const send = async () => {
      // A turn closed at the grace is interrupted there before anything else goes.
      if (!(await this.#closeEndedTurn())) throw new ContractError("offline", `${this.#e.computer} didn't take the interrupt of the turn that ended while it was away`);
      if (!this.#opened) await this.open();
      await this.#peers.request(this.device, "agent.turn", { id: this.#e.id, turn, prompt, origin: ctl.origin });
      act.sent = true;
    };
    try {
      try {
        await send();
      } catch (err) {
        // The other computer restarted (or a new main took over there): open the agent again, resuming its session.
        if (!isContractError(err, "not_found")) throw err;
        this.#opened = false;
        await send();
      }
    } catch (err) {
      // An `agent.turn` whose answer the link lost may have been taken there: the turn is owed its closing interrupt
      // (sent at reconnect before the pause state, as for a turn ended at the grace), and the next turn opens the
      // agent again, which ends any turn still running there.
      if (isContractError(err, "offline") || isContractError(err, "computer_offline") || isContractError(err, "closed") || isContractError(err, "timeout")) {
        this.#endedAtGrace = turn;
        this.#opened = false;
      }
      this.#finish(turn, failedTurn(this.#e.computer, err));
      return done;
    }
    const onAbort = () => void this.#sendInterrupt(turn);
    ctl.signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await done;
    } finally {
      ctl.signal.removeEventListener("abort", onAbort);
    }
  }

  /** An event of the running turn, recorded in the session's log; it counts toward the turn's budget too. */
  event(turn: number, event: Record<string, unknown>): void {
    const a = this.#active;
    if (!a || a.turn !== turn || typeof event["type"] !== "string" || a.truncated) return;
    const size = JSON.stringify(event).length;
    if (size > MAX_STREAM_EVENT) return;
    if (!this.#spend(a, size)) return;
    if (event["type"] === "agent_started" && typeof event["agentSessionId"] === "string" && event["agentSessionId"].length <= 256) {
      this.#e.started(event["agentSessionId"], event["noEffort"] === true);
    }
    a.ctl.record(event as { type: string });
  }

  /** A line of the agent's transcript: only for the turn running here, into one of the three logs, bounded per line
   *  and per turn. */
  transcriptLine(turn: number, file: string, text: string): void {
    const a = this.#active;
    if (!a || a.turn !== turn || a.truncated) return;
    const t = this.#e.transcript;
    if (text.length > MAX_STREAM_LINE) {
      t.call({ type: "stream-refused", file, why: "line too long", length: text.length });
      return;
    }
    if (!this.#spend(a, text.length)) return;
    t.appendFromPeer(file, text);
  }

  /** Counts toward the turn's budget; past it, one record says so and the rest of the turn is dropped. */
  #spend(a: ActiveTurn, size: number): boolean {
    if (a.streamed + size > MAX_STREAM_TURN) {
      this.#truncate(a, "budget");
      return false;
    }
    a.streamed += size;
    return true;
  }

  #truncate(a: ActiveTurn, by: "budget" | "outbox"): void {
    if (a.truncated) return;
    a.truncated = true;
    this.#e.transcript.call({ type: "stream-truncated", by, ...(by === "budget" ? { cap: MAX_STREAM_TURN } : {}) });
    a.ctl.record({ type: "agent_stream_truncated", by });
  }

  /** The other computer's outbox overflowed for this turn: it interrupted the turn, and its end follows. */
  truncatedThere(turn: number): void {
    const a = this.#active;
    if (a && a.turn === turn) this.#truncate(a, "outbox");
  }

  ended(turn: number, end: TurnEnd): void {
    this.#finish(turn, end);
  }

  #grace: ReturnType<typeof setTimeout> | undefined;
  /** A turn this side ended at the grace, which the other computer must not go on with. */
  #endedAtGrace: number | undefined;

  /** The link to the agent's computer dropped: the agent is held there (paused) and the turn waits for the link, up
   *  to the grace; past it the turn ends, and the agent's session stays there for the next one. */
  linkDown(): void {
    const a = this.#active;
    if (!a || this.#grace !== undefined) return;
    this.#grace = setTimeout(() => {
      this.#grace = undefined;
      if (this.#active !== a) return;
      this.#endedAtGrace = a.turn;
      // Cancelled, not failed: the session stays for the next message, which reaches the agent once the link is back.
      this.#finish(a.turn, { reason: "cancelled", text: `${this.#e.computer} went offline, so this turn ended; message the agent to go on once it is back.` });
    }, this.#peers.linkGraceMs);
  }

  /** The link is back: a turn ended at the grace is interrupted there, closed, before anything else goes. */
  async linkUp(): Promise<boolean> {
    this.#clearGrace();
    return this.#closeEndedTurn();
  }

  /** What this driver still owes its computer (the closing interrupt of a turn it ended), tried again; true when nothing is. */
  settleOwed(): Promise<boolean> {
    return this.#closeEndedTurn();
  }

  /** A turn this side ended at the grace still has to be interrupted there, or an interrupt is being tried. */
  get interruptOutstanding(): boolean {
    return this.#endedAtGrace !== undefined || this.#interrupting !== undefined;
  }

  /** Interrupts, closed, the turn this side ended at the grace (or lost with the link): the link's own step before anything
   *  more goes to that computer, never a sender's interrupt; it stays owed until the other computer took it. */
  async #closeEndedTurn(): Promise<boolean> {
    // An interrupt being tried goes first (it is given up at its window's end, `#sendInterrupt`).
    const interrupting = this.#interrupting;
    if (interrupting !== undefined && (await this.#interruptOnce(interrupting)) !== true) return false;
    const turn = this.#endedAtGrace;
    if (turn === undefined) return true;
    try {
      await this.#peers.request(this.device, "agent.interrupt", { id: this.#e.id, turn, closed: true });
    } catch (err) {
      // Still owed only while the other computer may yet run it: it couldn't be reached. No agent there (it restarted
      // or closed) means no turn to close, and a refusal means another device took the agent, whose fence decides.
      if (!isContractError(err, "not_found") && !isContractError(err, "refused")) return false;
    }
    if (this.#endedAtGrace === turn) this.#endedAtGrace = undefined;
    return true;
  }

  #clearGrace(): void {
    if (this.#grace !== undefined) clearTimeout(this.#grace);
    this.#grace = undefined;
  }

  #finish(turn: number, end: TurnEnd): void {
    const a = this.#active;
    if (!a || a.turn !== turn) return;
    this.#active = undefined;
    this.#clearGrace();
    // An interrupt still being tried for it is moot once it ended.
    if (this.#interrupting === turn) this.#interrupting = undefined;
    if (end.reason !== "failed") return a.resolve(end);
    this.#e.allRead = false;
    // An older MOSS there sends the failure alone.
    const said = end.said ?? reportWords(end.text ?? "");
    a.resolve(said === undefined ? end : { ...end, said });
  }

  async interrupt(): Promise<void> {
    const a = this.#active;
    if (!a) return;
    await this.#sendInterrupt(a.turn);
  }

  /** The turn whose interrupt is being tried now, through the offline window: while it is, that computer holds this
   *  side's agents (as for a closing interrupt), and the link coming up sends it before this side's state. */
  #interrupting: number | undefined;

  /** An interrupt of the turn this side waits on: tried until that computer takes it, through the offline window (again
   *  when its link comes up, and on a backoff), while the turn is still the one this side waits on. One it doesn't take
   *  within the window is given up, kept nowhere: the agent may still be running there. */
  async #sendInterrupt(turn: number): Promise<void> {
    if (this.#interrupting === turn) return;
    this.#interrupting = turn;
    const deadline = Date.now() + this.#peers.offlineWindowMs;
    let delay = this.#peers.resyncBaseMs;
    let last: unknown;
    for (;;) {
      if (this.#interrupting !== turn) return;
      const r = await this.#interruptOnce(turn);
      if (r === true) {
        // Taken after a failed try: that computer may have been told to hold meanwhile; this side's state lifts it.
        if (last !== undefined && !this.#peers.isDown(this.device)) this.#peers.sendState(this.device);
        return;
      }
      last = r.failed;
      if (this.#active?.turn !== turn || this.#stopped || Date.now() >= deadline) break;
      await this.#peers.untilUp(this.device, Math.min(delay, deadline - Date.now()));
      delay = Math.min(delay * 2, RESYNC_MAX_MS);
    }
    if (this.#interrupting !== turn) return;
    this.#interrupting = undefined;
    if (this.#active?.turn === turn) this.#peers.log(`agents: the interrupt of ${this.#e.id} didn't reach ${this.#e.computer} (${last instanceof Error ? last.message : String(last)}); it may still be running there`);
    // Nothing more is tried for it: that computer's hold lifts with this side's state.
    if (!this.#peers.isDown(this.device)) this.#peers.sendState(this.device);
  }

  /** One try of an interrupt: true when nothing more is to be done for it. */
  async #interruptOnce(turn: number): Promise<true | { failed: unknown }> {
    try {
      await this.#peers.request(this.device, "agent.interrupt", { id: this.#e.id, turn }, undefined, STATE_TIMEOUT_MS);
    } catch (err) {
      // That computer no longer has the agent: the turn there is gone with it.
      if (isContractError(err, "not_found")) this.#finish(turn, { reason: "cancelled", text: cutOffText(this.#e.computer) });
      // Another device took the agent there: its open ended this turn, and that device's fence decides.
      else if (!isContractError(err, "refused")) return { failed: err };
    }
    if (this.#interrupting === turn) this.#interrupting = undefined;
    return true;
  }

  /** Asks the other computer where the turn this side waits on stands, after the link came back (a restart there, or
   *  an end lost with the link): ended there, its end is taken; unknown there, it ends cut off (never resumed by
   *  itself); running, its end will come. Asked again, 1 s doubling to 30 s, while the link is up and the answer fails;
   *  a drop leaves it to the next link-up. */
  #resyncing = false;
  async resyncTurn(): Promise<void> {
    const a = this.#active;
    if (!a || !a.sent || this.#resyncing) return;
    this.#resyncing = true;
    let delay = this.#peers.resyncBaseMs;
    try {
      while (this.#active === a && !this.#stopped && !this.#peers.isDown(this.device)) {
        try {
          const raw = await this.#peers.request<unknown>(this.device, "agent.turnState", { id: this.#e.id, turn: a.turn, run: this.#peers.run }, undefined, STATE_TIMEOUT_MS);
          const r = TurnStateReply.safeParse(raw);
          if (r.success) {
            if (r.data.state === "ended") this.#finish(a.turn, r.data.end as TurnEnd);
            else if (r.data.state === "unknown") this.#finish(a.turn, { reason: "cancelled", text: cutOffText(this.#e.computer) });
            return;
          }
        } catch (err) {
          if (isContractError(err, "refused")) {
            // Another device opened the agent there since: this side's turn ended there with that open.
            this.#finish(a.turn, { reason: "cancelled", text: `cut off: another environment took this agent over on ${this.#e.computer}` });
            return;
          }
          // A drop leaves it to the next link-up, and a computer that serves no such method is not asked again and again;
          // anything else (an answer that never came, a lease briefly behind after a wake) is asked again.
          if (isContractError(err, "offline") || isContractError(err, "computer_offline") || isContractError(err, "closed") || isContractError(err, "not_found")) return;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, RESYNC_MAX_MS);
      }
    } finally {
      this.#resyncing = false;
    }
  }

  async setModel(model: string, effort?: string): Promise<{ noEffort: true } | void> {
    const reply = await this.#peers.request<{ noEffort?: unknown }>(this.device, "agent.setModel", { id: this.#e.id, model, ...(effort === undefined ? {} : { effort }) });
    if (reply?.noEffort === true) return { noEffort: true };
  }

  /** The approval level the person chose: judged where the agent runs, which says when it applies. */
  async setLevel(level: Level | null): Promise<"now" | "at-turn-end"> {
    const reply = await this.#peers.request<{ applies?: unknown }>(this.device, "agent.setLevel", { id: this.#e.id, level });
    return reply?.applies === "at-turn-end" ? "at-turn-end" : "now";
  }

  /** What the agent takes there (`session.offers`). */
  async offers(): Promise<AgentOffers> {
    // An agent's commands and styles are plain words, never the translated kind a plugin's may be.
    return parse(OffersReply, await this.#ask(OFFERS, { id: this.#e.id }), OFFERS) as AgentOffers;
  }

  /** A folder of that environment given to the session, or taken back; answers all it has now. */
  async setFolder(folder: string, on: boolean): Promise<string[]> {
    return parse(FolderReply, await this.#ask(SET_FOLDER, { id: this.#e.id, folder, on }), SET_FOLDER).folders;
  }

  async setStyle(style: string): Promise<void> { await this.#ask(SET_STYLE, { id: this.#e.id, style }); }

  async setManyAgents(on: boolean): Promise<void> { await this.#ask(SET_MANY, { id: this.#e.id, on }); }

  async setCompactAt(size: number | null): Promise<void> { await this.#ask(SET_COMPACT_AT, { id: this.#e.id, size }); }

  /** A call an older MOSS doesn't know is said as such. */
  async #ask(method: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.#peers.request(this.device, method, params);
    } catch (err) {
      if (servesNo(err, method)) throw new ContractError("refused", `${this.#e.computer}'s MOSS is older and can't do this. Update MOSS there.`);
      throw err;
    }
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    const a = this.#active;
    if (a) this.#finish(a.turn, { reason: "stopped" });
    this.#interrupting = undefined;
    this.#endedAtGrace = undefined;
    this.#peers.forget(this.#e.id);
    // Tried until that computer takes it, through the offline window (`AgentPeers.stopAgent`): its held turn never goes on
    // meanwhile. Given up past it, never kept.
    const device = this.device || this.#peers.knownDevice(this.#e.computer);
    if (device === undefined) this.#peers.log(`agents: ${this.#e.id} on ${this.#e.computer} wasn't told to stop: no such environment`);
    else await this.#peers.stopAgent(this.#e.id, device, this.#e.computer);
    this.#e.gone();
  }

  /** This daemon is closing: nothing is said to the other computer, which keeps the agent for the next one. */
  detach(): void {
    this.#stopped = true;
    const a = this.#active;
    if (a) this.#finish(a.turn, { reason: "stopped" });
    this.#peers.forget(this.#e.id);
  }
}

/** A link epoch, `<base>:<count>`. */
function parseEpoch(epoch: string | undefined): { base: string; n: number } | undefined {
  if (epoch === undefined) return undefined;
  const i = epoch.lastIndexOf(":");
  const n = Number(epoch.slice(i + 1));
  if (i <= 0 || !Number.isSafeInteger(n) || n < 0) return undefined;
  return { base: epoch.slice(0, i), n };
}

/** Orders two daemon bases (`<boot counter>-<random>`): by the counter, then by the random part; a base that names
 *  none sorts first. */
function compareBases(a: string, b: string): number {
  return (bootOf(a) ?? 0) - (bootOf(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0);
}

/** The highest boot counter (2^52): past it a counter reads as broken, and a new one stays at it. */
export const MAX_BOOT_COUNTER = 2 ** 52;

/** A counter as written: digits only, at most `MAX_BOOT_COUNTER`; anything else (empty, `1e15`, `0x10`, `-1`) is
 *  broken. */
function counterOf(text: string): number | undefined {
  if (!/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) && n <= MAX_BOOT_COUNTER ? n : undefined;
}

/** A base's boot counter (`<counter>-<random>`), or undefined when it names none. */
function bootOf(base: string): number | undefined {
  const i = base.indexOf("-");
  return i > 0 ? counterOf(base.slice(0, i)) : undefined;
}

/** The boot counter's file and the last base this home sent, in the fenced run folder. */
export function bootFiles(home: string): { counter: string; lastBase: string } {
  const dir = join(home, "run", "agents");
  return { counter: join(dir, "boot-counter"), lastBase: join(dir, "last-base") };
}

/** Writes a file so a crash leaves the old one or the new one, never part of either: a temp file written and
 *  flushed to disk, then renamed over it, then the folder flushed (macOS and Linux; Windows can't open a folder). */
function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
  try {
    const buf = Buffer.from(text, "utf8");
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
    blocking("remote record flush", () => fsyncSync(fd));
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  if (process.platform !== "win32") {
    const dir = openSync(join(path, ".."), constants.O_RDONLY);
    try {
      blocking("remote record folder flush", () => fsyncSync(dir));
    } finally {
      closeSync(dir);
    }
  }
}

/** Where an earlier build kept the stops it owed to computers that couldn't be reached (the fenced run folder). */
export function pendingStopsFile(home: string): string {
  return join(home, "run", "agents", "pending-stops");
}

/** An earlier build's owed stops are dropped at the start: a stop never waits for a computer that is off. */
function dropPendingStops(home: string, log?: (line: string) => void): void {
  const path = pendingStopsFile(home);
  if (!existsSync(path)) return;
  try {
    rmSync(path, { force: true });
    log?.("agents: stops an earlier MOSS kept for environments that were off were dropped (a stop is not kept for later)");
  } catch (err) {
    log?.(`agents: the earlier owed stops weren't removed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A daemon's base (the controller's ruling on #240): the home's boot counter, one up at every start, with 64 random
 *  bits. The counter, never the wall clock, orders daemons: a clock stepped back can't make a new daemon's base sort
 *  older. A counter that isn't digits only, or is past `MAX_BOOT_COUNTER`, is broken; a missing or broken one starts
 *  from the larger of the wall clock's seconds and one above the last base this home sent (a file of its own, so
 *  losing one file can't go backwards), and never below that. At `MAX_BOOT_COUNTER` it stays there. Both files are
 *  written durably (`writeAtomic`) before any link comes up. Where both are lost and the clock stepped back, the base
 *  can still rank older than one a peer saw; the peer then takes the direct reply to its own `agent.state` on the live
 *  link (`#askState`), so that is never a lockout.
 *
 *  One daemon per home: this relies on `run/core.lock` (`acquireLock`, src/lock.ts), so two daemons never read and
 *  bump the counter at once. When `createAgents` is wired into the daemon, `AgentPeers` (which calls this) must be
 *  built after `acquireLock` has succeeded. */
export function nextBootBase(home: string): string {
  const files = bootFiles(home);
  const readText = (path: string): string | undefined => {
    try {
      return readFileSync(path, "utf8").trim();
    } catch {
      return undefined;
    }
  };
  const lastText = readText(files.lastBase);
  const lastSent = lastText === undefined ? undefined : bootOf(lastText);
  const counterText = readText(files.counter);
  const counter = counterText === undefined ? undefined : counterOf(counterText);
  const floor = lastSent === undefined ? 0 : lastSent + 1;
  const next = Math.min(MAX_BOOT_COUNTER, counter !== undefined
    ? Math.max(counter + 1, floor)
    : Math.max(Math.floor(Date.now() / 1000), floor));
  const base = `${next}-${randomBytes(8).toString("hex")}`;
  mkdirSync(join(home, "run", "agents"), { recursive: true, mode: 0o700 });
  writeAtomic(files.counter, `${next}\n`);
  writeAtomic(files.lastBase, `${base}\n`);
  return base;
}

/** A notice's size as it travels. */
function sizeOf(params: Record<string, unknown>): number {
  try {
    return JSON.stringify(params).length;
  } catch {
    return MAX_STREAM_LINE;
  }
}

function failedTurn(computer: string, err: unknown): TurnEnd {
  const text = err instanceof Error ? err.message : String(err);
  const failure: SessionFailure = "error";
  if (isContractError(err, "computer_offline") || isContractError(err, "offline")) {
    return { reason: "cancelled", text: `${computer} is offline, so the agent there didn't get this turn; message it again once ${computer} is back.` };
  }
  if (isContractError(err, "refused") || isContractError(err, "not_installed") || isContractError(err, "fenced")) return { reason: "refusal", text };
  return { reason: "failed", failure, text };
}

/** Waits while `gate` says paused; false when `signal` aborts first. */
async function holdWhilePaused(gate: AgentPauseGate | undefined, signal: AbortSignal): Promise<boolean> {
  if (!gate || gate.mayAct()) return !signal.aborted;
  await new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let off: (() => void) | undefined;
    const done = () => {
      if (timer !== undefined) clearInterval(timer);
      off?.();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const check = () => { if (gate.mayAct()) done(); };
    signal.addEventListener("abort", done, { once: true });
    off = gate.watch?.(check);
    timer = setInterval(check, 1_000);
    check();
  });
  return !signal.aborted;
}
