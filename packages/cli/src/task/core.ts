// Tasks other apps hand to MOSS (`moss task`, and the MCP server on top of it): one piece of work for a bot or for a coding
// agent, started, watched and read back over the engine's v1 socket. This module knows nothing of the terminal: it takes a
// `call(method, params)` (a v1 `cli` connection per call, or a fake) and reads results out of `session.history`, so any
// process can pick a task up again from its id alone.
//
// Task ids
//   bot:<seq>:<session>   a message to a bot's main conversation; <seq> is the seq `session.send` answered with, the
//                         place of OUR message in that conversation's log
//   agent:<session>       a coding session `agent.start` opened with the task as its first message
//
// How a bot's reply is matched. The log is ordered by seq. The protocol's `user_message` carries no client message id, so
// our message is the record `session.send` named by seq. Turns are read as turn_started .. turn_completed. The reply to
// us is the first turn that is not shown to be someone else's:
//   * a turn that started after our message answers it (a message the person wrote in between joins the same turn, as it
//     does for the person; a later message of theirs gets a later turn, which is never read);
//   * a turn that started BEFORE our message never answers it: a message sent while a turn runs is queued and taken by the
//     next turn (the host queues every user message that arrives mid-turn), so the running turn's text is somebody
//     else's, whether it ended normally, was interrupted by our arrival, or is still going;
//   * a turn that started after ours and ended `aborted` is `cancelled` (with what it had said), whether the person
//     stopped it or a message of theirs that came in while it ran replaced it; the turn after it answers THEIR message
//     and is never read as ours.
// Only the assistant's text after our seq inside the chosen turn is read, never another turn's. The result is the last
// assistant message of that turn. A turn of the person's before ours, or after the answer, never reaches the result.
//
// A coding agent's result is the first turn of its session (the one the task's prompt began): the last run of
// consecutive assistant text in it (an ACP agent's reply arrives in coalesced chunks).
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { treeRootOf } from "../code-cli";
import { LEVELS, type Level } from "@waifucave/moss-protocol";

export type Call = (method: string, params?: unknown) => Promise<unknown>;

export interface TaskDeps {
  call: Call;
  /** The pause between two reads while waiting. A caller with an event stream (the MCP server) gives one that returns
   *  early when its stream shows the session moved: the wait then follows the events and the poll is only the floor. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  newId?: () => string;
  pollMs?: number;
}

export type TaskState = "running" | "waiting_for_you" | "done" | "failed" | "cancelled";
export const TERMINAL_STATES: readonly TaskState[] = ["done", "failed", "cancelled"];

export interface TaskInfo {
  task: string;
  kind: "bot" | "agent";
  session: string;
  state: TaskState;
  /** The reply, when the task is `done` (or the part of it a `cancelled` one got to say). */
  text?: string;
  /** Why it `failed` or was `cancelled`. */
  reason?: string;
  /** What waits for the person in the session: `moss task` cannot answer a card; the person does, in MOSS or on the phone. */
  waitingFor?: { cards: number; questions: number };
  /** The session's own status, for a person reading it. */
  sessionStatus?: string;
}

export class TaskError extends Error {
  constructor(message: string, readonly code: string = "task") { super(message); }
}

const DEFAULT_POLL_MS = 2000;
/** How long a sent message may take to reach this computer's copy of the bot's conversation before the task is an error. */
export const ARRIVAL_WAIT_MS = 30_000;
const PAGE = 500;
const MAX_PAGES = 40;

// ---------------------------------------------------------------------------------------------------------------
// Ids

export type ParsedTaskId = { kind: "bot"; session: string; seq: number } | { kind: "agent"; session: string } | { kind: "follow"; session: string; seq: number };

export function botTaskId(session: string, seq: number): string { return `bot:${seq}:${session}`; }
export function agentTaskId(session: string): string { return `agent:${session}`; }
/** A later message into a coding session (`send_followup`): read like a bot's, with an agent's chunked replies joined. */
export function followTaskId(session: string, seq: number): string { return `follow:${seq}:${session}`; }

