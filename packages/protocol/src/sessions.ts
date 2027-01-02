// MOSS protocol area: sessions and bots (spec §6, §7, §9.3). Owner: lane D (bots, sessions, memory, routines),
// with lane A for the runtime underneath (plan §4). Pinned by lane B at M0.
//
// A session is any running conversation: a bot's main conversation, a side thread (a routine run), a background
// agent, or a coding session the user started (§9.3). The user's message interrupts a bot's main conversation at
// once (§6.4); messages from other bots, routines, agents and plugins fold into the running turn after its next
// tool call. A session's log keeps the inherited `SessionEvent` stream (events.ts); the MOSS kinds below join it when
// lane D wires them through the inherited checklist (docs/claude/protocol-and-remote.md).
import { z } from "zod";
import { LIBRARY_METHODS } from "./library";
import { utf16 } from "./strings";
import { Told } from "./told";
import {
  AnyPluginId, BotId, ChangeResult, ComputerName, Cursor, DeletionResult, DeviceId, Empty, KeptFileId, Level, Ok, SessionId, SessionKind, Text,
  Timestamp, TreePath,
} from "./common";
import { canonicalJson } from "./approvals";
import { STAGE_IMAGE_B64_MAX_LENGTH, STAGE_IMAGE_MAX_BYTES, STAGE_IMAGE_MEDIA_TYPES } from "./methods";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { TabView } from "./browser";
import { PingResult } from "./ping";
import { TALK_EVENTS, TALK_METHODS } from "./talks";
import { MESSAGE_CHANGED_SHAPE, MESSAGE_GONE_SHAPE, MESSAGE_REACTION_SHAPE, MESSAGES_METHODS, MessageId, MessageReply, MessageReplyOn } from "./messages";
import { SEND_SUMMARY_MAX, SessionLinkEvent, SessionLinksParams, SessionLinksResult, SessionStarter, SessionSubagent, SessionWaiting, SUBAGENTS_MAX } from "./session-graph";
import { KEPT_FILE_MAX, PICTURE_PREVIEW_B64_MAX_LENGTH, ReplyFile, REPLY_FILE_SEND_TOOL_MAX } from "./events";

// -------------------------------------------------------------------------------------------------
// Bots
// -------------------------------------------------------------------------------------------------

/** A bot's state as clients show it. `asleep`: no computer that can run it is connected (§6.4, §14.2 item 18). */
export const BotState = z.enum(["idle", "thinking", "asleep", "paused"]);

/** To be retired in part by spec revision 19 (§6.1, G7, G8): a bot becomes engine data (`BotRecordView`, bots.ts) and its
 *  `theme`, `layout` and the user layer go with the plugin bot (a figure left the platform for the avatar plugin); lane BT moves the bots over (`bot.move.status`). */
export const BotView = z.object({
  /** The bot's id is its plugin's id (§6.1). */
  id: BotId,
  name: Text,
  /** Asset URL of its portrait, when it has one. */
  portrait: utf16(4096).optional(),
  /** A qualified catalog id; the user's default model when there is no key for the bot's own (§6.1). */
  model: utf16(200),
  effort: utf16(32).optional(),
  theme: utf16(256).optional(),
  /** The fields the user layer sets over the plugin's (§6.1). */
  userLayer: z.array(z.enum(["name", "instructions", "model", "effort", "theme", "layout", "lan"])),
  /** The bot's browser tabs may reach the LAN (private and link-local addresses; never loopback or metadata, lane L's
   *  #260). Only the person sets it, in the user layer (`bot.setUserLayer`, theirs alone); it is never a plugin's. */
  lan: z.boolean().optional(),
  state: BotState,
  /** The computer running its main conversation (the main, or the takeover computer). */
  computer: ComputerName.optional(),
  mainSession: SessionId,
});
export type BotView = z.infer<typeof BotView>;

/** A change to a bot's user layer (§6.1). A field set to `null` is cleared (Reset); a field left out is unchanged.
 *  Bots can't write the user layer (§9.1). */
export const UserLayerPatch = z.object({
  name: Text.nullable().optional(),
  instructions: utf16(200_000).nullable().optional(),
  model: utf16(200).nullable().optional(),
  effort: utf16(32).nullable().optional(),
  theme: utf16(256).nullable().optional(),
  layout: utf16(4096).nullable().optional(),
  /** The bot's LAN setting (lane L's `lanBots`): written only by the person, through their own app or terminal, or a
   *  sealed card a plugin's request becomes. A bot, a session or a plugin never sets it: `bot.setUserLayer` is the
   *  user's alone, and a plugin's `bot` entry has no such field. */
  lan: z.boolean().nullable().optional(),
});
export type UserLayerPatch = z.infer<typeof UserLayerPatch>;


// -------------------------------------------------------------------------------------------------
// A file a phone sends (`session.stageFile`, the owner's decision of 2026-11-24)
// -------------------------------------------------------------------------------------------------

/** One chunk of a file, in raw bytes. The phone's link drops its stream on a frame over `IROH_MAX_FRAME_BYTES` (1 MiB) without an
 *  error, so a request must fit under it by construction: 512 KiB is 683 KiB of base64, and the envelope is a few hundred bytes. */
export const STAGE_FILE_CHUNK_BYTES = 512 * 1024;
/** The longest base64 `dataBase64` of one chunk (a whole number of 4-character groups). */
export const STAGE_FILE_CHUNK_B64_MAX_LENGTH = Math.ceil(STAGE_FILE_CHUNK_BYTES / 3) * 4;
/** One file: what a file dropped on the desktop may weigh (`BOT_FILE_MAX_BYTES`, kept equal by a test), never more. */
export const STAGE_FILE_MAX_BYTES = 50 * 1024 * 1024;
/** The files one message may name: what the desktop's drop allows (`BOT_FILES_MAX`, kept equal by a test). */
export const STAGE_FILES_PER_MESSAGE_MAX = 10;
/** One device's uploads under way at once. */
export const STAGE_FILE_OPEN_MAX = 4;
/** What one device may hold staged and not yet sent (uploads under way and finished): two of the biggest files. */
export const STAGE_FILE_PENDING_MAX_BYTES = 2 * STAGE_FILE_MAX_BYTES;
/** What one device may send in a day (UTC), counted on bytes received, so an upload it abandons still counts: ten of the biggest files. */
export const STAGE_FILE_DAY_MAX_BYTES = 10 * STAGE_FILE_MAX_BYTES;
/** How many files one device may hold staged and unsent (a bound on count, since one byte is a file): four messages of ten. */
export const STAGE_FILE_UNSENT_MAX = 40;
/** How many files one device may start in a day (UTC). */
export const STAGE_FILE_DAY_MAX_FILES = 200;
/** An upload that gets no chunk for this long is dropped, with what it received. */
export const STAGE_FILE_PARTIAL_TTL_MS = 15 * 60 * 1000;
/** A finished file no message named is removed after this long. */
export const STAGE_FILE_KEEP_MS = 24 * 60 * 60 * 1000;

const StageFileChunk = utf16(STAGE_FILE_CHUNK_B64_MAX_LENGTH, 1);

// -------------------------------------------------------------------------------------------------
// Sessions
// -------------------------------------------------------------------------------------------------

/** A session's state (spike S5 §8 for agents; bots and side threads use the same set). `failed` carries why. */
export const SESSION_STATUSES = ["starting", "ready", "prompting", "cancelling", "idle", "stopped", "failed"] as const;
export const SessionStatus = z.enum(SESSION_STATUSES);
export type SessionStatus = z.infer<typeof SessionStatus>;
export const SessionFailure = z.enum(["sign-in", "crashed", "stalled", "error"]);
export type SessionFailure = z.infer<typeof SessionFailure>;

/** A session from the app MOSS replaces, in the archive view (§14.1 "Existing … installs", review S16): readable,
 *  never a bot's history. */
export const ArchivedSessionView = z.object({
  id: utf16(128, 1),
  title: utf16(500).optional(),
  mode: z.enum(["code", "chat", "dispatch"]),
  /** A code session's project folder. */
  project: utf16(4096).optional(),
  model: utf16(256).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** How many messages the session holds: the user's and the assistant's, as the store's index counts them. */
  messages: z.number().int().nonnegative(),
});
export type ArchivedSessionView = z.infer<typeof ArchivedSessionView>;

/** A session's icon: a short name the person picked from the drawing set a client ships (`^[a-z][a-z0-9-]{0,31}$`). It is a
 *  plain id and not an enum on purpose: each client (the phones, the window) owns its own drawings, and a name it doesn't
 *  have draws as its default. */
export const SessionIcon = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export type SessionIcon = z.infer<typeof SessionIcon>;

/** A pull request a coding session's branch became, as GitHub last said (`SessionView.prs`, `session.changes`). `checks`: how
 *  its newest commit's checks stand; absent when it has none. */
export const SessionPullRequest = z.object({
  number: z.number().int().positive(),
  /** `owner/name`: where the pull request is (the upstream repository, for a fork's branch). */
  repo: utf16(200, 1),
  title: utf16(300),
  url: utf16(500, 1),
  state: z.enum(["open", "draft", "merged", "closed"]),
  checks: z.enum(["running", "passed", "failed"]).optional(),
  /** Its newest commit's checks in numbers, when GitHub gives them. */
  counts: z.object({ total: z.number().int().nonnegative(), done: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }).optional(),
  /** The lines it adds and removes. */
  added: z.number().int().nonnegative().optional(),
  removed: z.number().int().nonnegative().optional(),
  /** Not from the session's own branch: its agent made it with a command of its own. `session.unlinkPr` takes the link away. */
  linked: z.literal(true).optional(),
});
export type SessionPullRequest = z.infer<typeof SessionPullRequest>;
/** How many of a session's pull requests its view carries, the newest first. */
export const SESSION_PRS_MAX = 10;

/** What a coding session's folder says of its work, read by the computer that runs the session and carried by every view of
 *  it: the row's branch, counts and pull requests. Every field is absent until it was read, and for a folder with no git. */
export const SessionWork = z.object({
  /** The git branch its folder is on (never a detached commit). */
  branch: utf16(256, 1).optional(),
  /** Its repository: `owner/name` on GitHub, else the name of the repository's folder. */
  repository: utf16(200, 1).optional(),
  /** Its folder is a git worktree, beside the repository's own folder. */
  worktree: z.boolean().optional(),
  /** How many files the branch changed against its base, what isn't committed yet included: the count its changes panel opens with. */
  changes: z.number().int().nonnegative().optional(),
  /** The lines added and removed in those files. */
  added: z.number().int().nonnegative().optional(),
  removed: z.number().int().nonnegative().optional(),
  /** Its pull requests, the newest first. Absent: none known. */
  prs: z.array(SessionPullRequest).max(SESSION_PRS_MAX).optional(),
});
export type SessionWork = z.infer<typeof SessionWork>;
/** One thing a moving session may take along beside its folder and its conversation. */
export const MoveThing = z.object({
  /** Its path on the environment it lies on: what `session.moveGo` names it by. */
  id: utf16(4_096, 1), name: utf16(255, 1), kind: z.enum(["file", "folder"]), size: z.number().int().nonnegative(),
  /** Who named it: its agent, the person who attached it, or the record (a file it wrote or read; `guess`: a path only written in
   *  a message or a command); `ignored`: git leaves it out of the folder's changes;
   *  `scratch`: a large thing in its agent's scratch folder that nobody named (smaller ones go along without a line). */
  by: z.enum(["agent", "attached", "wrote", "read", "guess", "ignored", "scratch"]),
  why: utf16(200).optional(),
  /** The folder it lies in, as a person says it (`Downloads/chair`). */
  where: utf16(500).optional(),
  /** Goes along unless the person takes it out. */
  ticked: z.boolean(),
});
export type MoveThing = z.infer<typeof MoveThing>;
export const MoveState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("packing"), computer: ComputerName, /** The agent is being asked now. */ asking: z.boolean() }),
  z.object({
    state: z.literal("ready"), computer: ComputerName,
    /** `answered`: its agent named what it needs. `silent`: it couldn't, so this is its record's list alone. `unasked`. */
    agent: z.enum(["answered", "silent", "unasked"]), note: utf16(8_000).optional(),
    /** Where the folder will lie there; `worktree`: in a worktree of the clone that is there. */
    place: TreePath, worktree: z.boolean(),
    /** Bytes: the folder's, and the room there is there. */
    size: z.number().int().nonnegative(), free: z.number().int().nonnegative(),
    things: z.array(MoveThing).max(1_000),
    /** What its agent's own program keeps apart from the conversation and can't go along, in words. */
    left: z.array(utf16(400, 1)).max(20).optional(),
    /** A project, which goes whole: how many sessions go with the main one, those that stay (`elsewhere`: they run on another environment;
     *  `program`: that agent, `agent`, keeps its memory in its own program; `folder`: theirs isn't there any more), and its further folders, which stay. */
    project: z.object({
      sessions: z.number().int().nonnegative(),
      stays: z.array(z.object({ session: SessionId, title: utf16(400).optional(), environment: ComputerName, why: z.enum(["elsewhere", "program", "folder"]), agent: utf16(200).optional() })).max(1_000),
      folders: z.array(TreePath).max(20),
      /** Some of its sessions are there already, in a copy of these folders (by name) that this one may have changed since: what goes now comes
       *  into a copy of its own. */
      apart: z.array(utf16(255, 1)).max(20).optional(),
    }).optional(),
  }),
  z.object({ state: z.literal("moving"), computer: ComputerName, step: z.enum(["reading", "copying", "placing"]), percent: z.number().int().min(0).max(100).optional() }),
  /** Everything went there, and then it couldn't be reached: whether it has the session is known when it is back. Until then the
   *  session does nothing here. `copy`: the session `session.moveCopy` made of it here. */
  z.object({ state: z.literal("waiting"), computer: ComputerName, copy: SessionId.optional() }),
  z.object({ state: z.literal("done"), computer: ComputerName, root: TreePath }),
  z.object({ state: z.literal("failed"), computer: ComputerName, why: utf16(500, 1) }),
  z.object({ state: z.literal("stopped"), computer: ComputerName }),
]);
export type MoveState = z.infer<typeof MoveState>;

/** A file of a message from the desktop: its size, and one piece of it on the wire. */
export const PUT_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const PUT_FILE_CHUNK_BYTES = 3 * 1024 * 1024;
export const PUT_FILE_CHUNK_B64_MAX = 4 * 1024 * 1024;
export const PUT_FILES_MAX = 8;
/** The branches of a session's work the engine keeps with it. */
export const SESSION_WORK_BRANCHES_MAX = 10;

/** The longest label a person sets on a session. */
export const SESSION_LABEL_MAX = 40;
/** A chat (`agent.start` with `chat`): a coding session of MOSS's own agent in an empty folder of its own, which sees that folder and
 *  nothing else of the person's files. `folders`: the ones they added to it (none yet: this version adds none). */
export const SessionChat = z.object({
  /** Another version of a chat: a message of the person's was written anew (`session.branch`'s `instead`), and this one goes on from
   *  there. All versions of a chat are one chat to the person: one row in a list, whose name, pin, archive and deletion are for all of them. */
  version: z.object({
    /** The first version, by which they belong together. */
    root: SessionId,
    /** The version whose message was written anew, and how many records they share. In each of the two the first message of the person's
     *  at that place or later is the one with two versions. */
    from: SessionId,
    at: z.number().int().nonnegative(),
    /** Files in the chat's folder were changed after that message, and are here as they are now, not as they were then. */
    files: z.literal(true).optional(),
  }).optional(),
});
export type SessionChat = z.infer<typeof SessionChat>;

/** A session's finished plan is put to the person as this question with these two answers (`Question.plan` holds it); words of their own mean the second. */
export const PLAN_QUESTION = "Start with this plan?";
export const PLAN_START = "Start";
export const PLAN_KEEP = "Keep planning";
export const SessionPlanning = z.object({ then: utf16(32, 1), follows: z.literal(true).optional() });
export type SessionPlanning = z.infer<typeof SessionPlanning>;

/** The card an agent leaves as it ends its turn (its `WrapUp`): the most of its words, and of the answers it offers. */
export const CLOSING_RECAP_MAX = 600;
export const CLOSING_ASK_MAX = 240;
export const CLOSING_ANSWER_MAX = 40;
export const CLOSING_ANSWERS_MAX = 4;
export const ClosingCard = z.object({
  /** What `session.putAway` names. */
  id: utf16(64, 1),
  /** Where things stand, in the agent's words. */
  recap: utf16(CLOSING_RECAP_MAX, 1),
  /** The one question the person has to decide. Absent: there is none, and nothing waits for them. */
  ask: utf16(CLOSING_ASK_MAX, 1).optional(),
  /** Short answers to it, the recommended one first: a press sends its words as the person's own message. Only beside `ask`. */
  actions: z.array(utf16(CLOSING_ANSWER_MAX, 1)).min(1).max(CLOSING_ANSWERS_MAX).optional(),
});
export type ClosingCard = z.infer<typeof ClosingCard>;

