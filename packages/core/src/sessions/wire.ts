// How a session's log records reach clients (spec §5.4 `conversation.read`, §6.4, §8.5). Owner: lane D.
//
// The host's records are its own vocabulary (contracts/session-host.ts); clients read events. Each record projects
// onto at most one event, with the inherited envelope (`seq`, `sessionId`, `ts`) and the lease epoch:
//
// | Record                                   | Event                                                          |
// | :--------------------------------------- | :------------------------------------------------------------- |
// | the user's input                         | the inherited `user_message`, with `device` and `sentAt`       |
// | (every input above and below)            | with its `disposition`: what the engine did with it on arrival |
// | an input put back in line (`requeues`)   | `message_delivery`, `waiting`                                  |
// | another bot's message                    | `bot_message`, except in a bot's conversation: none            |
// | an agent's message                       | `agent_message`, except in a bot's conversation: none          |
// | another session's message (no bot's)     | `session_message` (§9.5: the sender session and the words), except in a bot's conversation: none |
// | a task notification                      | `agent_finished`, except in a bot's conversation: none         |
// | a routine result given as a notification | `routine_notification` (its report for the bot, §7; clients   |
// |   in a bot's conversation (`notify`)     |   do not draw it: the bot writes it up)                        |
// | a posted routine result in a bot's       | nothing (only MOSS from before 2026-12-27 wrote one, when    |
// |   conversation (no `notify`)             |   the bot could not write it up, and results written before)|
// | a routine's input in a side thread       | `note` from the core, labelled with the routine's name (the run's instructions) |
// | a plugin's message                       | `plugin_message`, in a bot's conversation only a page's own (`app`) |
// | a note                                   | `note`                                                         |
// | a turn starting / ending                 | the inherited `turn_started` (with `messages`, those it takes) / `turn_completed` |
// | inputs dropped from the line             | `message_delivery`, `not_delivered`, with why                  |
// | inputs a turn took after its end         | `message_delivery`, `taken`                                    |
// | inputs that went out to the model        | `message_delivery`, `taken`                                    |
// | a message a bot took back                | `message_delivery`, `not_delivered`, `takenBack`               |
// | the person's reaction given to the bot   | none: its `message_reaction` was shown as it was made          |
// | a status change                          | none: it reaches clients as `session_changed`                  |
// | the runtime's own event                  | itself, when it is a `SessionEvent` or a MOSS session event  |
// |                                          | the host doesn't project itself (`HOST_EVENT_TYPES`)           |
// | an ACP agent's record (lane K's driver)  | the inherited event it reads as (`ACP_RECORDS`), so an agent's |
// |                                          | live tab reads like a code session's (item 90)                 |
//
// Runtime events of other types are the runtime's private bookkeeping (`turn_usage`, which the usage counter reads)
// and never leave the daemon. For any reader but the user's own app and devices (a plugin's `conversation.read`, a
// session, the CLI a bot can run), the sealed parts of approval and elicitation events are left out (§5.4: "sealed card
// fields never reach it"), and of the streaming events only the reply's text is sent.
import { SecretName, AgentOpenedEvent, type MessageReply, type MessageReplyOn, MossSessionEvent, PicturePreviewEvent, ReplyFile, SessionEvent, ToolApp, type Caller, type SessionKind } from "@waifucave/moss-protocol";
import { toldOf } from "@waifucave/moss-plugin-sdk/told";
import { z } from "zod";
import { editsOfRecord } from "../agents/edits";
import { PACKING_LABEL } from "../agents/move-list";
import type { SessionRecord, TurnEnd } from "../contracts/session-host";
import { ThinkingBlocks } from "../projector/thinking";
import { savedRequestFailure } from "../projector/failure-words";
import { toolDisplay, toolDisplayTitle } from "../runtime-sdk/tool-display";
import { contextTokensOf } from "./compaction";
import { saidOfAnyWait } from "../local-model/load-status";
import { MESSAGE_REACTION_EVENT, MESSAGE_TAKEN_BACK_EVENT, messageOf, reactionsOn, type BotMessage } from "../bots/messages/ledger";
import { CORE_ONLY_EVENT_TYPES, INPUTS_DROPPED_EVENT, INPUTS_SENT_EVENT, INPUTS_WITHDRAWN_EVENT } from "./durable-host";

export type WireEvent = { type: string; seq: number; sessionId: string; ts: number; [key: string]: unknown };

/** The `type`s a runtime event may have to reach clients. */
export const WIRE_EVENT_TYPES: ReadonlySet<string> = new Set([
  ...SessionEvent.options.map((o) => o.shape.type.value as string),
  ...MossSessionEvent.options.map((o) => o.shape.type.value as string),
]);

/** The types the host projects from its own records. A runtime event of one of them is an echo (or a forgery: a
 *  driver's `user_message` would read as the user's) and never reaches clients. */
