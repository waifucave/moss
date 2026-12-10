// A bot's command that needs the person's approval does not hold its turn (the owner's word: "throw the result
// immediately to the bot saying the permission is pending users approval … once permission is acquired it would run …
// and throw a result notification"). Lane M4.
//
// * **What it covers:** only a bot's MAIN conversation (session kind "bot"), and only its built-in `Bash` and
//   `PowerShell` calls whose decision is a card for the person. Every other tool and effect, a side thread's call (a
//   routine's run: nobody is there to answer later), a subagent's, an agent's and a coding session's keep the blocking
//   card (`approvals/bot-check.ts` decides which calls come here).
// * **The call:** the card is raised without waiting (`MossApprovalBroker.raiseHeld`), the ask is recorded in the bot's
//   own log (`command_approval_asked`: the call id, the card id, the tool, the exact input as canonical JSON, the real
//   working folder, the computer, the level it was judged at, and the request to raise again), and the call is refused
//   at once with fixed words (`WAITING_REPLY`). At most `WAITING_MAX` commands wait in one conversation; the same exact
//   command asked again while it waits gets `ALREADY_WAITING_REPLY` and no second card.
// * **The card** outlives its turn: a turn's end, the person's interrupt, a failed turn, a quit and a restart leave it
//   open (`restore` raises it again at the start, from the log), and it never expires. It is withdrawn only when the bot
//   is removed or archived (`forgetBot`) or its conversation deleted (`forgetSession`).
// * **The answer** (the app, a phone, the island: any card answer the broker accepts) is recorded first
//   (`command_approval_answered`: allowed or not, the option, the answering device), then ONE message reaches the bot
//   (`from: "notice"`: it starts a turn when the conversation is idle, folds into the running one when busy, and waits
//   as turns do while the bots are paused), under the delivery id `approval:<callId>`, so it arrives exactly once.
// * **The grant:** an allowed answer lets exactly that input, in that working folder, in that conversation, on that
//   computer, run once without a card, for `GRANT_TTL_MS` after the answer. The bot's next call with exactly that input
//   uses it (`command_approval_used`, recorded before the allow) under every check that applies now: the level now
//   (read-only, or any level stricter than the one it was asked at, refuses), the working folder still there. A refusal
//   uses the grant up too, so the next run asks on a new card. A changed command is a new card. A grant not used in
//   time lapses (`command_approval_lapsed`), and the bot is told so once (`lapsedMessage`, delivery id
//   `approval-lapsed:<callId>`), at its time or at the next start after it.
// * **Only the engine's own records count:** the grant is read from this computer's own log of the conversation, under
//   the MOSS home, where no bot writes; a record copied from another computer (`isCopiedRecord`) or naming another
//   computer is never read as one.
import { existsSync, realpathSync } from "node:fs";
import { LEVELS, canonicalJson, type Level } from "@waifucave/moss-protocol";
import type { ApprovalDecision, ApprovalRequest } from "../contracts/approval-broker";
import type { DeliveredInput, SessionRecord } from "../contracts/session-host";
import type { MossApprovalBroker } from "../approvals/broker";
import type { Clock, TimerHandle } from "../contracts/clock";
import { isCopiedRecord, type DurableSessionHost } from "../sessions/durable-host";
import type { BotSessionContext } from "./service";

/** The log records this module writes (`recordCore`). */
export const ASKED_EVENT = "command_approval_asked";
export const ANSWERED_EVENT = "command_approval_answered";
export const USED_EVENT = "command_approval_used";
export const WITHDRAWN_EVENT = "command_approval_withdrawn";
/** An allowed command not run again within `GRANT_TTL_MS`: its grant lapsed, and the bot is told so once. */
export const LAPSED_EVENT = "command_approval_lapsed";

/** The tools whose calls may wait for the person without holding the turn. */
export const DEFERRED_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