export const SessionView = z.object({
  /** A coding project's id is its lead session's id. Members are independent coding sessions. */
  project: z.object({ id: SessionId, name: utf16(120, 1) }).optional(),
  id: SessionId,
  kind: SessionKind,
  bot: BotId.optional(),
  /** A side thread's or a background agent's bot's main session. */
  parent: SessionId.optional(),
  /** The computer running it (§6.4). */
  computer: ComputerName,
  /** Its title: the person's, a spawn's, or the engine's titler's after a code session's first turn, on its model family's
   *  light model (§9.5 "Titles", lane CG); a change reaches every reader as `session_changed`. */
  title: utf16(200).optional(),
  status: SessionStatus,
  failure: SessionFailure.optional(),
  startedAt: Timestamp,
  updatedAt: Timestamp,
  /** A background agent's or coding session's backend (an `agentBackends` id, §9.3). */
  backend: utf16(128).optional(),
  model: utf16(200).optional(),
  effort: utf16(32).optional(),
  /** An agent's root folder in the tree (§9.1). */
  root: TreePath.optional(),
  /** A coding session's or an agent's git branch, its repository, what it changed and its pull requests (`SessionWork`). */
  ...SessionWork.shape,
  /** A routine run's routine. */
  routine: utf16(128).optional(),
  /** How the session's calls pick their computer, as recorded when it started: `attached` (one current computer) or
   *  `by-folder` (the folder a call names). Absent: `by-folder`. A plain string and not an enum on purpose: a value a later
   *  release records (it may add a third) must still parse here, and reads as `by-folder`. */
  shellMode: utf16(32).optional(),
  /** The computer an attached session acts on (`shellMode: "attached"`), as a device id: it survives a restart and a
   *  takeover. Absent: the computer running the session. A plain string: an id no computer here has (it is no longer paired)
   *  still parses, and the session starts on its own computer and says so. */
  attachedComputer: utf16(200).optional(),
  /** It is a chat. Absent: a session in a folder of the person's. */
  chat: SessionChat.optional(),
  /** A private chat (`agent.start` with `private`): it is deleted when its window closes it (`session.closePrivate`), a minute after the last
   *  window of MOSS Code is gone, and at an engine's start. No list, search, notification, phone or other environment has it: only the window
   *  that shows it is told of it. What its model's provider reads is as in any chat. */
  private: z.literal(true).optional(),
  /** A coding session's own approval level: its environment's when it began, or the one the person chose since (`session.setLevel`); its
   *  value is one of `LEVELS`. Absent: it follows its computer's level (a session saved before this field, an older engine, and
   *  every bot, side thread and bot's agent, which keep their computer's level from Settings). A plain string and not an enum on purpose: a value
   *  a later release records must still parse here, and reads as the computer's level. */
  level: utf16(32).optional(),
  /** A coding session that plans: its agent reads and thinks, and changes nothing until the person starts its plan. Its `level` is then
   *  `read-only`, so a MOSS from before this field shows and holds it as that. `then`: the level it goes on with once started, the one it had
   *  before; `follows`: it had none of its own and follows its environment's again, unless that has become a higher one meanwhile. */
  planning: SessionPlanning.optional(),
  /** A background agent started from a plugin's agent definition: `<plugin>:<id>`, as the core read it from the
   *  plugin registry (never the bot's words). */
  definition: utf16(200).optional(),
  /** How many of the person's own messages wait for a coding session's next turn (`session.offers` has them); absent: none. */
  queued: z.number().int().positive().optional(),
  /** What waits for the user in it: pending cards and unanswered questions, as counts only (the shell's needs-you
   *  marks; a card's content stays behind `approvals` and the sealed frames). */
  needsYou: z.object({ cards: z.number().int().nonnegative(), questions: z.number().int().nonnegative() }).optional(),
  /** A question in the agent's own words. Half-open UTF-16 range of the exact sentence in assistant_message at seq.
   *  No reply text in the session list, and no card, notification or change to the agent's running state. */
  inputQuestion: z.object({ seq: z.number().int().nonnegative(), start: z.number().int().nonnegative(), end: z.number().int().positive() }).optional(),
  /** The card a coding session's agent left as it ended its last turn: gone once the person writes or puts it away (`session.putAway`), or a new
   *  turn begins. With its question it is one of `needsYou.questions`; `session.openQuestions` doesn't have it, since nobody waits on it. */
  closing: ClosingCard.optional(),
  /** When this computer's copy last forked from the computer running the session and was cut back to follow it: what
   *  this computer held from there was kept aside and went to that computer, which shows it after its own, marked late
   *  ("Earlier on <computer>"). A client reads the history again when it changes. */
  rebasedAt: Timestamp.optional(),
  /** The user put this session in the archive: the sidebar's lists leave it out (the Archive page is where it lives). Absent: not archived. */
  archived: z.boolean().optional(),
  /** Why MOSS put it in the archive itself, in a sentence for the person (`session.moveCopy`). Absent: they did. */
  archivedWhy: utf16(300, 1).optional(),
  pinned: z.boolean().optional(),
  /** The person's own word for it: the sidebar gathers the sessions that share one. */
  label: utf16(SESSION_LABEL_MAX, 1).optional(),
  /** Where the person put it in their list: the session it stands under, or null, at the top level. Absent: under the one it came from
   *  (`standsUnder`). Only where it stands: who started it and what an agent hears of it stay as they are. */
  under: SessionId.nullable().optional(),
  /** How much of its work its conversation shows, as the person chose it for this session: `short` (its answers, and one line for the
   *  work before each) or `all` (every step open). Absent: the usual (each run of steps on a line that opens). */
  transcript: z.enum(["short", "all"]).optional(),
  /** When its pinned answers last changed (`session.pins`); absent: it has none. */
  pins: z.number().int().nonnegative().optional(),
  /** It ended a turn and the person hasn't had it open since (`session.read`), or they marked it so. Absent: read. */
  unread: z.literal(true).optional(),
  /** The last of its events (`seq`) the person has seen, on whichever device: what came after it is new. Absent: never opened. */
  seen: z.number().int().nonnegative().optional(),
  /** Its environment stays awake for it (`session.keepAwake`). */
  awake: z.literal(true).optional(),
  /** Only listed here: it runs on another of the person's environments, and its conversation hasn't come from there yet. */
  listed: z.literal(true).optional(),
  /** The tokens the running turn's model has written so far, where its agent says so. Gone when the turn ends. */
  turnTokens: z.number().int().positive().optional(),
  // The session graph (spec revision 20, §9.5; session-graph.ts, lane CG). `parent` and `bot` above stay as they are.
  /** Who started it: the person, a bot, another session or a routine. The engine's, set at the start. Absent on a session
   *  from before revision 20 (read it as `parent`/`bot` say: a bot's agent was its bot's; a coding session the person's). */
  startedBy: SessionStarter.optional(),
  /** What it waits on, as counts (its background tasks that will wake it, its children not yet ended); absent: nothing.
   *  How it sits beside `status`: `sessionMotion` (running wins). */
  waiting: SessionWaiting.optional(),
  /** The task its agent runs with many agents at once (`session.setManyAgents`), while it runs: the call that began it, how many of them work and have
   *  finished, and the tokens they used so far. Not kept: it ends with the agent's process. */
  manyAgents: z.object({ call: utf16(128, 1), running: z.number().int().nonnegative(), finished: z.number().int().nonnegative(), tokens: z.number().int().nonnegative().optional() }).optional(),
  /** The subagents its agent reported through its tool calls, oldest first: rows under it, never sessions. */
  subagents: z.array(SessionSubagent).max(SUBAGENTS_MAX).optional(),
  /** The icon the person chose for it (`session.setIcon`), the same on every computer and phone (it travels on a record stream of its own,
   *  beside the session's own log). Absent: none chosen, and a client draws its default. A change reaches every reader as
   *  `session_changed`. */
  icon: SessionIcon.optional(),
  /** A side chat: the coding session it stands beside (`session.sideChat`). It is that session's, never one of its own: a list of
   *  sessions, a count of them and what needs the person leave it out, and it is archived and deleted with it. */
  sideOf: SessionId.optional(),
  /** What its agent asked last to have shown beside the conversation: `what` is `file` (`path`, a tree path), `changes` (all, or the one
   *  file at `path` in its folder), `tasks`, `page` (the web page at `url`, in the built-in browser), `terminal` (the one at `tab`), or `nothing` (taken back). `n` tells one ask from the next: a window shows each once. A plain
   *  string on purpose: a window that doesn't know a later release's word shows nothing. Not kept: gone when the engine starts again. */
  shows: z.object({ n: Timestamp, what: utf16(32, 1), path: TreePath.or(utf16(4096, 1)).optional(), /** `page`: its address. */ url: utf16(4096, 1).optional(), /** `terminal`: which of `terminals`. */ tab: utf16(128, 1).optional() }).optional(),
  /** The terminal tabs beside it that hold one command each, with their names and whether it still runs: those its agent opened, and those of a
   *  command the person ran from a reply (`line`: the reply and where its block begins, `terminal.runLine`; `code`: how it ended, null when it
   *  was stopped). A window joins one with `terminal.join`. The shells the person opened are their window's and aren't here. */
  terminals: z.array(z.object({
    id: utf16(128, 1), title: utf16(120, 1), running: z.boolean(),
    line: z.object({ seq: z.number().int().nonnegative(), at: z.number().int().nonnegative() }).optional(), code: z.number().int().nullable().optional(),
    /** Its environment, another one than this, can't be reached now: this is how it stood then. */ away: z.literal(true).optional(),
  })).max(32).optional(),
  /** The session it goes on from (`session.branch`): a session of its own, which a list draws under that one. Absent: from none, or it was
   *  made before this was kept. */
  branchOf: SessionId.optional(),
});
export type SessionView = z.infer<typeof SessionView>;

/** A user's message. The daemon stamps it with the device it came from and the shared clock's send time (§6.4,
 *  §9.1 "Each user message says which device it came from"). An attached image becomes part of the transcript;
 *  other attachments are passed as folder-tree paths (§8.5). */
export const UserMessageInput = z.object({
  text: utf16(1_000_000),
  /** Images the client staged, by the path the daemon gave it. */
  images: z.array(z.object({ n: z.number().int().positive(), path: utf16(4096, 1), file: KeptFileId.optional() })).max(32).optional(),
  /** `file`: the library's copy, which the engine that takes the message adds; what a client says there doesn't count. */
  files: z.array(z.object({ n: z.number().int().positive(), path: TreePath, file: KeptFileId.optional() })).max(64).optional(),
  /** To a bot: the message this one answers (`MessageStamp`). Not in what the device signs: an environment whose MOSS is older leaves it out, and the
   *  message still arrives as the person's. */
  replyTo: MessageId.optional(),
  /** With `replyTo`: the bubble of it that was held (`MessageReply.on`). Not signed either, and left out by an older MOSS. */
  replyOn: MessageReplyOn.optional(),
  /** To a coding session: it waits for the running turn's end, even where the agent would take it now (`session.offers`' `joins`). */
  wait: z.literal(true).optional(),
  /** The client's id for this message, so a resend is not a second message. */
  clientMessageId: utf16(128, 1),
  /** When the client sent it, on the shared clock (§6.4): with the device, it orders the user's messages, so one sent
   *  earlier from a slower device goes first (`(sentAt, device)`). A client with no synced clock leaves it out, and the
   *  daemon stamps the time it received the message (lane D's request). The daemon that receives it clamps it to its
   *  receive time plus or minus `SENT_AT_WINDOW_MS` (`clampSentAt`, review N5), so no stamp jumps the queue or
   *  backdates the transcript beyond that. */
  sentAt: Timestamp.optional(),
  /** The sending device's signature over `userMessageSigningInput`, with the key it answers cards with (a phone's own
   *  key, a desktop app's answer key; a browser has none), base64. It travels with the message when another computer
   *  relays it (`peer.session.send`); the computer running the bot verifies it, and a relayed message without a good
   *  one, or signed with no `sentAt`, still arrives but its turn isn't the user's (review N3). */
  signature: utf16(256, 1).optional(),
});
export type UserMessageInput = z.infer<typeof UserMessageInput>;

/** How far a message's `sentAt` may sit from the receiving daemon's clock, either way (review N5). */
export const SENT_AT_WINDOW_MS = 2 * 60 * 1000;

/** A message's send time as the receiver orders it: the client's stamp, clamped to `receivedAt` plus or minus
 *  `SENT_AT_WINDOW_MS`; the receive time when there is none. A stamp outside the window is moved to its edge. */
export function clampSentAt(sentAt: number | undefined, receivedAt: number): number {
  if (sentAt === undefined || !Number.isFinite(sentAt)) return receivedAt;
  return Math.min(Math.max(sentAt, receivedAt - SENT_AT_WINDOW_MS), receivedAt + SENT_AT_WINDOW_MS);
}