export const HOST_EVENT_TYPES: ReadonlySet<string> = new Set([
  "user_message", "turn_started", "turn_completed", "bot_message", "agent_message", "agent_finished", "routine_notification",
  "note", "plugin_message", "session_message", "message_delivery", "turn_step", "reply_bubble",
]);

/** The most messages one `message_delivery` or `turn_started` names (`MESSAGE_DELIVERY_MAX` in the protocol). */
const MESSAGES_MAX = 1_000;

/** A record's list of message seqs (`orders`, `takes`): whole numbers only, at most `MESSAGES_MAX`; none is undefined. */
function messageSeqs(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seqs = raw.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0).slice(0, MESSAGES_MAX);
  return seqs.length === 0 ? undefined : seqs;
}

/** What the engine did with an input, as clients read it: a note that joined the running turn reads as `folded` (its record says
 *  `note`, with `joined`), any other as its record says. */
function dispositionOf(record: Extract<SessionRecord, { type: "input" }>): string {
  return record.disposition === "note" && (record as { joined?: unknown }).joined === true ? "folded" : record.disposition;
}

/** A call to an agent session's bridge (`mcp__moss_<16 hex>__<server>__<tool>`, the session's own server name), shown under
 *  the tool's own name (`mcp__<server>__<tool>`), the name a bot's call to it has: a plugin's `tool.result` view and the
 *  tool's phrases find it by that name. Its first word only (a runtime titles a call by its name, then a path or an
 *  address from its input); any other title as it is. */
export function bridgeToolName(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const m = /^mcp__moss_[0-9a-f]{16}__(\S+)/.exec(title);
  return m === null ? title : `mcp__${m[1]}`;
}

/** The `files` a finished reply's record carries (`reply-files.ts` stamped them on the driver event), re-read
 *  against the protocol: a log may come from elsewhere, so what does not parse is left out whole. */
function replyFilesOfEvent(event: { type: string; [key: string]: unknown }): { files: ReplyFile[] } | Record<string, never> {
  const parsed = z.array(ReplyFile).min(1).max(20).optional().safeParse(event["files"]);
  return parsed.success && parsed.data !== undefined ? { files: parsed.data } : {};
}

/** The call that leaves a card at a turn's end (`closing-card.ts`), as each make of agent names a tool of the session's bridge. */
const WRAP_UP_CALL = /^(?:mcp__moss_[0-9a-f]{16}__|mcp\.moss_[0-9a-f]{16}\.|(?:Tool: )?moss_[0-9a-f]{16}[/.])WrapUp(?![A-Za-z_])/;

/** How lane K's ACP driver's records read on the wire (item 90's live tab): its text as the assistant's message, a
 *  tool call as a tool call, a call's end as its result, a thought as the thinking block a runtime's reasoning is (titled by
 *  the same rules: the provider's bold heading, else an action title from the text, else none). Usage stays in the daemon.
 *  `seq` names a thought's block when its record names none (a log written before blocks). */