export function parseTaskId(id: string): ParsedTaskId {
  const bot = /^bot:(\d+):([A-Za-z0-9._:-]+)$/.exec(id);
  if (bot) return { kind: "bot", seq: Number(bot[1]), session: bot[2]! };
  const follow = /^follow:(\d+):([A-Za-z0-9._:-]+)$/.exec(id);
  if (follow) return { kind: "follow", seq: Number(follow[1]), session: follow[2]! };
  const agent = /^agent:([A-Za-z0-9._:-]+)$/.exec(id);
  if (agent) return { kind: "agent", session: agent[1]! };
  throw new TaskError(`${id.slice(0, 80)} isn't a task id (they look like bot:<n>:<session>, agent:<session> or follow:<n>:<session>)`, "bad_id");
}

// ---------------------------------------------------------------------------------------------------------------
// Start

interface BotRow { id: string; name: string; mainSession: string; state?: string }

/** A bot by its id, else by its name (any case); more than one bot with that name is refused. */
export function pickBot(bots: readonly BotRow[], wanted: string): BotRow {
  const byId = bots.find((b) => b.id === wanted);
  if (byId) return byId;
  const lower = wanted.trim().toLowerCase();
  const named = bots.filter((b) => b.name.trim().toLowerCase() === lower);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new TaskError(`more than one bot is named ${wanted}: use its id (${named.map((b) => b.id).join(", ")})`, "ambiguous_bot");
  const known = bots.map((b) => b.name).slice(0, 20).join(", ");
  throw new TaskError(`no bot ${wanted}${known ? ` (the bots here: ${known})` : ""}`, "unknown_bot");
}

/** What a message or a prompt may hold (`UserMessageInput.text`, `agent.start`'s `prompt`): the engine refuses a longer one without saying why. */
export const TASK_TEXT_MAX = 1_000_000;
function fits(text: string): void {
  if (text.length > TASK_TEXT_MAX) throw new TaskError(`the text is too long: a task takes ${TASK_TEXT_MAX.toLocaleString("en-US")} characters at most, and this one has ${text.length.toLocaleString("en-US")}. Put it in a file and name the file`, "too_long");
}

export interface StartBotTask {
  bot: string;
  text: string;
  /** Folder-tree paths (`home/<Computer>/…`) the bot is to look at: each becomes a `[File #n]` in the message. */
  files?: readonly string[];
}

export async function startBotTask(deps: TaskDeps, a: StartBotTask): Promise<{ task: string; kind: "bot"; session: string; seq: number; bot: { id: string; name: string } }> {
  if (a.text.trim() === "") throw new TaskError("a task needs words", "empty");
  fits(a.text);
  const listed = (await deps.call("bot.list", {})) as { bots?: BotRow[] };
  const bot = pickBot(listed.bots ?? [], a.bot);
  const files = (a.files ?? []).map((path, i) => ({ n: i + 1, path }));
  let text = a.text;
  for (const f of files) if (!text.includes(`[File #${f.n}]`)) text += `${text.endsWith("\n") ? "" : "\n"}[File #${f.n}]`;
  const clientMessageId = (deps.newId ?? (() => `task-${randomUUID()}`))();
  // The engine answers an asleep bot, a paused one or a refused file with its own error: it reaches the caller as it is.
  const sent = (await deps.call("session.send", { id: bot.mainSession, message: { text, clientMessageId, ...(files.length > 0 ? { files } : {}) } })) as { seq: number };
  return { task: botTaskId(bot.mainSession, sent.seq), kind: "bot", session: bot.mainSession, seq: sent.seq, bot: { id: bot.id, name: bot.name } };
}

export interface StartAgentTask {
  backend: string;
  /** A local shortcut such as send new uses the computer owning its working directory. */
  local?: boolean;
  /** A folder-tree path, or a local folder (the current one when left out); see `treeRootOf`. */
  folder?: string;
  /** The environment to run on; left out (and no `MOSS_COMPUTER`, and a folder that names none): this computer, when it is the only one. */
  computer?: string;
  model?: string;
  effort?: string;
  /** The session's own approval level (`TASK_LEVELS`, the names the composer offers a coding session). `automatic` needs the
   *  person's confirmation, which a task never gives: the task starts at the level it has, and the answer says the level waits. */
  level?: string;
  prompt: string;
  cwd?: string;
  home?: string;
  env?: Record<string, string | undefined>;
  /** A new client message id for the prompt, when it is sent after the level is set. */
  newId?: () => string;
}