/** What a user message's hash covers: its text and attachments, canonical (the hash is sha256 of this, hex). */
export function userMessageHashInput(m: Pick<UserMessageInput, "text" | "images" | "files">): string {
  return canonicalJson({ text: m.text, images: m.images ?? [], files: m.files ?? [] });
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** What the sending device signs for a message another computer may relay (review N3): the session, the client's
 *  message id, the message's hash and its send time, one per line. */
export function userMessageSigningInput(a: { session: string; clientMessageId: string; hash: string; sentAt: number }): string {
  return `clover/user-message/1\n${a.session}\n${a.clientMessageId}\n${a.hash}\n${a.sentAt}`;
}

/** Where a bot's routine runs: `main`, its instructions wake the bot in its own conversation; `fork`, beside it, as a copy that knows it; `new`, beside it, knowing
 *  the instructions alone. */
export const ROUTINE_THREADS = ["main", "fork", "new"] as const;
export type RoutineThread = (typeof ROUTINE_THREADS)[number];

/** A routine, as the synced list keeps it (§8.5): any device can show it, even while its computer is off. */
export const RoutineView = z.object({
  id: utf16(128, 1),
  name: utf16(200),
  bot: BotId,
  computer: ComputerName,
  /** Its file in the tree: `home/<Computer>/.moss/routines/<bot>/<name>.md` (§7). */
  file: TreePath,
  triggers: z.array(z.object({ type: utf16(128), summary: utf16(500) })).max(32),
  level: utf16(32),
  /** A raised level waiting for its card, or a copy with the same id paused (§7). */
  state: z.enum(["active", "paused", "waiting-for-ok", "duplicate", "bot-removed"]),
  /** It runs once, at `nextRunAt`, and then goes from the list. */
  once: z.literal(true).optional(),
  /** Where it runs (`ROUTINE_THREADS`). A plain string, so that a later one still reads here. Absent on an environment from before 2026-12-27: `chat` says it. */
  thread: utf16(32).optional(),
  /** The effective time zone for this schedule. Older engines only named a routine’s own override. */
  zone: utf16(64, 1).optional(),
  /** `thread` is `fork`, for an app from before `thread`. */
  chat: z.literal(true).optional(),
  /** Its runs of the last 30 days that ended well, and how many of them brought something. */
  lately: z.object({ runs: z.number().int().nonnegative(), brought: z.number().int().nonnegative() }).optional(),
  /** Who made it, as far as that is known: its bot on its own time (`itself`: no message of the person's was in the turn) or in its conversation while they
   *  talked (`conversation`), and when. Absent for one the person made in a window. */
  made: z.object({ by: z.enum(["itself", "conversation"]), at: Timestamp.optional() }).optional(),
  /** Why MOSS paused it, while it stays paused (a plugin's trigger started it too often, §7); the user's resume (the
   *  file's `paused` taken out) clears it. */
  pausedWhy: utf16(300).optional(),
  /** A run of it waits for the connection now. */
  waitsForInternet: z.literal(true).optional(),
  lastRunAt: Timestamp.optional(),
  nextRunAt: Timestamp.optional(),
});
export type RoutineView = z.infer<typeof RoutineView>;

/** What starts a routine where a plugin's trigger does, for the person's edit: its fields as its file has them, and the form they are changed in, from the
 *  plugin's manifest. Text fields alone; any other stays as it is in the file. */
export const RoutineTriggerForm = z.object({
  type: utf16(64, 1),
  /** The trigger's own title ("When a web page changes"). */
  title: utf16(200),
  fields: z.record(utf16(64, 1), utf16(4096)),
  /** What a field's value is called, by the field, where the value is an id: shown in its place. A changed field is sent as it was written; the plugin finds whom a name means. */
  names: z.record(utf16(64, 1), utf16(200)).optional(),
  /** How it works now, in the plugin's words: shown small under the fields. */
  note: utf16(300).optional(),
  form: z.array(z.object({ key: utf16(64, 1), title: utf16(200), required: z.literal(true).optional(), /** What it may look like, to show while it is empty. */ example: utf16(200).optional(), max: z.number().int().positive().optional(),
    /** It has this one value or none: a switch, on with it and off without. An app from before 2026-12-29 shows a text field to write it in. */ only: utf16(200, 1).optional() })).max(16),
});
export type RoutineTriggerForm = z.infer<typeof RoutineTriggerForm>;

/** One thing beside the time that can start a routine on an environment (`routine.starts`): the form a person fills in, in its plugin's words. `webhook`, a
 *  call of the routine's own web address, has no fields. */
export const RoutineStart = RoutineTriggerForm.pick({ type: true, title: true, form: true }).extend({
  /** Its service has to be connected first: the plugin to connect, and what the person calls it. `card`: one of the Mac's own apps, whose card connects it
   *  (`plugin.install` from `part`); any other is set up on its page in Settings. */
  connect: z.object({ plugin: AnyPluginId, name: utf16(200, 1), card: z.literal(true).optional() }).optional(),
});
export type RoutineStart = z.infer<typeof RoutineStart>;

export const RoutineRunView = z.object({
  routine: utf16(128),
  session: SessionId,
  startedAt: Timestamp,
  endedAt: Timestamp.optional(),
  outcome: z.enum(["running", "done", "failed", "skipped", "missed"]),
  summary: utf16(4000).optional(),
  /** It found nothing worth a word, so nothing came of it in the conversation. */
  nothing: z.literal(true).optional(),
  /** A coding routine's run: how often the routine's time came while it was going, and was passed over. */
  passedOver: z.number().int().positive().optional(),
});

export type RoutineRunView = z.infer<typeof RoutineRunView>;

export const MemoryEntry = z.object({ path: utf16(1024), size: z.number().int().nonnegative(), modifiedAt: Timestamp });
export type MemoryEntry = z.infer<typeof MemoryEntry>;

const SessionParams = z.object({ id: SessionId });

/** One line of a session's diff: context, added or removed, with its numbers on each side. */
export const SessionDiffLine = z.object({
  kind: z.enum(["context", "add", "del"]),
  old: z.number().int().nonnegative().optional(),
  new: z.number().int().nonnegative().optional(),
  text: utf16(100_000),
});
export const SessionDiffHunk = z.object({ header: utf16(2_000), lines: z.array(SessionDiffLine) });
/** One file a coding session or an agent changed in its folder (`session.diff`). `tooLarge`: past the per-file or the
 *  total bound, listed with its counts but no lines. */
export const SessionDiffFile = z.object({
  path: utf16(4_096, 1),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  from: utf16(4_096).optional(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  hunks: z.array(SessionDiffHunk).optional(),
  tooLarge: z.boolean().optional(),
  binary: z.boolean().optional(),
  /** Changes whenever this file's changes do: what a client keeps to know the person has seen exactly these. */
  mark: utf16(64, 1).optional(),
  /** The person marked it as seen (`session.markSeen`), and it hasn't changed since. */
  seen: z.boolean().optional(),
});
export type SessionDiffFile = z.infer<typeof SessionDiffFile>;
export const SessionDiff = z.object({
  /** What it compares against: a branch (from where this one left it), the folder's own branch (or `HEAD`: its last commit),
   *  or that it has no commits yet. Empty for no repo. */
  base: utf16(256),
  /** The bases `session.diff {base}` takes, the default one first. */
  bases: z.array(utf16(256)).max(64).optional(),
  /** What it compares: `working tree`, or `last commit` (leaves out what isn't committed). */
  target: utf16(256),
  /** The targets `session.diff {target}` takes. */
  targets: z.array(utf16(256)).max(16),
  files: z.array(SessionDiffFile).max(1_000),
  /** Why the list is empty or short (no folder, not a git repository, on another computer, what the bounds cut). */
  notice: utf16(1_000).optional(),
});
export type SessionDiff = z.infer<typeof SessionDiff>;

/** The most calls one `session.turnChanges` names. */
export const TURN_CALLS_MAX = 500;
/** What single edits of a session changed, as each was made (`session.turnChanges`). */
export const SessionTurnChanges = z.object({
  /** One entry a file of a call, in the order they were made. No `hunks`: too large to keep. A call that changed files (`tool_result.edits`)
   *  and has no entry here has none kept. */
  edits: z.array(z.object({ call: utf16(256, 1), path: utf16(4_096, 1), hunks: z.array(SessionDiffHunk).optional() })),
  /** The session's oldest edits were dropped for room. */
  dropped: z.boolean(),
  /** Why there are none to show (the environment that keeps the session can't be reached). */
  notice: utf16(1_000).optional(),
});
export type SessionTurnChanges = z.infer<typeof SessionTurnChanges>;

/** What a coding session changed, for its overview (`session.changes`): the same comparison its changes panel opens with. */
export const SessionChanges = z.object({
  /** The branch the changes are on, against `base`. */
  label: utf16(256),
  base: utf16(256).optional(),
  repository: utf16(200, 1).optional(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
  /** How many of those files hold something not committed yet. */
  uncommitted: z.number().int().nonnegative(),
  prs: z.array(SessionPullRequest).max(SESSION_PRS_MAX),
  /** `session.createPr` would make one now: a branch of its own with commits, on GitHub, with a sign-in there. */
  canCreatePr: z.boolean(),
});
export type SessionChanges = z.infer<typeof SessionChanges>;

/** One branch of a session's repository (`session.branches`). `remote`: only the remote has it; `elsewhere`: another
 *  folder has it checked out, so this one can't. */
export const SessionBranch = z.object({ name: utf16(256, 1), remote: z.boolean().optional(), elsewhere: z.boolean().optional() });
export type SessionBranch = z.infer<typeof SessionBranch>;

/** One thing running or finished beside a session's conversation (`session.tasks`): a background `command`, an `agent` its
 *  own agent started inside itself, or a `session` it started. A session it started is `done` once its turn ended and nothing
 *  waits for it; a message starts it again. */
export const SessionTask = z.object({
  id: utf16(128, 1),
  kind: z.enum(["command", "agent", "session"]),
  title: utf16(300),
  state: z.enum(["running", "done", "failed"]),
  startedAt: Timestamp,
  /** Set once it isn't running: how long it took. */
  endedAt: Timestamp.optional(),
  /** How many of its own steps failed (`session.taskSteps`); 0 for a command. */
  failed: z.number().int().nonnegative(),
  /** The session that is it: its transcript, what it started itself (`session.tasks` on it), and where a message to it goes
   *  (`session.send`). Absent: it has none. */
  session: SessionId.optional(),
  /** `session.stopTask` reaches it. */
  canStop: z.boolean(),
  /** It has steps to unfold (`session.taskSteps`). */
  steps: z.boolean().optional(),
  /** What it printed can be read (`session.taskOutput`). */
  output: z.boolean().optional(),
  /** The step of the session's conversation that started this command, by its call (`tool_call.callId`), where the agent said so. */
  step: utf16(128, 1).optional(),
  /** Work a connector does for the session. It travels as a `command` with this mark, so that a window, a phone or an environment from
   *  before it shows an ordinary background task. */
  connector: z.literal(true).optional(),
  /** What a running task says of itself now, on one line. */
  note: utf16(300).optional(),
  /** A task of many agents at once: how many of its agents have finished. Its agents are tasks of their own that name it in `of`; stopping it stops them all. */
  many: z.object({ running: z.number().int().nonnegative(), finished: z.number().int().nonnegative() }).optional(),
  of: utf16(128, 1).optional(),
  /** A command still running that said it serves a page on its own computer (a dev server): the address it printed, and the
   *  computer whose localhost that is. Only there does the address lead to it. */
  server: z.object({ url: utf16(500, 1), computer: ComputerName, /** Only the session's own commands reach it (the sandbox's network on Linux). */ inside: z.boolean().optional() }).optional(),
});
export type SessionTask = z.infer<typeof SessionTask>;
/** One step of a task: a tool call its agent made. */
export const SessionTaskStep = z.object({
  id: utf16(128, 1), title: utf16(300), state: z.enum(["running", "done", "failed"]), startedAt: Timestamp, endedAt: Timestamp.optional(),
});
export type SessionTaskStep = z.infer<typeof SessionTaskStep>;
export const SESSION_TASKS_MAX = 200;
/** A page a program serves on the computer that runs a session (`session.servers`): the address there, and what serves it (the
 *  command as the session started it, or the program's name). */
export const SessionServer = z.object({
  url: utf16(500, 1), computer: ComputerName, title: utf16(300),
  /** Only the session's own commands reach it (the sandbox's network on Linux). */
  inside: z.boolean().optional(),
});
export type SessionServer = z.infer<typeof SessionServer>;
export const SESSION_SERVERS_MAX = 20;
const Tokens = z.number().int().nonnegative();
export const SessionContextItem = z.object({ name: utf16(300), tokens: Tokens, /** The MCP server a tool is of. */ server: utf16(300).optional() });
export type SessionContextItem = z.infer<typeof SessionContextItem>;
const ContextItems = z.array(SessionContextItem).max(1_000);
/** What fills a coding session's context, part by part, as its agent said it. The parts together are `tokens`. */
export const SessionContextFill = z.object({
  /** The model it was said of, as the session names it: its `window` holds for that one. */
  model: utf16(256, 1).optional(),
  window: z.number().int().positive(), tokens: Tokens,
  /** Counted by the model's provider, but for what came after its last count; false: all of it about, as after the conversation was made short
   *  and until its next turn. */
  measured: z.boolean(),
  parts: z.object({ messages: Tokens, systemPrompt: Tokens, systemTools: Tokens, mcpTools: Tokens, memoryFiles: Tokens, skills: Tokens, mcpInstructions: Tokens, agents: Tokens }),
  /** Tools loaded only when they are needed: not in `tokens`. */
  deferred: z.object({ systemTools: Tokens, mcpTools: Tokens }),
  items: z.object({ mcpTools: ContextItems, deferredMcpTools: ContextItems, memoryFiles: ContextItems, agents: ContextItems, skills: ContextItems }),
});
export type SessionContextFill = z.infer<typeof SessionContextFill>;
/** Where a conversation is made short: at `limit - room`, with `limit` what counts as full. In tokens. */
export const SessionCompactPlace = z.object({ limit: z.number().int().positive(), room: Tokens });
export type SessionCompactPlace = z.infer<typeof SessionCompactPlace>;
/** A coding session's files as they were before one message of the person's (`session.points`). */
export const SessionPoint = z.object({ id: utf16(32, 1), at: Timestamp, /** The message's first line. */ text: utf16(200) });
export type SessionPoint = z.infer<typeof SessionPoint>;
/** What going back to one does, file by file (`session.pointLook`): `goes`, one made since and removed again; `comes-back`, one removed since. */
export const SessionPointLook = z.object({
  /** The files as they were read for this: `session.goBack` takes it, and does nothing once one of them has changed. */
  now: utf16(64, 1),
  files: z.array(z.object({ path: utf16(4_096, 1), what: z.enum(["changes", "goes", "comes-back"]), added: z.number().int().nonnegative().optional(), removed: z.number().int().nonnegative().optional(), /** Changed after one of the agent's turns since, while none ran: by the person, or by a command still running. */ after: z.literal(true).optional() })).max(500),
  total: z.number().int().nonnegative(),
  /** Files too large to be kept that aren't now as they were then: going back leaves them as they are. The first of them, and how many. */
  large: z.array(utf16(4_096, 1)).max(50), largeTotal: z.number().int().nonnegative(),
  /** How many of all of them have such changes. */
  after: z.number().int().nonnegative(),
});
export type SessionPointLook = z.infer<typeof SessionPointLook>;
/** The calls about a session's folder and its tasks that the computer running it answers (`link.session.work`). */
export const SESSION_WORK_CALLS = [
  "session.diff", "session.diffLines", "session.turnChanges", "session.changes", "session.branches", "session.switchBranch", "session.createPr",
  "session.markSeen", "session.tasks", "session.taskSteps", "session.taskOutput", "session.stopTask", "session.clearTasks", "session.servers",
  "session.points", "session.pointLook", "session.goBack", "session.openPage",
] as const;
export type SessionWorkCall = (typeof SESSION_WORK_CALLS)[number];
/** The most lines one `session.diffLines` call reads. */
export const DIFF_LINES_MAX = 1_000;

/** A model as a picker lists it (`models.list`). */
export const ModelListing = z.object({
  shortName: Text.optional(),
  usual: z.boolean().optional(),
  /** The model id `session.setModel` takes: a qualified catalog id, or, for a session on an ACP agent (`provider` is then
   *  the agent's backend id), the agent's own model id as it reported it. */
  id: utf16(200, 1),
  name: Text,
  /** The provider entry, its name as the plugin's manifest gives it (in the user's locale), and the plugin that
   *  contributes it. */
  provider: utf16(128, 1),
  providerName: Text,
  plugin: AnyPluginId,
  /** Its reasoning-effort levels, in order; empty when it has none. */
  efforts: z.array(utf16(32, 1)).max(16),
  defaultEffort: utf16(32, 1).optional(),
  /** Whether it takes images (so a picker can say an attachment won't go). */
  images: z.boolean(),
  /** Whether its provider is signed in; a model whose provider isn't can't run a turn yet. */
  signedIn: z.boolean(),
  /** A faster mode of another listed model (its catalog row's `variant` field, never its id's ending): `model` is the base
   *  model's id and `label` the provider's own word for the mode ("fast", "ultrafast"). A picker shows the base model
   *  once and offers its modes as choices; picking one sets the model to this id. */
  variantOf: z.object({ model: utf16(200, 1), label: utf16(32, 1) }).optional(),
  /** The day its provider ends it (`YYYY-MM-DD`), from a month before: a picker says it in the model's row. */
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ModelListing = z.infer<typeof ModelListing>;

/** An option a session's agent reports and lets the person choose from a fixed list of values (an ACP config option other
 *  than the model, the effort and the approval level's mode, which MOSS has controls for). `name`s are the agent's own. */
export const SessionOption = z.object({
  id: utf16(128, 1),
  name: Text.optional(),
  current: utf16(200).optional(),
  values: z.array(z.object({ value: utf16(200, 1), name: Text.optional() })).min(2).max(200),
});
export type SessionOption = z.infer<typeof SessionOption>;

/** What a first working reply still needs (the setup guide, 2026-11-20): a model provider (a key or a sign-in), then a
 *  default model; or (`default-provider`) the default model the settings name is kept but its provider isn't signed in
 *  now. Engine state, so every client asks the same question and gets the same answer. */
export const SetupMissing = z.enum(["provider", "model", "default-provider"]);
export type SetupMissing = z.infer<typeof SetupMissing>;

export const SetupState = z.object({
  /** Nothing is missing: a turn has a model and a provider to answer with. */
  ready: z.boolean(),
  missing: z.array(SetupMissing).max(2),
  /** The providers the person added (a stored key or sign-in), by catalog provider id. */
  providers: z.array(utf16(128, 1)).max(1_000),
  /** The default model now, if any: `chosen` when the settings name it (picked, or written by the engine for the one
   *  provider added), `computed` when it is the one provider's recommended model and not written yet. */
  default: z.object({ model: utf16(200, 1), source: z.enum(["chosen", "computed"]), effort: utf16(32, 1).optional() }).optional(),
  /** The default model the settings name, kept while its provider isn't signed in (`missing` has `default-provider`):
   *  it is the default again once the key or the sign-in is back. */
  signedOut: utf16(200, 1).optional(),
  /** Why `signedOut`'s provider isn't there, when it isn't a sign-in: `not-running`, a local server asked and found
   *  silent (2026-11-24: said as "isn't running", never as signed out). */
  signedOutWhy: z.enum(["not-running"]).optional(),
  /** Each added provider's recommended default, its family's (a model and its effort), where it has one (the guide's
   *  pre-filled pick). */
  recommended: z.record(utf16(128, 1), z.object({ model: utf16(200, 1), effort: utf16(32, 1).optional() })).optional(),
  /** The local servers that answered (2026-11-24: each is a provider the person has), with how many models each lists:
   *  0 is a server running with no model yet (the guide says to pull one). */
  local: z.record(utf16(128, 1), z.number().int().nonnegative().max(100_000)).optional(),
  /** The model MOSS runs itself on this environment, while it is on and the computer can run it: it answers when nothing is
   *  set up, and when there is no connection. Its being here never makes `ready` true: the person hasn't added a provider. */
  localModel: z.object({ model: utf16(200, 1), name: utf16(200, 1) }).optional(),
  /** While `localModel` would be there but its files aren't on this environment yet (2026-12-24: they are downloaded after the first start): where they
   *  stand, in a sentence for the person. */
  localNotHere: utf16(500, 1).optional(),
  /** The person skipped the guide: it doesn't open by itself again (it stays reachable from Settings). */
  dismissed: z.boolean(),
});
export type SetupState = z.infer<typeof SetupState>;

/** Where the Windows sandbox stands for bots' commands (`sandbox.state`): the guide's Windows step and the Settings row read it. The sentences are the engine's,
 *  in plain words; an app draws them as they are. */
export const SandboxFirstRun = z.object({
  /** Windows only: any other system shows nothing. */
  supported: z.boolean(),
  kind: z.enum(["ready", "missing", "needs-update", "unavailable", "unsupported"]),
  say: Text,
  /** The button's words when there is one to press (`Set up`, `Set up again`, `Repair`). */
  button: utf16(32, 1).optional(),
  /** The person's permission prompt and the setup behind it are going now: ask again in a few seconds. */
  working: z.boolean(),
  /** How the last run ended since the engine started: a No stays said until the next press. */
  last: z.object({ result: z.enum(["done", "declined", "failed"]), say: Text }).optional(),
});
export type SandboxFirstRun = z.infer<typeof SandboxFirstRun>;

/** "Use moss in the terminal" (`cli.path.get`, `cli.path.set`): whether `<home>/bin/moss` is the engine's command and is on the PATH a new
 *  terminal reads (one marked line in the person's shell startup file; on Windows the user's `Path`), as read from those files now. */
export const CliPathState = z.object({
  /** False where it can't be set here (no engine binary to name, a shell MOSS has no line for): `say` tells why. */
  available: z.boolean(),
  on: z.boolean(),
  /** One plain line for the row. */
  say: Text,
});
export type CliPathState = z.infer<typeof CliPathState>;

/** At most this many open questions are answered by `session.openQuestions` (a session asks one at a time; more is a bug, and the answer fits a phone link's frame). */
export const OPEN_QUESTIONS_MAX = 4;
/** One question of an open `AskUserQuestion`, as `question_asked` carries it, with its text bounded. */
export const OpenQuestionItem = z.object({
  question: utf16(2000, 1),
  header: utf16(12, 1).optional(),
  /** Empty for a free-text question; otherwise 2-4 options with a free-text box under them. */
  options: z.array(z.object({ label: utf16(200, 1), description: utf16(1000).optional(), preview: utf16(4000).optional() })).max(4),
  multiSelect: z.boolean(),
  placeholder: utf16(80, 1).optional(),
  /** The finished plan the question asks about (`Question.plan`), cut when it is very long. */
  plan: utf16(20_000, 1).optional(),
});
/** An `AskUserQuestion` asked and not answered. */
export const OpenQuestion = z.object({
  /** What `session.answer` names it by. */
  callId: utf16(128, 1),
  /** The log record that asked it. */
  seq: z.number().int().nonnegative(),
  askedAt: Timestamp,
  questions: z.array(OpenQuestionItem).min(1).max(4),
  /** The person may skip it here (`session.answer`'s `skipped`), and whoever asked goes on without an answer. Absent: a client shows no Skip for an agent's question. */
  canSkip: z.literal(true).optional(),
});
export type OpenQuestion = z.infer<typeof OpenQuestion>;

/** One line for a level that means something else for a session's agent (it has no mode of its own for it), by level: shown in place of the level's
 *  own line. */
const LevelNotes = z.object({ "read-only": utf16(200, 1), ask: utf16(200, 1), "ask-risky": utf16(200, 1), "accept-edits": utf16(200, 1), automatic: utf16(200, 1) }).partial();

/** The largest file a phone saves in one call (`session.saveFile`): what `session.files` reads in one piece. */
export const SESSION_SAVE_FILE_MAX_BYTES = 512 * 1024;
export const SESSION_SAVE_FILE_B64_MAX_LENGTH = Math.ceil(SESSION_SAVE_FILE_MAX_BYTES / 3) * 4;

export const SESSIONS_METHODS = {
  ...MESSAGES_METHODS,
  ...TALK_METHODS,
  ...LIBRARY_METHODS,
  botList: defineMethod({
    name: "bot.list", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "bots.read",
    params: Empty, result: z.object({ bots: z.array(BotView) }),
    doc: "Every bot, with its state and settings.",
  }),
  botGet: defineMethod({
    name: "bot.get", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "bots.read",
    params: z.object({ id: BotId }), result: z.object({ bot: BotView }),
    doc: "One bot, with its state and settings.",
  }),
  botSetUserLayer: defineMethod({
    name: "bot.setUserLayer", owner: "D", roles: ["app", "cli", "layer"], userOnly: true, change: "core",
    chat: { not: "The composer's model pick; the bot's own settings are bot.edit." },
    params: z.object({ id: BotId, patch: UserLayerPatch }), result: ChangeResult,
    doc: "Sets or clears fields of a bot's user layer; a change to its instructions applies at its next turn.",
  }),
  botsPause: defineMethod({
    name: "bots.pause", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.noControl,
    params: z.object({ paused: z.boolean() }), result: Ok,
    doc: "The core switch that pauses every bot and routine at once (§9.2).",
  }),
  sessionList: defineMethod({
    name: "session.list", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ kinds: z.array(SessionKind).max(4).optional(), bot: BotId.optional() }),
    result: z.object({ sessions: z.array(SessionView) }),
    doc: "Every session: bots' conversations, side threads, background agents and coding sessions (`ListAgents`).",
  }),
  sessionLinks: defineMethod({
    name: "session.links", owner: "CG", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionLinksParams, result: SessionLinksResult,
    doc: "The record of links between sessions (§9.5): every pair that has talked with its last link and count, and the links since a time; never the words, and only what the caller may hear (it reads both sessions' kinds), as the live session_link.",
  }),
  sessionGet: defineMethod({
    name: "session.get", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionParams, result: z.object({ session: SessionView }),
    doc: "One session, with its state.",
  }),
  sessionSearch: defineMethod({
    name: "session.search", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ query: utf16(200, 1), limit: z.number().int().min(1).max(100).optional() }),
    result: z.object({
      /** `seq`: the message's event in that session, to open it there; none where the words were said in its side chat. */
      hits: z.array(z.object({ session: SessionId, seq: z.number().int().nonnegative().optional(), at: Timestamp, by: z.enum(["person", "agent"]), text: utf16(400) })).max(100),
      /** The coding sessions of the previous app (`archive.list`) whose title, first message or folder holds the words. */
      old: z.array(z.object({ id: utf16(128, 1), title: utf16(500).optional(), at: Timestamp })).max(20),
      /** Not every session was read yet: the same question asked again finds more. */
      reading: z.boolean(),
      /** There are more words than are held at once: the least lately used sessions were not searched. */
      cut: z.boolean(),
      /** The person's other environments that couldn't be asked now: what was said only there is not found. */
      away: z.array(ComputerName).max(64).optional(),
    }),
    doc: "Finds the person's coding sessions, on every environment of theirs, by words said in them: the newest message of each that holds every word, the lately used sessions first. What a step printed and an agent's thinking are not searched. Nothing is kept on the disk.",
  }),
  sessionAttach: defineMethod({
    name: "session.attach", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, since: z.number().int().nonnegative().optional() }),
    result: z.object({ lastSeq: z.number().int().nonnegative() }),
    doc: "Follows a session live: replays events after `since`, then streams them with the inherited `event` notification.",
  }),
  sessionDetach: defineMethod({
    name: "session.detach", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    chat: NOT_A_SETTING.session,
    params: SessionParams, result: Ok,
    doc: "Stops following a session.",
  }),
  sessionHistory: defineMethod({
    name: "session.history", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ id: SessionId, before: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(500) }),
    result: z.object({ events: z.array(z.record(z.string(), z.unknown())), hasMore: z.boolean() }),
    doc: "A page of a session's past events, newest last; sealed card fields never reach a plugin (§5.4).",
  }),
  sessionDiff: defineMethod({
    name: "session.diff", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ id: SessionId, base: utf16(256, 1).optional(), target: utf16(256, 1).optional() }),
    result: SessionDiff,
    doc: "A coding session's or an agent's changes in its folder, read only, from the computer that runs it: its branch against the branch it left (or its last commit), untracked files as added, per file with its hunks, bounded per file and in total. `base` and `target` are ones the last answer offered (`bases`, `targets`). A folder that isn't a git repository, or whose computer can't be reached, answers no files and a notice. A plugin's own connection (a layer) also needs the capability files, since the diff carries file contents.",
  }),
  sessionDiffLines: defineMethod({
    name: "session.diffLines", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ id: SessionId, path: utf16(4_096, 1), base: utf16(256, 1).optional(), target: utf16(256, 1).optional(), from: z.number().int().positive(), to: z.number().int().positive() }),
    result: z.object({ lines: z.array(utf16(100_000)).max(DIFF_LINES_MAX), total: z.number().int().nonnegative() }),
    doc: "Unchanged lines of one file `session.diff` listed, by their numbers on the new side (`from` to `to`, at most 1000 a call), with how many lines the file has: what unfolds between a diff's hunks. Same access as `session.diff`, a layer's `files` capability included.",
  }),
  sessionTurnChanges: defineMethod({
    name: "session.turnChanges", owner: "D", roles: ["app", "cli", "layer", "remote"], capability: "conversation.*",
    params: z.object({ id: SessionId, calls: z.array(utf16(256, 1)).min(1).max(TURN_CALLS_MAX) }),
    result: SessionTurnChanges,
    doc: "The lines the named calls of a coding session or an agent changed, with three unchanged ones around them, as each edit was made: what one turn did, whatever the files are now. Kept with the session (at most 64 KB an edit and 20 MB a session, the oldest dropped first), never for a file its read rules keep closed. Same access as `session.diff`, a layer's `files` capability included.",
  }),
  sessionMarkSeen: defineMethod({
    name: "session.markSeen", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, path: utf16(4_096, 1), mark: utf16(64, 1), seen: z.boolean() }), result: Ok,
    doc: "The person has seen one file's changes (or takes that back): `mark` is the one `session.diff` gave it. It reads as seen until the file changes again, on every device.",
  }),
  sessionChanges: defineMethod({
    name: "session.changes", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionParams, result: SessionChanges.nullable(),
    doc: "What a coding session changed (its branch against its base, as `session.diff` opens): counts, its repository and its pull requests, read fresh from the computer that runs it. Null for a folder with no git, or whose computer can't be reached.",
  }),
  sessionBranches: defineMethod({
    name: "session.branches", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionParams,
    result: z.object({ current: utf16(256, 1).optional(), branches: z.array(SessionBranch).max(500) }),
    doc: "The branches of a coding session's repository, the most lately used first, and the one its folder is on: names only. None for a folder with no git.",
  }),
  sessionSwitchBranch: defineMethod({
    name: "session.switchBranch", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, branch: utf16(256, 1), create: z.boolean().optional() }),
    result: z.object({ branch: utf16(256, 1) }),
    doc: "Switches a coding session's folder to another branch (`create`: to a new one, from here), on the computer that runs it. What isn't committed comes along; where git can't carry it, nothing changes and the refusal says why. Refused while an agent works in that folder.",
  }),
  sessionPoints: defineMethod({
    name: "session.points", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams,
    result: z.object({ /** Its folder is under git: only then are any kept. */ git: z.boolean(), points: z.array(SessionPoint).max(50) }),
    doc: "The messages of a coding session whose files can be gone back to, the newest first: before each message of the person's the files in the folder are kept (what git ignores is not). Changes nothing.",
  }),
  sessionPointLook: defineMethod({
    name: "session.pointLook", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, point: utf16(32, 1) }), result: SessionPointLook,
    doc: "What going back to a point of `session.points` would do to the files as they are now, so the person sees what they would lose. Changes nothing.",
  }),
  sessionGoBack: defineMethod({
    name: "session.goBack", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, point: utf16(32, 1), now: utf16(64, 1) }), result: z.object({ files: z.number().int().nonnegative() }),
    doc: "The files of a coding session's folder as they were before one message (`now`: what `session.pointLook` answered; refused once a file has changed since). The conversation, the branch, the commits and what git ignores stay. The files as they are now are kept as a point first. Refused while an agent works in the folder.",
  }),
  sessionCreatePr: defineMethod({
    name: "session.createPr", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, title: utf16(300, 1).optional(), body: utf16(20_000).optional(), base: utf16(256, 1).optional(), draft: z.boolean().optional() }),
    result: z.object({ pr: SessionPullRequest }),
    doc: "Pushes a coding session's branch and makes its pull request on GitHub, with the person's own sign-in on the computer that runs it (the GitHub CLI's; MOSS holds no key). Left out, the title and text come from the branch's commits. What isn't committed stays out.",
  }),
  sessionTasks: defineMethod({
    name: "session.tasks", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionParams,
    result: z.object({ tasks: z.array(SessionTask).max(SESSION_TASKS_MAX), running: z.number().int().nonnegative(), finished: z.number().int().nonnegative() }),
    doc: "What runs and ran beside a coding session's conversation, from the computer that runs it: its background commands, its agents and the sessions it started, running ones first, each with when it began, how long it took and how many of its steps failed; the counts are of all of them. An outside agent's own background commands are not seen.",
  }),
  sessionTaskSteps: defineMethod({
    name: "session.taskSteps", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ id: SessionId, task: utf16(128, 1), limit: z.number().int().min(1).max(200).optional() }),
    result: z.object({ steps: z.array(SessionTaskStep).max(200), more: z.number().int().nonnegative() }),
    doc: "The steps of one of a session's tasks (its agent's tool calls), the newest `limit` (50) in order, each with its state; `more` counts the earlier ones.",
  }),
  sessionTaskOutput: defineMethod({
    name: "session.taskOutput", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ id: SessionId, task: utf16(128, 1) }),
    result: z.object({ text: utf16(200_000), cut: z.boolean(), /** What it runs, where the agent said so. */ command: utf16(8_000).optional() }),
    doc: "What one of a session's background commands runs, and what it printed so far, its last 200,000 characters (`cut`: there is more before them).",
  }),
  sessionServers: defineMethod({
    name: "session.servers", owner: "D", roles: ["app", "cli", "layer", "remote"], capability: "conversation.*",
    params: SessionParams,
    result: z.object({ servers: z.array(SessionServer).max(SESSION_SERVERS_MAX), /** Why none could be looked for. */ notice: Text.optional() }),
    doc: "The web servers of a coding session on the computer that runs it, looked for now: what its running commands said they serve, and the programs that work in its folder, listen on a port and answer as a web server does.",
  }),
  sessionOpenPage: defineMethod({
    name: "session.openPage", owner: "L", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({ id: SessionId, /** A web page's address: http or https. */ url: utf16(8192, 1), /** The session's tab that goes there; left out, a new one. */ tab: utf16(128, 1).optional() }),
    result: z.object({ tab: TabView }),
    doc: "The person opens an address in a coding session's browser, on the computer that runs it: in a new tab of the session's, or in the one named. Only http and https. The session is told, so its agent reads the page again; the person sees it as a live picture.",
  }),
  sessionPluginPanels: defineMethod({
    name: "session.pluginPanels", owner: "L", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ id: SessionId }),
    /** `id`: `<plugin id>#<key>`, as the window's own row of panels names it. */
    result: z.object({ panels: z.array(z.object({ id: utf16(256, 3), title: Text, plugin: utf16(200, 1) })).max(64) }),
    doc: "The panels plugins add beside a coding session, for a phone to open one (`session.openPluginPanel`). Those with a view of their own on a phone (a device's preview) aren't among them.",
  }),
  sessionOpenPluginPanel: defineMethod({
    name: "session.openPluginPanel", owner: "L", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ id: SessionId, panel: utf16(256, 3), /** The panel's size, in points. */ width: z.number().int().min(280).max(2048), height: z.number().int().min(280).max(2048) }),
    result: z.object({ tab: TabView }),
    doc: "Draws one of those panels on the environment that runs the session, out of sight, for the phone to watch and use as it does a browser tab (`browser.picture`, `browser.stream`, `browser.take`). Opened again, it is the same one. No agent sees it.",
  }),
  sessionUnlinkPr: defineMethod({
    name: "session.unlinkPr", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, url: utf16(500, 1) }), result: Ok,
    doc: "Takes a pull request the session's agent made elsewhere (`linked`) out of the session's own. The pull request itself is left as it is.",
  }),
  sessionStopTask: defineMethod({
    name: "session.stopTask", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, task: utf16(128, 1).optional() }), result: z.object({ stopped: z.number().int().nonnegative() }),
    doc: "Stops one of the things `session.tasks` lists with `canStop`, or, with no `task`, all of them; the session goes on.",
  }),
  sessionClearTasks: defineMethod({
    name: "session.clearTasks", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams, result: Ok,
    doc: "Takes a session's finished tasks out of `session.tasks`. Nothing is deleted: a session it started stays in the lists.",
  }),
  sessionPhoneFeatures: defineMethod({
    name: "session.phoneFeatures", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({}),
    result: z.object({ features: z.array(utf16(64, 1)).max(64), privateChats: z.array(SessionId) }),
    doc: "Which session controls this engine offers to the paired phone and the private chats that phone still holds, to resume after a reconnect.",
  }),
  sessionToolPreview: defineMethod({
    name: "session.toolPreview", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ id: SessionId, call: utf16(256, 1), after: z.number().int().nonnegative() }),
    result: z.object({ items: z.array(z.object({ n: z.number().int().positive(), name: utf16(255, 1), preview: utf16(PICTURE_PREVIEW_B64_MAX_LENGTH, 1) })).max(8) }),
    doc: "Small checked previews of pictures read by one tool call, just after its step. No original, path or reasoning.",
  }),
  sessionSimulators: defineMethod({
    name: "session.simulators", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ id: SessionId }),
    result: z.object({ devices: z.array(z.object({ udid: utf16(36, 36), name: utf16(256, 1), runtime: utf16(128, 1) })).max(64) }),
    doc: "The running iOS simulators which the linked Mac can show for this coding session. Nothing is installed or booted.",
  }),
  sessionWatchSimulator: defineMethod({
    name: "session.watchSimulator", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ id: SessionId, udid: utf16(36, 36) }),
    result: z.object({ watch: utf16(64, 1) }),
    doc: "Watch an already booted simulator using the enabled Device Preview plugin. The watch belongs to the calling phone connection.",
  }),
  sessionSimulatorFrames: defineMethod({
    name: "session.simulatorFrames", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ watch: utf16(64, 1) }),
    result: z.object({ data: utf16(350_000).optional(), ended: z.literal(true).optional() }),
    doc: "Read a bounded base64 piece of the simulator's AVCC stream on this connection. An empty reply just means no new picture.",
  }),
  sessionSimulatorInput: defineMethod({
    name: "session.simulatorInput", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.session,
    params: z.strictObject({
      watch: utf16(64, 1),
      input: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("tap"), x: z.number().min(0).max(1), y: z.number().min(0).max(1),
          frameWidth: z.number().int().min(1).max(20000), frameHeight: z.number().int().min(1).max(20000) }),
        z.strictObject({ kind: z.literal("swipe"), fromX: z.number().min(0).max(1), fromY: z.number().min(0).max(1),
          toX: z.number().min(0).max(1), toY: z.number().min(0).max(1),
          frameWidth: z.number().int().min(1).max(20000), frameHeight: z.number().int().min(1).max(20000) }),
        z.strictObject({ kind: z.literal("key"), code: z.enum(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) }),
        z.strictObject({ kind: z.literal("type"), text: utf16(1024, 1).regex(/^[\t\n\x20-\x7e]+$/) }),
      ]),
    }),
    result: Ok,
    doc: "Send one gesture, key or plain text to the running simulator this phone is watching. Coordinates are fractions of the picture.",
  }),
  sessionStopSimulator: defineMethod({
    name: "session.stopSimulator", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.looking,
    params: z.strictObject({ watch: utf16(64, 1) }), result: Ok,
    doc: "End this phone's preview. The simulator stays running.",
  }),
  sessionFindFiles: defineMethod({
    name: "session.findFiles", owner: "D", roles: ["remote"], userOnly: true, chat: "reads",
    params: z.strictObject({
      id: SessionId, query: utf16(200, 1), mode: z.enum(["name", "content", "both"]),
      cursor: utf16(64, 1).optional(), limit: z.number().int().min(1).max(30).optional(),
    }),
    result: z.object({
      hits: z.array(z.object({ path: utf16(4096, 1), folder: z.boolean(), line: z.number().int().positive().optional(), text: utf16(320).optional() })).max(30),
      cut: z.boolean(), next: utf16(64, 1).optional(),
    }),
    doc: "Look for literal words in names or text under a session's folder, with the same access as session.files. Paths are relative and lines count from one. Continue on this connection with next as cursor. A partial search says cut.",
  }),
  sessionFiles: defineMethod({
    name: "session.files", owner: "D", roles: ["remote"], userOnly: true,
    chat: "reads",
    params: z.object({ id: SessionId, path: utf16(4096), offset: z.number().int().nonnegative() }),
    result: z.object({
      entries: z.array(z.object({ name: utf16(255, 1), folder: z.boolean() })).max(500).optional(),
      data: utf16(700000).optional(),
      next: z.number().int().nonnegative().optional(),
      size: z.number().int().nonnegative().optional(),
      modified: z.number().int().nonnegative().optional(),
    }),
    doc: "Lists one folder or reads one bounded part of a file under a coding session root for a paired phone. Paths are relative to the session. No links are followed.",
  }),
  sessionSaveFile: defineMethod({
    name: "session.saveFile", owner: "D", roles: ["remote"], userOnly: true,
    chat: { not: "The person's own edit of a file, not a setting." },
    params: z.strictObject({
      id: SessionId, path: utf16(4096, 1),
      /** The whole file, base64: at most `SESSION_SAVE_FILE_MAX_BYTES`. */
      data: utf16(SESSION_SAVE_FILE_B64_MAX_LENGTH),
      /** The file as `session.files` gave it when it was opened. Left out: what is there now is replaced (the person was told that it changed, and chose so). */
      was: z.strictObject({ size: z.number().int().nonnegative(), modified: z.number().int().nonnegative() }).optional(),
    }),
    /** `changed`: the file isn't as it was opened any more, and nothing was written; `gone`: it isn't there. After a save, its size and time now. */
    result: z.union([
      z.object({ saved: z.literal(true), size: z.number().int().nonnegative(), modified: z.number().int().nonnegative() }),
      z.object({ saved: z.literal(false), why: z.enum(["changed", "gone"]) }),
    ]),
    doc: "Writes a file under a coding session's folder that the person changed on a paired phone, with the same access as session.files. A file that changed since it was opened is not written over unless the person chose it.",
  }),
  sessionOutputs: defineMethod({
    name: "session.outputs", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: z.object({ id: SessionId, limit: z.number().int().min(1).max(100).optional() }),
    result: z.object({ items: z.array(z.object({ id: utf16(255, 1), name: utf16(255, 1), kind: z.enum(["page", "file", "image"]) })).max(100), more: z.number().int().nonnegative(),
      /** The environment that has the session, when it can't be reached: the list is as it was last known. */
      away: ComputerName.optional() }),
    doc: "The files a session delivered to its outputs folder (`<home>/outputs/<session>`), newest first: names and kinds only, never their content. A coding session kept on another environment is asked there.",
  }),
  sessionPrograms: defineMethod({
    name: "session.programs", owner: "D", roles: ["app", "remote"], userOnly: true,
    roleParams: { remote: z.strictObject({}) },
    chat: NOT_A_SETTING.session,
    params: z.object({}), result: z.object({ programs: z.array(z.object({ id: utf16(32, 1), name: utf16(64, 1) })).max(40) }),
    doc: "The editors and terminals installed on this environment that a session's folder opens in.",
  }),
  sessionFolderOpen: defineMethod({
    name: "session.folderOpen", owner: "D", roles: ["app", "remote"], userOnly: true,
    roleParams: { remote: z.strictObject({ id: SessionId, program: utf16(32, 1) }) },
    chat: NOT_A_SETTING.session,
    params: SessionParams.extend({ /** One of `session.programs`; none: the file manager. */ program: utf16(32, 1).optional() }), result: Ok,
    doc: "The person's own app shows a session's folder in this computer's file manager, or opens it in one of the programs `session.programs` names. Refused for a session whose folder is on another computer.",
  }),
  sessionOutputOpen: defineMethod({
    name: "session.outputOpen", owner: "D", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, output: utf16(255, 1), action: z.enum(["open", "reveal"]) }), result: Ok,
    doc: "The person's own app opens one of the files `session.outputs` lists (`output`: its id there) in its usual app, or shows it in its folder, on this computer. Only a file that stands in that session's outputs folder itself; one of a session kept on another environment is copied here at the press.",
  }),
  sessionNextMessages: defineMethod({
    name: "session.nextMessages", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams,
    result: z.object({ messages: z.array(utf16(80, 1)).max(3) }),
    doc: "What the person might write next to a coding session's agent: one to three short messages for the box, made after an answer by the light model that writes titles, once an answer and only when asked for. None while the agent works or waits for the person, for an answer older than half an hour, or without such a model. Nothing is sent: a press puts one into the box.",
  }),
  sessionLabels: defineMethod({
    name: "session.labels", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({
      id: SessionId, /** Tool calls and tasks of `session.tasks`, by their ids there. */ of: z.array(utf16(160, 6).regex(/^(call|task):/)).min(1).max(100),
      /** Begins on those that have none yet, where one may be made; without it only what is there already. */ make: z.literal(true).optional(),
    }),
    result: z.object({ labels: z.array(z.object({ of: utf16(160, 6), label: utf16(40, 1) })).max(100), /** Being made now: asked again in a moment. */ making: z.array(utf16(160, 6)).max(100) }),
    doc: "Two to five words for a coding session's work where a list would show a cut-off command or prompt: a background command, an agent, a step the agent gave no words for. Made by the light model that writes titles on the session's own provider, one small request each and at most 20 an hour in a session, kept with the session; it answers at once and never waits for the model. None for an outside agent's session, while titles are off, or for words that are short already: the plain text stands.",
  }),
  sessionContext: defineMethod({
    name: "session.context", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionParams.extend({ /** Also what fills it, part by part: a coding session's only, where its agent says it. */ parts: z.literal(true).optional() }),
    result: z.union([
      z.object({
        used: z.number().min(0).max(1), tokens: z.number().int().nonnegative(), window: z.number().int().positive(),
        /** Where the conversation is made short, when it isn't the window's end. */
        place: SessionCompactPlace.optional(),
        /** When this was read, and whether the model's provider counted it (`SessionContextFill.measured`; absent: it did). */
        at: Timestamp.optional(), measured: z.boolean().optional(),
        fill: SessionContextFill.pick({ parts: true, deferred: true, items: true }).optional(),
        /** It is being made short now, or will be as the running turn ends. */
        compacting: z.enum(["now", "waits"]).optional(),
        /** When it was last made short, while no turn has run since. */
        compactedAt: Timestamp.optional(),
      }),
      z.object({ reported: z.literal(false) }),
    ]).nullable(),
    doc: "How full a session's context is: its last turn's measured prompt (`turn_completed.contextTokens`, for an agent the context it reported) against its model's context window; `{ reported: false }` for a coding session or an agent whose agent has reported none; null when neither is known. `place` says where the conversation is made short; `compacting` and `compactedAt` that it is, or was. With `parts`, what fills it: the messages, the prompt, the tools, memory files, skills and agents, with their names, as the agent last said it.",
  }),
  sessionOffers: defineMethod({
    name: "session.offers", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams,
    result: z.object({
      /** A message sent while it works reaches the running turn after its next step; false: it waits for the turn's end. */
      joins: z.boolean(),
      /** `session.compact` works on it. */
      compacts: z.boolean(),
      /** `session.sideChat` begins one beside it. */
      sideChats: z.literal(true).optional(),
      /** The folders it works in beside its own, as tree paths; absent: it can't be given any. */
      folders: z.array(TreePath).max(20).optional(),
      /** `session.changeFolder` works on it. */
      changesFolder: z.literal(true).optional(),
      /** Its agent has a plan mode: `session.setLevel` takes `planning`. */
      plans: z.literal(true).optional(),
      levelNotes: LevelNotes.optional(),
      /** It can split a big task among many agents at once (`session.setManyAgents`): whether that is on, and how many work at the same time. `helpers`: its
       *  environment has no way to run such a task (Windows), so its ordinary helpers do the work. */
      manyAgents: z.object({ on: z.boolean(), atOnce: z.number().int().positive(), helpers: z.literal(true).optional() }).optional(),
      /** The answer style it has, and those there are; absent: none can be chosen. */
      style: z.object({ now: utf16(128, 1), list: z.array(z.object({ name: utf16(128, 1), description: Text })).max(100) }).optional(),
      /** The size its agent lets the conversation reach before it makes it short: the one chosen (null: its own place, `auto`) and those to
       *  choose from, the model's whole window first; absent: it takes no such size. */
      compactAt: z.object({ size: z.number().int().positive().nullable(), auto: SessionCompactPlace, sizes: z.array(SessionCompactPlace).max(8) }).optional(),
      /** What its agent takes after a `/`, as it last said: empty until it has run. A `skill` is one MOSS's plugins bring. */
      commands: z.array(z.object({ name: utf16(128, 1), description: Text, hint: Text.optional(), kind: z.enum(["command", "skill"]) })).max(1_000),
      /** The person's messages that wait for the next turn, in the order they go. */
      waiting: z.array(z.object({ seq: z.number().int().nonnegative(), text: utf16(1_000_000), images: z.number().int().nonnegative(), files: z.number().int().nonnegative() })).max(200),
    }),
    doc: "What a coding session's message box can do now: whether a message joins the running turn, whether the conversation can be compacted, the agent's own commands and the plugins' skills, and the person's messages still waiting. Changes nothing.",
  }),
  sessionAddFolder: defineMethod({
    name: "session.addFolder", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, folder: TreePath }), result: Ok,
    doc: "Gives a coding session another folder of its environment's home to work in beside its own (`home/<Environment>/…`), from its next turn on. A paired phone's too, held to what `agent.start` holds a phone to.",
  }),
  sessionRemoveFolder: defineMethod({
    name: "session.removeFolder", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, folder: TreePath }), result: Ok,
    doc: "Takes back a folder `session.addFolder` gave a coding session, from its next turn on. The folder itself is left as it is. A paired phone's too.",
  }),
  sessionChangeFolder: defineMethod({
    name: "session.changeFolder", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, folder: TreePath }), result: Ok,
    doc: "A coding session goes on in another folder of its environment's home (`home/<Environment>/…`), from its next turn on, with its conversation: only while it rests, and only where `session.offers` says `changesFolder`. The old folder is left as it is.",
  }),
  sessionSetStyle: defineMethod({
    name: "session.setStyle", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, style: utf16(128, 1) }), result: Ok,
    doc: "How a coding session's agent answers from its next turn on: one of the styles `session.offers` lists, `default` for its own way.",
  }),
  sessionSetManyAgents: defineMethod({
    name: "session.setManyAgents", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, on: z.boolean() }), result: Ok,
    doc: "Whether a coding session's agent splits a big task among many agents at once, from its next turn on; off unless the person turned it on. Only for an agent whose `session.offers` names `manyAgents`.",
  }),
  sessionSetCompactAt: defineMethod({
    name: "session.setCompactAt", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, /** One of `session.offers`' sizes, in tokens; null: its own place. */ size: z.number().int().min(1_000).max(100_000_000).nullable() }), result: Ok,
    doc: "The size a coding session's conversation may reach before its agent makes it short by itself, from its next turn on; with a smaller model it is that one's whole window. Only for an agent whose `session.offers` names `compactAt`.",
  }),
  sessionAnswerProposal: defineMethod({
    name: "session.answerProposal", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, proposal: utf16(64, 1), /** False: set aside. */ start: z.boolean() }),
    result: z.object({ session: SessionId.optional() }),
    doc: "Starts a session an agent proposed (`session_proposal`), as the person's own, or sets it aside. Answered once: a second press gets the session the first one started.",
  }),
  sessionTakeBack: defineMethod({
    name: "session.takeBack", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ id: SessionId, seq: z.number().int().nonnegative() }),
    result: z.object({ text: utf16(1_000_000) }),
    doc: "Takes back a message of the person's that still waits for a coding session's next turn, by the seq it was first shown as: it leaves the line and the conversation, and its words come back. `not_found` once the agent has it.",
  }),
  sessionSendWaiting: defineMethod({
    name: "session.sendWaiting", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ id: SessionId, seq: z.number().int().nonnegative() }), result: Ok,
    doc: "Sends a waiting message of the person's now: into the running turn where the agent takes one mid-turn; otherwise the running step stops and the next turn starts with it.",
  }),
  sessionConnectors: defineMethod({
    name: "session.connectors", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.*",
    params: SessionParams,
    result: z.object({
      total: z.number().int().nonnegative(), needSignIn: z.number().int().nonnegative(),
      /** Their plugins, one each, by name. */
      items: z.array(z.object({
        plugin: AnyPluginId, name: Text, needSignIn: z.boolean(),
        /** It waits for a sign-in in the browser that `session.connectorSignIn` starts. */
        canSignIn: z.literal(true).optional(),
        /** Turned off for this session. */
        off: z.literal(true).optional(),
        /** It has a picture of its own, which the app serves by the plugin's id. */
        icon: z.literal(true).optional(),
        /** The names its servers' tools go by (`mcp__<name>__…`). */
        servers: z.array(utf16(64, 1)).max(32).optional(),
        /** Directly openable pages. Their ids are scoped to this session for mcpApp.open. */
        pages: z.array(z.object({ id: utf16(128, 1), name: utf16(256, 1) })).max(32).optional(),
      })).max(100).optional(),
    }),
    doc: "How many plugin MCP servers a session gets, and how many of them belong to a plugin with a sign-in that isn't signed in; and which plugins those are, by name.",
  }),
  sessionConnectorSignIn: defineMethod({
    /** The person's press on "Sign in" in the session's connectors: the engine starts it and has the app open its page, on this
     *  environment, where the sign-in ends too (so never from a phone). No address comes back. */
    name: "session.connectorSignIn", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.opens,
    params: z.object({ id: SessionId, plugin: AnyPluginId }),
    result: Ok,
    doc: "Signs in to a connector of a session that waits for it: its sign-in page opens in the person's browser.",
  }),
  sessionSend: defineMethod({
    name: "session.send", owner: "D", roles: ["app", "cli", "remote", "web"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ id: SessionId, message: UserMessageInput }),
    result: z.object({ seq: z.number().int().nonnegative() }),
    doc: "The user's message: it interrupts a bot's main conversation at once; it needs a live connection to the computer running the bot (`BOT_ASLEEP`).",
  }),
  sessionPing: defineMethod({
    name: "session.ping", owner: "D", roles: ["cli"],
    chat: NOT_A_SETTING.talk,
    params: z.object({
      /** A bot's or a session's id or name. */
      to: utf16(200, 1),
      text: utf16(100_000, 1),
      /** Joins a running turn instead of waiting for its end. */
      now: z.boolean().optional(),
      /** The caller's id for this ping, the same when it asks again: it arrives once. */
      id: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
    }),
    result: PingResult,
    doc: "`moss ping`: a notice from a script or a command on this computer to a bot or a session, wherever in the group it lives. It wakes it as a finished background command does, and is never the person's message. For a computer that is off it waits, and arrives once.",
  }),
  sessionResend: defineMethod({
    name: "session.resend", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ session: SessionId }),
    result: z.object({ seq: z.number().int().nonnegative() }),
    doc: "Try again on a bot's main conversation or a coding session (the person's own, an ACP agent's too) whose latest turn ended in an error: the host sends the message that began that turn again, as a new message from this client, when that message was the user's own (a relay another computer's device did not sign, a task notification, a routine, a plugin, a bot or an agent is refused), nothing was sent or started since, and it carries no file and no picture it no longer holds (a picture is checked as the composer's send checks it; a message with files is refused: send it again from the composer). Once per failed turn. The caller names only the session: never the words, a message id or attachments. Not for a side thread or a bot's background agent, nor for a bot's conversation another computer runs. Try again is available in the app and on the person's paired phone.",
  }),
  sessionPost: defineMethod({
    name: "session.post", owner: "D", roles: ["layer"], capability: "conversation.post",
    params: z.object({
      id: SessionId,
      kind: z.enum(["note", "message"]),
      text: utf16(100_000, 1),
      /** A note's label, shown with the plugin's name. */
      label: utf16(120).optional(),
    }),
    result: z.object({ seq: z.number().int().nonnegative() }),
    doc: "A plugin adds a note, or sends a bot a message that folds in; a turn it starts is the plugin's (§5.4).",
  }),
  sessionInterrupt: defineMethod({
    name: "session.interrupt", owner: "D", roles: ["app", "cli", "remote", "web"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: SessionParams, result: Ok,
    doc: "Stops the current step; background tasks keep running (§6.4).",
  }),
  sessionStop: defineMethod({
    name: "session.stop", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: SessionParams, result: Ok,
    doc: "Stops a side thread, a background agent or a coding session (`TaskStop`).",
  }),
  sessionAnswer: defineMethod({
    name: "session.answer", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.post",
    chat: NOT_A_SETTING.talk,
    params: z.object({
      id: SessionId, callId: utf16(128, 1),
      answers: z.record(z.string(), utf16(10_000)),
      notes: z.record(z.string(), utf16(10_000)).optional(),
      /** The person skips the question: no answers, and the bot or the agent that asked is told it was skipped and goes on. Only the person (never a plugin) may skip, or answer a bot's open one. */
      skipped: z.boolean().optional(),
    }),
    result: Ok,
    doc: "Answers an `AskUserQuestion`, which plugins may read and show in any form (§5.5). A bot's question does not wait for the answer: it stays open until the person answers or skips it (`skipped`), and the answer reaches the bot as the person's message; only the person may answer such a question. A coding agent's question waits; a skip ends the wait, and the agent goes on without an answer.",
  }),
  sessionSetModel: defineMethod({
    name: "session.setModel", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, model: utf16(200, 1), effort: utf16(32).optional() }),
    result: Ok,
    doc: "Switches an agent's or coding session's model mid-session; a bot's model is its user layer (§6.3).",
  }),
  sessionSetLevel: defineMethod({
    name: "session.setLevel", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({
      id: SessionId, level: Level.nullable(), confirmed: z.literal(true).optional(),
      /** With `level: "read-only"`: the session plans (`SessionView.planning`). `then`: the level it goes on with once the plan is started; absent: the one it has now. */
      planning: z.object({ then: Level.optional() }).optional(),
    }),
    result: z.object({ ok: z.literal(true), applies: z.enum(["now", "at-turn-end"]) }),
    doc: "Sets the approval level of a coding session, or takes it back to following its environment's (`level: null`: it has none of its own again, and a later change of the environment's level reaches it) (a bot, its side threads and its agents use their computer's level, set in Settings): the person's own app, terminal or phone only. `automatic`, and following an environment that is at `automatic`, need `confirmed: true`. Lowering applies at once (`now`); raising applies when the running turn ends (`at-turn-end`), or at once when the session is idle. The session's view (`level`) shows the new level at once, and `session_changed` carries it. With `planning` the session plans at read-only until the person starts its plan; any level chosen without it ends that.",
  }),
  sessionRead: defineMethod({
    name: "session.read", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, upTo: z.number().int().nonnegative().optional(), dismissQuestion: z.number().int().nonnegative().optional() }), result: Ok,
    doc: "The person has this coding session open: it is no longer unread. `upTo`: the last event (`seq`) they have seen of it, kept as `seen` in its view, never back; without it `seen` stays as it is. `dismissQuestion` puts away the plain text reminder for that message number only. It never answers a card.",
  }),
  sessionKeepAwake: defineMethod({
    name: "session.keepAwake", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, on: z.boolean() }), result: Ok,
    doc: "Keeps the environment a coding session runs on from sleeping while the session isn't in the archive. A closed laptop sleeps all the same.",
  }),
  sessionSetPlugin: defineMethod({
    name: "session.setPlugin", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, plugin: AnyPluginId, on: z.boolean() }), result: Ok,
    doc: "Turns a plugin's tools and skills off for one coding session, or on again. It stays on everywhere else.",
  }),
  sessionOrganize: defineMethod({
    name: "session.organize", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, edit: z.union([
      z.object({ title: utf16(200, 1) }).strict(),
      z.object({ pinned: z.boolean() }).strict(),
      z.object({ archived: z.boolean() }).strict(),
      /** `null` takes it off. */
      z.object({ label: utf16(SESSION_LABEL_MAX, 1).nullable() }).strict(),
      /** Under another session in the list; `null` puts it at the top level. */
      z.object({ under: SessionId.nullable() }).strict(),
      z.object({ transcript: z.enum(["short", "standard", "all"]) }).strict(),
      z.object({ unread: z.literal(true) }).strict(),
    ]) }),
    result: Ok,
    doc: "Rename, pin, label, archive or mark as unread a coding session in the person's list, put it under another one or back at the top level, or choose how much of its work its conversation shows. Archiving only hides the row. The session keeps running and can be restored.",
  }),
  sessionPin: defineMethod({
    name: "session.pin", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams.extend({ seq: z.number().int().nonnegative(), on: z.boolean() }),
    result: Ok,
    doc: "Pins an answer of a coding session, by its event's number, or takes the pin off. A session keeps at most 50; one more is refused.",
  }),
  sessionPins: defineMethod({
    name: "session.pins", owner: "D", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams,
    result: z.object({ pins: z.array(z.object({ seq: z.number().int().nonnegative(), at: z.number(), text: utf16(200) })).max(50) }),
    doc: "A coding session's pinned answers, the oldest pin first, each with its first line and when it was said.",
  }),
  sessionPutAway: defineMethod({
    name: "session.putAway", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, card: utf16(64, 1) }), result: Ok,
    doc: "Puts away the card a coding session's agent left as it ended its turn (`SessionView.closing`), by its id. Nothing is sent, and one that is gone already stays gone.",
  }),
  sessionSetIcon: defineMethod({
    name: "session.setIcon", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.noControl,
    params: z.object({ id: SessionId, icon: SessionIcon.nullable() }),
    result: Ok,
    doc: "Sets the icon the person chose for a session, or clears it (`icon: null`): the person's own app, terminal or phone only (a bot, a plugin's page or another session is refused). The icon is one record on a signed record stream of its own, so every computer and phone shows it; it may be set for a copy of a session another computer runs.",
  }),
  sessionSetConfig: defineMethod({
    name: "session.setConfig", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, option: utf16(128, 1), value: utf16(200, 1) }),
    result: Ok,
    doc: "Sets one of an agent session's other options (`models.list {session}`'s `options`) to one of its listed values: the person's app or CLI, or a paired phone choosing an offered mode in a local coding session. The agent may refuse it.",
  }),
  sessionStageImage: defineMethod({
    name: "session.stageImage", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({
      id: SessionId,
      mediaType: z.enum(STAGE_IMAGE_MEDIA_TYPES),
      /** Strict base64, at most `STAGE_IMAGE_B64_MAX_LENGTH` (the app's cap: one request line's worth). */
      dataBase64: utf16(STAGE_IMAGE_B64_MAX_LENGTH, 1),
    }),
    result: z.object({ path: utf16(4096, 1) }),
    doc: "Stages an image for a session's next message, on the computer that holds it, with the app's caps (§6.6 \"attachments\"): the media types the bytes must sniff as, and the size. `session.send` names it by the path given back; a client off this computer (a phone, lane I) names only images staged so, never a file of its own.",
  }),
  sessionMove: defineMethod({
    name: "session.move", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.move,
    params: z.object({ id: SessionId, computer: ComputerName, ask: z.boolean().optional() }), result: Ok,
    doc: "Gets a coding session ready to move to another of the person's environments, and answers at once; `session.moveStatus` says how it goes. Its agent first says, in a turn of its own, what it still needs (`ask: false`: its record's list alone). Nothing is copied before `session.moveGo`.",
  }),
  sessionMoveStatus: defineMethod({
    name: "session.moveStatus", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: SessionParams, result: MoveState.nullable(),
    doc: "How a session's move stands: getting ready, the list the person chooses from with where everything will lie, on its way, done, or why it wasn't moved. Null when none was begun.",
  }),
  sessionMoveGo: defineMethod({
    name: "session.moveGo", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.move,
    params: z.object({ id: SessionId, take: z.array(utf16(4_096, 1)).max(1_000) }), result: Ok,
    doc: "Moves the session with the chosen things of its list (`MoveThing.id`). Its folder is copied, never changed; the session works on where it is until everything is there, and stays there when anything fails.",
  }),
  sessionMoveStop: defineMethod({
    name: "session.moveStop", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.move,
    params: SessionParams, result: Ok,
    doc: "Gives a move up while it gets ready or copies: nothing is left on the other environment.",
  }),
  sessionMoveCopy: defineMethod({
    name: "session.moveCopy", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.move,
    params: SessionParams, result: z.object({ id: SessionId }),
    doc: "While a moved session waits for an environment that can't be reached (`moveStatus` says `waiting`): a session of its own here, from everything this environment holds of it. The other one may have gone on with it. Of a chat whose environment can't be reached: what was said, where that is here, in a chat of its own with an empty folder; its files stay where they are, and its agent is told.",
  }),
  sessionSideChat: defineMethod({
    name: "session.sideChat", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: SessionParams, result: z.object({ id: SessionId }),
    doc: "Opens a side chat beside a coding session, where that session runs: a session with `sideOf`, whose agent knows the conversation so far, reads what the session may read and changes nothing (`read-only`). Nothing of it reaches the session unless the person sends it. The first question comes after, as `session.send`.",
  }),
  sessionBranch: defineMethod({
    name: "session.branch", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({
      id: SessionId,
      /** The answer it goes on from, by its place in the session's log; absent: the last one. */
      seq: z.number().int().nonnegative().optional(),
      /** `folder`: in the session's own folder; `worktree`: in a git worktree of its own, from the last commit. */
      place: z.enum(["folder", "worktree"]),
      /** In a chat at rest: the person's message, by its place in the log, that is to be written anew. The new session is a version of the
       *  chat (`SessionView.chat.version`) with what came before that message. */
      instead: z.number().int().nonnegative().optional(),
    }),
    result: z.object({ id: SessionId }),
    doc: "A new coding session with the conversation up to an answer, where the session runs. The session itself stays as it is. With `instead`: another version of a chat, up to a message the person writes anew. A paired phone may ask for both.",
  }),
  sessionPutFile: defineMethod({
    name: "session.putFile", owner: "K", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.union([
      z.strictObject({ id: SessionId, name: utf16(1024, 1), dataBase64: utf16(PUT_FILE_CHUNK_B64_MAX), last: z.boolean() }),
      /** The next piece of a file, after the ones sent. */
      z.strictObject({ id: SessionId, upload: utf16(64, 1), dataBase64: utf16(PUT_FILE_CHUNK_B64_MAX), last: z.boolean() }),
    ]),
    /** `path` once the last piece is in: what `session.send`'s `files` names it by. */
    result: z.object({ upload: utf16(64, 1), path: TreePath.optional() }),
    doc: "Puts a file of the person's next message to a coding session where its agent can open it, on the environment the agent runs on: a folder of the session's own beside MOSS's home, never the project. At most `PUT_FILE_MAX_BYTES`; a program is refused.",
  }),
  sessionStageFile: defineMethod({
    name: "session.stageFile", owner: "D", roles: ["remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.union([
      /** The first chunk: names the file and says how big it will be. The engine gives back an `upload` to send the rest under. */
      z.strictObject({ id: SessionId, name: utf16(1024, 1), size: z.number().int().min(1).max(STAGE_FILE_MAX_BYTES), dataBase64: StageFileChunk }),
      /** Each later chunk, from where the last one ended. */
      z.strictObject({ id: SessionId, upload: utf16(64, 1), offset: z.number().int().min(0).max(STAGE_FILE_MAX_BYTES), dataBase64: StageFileChunk }),
      /** Drops an upload, finished or not, that no message has named. */
      z.strictObject({ id: SessionId, upload: utf16(64, 1), cancel: z.literal(true) }),
    ]),
    result: z.object({
      upload: utf16(64, 1),
      /** Bytes held so far; the next chunk's `offset`. */
      received: z.number().int().nonnegative(),
      done: z.boolean(),
      /** Once `done`: the name the file was given (a safe one, not necessarily the one asked for). */
      name: utf16(256, 1).optional(),
      /** Once `done`: what `session.send`'s `files` names it by (a folder-tree path). */
      path: TreePath.optional(),
    }),
    doc: "A paired phone sends a file to a bot's conversation or a coding session on the computer it is linked to, in chunks of at most `STAGE_FILE_CHUNK_BYTES`, then names it in the next `session.send` (`files`, with `[File #n]` in the text). The file is one the desktop's drop would take (at most `STAGE_FILE_MAX_BYTES`, `STAGE_FILES_PER_MESSAGE_MAX` to a message), and is written inside that bot's scratch folder or that session's own outputs folder under a safe name, readable by the owner only and never executable; nothing launchable by being opened is taken. A device may have `STAGE_FILE_OPEN_MAX` uploads open, `STAGE_FILE_UNSENT_MAX` files and `STAGE_FILE_PENDING_MAX_BYTES` staged and unsent, and send `STAGE_FILE_DAY_MAX_BYTES` and `STAGE_FILE_DAY_MAX_FILES` files a day; an upload idle for `STAGE_FILE_PARTIAL_TTL_MS` and a finished file unsent after `STAGE_FILE_KEEP_MS` are removed. Only a phone paired with an answer key, only to a session this computer runs; a phone may name in `session.send` only files it staged for that session.",
  }),
  sessionStagePicture: defineMethod({
    name: "session.stagePicture", owner: "D", roles: ["remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.union([
      /** The first chunk: the picture's type and how big it will be (at most the desktop's own cap, `STAGE_IMAGE_MAX_BYTES`). The first bytes must be the type said. */
      z.strictObject({ id: SessionId, mediaType: z.enum(STAGE_IMAGE_MEDIA_TYPES), size: z.number().int().min(1).max(STAGE_IMAGE_MAX_BYTES), dataBase64: StageFileChunk }),
      /** Each later chunk, from where the last one ended. */
      z.strictObject({ id: SessionId, upload: utf16(64, 1), offset: z.number().int().min(0).max(STAGE_IMAGE_MAX_BYTES), dataBase64: StageFileChunk }),
      /** Drops a picture still on its way. */
      z.strictObject({ id: SessionId, upload: utf16(64, 1), cancel: z.literal(true) }),
    ]),
    result: z.object({
      upload: utf16(64, 1),
      /** Bytes held so far; the next chunk's `offset`. */
      received: z.number().int().nonnegative(),
      done: z.boolean(),
      /** Once `done`: what `session.send`'s `images` names the picture by, as `session.stageImage` gives it back. */
      path: utf16(4096, 1).optional(),
    }),
    doc: "A paired phone sends a picture to a bot's conversation or a coding session on the computer it is linked to, in chunks of at most `STAGE_FILE_CHUNK_BYTES` (a phone's link drops a frame over 1 MiB, which a photo exceeds, so `session.stageImage`'s single request can't carry one from a phone), and names it in the next `session.send` (`images`, with `[Image #n]` in the text). The desktop's `session.stageImage` is unchanged. A picture is at most `STAGE_IMAGE_MAX_BYTES`, its first bytes must be the type it says, and once whole it is staged by the same checks and into the same folder as `session.stageImage`'s; it counts in the same per-device limits as a file (`STAGE_FILE_OPEN_MAX` open, `STAGE_FILE_DAY_MAX_BYTES` and `STAGE_FILE_DAY_MAX_FILES` a day, `STAGE_FILE_PARTIAL_TTL_MS` idle). Only a phone paired with an answer key, only to a session this computer runs.",
  }),
  sessionReplyFile: defineMethod({
    name: "session.replyFile", owner: "D", roles: ["remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({
      id: SessionId,
      /** The `seq` of the `assistant_message` or `reply_files` event that lists the file, or of the person's own message that carried it. */
      seq: z.number().int().nonnegative(),
      /** The entry's `n` within that event's `files`. */
      n: z.number().int().min(1).max(20).optional(),
      /** In place of `n`: a file of the person's own message, by the id its entry carries. */
      file: KeptFileId.optional(),
      /** From where the last chunk ended; left out or 0 for the first. */
      offset: z.number().int().nonnegative().max(KEPT_FILE_MAX).optional(),
    }).refine((p) => (p.n === undefined) !== (p.file === undefined), "either n or file"),
    result: z.object({
      name: utf16(255, 1),
      /** The file's size in bytes. */
      size: z.number().int().min(0).max(KEPT_FILE_MAX),
      /** This chunk's bytes, at most `STAGE_FILE_CHUNK_BYTES` of them; empty once done. */
      dataBase64: utf16(STAGE_FILE_CHUNK_B64_MAX_LENGTH),
      /** Where the next chunk starts; equal to `size` once done. */
      offset: z.number().int().nonnegative().max(KEPT_FILE_MAX),
      done: z.boolean(),
    }),
    doc: "A paired phone fetches a file a reply showed it (`files` on its `assistant_message`, or a `reply_files` event from `send_file`), or one the person's own message carried (`file`), in chunks of at most `STAGE_FILE_CHUNK_BYTES`: only a file such an entry lists, in a conversation this phone may read, and only while that entry stands `ok` or `unchecked` and the file is at most `REPLY_FILE_SEND_MAX` bytes (a `too_large` entry is refused); one the library keeps is fetched whatever its size (`KEPT_FILE_MAX` at most). The engine checks the file against the person's read rules and its guarded files again when it is fetched. Only a phone paired with an answer key, only a file on this computer.",
  }),
  sessionReplyFileOpen: defineMethod({
    name: "session.replyFileOpen", owner: "D", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.union([
      z.object({
        id: SessionId,
        seq: z.number().int().nonnegative(),
        n: z.number().int().min(1).max(20),
        /** `open`: open the file (or its picture's real file) in its usual app; `reveal`: show it in its folder; `stat`: whether it is still there, and its size (for a gone file's greyed chip). */
        action: z.enum(["open", "reveal", "stat"]),
      }),
      /** A coding session's file by its path as the conversation has it (a tool's row, an attachment). */
      z.object({ id: SessionId, path: utf16(4096, 1), action: z.enum(["open", "reveal", "stat"]) }),
    ]),
    result: z.object({
      name: utf16(255, 1),
      /** For `stat`: whether the file is still there, and how big it is now. */
      exists: z.boolean().optional(),
      size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      /** Why it couldn't be opened or looked at, a sentence for the person (the environment that has it is off). */
      why: utf16(500, 1).optional(),
      /** The environment it is on, when that isn't this one: opening it gets it from there. With `state` `away` that one can't be reached
       *  now; `deleted`: the person deleted it from the library. */
      on: ComputerName.optional(), state: z.enum(["away", "deleted"]).optional(),
    }),
    doc: "The person's own app opens (or shows in its folder) a file a reply listed (`files` on its `assistant_message`, or a `reply_files` event), on this computer, or asks whether it is still there (`stat`). Only a file such an entry lists, checked against the person's read rules and the engine's guarded files again; a file on another computer is refused in plain words. In a coding session the file may lie on another of the person's environments (it moved from there, or runs there): then that one is asked, judges it by its own read rules, and only a press to open brings a read-only copy here.",
  }),
  sessionOpenQuestions: defineMethod({
    name: "session.openQuestions", owner: "D", roles: ["remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ id: SessionId }),
    result: z.object({
      /** The `AskUserQuestion`s this session has asked and not had answered, in the order they were asked; empty when none is open. Never more than `OPEN_QUESTIONS_MAX`
       *  (the newest if more are). Each one is answered by `session.answer` with its `callId`. */
      open: z.array(OpenQuestion).max(OPEN_QUESTIONS_MAX),
    }),
    doc: "The open question(s) of a session or a bot's conversation, as the desktop draws them: each one's call id, its questions with their options (a menu of 2-4 with a free-text box under it, or no options for a free-text question) and when it was asked, or nothing. `needsYou.questions` only counts them. Text is bounded (a question 2000 UTF-16 units, an option's label 200, its description 1000, its preview 4000); a longer one is cut with an ellipsis. A question whose call id is too long for `session.answer` is left out. Changes nothing.",
  }),
  sessionComposerOffers: defineMethod({
    name: "session.composerOffers", owner: "D", roles: ["remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ id: SessionId }),
    result: z.object({
      kind: z.enum(["bot", "coding"]),
      /** `session.stageImage` is open for it, and its model (when known) takes pictures. */
      pictures: z.boolean(),
      /** `session.stagePicture` is open for it, with the limits to honour (a picture's cap and the chunk size); absent when it isn't (as `files`). */
      pictureChunks: z.object({ maxBytes: z.number().int().positive(), chunkBytes: z.number().int().positive() }).optional(),
      /** `session.stageFile` is open for it, with the limits to honour; absent when it isn't (the phone isn't paired with an answer key, or the session isn't here). */
      files: z.object({ maxBytes: z.number().int().positive(), perMessage: z.number().int().positive(), chunkBytes: z.number().int().positive() }).optional(),
      /** What the plugins on offer the phone to run (`command.run`): its name and what it does, not its arguments. */
      commands: z.array(z.object({ name: utf16(128, 3), description: Text })).max(200),
      /** A coding session's models it may be switched to (`session.setModel`), those whose provider is signed in; empty for a bot (its model is its user layer). */
      models: z.array(z.object({
        id: utf16(200, 1), name: Text, efforts: z.array(utf16(32, 1)).max(16),
        shortName: Text.optional(), usual: z.boolean().optional(),
        /** A faster mode of another listed model (as `models.list`'s `variantOf`, never read from the id's ending): `model` is the base model's id and `label` the provider's own word for the mode ("fast"). A picker shows the base once and offers its modes; picking one sets the model to this row's id. */
        variantOf: z.object({ model: utf16(200, 1), label: utf16(32, 1) }).optional(),
      })).max(300),
      modes: z.array(z.object({ option: utf16(128, 1), id: utf16(200, 1), name: Text, selected: z.boolean() })).max(200).optional(),
      /** Its agent has a plan mode: `session.setLevel` takes `planning`. */
      plans: z.literal(true).optional(),
      levelNotes: LevelNotes.optional(),
      /** The session's model now, always given with `models` (`session.setModel` needs it). */
      model: utf16(200, 1).optional(),
      /** The effort levels of that model and the one set now; empty for a bot. */
      efforts: z.array(utf16(32, 1)).max(16),
      effort: utf16(32, 1).optional(),
    }),
    doc: "What the composer of one conversation offers the phone, in one read: for a bot's conversation or a coding session, whether it takes pictures and files (and the files' limits), the plugins' commands, and for a coding session the models and effort levels it may be switched to. Changes nothing. A bot has no model or effort row: its model is its user layer, which a phone does not set.",
  }),
  modelsList: defineMethod({
    name: "models.list", owner: "A", roles: ["app", "cli", "remote"],
    params: z.object({ session: SessionId.optional() }),
    result: z.object({ models: z.array(ModelListing).max(10_000), default: utf16(200).optional(), options: z.array(SessionOption).max(32).optional() }),
    doc: "The models a session can switch to (`session.setModel`), read-only, for a model picker (lane I's phone among them): every model of a provider plugin that is on, signed in or not, less blocked rows and the rows of a blocked provider (a picker never offers what `session.setModel` refuses). With `session`, only the ones that session's runtime takes: an ACP agent's session lists the models its agent reported (or, before its first turn, the agent's own list as MOSS knows it), under the agent's backend id. `default` is the user's default model.",
  }),
  modelsSetDefault: defineMethod({
    name: "models.setDefault", owner: "A", roles: ["app", "cli"], userOnly: true,
    chat: { setting: "model.default" },
    params: z.object({ model: utf16(200, 1) }),
    result: z.object({ setup: SetupState }),
    doc: "Sets the person's default model (what a bot or a session with no model of its own runs on): a model `models.list` offers whose provider the person added. Kept until they pick another or remove its provider (the setup guide, 2026-11-20).",
  }),
  setupState: defineMethod({
    name: "setup.state", owner: "A", roles: ["app", "cli"],
    params: z.object({}),
    result: SetupState,
    doc: "Whether this home is set up for a first working reply: the providers added, the default model and what is missing. The apps' setup guide opens by itself while it isn't, unless dismissed.",
  }),
  setupDismiss: defineMethod({
    name: "setup.dismiss", owner: "A", roles: ["app", "cli"], userOnly: true,
    chat: NOT_A_SETTING.window,
    params: z.object({ dismissed: z.boolean() }),
    result: SetupState,
    doc: "The person skipped the setup guide (`dismissed: true`: it no longer opens by itself, in either app), or asked for it back.",
  }),
  sandboxState: defineMethod({
    name: "sandbox.state", owner: "A", roles: ["app", "cli"],
    params: z.object({}),
    result: SandboxFirstRun,
    doc: "Windows only: whether the sandbox that keeps a bot's commands in their protected area is set up for this person, and the plain sentence and button for where they stand. Reads a few files; asks nothing.",
  }),
  sandboxSetup: defineMethod({
    name: "sandbox.setup", owner: "A", roles: ["app"], userOnly: true, windowOnly: true, noSessions: true,
    chat: { hand: "sandboxSetup" },
    params: z.object({}),
    result: SandboxFirstRun,
    doc: "Windows only: the person pressed the setup button. Asks Windows for its one permission prompt and sets the sandbox up from the installed app; answers at once with `working` (the setup takes minutes: read `sandbox.state`). A No leaves everything else working.",
  }),
  cliPathGet: defineMethod({
    name: "cli.path.get", owner: "A", roles: ["app", "cli"],
    params: z.object({}),
    result: CliPathState,
    doc: "\"Use moss in the terminal\": whether `<home>/bin/moss` links to this home's engine and a new terminal finds it on its PATH, read from the shell startup files (Windows: the user's `Path`). Writes nothing.",
  }),
  cliPathSet: defineMethod({
    name: "cli.path.set", owner: "A", roles: ["app"], userOnly: true, windowOnly: true, noSessions: true,
    chat: { action: "cli.path.set" },
    params: z.object({ on: z.boolean() }),
    result: CliPathState,
    doc: "The person's switch: on links `<home>/bin/moss` to the engine and adds one marked line to their shell's startup file (Windows: `<home>\\bin` on the user's `Path`, no admin); off removes exactly that line and the link. Only new terminal windows see it.",
  }),
  sessionCompact: defineMethod({
    name: "session.compact", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.noControl,
    params: SessionParams, result: Ok,
    doc: "Compacts now: the conversation becomes a summary and the prompt's harness blocks are rebuilt (a cache miss). A conversation inside the compaction's retention window is refused as having nothing to compact; an instructions edit doesn't need it, since it reaches the next turn (§5.6).",
  }),
  botHome: defineMethod({
    name: "bot.home", owner: "D", roles: ["app"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({ bot: BotId, path: utf16(1024, 0) }),
    result: z.union([z.object({ entries: z.array(z.object({ name: z.string(), folder: z.boolean() })) }), z.object({ text: z.string() })]),
    doc: "List one folder or read one text file in the local bot's home. An empty path lists the root.",
  }),
  botFile: defineMethod({
    name: "bot.file", owner: "D", roles: ["app"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({
      bot: BotId,
      /** A file a reply listed, by its event's `seq` and its entry's `n`, one in the bot's own folder, by its path there (`reveal` shows the folder itself, and any in it), or one of the library, by its id in `library.list`. */
      file: z.union([z.object({ seq: z.number().int().nonnegative(), n: z.number().int().min(1).max(20) }), z.object({ path: utf16(1024) }), z.object({ library: utf16(700, 1) })]),
      /** `place`: where it is here (one on another environment is got from there first); `near`: the same, only when no other environment has to be asked;
       *  `open` and `reveal`: in its usual app, or in its folder. */
      action: z.enum(["place", "near", "open", "reveal"]),
    }),
    result: z.object({ /** For `place` and `near`: the file on this environment's disk. */ path: utf16(4096, 1).optional(), /** Why not, a sentence for the person. */ why: utf16(500, 1).optional() }),
    doc: "A file MOSS's own window shows, for its main process: attached to a message, dragged out of the window, opened or shown in its folder. The same files and the same read rules as `bot.home` and `session.replyFileOpen`.",
  }),
  memoryList: defineMethod({
    name: "memory.list", owner: "D", roles: ["app", "cli", "remote", "layer"], capability: "memory.read",
    params: z.object({ bot: BotId }), result: z.object({ entries: z.array(MemoryEntry) }),
    doc: "A bot's memory files: `MEMORY.md` and the files it links to (§6.5).",
  }),
  memoryRead: defineMethod({
    name: "memory.read", owner: "D", roles: ["app", "cli", "remote", "layer"], capability: "memory.read",
    params: z.object({ bot: BotId, path: utf16(1024, 1) }), result: z.object({ text: z.string() }),
    doc: "One memory file.",
  }),
  routineList: defineMethod({
    name: "routine.list", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "routines.read",
    params: z.object({ bot: BotId.optional() }), result: z.object({ routines: z.array(RoutineView), /** The person's other environments that couldn't be asked now: their routines are not in the list. */ away: z.array(ComputerName).max(64).optional() }),
    doc: "The routines of every environment of the person's, each asked where it runs (§6.4, one door).",
  }),
  routineStarts: defineMethod({
    name: "routine.starts", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "routines.read", chat: "reads",
    params: z.object({ bot: BotId }), result: z.object({ /** The environment that was asked: the one the bot runs on. */ computer: ComputerName, starts: z.array(RoutineStart).max(64) }),
    doc: "What can start a routine of the bot beside a time, on the environment that runs it: each trigger with its fields and words from its plugin's manifest, and which service has to be connected first. Read only; `routine.create` and `routine.edit` check a trigger themselves. An environment from before 2026-12-28 doesn't know the call: a time is all there is there.",
  }),
  routineRuns: defineMethod({
    name: "routine.runs", owner: "D", roles: ["app", "cli", "remote", "layer"], capability: "routines.read",
    params: z.object({ id: utf16(128, 1), cursor: Cursor.optional(), limit: z.number().int().min(1).max(200).optional() }),
    result: z.object({ runs: z.array(RoutineRunView), next: Cursor.optional() }),
    doc: "A routine's runs, newest first.",
  }),
  routineRunNow: defineMethod({
    name: "routine.runNow", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "routine.runNow" },
    params: z.object({ id: utf16(128, 1) }), result: z.object({ session: SessionId }),
    doc: "Runs a routine now, in a side thread on its computer: the person's own app, terminal or paired phone.",
  }),
  routineGet: defineMethod({
    name: "routine.get", owner: "D", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({ bot: BotId, id: utf16(128, 1) }),
    result: z.object({ routine: RoutineView, instructions: z.string(), /** Where a plugin's trigger alone starts it and that plugin is on. Absent on an environment from before 2026-12-28. */ trigger: RoutineTriggerForm.optional(),
      /** Where a call of its own web address starts it: the address, once the service calls come through has given one. Shown to the person alone, never logged; a call needs the routine's key too, which isn't here (`routine.webhookKey`). */
      webhook: z.object({ url: utf16(4096, 1).optional(), /** Its key was given once already: another one takes its place. */ keyGiven: z.literal(true).optional() }).optional() }),
    doc: "One routine of the bot on this computer with its instructions and what starts it, read from its file as it is now, for the person's edit (`routine.edit`), so an edit never writes over text the person couldn't see. The person's window and their paired phone only.",
  }),
  routineRemove: defineMethod({
    name: "routine.remove", owner: "D", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { action: "routine.remove" },
    params: z.object({ bot: BotId, id: utf16(128, 1) }), result: z.object({}),
    doc: "Takes a routine of the bot away for good, its file and its list of runs; the runs' own sessions stay. The person's window and their paired phone only, each after asking them once more.",
  }),
  routineCreate: defineMethod({
    name: "routine.create", owner: "D", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { not: "A bot asked for a routine makes it with its own CreateRoutine." },
    params: z.object({
      bot: BotId,
      name: utf16(200, 1),
      /** As `routine.edit`'s: `every <N><s|m|h|d>`, a 5-field cron, or `in <N><s|m|h|d>` or `at <YYYY-MM-DD HH:MM>` for once. */
      schedule: utf16(200, 1).optional(),
      /** In place of a schedule, exactly one of the two: one of `routine.starts`, with the fields the person filled in. The plugin is asked first whether it can work, and its why is the
       *  refusal's. An environment from before 2026-12-28 takes a schedule alone. */
      trigger: z.object({ type: utf16(64, 1), fields: z.record(utf16(64, 1), utf16(4096)) }).strict().optional(),
      /** What it does, the file's body. */
      instructions: utf16(60_000, 1),
      /** Absent (an app from before 2026-12-27): `fork`, as every routine made by hand was. */
      thread: z.enum(ROUTINE_THREADS).optional(),
    }),
    result: z.object({ routine: RoutineView }),
    doc: "The person makes a routine for one of their bots by hand: the environment that runs the bots writes its file under the Routine tool's rules (§7), and it is theirs, not the bot's idea. It has one start, a schedule or a trigger (`routine.starts`). A schedule that doesn't read, a trigger that isn't offered or can't work and a name another routine of the bot has are refused. The person's window and their paired phone only.",
  }),
  routineEdit: defineMethod({
    name: "routine.edit", owner: "D", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { action: "routine.edit" },
    params: z.object({
      /** The bot whose routine it is: a routine of another bot is not found through it. */
      bot: BotId,
      id: utf16(128, 1),
      patch: z.object({
        name: utf16(200, 1).optional(),
        /** Replaces its schedule trigger (`every <N><s|m|h|d>`, a 5-field cron, or `in <N><s|m|h|d>` or `at <YYYY-MM-DD HH:MM>` for once); its other triggers stay. */
        schedule: utf16(200, 1).optional(),
        /** Other values for the fields of the plugin's trigger it has (`routine.get`'s `trigger`): an empty one takes the field out, one not named stays. The
         *  plugin is asked first whether that can work, and its why is the refusal's. */
        trigger: z.object({ type: utf16(64, 1), fields: z.record(utf16(64, 1), utf16(4096)) }).strict().optional(),
        /** The instructions, the file's body. */
        instructions: utf16(60_000, 1).optional(),
        /** `paused: true` in its file, or taken out (resume). */
        paused: z.boolean().optional(),
        /** Passed over: a routine runs on its bot's own model and effort. An app from before 2026-12-27 still sends them, and isn't refused for it. */
        model: utf16(256, 1).nullable().optional(),
        effort: utf16(128, 1).nullable().optional(),
        thread: z.enum(ROUTINE_THREADS).optional(),
        /** Passed over as well: a run with no internet is skipped, and the bot is told once there is a connection. */
        offline: z.enum(["wait", "local", "skip"]).nullable().optional(),
      }).strict(),
    }),
    result: z.object({ routine: RoutineView }),
    doc: "The user changes a routine on this computer: the core rewrites that routine's own file (§7, the file stays the truth) under the Routine tool's rules: a schedule that doesn't read is refused, its id and webhook key stay where they are, a new name renames its file in the bot's own folder and can't take another routine's name, and a raised level waits for its OK again. The person's window and their paired phone only.",
  }),
  routineWebhookKey: defineMethod({
    name: "routine.webhookKey", owner: "D", roles: ["app", "cli"], userOnly: true,
    chat: NOT_A_SETTING.noControl,
    params: z.object({ id: utf16(128, 1), rotate: z.boolean().optional() }),
    result: z.object({ url: utf16(4096, 1), key: utf16(256, 1) }),
    doc: "A webhook routine's URL and key, for the user to paste into the service that calls it (§7). The key is shown once; after that only a new one (`rotate`), which replaces it, is shown. Never to a bot, a plugin or a remote client.",
  }),
  archiveList: defineMethod({
    name: "archive.list", owner: "D", roles: ["app", "cli", "remote"],
    params: z.object({
      query: utf16(1000).optional(),
      /** The last page's `cursor`, for the next page (opaque: it names the last session shown, by its `updatedAt` and
       *  its id, so sessions that share an `updatedAt` are never skipped or shown twice). */
      cursor: Cursor.optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    result: z.object({ sessions: z.array(ArchivedSessionView).max(200), more: z.boolean(), cursor: Cursor.optional() }),
    doc: "The previous app's sessions, newest first, for the archive view (§14.1).",
  }),
  archiveHistory: defineMethod({
    name: "archive.history", owner: "D", roles: ["app", "cli", "remote"],
    params: z.object({ id: utf16(128, 1), cursor: Cursor.optional(), limit: z.number().int().min(1).max(500).optional() }),
    result: z.object({
      /** The previous app's `SessionEvent`s as it stored them, oldest first: read with the inherited schema,
       *  skipping what a client doesn't know. */
      events: z.array(z.unknown()).max(500),
      cursor: Cursor.optional(),
    }),
    doc: "A previous-app session's transcript, read-only; it never becomes a bot's history.",
  }),
  sessionClosePrivate: defineMethod({
    name: "session.closePrivate", owner: "D", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    roleParams: { remote: z.strictObject({ id: SessionId }) },
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId.optional() }).strict(), result: Ok,
    doc: "Closes a private chat (`SessionView.private`), which deletes it for good: the conversation, its folder and the files sent into it. Never any other session. Without `id`: every one, as MOSS Code starts or quits.",
  }),
  sessionDelete: defineMethod({
    /** The person only (the deletion lane, item 3; the standing rule: sessions are deleted only by the person): from an
     *  app the engine raises its sealed card naming what goes, and deletes on its yes alone; in their own terminal
     *  `confirm: true` is the CLI's typed confirmation. A paired phone asks first and may delete only a listed coding
     *  session or a side chat of one. The desktop's separate rule for deleting a bot's conversation is unchanged. */
    name: "session.delete", owner: "D", roles: ["app", "cli", "remote"], userOnly: true, change: "sensitive",
    chat: { action: "session.delete" },
    params: z.object({ id: SessionId, confirm: z.literal(true).optional() }),
    roleParams: { remote: z.strictObject({ id: SessionId, confirm: z.literal(true) }) },
    result: DeletionResult,
    doc: "Deletes a session with its transcript, side chats, versions, staged and received files, outputs, agent transcripts, runtime state and logs. The person confirms on the paired phone before deleting one listed coding session or a side chat of one. A bot's conversation requires the desktop or CLI. Each deletion emits session_removed.",
  }),
} as const;

// -------------------------------------------------------------------------------------------------
// Events
// -------------------------------------------------------------------------------------------------

export const BotChangedEvent = coreEvent("bot_changed", { bot: BotView });
export const BotRemovedEvent = coreEvent("bot_removed", { id: BotId });
export const BotsPausedEvent = coreEvent("bots_paused", { paused: z.boolean() });
export const SessionChangedEvent = coreEvent("session_changed", { session: SessionView });
export const SessionRemovedEvent = coreEvent("session_removed", { id: SessionId });
export const RoutinesChangedEvent = coreEvent("routines_changed", { bot: BotId.optional() });

/** The envelope of MOSS's session events: the inherited one (`seq`, `sessionId`, `ts`, `late`), plus the lease epoch
 *  every log event carries once lane H's lease exists (§6.4 "Events carry their lease epoch"). `late`: the event
 *  reached this log after events that happened later (an earlier lease's, or another computer's set aside after a
 *  fork, §8.5); a client shows it apart, as history. */
function sessionEvent<T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
  return z.object({
    type: z.literal(type), seq: z.number().int().nonnegative(), sessionId: SessionId, ts: Timestamp,
    epoch: z.number().int().nonnegative().optional(), late: z.literal(true).optional(), ...shape,
  });
}

/** What the engine did with a message when it reached the session (lead L10, M6): `turn`, it started a turn; `interrupted`, the
 *  person's message stopped the running step and starts the next one; `folded`, it joined the running turn (the model reads it
 *  after its next tool call); `queued`, it waits for the next turn, which it starts; `note`, it waits for the next turn and
 *  starts none itself (a note, or a routine's result in a bot's conversation). Set on the event a message is first shown as
 *  (`user_message` and each event below that a message becomes); absent on a log written before it was. A later change is a
 *  `message_delivery`. */
export const MessageDisposition = z.enum(["turn", "interrupted", "folded", "queued", "note"]);
export type MessageDisposition = z.infer<typeof MessageDisposition>;
const delivered = { disposition: MessageDisposition.optional() };

/** The longest list of messages one `message_delivery` names. */
export const MESSAGE_DELIVERY_MAX = 1_000;
/** A message's seq, as its first event carries it. */
const MessageSeq = z.number().int().nonnegative();

/** A change to how messages already shown stand (lead L10, M6), naming each by the seq of the event it was first shown as (a
 *  message put back in line keeps that seq). `taken`: the model has them now (the request that
 *  holds them has gone out to its provider, or to the model on that computer, in a turn whose start said `tellsSent`; or a turn that was running took them
 *  after its end was recorded); `waiting`: put back in line (the turn they were handed to ended before the model read them), they wait
 *  for the next turn; `not_delivered`: dropped from the line (the session's turn failed, or it was stopped, or it was a note
 *  for an agent that takes no notes while it works: one sent during a turn, or held for a turn that then started without it), and `why`
 *  says why; the sender of each, when another session sent it, is told so in its own conversation ("Not delivered"). A message
 *  a turn starts with is named by that turn's `turn_started` (`messages`), not here. */
export const MessageDeliveryEvent = sessionEvent("message_delivery", {
  messages: z.array(MessageSeq).min(1).max(MESSAGE_DELIVERY_MAX),
  state: z.enum(["taken", "waiting", "not_delivered"]),
  why: utf16(500).optional(),
  /** With `not_delivered`: the person took their waiting message back (`session.takeBack`), or a bot one it had sent, so it leaves the conversation. */
  takenBack: z.literal(true).optional(),
  /** With `takenBack`, of a bot's message: which one. It is the first of `messages`; the others are the files it was sent with. */
  message: MessageId.optional(),
});
/** The `why` of a `message_delivery` `not_delivered` on the person's own message that their Stop kept from running (lead L10,
 *  M18): it was still waiting in line, or it started the stopped turn and the model never took it. A client may show it as
 *  "Not run"; one that prefixes "Not delivered: " still reads plainly. */
export const STOPPED_BEFORE_RUN_WHY = "you pressed Stop before this ran";
/** The field `turn_started` gains (lead L10, M6): the messages the turn starts with, by the seq of the event each was first
 *  shown as: the one that started it, then the notes that waited for it. Absent on a log written before it was (the turn then
 *  started with the oldest message waiting). `tellsSent`: the start says only that they no longer wait; a `message_delivery` `taken` says when the model has
 *  them, and none comes for a request that never went out. Without it (an older log or environment, an agent that can't tell) the start means both. */
export const TurnStartedStamp = z.object({ messages: z.array(MessageSeq).min(1).max(MESSAGE_DELIVERY_MAX).optional(), tellsSent: z.literal(true).optional() });

/** A coding agent a bot started, in the bot's conversation at the moment it is up: its session, which agent and where. A client draws the
 *  session's card from it, whether or not the bot points to it; how the session stands now is its own (`session.list`). A start that
 *  failed, or was refused, leaves none. */
export const AgentOpenedEvent = sessionEvent("agent_opened", {
  agent: SessionId, backend: utf16(128), computer: ComputerName, title: utf16(200).optional(),
});

/** An engine before `agent_opened` wrote this where a bot's agent start was refused before any agent started: the backend as the call
 *  named it, and MOSS's own refusal. No longer written, and none is sent from an older log: the bot knows of it. */
export const AgentStartRefusedEvent = sessionEvent("agent_start_refused", { backend: utf16(128), reason: utf16(4_000) });

/** The files one `send_file` call showed the person, at the call's place in the conversation, mid-turn too.
 *  `caption` is the call's one short line, when it gave one; `threadId` is the thread the call ran on. Only
 *  files that passed the session's checks become entries: a refused or missing path is answered to the model
 *  in the tool's own result text and carried nowhere. This event exists only when at least one file went. */
export const ReplyFilesEvent = sessionEvent("reply_files", {
  threadId: z.string().min(1),
  files: z.array(ReplyFile).min(1).max(REPLY_FILE_SEND_TOOL_MAX),
  caption: utf16(500).optional(),
});

/** A session an agent proposed to the person, at the place it did (`Sessions`, do propose), and later what became of it, under the same
 *  `proposal`. `open`: the task whole, and what it would start with; the person starts it or sets it aside (`session.answerProposal`).
 *  `started`: `session` is the one it became. Durable, so it stands in the conversation on every environment and phone. */
export const SESSION_PROPOSAL_EVENT = "session_proposal";
export const SessionProposalEvent = sessionEvent(SESSION_PROPOSAL_EVENT, {
  threadId: z.string().min(1),
  proposal: utf16(64, 1),
  state: z.enum(["open", "started", "dismissed"]),
  title: utf16(120, 1),
  task: utf16(20_000, 1).optional(),
  backend: utf16(128, 1).optional(),
  /** The folder it works in, in the tree. */
  root: TreePath.optional(),
  model: utf16(200, 1).optional(),
  effort: utf16(32, 1).optional(),
  /** In a git worktree of its own, made at the start. */
  worktree: z.literal(true).optional(),
  /** It would begin with the whole conversation of this session, as it is at the start; without it, with the task alone. */
  conversation: z.literal(true).optional(),
  session: SessionId.optional(),
});

/** A small preview of one picture of a code session, or of one the person sent a bot (longest side 480, base64 JPEG), made by the engine after the picture was shown:
 *  one the person sent with a message (`message`, the `seq` that message is shown under, and `n`, its `[Image #n]`), or one an agent
 *  read (`callId`, its call). Kept with the session's record, so it still shows when the file is gone. It comes after what it belongs
 *  to, never before, and nothing waits for it. Sent to the person's own app and to plugins that read conversations, not to a phone. */
export const PicturePreviewEvent = sessionEvent("picture_preview", {
  threadId: z.string().min(1),
  message: MessageSeq.optional(),
  callId: utf16(256, 1).optional(),
  n: z.number().int().positive(),
  name: utf16(255, 1),
  preview: utf16(PICTURE_PREVIEW_B64_MAX_LENGTH, 1),
});

/** What a message between sessions is about, in its sender's few words: the one line its row shows, never the receiver's model's. */
const summary = { summary: utf16(SEND_SUMMARY_MAX, 1).optional() };
/** Another bot's `SendMessage`, folded into this conversation (§6.4). */
export const BotMessageEvent = sessionEvent("bot_message", { from: BotId, fromSession: SessionId, text: utf16(1_000_000), ...summary, ...delivered });
/** Another session's `SendMessage` to this one, where neither is a bot's (§9.5: a session the person drives messaging
 *  another of the person's code sessions): the sending session and the words. A message between a bot's sessions stays
 *  `bot_message` / `agent_message`. */
export const SessionMessageEvent = sessionEvent("session_message", { fromSession: SessionId, text: utf16(1_000_000), ...summary, ...delivered });
/** A background agent's `SendMessage` to its bot while it works (§9.3). Shown as `agent-report` (§5.5). */
export const AgentMessageEvent = sessionEvent("agent_message", { agent: SessionId, text: utf16(1_000_000), ...summary, ...delivered });
/** A background agent finished: the task notification, with the final text unchanged (spike S5 §8). */
export const AgentFinishedEvent = sessionEvent("agent_finished", {
  agent: SessionId,
  backend: utf16(128),
  stopReason: z.enum(["end_turn", "refusal", "cancelled", "stopped", "stalled", "sign-in", "crashed", "error"]),
  text: utf16(1_000_000),
  /** Its full transcript in the tree (`bots/<bot>/agents/…`). */
  transcript: TreePath,
  usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).optional(),
  /** How long the turn it reports took, in ms; absent where that isn't known (an agent of another environment, an older MOSS). */
  tookMs: z.number().int().nonnegative().optional(),
  ...delivered,
});
/** A routine run's short result as it was: sent only by MOSS from before 2026-12-27, where its bot could not write it up. Now the report waits for the bot's next
 *  turn, and nobody is shown it. */