export function acpRecordEvent(event: { type: string; [key: string]: unknown }, seq?: number): { type: string; [key: string]: unknown } | undefined {
  const s = (k: string) => (typeof event[k] === "string" ? (event[k] as string) : undefined);
  const parent = s("parentCallId");
  const ancestry = parent && parent.length <= 256 && parent !== event.id ? { parentCallId: parent } : {};
  switch (event.type) {
    case "agent_text":
      if (s("text") === undefined || s("text") === "") return undefined;
      // A piece of a reply said in several: streaming text (the reply's end is the message).
      return (s("reply") ?? "") !== "" ? { type: "assistant_delta", delta: s("text") } : { type: "assistant_message", text: s("text"), ...replyFilesOfEvent(event) };
    case "agent_text_end":
      return s("text") === undefined || s("text") === "" ? undefined : { type: "assistant_message", text: s("text"), ...replyFilesOfEvent(event) };
    case "agent_thought": {
      const text = s("text");
      if (text === undefined || text === "") return undefined;
      const named = s("blockId");
      const id = named !== undefined && named.length > 0 && named.length <= 256 ? named : `acp-th-${seq ?? 0}`;
      const blocks = new ThinkingBlocks("", () => 0);
      blocks.delta({ type: "system", subtype: "reasoning_progress", block_id: id, phase: "delta", kind: "summary", text });
      const [block] = blocks.end({ type: "system", subtype: "reasoning_progress", block_id: id, phase: "end", kind: "summary" });
      if (block === undefined) return undefined;
      // The session and thread are the record's own (the envelope's, and the session's id for an agent's events).
      const { sessionId: _session, threadId: _thread, ...rest } = block as unknown as { type: string; sessionId?: string; threadId?: string; [key: string]: unknown };
      const took = event["durationMs"];
      return {
        ...rest,
        ...(event["truncated"] === true ? { truncated: true } : {}),
        ...(typeof took === "number" && Number.isInteger(took) && took >= 0 ? { durationMs: took } : {}),
      };
    }
    case "agent_notice":
      // The local model answered: the notice a bot's conversation carries for it.
      if ((s("warning") === "local_model" || s("warning") === "waiting_for_internet" || s("warning") === "waiting_for_allowance" || s("warning") === "model_ended" || s("warning") === "project_rules_unfinished") && s("text") !== undefined) return { type: "continuity_warning", warning: s("warning"), text: s("text") };
      return s("text") === undefined ? undefined : { type: "hook_notice", text: s("text"), level: "notice" };
    case "agent_tool_call": {
      const id = s("id");
      const name = bridgeToolName(s("title")) || s("kind");
      // The card shows what it said; the conversation keeps the agent's closing words alone.
      if (!id || !name || WRAP_UP_CALL.test(s("title") ?? "")) return undefined;
      let argsJson = "{}";
      try {
        argsJson = JSON.stringify(event["rawInput"] ?? {}) ?? "{}";
      } catch {
        // A raw input that doesn't serialize shows as none.
      }
      // A plugin tool's declared title, as a bot's call carries it (display only; the driver read it from the bridge),
      // made plain and bounded again here (a log may come from elsewhere).
      const displayTitle = toolDisplayTitle(event["displayTitle"]);
      return { type: "tool_call", callId: id, name, argsJson, ...ancestry, ...(displayTitle === undefined ? {} : { displayTitle }) };
    }
    case "agent_tool_call_update": {
      const id = s("id");
      const status = s("status");
      if (!id || (status !== "completed" && status !== "failed")) return undefined;
      const told = typeof event["output"] === "string" ? event["output"] : undefined;
      // A call MOSS closed when the agent's turn was cancelled (it left the call open) reads as interrupted.
      if (event["closedByMoss"] === true) return { type: "tool_result", callId: id, output: told ?? "Interrupted.", isError: true, interrupted: true, ...ancestry };
      const output = told ?? (status === "completed" ? "" : event["refused"] === true ? "Refused." : "Failed.");
      // What a plugin tool's successful result showed (`ToolDisplay`, already plain and bounded), as a bot's carries it.
      const display = status === "completed" ? toolDisplay(event["display"]) : undefined;
      // MCP Apps: the page a plugin tool's successful result named (the driver stamped it; a log may come from elsewhere, so
      // it is parsed again here).
      const app = status === "completed" ? ToolApp.safeParse(event["app"]) : undefined;
      const edits = status === "completed" ? editsOfRecord(event["edits"]) : undefined;
      return { type: "tool_result", callId: id, output, isError: status === "failed", ...ancestry, ...(edits === undefined ? {} : { edits }), ...(display === undefined ? {} : { display }), ...(app?.success ? { app: app.data } : {}) };
    }
    default:
      return undefined;
  }
}

/** The parts of a card only the user's own app and devices read, by event type. */
const SEALED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  approval_requested: ["summary", "reviewerReason", "options"],
  elicitation_requested: ["message", "host", "origin", "serverName"],
};

export interface ProjectOptions {
  /** The session's kind decides what a routine's input is. */
  kind: SessionKind;
  /** A reader other than the user's own app or devices (a plugin, a session, the CLI a bot can run): sealed card parts
   *  are left out. */
  sealed?: boolean;
  /** The small previews of a conversation's pictures are sent too (`picture_preview`): to the app on this computer and to plugins that
   *  read conversations. Off for a phone (a page of them is more than its link carries in one piece) and for every other reader. */
  pictures?: boolean;
  /** What became of a message of a bot's conversation since it was written (`DurableSessionHost.standing`): its corrected words, its reactions, that it was
   *  taken back. Left out: every message as it was written. */
  stands?: (m: BotMessage) => BotMessage;
  /** The message a reply answers, as it stands now (`DurableSessionHost.message`). */
  answered?: (message: string) => BotMessage | undefined;
  /** What a bot alone is told in its conversation is given too (`botAlone`): for the engine's own look at what a log holds, never for a
   *  reader. */
  botsOwn?: boolean;
}

/** What a reply carries of the message it answers (`MessageReply.said`). */
export function saidOf(m: BotMessage | undefined): Pick<MessageReply, "said"> {
  if (m === undefined) return {};
  if (m.takenBack === true) return { said: { by: m.by, text: "", takenBack: true } };
  return { said: { by: m.by, text: m.text.slice(0, 300).toWellFormed(), ...(m.files.length === 0 ? {} : { files: m.files.slice(0, 20).map((f) => f.slice(0, 260).toWellFormed()) }) } }
}

/** What a text says, without its marks: its letters and figures. */
export const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
/** The bubble a reply answers, while it stands: not of a message that was taken back, nor one whose words went when the message was corrected. */
export function onOf(on: MessageReplyOn | undefined, m: BotMessage | undefined): Pick<MessageReply, "on"> {
  const gone = on === undefined || m !== undefined && (m.takenBack === true || m.edited !== undefined && !on.piece.startsWith("f") && !letters(m.text).includes(letters(on.words ?? "")));
  return gone ? {} : { on };
}