/** How many commands may wait for the person in one bot conversation at once. */
export const WAITING_MAX = 4;
/** How long an allowed command may wait to be run again: a day from the person's answer. */
export const GRANT_TTL_MS = 24 * 60 * 60 * 1000;
/** How far back in a conversation's log its waiting commands and grants are read (as `SessionGrants` reads). */
const LOG_SCAN = 50_000;
/** The delivery id of the message that carries the person's answer to the bot. */
export const deliveryIdOf = (callId: string): string => `approval:${callId}`;
/** The delivery id of the message that says an allowed command's grant lapsed unused. */
export const lapsedDeliveryIdOf = (callId: string): string => `approval-lapsed:${callId}`;
/** The label the answer's message is shown under. */
export const ANSWER_LABEL = "Command approval";

export const WAITING_REPLY = "Waiting for the person's approval; the command has not run. Carry on with what doesn't depend on it, or end your turn. When they answer you get a message; if they allow it, run exactly the same command again (in the same folder) and it runs without asking.";
export const ALREADY_WAITING_REPLY = "Already waiting for the person's answer on this command; it has not run. Carry on with what doesn't depend on it, or end your turn; their answer comes to you as a message.";
export const tooManyWaitingReply = (n: number): string => `Not asked: ${n} of your commands are already waiting for the person's approval, and none of them has run. Wait for their answers before asking for more.`;
/** The sentence a held card adds for the person. */
export const CARD_SENTENCE = "The bot didn't wait for this: if you allow it, it gets a message and may run exactly this command once.";