export const RoutineResultEvent = sessionEvent("routine_result", {
  routine: utf16(128), name: utf16(200), sideThread: SessionId, text: utf16(100_000),
  /** The run didn't finish well: an error, a timeout, a refusal, or it was stopped or cut off (lane G's notifier shows
   *  only these when the user asks for routine failures). */
  failed: z.boolean(),
  ...delivered,
});
/** A routine run's report given to its bot as a notification (§7): the bot takes a turn on it and tells the person
 *  in its own words, so clients do not draw this; it stays in the bot's context and the session's log. Older clients
 *  that don't know the type don't draw it either. `at` is when the run ended. */
export const RoutineNotificationEvent = sessionEvent("routine_notification", {
  routine: utf16(128), name: utf16(200), sideThread: SessionId, text: utf16(100_000),
  failed: z.boolean(),
  at: Timestamp.optional(),
  ...delivered,
});
/** How a bot's command that waited for the person stands (lead L10, M16): `allowed` (a command outside the sandbox the
 *  person allowed; the bot runs it again itself), `declined`, `running` (the person allowed it and MOSS runs it in the
 *  background), `finished` (it exited, with `exitCode`), `stopped` (`stoppedBy`: the bot's TaskStop, or the bots paused),
 *  `timed-out`, `cut-off` (MOSS stopped while it ran), `not-run` (the person allowed it but it didn't start, `reason`
 *  says why) and `lapsed` (an allowed command outside the sandbox not run again in time). */