/** The label of what the person answered on a card about an app, as whoever asked is told of it. */
export const APP_ACCESS_LABEL = "App access";
/** Notes under these start no turn, and are written to the bot all the same: what became of a tab of its, a background command's end. */
const TO_THE_BOT = new Set(["Routine paused", "Background command"]);

/** The label of the notice that a plugin a bot built has crashed and stands still: the bot is woken by it and tells the person. */
export const PLUGIN_STOPPED_LABEL = "Plugin stopped";
/** The label of the note that the person's plan is nearly used up: a card in the bot's conversation. */
export const PLAN_NOTE_LABEL = "Paused by itself";
/** The label of the note that opens what another environment held before it followed the conversation here (`DurableSessionHost`), and of no other. */
export const EARLIER_ON = "Earlier on ";

/** What is said to a bot and not to the person: an agent's report and its messages, another bot's, session's or plugin's words, and the engine's own
 *  notes to it (an app it may use now, a tab given back, a message that didn't arrive, a background task's end; the owner, 2026-12-26). A bot's
 *  conversation doesn't show them, and nothing of them is unread: the bot says what matters itself. What became of a command they answered (`approval`) and that a routine was
 *  paused are said nowhere either (the owner, 2026-12-27: "just the approval cards"). Nor are a plugin's own note, that a plugin stopped
 *  and where a conversation went on before (the owner, the same day). (A page a plugin shows speaks where the person used it, and a note the engine writes for them,
 *  "Paused by itself", is theirs. What the others say the person has done themselves, sees where it is, or hears from the bot: docs/moss-spec.md §6.10.) */
const botAlone = (input: Extract<SessionRecord, { type: "input" }>["input"]): boolean =>
  input.from === "task-notification" || input.from === "agent" || input.from === "bot" || input.from === "session" || (input.from === "plugin" && input.app === undefined)
  || input.from === "notice" || input.from === "task" || (input.from === "note" && (input.by.kind !== "core" || TO_THE_BOT.has(input.label) || input.label.startsWith(EARLIER_ON)));

/** What is written to a session's agent alone, in every kind of session: a screen or a tab of the person's or its own they took or gave back, a page they opened
 *  there, what they did in its project, and what it is asked before a move. The person did it themselves, and the words are the agent's orders ("look again before
 *  you act"). The agent reads every word; the conversation doesn't show them, live or read again. */
const TO_THE_AGENT = new Set(["Browser", "Screen", "Project"]);
const agentAlone = (input: Extract<SessionRecord, { type: "input" }>["input"]): boolean =>
  (input.from === "notice" || input.from === "note" && input.by.kind === "core") && (TO_THE_AGENT.has(input.label) || input.label.startsWith(`${PACKING_LABEL} to `));

/** Whether a caller reads sealed card parts: only the user, through the app, a phone or the web, never the CLI. */
export function readsSealed(caller: Caller): boolean {
  return caller.kind === "user" && caller.client !== "cli";
}

/** The streaming events a caller gets: everything for the user's own clients, only the reply's text and that the provider is asked again otherwise. */
export function transientFor(caller: Caller, type: string): boolean {
  return readsSealed(caller) || type === "assistant_delta" || type === "provider_retry";
}

function turnCompletedStopReason(reason: TurnEnd["reason"]): "end_turn" | "aborted" | "error" {
  switch (reason) {
    case "end_turn":
    case "refusal":
      return "end_turn";
    case "failed":
      return "error";
    default:
      return "aborted";
  }
}

/** MOSS's own words to the person go to the apps with their key; the log keeps the English alone. */
function withKey(event: WireEvent): WireEvent {
  const { type, text, warning, label, from } = event;
  if (typeof text !== "string") return event;
  const plan = type === "note" && label === PLAN_NOTE_LABEL && (from as { kind?: unknown } | undefined)?.kind === "core";
  if (!plan && type !== "continuity_warning") return event;
  const told = toldOf(text, plan ? "plan" : typeof warning === "string" ? warning : undefined) ?? toldOf(text);
  return told === undefined ? event : { ...event, told };
}