/** A command's text as code in a message, fenced longer than any run of backticks in it. */
function fenced(tool: string, command: string): string {
  const longest = Math.max(0, ...[...command.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${tool === "PowerShell" ? "powershell" : "sh"}\n${command}\n${fence}`;
}

/** The bot's message for the person's answer. */
export function answerMessage(tool: string, command: string, allowed: boolean): string {
  return allowed
    ? `Approved: run it now; this approval is for exactly this command in this folder, once. It has not run yet: call ${tool} again with exactly this command (within 24 hours) and it runs without asking:\n${fenced(tool, command)}`
    : `The person declined your ${tool} command; it did not run:\n${fenced(tool, command)}`;
}

/** The bot's message when an allowed command wasn't run again in time. */
export function lapsedMessage(tool: string, command: string): string {
  return `The approval for your ${tool} command lapsed unused; it did not run. Ask again if you still need it:\n${fenced(tool, command)}`;
}

/** One waiting (or answered) command, as its ask was recorded. */
interface Asked {
  callId: string;
  cardId?: string;
  tool: string;
  /** The exact input, as canonical JSON. */
  input: string;
  cwd: string;
  computer: string;
  level?: Level;
  request: ApprovalRequest;
}

interface Answer { allowed: boolean; at: number }

interface State {
  /** Every ask this log holds, by call id. */
  asked: Map<string, Asked>;
  /** The open ones (no answer, no withdrawal). */
  open: Set<string>;
  answers: Map<string, Answer>;
  /** Grants used up (or refused at the re-run). */
  used: Set<string>;
  withdrawn: Set<string>;
  /** Answers already delivered (an input record with the delivery id), or being delivered now. */
  delivered: Set<string>;
  /** Grants that lapsed (recorded), and those whose lapse was told to the bot. */
  lapsed: Set<string>;
  lapseDelivered: Set<string>;
}

/** What `use` makes of a grant: the command runs, or is refused with why. */
export type GrantUse = { ok: true } | { ok: false; message: string };

export interface DeferredCommands {
  /** Whether a call of `tool` in this session may wait for the person without holding its turn: a bot's main
   *  conversation's built-in shell call that isn't a subagent's (the caller checks the built-in and the subagent). */
  covers(ctx: Pick<BotSessionContext, "kind" | "sessionId">, tool: string): boolean;
  /** Whether a grant for exactly this input in this session's working folder is there to use. */
  hasGrant(ctx: Pick<BotSessionContext, "sessionId" | "computer" | "paths">, tool: string, input: Record<string, unknown>): boolean;
  /** Uses the grant for exactly this input (recorded first), under the checks that apply now: `levelNow` (read-only, or
   *  stricter than the level it was asked at, refuses), the working folder still there. Undefined: no grant. */
  use(ctx: Pick<BotSessionContext, "sessionId" | "computer" | "paths">, tool: string, input: Record<string, unknown>, levelNow: Level | undefined): GrantUse | undefined;
  /** Raises the card for a call the broker left to a card, without waiting; returns what the bot is told now. */
  ask(ctx: Pick<BotSessionContext, "sessionId" | "computer" | "paths">, callId: string, tool: string, input: Record<string, unknown>, req: ApprovalRequest, level: Level | undefined): string;
  /** At a start: every open waiting command's card raised again, and every answer recorded but not delivered sent now
   *  (once: its delivery id is looked for in the log first). */
  restore(sessionId: string): Promise<{ raised: number; delivered: number }>;
  /** The conversation was deleted: its waiting cards are withdrawn. Returns how many. */
  forgetSession(sessionId: string): number;
  /** The bot was removed or archived: its waiting cards are withdrawn, and recorded so in its log. Returns how many. */
  forgetBot(bot: string): number;
}

export interface DeferredCommandsOptions {
  host: Pick<DurableSessionHost, "get" | "recordCore" | "history" | "length" | "deliver">;
  broker: Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld" | "get">;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  warn?: (line: string) => void;
}

/** A folder's real path, or the path as given when it can't be read. */
function realOrSelf(path: string): string {
  try { return realpathSync.native(path); } catch { return path; }
}

const keyOf = (tool: string, input: string, cwd: string): string => `${tool}\u0000${input}\u0000${cwd}`;

export function deferredCommands(o: DeferredCommandsOptions): DeferredCommands {
  const states = new Map<string, State>();
  /** The card each open ask holds in this run, by `<session>\u0000<callId>` (a card raised again has a new id). */
  const cards = new Map<string, string>();
  const cardKey = (sessionId: string, callId: string) => `${sessionId}\u0000${callId}`;
  const warn = (line: string) => o.warn?.(line);

  const stateOf = (sessionId: string): State => {
    const had = states.get(sessionId);
    if (had !== undefined) return had;
    const state: State = { asked: new Map(), open: new Set(), answers: new Map(), used: new Set(), withdrawn: new Set(), delivered: new Set(), lapsed: new Set(), lapseDelivered: new Set() };
    let log: SessionRecord[] = [];
    try { log = o.host.history(sessionId, { afterSeq: Math.max(-1, o.host.length(sessionId) - LOG_SCAN - 1) }); } catch { log = []; }
    for (const r of log) {
      if (isCopiedRecord(r)) continue; // another computer's copy is never this computer's ask, answer or grant
      if (r.type === "input") {
        const id = (r.input as { deliveryId?: unknown }).deliveryId; // the user's input carries none
        if (typeof id === "string" && id.startsWith("approval:")) state.delivered.add(id.slice("approval:".length));
        else if (typeof id === "string" && id.startsWith("approval-lapsed:")) state.lapseDelivered.add(id.slice("approval-lapsed:".length));
        continue;
      }
      if (r.type !== "driver") continue;
      const e = r.event as { type: string; [key: string]: unknown };
      const callId = typeof e.callId === "string" ? e.callId : undefined;
      if (callId === undefined) continue;
      if (e.type === ASKED_EVENT) {
        if (typeof e.tool !== "string" || typeof e.input !== "string" || typeof e.cwd !== "string" || typeof e.computer !== "string" || typeof e.request !== "object" || e.request === null) continue;
        state.asked.set(callId, {
          callId, tool: e.tool, input: e.input, cwd: e.cwd, computer: e.computer, request: e.request as ApprovalRequest,
          ...(typeof e.cardId === "string" ? { cardId: e.cardId } : {}),
          ...(typeof e.level === "string" && (LEVELS as readonly string[]).includes(e.level) ? { level: e.level as Level } : {}),
        });
        state.open.add(callId);
      } else if (e.type === ANSWERED_EVENT && state.asked.has(callId) && !state.answers.has(callId)) {
        state.answers.set(callId, { allowed: e.allowed === true, at: typeof e.at === "number" ? e.at : r.ts });
        state.open.delete(callId);
      } else if (e.type === USED_EVENT) {
        state.used.add(callId);
      } else if (e.type === LAPSED_EVENT) {
        state.lapsed.add(callId);
      } else if (e.type === WITHDRAWN_EVENT) {
        state.withdrawn.add(callId);
        state.open.delete(callId);
      }
    }
    states.set(sessionId, state);
    return state;
  };

  /** The live grant for exactly this input in this session and working folder; failing that, one for this input whose
   *  folder is gone (`use` refuses it with why, and uses it up). A grant for another folder that still exists is not this one. */
  const grantOf = (sessionId: string, computer: string, tool: string, input: string, cwd: string): Asked | undefined => {
    const state = stateOf(sessionId);
    const now = o.clock.now();
    const live: Asked[] = [];
    for (const [callId, answer] of state.answers) {
      if (!answer.allowed || state.used.has(callId) || state.lapsed.has(callId) || now - answer.at > GRANT_TTL_MS) continue;
      const a = state.asked.get(callId);
      if (a !== undefined && a.tool === tool && a.input === input && a.computer === computer) live.push(a);
    }
    return live.find((a) => a.cwd === cwd) ?? live.find((a) => !existsSync(a.cwd));
  };

  /** The card ended: an answer is recorded, then sent; the engine's stop leaves it for the next start. */
  const settled = (sessionId: string, callId: string) => (d: ApprovalDecision): void => {
    if (d.by !== "card") return; // `cancelled` (the engine stopped) or `withdrawn` (recorded by its withdrawer)
    const state = stateOf(sessionId);
    if (!state.open.has(callId)) return;
    if (o.host.get(sessionId) === undefined) return;
    const device = d.cardId === undefined ? undefined : o.broker.get(d.cardId)?.device;
    const at = o.clock.now();
    try {
      o.host.recordCore(sessionId, {
        type: ANSWERED_EVENT, callId, allowed: d.allowed, by: "person", at,
        ...(d.cardId === undefined ? {} : { cardId: d.cardId }), ...(d.optionId === undefined ? {} : { optionId: d.optionId }), ...(device === undefined ? {} : { device }),
      });
    } catch (err) {
      // The broker settled the card, but the answer isn't kept: the card is raised again at once, so the person answers again
      // and nothing runs or is told on an answer the log doesn't hold.
      warn(`${sessionId}: the person's answer to the command ${callId} could not be recorded, so its card is asked again: ${err instanceof Error ? err.message : String(err)}`);
      cards.delete(cardKey(sessionId, callId));
      const a = state.asked.get(callId);
      if (a !== undefined) raise(sessionId, a);
      return;
    }
    state.open.delete(callId);
    cards.delete(cardKey(sessionId, callId));
    state.answers.set(callId, { allowed: d.allowed, at });
    void deliver(sessionId, callId);
    watchLapse(sessionId, callId);
  };

  /** Sends the answer of `callId` to the bot, once: never when the log already holds its delivery. */
  const deliver = async (sessionId: string, callId: string): Promise<boolean> => {
    const state = stateOf(sessionId);
    const asked = state.asked.get(callId);
    const answer = state.answers.get(callId);
    if (asked === undefined || answer === undefined || state.delivered.has(callId)) return false;
    // An approval whose day passed before it could be told (the engine was stopped meanwhile): only its lapse is told.
    if (answer.allowed && (state.lapsed.has(callId) || o.clock.now() - answer.at > GRANT_TTL_MS)) return false;
    state.delivered.add(callId);
    const input: DeliveredInput = { from: "notice", label: ANSWER_LABEL, text: answerMessage(asked.tool, commandOf(asked), answer.allowed), deliveryId: deliveryIdOf(callId) };
    try {
      await o.host.deliver(sessionId, input);
      return true;
    } catch (err) {
      state.delivered.delete(callId);
      warn(`${sessionId}: the person's answer to the command ${callId} was recorded but not sent to the bot yet (it is sent at the next start): ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  /** The command of an ask, as its input names it. */
  const commandOf = (a: Asked): string => {
    try { return String((JSON.parse(a.input) as { command?: unknown }).command ?? ""); } catch { return ""; }
  };

  /** Each allowed command's lapse timer in this run. */
  const timers = new Map<string, TimerHandle>();

  /** An allowed command not run again in time: recorded as lapsed (once), then the bot is told once. */
  const lapse = async (sessionId: string, callId: string): Promise<boolean> => {
    timers.delete(cardKey(sessionId, callId));
    if (o.host.get(sessionId) === undefined) return false;
    const state = stateOf(sessionId);
    const asked = state.asked.get(callId);
    const answer = state.answers.get(callId);
    if (asked === undefined || answer === undefined || !answer.allowed || state.used.has(callId)) return false;
    if (!state.lapsed.has(callId)) {
      try { o.host.recordCore(sessionId, { type: LAPSED_EVENT, callId, at: o.clock.now() }); } catch { return false; }
      state.lapsed.add(callId);
    }
    if (state.lapseDelivered.has(callId)) return false;
    state.lapseDelivered.add(callId);
    const input: DeliveredInput = { from: "notice", label: ANSWER_LABEL, text: lapsedMessage(asked.tool, commandOf(asked)), deliveryId: lapsedDeliveryIdOf(callId) };
    try {
      await o.host.deliver(sessionId, input);
      return true;
    } catch (err) {
      state.lapseDelivered.delete(callId);
      warn(`${sessionId}: the lapse of the approval of ${callId} was recorded but not told to the bot yet (it is at the next start): ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  /** Starts (or restarts) the lapse timer of an allowed, unused grant; one past its time lapses now. */
  const watchLapse = (sessionId: string, callId: string): void => {
    const state = stateOf(sessionId);
    const answer = state.answers.get(callId);
    if (answer === undefined || !answer.allowed || state.used.has(callId)) return;
    const k = cardKey(sessionId, callId);
    const had = timers.get(k);
    if (had !== undefined) o.clock.clearTimeout(had);
    const left = answer.at + GRANT_TTL_MS - o.clock.now();
    if (left <= 0 || state.lapsed.has(callId)) {
      timers.delete(k);
      void lapse(sessionId, callId);
      return;
    }
    timers.set(k, o.clock.setTimeout(() => void lapse(sessionId, callId), left + 1));
  };

  /** Raises (again) the held card of an open ask. */
  const raise = (sessionId: string, a: Asked): string | undefined => {
    const id = o.broker.raiseHeld(a.request, settled(sessionId, a.callId));
    if (id !== undefined) cards.set(cardKey(sessionId, a.callId), id);
    return id;
  };

  /** Withdraws the open asks of one session (recorded when `record`), and their cards. */
  const withdraw = (sessionId: string, why: string, record: boolean): number => {
    const state = states.get(sessionId);
    if (state === undefined) return 0;
    let n = 0;
    for (const callId of [...state.open]) {
      if (record) {
        try { o.host.recordCore(sessionId, { type: WITHDRAWN_EVENT, callId, why }); } catch { /* the conversation is gone: nothing to keep */ }
      }
      state.open.delete(callId);
      state.withdrawn.add(callId);
      const cardId = cards.get(cardKey(sessionId, callId));
      cards.delete(cardKey(sessionId, callId));
      if (cardId !== undefined) n += o.broker.withdrawHeld({ cardId });
    }
    return n;
  };

  return {
    covers: (ctx, tool) => ctx.kind === "bot" && DEFERRED_TOOLS.has(tool),
    hasGrant: (ctx, tool, input) => grantOf(ctx.sessionId, ctx.computer, tool, canonicalJson(input), realOrSelf(ctx.paths.scratch)) !== undefined,
    use(ctx, tool, input, levelNow) {
      const cwd = realOrSelf(ctx.paths.scratch);
      const grant = grantOf(ctx.sessionId, ctx.computer, tool, canonicalJson(input), cwd);
      if (grant === undefined) return undefined;
      const why = !existsSync(grant.cwd) ? `its working folder (${grant.cwd}) is gone`
        : cwd !== grant.cwd ? `it was allowed in ${grant.cwd}, and this conversation now works in ${cwd}`
        : levelNow === "read-only" ? "this computer's level is read-only now"
        : levelNow !== undefined && grant.level !== undefined && LEVELS.indexOf(levelNow) < LEVELS.indexOf(grant.level) ? `this computer's level was lowered since it was asked (from ${grant.level} to ${levelNow})`
        : undefined;
      // Recorded before the command runs or is refused: the grant is used once, whatever happens next.
      try {
        o.host.recordCore(ctx.sessionId, { type: USED_EVENT, callId: grant.callId, at: o.clock.now(), ...(why === undefined ? {} : { refused: why }) });
      } catch (err) {
        return { ok: false, message: `${tool} was refused: its approval could not be recorded as used (${err instanceof Error ? err.message : String(err)}).` };
      }
      stateOf(ctx.sessionId).used.add(grant.callId);
      const t = timers.get(cardKey(ctx.sessionId, grant.callId));
      if (t !== undefined) { o.clock.clearTimeout(t); timers.delete(cardKey(ctx.sessionId, grant.callId)); }
      if (why !== undefined) return { ok: false, message: `${tool} was refused: the person allowed it, but ${why}. It did not run; running it again asks the person on a new card.` };
      return { ok: true };
    },
    ask(ctx, callId, tool, input, req, level) {
      const state = stateOf(ctx.sessionId);
      const canonical = canonicalJson(input);
      const cwd = realOrSelf(ctx.paths.scratch);
      const key = keyOf(tool, canonical, cwd);
      for (const id of state.open) {
        const a = state.asked.get(id);
        if (a !== undefined && keyOf(a.tool, a.input, a.cwd) === key) return ALREADY_WAITING_REPLY;
      }
      if (state.open.size >= WAITING_MAX) return tooManyWaitingReply(state.open.size);
      const reason = req.fields.reason;
      const request: ApprovalRequest = {
        ...req,
        fields: { ...req.fields, reason: { type: "text", text: reason?.type === "text" ? `${reason.text} ${CARD_SENTENCE}` : CARD_SENTENCE } },
      };
      const a: Asked = { callId, tool, input: canonical, cwd, computer: ctx.computer, request, ...(level === undefined ? {} : { level }) };
      const cardId = raise(ctx.sessionId, a);
      if (cardId === undefined) return `${tool} was refused: MOSS is stopping, so no card can be raised for it.`;
      try {
        o.host.recordCore(ctx.sessionId, { type: ASKED_EVENT, callId, cardId, tool, input: canonical, cwd, computer: ctx.computer, ...(level === undefined ? {} : { level }), request });
      } catch (err) {
        o.broker.withdrawHeld({ cardId });
        return `${tool} was refused: its card could not be recorded (${err instanceof Error ? err.message : String(err)}).`;
      }
      state.asked.set(callId, a);
      state.open.add(callId);
      return WAITING_REPLY;
    },
    async restore(sessionId) {
      if (o.host.get(sessionId)?.kind !== "bot") return { raised: 0, delivered: 0 };
      states.delete(sessionId); // read again from the log
      const state = stateOf(sessionId);
      let raised = 0;
      for (const callId of state.open) {
        const a = state.asked.get(callId)!;
        // Still open in this run (a second start of the same conversation): not raised twice.
        const live = cards.get(cardKey(sessionId, callId));
        const held = live === undefined ? undefined : o.broker.get(live);
        if (held !== undefined && held.outcome === undefined) continue;
        if (raise(sessionId, a) !== undefined) raised++;
      }
      let delivered = 0;
      for (const callId of [...state.answers.keys()]) {
        if (await deliver(sessionId, callId)) delivered++;
        // A grant still unused: its lapse is watched again (one already past its time lapses now, and is told once).
        watchLapse(sessionId, callId);
      }
      return { raised, delivered };
    },
    forgetSession: (sessionId) => {
      const n = withdraw(sessionId, "its conversation was deleted", false);
      states.delete(sessionId);
      return n;
    },
    forgetBot(bot) {
      let n = 0;
      for (const [sessionId, state] of states) {
        const mine = [...state.asked.values()].some((a) => a.request.bot === bot);
        if (mine) n += withdraw(sessionId, "its bot was removed", true);
      }
      return n;
    },
  };
}