export const COMMAND_APPROVAL_OUTCOMES = ["allowed", "declined", "running", "finished", "stopped", "timed-out", "cut-off", "not-run", "lapsed"] as const;
export const CommandApprovalOutcome = z.enum(COMMAND_APPROVAL_OUTCOMES);
export type CommandApprovalOutcome = z.infer<typeof CommandApprovalOutcome>;
/** A "Command approval" note's structured outcome (`NoteEvent.approval`), written by the core alone, so the window draws it
 *  without reading the note's words. `command`: the command's first line, at most 200 characters. */
export const CommandApprovalNote = z.object({
  callId: utf16(128, 1),
  tool: z.enum(["Bash", "PowerShell"]),
  command: utf16(200),
  outcome: CommandApprovalOutcome,
  exitCode: z.number().int().optional(),
  stoppedBy: z.enum(["bot", "pause"]).optional(),
  /** Why an allowed command didn't run (`not-run`), in MOSS's own words. */
  reason: utf16(300).optional(),
});
export type CommandApprovalNote = z.infer<typeof CommandApprovalNote>;

/** A labelled note: a plugin's (`conversation.post`), a `turn.start` hook's, or the core's (servers added between
 *  compactions, §6.1; a bot's command that waited for the person, with `approval`). */
export const NoteEvent = sessionEvent("note", {
  from: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("plugin"), pluginId: AnyPluginId }),
    z.object({ kind: z.literal("hook"), pluginId: AnyPluginId, hook: utf16(128) }),
    z.object({ kind: z.literal("core") }),
  ]),
  label: utf16(120),
  text: utf16(100_000),
  /** The words by their key, where they are MOSS's own to the person. */
  told: Told.optional(),
  /** The core's "Command approval" note only: how the command stands. */
  approval: CommandApprovalNote.optional(),
  /** A Code background task's final report, shown inside the corresponding exit row. */
  taskId: utf16(256, 1).optional(),
  ...delivered,
});
/** A message a plugin sends a bot: its `conversation.send` (with `conversation.post`), or an MCP Apps page's
 *  `ui/message`, which is never the user's, whatever key press or click came with it (§5.5). The turn it starts is the
 *  plugin's; shown with the plugin's name (`from.kind: "plugin"`). */