export function projectRecord(record: SessionRecord, opts: ProjectOptions): WireEvent | undefined {
  const said = eventOf(record, opts), event = said === undefined ? undefined : withKey(said);
  if (event === undefined || opts.kind !== "bot") return event;
  // A bot's own words and files, and the person's: with the message's id and what became of it (`MessageStamp`).
  const files = event.type === "reply_files" && typeof event["of"] === "string" ? event["of"] : undefined;
  const written = files === undefined ? messageOf(record) : { id: files, seq: record.seq, at: record.ts, by: "bot" as const, text: "", files: [], reactions: {} };
  if (written === undefined) return event;
  const m = opts.stands?.(written) ?? written;
  if (m.takenBack === true) return files !== undefined ? undefined : goneAt(event, m);
  const reactions = event.type === "user_message" || event.type === "reply_files" && files === undefined ? m.reactions : reactionsOn(m.reactions, files === undefined ? "words" : "files"), reacted = Object.keys(reactions).length === 0 ? {} : { reactions };
  if (files !== undefined) return { ...event, message: files, ...reacted };
  const { replyTo } = m, answered = replyTo === undefined ? undefined : opts.answered?.(replyTo.message), field = event.type === "reply_files" ? "caption" : "text";
  return {
    ...event, message: m.id, ...(m.edited === undefined || event[field] === undefined && m.text === "" ? {} : { [field]: field === "caption" ? m.text.slice(0, 500) : m.text, edited: m.edited }),
    ...(replyTo === undefined ? {} : { replyTo: { message: replyTo.message, thread: replyTo.thread, ...saidOf(answered), ...onOf(replyTo.on, answered) } }),
    ...reacted,
  };
}

/** The place of a message that was taken back, with nothing of it. */
function goneAt({ seq, sessionId, ts, epoch, late }: WireEvent, m: BotMessage): WireEvent {
  return { type: "message_gone", seq, sessionId, ts, ...(epoch === undefined ? {} : { epoch }), ...(late === undefined ? {} : { late }), message: m.id, by: m.by };
}