/** The levels a coding session takes (`session.setLevel`), strictest first, as the composer offers them. */
export const TASK_LEVELS = LEVELS;
/** The level a command may not set by itself: it needs the person's confirmation in MOSS. */
export const CONFIRMED_LEVEL: Level = "automatic";

/** Whether `name` is one of the levels a coding session takes. */
export function isTaskLevel(name: string): name is Level {
  return (TASK_LEVELS as readonly string[]).includes(name);
}

/** A level name `moss task` doesn't know, in one line with the names it takes. */
export function unknownLevel(name: string): TaskError {
  return new TaskError(`no level ${name.slice(0, 40)} (the levels: ${TASK_LEVELS.join(", ")})`, "unknown_level");
}

/** The environment a task runs on when none is named: this computer, when the home has it alone; with several, their names
 *  in one line. */
async function onlyEnvironment(call: Call, local = false): Promise<string> {
  const listed = (await call("computer.list", {})) as { computers?: { name: string; link?: string }[] };
  const all = listed.computers ?? [];
  const self = all.find(c => c.link === "self");
  if (local && self) return self.name;
  if (all.length === 1) return all[0]!.name;
  if (all.length === 0) throw new TaskError("name the environment to run on with --computer <Name>", "bad_folder");
  const names = all.map((c) => (c.link === "self" ? `${c.name} (this environment)` : c.name)).join(", ");
  throw new TaskError(`name the environment to run on with --computer <Name>: ${names}`, "which_computer");
}

export interface StartedAgentTask {
  task: string; kind: "agent"; session: string; backend: string; root: string;
  /** The level the session was set to. */
  level?: Level;
  /** A level asked for that waits for the person's confirmation in MOSS (`automatic`): the task runs at the level it has. */
  levelWaits?: Level;
}