export const PluginMessageEvent = sessionEvent("plugin_message", {
  /** `sender`: who wrote it, where the plugin hands over a message from outside. The plugin's own word. */
  from: z.object({ kind: z.literal("plugin"), pluginId: AnyPluginId, sender: utf16(120, 1).optional() }),
  text: utf16(1_000_000),
  /** An MCP Apps page's message: the tool call whose page sent it. */
  app: z.object({ callId: utf16(128, 1) }).optional(),
  ...delivered,
});
/** What a bot is doing right now, in plain words, while its turn runs: the line a client writes out in the conversation until
 *  the answer comes. `null`: the bot has answered, and there is no line until the next step. Live only: never in a log or a
 *  page of one, sent to the person's own app and devices that follow a bot's conversation, with the current step when they
 *  start to. `text` is a file's name or a site's host at most, never a path, a command or a query (`status-line.ts`). A
 *  client that hears none (an older engine) shows its own words. For a code session only that the model MOSS runs itself is
 *  being loaded, and `null` when it is there. */
export const TurnStepEvent = sessionEvent("turn_step", { text: utf16(80, 1).nullable(), /** The same words by their key; a title the model gave its own work has none. */ told: Told.optional() });
/** The next whole bubbles of the answer a bot is writing: it comes like messages from a person, each when it is whole. `text` is
 *  the answer's own Markdown and follows what came before it; with `first` it begins the answer (again, with all there is, to a
 *  client that starts to follow in the middle). Live only, sent as `turn_step` is; the answer itself (`assistant_message`)
 *  begins with the same words and takes its place. A client that hears none shows the answer when it is complete. */