function eventOf(record: SessionRecord, opts: ProjectOptions): WireEvent | undefined {
  const envelope = {
    seq: record.seq,
    sessionId: record.sessionId,
    ts: record.ts,
    ...(record.epoch === undefined ? {} : { epoch: record.epoch }),
    // An event that reached the log after later ones (another lease's, or another computer's after a fork): history.
    ...((record as { late?: unknown }).late === true ? { late: true as const } : {}),
  };
  const threadId = record.sessionId;
  switch (record.type) {
    case "input": {
      // An input put back in line repeats its earlier record, which the client was already shown: only that it waits again.
      if (record.requeues !== undefined) return { type: "message_delivery", ...envelope, messages: [record.requeues], state: "waiting" };
      if (opts.kind === "bot" && opts.botsOwn !== true && botAlone(record.input)) return undefined;
      if (opts.botsOwn !== true && agentAlone(record.input)) return undefined;
      // (The person knows what they answered about an app: no conversation says it.)
      if (record.input.from === "notice" && record.input.label === APP_ACCESS_LABEL && opts.botsOwn !== true) return undefined;
      const event = inputEvent(record, envelope, threadId, opts);
      return event === undefined ? undefined : { ...event, disposition: dispositionOf(record) };
    }
    case "turn_started": {
      // The messages it takes: the record's own list, or (a log written before it) the input it started with, by that input's
      // record (for a message put back in line, its put-back record's seq, not the first one's).
      const body = record as { takes?: unknown; inputSeq?: unknown; tellsSent?: unknown };
      const takes = messageSeqs(body.takes) ?? messageSeqs([body.inputSeq]);
      return { type: "turn_started", ...envelope, threadId, ...(takes === undefined ? {} : { messages: takes }), ...(body.tellsSent === true ? { tellsSent: true } : {}) };
    }
    case "turn_ended":
      return {
        type: "turn_completed", ...envelope, threadId,
        // A turn that never ran for want of a connection: its message stands in line again (`queued`), and nothing was interrupted.
        stopReason: record.end.held === true ? "end_turn" : turnCompletedStopReason(record.end.reason),
        inputTokens: record.end.usage?.inputTokens ?? 0, outputTokens: record.end.usage?.outputTokens ?? 0,
        ...(contextTokensOf(record.end.usage) === undefined ? {} : { contextTokens: contextTokensOf(record.end.usage) }),
      };
    case "status":
      return undefined;
    case "driver": {
      if (saidOfAnyWait(record.event)) return undefined;
      // A setting the agent could not take belongs in the conversation even when the turn succeeds.
      if ((opts.kind === "coding" || opts.kind === "agent") && record.event.type === "agent_started" && record.event.noEffort === true) {
        return { type: "note", ...envelope, from: { kind: "core" }, label: "", text: "This agent doesn't offer an effort setting for this model. MOSS cleared your choice." };
      }
      // Old Code logs also carry successful compactions, often without a measurement. A start or a discarded attempt says nothing.
      if (opts.kind === "coding" && record.event.type === "compaction" && record.event.phase === "ended" && record.event.outcome === "compacted") {
        const n = record.event.preTokens;
        return { ...envelope, threadId, type: "continuity_warning", warning: "compacted", text: "Session compacted.",
          ...(typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? { preTokens: n } : {}) };
      }
      // The core's records of the line (core-only, never sent as they are: `inputs_dropped` holds what other sessions are owed):
      // a fresh event of how the messages they name stand now.
      // A command the person allowed, started in the background (bots/deferred-commands.ts): the person's note that it runs. The
      // bot is told nothing until it ends.
      // A regular core note for older clients. Never pass the underlying record through.
      if (record.event.type === "secret_saved") {
        const name = SecretName.safeParse(record.event.name);
        if (!name.success || opts.sealed || opts.kind !== "bot") return undefined;
        return { type: "note", ...envelope, from: { kind: "core" }, label: "Saved secret", text: name.data };
      }
      if (record.event.type === APPROVED_RUN_STARTED_EVENT) return opts.kind === "bot" && opts.botsOwn !== true ? undefined : approvedRunNote(record.event, envelope);
      if (record.event.type === INPUTS_DROPPED_EVENT || record.event.type === INPUTS_WITHDRAWN_EVENT || record.event.type === INPUTS_SENT_EVENT) {
        const messages = messageSeqs(record.event["orders"]);
        if (messages === undefined) return undefined;
        if (record.event.type !== INPUTS_DROPPED_EVENT) return { type: "message_delivery", ...envelope, messages, state: "taken" };
        const why = typeof record.event["why"] === "string" && record.event["why"] !== "" ? record.event["why"].slice(0, 500) : undefined;
        return { type: "message_delivery", ...envelope, messages, state: "not_delivered", ...(why === undefined ? {} : { why }), ...(record.event["takenBack"] === true ? { takenBack: true } : {}) };
      }
      // A message a bot took back leaves the conversation, as one the person takes back does.
      if (record.event.type === MESSAGE_TAKEN_BACK_EVENT) {
        const messages = messageSeqs(record.event["orders"]);
        const message = record.event["message"];
        return messages === undefined ? undefined : { type: "message_delivery", ...envelope, messages, state: "not_delivered", takenBack: true, ...(typeof message === "string" ? { message } : {}) };
      }
      const acp = opts.kind === "agent" || opts.kind === "coding" ? acpRecordEvent(record.event, record.seq) : undefined;
      const event = acp ?? record.event;
      // Core-only records (a grant, a copied grant) never reach a client, whatever the wire's list says.
      if (CORE_ONLY_EVENT_TYPES.has(event.type) || !WIRE_EVENT_TYPES.has(event.type) || HOST_EVENT_TYPES.has(event.type)) return undefined;
      const out: WireEvent = { ...structuredClone(event), ...envelope, ...(typeof event.threadId === "string" ? {} : { threadId }) };
      if (out.type === "agent_error" && out.code === "bad_request" && typeof out.message === "string") {
        const fixed = savedRequestFailure(out.message);
        if (fixed) {
          delete out.detail;
          Object.assign(out, fixed);
        }
      }
      // (The words it is on are the bot's to know, not the clients', who have them.)
      if (event.type === MESSAGE_REACTION_EVENT) delete out["words"];
      // A reply's file entries are re-read against the protocol (a log may come from elsewhere): what does not
      // parse leaves the message as it was; a `reply_files` event without valid entries is not shown at all.
      if (event.type === "assistant_message" && out["files"] !== undefined) {
        const files = replyFilesOfEvent(out);
        if ("files" in files) out["files"] = files.files;
        else delete out["files"];
      }
      // A refused start is the bot's to know (an older engine kept it here for the person).
      if (event.type === "agent_start_refused") return undefined;
      if (event.type === "agent_opened" && !AgentOpenedEvent.safeParse(out).success) return undefined;
      if (event.type === "picture_preview") {
        const picture = opts.pictures === true ? PicturePreviewEvent.safeParse(out) : undefined;
        return picture?.success ? (picture.data as unknown as WireEvent) : undefined;
      }
      if (event.type === "reply_files") {
        const files = replyFilesOfEvent(out);
        if (!("files" in files)) return undefined;
        out["files"] = files.files;
        if (typeof out["caption"] !== "string") delete out["caption"];
        else out["caption"] = (out["caption"] as string).slice(0, 500);
      }
      if (opts.sealed) for (const field of SEALED_FIELDS[event.type] ?? []) delete out[field];
      return out;
    }
  }
}

/** The core's record that a command the person allowed started (`command_approval_started`, written by
 *  bots/deferred-commands.ts, which names it), shown as the person's "Command approval" note with its outcome. A record
 *  missing what the note shows is left out. */
export const APPROVED_RUN_STARTED_EVENT = "command_approval_started";
function approvedRunNote(event: Record<string, unknown>, envelope: Pick<WireEvent, "seq" | "sessionId" | "ts">): WireEvent | undefined {
  const { callId, tool, command } = event;
  if (typeof callId !== "string" || callId === "" || (tool !== "Bash" && tool !== "PowerShell") || typeof command !== "string") return undefined;
  return {
    type: "note", ...envelope, from: { kind: "core" }, label: "Command approval", text: "You allowed this command; it is running.",
    approval: { callId: callId.slice(0, 128), tool, command: command.slice(0, 200), outcome: "running" },
  };
}