export async function startAgentTask(deps: TaskDeps, a: StartAgentTask): Promise<StartedAgentTask> {
  if (a.prompt.trim() === "") throw new TaskError("a task needs words", "empty");
  fits(a.prompt);
  if (a.level !== undefined && !isTaskLevel(a.level)) throw unknownLevel(a.level);
  let computer = a.computer ?? (a.env ?? process.env)["MOSS_COMPUTER"];
  // A folder that names its environment (`home/<Name>/…`) says where; anything else runs on this computer when it is the only one.
  if (!computer && !(a.folder !== undefined && /^home\/[^/]+/.test(a.folder))) computer = await onlyEnvironment(deps.call, a.local);
  const root = treeRootOf(a.folder, { cwd: a.cwd ?? process.cwd(), home: a.home ?? homedir(), ...(computer ? { computer } : {}) });
  if (!root.ok) throw new TaskError(root.message, "bad_folder");
  if (a.computer && root.computer && a.computer.toLowerCase() !== root.computer.toLowerCase()) {
    throw new TaskError(`The folder is on ${root.computer}. Choose a folder on ${a.computer}.`, "bad_folder");
  }
  const on = root.computer ?? computer;
  if (!on) throw new TaskError("name the environment to run on with --computer <Name>", "bad_folder");
  const level = a.level as Level | undefined;
  // With a level, the session opens first, takes its level while idle (so it holds from the first turn), then gets the prompt.
  const withLevel = level !== undefined;
  const r = (await deps.call("agent.start", {
    backend: a.backend, computer: on, root: root.root, ...(withLevel ? {} : { prompt: a.prompt }),
    ...(a.model ? { model: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}),
  })) as { session: string };
  const out: StartedAgentTask = { task: agentTaskId(r.session), kind: "agent", session: r.session, backend: a.backend, root: root.root };
  if (!withLevel) return out;
  // Fully automatic needs the person's own confirmation: a command never gives it, so the level waits for them.
  if (level === CONFIRMED_LEVEL) out.levelWaits = level;
  else {
    try {
      await deps.call("session.setLevel", { id: r.session, level });
    } catch (err) {
      throw new TaskError(`${out.task} was opened, but its level wasn't set, so its prompt wasn't sent: ${err instanceof Error ? err.message : String(err)}`, "level_refused");
    }
    out.level = level;
  }
  const clientMessageId = (a.newId ?? (() => `task-${randomUUID()}`))();
  try {
    await deps.call("session.send", { id: r.session, message: { text: a.prompt, clientMessageId } });
  } catch (err) {
    throw new TaskError(`${out.task} was opened, but its prompt wasn't sent: ${err instanceof Error ? err.message : String(err)}`, "not_sent");
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// A change of instructions goes to the same conversation. Keep the old result addressable, and return the id of the new reply.
export async function editTask(deps: TaskDeps, task: string, text: string, level?: string) {
  const { kind, session } = parseTaskId(task);
  if (!text.trim() && level === undefined) throw new TaskError("give new instructions or a level", "empty");
  fits(text);
  let applies: "now" | "at-turn-end" | undefined;
  if (level !== undefined) {
    if (!isTaskLevel(level)) throw unknownLevel(level);
    if (kind === "bot") throw new TaskError("a bot uses its environment's level, set in Settings", "bot_level");
    if (level === CONFIRMED_LEVEL) throw new TaskError("set automatic in the session's level control in MOSS", "confirmation_needed");
    ({ applies } = await deps.call("session.setLevel", { id: session, level }) as { applies: "now" | "at-turn-end" });
  }
  const change = level === undefined ? {} : { level, applies };
  if (!text.trim()) return { task, session, ...change };
  const clientMessageId = (deps.newId ?? (() => `task-${randomUUID()}`))();
  try {
    const { seq } = await deps.call("session.send", { id: session, message: { text, clientMessageId } }) as { seq: number };
    return { task: kind === "bot" ? botTaskId(session, seq) : followTaskId(session, seq), session, ...change };
  } catch (err) {
    if (level === undefined) throw err;
    throw new TaskError(`The level was set to ${level}, but the instructions weren't sent: ${err instanceof Error ? err.message : String(err)}`, "not_sent");
  }
}

// Reading

export type Ev = { type: string; seq: number; text?: unknown; stopReason?: unknown; message?: unknown; [k: string]: unknown };

export interface Turn {
  start: number;
  end?: number;
  stop?: "end_turn" | "aborted" | "error";
  /** The assistant's messages, each with its seq. */
  texts: { seq: number; text: string }[];
  /** The trailing run of assistant text with no tool step between (an ACP agent's chunks). */
  run: { seq: number; text: string }[];
  /** Seqs of user messages (other than ours) that arrived while it ran. */
  users: number[];
  error?: string;
}

/** Events in seq order into turns. A turn whose start fell before the events given starts at -1. */
export function turnsOf(events: readonly Ev[], ourSeq?: number): Turn[] {
  // What a subagent says or does is on its own thread (the runtime's `threadId` is the spawning call's id); the main
  // thread is `main`, or the session's own id on records the host projects.
  const mainThread = (e: Ev) => typeof e.threadId !== "string" || e.threadId === "main" || e.threadId === e.sessionId;
  const turns: Turn[] = [];
  let open: Turn | undefined;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    switch (e.type) {
      case "turn_started":
        open = { start: e.seq, texts: [], run: [], users: [] };
        turns.push(open);
        break;
      case "assistant_message":
        if (open && mainThread(e) && typeof e.text === "string") { const m = { seq: e.seq, text: e.text }; open.texts.push(m); open.run.push(m); }
        break;
      case "tool_call": case "tool_result":
        if (open && mainThread(e)) open.run = [];
        break;
      case "agent_error":
        if (open && mainThread(e) && typeof e.message === "string") open.error = typeof e.detail === "string" ? e.detail : e.message;
        break;
      case "user_message":
        if (open && e.seq !== ourSeq) open.users.push(e.seq);
        break;
      case "turn_completed": {
        if (!open) { open = { start: -1, texts: [], run: [], users: [] }; turns.push(open); }
        open.end = e.seq;
        open.stop = e.stopReason === "aborted" || e.stopReason === "error" ? e.stopReason : "end_turn";
        open = undefined;
        break;
      }
      default:
    }
  }
  return turns;
}

type Verdict = { state: TaskState; text?: string; reason?: string };

const joinRun = (run: readonly { text: string }[]) => run.map((r) => r.text).join("");

/** Whether `t` is the turn that took our message. The seq rule: the first turn that started after our message was logged.
 *  The engine's `turn_started.messages` (the seqs of the messages a turn starts with) names it outright; when the field is
 *  on the wire, this is the one place that changes: `t.messages?.includes(ourSeq)`. */
function takesOurs(t: Turn, ourSeq: number): boolean { return t.start > ourSeq; }

/** The reply to our message at `ourSeq`, per the rules at the top of this file. */
export function botVerdict(events: readonly Ev[], ourSeq: number, o: { joined?: boolean } = {}): Verdict {
  const ours = events.find((e) => e.seq === ourSeq);
  // The seq `session.send` gave is our message's place in this log; if the log says otherwise (another computer's copy
  // numbers its records its own way) nothing is matched, rather than someone else's reply taken.
  // No record at that seq yet: on a computer that doesn't run the bot, `session.send` relays and answers with the runner's
  // seq before the local copy has it. `taskInfo` reads that as "running" for a while.
  if (ours === undefined) throw new TaskError(`the message this task sent (record ${ourSeq}) isn't in this environment's copy of the conversation yet`, "not_here");
  if (ours.type !== "user_message") throw new TaskError(`the record at ${ourSeq} in this conversation isn't the message this task sent, so its reply can't be told from another's`, "not_ours");
  // A message the engine steered into the turn that was running (`disposition: "folded"`, an agent that takes one mid-turn)
  // is answered by that turn, not a later one.
  const folded = ours.disposition === "folded";
  for (const t of turnsOf(events, ourSeq)) {
    if (folded ? !(t.start < ourSeq && (t.end === undefined || t.end > ourSeq)) : !takesOurs(t, ourSeq)) continue;
    const after = t.texts.filter((x) => x.seq > ourSeq);
    // A coding agent's reply arrives in chunks: its last run of text after our seq, joined.
    const last = o.joined ? (after.length > 0 ? joinRun(t.run.filter((x) => x.seq > ourSeq)) || undefined : undefined) : after.at(-1)?.text;
    if (t.end === undefined) return { state: "running" };
    if (t.stop === "aborted" && t.users.length > 0) {
      // The person wrote while it ran and that message stopped it: the next turn answers THEIR message, never read as ours.
      return { state: "cancelled", reason: "a message the person wrote stopped it; the next reply is theirs", ...(last === undefined ? {} : { text: last }) };
    }
    if (t.stop === "error") return { state: "failed", reason: t.error ?? "the turn ended with an error", ...(last === undefined ? {} : { text: last }) };
    if (t.stop === "aborted") return { state: "cancelled", reason: "the turn was stopped", ...(last === undefined ? {} : { text: last }) };
    return { state: "done", text: last ?? "" };
  }
  return { state: "running" };
}

/** The first turn of a coding session. */
export function agentVerdict(events: readonly Ev[]): Verdict {
  const t = turnsOf(events)[0];
  if (!t || t.end === undefined) return { state: "running" };
  const text = joinRun(t.run);
  if (t.stop === "error") return { state: "failed", reason: t.error ?? "the turn ended with an error", ...(text ? { text } : {}) };
  if (t.stop === "aborted") return { state: "cancelled", reason: "the turn was stopped", ...(text ? { text } : {}) };
  return { state: "done", text };
}

interface SessionRow { id: string; status?: string; failure?: string; needsYou?: { cards: number; questions: number } }

async function readHistory(call: Call, session: string, enough: (events: Ev[]) => boolean, maxPages = MAX_PAGES): Promise<Ev[]> {
  let events: Ev[] = [];
  let before: number | undefined;
  for (let page = 0; page < maxPages; page++) {
    const r = (await call("session.history", { id: session, limit: PAGE, ...(before === undefined ? {} : { before }) })) as { events?: Ev[]; hasMore?: boolean };
    const got = r.events ?? [];
    events = [...got, ...events];
    if (!r.hasMore || got.length === 0 || enough(events)) break;
    before = Math.min(...got.map((e) => e.seq));
  }
  return events;
}

/** Reached our seq, and past it a turn marker from before (to know what ran when our message arrived). */
const reachedBefore = (seq: number) => (events: Ev[]) =>
  events.some((e) => e.seq < seq && (e.type === "turn_started" || e.type === "turn_completed"));

/** One waiter's clock for a message not yet in the local copy: the first time it was found missing. */
export interface ArrivalClock { since?: number }

export async function taskInfo(deps: TaskDeps, id: string, o: { withText: boolean; arrival?: ArrivalClock }): Promise<TaskInfo> {
  const p = parseTaskId(id);
  let row: SessionRow;
  try {
    row = ((await deps.call("session.get", { id: p.session })) as { session: SessionRow }).session;
  } catch (err) {
    throw new TaskError(`no session behind ${id}: ${err instanceof Error ? err.message : String(err)}`, "not_found");
  }
  const base = { task: id, kind: p.kind === "follow" ? "agent" : p.kind, session: p.session, ...(row.status ? { sessionStatus: row.status } : {}) } as const;
  const waiting = row.needsYou && (row.needsYou.cards > 0 || row.needsYou.questions > 0) ? row.needsYou : undefined;
  let v: Verdict;
  if (p.kind === "agent") {
    // A coding session's first turn is at the START of its log, so finding it reads the log back to its first record (no
    // page cap: a long session would otherwise pick a later turn). That is paid once the session is not busy; while it
    // runs (or waits to start) the answer is "running" from its status alone. A session that took a second message after
    // its first turn ended reads "running" while it works on that.
    const busy = row.status === "starting" || row.status === "ready" || row.status === "prompting" || row.status === "cancelling";
    v = busy ? { state: "running" } : agentVerdict(await readHistory(deps.call, p.session, () => false, Infinity));
  } else {
    try {
      v = botVerdict(await readHistory(deps.call, p.session, reachedBefore(p.seq)), p.seq, { joined: p.kind === "follow" });
      if (o.arrival) delete o.arrival.since;
    } catch (err) {
      if (!(err instanceof TaskError) || err.code !== "not_here") throw err;
      const at = (deps.now ?? Date.now)();
      if (o.arrival) {
        o.arrival.since ??= at;
        if (at - o.arrival.since >= ARRIVAL_WAIT_MS) throw new TaskError(`${err.message}, ${Math.round(ARRIVAL_WAIT_MS / 1000)} seconds after it was sent: the environment running the bot may be unreachable`, "not_arrived");
      }
      v = { state: "running" };
    }
  }
  if (v.state === "running") {
    if (row.status === "failed") v = { state: "failed", reason: row.failure ? `the session failed (${row.failure})` : "the session failed" };
    else if (row.status === "stopped") v = { state: "cancelled", reason: "the session was stopped" };
    else if (waiting) v = { state: "waiting_for_you" };
  }
  const out: TaskInfo = { ...base, state: v.state };
  if (v.reason) out.reason = v.reason;
  if (v.state === "waiting_for_you" && waiting) out.waitingFor = waiting;
  if (o.withText && v.text !== undefined) out.text = v.text;
  return out;
}

export const taskStatus = (deps: TaskDeps, id: string) => taskInfo(deps, id, { withText: false });

/** The reply of a finished task; for one still going, its state without a text. */
export const taskResult = (deps: TaskDeps, id: string) => taskInfo(deps, id, { withText: true });

export interface WaitOptions {
  /** Seconds the call waits at most; absent: 600. */
  timeoutSec?: number;
  /** Called with each state the wait sees change (the CLI says when a card waits). */
  onState?: (info: TaskInfo) => void;
}

/** Waits for the task to end; `timedOut` when the time ran out first (the last state read comes with it). */
export async function waitTask(deps: TaskDeps, id: string, o: WaitOptions = {}): Promise<TaskInfo & { timedOut?: true }> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + (o.timeoutSec ?? 600) * 1000;
  let seen: TaskState | undefined;
  const arrival: ArrivalClock = {};
  for (;;) {
    const info = await taskInfo(deps, id, { withText: true, arrival });
    if (info.state !== seen) { seen = info.state; o.onState?.(info); }
    if (TERMINAL_STATES.includes(info.state)) return info;
    if (now() >= deadline) return { ...info, timedOut: true };
    await sleep(Math.min(deps.pollMs ?? DEFAULT_POLL_MS, Math.max(0, deadline - now())));
  }
}

/** Stops a task that is still going: the session's current step is interrupted. A finished one is told as it is. */
export async function cancelTask(deps: TaskDeps, id: string): Promise<TaskInfo & { cancelled: boolean }> {
  const before = await taskInfo(deps, id, { withText: false });
  if (TERMINAL_STATES.includes(before.state)) return { ...before, cancelled: false };
  await deps.call("session.interrupt", { id: before.session });
  return { ...before, cancelled: true };
}