export const ReplyBubbleEvent = sessionEvent("reply_bubble", { text: utf16(1_000_000, 1), first: z.boolean(), /** With `first`: the message being written answers this one, in this thread. */ replyTo: MessageReply.optional() });
/** On a message the person said aloud in a talk (`talk.open`): a machine wrote it down, so a word may be misheard. `cut`: with it they talked over the answer
 *  before. `heard` is how much of that answer had sounded and `unheard` what hadn't, as far as the voice can tell; neither: it can't.
 *  `through`: a voice model talks with the person and hands work over: `asks` is what it wants done, in its own words, and `said` what it said to them just before. */
export const SpokenWords = z.object({
  cut: z.object({ heard: utf16(2_000).optional(), unheard: utf16(2_000).optional() }).optional(),
  through: z.object({ asks: utf16(2_000), said: utf16(2_000).optional() }).optional(),
});
export type SpokenWords = z.infer<typeof SpokenWords>;

/** The fields the user's `user_message` gains (§6.4): the device it came from and its send time on the shared
 *  clock. A message stamped before output the model already produced sits after that output, showing its time. */
export const UserMessageStamp = z.object({ device: DeviceId, sentAt: Timestamp, spoken: SpokenWords.optional(), ...delivered });

/** A reaction to a message of a bot's conversation, the person's or the bot's own; `emoji: null`: taken back. A client that doesn't know the type skips it. */
export const MessageReactionEvent = sessionEvent("message_reaction", MESSAGE_REACTION_SHAPE);
/** A bot corrected a message of its own: its words as they are now. One it took back is a `message_delivery` with `takenBack`, as a message the person takes
 *  back is: it leaves the conversation, and a page has a `message_gone` in its place. An open conversation changes with the event itself. */