/** What is said to the agent after a move (agents/moves.ts), line by line: what of it the person is shown. A line that isn't here is the agent's alone. */
const MOVED_LINES: readonly (readonly [RegExp, (...names: string[]) => string])[] = [
  [/^(?:Its|Your) folder is now (.+), on the branch (.+?)(?:\. Everything that was in it |, with everything that was in it ).*$/, (folder, branch) => `Its folder is now ${folder}, on the branch ${branch}.`],
  [/^(?:Its|Your) folder is now (.+?)(?:\. Everything that was in it |, with everything that was in it ).*$/, (folder) => `Its folder is now ${folder}.`],
  [/^Your scratch folder is now (.+)\.$/, (folder) => `The scratch folder is now ${folder}.`],
  [/^The files and pictures the user sent you are in (.+) now, under the same names\.$/, (folder) => `The files and pictures you sent are in ${folder} now.`],
  [/^Files from elsewhere lie here now:$/, () => "Files from elsewhere are here now:"],
  [/^These stayed on (.+):$/, (from) => `These stayed on ${from}:`],
  [/^The folders the user had added stayed on (.+?), and you can't reach them from here: (.+)\.$/, (from, folders) => `The folders you added stayed on ${from}: ${folders}.`],
  [/^Its sessions moved with you, and the ids are the same\.$/, () => "Its sessions moved with it."],
  [/^Those that came to (.+?) before you work in another copy of (.+): ProjectList names each one's folder\.$/, (to, folders) => `Those that came to ${to} before work in another copy of ${folders}.`],
  [/^These did not\. They are still members, and you reach them as before:$/, () => "These sessions stayed where they were:"],
];

/** What the person is shown of what an agent is told after a move: where things lie now, and what stayed. */
function movedForPerson(text: string): string | undefined {
  // (What waited for the agent meanwhile stands below it, and its own note and its orders at the end.)
  let told = text.split("\n\n[This waited for you:")[0]!.split("\nYour note to yourself:")[0]!.split("\nCheck quickly now")[0]!;
  if (told.startsWith("[") && told.endsWith("]")) told = told.slice(1, -1);
  // (A chat's is one line.)
  if (told.startsWith("The user moved this chat from ")) told = told.replace(/ (?=Your folder is now |Your scratch folder is now |The folders the user had added stayed on )/g, "\n");
  const out: string[] = [];
  let listed = false;
  for (const line of told.split("\n")) {
    if (line.startsWith("- ")) { if (listed) out.push(line.replace(/^(- ".*") \([^()\s]+\) on (.+)$/, "$1 on $2")); continue; }
    const shown = MOVED_LINES.map(([says, say]) => { const m = says.exec(line); return m === null ? undefined : say(...m.slice(1)); }).find((x) => x !== undefined);
    listed = shown?.endsWith(":") === true;
    if (shown !== undefined) out.push(shown);
  }
  return out.length === 0 ? undefined : out.join("\n");
}

/** Keep the agent's instructions in the log. Project the outcome even for sessions saved before this version. */
function noticeForPerson(label: string, text: string): { label: string; text: string } {
  if (label === "Connected") {
    const connected = /^The user connected (.+?)\. Its tools are there now:/s.exec(text);
    if (connected) return { label, text: connected[1]! };
    const blocked = /^The user wants (.+?), but macOS doesn't allow it yet\./s.exec(text);
    if (blocked) return { label: "Not connected", text: `Allow ${blocked[1]} for MOSS Connect in System Settings › Privacy & Security.` };
    const setup = /^The user said yes to setting up (.+?), on another device\./s.exec(text);
    if (setup) {
      const where = /Only the sign-in at the end is made on (.+?), on the same page/.exec(text);
      return { label: "Finish setup", text: `Open Settings › Plugins › ${setup[1]} in MOSS.${where ? ` Sign in on ${where[1]}.` : ""}` };
    }
  }
  if (label.startsWith("Moved to ") && /^(?:This session moved from |\[The user moved this (?:chat|project) from )/.test(text)) {
    const shown = movedForPerson(text);
    if (shown !== undefined) return { label, text: shown };
  }
  return { label, text };
}

/** The event an input record (not one put back in line) is first shown as. */
function inputEvent(record: Extract<SessionRecord, { type: "input" }>, envelope: Pick<WireEvent, "seq" | "sessionId" | "ts">, threadId: string, opts: ProjectOptions): WireEvent | undefined {
  const input = record.input;
  switch (input.from) {
    case "user":
      return {
        type: "user_message", ...envelope, threadId, text: input.text,
        // The inherited event names the client; MOSS's user input carries the device it came from instead.
        clientName: input.device, device: input.device, sentAt: input.sentAt,
        ...(input.spoken !== undefined ? { spoken: input.spoken } : {}),
        ...(input.images !== undefined && input.images.length > 0 ? { images: input.images } : {}),
        ...(input.files !== undefined && input.files.length > 0 ? { files: input.files } : {}),
        ...(typeof input.clientMessageId === "string" && input.clientMessageId.startsWith("question-") && input.clientMessageId.length > 9 && input.clientMessageId.length <= 209 ? { answersQuestion: input.clientMessageId.slice(9) } : {}),
      };
    case "bot":
      return { type: "bot_message", ...envelope, from: input.bot, fromSession: input.session, text: input.text, ...(input.summary === undefined ? {} : { summary: input.summary }) };
    case "agent":
      return { type: "agent_message", ...envelope, agent: input.agent, text: input.text, ...(input.summary === undefined ? {} : { summary: input.summary }) };
    case "session":
      return { type: "session_message", ...envelope, fromSession: input.session, text: input.text, ...(input.summary === undefined ? {} : { summary: input.summary }) };
    case "task-notification":
      return {
        type: "agent_finished", ...envelope, agent: input.agent, backend: input.backend, stopReason: input.stopReason,
        text: input.said ?? input.text, transcript: input.transcript, ...(input.usage === undefined ? {} : { usage: input.usage }), ...(input.tookMs === undefined ? {} : { tookMs: input.tookMs }),
      };
    case "routine":
      if (opts.kind === "side-thread" || opts.kind === "coding") {
        return { type: "note", ...envelope, from: { kind: "core" }, label: input.name.slice(0, 120), text: input.said ?? input.text };
      }
      // The bot's to write up: projected under its own type, which clients do not draw (a client that doesn't know the type ignores it the same way).
      if (input.notify === true) {
        return {
          type: "routine_notification", ...envelope, routine: input.routine, name: input.name, sideThread: input.sideThread,
          text: input.text, failed: input.failed ?? false, ...(input.at === undefined ? {} : { at: input.at }),
        };
      }
      // One posted as it was, by MOSS from before 2026-12-27, where its bot couldn't write it up: the bot has it, and nobody is shown it.
      return undefined;
    case "plugin":
      return {
        type: "plugin_message", ...envelope, from: { kind: "plugin", pluginId: input.pluginId, ...(input.sender === undefined ? {} : { sender: input.sender }) }, text: input.text,
        ...(input.app === undefined ? {} : { app: input.app }),
      };
    case "note":
      return { type: "note", ...envelope, from: input.by, label: input.label, text: input.text,
        ...(opts.kind === "coding" && input.by.kind === "core" && input.task && input.task.length <= 256 ? { taskId: input.task } : {}) };
    case "notice":
      return { type: "note", ...envelope, from: { kind: "core" },
        ...(opts.botsOwn || input.approval ? { label: input.label, text: input.text } : noticeForPerson(input.label, input.text)),
        ...(input.approval === undefined ? {} : { approval: input.approval }) };
    case "task":
      return {
        type: "note", ...envelope, from: { kind: "core" }, label: input.label ?? (input.status === "event" ? "Background task event" : `Background task ${input.status}`), text: input.text,
        ...(opts.kind === "coding" && input.status !== "event" && !input.approval && input.task && input.task.length <= 256 ? { taskId: input.task } : {}),
        ...(input.approval === undefined ? {} : { approval: input.approval }),
      };
  }
  return undefined;
}

/** An agent's reply text record written before pieces had a reply id (or a whole short reply). */
function legacyText(r: SessionRecord): string | undefined {
  if (r.type !== "driver" || r.event.type !== "agent_text" || typeof r.event["text"] !== "string" || r.event["text"] === "") return undefined;
  const reply = r.event["reply"];
  return typeof reply === "string" && reply !== "" ? undefined : r.event["text"];
}

/** The events of some records, in order; records with no event are left out. An agent's reply is ONE message: a reply said
 *  in pieces (each with its `reply`) is shown by its `agent_text_end` alone, whatever lies between the pieces and wherever a
 *  page cuts (the core closes a reply a stop or a crash left open, `durable-host`); the pieces are its live streaming text
 *  and never an event of their own here. Records written before pieces had a reply (consecutive `agent_text`, nothing
 *  between) are joined, their text as it was said. Nothing is rewritten. */
export function projectRecords(records: readonly SessionRecord[], opts: ProjectOptions): WireEvent[] {
  const out: WireEvent[] = [];
  const acp = opts.kind === "agent" || opts.kind === "coding";
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    if (acp && r.type === "driver" && r.event.type === "agent_text" && typeof r.event["reply"] === "string" && r.event["reply"] !== "") continue;
    const first = acp ? legacyText(r) : undefined;
    if (first !== undefined) {
      let text = first;
      let j = i + 1;
      for (; j < records.length; j++) {
        const next = records[j]!;
        if (next.type === "status") continue;
        const more = legacyText(next);
        if (more === undefined) break;
        text += more;
      }
      const joined = projectRecord({ ...r, event: { type: "agent_text", text } } as SessionRecord, opts);
      if (joined !== undefined) out.push(joined);
      i = j - 1;
      continue;
    }
    const e = projectRecord(r, opts);
    if (e !== undefined) out.push(e);
  }
  return out;
}