export const MessageChangedEvent = sessionEvent("message_changed", MESSAGE_CHANGED_SHAPE);
/** In a page only, where a message stood that a bot took back. A client that doesn't know the type skips it, as if there had been none. */
export const MessageGoneEvent = sessionEvent("message_gone", MESSAGE_GONE_SHAPE);

export const SetupChangedEvent = coreEvent("setup_changed", { setup: SetupState });

export const MossSessionEvent = z.discriminatedUnion("type", [
  BotMessageEvent, AgentMessageEvent, AgentFinishedEvent, RoutineResultEvent, RoutineNotificationEvent, NoteEvent, PluginMessageEvent, SessionMessageEvent,
  MessageDeliveryEvent, AgentOpenedEvent, AgentStartRefusedEvent, ReplyFilesEvent, SessionProposalEvent, PicturePreviewEvent, TurnStepEvent, ReplyBubbleEvent,
  MessageReactionEvent, MessageChangedEvent, MessageGoneEvent,
]);
export type MossSessionEvent = z.infer<typeof MossSessionEvent>;

const READERS = ["app", "cli", "remote", "web", "layer"] as const;

export const SESSIONS_EVENTS = {
  ...TALK_EVENTS,
  setupChanged: defineEvent({
    type: "setup_changed", owner: "A", roles: ["app", "cli"], schema: SetupChangedEvent,
    fixture: { type: "setup_changed", ts: 1781270000000, setup: { ready: true, missing: [], providers: ["anthropic"], default: { model: "anthropic/claude-opus-5-5", source: "chosen", effort: "medium" }, dismissed: false } },
    doc: "What the home's setup needs changed: a provider was added or removed, or the default model or the guide's dismissal changed.",
  }),
  botChanged: defineEvent({
    type: "bot_changed", owner: "D", roles: READERS, capability: "bots.read", schema: BotChangedEvent,
    fixture: {
      type: "bot_changed", ts: 1781270000000,
      bot: { id: "alpha", name: "Alpha", model: "fireworks/kimi-k3", effort: "medium", userLayer: ["model"], state: "idle", computer: "Studio", mainSession: "s_alpha" },
    },
    doc: "A bot's settings or state changed.",
  }),
  botRemoved: defineEvent({
    type: "bot_removed", owner: "D", roles: READERS, capability: "bots.read", schema: BotRemovedEvent,
    fixture: { type: "bot_removed", ts: 1781270000000, id: "pack/luna" },
    doc: "A bot's plugin was removed; its memory and transcript stay under its id (§6.1).",
  }),
  botsPaused: defineEvent({
    type: "bots_paused", owner: "D", roles: READERS, capability: "bots.read", schema: BotsPausedEvent,
    fixture: { type: "bots_paused", ts: 1781270000000, paused: true },
    doc: "The pause switch moved.",
  }),
  sessionChanged: defineEvent({
    type: "session_changed", owner: "D", roles: READERS, capability: "conversation.*", schema: SessionChangedEvent,
    fixture: {
      type: "session_changed", ts: 1781270000000,
      session: { id: "s_agent_1", kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Desktop1", status: "prompting", startedAt: 1781269990000, updatedAt: 1781270000000, backend: "claude-code", root: "home/Desktop1/project1" },
    },
    doc: "A session started, changed state or ended.",
  }),
  sessionRemoved: defineEvent({
    type: "session_removed", owner: "D", roles: READERS, capability: "conversation.*", schema: SessionRemovedEvent,
    fixture: { type: "session_removed", ts: 1781270000000, id: "s_code_1" },
    doc: "The person deleted a session (`session.delete`): it is gone from this computer; a list drops it.",
  }),
  sessionLink: defineEvent({
    type: "session_link", owner: "CG", roles: READERS, capability: "conversation.*", transient: true, schema: SessionLinkEvent,
    fixture: { type: "session_link", ts: 1781270000000, from: { end: "session", session: "s_code_1", kind: "coding" }, to: { session: "s_code_2", kind: "coding" }, link: "message" },
    doc: "A message crossed from one session (or the person) to another: who, to whom, its kind and when, never its words; a plugin hears it only when it may read both sessions' kinds.",
  }),
  routinesChanged: defineEvent({
    type: "routines_changed", owner: "D", roles: READERS, capability: "routines.read", schema: RoutinesChangedEvent,
    fixture: { type: "routines_changed", ts: 1781270000000, bot: "alpha" },
    doc: "The routine list changed; clients re-read `routine.list`.",
  }),
  botMessage: defineEvent({
    type: "bot_message", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: BotMessageEvent,
    fixture: { type: "bot_message", seq: 12, sessionId: "s_alpha", ts: 1781270000000, epoch: 3, from: "pack/luna", fromSession: "s_luna", text: "The deploy finished.", disposition: "folded" },
    doc: "Another bot's message, folded in.",
  }),
  agentMessage: defineEvent({
    type: "agent_message", owner: "K", roles: READERS, capability: "conversation.read", scope: "session", schema: AgentMessageEvent,
    fixture: { type: "agent_message", seq: 13, sessionId: "s_alpha", ts: 1781270001000, agent: "s_agent_1", text: "Tests pass; opening the PR next." },
    doc: "A background agent's message to its bot.",
  }),
  agentFinished: defineEvent({
    type: "agent_finished", owner: "K", roles: READERS, capability: "conversation.read", scope: "session", schema: AgentFinishedEvent,
    fixture: {
      type: "agent_finished", seq: 14, sessionId: "s_alpha", ts: 1781270002000, agent: "s_agent_1", backend: "claude-code",
      stopReason: "end_turn", text: "Fixed the login bug; PR #12.", transcript: "bots/alpha/agents/s_agent_1/acp.ndjson",
      usage: { inputTokens: 43467, outputTokens: 318 },
    },
    doc: "A background agent's task notification.",
  }),
  routineResult: defineEvent({
    type: "routine_result", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: RoutineResultEvent,
    fixture: { type: "routine_result", seq: 15, sessionId: "s_alpha", ts: 1781270003000, routine: "r_morning", name: "Morning brief", sideThread: "s_side_9", text: "3 new issues, no failed deploys.", failed: false },
    doc: "A routine run's result as it was, which MOSS from before 2026-12-27 posted where its bot could not write it up. Nothing sends it any more.",
  }),
  routineNotification: defineEvent({
    type: "routine_notification", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: RoutineNotificationEvent,
    fixture: { type: "routine_notification", seq: 21, sessionId: "s_alpha", ts: 1781270003000, routine: "r_morning", name: "Morning brief", sideThread: "s_side_9", text: "3 new issues, no failed deploys.", failed: false, at: 1781270003000 },
    doc: "A routine run's report to its bot, not drawn: the bot decides what to tell the person of it.",
  }),
  note: defineEvent({
    type: "note", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: NoteEvent,
    fixture: { type: "note", seq: 16, sessionId: "s_alpha", ts: 1781270004000, from: { kind: "plugin", pluginId: "weather" }, label: "Forecast", text: "Rain after 4 pm." },
    doc: "A labelled note in the conversation.",
  }),
  sessionMessage: defineEvent({
    type: "session_message", owner: "CM", roles: READERS, capability: "sessions.read", scope: "session", schema: SessionMessageEvent,
    fixture: { type: "session_message", seq: 18, sessionId: "s_code_2", ts: 1781270006000, fromSession: "s_code_1", text: "The API moved to v2; update the client." },
    doc: "Another code session's message, folded in.",
  }),
  pluginMessage: defineEvent({
    type: "plugin_message", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: PluginMessageEvent,
    fixture: { type: "plugin_message", seq: 17, sessionId: "s_alpha", ts: 1781270005000, from: { kind: "plugin", pluginId: "blender" }, text: "Render the next frame.", app: { callId: "call_7" } },
    doc: "A plugin's message to the bot; the turn it starts is the plugin's.",
  }),
  messageDelivery: defineEvent({
    type: "message_delivery", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: MessageDeliveryEvent,
    fixture: { type: "message_delivery", seq: 19, sessionId: "s_alpha", ts: 1781270007000, messages: [12, 15], state: "not_delivered", why: "its turn failed" },
    doc: "Messages already shown changed how they stand: taken by the model, waiting again for the next turn, or not delivered and why.",
  }),
  agentOpened: defineEvent({
    type: "agent_opened", owner: "K", roles: READERS, capability: "conversation.read", scope: "session", schema: AgentOpenedEvent,
    fixture: { type: "agent_opened", seq: 20, sessionId: "s_alpha", ts: 1781270008000, agent: "s_agent_1", backend: "codex", computer: "Studio", title: "Move the settings page" },
    doc: "A coding agent a bot started is up: the session its card in the bot's conversation points to.",
  }),
  agentStartRefused: defineEvent({
    type: "agent_start_refused", owner: "K", roles: READERS, capability: "conversation.read", scope: "session", schema: AgentStartRefusedEvent,
    fixture: { type: "agent_start_refused", seq: 20, sessionId: "s_alpha", ts: 1781270008000, backend: "codex", reason: "The tool was refused: the person declined it." },
    doc: "A bot's agent start that MOSS refused before anything started, and why. Only an older engine sends it.",
  }),
  replyFiles: defineEvent({
    type: "reply_files", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: ReplyFilesEvent,
    fixture: { type: "reply_files", seq: 21, sessionId: "s_alpha", ts: 1781270009000, threadId: "main", caption: "the build", files: [{ n: 1, written: "~/build/app.dmg", treePath: "home/Studio/build/app.dmg", name: "app.dmg", size: 5600000, kind: "file", state: "ok", title: "Version 2", caption: "For both kinds of Mac" }] },
    doc: "The files one `send_file` call showed the person, at the call's place.",
  }),
  sessionProposal: defineEvent({
    type: SESSION_PROPOSAL_EVENT, owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: SessionProposalEvent,
    fixture: { type: "session_proposal", seq: 23, sessionId: "s_code_1", ts: 1781270011000, threadId: "s_code_1", proposal: "p1", state: "open", title: "Tests for the checkout", task: "Write the tests for the checkout.", backend: "moss-code", root: "home/Studio/shop", worktree: true, conversation: true },
    doc: "A session an agent proposed to the person, at its place in the conversation, and what became of it.",
  }),
  picturePreview: defineEvent({
    type: "picture_preview", owner: "D", roles: ["app", "layer"], capability: "conversation.read", scope: "session", schema: PicturePreviewEvent,
    fixture: { type: "picture_preview", seq: 22, sessionId: "s_code_1", ts: 1781270010000, threadId: "main", message: 12, n: 1, name: "cart.png", preview: "/9j/4AAQSkZJRg==" },
    doc: "A small preview of a picture the person sent with a message, or that an agent read.",
  }),
  messageReaction: defineEvent({
    type: "message_reaction", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: MessageReactionEvent,
    fixture: { type: "message_reaction", seq: 24, sessionId: "s_alpha", ts: 1781270012000, message: "m18-k3f9z", of: 18, by: "person", emoji: "\u{1F44D}" },
    doc: "A reaction to a message of a bot's conversation, or one taken back.",
  }),
  messageChanged: defineEvent({
    type: "message_changed", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: MessageChangedEvent,
    fixture: { type: "message_changed", seq: 25, sessionId: "s_alpha", ts: 1781270013000, message: "m18-k3f9z", of: 18, text: "The train leaves at 9:40, not 9:14." },
    doc: "A bot corrected a message it had sent.",
  }),
  messageGone: defineEvent({
    type: "message_gone", owner: "D", roles: READERS, capability: "conversation.read", scope: "session", schema: MessageGoneEvent,
    fixture: { type: "message_gone", seq: 18, sessionId: "s_alpha", ts: 1781270006000, message: "m18-k3f9z", by: "bot" },
    doc: "In a page of a bot's conversation, where a message stood that the bot took back.",
  }),
  turnStep: defineEvent({
    type: "turn_step", owner: "D", roles: ["app", "layer", "remote", "web"], capability: "conversation.read", scope: "session", schema: TurnStepEvent, transient: true,
    fixture: { type: "turn_step", seq: 22, sessionId: "s_alpha", ts: 1781270010000, text: "Listing OpenCode's models" },
    doc: "What a bot is doing right now, in plain words, while its turn runs; null once it answered. For a code session, only that the local model is being loaded.",
  }),
  replyBubble: defineEvent({
    type: "reply_bubble", owner: "D", roles: ["app", "layer", "remote", "web"], capability: "conversation.read", scope: "session", schema: ReplyBubbleEvent, transient: true,
    fixture: { type: "reply_bubble", seq: 23, sessionId: "s_alpha", ts: 1781270011000, first: true, text: "Egg fried rice. It takes ten minutes and one pan.\n\n" },
    doc: "The next whole bubbles of the answer a bot is writing; for a code session, the answer so far, told once to whoever starts to follow in the middle of it.",
  }),
} as const;
