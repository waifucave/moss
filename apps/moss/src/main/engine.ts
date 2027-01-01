import { notifierTells, personsCard, type CardStart } from "@waifucave/moss-protocol/card-starter";
import { saidWords, toldFrom, toldIn, toldWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { joinWords } from "./needs-you";
import { workPort } from "../../../../plugins/moss/plugins/screen-view/client/work/port";
import type { WorkPort } from "../../../../plugins/moss/plugins/screen-view/client/work/work";
import { sessionStates, windowText } from "../shared/window-words";
import { readMadePage } from "../../../desktop/src/main/ui/app-page";
// MOSS's seam to the engine (spec §3.6 "What the engine gives MOSS as plain data", §6.10): every piece the window shows,
// read over the one protocol both apps speak, and folded into the plain view the window draws (shared/view.ts).
//
// The seam is the wire. The engine pieces behind this window are other lanes' (bots as records BT, the feed and the
// picture AF, the router RT, the tool setting TS); until one is served, its methods answer "not served yet" (-32601)
// and the window says it waits for that piece, never shows something made up. The tests and the renders run against a
// fake engine (test/fake-engine/) built from the contracts' own `Fake*`, so the same code here switches to the real
// engine piece by piece as each lane merges, with no change on MOSS's side.
//
// Pure apart from the client it is given: the tests drive it under Bun.
import { orderProviders } from "@waifucave/moss-protocol/provider-order";
import { withSavedKey } from "@waifucave/moss-plugin-sdk/saved-key";
import { arrangeBots, pinBot, placeBot, type OrderedBot, type OrderOfBots } from "@waifucave/moss-protocol/bot-order";
import { AccessIcons, KeptFileId, MessageId, MessageReactions, MessageReply, pairingRemovalOf, pairJoinNotice, type LibraryItem, UnlockEntries, type UnlockAbout } from "@waifucave/moss-protocol";
import {
  ACTIVITY_STATES, CardPlacement, CORE_EVENT_NOTIFICATION, NDJSON_MAX_LINE_BYTES, PICTURE_FRAME_NOTIFICATION, STAGE_IMAGE_B64_MAX_LENGTH, STREAM_EVENT_NOTIFICATION, UNATTENDED_CARD_TIMEOUT_MS,
  type ActivityState, type ActivityView, type AgentBackendView, type BotRecordView, type BotSummary, type MessageDisposition, type MossSessionEvent, type PictureView, type RoutineView, type SessionView,
} from "@waifucave/moss-protocol";
import { CLIENT_ERR, RpcCallError } from "./client";
import { MAIN_WINDOW_ID } from "./identity";
import { oneLine } from "@waifucave/moss-protocol/status-line";
import { isForkedTask, sessionMotion, type AtWork, type ScreenUse } from "@waifucave/moss-protocol";
import type { SealedFrames } from "./sealed";
import { cardQuestion, sealedEscape } from "./sealed-pages";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { talkCommandOf, type TalkCommand } from "./voice";
import { type AnswerBubble, QuestionLog } from "./questions";
import type { TabEvent, TabLite } from "./take-over";
import { asName, type HeldBubble, type OpenedReplyFile } from "../shared/view";
import { sessionKey } from "../shared/basic-reply";
import { SETTINGS_CALLS } from "./settings-calls";
import type { FileName } from "./shown-files";
import type {
  Attachment, Warning, CodingSessionNow, NotificationKey, NotificationSwitches, BotEdit, BotRecordRow, BotRow, BotsRunRow, BotSetting, CardRow, ConnectionKind, MemoryFileRow, ModelRow, ProviderRow, SandboxRow, ScreenGrantsRow, CliPathRow, SettingsView, SetupRow, ConversationPage, Message, MessageDelivery, MossView, NoticeRow, PairingRow, RelayRow, Piece, PieceState, PictureFrameView, PictureRow, PluginRow, RoutineEdit, RoutineTrigger, RoutineNew, RoutineRow, RoutineStart, ToolRow,
} from "../shared/view";

import { notifierOf } from "../../../desktop/src/main/notification-settings";

/** The pauses before the tries that follow a setup read which got no answer in time (a read already waited 10 s): four more tries. */
export const SETUP_REREAD_WAITS: readonly number[] = [2_000, 5_000, 10_000, 30_000];

export interface EngineClient {
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}

/** The lease's shape as MOSS reads it (`main.get`'s and `lease_changed`'s `lease`): who holds it, as this computer
 *  knows them (`heldBy`), and whether the handshake service could be reached (`state`). */
export interface LeaseNow {
  holder?: string | null;
  heldBy?: { kind: "self" } | { kind: "computer"; computer: string } | { kind: "unknown" } | null;
  state?: string;
}

/** Who runs the bots, for the list's quiet line: name this environment while it runs them; the other computer when it
 *  runs them and can be reached; paused when it can't. A holder this computer doesn't know still counts, unnamed. */
export function botsRunOf(lease: LeaseNow | undefined, here = "this environment"): BotsRunRow | undefined {
  if (lease === undefined) return undefined;
  if (lease.heldBy?.kind === "self") return { state: "running", name: here };
  const name = lease.heldBy?.kind === "computer" ? lease.heldBy.computer : undefined;
  if (lease.state === "unreachable") return { state: "paused", ...(name !== undefined ? { name } : {}) };
  if (lease.heldBy?.kind === "computer") return { state: "running", name: name! };
  if (lease.heldBy?.kind === "unknown" && typeof lease.holder === "string" && lease.holder !== "") return { state: "running" };
  return undefined;
}

/** What MOSS reads of the settings list (`settings.list`) for itself; the pages read the rest through `settingsCall`. */
interface ListedSettings { computers?: { computer: string; self: boolean; entries?: { id: string; title: string; help?: string; value?: unknown; choices?: { value: unknown; title: string }[]; change: string }[] }[] }

/** A lease event's lease, read defensively (an older engine's shape never breaks the list). */
export function leaseOf(raw: unknown): LeaseNow | undefined {
  const l = (raw ?? {}) as LeaseNow;
  if (typeof l.state !== "string" && l.heldBy === undefined && typeof l.holder !== "string") return undefined;
  return l;
}

/** The areas whose events MOSS follows (of `sessions`, the routines' list alone: `routines_changed`). */
export const MOSS_EVENT_AREAS = ["bots", "sessions", "activity", "approvals", "surfaces", "plugins", "host", "release", "devices", "computers", "app", "browser", "screen"] as const;

/** Whether an error is the engine's "not served yet" (a method with no handler). */
export function notServed(err: unknown): boolean {
  return err instanceof RpcCallError && err.code === -32601;
}

/** One bot conversation event as a message, or undefined for what the window doesn't show as a bubble. The text stays
 *  text: it is drawn as a text node, never as markup. */
export function messageOf(e: Record<string, unknown>, bubbleOf?: (e: Record<string, unknown>) => AnswerBubble | undefined, botName?: (id: string) => string | undefined): Message | undefined {
  const seq = typeof e.seq === "number" ? e.seq : undefined;
  const at = typeof e.ts === "number" ? e.ts : 0;
  const id = `${String(e.sessionId ?? "s")}:${seq ?? at}`;
  const m = messageBody(e, id, at, bubbleOf, botName);
  if (m === undefined) return undefined;
  // The message as the log first showed it: its seq (a later delivery change names it) and whether it waits for the next turn
  // (the engine's `disposition`, the protocol's `MessageDisposition`).
  const queued: MessageDisposition = "queued";
  return { ...m, ...(seq !== undefined ? { seq } : {}), ...talkOf(e), ...(e.disposition === queued ? { delivery: { state: "queued" as const } } : {}) };
}

/** What became of a message of a bot's conversation, as its event has it (the protocol's `MessageStamp`): its id, what it answers, its reactions, whether it was corrected. */
function talkOf(e: Record<string, unknown>): Partial<Message> {
  if (typeof e.message !== "string") return {};
  return {
    message: e.message, ...replyOf(e), ...reactionsOf(e.reactions), ...(typeof e.edited === "number" ? { edited: true as const } : {}),
  };
}

/** Which message one answers, by the id it has in the window, and how that one begins. */
function replyOf(e: Record<string, unknown>): Pick<Message, "replyTo" | "replied" | "replyOn" | "thread"> {
  const to = MessageReply.safeParse(e.replyTo);
  if (!to.success) return {};
  const { message, thread, said, on } = to.data, here = (id: string): string => `${String(e.sessionId ?? "s")}:${/^m(\d+)-/.exec(id)![1]!}`;
  return {
    replyTo: here(message), thread: here(thread),
    ...(said === undefined ? {} : { replied: { from: said.by === "bot" ? "bot" as const : "user" as const, text: said.text, ...(said.files !== undefined ? { files: said.files } : {}), ...(said.takenBack === true ? { takenBack: true as const } : {}) } }),
    ...(on === undefined ? {} : { replyOn: { message, piece: on.piece, ...(on.words === undefined ? {} : { words: on.words }) } }),
  };
}

function reactionsOf(v: unknown): Pick<Message, "reaction" | "ownReactions"> {
  const r = MessageReactions.safeParse(v ?? {});
  if (!r.success) return {};
  const { bot, person, pieces = person === undefined ? {} : { "0": person } } = r.data;
  return { ...(bot !== undefined ? { reaction: bot } : {}), ...(Object.keys(pieces).length > 0 ? { ownReactions: pieces } : {}) };
}

/** A bot's message naming a connector's page (MCP Apps, `MessagePerson`'s `page`): the call it was drawn for and the connector's name, for
 *  whoever can't open it. Read with care: a log may come from another environment's own engine, of a version that shapes it otherwise. */
function pageOf(e: Record<string, unknown>): { callId: string; from: string } | undefined {
  const p = e.page as { callId?: unknown; from?: unknown } | undefined;
  return typeof p === "object" && p !== null && typeof p.callId === "string" && p.callId !== "" && p.callId.length <= 256 && typeof p.from === "string" && p.from !== "" ? { callId: p.callId, from: p.from.slice(0, 255) } : undefined;
}

/** A reply's file entries (`files` on its `assistant_message`, or a `reply_files` event) as attachments: a
 *  picture with its preview draws inline, any other file as a chip. Only an entry that parses whole is carried. */
function replyAttachmentsOf(v: unknown, seq: number | undefined): Attachment[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Attachment[] = [];
  for (const f of v) {
    if (f === null || typeof f !== "object") continue;
    const r = f as { n?: unknown; name?: unknown; kind?: unknown; state?: unknown; preview?: unknown; file?: unknown; title?: unknown; caption?: unknown };
    if (typeof r.n !== "number" || typeof r.name !== "string" || r.name === "" || (r.kind !== "picture" && r.kind !== "file")) continue;
    out.push({
      name: r.name.slice(0, 255),
      kind: r.kind === "picture" ? "image" : "file",
      n: r.n,
      ...(seq !== undefined ? { seq } : {}),
      ...(typeof r.state === "string" ? { state: r.state } : {}),
      ...(typeof r.preview === "string" && r.preview !== "" ? { preview: `data:image/jpeg;base64,${r.preview}` } : {}),
      ...(typeof r.file === "string" && r.file !== "" ? { kept: r.file } : {}),
      ...(typeof r.title === "string" && r.title.trim() !== "" ? { title: r.title.slice(0, 200) } : {}),
      ...(typeof r.caption === "string" && r.caption.trim() !== "" ? { caption: r.caption.slice(0, 500) } : {}),
    });
  }
  return out.length === 0 ? undefined : out;
}

/** The picture of a file the person sent, where the engine made one, as a reply's files have it. */
// The person's attachment is the Library snapshot recorded on that message. Only its opaque id leaves main.
function sentIdentity(raw: unknown) {
  const kept = KeptFileId.safeParse(raw);
  return kept.success ? { library: "k." + kept.data } : {};
}
const sentPreview = (p: unknown): { preview?: string } => (typeof p === "string" && p !== "" ? { preview: `data:image/jpeg;base64,${p}` } : {});

function boundedMessage(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = "\n\n" + windowText("moss.bots.report.shortened");
  return text.slice(0, limit - end.length).replace(/[\uD800-\uDBFF]$/, "") + end;
}

function messageBody(e: Record<string, unknown>, id: string, at: number, bubbleOf?: (e: Record<string, unknown>) => AnswerBubble | undefined, botName?: (id: string) => string | undefined): Message | undefined {
  if (e.type === "user_message" && typeof e.text === "string") {
    const files = Array.isArray(e.files) ? (e.files as { path?: unknown; file?: unknown; preview?: unknown }[]).flatMap((f) => typeof f.path === "string" ? [{ name: baseName(f.path), kind: "file" as const, ...sentIdentity(f.file), ...sentPreview(f.preview) }] : []) : [];
    const images = Array.isArray(e.images) ? (e.images as { n?: unknown; path?: unknown; file?: unknown; width?: unknown; height?: unknown; preview?: unknown }[]).flatMap((f) => typeof f.path === "string" ? [{ name: baseName(f.path), kind: "image" as const, ...sentIdentity(f.file), ...(typeof f.n === "number" ? { sent: f.n } : {}), ...(typeof f.width === "number" && typeof f.height === "number" ? { width: f.width, height: f.height } : {}), ...sentPreview(f.preview) }] : []) : [];
    const all = [...files, ...images];
    // The person's answer or skip of a bot's question: the bubble is drawn from the question's own record (the engine marks the message).
    const said = typeof e.answersQuestion === "string" ? bubbleOf?.(e) : undefined;
    if (said !== undefined) return { id, from: "user", text: said.text, answered: said.answered, ...(said.quoted !== undefined ? { quoted: said.quoted } : {}), ...(said.call !== undefined ? { answers: said.call } : {}), at };
    return { id, from: "user", text: stripTokens(e.text), at, ...(all.length > 0 ? { files: all } : {}) };
  }
  if (e.type === "assistant_message" && typeof e.text === "string" && (e.text.trim() !== "" || pageOf(e) !== undefined)) {
    const files = replyAttachmentsOf(e.files, typeof e.seq === "number" ? e.seq : undefined), page = pageOf(e);
    return { id, from: "bot", text: e.text, at, ...(files !== undefined ? { files } : {}), ...(page !== undefined ? { page } : {}) };
  }
  // The files one `send_file` call showed: a bubble of chips (and its caption), no words of its own.
  if (e.type === "reply_files") {
    const files = replyAttachmentsOf(e.files, typeof e.seq === "number" ? e.seq : undefined);
    if (files === undefined) return undefined;
    const caption = typeof e.caption === "string" && e.caption.trim() !== "" ? e.caption.trim().slice(0, 500) : undefined;
    return { id, from: "bot", text: "", at, files, ...(caption !== undefined ? { replyCaption: caption } : {}) };
  }
  // Where a message stood that the bot took back.
  if (e.type === "message_gone") return { id, from: e.by === "person" ? "user" : "bot", text: "", at, takenBack: true };
  if (e.type === "agent_error" && typeof e.message === "string") {
    const shorten = e.code === "malformed_request" || e.code === "context_overflow";
    const retry = e.code === undefined || ["server", "network", "request_conflict", "process_death", "connection_closed", "protocol_decode"].includes(String(e.code));
    const detail = (e.code === "malformed_request" || e.code === "history_still_invalid") && typeof e.detail === "string" ? e.detail.slice(0, 300) : undefined;
    return { id, from: "note", text: e.message.trim() ? boundedMessage(e.message, 500) : windowText("moss.bots.failure.unknown"), at, why: true, failed: true,
      ...(typeof e.code === "string" ? { failureCode: e.code } : {}),
      ...(detail ? { failureDetail: detail } : {}), ...(shorten ? { recovery: "shorten" } : retry ? {} : { recovery: "none" }) };
  }
  // The runtime's own warning: that the conversation can't be saved any more, for one.
  if (e.type === "continuity_warning" && e.warning === "runtime_notice" && typeof e.text === "string" && e.text.trim() !== "") return { id, from: "note", text: boundedMessage(saidWords(e.text.trim()), 2_000), at };
  if (e.type === "continuity_warning" && e.warning === "project_rules_unfinished" && typeof e.text === "string") return { id, from: "note", text: toldWords(toldFrom(e.told), e.text), at };
  const told = toldFrom(e.told), keyed = told === undefined ? {} : { told };
  // No internet: the model MOSS runs itself answered, or the message waits. The window says these by their kind (`noticeText`), so they go as they came.
  if (e.type === "continuity_warning" && (e.warning === "local_model" || e.warning === "waiting_for_internet" || e.warning === "waiting_for_allowance" || e.warning === "model_ended") && typeof e.text === "string") return { id, from: "note", text: e.text.slice(0, 500), at, warning: e.warning, ...keyed };
  // A turn that ended in an error: the conversation's note, with Try again while it is the last thing there.
  if (e.type === "turn_completed" && e.stopReason === "error") return { id: `${id}:failed`, from: "note", text: windowText("moss.bots.engine.errorTurn"), at, failed: true };
  // What other hands put in the conversation: a coding agent's report, another bot's, a session's or a plugin's message, a note.
  // Never a tool call. The sender's name is the engine's own word for it, shortened; a text can be empty (the card still says it).
  const body = typeof e.text === "string" ? boundedMessage(e.text, 20_000) : "";
  if (e.type === "agent_finished") {
    const who = agentName(e.backend);
    const end = AGENT_ENDS[typeof e.stopReason === "string" ? e.stopReason : ""] ?? AGENT_ENDS.ended!;
    return { id, from: "report", text: body, at, report: { title: `${who} ${end.phrase}`, tone: end.tone, markdown: true } };
  }
  if (e.type === "agent_message") return { id, from: "report", text: body, at, report: { title: windowText("moss.bots.engine.fromAgent"), tone: "quiet", markdown: true } };
  if (e.type === "bot_message") {
    const from = typeof e.from === "string" ? e.from : "";
    const name = (from !== "" ? botName?.(from) : undefined) ?? windowText("moss.bots.report.unnamedBot");
    return { id, from: "report", text: body, at, report: { title: windowText("moss.bots.report.from", { name: name.slice(0, 80) }), tone: "quiet", markdown: true } };
  }
  if (e.type === "session_message") return { id, from: "report", text: body, at, report: { title: windowText("moss.bots.engine.fromSession"), tone: "quiet", markdown: true } };
  if (e.type === "plugin_message") {
    const from = e.from as { pluginId?: unknown; sender?: unknown } | undefined;
    const sender = typeof from?.sender === "string" && from.sender !== "" ? ` · ${from.sender.slice(0, 120)}` : "";
    const plugin = typeof from?.pluginId === "string" && from.pluginId !== "" ? from.pluginId.slice(0, 80) : windowText("moss.bots.report.unnamedPlugin");
    // A plugin wrote it: plain text, as a plugin's note is.
    return { id, from: "report", text: body, at, report: { title: windowText("moss.bots.report.from", { name: `${plugin}${sender}` }), tone: "quiet", markdown: false } };
  }
  // A coding agent the bot started is up: its session's block, as the bot's own, where it stands in the chat. One that wasn't started
  // (`agent_start_refused`) is for the bot, which says itself what the person should know (the owner, 2026-12-24).
  if (e.type === "agent_opened") {
    if (!sessionKey(e.agent)) return undefined;
    const title = typeof e.title === "string" ? e.title.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120) : "";
    return { id, from: "bot", text: `\`\`\`moss-bot\n${JSON.stringify({ type: "session", id: e.agent, title: title !== "" ? title : agentName(e.backend).replace(/^./, (c) => c.toUpperCase()) })}\n\`\`\``, at, opened: e.agent };
  }
  if (e.type === "note") {
    // What became of a command the person answered: the card was theirs to answer, and no line in the chat follows it (the owner, 2026-12-27).
    if (typeof e.approval === "object" && e.approval !== null) return undefined;
    const label = typeof e.label === "string" ? e.label.trim().slice(0, 120) : "";
    const said = body.trim();
    if (said === "" && label === "") return undefined;
    if ((e.from as { kind?: unknown } | undefined)?.kind === "core") {
      if (label === "Saved secret" && /^[A-Za-z0-9._-]{1,96}$/.test(said)) return { id, from: "note", text: said, at, savedSecret: said };
      // The person's plan is nearly used up: no bot says it.
      if (label === "Paused by itself" && said !== "") return { id, from: "note", text: said.slice(0, 500), at, warning: "plan", ...keyed };
      // An older engine still sends the person two that only its bot needs.
      if (label === "Plugin stopped" || label.startsWith("Earlier on ")) return undefined;
    }
    return { id, from: "note", text: boundedMessage(label !== "" && said !== "" ? `${label}: ${said}` : label !== "" ? label : said, 2_200), at };
  }
  return undefined;
}

/** The seqs a `turn_started.messages` or a `message_delivery.messages` names: numbers, or a record holding one as `seq`. */
function seqsOf(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): number[] => {
    const n = typeof x === "number" && Number.isFinite(x) ? x : (x as { seq?: unknown } | null)?.seq;
    return typeof n === "number" && Number.isFinite(n) ? [n] : [];
  });
}

/** What the engine's later events said about messages already shown, for one session: a turn that starts with a message and
 *  a `message_delivery` of `taken` clear its Queued mark, `waiting` puts it back, `not_delivered` says why. The latest event
 *  (by its own seq) wins, whichever page of the log it was read with. In a bot's conversation a message also changes by being
 *  corrected, reacted to or taken back; a page has it as it stands then, so only what comes after changes it. */
/** A pairing with an environment that was removed, as the person reads it (`PAIRING_NEW_KEY` and its two). */
function pairingRemovalWords(reason: string): string | undefined {
  const which = pairingRemovalOf(reason);
  return which === undefined ? undefined : windowText(which === "newKey" ? "moss.bots.pairNewKey" : which === "removedThere" ? "moss.bots.pairRemovedThere" : "moss.bots.pairOtherRemoved");
}

export class DeliveryLog {
  private said = new Map<number, { at: number; delivery: MessageDelivery | "taken_back" | "gone" | null }>();
  /** The small pictures of what the person sent (`picture_preview`), by their message; made after it, so a message shown before them comes again. */
  private pictures = new Map<number, Map<number, string>>();
  private shown = new Map<number, Message>();

  /** An event that may change how messages stand; the messages already shown that changed, as they now read. */
  change(e: Record<string, unknown>): Message[] {
    const at = typeof e.seq === "number" ? e.seq : 0;
    if (e.type === "picture_preview") {
      if (typeof e.message !== "number" || typeof e.n !== "number" || typeof e.preview !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(e.preview)) return [];
      const of = this.pictures.get(e.message) ?? new Map<number, string>();
      of.set(e.n, `data:image/jpeg;base64,${e.preview}`);
      this.pictures.delete(e.message);
      this.pictures.set(e.message, of);
      if (this.pictures.size > 200) this.pictures.delete(this.pictures.keys().next().value!);
      const m = this.shown.get(e.message);
      return m === undefined ? [] : [this.apply(m)];
    }
    const state = e.state as Extract<MossSessionEvent, { type: "message_delivery" }>["state"] | undefined;
    if (e.type === "message_changed" || e.type === "message_reaction") return this.became(e);
    let delivery: MessageDelivery | "taken_back" | null;
    if (e.type === "turn_started") delivery = null;
    else if (e.type === "message_delivery" && state === "taken") delivery = null;
    else if (e.type === "message_delivery" && state === "waiting") delivery = { state: "queued" };
    else if (e.type === "message_delivery" && state === "not_delivered" && e.takenBack === true) delivery = "taken_back";
    else if (e.type === "message_delivery" && state === "not_delivered") {
      const why = typeof e.why === "string" ? e.why.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 500) : "";
      delivery = { state: "not_delivered", ...(why !== "" ? { why } : {}) };
    } else return [];
    const out: Message[] = [];
    for (const [i, n] of seqsOf(e.messages).entries()) {
      const before = this.said.get(n);
      if (before !== undefined && before.at > at) continue;
      // A turn's start only lifts a mark; it never says a message was dropped or put back. A bot's message goes with its files, which leave no trace.
      this.said.set(n, { at, delivery: delivery === "taken_back" && i > 0 && typeof e.message === "string" ? "gone" : delivery });
      if (this.said.size > 4_000) this.said.delete(this.said.keys().next().value!);
      const m = this.shown.get(n);
      if (m === undefined) continue;
      const next = this.apply(m);
      if (JSON.stringify(next) !== JSON.stringify(m)) out.push(next);
    }
    return out;
  }

  /** A message corrected or reacted to. */
  private became(e: Record<string, unknown>): Message[] {
    const at = typeof e.of === "number" ? this.shown.get(e.of) : undefined;
    // By its id where it stands at another place here; the files sent with it have the same one, and it is never they that change.
    const same = at?.message === e.message ? [] : [...this.shown.values()].filter((x) => x.message !== undefined && x.message === e.message);
    const m = at?.message === e.message ? at : same.find((x) => x.text !== "") ?? same[0];
    if (m?.seq === undefined || m.takenBack === true) return [];
    let next: Message;
    if (e.type === "message_changed") {
      if (typeof e.text !== "string") return [];
      const filesOnly = m.text === "" && m.files !== undefined;
      next = { ...m, ...(filesOnly ? { replyCaption: e.text } : { text: e.text }), edited: true };
    } else {
      const { reaction, ownReactions = {}, ...rest } = m, piece = typeof e.piece === "string" ? e.piece : "0", { [piece]: _before, ...others } = ownReactions;
      const own = e.by === "bot" ? ownReactions : { ...others, ...(typeof e.emoji === "string" ? { [piece]: e.emoji } : {}) }, bots = e.by !== "bot" ? reaction : typeof e.emoji === "string" ? e.emoji : undefined;
      next = { ...rest, ...(bots !== undefined ? { reaction: bots } : {}), ...(Object.keys(own).length > 0 ? { ownReactions: own } : {}) };
    }
    this.keep(next);
    return [next];
  }

  /** A message as it stands now, and remembered so a later change can name it. */
  apply(m: Message): Message {
    if (m.seq === undefined) return m;
    const said = this.said.get(m.seq);
    const { delivery: _first, ...rest } = m;
    let stands: Message;
    if (said === undefined) stands = m;
    else if (said.delivery === null) stands = rest;
    else if (said.delivery === "gone") stands = { ...rest, gone: true };
    else if (said.delivery === "taken_back") stands = { id: m.id, from: m.from, text: "", at: m.at, seq: m.seq, ...(m.message !== undefined ? { message: m.message } : {}), ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}), takenBack: true };
    else stands = { ...rest, delivery: said.delivery };
    const small = this.pictures.get(m.seq);
    const next: Message = small === undefined || m.from !== "user" || m.files === undefined ? stands
      : { ...stands, files: m.files.map((f) => { const p = f.sent === undefined ? undefined : small.get(f.sent); return p === undefined ? f : { ...f, preview: p }; }) };
    this.keep(next);
    return next;
  }

  /** The engine's id of the message shown at `seq`. */
  idAt(seq: number): string | undefined { return this.shown.get(seq)?.message; }

  private keep(m: Message): void {
    this.shown.delete(m.seq!);
    this.shown.set(m.seq!, m);
    if (this.shown.size > 1_000) this.shown.delete(this.shown.keys().next().value!);
  }
}

/** The seqs the engine shows what a computer set aside under while it waits to be copied (core `EARLIER_SHOWN_BASE`). */
export const EARLIER_SHOWN_BASE = 2 ** 50;

/** What a conversation's messages already shown were, by id, so a sign that the engine's log of it was set back on this
 *  computer (another computer runs the bot now, and this one's own part was set aside for it) is seen: a message at a seq
 *  this window holds that isn't the one it holds (the runner's records take the places this computer's had), or one the
 *  engine shows from what was set aside that this window never read. The window then reads the conversation again. */
export class RebaseWatch {
  private held = new Map<string, string>();

  /** A message read on a page: remembered. */
  read(m: Message): void {
    this.keep(m.id, sigOf(m));
  }

  /** A message heard live: true when the window must read the conversation again. */
  heard(m: Message): boolean {
    if (m.seq === undefined) return false;
    const was = this.held.get(m.id);
    if (was === undefined) {
      this.keep(m.id, sigOf(m));
      return m.seq >= EARLIER_SHOWN_BASE;
    }
    return was !== sigOf(m);
  }

  clear(): void {
    this.held.clear();
  }

  private keep(id: string, sig: string): void {
    this.held.delete(id);
    this.held.set(id, sig);
    if (this.held.size > 4_000) this.held.delete(this.held.keys().next().value!);
  }
}

function sigOf(m: Message): string {
  return `${m.from}\u0000${m.at}`;
}

/** How a coding agent's end reads after its name (the same words MOSS Code's conversation uses), and how the card is tinted. */
const AGENT_ENDS: Record<string, { phrase: string; tone: "ok" | "bad" | "quiet" }> = {
  end_turn: { phrase: "finished", tone: "ok" },
  stopped: { phrase: "was stopped", tone: "quiet" },
  cancelled: { phrase: "was stopped", tone: "quiet" },
  aborted: { phrase: "was stopped", tone: "quiet" },
  refusal: { phrase: "declined (the model refused)", tone: "bad" },
  stalled: { phrase: "stopped making progress", tone: "bad" },
  "sign-in": { phrase: "needs sign-in", tone: "bad" },
  crashed: { phrase: "crashed", tone: "bad" },
  error: { phrase: "failed", tone: "bad" },
  ended: { phrase: "ended", tone: "quiet" },
};

/** What a coding session is doing, in a word (the phones' own words); undefined for one that hasn't been asked anything yet. */
export function sessionWord(s: Pick<SessionView, "status" | "waiting" | "needsYou">): string | undefined {
  if ((s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0) return sessionStates["moss.bots.session.needsYou"];
  const motion = sessionMotion(s);
  return motion === "running" ? sessionStates["moss.bots.session.running"] : motion === "waiting" ? sessionStates["moss.bots.session.waiting"] : s.status === "failed" ? sessionStates["moss.bots.session.failed"] : s.status === "stopped" ? sessionStates["moss.bots.session.stopped"] : s.status === "idle" ? sessionStates["moss.bots.session.done"] : undefined;
}

/** A coding agent's name in a report: its backend's id as the engine sent it, or a generic fallback. */
function agentName(backend: unknown): string {
  return typeof backend === "string" && backend.trim() !== "" ? backend.trim().slice(0, 60) : windowText("moss.bots.report.unnamedAgent");
}

/** A path's last segment: an attachment card shows the file's name alone. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p !== "");
  return (parts[parts.length - 1] ?? path).slice(0, 200);
}

/** The `[File #n]` and `[Image #n]` tokens in the person's own words: the attachment card stands in for them. */
function stripTokens(text: string): string {
  return text.replace(/\s*\[(?:File|Image) #\d+\]\s*/g, " ").trim();
}

/** A name the engine sent as text or as a table of languages: the window's language, else its English. */
export function textOf(t: string | ({ en: string } & Readonly<Record<string, string>>), lang = windowLanguage()): string {
  return typeof t === "string" ? t : t[lang] ?? t[lang.split("-")[0]!] ?? t.en;
}

/** A routine's triggers in a few words. */
export function scheduleOf(r: Pick<RoutineView, "triggers">): string {
  const words = r.triggers.map((t) => t.summary.trim()).filter((s) => s !== "");
  return words.length === 0 ? windowText("moss.bots.report.noTrigger") : words.join(" · ").slice(0, 200);
}

/** How long a change of what starts a routine may take: the plugin looks first whether it can work. */
const TRIGGER_CHECK_MS = 120_000;

/** The values of a trigger's fields, kept to text and to what `routine.edit` and `routine.create` take. */
function triggerValuesOf(v: unknown): RoutineEdit["trigger"] {
  const t = v as { type?: unknown; fields?: unknown } | null | undefined;
  if (typeof t?.type !== "string" || t.type === "" || t.type.length > 64 || typeof t.fields !== "object" || t.fields === null || Array.isArray(t.fields)) return undefined;
  const fields = Object.entries(t.fields).filter((e): e is [string, string] => e[0] !== "" && e[0].length <= 64 && typeof e[1] === "string").slice(0, 16).map(([k, x]) => [k, x.trim().slice(0, 4096)]);
  return { type: t.type, fields: Object.fromEntries(fields) as Record<string, string> };
}

/** The window's routine change, kept to the fields `routine.edit` takes and their sizes; undefined when nothing is left. */
export function routineEditOf(v: unknown): RoutineEdit | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  const out: RoutineEdit = {};
  const text = (x: unknown, max: number) => (typeof x === "string" && x.trim() !== "" ? x.trim().slice(0, max) : undefined);
  const name = text(p.name, 200);
  const schedule = text(p.schedule, 200);
  const instructions = text(p.instructions, 60_000);
  if (name !== undefined) out.name = name;
  if (schedule !== undefined) out.schedule = schedule;
  if (instructions !== undefined) out.instructions = instructions;
  const trigger = triggerValuesOf(p.trigger);
  if (trigger !== undefined && Object.keys(trigger.fields).length > 0) out.trigger = trigger;
  if (typeof p.paused === "boolean") out.paused = p.paused;
  if (p.thread === "main" || p.thread === "fork" || p.thread === "new") out.thread = p.thread;
  return Object.keys(out).length === 0 ? undefined : out;
}

/** A routine the window asks for, kept as an edit is; undefined while its name, its instructions or what starts it is missing, and with two starts. */
export function routineNewOf(v: unknown): RoutineNew | undefined {
  const e = routineEditOf(v);
  if (e?.name === undefined || e.instructions === undefined) return undefined;
  // (A trigger may have no field, or none filled in.)
  const { schedule } = e, trigger = triggerValuesOf((v as { trigger?: unknown }).trigger), made = { name: e.name, instructions: e.instructions, ...(e.thread !== undefined ? { thread: e.thread } : {}) };
  if (schedule !== undefined) return trigger === undefined ? { ...made, schedule } : undefined;
  return trigger === undefined ? undefined : { ...made, trigger };
}

/** What MOSS says when the engine gave up starting the background host (MOSS Code's `host-down`, MOSS's own words). */
export const HOST_DOWN_NOTICE = "MOSS's background part couldn't start: it tried several times and stopped. The message pill and plugins' parts on the screen are off; this window works as usual. Quit and open MOSS again to try once more.";

/** A routine as the side panel shows it. */
export function routineRowOf(x: RoutineView): RoutineRow {
  const spec = x.triggers.find((t) => t.type === "schedule")?.summary, only = x.triggers.length === 1 ? x.triggers[0]!.type : undefined;
  return {
    id: x.id, name: x.name, schedule: scheduleOf(x), paused: x.state !== "active", state: x.state,
    ...(x.pausedWhy !== undefined ? { pausedWhy: x.pausedWhy } : {}), ...(x.once === true ? { once: true as const } : {}),
    // (An environment whose MOSS is older says only whether it knows the conversation.)
    thread: x.thread === "main" || x.thread === "fork" ? x.thread : x.thread === undefined && x.chat === true ? "fork" : "new",
    ...(x.zone !== undefined ? { zone: x.zone } : {}), ...(x.lately !== undefined ? { lately: x.lately } : {}), ...(x.made !== undefined ? { made: x.made } : {}),
    ...(spec !== undefined ? { scheduleSpec: spec } : only !== undefined && only !== "webhook" ? { trigger: only } : {}),
    ...(x.nextRunAt !== undefined ? { nextRunAt: x.nextRunAt } : {}),
  };
}

const WARNINGS: ReadonlySet<Warning> = new Set<Warning>(["waiting_for_internet", "local_model", "waiting_for_allowance", "plan", "model_ended"]);
/** The pieces read at connect that are read again until they answer. */
const LIST_KEYS = ["bots", "summaries", "activity", "cards", "talk", "host", "setup", "notices"] as const;
type ListKey = (typeof LIST_KEYS)[number];
const emptyListed = (): Record<ListKey, boolean> => ({ bots: false, summaries: false, activity: false, cards: false, talk: false, host: false, setup: false, notices: false });

export class MossEngine {
  private client: EngineClient | undefined;
  private connection: MossView["connection"] = { kind: "connecting" };
  private engineRelease: string | undefined;
  /** The home's setup as the engine last said it (`setup.state`), for the setup guide; absent until it answers. */
  private setupNow: SetupRow | undefined;
  private readonly pieces: Partial<Record<Piece, PieceState>> = {};
  private records = new Map<string, BotRecordView>();
  private summaries = new Map<string, BotSummary>();
  /** The person's own order of their bots (`bot.order`), and whether this connection heard it change (then newer than an answer). */
  private order: OrderOfBots = { pinned: [] };
  private heardOrder = false;
  /** Our own changes on their way: until the last one is kept, what the engine says of an earlier one is old. */
  private orderSends = 0;
  private activity = new Map<string, ActivityView>();
  /** The pending cards MOSS knows (ids, bots, kinds), and where the router put each. */
  private cards = new Map<string, { id: string; bot?: string; session?: string; kind: string; change?: string; origin?: string; mine?: true; small?: true; away?: string }>();
  private placements = new Map<string, CardPlacement>();
  /** The cards a `card_placed` event placed on this connection (an event always wins over a `card.placement` answer,
   *  which may have been taken before it), and the cards resolved on it (a late answer never brings one back): MOSS
   *  Code's PlacementBook rule. A new connection starts both afresh. */
  private placedByEvent = new Set<string>();
  /** Bots removed on this connection (`bot_record_removed`): a snapshot answer never brings one back. */
  private removedBots = new Set<string>();
  private resolvedCards = new Set<string>();
  private viewListeners = new Set<(v: MossView) => void>();
  /** The background host as the engine last said (`host.status`, `host_changed`): whether it gave up starting it. */
  private hostGaveUp = false;
  /** The background host is there: it tells the person of what waits while no window is open. */
  private hostHere = false;
  private messageListeners = new Set<(bot: string, m: Message) => void>();
  /** The window reads a bot's conversation again (`RebaseWatch`). */
  private resetListeners = new Set<(bot: string) => void>();
  /** Per session, what its messages already shown were (`RebaseWatch`). */
  private rebases = new Map<string, RebaseWatch>();
  private frameListeners = new Set<(f: PictureFrameView) => void>();
  /** What the open bot is doing, in the engine's words (`turn_step`), until its turn ends. */
  private steps = new Map<string, string | null>();
  /** The whole bubbles of the answer the open bot is writing (`reply_bubble`), until the answer is there or its turn ends. */
  private coming = new Map<string, Message>();
  /** Which bot's main session is which, for the conversation's live events. */
  private sessionBot = new Map<string, string>();
  /** What later events said about each session's messages already shown (delivery marks). */
  private deliveries = new Map<string, DeliveryLog>();
  /** The live pictures this window follows: stream → picture id. */
  private streams = new Map<string, string>();
  private openingPictures = new Map<string, object>();
  /** The bot and publisher of each picture this window listed (`pictures`), for taking a bot's browser tab over. */
  private pictureOf = new Map<string, { bot: string; publisher: string }>();
  /** The tab events (`tab_changed`, `tab_closed`) the engine sends the app, for the take-over. */
  private tabListeners = new Set<(e: TabEvent) => void>();
  /** The engine's `stream.event` notifications for the streams this window opened (a remote screen's), and the connection's end. */
  private streamEventListeners = new Set<(method: string, params: unknown) => void>();
  private connectionLostListeners = new Set<() => void>();
  /** The engine's own views of tabs this window opened for the take-over: their pictures are not the window's. */
  private viewStreams = new Set<string>();
  /** A stream's latest frame that came before `picture.open`'s answer named it (the engine sends the picture's latest frame
   *  at once, and a still picture sends no other): kept until the answer comes, a few streams at most. */
  private early = new Map<string, PictureFrameView & { stream: string }>();
  private emitTimer: ReturnType<typeof setTimeout> | undefined;
  /** The bots' questions (`AskUserQuestion`): which wait, and how each ended. */
  private questions = new QuestionLog();
  /** The bot session the window follows live now. */
  private attached: string | undefined;
  /** Only the last conversation opened can change the live subscription. Paging and search don't open one. */
  private opening = 0;
  /** The highest event seq heard (or read) on the attached session: a reconnect attaches again from there. */
  private attachedSeq: number | undefined;
  /** The pairing the person started in Settings (the engine's steps fill it in), and how often the devices changed. */
  private secretPrompts: NonNullable<MossView["secretPrompts"]> = [];
  private promptVersion = 0;
  private async refreshPrompts() {
    const client = this.client;
    const version = ++this.promptVersion;
    const r = await client?.request<{ prompts: NonNullable<MossView["secretPrompts"]> }>("secret.pending", {}, 5000).catch(() => undefined);
    if (client === this.client && version === this.promptVersion) {
      this.secretPrompts = r?.prompts ?? [];
      this.changed();
    }
  }

  async submitSecret(request: string, value: string | null) {
    if (!this.secretPrompts.some(p => p.request === request)) return false;
    try {
      const r = await this.client?.request<{ saved: boolean }>("secret.submit", { request, value }, 15000);
      return !!r && (value === null || r.saved);
    } catch { return false; }
    finally { void this.refreshPrompts(); }
  }

  private chatPairResult: MossView["chatPairResult"];
  private pairingNow: { id: string; row: PairingRow } | undefined;
  private devicesRev = 0;
  /** Counts the changes to any environment's settings (here, on another device, or by a bot): an open Settings reads them again. */
  private settingsRev = 0;
  private botsRev = 0;
  private language?: string;
  private languageRevision = 0;
  private routinesRev = 0;
  private readonly deviceRows = new Map<string, string>();
  private connectedOnce = false;

  private deviceKey(d: { name?: unknown; kind?: unknown; apps?: unknown; isThis?: unknown; online?: unknown; lastSeenAt?: unknown }): string {
    return JSON.stringify([d.name, d.kind, d.apps, !!d.isThis, !!d.online, d.online ? undefined : d.lastSeenAt]);
  }
  /** The lease as the engine last said it (`main.get`, then `lease_changed`): who runs the bots, as this computer knows them. */
  private localEnvironment: string | undefined;
  private leaseNow: LeaseNow | undefined;
  private authReadTimer: ReturnType<typeof setTimeout> | undefined;
  /** The engine's notices for the person (`notices.list`, then `notice_changed`), by id. */
  private notices = new Map<string, NoticeRow>();
  /** The voice plugin's talk command, from the plugins' declarations (voice.ts `talkCommandOf`). */
  private talk: TalkCommand = { why: "Talking waits for the engine's voice plugin list." };
  /** Whether the person is currently holding talk (mic button or shortcut). */
  private speaking = false;
  private talkSeq = 0;
  private saidOfTalk: { bot: string; why: string; words?: string; settings?: "microphone" | "voice"; n: number } | undefined;

  /** The three lists the window draws (bots, summaries, activity) and whether each was read on this connection. A list
   *  whose first read failed, timed out or wasn't served yet is read again (`rereadUnlisted`) until it answers. */
  private listed: Record<ListKey, boolean> = emptyListed();
  /** The pieces whose read failed and was said once (one log line per piece per failure streak, not one per try). */
  private failingSaid = new Set<string>();
  /** Notices an event set or removed on this connection, and whether `host_changed` was heard: a list answer taken before
   *  them never overwrites them. A talk or setup read that is not the latest asked is dropped (`seq`). */
  private noticeEvents = new Set<string>();
  private hostEvent = false;
  private leaseEvent = false;
  private seq = { talk: 0, setup: 0 };
  private pluginBatch?: { client: EngineClient; voice: boolean };

  // One socket read can carry many changes. Supersede old answers immediately, but ask
  // for the lists once, after all the notifications in this read have been delivered.
  private pluginsChanged(voice: boolean): void {
    const client = this.client;
    if (!client) return;
    this.seq.setup++;
    if (voice) this.seq.talk++;
    if (this.pluginBatch?.client === client) {
      this.pluginBatch.voice ||= voice;
      return;
    }
    const batch = this.pluginBatch = { client, voice };
    queueMicrotask(() => {
      if (this.pluginBatch !== batch) return;
      this.pluginBatch = undefined;
      if (this.client !== client) return;
      if (batch.voice) void this.loadTalk();
      this.setupAgain();
    });
  }
  /** What the events set on this connection: a snapshot answer that comes later never overwrites these, and never brings
   *  back a bot `removedBots` names. */
  private heardBots = new Set<string>();
  private heardSummaries = new Set<string>();
  private heardActivity = new Set<string>();
  /** The reads of the three lists under way: one at a time for each. */
  private reading = new Map<string, Promise<boolean>>();
  /** The one re-reading loop of the current connection; a new connection replaces it and the old one ends at its next wake. */
  private rereadToken: object | undefined;
  /** The tries of the setup read after a change (`setupAgain`): the newest change's token, and its pause between tries. */
  private setupToken: object | undefined;
  private setupTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly sealed: SealedFrames, private readonly log: (line: string) => void = () => {}, private readonly rereadWaits: readonly number[] = [500, 1_000, 2_000, 5_000, 10_000, 30_000], private readonly setupWaits: readonly number[] = SETUP_REREAD_WAITS) {}

  // ---------------------------------------------------------------------------------------------
  // The view
  // ---------------------------------------------------------------------------------------------

  view(): MossView {
    const bots: BotRow[] = [...this.records.values()].map((r) => {
      const s = this.summaries.get(r.id);
      const a = this.activity.get(r.id);
      const mood: ActivityState = a !== undefined && (ACTIVITY_STATES as readonly string[]).includes(a.state) ? a.state : "idle";
      return {
        id: r.id, name: textOf(r.name), ...(r.face !== undefined ? { face: r.face } : {}), ...(r.portrait !== undefined ? { portrait: r.portrait } : {}), mood,
        ...(mood === "working" && a?.tool !== undefined ? { tool: a.tool } : {}),
        ...(this.steps.has(r.id) ? { step: this.steps.get(r.id)! } : {}),
        ...(s?.last !== undefined ? { last: s.last } : {}), unread: s?.unread === true,
        ...(r.madeBy.kind === "default" ? { default: true as const } : {}),
      };
    });
    // The pinned ones on top; the others newest activity first, as a list of conversations is, until the person moves one.
    const byId = new Map(bots.map((b) => [b.id, b] as const)), { pinned, others } = arrangeBots(this.ordered(), this.order);
    bots.splice(0, bots.length, ...pinned.map((b) => ({ ...byId.get(b.id)!, pinned: true })), ...others.map((b) => byId.get(b.id)!));
    const cards: CardRow[] = [];
    for (const c of this.cards.values()) {
      if (!this.sealed.isPending(c.id)) continue;
      const p = this.placements.get(c.id);
      if (p === undefined || (p.kind !== "conversation" && p.kind !== "strip") || p.program !== "moss" || p.window !== MAIN_WINDOW_ID) continue;
      cards.push({ id: c.id, ...(c.bot !== undefined ? { bot: c.bot } : {}), ...(c.session !== undefined ? { session: c.session } : {}), kind: c.kind, ...(c.kind === "change" && c.origin === "user" && c.change === "device-add" ? { own: true as const } : {}), ...(c.mine === true ? { mine: true as const } : {}), ...(c.kind === "change" && (c.change === "local-model" || c.change === "default-model") ? { short: true as const } : {}), ...(c.small === true ? { small: true as const } : {}), ...(c.away !== undefined ? { away: c.away } : {}), title: sealedEscape(cardQuestion(this.sealed.get(c.id) ?? { fields: {} })), place: p.kind });
    }
    const talk = "command" in this.talk ? { ready: true as const, ...(this.speaking ? { speaking: true } : {}), ...(this.saidOfTalk !== undefined ? { said: { ...this.saidOfTalk, why: saidWords(this.saidOfTalk.why) } } : {}) } : { ready: false as const, why: saidWords(this.talk.why) };
    // The engine's offer to copy an old install's home comes first: the setup guide waits while it is pending.
    const copyOffered = [...this.cards.values()].some((c) => c.change === "home-copy" && this.sealed.isPending(c.id));
    const botsRun = botsRunOf(this.leaseNow, this.localEnvironment);
    return { connection: this.connection.reason === undefined ? this.connection : { ...this.connection, reason: saidWords(this.connection.reason) }, ...(this.updateNow !== undefined ? { update: this.updateNow } : {}), ...(this.language ? { language: this.language } : {}), pieces: { ...this.pieces }, ...(this.listed.bots ? {} : { botsLoading: true as const }), bots, cards, talk, ...(botsRun !== undefined ? { botsRun } : {}), ...(this.atWork.length > 0 ? { atWork: this.atWork } : {}), ...(this.smallNow ? { small: true as const } : {}), ...(this.setupNow !== undefined && !copyOffered ? { setup: this.setupNow } : {}), ...(this.secretPrompts.length ? { secretPrompts: this.secretPrompts } : {}), ...(this.pairingNow !== undefined ? { pairing: { ...this.pairingNow.row, ...(this.pairingNow.row.ended !== undefined ? { ended: saidWords(this.pairingNow.row.ended) } : {}) } } : {}), ...(this.chatPairResult ? { chatPairResult: { ...this.chatPairResult, ...(this.chatPairResult.ended !== undefined ? { ended: saidWords(this.chatPairResult.ended) } : {}) } } : {}), ...(this.devicesRev > 0 ? { devicesRev: this.devicesRev } : {}), ...(this.settingsRev > 0 ? { settingsRev: this.settingsRev } : {}), ...(this.botsRev > 0 ? { botsRev: this.botsRev } : {}), ...(this.routinesRev > 0 ? { routinesRev: this.routinesRev } : {}), ...(copyOffered ? { setupWaits: true as const } : {}), ...(this.engineRelease !== undefined ? { engine: this.engineRelease } : {}), ...(this.releaseNotice !== undefined ? { notice: this.releaseNotice } : this.hostGaveUp ? { notice: saidWords(HOST_DOWN_NOTICE) } : {}), ...(this.notices.size > 0 ? { notices: this.noticeView() } : {}) };
  }

  /** The notices newest first, with how many are unseen. The window says them in its language (`toldWords`). */
  private noticeView(): { unseen: number; items: NoticeRow[] } {
    const items = [...this.notices.values()].sort((a, b) => b.at - a.at);
    return { unseen: items.filter((n) => !n.seen).length, items: items.map((n) => (n.warning !== undefined ? n : { ...n, text: saidWords(n.text), ...(n.said === undefined ? {} : { said: saidWords(n.said) }) })) };
  }

  /** How many pending cards MOSS knows that the router hasn't placed yet (anywhere): the smoke run waits for none. */
  unplacedCards(): number {
    let n = 0;
    for (const c of this.cards.values()) if (this.sealed.isPending(c.id) && !this.placements.has(c.id)) n++;
    return n;
  }

  /** The bot whose session asks, for a card that isn't about what the person started: its conversation shows the card. */
  botAsking(card: string): string | undefined { const c = this.cards.get(card); return c?.mine !== true && c?.bot !== undefined && this.hasBot(c.bot) ? c.bot : undefined; }

  /** Hears each time the cards that wait are known anew (a connection's first list). */
  onCardsListed(fn: () => void): () => void {
    this.cardsListedListeners.add(fn);
    return () => this.cardsListedListeners.delete(fn);
  }
  private cardsListedListeners = new Set<() => void>();

  /** Whether a card still waits for its answer. */
  cardWaits(id: string): boolean { return this.sealed.isPending(id); }

  /** A card waits, and MOSS is the one to say it (`tellsOwn`; the engine's own notices don't, `notifierTells`, or nobody there shows them): when MOSS's window is not in
   *  front, MOSS leaves the window as it is and shows a silent notification instead. */
  onOwnChange(fn: (id: string, notice?: { title: string; body: string }, botName?: string) => void): () => void {
    this.ownChangeListeners.add(fn);
    return () => this.ownChangeListeners.delete(fn);
  }
  private ownChangeListeners = new Set<(id: string, notice?: { title: string; body: string }, botName?: string) => void>();

  /** A placement heard (an event or a snapshot). One notification for each card: MOSS's goes when another program tells it. */
  private placedAt(id: string): void {
    if (!this.cards.has(id)) return;
    if (!this.tellsOwn(id)) { for (const l of this.ownElsewhereListeners) l(id); return; }
    if (this.sealed.isPending(id)) this.tellOwnChange(id);
  }

  /** Whether MOSS says with a notification that a card waits: one in its window, and with no window open where the engine names MOSS (an older engine
   *  names nobody: MOSS then, without a background host). */
  tellsOwn(id: string): boolean {
    const place = this.placements.get(id);
    if (place?.kind === "strip" || place?.kind === "conversation") return place.program === "moss";
    return place?.kind === "elsewhere" && (place.tells !== undefined ? place.tells === "moss" : !this.hostHere);
  }
  onOwnChangeElsewhere(fn: (id: string) => void): () => void {
    this.ownElsewhereListeners.add(fn);
    return () => this.ownElsewhereListeners.delete(fn);
  }
  private ownElsewhereListeners = new Set<(id: string) => void>();

  private tellOwnChange(id: string): void {
    const bot = this.cards.get(id)?.bot, record = bot === undefined ? undefined : this.records.get(bot);
    const card = this.sealed.get(id), notice = pairJoinNotice(card?.fields ?? {}, joinWords);
    const place = this.placements.get(id);
    // (With neither the background host nor MOSS Code there, nobody shows the engine's own notice: it names MOSS then.)
    if (notice === undefined && card !== undefined && notifierTells(card) && !(place !== undefined && "tells" in place && place.tells === "moss")) return;
    for (const l of this.ownChangeListeners) l(id, notice, record === undefined ? undefined : textOf(record.name));
  }

  private hostHeard(p: unknown): void {
    const h = (p ?? {}) as { state?: unknown; gaveUp?: unknown };
    if (typeof h.state !== "string") return;
    const had = this.hostHere;
    this.hostHere = h.state !== "absent" && h.state !== "stopped";
    // The host that would have told of the cards is gone: those that wait for a window are told here.
    if (had && !this.hostHere) for (const [id, place] of this.placements) if (place.kind === "elsewhere") this.placedAt(id);
    const gaveUp = h.state === "absent" && h.gaveUp === true;
    if (gaveUp !== this.hostGaveUp) {
      this.hostGaveUp = gaveUp;
      this.log(gaveUp ? "host: the engine gave up starting the host (MOSS says so in its window)" : "host: the host is back");
      this.changed();
    }
  }

  onView(fn: (v: MossView) => void): () => void {
    this.viewListeners.add(fn);
    return () => this.viewListeners.delete(fn);
  }

  onMessage(fn: (bot: string, m: Message) => void): () => void {
    this.messageListeners.add(fn);
    return () => this.messageListeners.delete(fn);
  }

  /** A bot's conversation must be read again: the engine's log of it was set back here (`RebaseWatch`). */
  onConversationReset(fn: (bot: string) => void): () => void {
    this.resetListeners.add(fn);
    return () => this.resetListeners.delete(fn);
  }

  private rebaseOf(session: string): RebaseWatch {
    let w = this.rebases.get(session);
    if (w === undefined) { w = new RebaseWatch(); this.rebases.set(session, w); }
    return w;
  }

  /** One request to the engine, for the take-over (rejects with the engine's refusal; an engine not connected rejects too). */
  async request<T = unknown>(method: string, params: unknown, timeoutMs = 10_000): Promise<T> {
    const client = this.client;
    if (client === undefined) throw new Error("MOSS isn't connected to its engine.");
    return client.request<T>(method, params, timeoutMs);
  }

  /** The bot and publisher behind a picture `pictures` listed. */
  pictureInfo(id: string): { bot: string; publisher: string } | undefined {
    return this.pictureOf.get(id);
  }

  /** The engine's notifications of the streams this window opened (`stream.event`). */
  onStreamEvent(fn: (method: string, params: unknown) => void): () => void {
    this.streamEventListeners.add(fn);
    return () => this.streamEventListeners.delete(fn);
  }

  /** The connection to the engine ended (a reconnect is a new one: the streams of the old are gone). */
  onConnectionLost(fn: () => void): () => void {
    this.connectionLostListeners.add(fn);
    return () => this.connectionLostListeners.delete(fn);
  }

  onTab(fn: (e: TabEvent) => void): () => void {
    this.tabListeners.add(fn);
    return () => this.tabListeners.delete(fn);
  }

  /** A view stream the take-over opened (`browser.view.open`): its frames are left alone. */
  viewStream(stream: string, open: boolean): void {
    if (open) this.viewStreams.add(stream); else this.viewStreams.delete(stream);
  }

  onPictureFrame(fn: (f: PictureFrameView) => void): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  /** Changes are folded into one view a beat later. */
  private changed(): void {
    if (this.emitTimer !== undefined) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      const v = this.view();
      for (const l of this.viewListeners) l(v);
    }, 16);
  }

  /** One release's notice while connected (lane PK: a newer app brings a newer engine, and this MOSS updates itself), or none. */
  private releaseNotice: string | undefined;
  setReleaseNotice(text: string | undefined): void {
    if (text === this.releaseNotice) return;
    this.releaseNotice = text;
    this.changed();
  }

  /** The downloaded update that waits for the person's press, or none. */
  private updateNow: MossView["update"];
  setUpdate(update: MossView["update"]): void {
    if (JSON.stringify(update) === JSON.stringify(this.updateNow)) return;
    this.updateNow = update;
    this.changed();
  }

  setConnection(kind: ConnectionKind, reason?: string, engine?: string, more: Pick<MossView["connection"], "title" | "asks"> = {}): void {
    this.connection = { kind, ...(reason !== undefined ? { reason } : {}), ...more };
    if (engine !== undefined) this.engineRelease = engine;
    if (kind !== "connected") {
      const had = this.client !== undefined;
      this.client = undefined;
      this.secretPrompts = [];
      this.atWork = [];
      this.screenUses = [];
      this.stopSetupTries();
      if (had) for (const l of [...this.connectionLostListeners]) l();
    } else this.settingsRev++; // What the window read of the engine before is read again: another engine may answer now.
    this.changed();
  }

  /** The placement of a card, for the press path's stacking rule: the router's word alone. */
  placementOf(id: string): CardPlacement | undefined {
    return this.placements.get(id);
  }

  /** A bot this window knows: presence names only those. */
  hasBot(id: string): boolean {
    return this.records.has(id);
  }

  private piece(p: Piece, s: PieceState): void {
    if (this.pieces[p] === s) return;
    this.pieces[p] = s;
    this.changed();
  }

  /** Runs one read for a piece: its answer, or undefined with the piece marked waiting (not served) or failed. */
  private async read<T>(p: Piece, method: string, params: unknown = {}): Promise<T | undefined> {
    const client = this.client;
    if (client === undefined) return undefined;
    try {
      const r = await client.request<T>(method, params, 10_000);
      // An answer that comes after the connection was replaced or closed is the old connection's.
      if (client !== this.client) return undefined;
      this.piece(p, "ready");
      this.failingSaid.delete(method);
      return r;
    } catch (err) {
      if (client !== this.client) return undefined;
      this.piece(p, notServed(err) ? "waiting" : "failed");
      if (!notServed(err) && !this.failingSaid.has(method)) { this.failingSaid.add(method); this.notTaken(method, err); }
      return undefined;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // A connection
  // ---------------------------------------------------------------------------------------------

  /** A new connection: follow the events, then read every piece afresh (a reconnect re-reads `card.placement`, since
   *  `card_placed` is transient and a placement made while MOSS was away is in no event it will hear). */
  async attach(client: EngineClient): Promise<void> {
    this.pluginBatch = undefined;
    this.client = client;
    this.orderSends = 0;
    // The conversation that was open stays open: it is attached again below, from the last event seen, on the new connection.
    const reopen = this.attached !== undefined ? { session: this.attached, since: this.attachedSeq } : undefined;
    const opening = ++this.opening;
    this.attached = undefined;
    this.attachedSeq = undefined;
    this.placements.clear();
    this.placedByEvent.clear();
    this.removedBots.clear();
    this.resolvedCards.clear();
    this.listed = emptyListed();
    this.failingSaid.clear();
    this.noticeEvents.clear();
    this.hostEvent = false;
    this.leaseEvent = false;
    this.heardBots.clear();
    this.heardOrder = false;
    this.heardSummaries.clear();
    this.heardActivity.clear();
    this.reading.clear();
    this.rereadToken = undefined;
    this.stopSetupTries();
    await client.request("events.subscribe", { areas: MOSS_EVENT_AREAS }, 10_000).catch((err: unknown) => this.log(`engine: events.subscribe failed (${err instanceof Error ? err.message.slice(0, 120) : "error"})`));
    void this.refreshPrompts();
    // Never let an earlier read undo a language pick made while connecting.
    const languageRevision = ++this.languageRevision;
    void client.request<{ language?: string }>("ui.settings", {}, 10_000).then((settings) => {
      if (this.client !== client || languageRevision !== this.languageRevision) return;
      this.language = typeof settings?.language === "string" ? settings.language : undefined;
      this.changed();
    }, () => undefined);
    void this.loadAtWork(client);
    void this.loadScreenUse(client);
    this.deviceRows.clear();
    if (this.connectedOnce) this.devicesRev++;
    this.connectedOnce = true;
    if (reopen !== undefined && opening === this.opening && client === this.client) {
      // The engine replays what came after `since` as events on this connection: what was missed while away is drawn once (the window
      // keeps a message by its id).
      this.attached = reopen.session;
      this.attachedSeq = reopen.since;
      await client.request("session.attach", { id: reopen.session, ...(reopen.since !== undefined ? { since: reopen.since } : {}) }, 10_000).catch(() => undefined);
    }
    await Promise.all(LIST_KEYS.map((k) => this.load(k)));
    await this.loadLease();
    this.rereadUnlisted(client);
    this.changed();
  }

  /** Reads again, on a growing wait, each list whose read at connect failed, timed out or wasn't served yet (an engine
   *  just started makes its bot side a few seconds after it listens), until all three answer. One loop for the
   *  connection, one read of a list at a time; it ends when the connection is replaced or closed. */
  private rereadUnlisted(client: EngineClient): void {
    const missing = (): boolean => LIST_KEYS.some((k) => !this.listed[k]);
    if (!missing()) return;
    const token = {};
    this.rereadToken = token;
    const live = (): boolean => this.rereadToken === token && this.client === client;
    void (async () => {
      for (let attempt = 0; missing(); attempt++) {
        const wait = this.rereadWaits[Math.min(attempt, this.rereadWaits.length - 1)] ?? 30_000;
        await new Promise<void>((res) => { const t = setTimeout(res, wait); (t as { unref?: () => void }).unref?.(); });
        for (const k of LIST_KEYS) {
          if (!live()) return;
          if (!this.listed[k]) await this.load(k);
        }
        if (!live()) return;
        this.changed();
      }
    })();
  }

  /** One piece's read, with one log line when it fails and none for the tries after it, until it answers. */
  private async load(k: ListKey): Promise<boolean> {
    const ok = await (k === "bots" ? this.loadBots() : k === "summaries" ? this.loadSummaries() : k === "activity" ? this.loadActivity() : k === "cards" ? this.loadCards() : k === "talk" ? this.loadTalk() : k === "host" ? this.loadHost() : k === "setup" ? this.loadSetup() : this.loadNotices());
    if (ok) this.failingSaid.delete(k);
    else if (this.client !== undefined && !this.failingSaid.has(k)) { this.failingSaid.add(k); this.log(`engine: ${k} failed (asked again until it answers)`); }
    return ok;
  }

  /** One read of a list at a time: a call while one is under way gets that one's result. */
  private once(key: string, fn: () => Promise<boolean>): Promise<boolean> {
    const cur = this.reading.get(key);
    if (cur !== undefined) return cur;
    const p: Promise<boolean> = fn().finally(() => { if (this.reading.get(key) === p) this.reading.delete(key); });
    this.reading.set(key, p);
    return p;
  }

  /** The engine's notices at connect (a change before the subscription would be missed); none from an older engine. */
  private async loadNotices(): Promise<boolean> {
    const r = await this.ask<{ notices?: unknown }>("notices.list");
    if (r === undefined) return false;
    const heard = this.notices;
    this.notices = new Map();
    for (const n of Array.isArray(r.notices) ? r.notices : []) {
      const id = (n as { id?: unknown } | null)?.id;
      if (typeof id === "string" && this.noticeEvents.has(id)) continue;
      this.noticeHeard(n, false);
    }
    for (const id of this.noticeEvents) { const h = heard.get(id); if (h !== undefined) this.notices.set(id, h); }
    this.listed.notices = true;
    return true;
  }

  /** One request on the current connection: its answer, or none when it failed or the connection changed meanwhile. */
  private async ask<T>(method: string, params: unknown = {}): Promise<T | undefined> {
    const client = this.client;
    if (client === undefined) return undefined;
    const r = await client.request<T>(method, params, 10_000).catch(() => undefined);
    return client === this.client ? r : undefined;
  }

  /** One notice as the engine sent it, kept (or, `gone`, let go) as the window's row: the sentence and where as plain text. */
  private noticeHeard(raw: unknown, gone: boolean): void {
    const n = (raw ?? {}) as { id?: unknown; kind?: unknown; text?: unknown; where?: { computer?: unknown; folder?: unknown; file?: unknown; bot?: unknown }; at?: unknown; count?: unknown; more?: unknown; seen?: unknown; warning?: unknown; said?: unknown; told?: unknown };
    if (typeof n.id !== "string") return;
    if (gone) { this.notices.delete(n.id); return; }
    if (typeof n.text !== "string" || typeof n.at !== "number") return;
    // Each name is a value, quoted and cut in the middle: never part of MOSS's sentence.
    const where = [n.where?.computer, n.where?.folder, n.where?.file, n.where?.bot].filter((x): x is string => typeof x === "string" && x !== "").map((x) => asName(x)).join(" · ");
    const review = process.platform === "win32" && n.kind === "peer-folder-unchecked" && typeof n.where?.folder === "string" && n.where.folder !== "";
    const told = toldIn(n.told);
    this.notices.set(n.id, { id: n.id, text: n.text, ...(review ? { reviewFolder: true } : {}), ...(where !== "" ? { where } : {}), at: n.at, count: typeof n.count === "number" && n.count > 1 ? n.count : 1, ...(typeof n.more === "number" && n.more > 0 ? { more: n.more } : {}),
      ...(WARNINGS.has(n.warning as Warning) ? { warning: n.warning as Warning } : {}), ...(typeof n.said === "string" ? { said: n.said.slice(0, 500) } : {}), ...(told === undefined ? {} : { told }), seen: n.seen === true });
  }

  /** Marks one notice seen, or every one (`id` left out): the person's click in the window. */
  async noticesSeen(id?: string): Promise<boolean> {
    const r = await this.act("notices.seen", id === undefined ? {} : { id }, windowText("moss.bots.actions.noticeRead"));
    return r.ok;
  }

  /** Removes one notice, or every one: the person's click in the window. */
  async noticesDismiss(id?: string): Promise<boolean> {
    const r = await this.act("notices.dismiss", id === undefined ? {} : { id }, windowText("moss.bots.actions.noticeDismiss"));
    return r.ok;
  }

  async reviewFolder(id: string): Promise<boolean> {
    if (!this.notices.get(id)?.reviewFolder) return false;
    const r = await this.act("computer.peerFolders.review", { id }, windowText("moss.bots.actions.checkFolder"), UNATTENDED_CARD_TIMEOUT_MS + 10_000);
    // Not now is a successful answer too. Only the engine's gone event removes the notice.
    return r.ok;
  }

  /** The talk command the microphone runs now, or why there is none. */
  talkCommand(): TalkCommand {
    return this.talk;
  }

  /** Marks whether the person is currently speaking via the talk hold. */
  setSpeaking(speaking: boolean): void {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    // A new hold puts away what the last one came to.
    if (speaking) this.saidOfTalk = undefined;
    this.changed();
  }

  /** What became of a hold, shown at the message box of its bot: why it came to nothing (`words`: what he said, put into the box when it couldn't be sent; `settings`: where he can change it,
   *  the system's page of the microphone or Settings' own Voice page), that it is being written down; none, once it was sent. */
  talkSaid(said: { bot: string; why: string; words?: string; settings?: "microphone" | "voice" } | undefined): void {
    if (said === undefined && this.saidOfTalk === undefined) return;
    if (said !== undefined && said.words === undefined && this.saidOfTalk?.bot === said.bot && this.saidOfTalk.why === said.why) return;
    this.saidOfTalk = said === undefined ? undefined : { ...said, n: ++this.talkSeq };
    this.changed();
  }

  /** The line of a press that waited goes; any other line stays. */
  talkWaitOver(lines: readonly string[]): void {
    if (this.saidOfTalk !== undefined && lines.includes(this.saidOfTalk.why)) this.talkSaid(undefined);
  }

  /** Reads which plugin fills the voice point and its held command (again at each plugin change). */
  private async loadTalk(): Promise<boolean> {
    const mine = ++this.seq.talk;
    const [points, commands] = await Promise.all([
      this.ask<{ points: { point: string; declaredBy: string; active?: { pluginId: string } }[] }>("point.active.list"),
      this.ask<{ commands: { name: string; pluginId: string; hold?: true }[] }>("command.list"),
    ]);
    // Dropped when the connection changed (both answers are then none) or a newer read was asked since.
    if (mine !== this.seq.talk || this.client === undefined) return false;
    const next = talkCommandOf(points?.points, commands?.commands);
    if (JSON.stringify(next) !== JSON.stringify(this.talk)) {
      this.talk = next;
      this.log("command" in next ? `voice: the talk command is ${next.command} (${next.pluginId})` : `voice: no talk command (${next.why})`);
      this.changed();
    }
    const ok = points !== undefined && commands !== undefined;
    if (ok) this.listed.talk = true;
    return ok;
  }

  /** Who runs the bots at connect (`main.get`); a `lease_changed` before the subscription would be missed, so an
   *  event heard on this connection is newer than this answer. None from an older engine. */
  private async loadLease(): Promise<void> {
    const [r, list] = await Promise.all([
      this.ask<{ lease?: unknown }>("main.get"),
      this.ask<{ computers?: { link?: string; name: string }[] }>("computer.list"),
    ]);
    this.localEnvironment = list?.computers?.find((c) => c.link === "self")?.name;
    const lease = leaseOf(r?.lease);
    if (lease !== undefined && this.leaseEvent !== true) this.leaseNow = lease;
  }

  /** The host's state at connect (a `host_changed` before the subscription would be missed); none from an older engine. */
  private async loadHost(): Promise<boolean> {
    const r = await this.ask<unknown>("host.status");
    if (r === undefined) return false;
    // A `host_changed` heard on this connection is newer than this answer.
    if (!this.hostEvent) this.hostHeard(r);
    this.listed.host = true;
    return true;
  }

  private loadBots(): Promise<boolean> {
    return this.once("bots", async () => {
      const r = await this.read<{ bots: BotRecordView[] }>("bots", "bot.records");
      if (r === undefined) return false;
      // The answer may have been taken before an event this connection heard: a bot removed since stays removed, and a
      // record an event set is newer than the answer's.
      const next = new Map<string, BotRecordView>();
      for (const b of r.bots) if (!this.removedBots.has(b.id)) next.set(b.id, this.heardBots.has(b.id) ? this.records.get(b.id) ?? b : b);
      for (const id of this.heardBots) { const h = this.records.get(id); if (h !== undefined && !next.has(id) && !this.removedBots.has(id)) next.set(id, h); }
      await this.loadOrder();
      this.records = next;
      this.sessionBot = new Map([...next.values()].map((b) => [b.mainSession, b.id]));
      this.listed.bots = true;
      return true;
    });
  }

  private loadSummaries(): Promise<boolean> {
    return this.once("summaries", async () => {
      const r = await this.read<{ summaries: BotSummary[] }>("summaries", "bot.summaries");
      if (r === undefined) return false;
      const next = new Map(r.summaries.filter((s) => !this.removedBots.has(s.id)).map((s) => [s.id, this.heardSummaries.has(s.id) ? this.summaries.get(s.id) ?? s : s] as const));
      for (const id of this.heardSummaries) { const h = this.summaries.get(id); if (h !== undefined && !next.has(id)) next.set(id, h); }
      this.summaries = next;
      this.listed.summaries = true;
      return true;
    });
  }

  private loadActivity(): Promise<boolean> {
    return this.once("activity", async () => {
      const r = await this.read<{ activity: ActivityView[] }>("activity", "activity.list", { kind: "bots" });
      if (r === undefined) return false;
      const mine = r.activity.filter((a) => a.subject.kind === "bots" && !this.removedBots.has(a.subject.id));
      const next = new Map(mine.map((a) => [a.subject.id, this.heardActivity.has(a.subject.id) ? this.activity.get(a.subject.id) ?? a : a] as const));
      for (const id of this.heardActivity) { const h = this.activity.get(id); if (h !== undefined && !next.has(id)) next.set(id, h); }
      this.activity = next;
      this.listed.activity = true;
      return true;
    });
  }

  private async loadCards(): Promise<boolean> {
    const listed = await this.ask<{ cards?: unknown[] }>("card.list");
    // A card an event resolved on this connection never comes back from a list taken before it.
    for (const c of listed?.cards ?? []) { const id = (c as { id?: unknown } | null)?.id; if (typeof id === "string" && this.resolvedCards.has(id)) continue; this.cardArrived(c); }
    const placed = await this.loadPlacements();
    const ok = listed !== undefined && placed;
    if (ok) { this.listed.cards = true; for (const l of this.cardsListedListeners) l(); }
    return ok;
  }

  /** The router's snapshot: it fills in only the cards no event has placed and none resolved, on the connection that
   *  asked (an answer that comes after a reconnect is the old connection's, and is dropped). */
  private async loadPlacements(): Promise<boolean> {
    const client = this.client;
    const r = await this.read<{ placements: { card: string; place: unknown }[] }>("router", "card.placement", {});
    if (r === undefined || client !== this.client) return false;
    for (const p of r.placements) {
      if (this.placedByEvent.has(p.card) || this.resolvedCards.has(p.card)) continue;
      const place = CardPlacement.safeParse(p.place);
      if (place.success) { this.placements.set(p.card, place.data); this.placedAt(p.card); }
    }
    return true;
  }

  /** Remembers a card in a bounded set (the oldest goes first). */
  private static remember(set: Set<string>, id: string): void {
    set.delete(id);
    set.add(id);
    if (set.size > 512) set.delete(set.values().next().value!);
  }

  /** The icons of the apps cards ask about, from the environment whose card it is (`settings.icon`). */
  readonly appIcons = new AccessIcons(async (computer, id) => (await this.ask<{ png?: unknown }>("settings.icon", { computer, id }))?.png);

  readonly #unlocks = new UnlockEntries(async (card) => (await this.ask<{ card: UnlockAbout | null }>("unlock.about", { card }))?.card);

  private cardArrived(card: unknown): void {
    this.sealed.unlocks = this.#unlocks;
    this.sealed.fromCore(card);
    this.sealed.unlocks.want(card as { id?: unknown; accessRow?: unknown });
    this.appIcons.want(card as { accessRow?: unknown; computer?: unknown });
    const c = card as { id?: unknown; bot?: unknown; session?: unknown; kind?: unknown; change?: unknown; origin?: unknown; access?: unknown; away?: unknown };
    if (typeof c?.id !== "string") return;
    this.cards.set(c.id, { id: c.id, ...(personsCard(c as CardStart) ? { mine: true as const } : {}), ...(typeof c.origin === "string" ? { origin: c.origin } : {}), ...(typeof c.bot === "string" ? { bot: c.bot } : {}), ...(c.kind === "agent-permission" && typeof c.session === "string" ? { session: c.session } : {}), kind: typeof c.kind === "string" ? c.kind : "tool", ...(c.access !== undefined ? { small: true as const } : {}), ...(typeof c.away === "string" ? { away: c.away.slice(0, 80) } : {}), ...(typeof c.change === "string" ? { change: c.change } : {}) });
    // Placement can arrive before card_requested. The snapshot deliberately
    // skips event-owned placements, so finish the notification decision here.
    const place = this.placements.get(c.id);
    if (place) this.placedAt(c.id);
  }

  /** The engine's notifications on MOSS's connection: core events and picture frames. */
  notification(method: string, params: unknown): void {
    if (method === PICTURE_FRAME_NOTIFICATION) return this.frame(params);
    if (method === STREAM_EVENT_NOTIFICATION) { for (const l of [...this.streamEventListeners]) l(method, params); return; }
    if (method === "event") return this.sessionEvent(params);
    if (method !== CORE_EVENT_NOTIFICATION) return;
    const e = params as Record<string, unknown>;
    switch (e?.type) {
      case "bot_record_changed": {
        const b = e.bot as BotRecordView;
        if (typeof b?.id !== "string") return;
        this.records.set(b.id, b);
        this.sessionBot.set(b.mainSession, b.id);
        this.removedBots.delete(b.id);
        this.heardBots.add(b.id);
        this.botsRev++;
        break;
      }
      // A bot's conversation the person deleted: it opens again under the same id, empty, before the engine answers the next
      // request, so what is shown of it is read again. A reconnect follows the new one from its start.
      case "session_removed": {
        const id = typeof e.id === "string" ? e.id : "", bot = this.sessionBot.get(id);
        if (bot === undefined) return;
        this.deliveries.delete(id);
        this.rebases.delete(id);
        this.coming.delete(bot);
        this.steps.delete(bot);
        if (this.attached === id) this.attachedSeq = undefined;
        for (const l of this.resetListeners) l(bot);
        break;
      }
      case "bot_record_removed":
        if (typeof e.id === "string") { this.records.delete(e.id); this.summaries.delete(e.id); this.activity.delete(e.id); this.heardBots.delete(e.id); this.heardSummaries.delete(e.id); this.heardActivity.delete(e.id); MossEngine.remember(this.removedBots, e.id); this.botsRev++; }
        break;
      case "bot_order_changed":
        if (this.orderSends === 0 && Array.isArray((e.order as OrderOfBots | undefined)?.pinned)) { this.order = e.order as OrderOfBots; this.heardOrder = true; }
        break;
      case "bot_summary_changed": {
        const s = e.summary as BotSummary;
        if (typeof s?.id === "string") { this.summaries.set(s.id, s); this.heardSummaries.add(s.id); }
        break;
      }
      case "activity_changed": {
        const a = e.activity as ActivityView;
        if (a?.subject?.kind === "bots") { this.activity.set(a.subject.id, a); this.heardActivity.add(a.subject.id); }
        break;
      }
      case "card_requested":
        this.cardArrived(e.card);
        // A card heard before its placement: ask the router where it goes (its `card_placed` may come first or not at all).
        void this.loadPlacements().then(() => this.changed());
        break;
      case "card_resolved":
        if (typeof e.id === "string") {
          this.sealed.resolvedOutcome(e.id, (typeof e.outcome === "string" ? e.outcome : "cancelled") as "approved");
          this.cards.delete(e.id);
          this.placements.delete(e.id);
          MossEngine.remember(this.resolvedCards, e.id);
        }
        break;
      case "computers_at_work_changed":
        if (Array.isArray(e.list)) { this.atWork = e.list as AtWork[]; this.heardAtWork = true; }
        break;
      case "computers_screen_use_changed": this.screenUse(e); this.heardScreenUse = true; break;
      case "screen_work_changed": for (const fn of this.workListeners) fn(e as unknown as Parameters<typeof fn>[0]); break;
      case "secret_prompts_changed": void this.refreshPrompts(); break;
      case "pairing_changed":
        this.pairingStep(e);
        break;
      case "device_changed": {
        const d = e.device as { id?: string; name?: string } | undefined;
        if (typeof d?.id === "string") {
          const key = this.deviceKey(d);
          if (this.deviceRows.get(d.id) === key) return;
          this.deviceRows.set(d.id, key);
        }
        this.devicesRev++;
        break;
      }
      case "settings_changed":
        this.settingsRev++;
        if (Array.isArray(e.ids) && !e.ids.includes("computers.mode") && !e.ids.includes("computer.level")) break;
        this.devicesRev++;
        break;
      case "routines_changed":
        this.routinesRev++;
        break;
      case "ui_settings_changed": {
        const lang = (e.settings as { language?: unknown } | undefined)?.language;
        this.languageRevision++;
        this.language = typeof lang === "string" ? lang : undefined;
        this.settingsRev++;
        break;
      }
      case "tool_settings_changed":
        this.settingsRev++;
        break;
      case "device_removed":
        if (typeof e.id === "string") this.deviceRows.delete(e.id);
        this.devicesRev++;
        break;
      case "computer_changed": {
        const c = e.computer as { link?: string; name?: string } | undefined;
        if (c?.link === "self" && c.name) this.localEnvironment = c.name;
        break;
      }
      case "lease_changed": {
        // Who runs the bots moved (a takeover, a hand-over, the service out of reach): the list's quiet line follows.
        const lease = leaseOf(e.lease);
        if (lease !== undefined) { this.leaseNow = lease; this.leaseEvent = true; }
        break;
      }
      case "account_changed":
        // The account signed in or out (here, or by its sign-in page finishing): Settings reads it again, as for a device.
        this.devicesRev++;
        break;
      case "notice_changed": {
        const list = Array.isArray(e.notices) ? e.notices : [];
        for (const n of list) { this.noticeHeard(n, e.gone === true); const id = (n as { id?: unknown } | null)?.id; if (typeof id === "string") this.noticeEvents.add(id); }
        break;
      }
      case "tab_changed":
        if (typeof (e.tab as { id?: unknown } | undefined)?.id === "string") for (const l of this.tabListeners) l({ type: "tab_changed", tab: e.tab as TabLite });
        return;
      case "tab_closed":
        if (typeof e.id === "string") for (const l of this.tabListeners) l({ type: "tab_closed", id: e.id });
        return;
      case "host_changed":
        this.hostEvent = true;
        this.listed.host = true;
        this.hostHeard(e);
        return;
      case "plugin_ui_changed":
      case "plugin_removed":
      case "plugin_changed":
      case "plugin_point_changed":
        // A plugin on, off or changed may change who fills the voice point or which command holds the key, and which
        // providers the setup counts.
        this.pluginsChanged(true);
        this.settingsRev++;
        this.changed();
        return;
      case "plugin_auth_changed":
        // A key or a sign-in added or removed, here or in MOSS Code: the setup may be done, or need a model again.
        this.pluginsChanged(false);
        // Settings' key rows read again (as for a device), once after a quiet moment: a catch-up of synced keys sends one
        // of these per sign-in, and a row's "Added on <Computer>" appears without reopening Settings.
        if (this.authReadTimer !== undefined) clearTimeout(this.authReadTimer);
        this.authReadTimer = setTimeout(() => { this.authReadTimer = undefined; this.devicesRev++; this.changed(); }, 250);
        (this.authReadTimer as { unref?: () => void }).unref?.();
        return;
      case "card_placed": {
        const place = CardPlacement.safeParse(e.place);
        if (typeof e.card === "string" && place.success) {
          this.placements.set(e.card, place.data);
          MossEngine.remember(this.placedByEvent, e.card);
          this.placedAt(e.card);
        }
        break;
      }
      default:
        return;
    }
    this.changed();
  }

  private deliveryOf(session: string): DeliveryLog {
    let log = this.deliveries.get(session);
    if (log === undefined) { log = new DeliveryLog(); this.deliveries.set(session, log); }
    return log;
  }

  /** A bot's main session's own event: a new bubble in its conversation. */
  private sessionEvent(params: unknown): void {
    const e = params as Record<string, unknown>;
    // A reconnect attaches from the log's own last seq, never from one the engine shows from what was set aside.
    if (e?.sessionId === this.attached && typeof e.seq === "number" && e.seq < EARLIER_SHOWN_BASE && e.seq > (this.attachedSeq ?? -1)) this.attachedSeq = e.seq;
    const bot = typeof e?.sessionId === "string" ? this.sessionBot.get(e.sessionId) : undefined;
    if (bot === undefined) return;
    if (e.type === "turn_step") {
      const told = toldFrom(e.told), step = typeof e.text !== "string" ? null : told === undefined ? oneLine(e.text, 80) : toldWords(told, oneLine(e.text, 80));
      if (step === "" || (this.steps.has(bot) && this.steps.get(bot) === step)) return;
      this.steps.set(bot, step);
      this.changed();
      return;
    }
    if (e.type === "reply_bubble") {
      if (typeof e.text !== "string") return;
      const was = this.coming.get(bot);
      if (e.first !== true && was === undefined) return;
      // The first thing heard of a turn that ran already: what there was before this window followed it.
      const stood = e.first === true && was === undefined && !this.steps.has(bot);
      const m: Message = was === undefined
        ? { id: `${String(e.sessionId)}:coming:${typeof e.seq === "number" ? e.seq : 0}`, from: "bot", at: typeof e.ts === "number" ? e.ts : 0, text: e.text, coming: true, ...(stood ? { stood } : {}) }
        : { ...was, text: e.first === true ? e.text : was.text + e.text };
      if (e.first === true) { delete m.replyTo; delete m.replied; delete m.replyOn; delete m.thread; Object.assign(m, replyOf(e)); }
      this.coming.set(bot, m);
      for (const l of this.messageListeners) l(bot, m);
      return;
    }
    if (e.type === "turn_started" || e.type === "turn_completed") {
      this.coming.delete(bot);
      if (this.steps.delete(bot)) this.changed();
    }
    // A bot's question, and how it ended (answered here or elsewhere, no answer in time, its turn stopped): the same message again.
    for (const q of this.questions.live(e)) for (const l of this.messageListeners) l(bot, q);
    const log = this.deliveryOf(e.sessionId as string);
    // A change to how messages already shown stand (a turn took them, they were dropped): each comes again with its id.
    for (const changed of log.change(e)) for (const l of this.messageListeners) l(bot, changed);
    const first = messageOf(e, (x) => this.questions.bubbleOf(x), (id) => { const n = this.records.get(id)?.name; return n === undefined ? undefined : textOf(n); });
    if (first === undefined) return;
    const came = e.type === "assistant_message" && (e.threadId === undefined || e.threadId === "main") && this.coming.delete(bot);
    const m: Message = { ...log.apply(first), ...(came ? { came } : {}) };
    if (this.rebaseOf(e.sessionId as string).heard(m)) {
      // The log was set back here: the window reads the whole conversation again rather than show this beside the old.
      this.rebaseOf(e.sessionId as string).clear();
      for (const l of this.resetListeners) l(bot);
      return;
    }
    for (const l of this.messageListeners) l(bot, m);
  }

  private frame(params: unknown): void {
    const f = params as { stream?: unknown; seq?: unknown; format?: unknown; data?: unknown };
    if (typeof f?.stream !== "string" || typeof f.data !== "string" || typeof f.seq !== "number") return;
    if (this.viewStreams.has(f.stream)) return;
    if (f.format !== "jpeg" && f.format !== "png" && f.format !== "webp") return;
    // Inert pixels: a data URL of the declared image type, base64 only.
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(f.data)) return;
    const url = `data:image/${f.format};base64,${f.data}`;
    const id = this.streams.get(f.stream);
    if (id === undefined) {
      // Before `picture.open`'s answer: the latest one kept for it (a stream nobody opened is dropped with the oldest).
      this.early.delete(f.stream);
      this.early.set(f.stream, { stream: f.stream, id: "", seq: f.seq, url });
      while (this.early.size > 4) this.early.delete(this.early.keys().next().value!);
      return;
    }
    for (const l of this.frameListeners) l({ id, seq: f.seq, url });
  }

  // ---------------------------------------------------------------------------------------------
  // What the window asks
  // ---------------------------------------------------------------------------------------------

  async conversation(bot: string, before?: number): Promise<ConversationPage | { waiting: true }> {
    return this.readConversation(bot, before, before === undefined ? ++this.opening : undefined);
  }

  private async readConversation(bot: string, before: number | undefined, opening: number | undefined, followed = false): Promise<ConversationPage | { waiting: true }> {
    const r = await this.read<{ session: string; events: Record<string, unknown>[]; hasMore: boolean }>("bots", "bot.conversation", { id: bot, limit: 100, ...(before !== undefined ? { before } : {}) });
    if (r === undefined || (opening !== undefined && opening !== this.opening)) return { waiting: true };
    // An empty conversation has no event to follow from: followed from now and read once more, so a first message written in between is in the page.
    if (before === undefined && r.events.length === 0 && !followed && this.client !== undefined) {
      const client = this.client;
      if (this.attached !== undefined && this.attached !== r.session) void client.request("session.detach", { id: this.attached }, 5_000).catch(() => undefined);
      this.attached = r.session;
      this.attachedSeq = undefined;
      await client.request("session.attach", { id: r.session }, 10_000).catch(() => undefined);
      if (client !== this.client || opening !== this.opening) return { waiting: true };
      return this.readConversation(bot, undefined, opening, true);
    }
    this.sessionBot.set(r.session, bot);
    this.questions.learn(r.events);
    const log = this.deliveryOf(r.session);
    // What later events said about messages (a turn took them, they were dropped) is read first, whichever page it is on.
    for (const e of r.events) log.change(e);
    const messages = this.messagesOf(bot, r.events, log);
    const rebase = this.rebaseOf(r.session);
    if (before === undefined) rebase.clear();
    for (const m of messages) rebase.read(m);
    const first = r.events.find((e) => typeof e.seq === "number");
    const last = [...r.events].reverse().find((e) => typeof e.seq === "number");
    const lastOwn = [...r.events].reverse().find((e) => typeof e.seq === "number" && e.seq < EARLIER_SHOWN_BASE);
    // Follow the conversation live from the last event read (MOSS's own connection; the window draws what comes).
    if (before === undefined) {
      if (this.attached !== undefined && this.attached !== r.session) void this.client?.request("session.detach", { id: this.attached }, 5_000).catch(() => undefined);
      // A conversation followed anew is told its step again.
      this.steps.clear();
      this.coming.clear();
      this.attached = r.session;
      this.attachedSeq = typeof lastOwn?.seq === "number" ? lastOwn.seq : undefined;
      void this.client?.request("session.attach", { id: r.session, ...(last !== undefined ? { since: last.seq as number } : {}) }, 10_000).catch(() => undefined);
    }
    return { bot, messages, hasMore: r.hasMore, ...(first !== undefined ? { before: first.seq as number } : {}) };
  }

  /** The messages of some of a conversation's events, as they stand now. */
  private messagesOf(bot: string, events: readonly Record<string, unknown>[], log: DeliveryLog): Message[] {
    const nameOf = (id: string): string | undefined => { const n = this.records.get(id)?.name; return n === undefined ? undefined : textOf(n); };
    return events.flatMap((e) => {
      if (e.type === "question_asked") return this.questions.messageOf(e) ?? [];
      const m = messageOf(e, (x) => this.questions.bubbleOf(x), nameOf);
      return m === undefined ? [] : [log.apply(m)];
    }).filter((m) => m.gone !== true);
  }

  /** The engine's id of a message the window names by its own (`<session>:<seq>`). */
  private messageIdOf(id: string): string | undefined {
    if (MessageId.safeParse(id).success) return id;
    const at = id.lastIndexOf(":"), log = this.deliveries.get(id.slice(0, at));
    return log?.idAt(Number(id.slice(at + 1)));
  }

  async react(bot: string, message: string, emoji: string | null, piece = "0", words?: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const session = this.records.get(bot)?.mainSession, id = this.messageIdOf(message);
    if (this.client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    if (session === undefined || id === undefined) return { ok: false, why: windowText("moss.bots.engine.missingMessage") };
    try {
      await this.client.request("session.react", { id: session, message: id, piece, emoji, ...(words !== undefined && words !== "" ? { words: words.slice(0, 300).toWellFormed() } : {}) }, 10_000);
      return { ok: true };
    } catch (err) {
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noReactions") : windowText("moss.bots.engine.reactionFailed") };
    }
  }

  /** Opens a connector's page (MCP Apps) a message of `bot`'s names, by the call it was drawn for (`page.callId`): the page's document, with
   *  its content policy, for the sandboxed frame `conversation/McpPage.tsx` draws; undefined where it can't be shown any more. */
  async openPage(bot: string, callId: string): Promise<{ csp: string; html: string; maxHeight: number } | "waiting" | undefined> {
    const client = this.client, session = this.records.get(bot)?.mainSession;
    if (!client || (!session && !this.listed.bots)) return "waiting";
    if (!session) return;
    try {
      const page = await client.request<{ csp: string; html: string; maxHeight: number }>("mcpApp.open", { session, callId }, 20_000);
      return client === this.client ? page : "waiting";
    } catch (err) {
      return client !== this.client || (err instanceof RpcCallError && err.code === CLIENT_ERR.CLOSED) ? "waiting" : undefined;
    }
  }

  /** One JSON-RPC message from that page's frame; `pressed`: main saw the person's own press land inside its rectangle just before
   *  (`main/index.ts`, never taken from the page). Where the engine refuses it (the connector was removed, the engine went), a request is
   *  answered as failed, so the page doesn't wait for ever; a call that merely takes long (it waits on its card) is left unanswered. */
  async requestPage(bot: string, callId: string, message: unknown, pressed: boolean): Promise<{ messages: Record<string, unknown>[]; size?: { width: number; height: number }; openLink?: string } | undefined> {
    const session = this.records.get(bot)?.mainSession;
    const { id, method } = (message ?? {}) as { id?: unknown; method?: unknown };
    const failed = () => ((typeof id === "number" || typeof id === "string") && typeof method === "string"
      ? { messages: [{ jsonrpc: "2.0", id, error: { code: -32000, message: "The request wasn't completed." } }] }
      : undefined);
    if (this.client === undefined || session === undefined) return failed();
    return this.client.request<{ messages: Record<string, unknown>[]; size?: { width: number; height: number }; openLink?: string }>("mcpApp.request", { session, callId, message, ...(pressed ? { pressed: true } : {}) }, 70_000)
      .catch((err: unknown) => ((err as { code?: unknown } | null)?.code === CLIENT_ERR.TIMEOUT ? undefined : failed()));
  }

  async replyThread(bot: string, message: string): Promise<{ messages: Message[]; more: boolean } | undefined> {
    const session = this.records.get(bot)?.mainSession, id = this.messageIdOf(message);
    if (this.client === undefined || session === undefined || id === undefined) return undefined;
    const r = await this.client.request<{ events: Record<string, unknown>[]; more: boolean }>("session.thread", { id: session, message: id }, 10_000).catch(() => undefined);
    return r === undefined ? undefined : { messages: this.messagesOf(bot, r.events, this.deliveryOf(session)), more: r.more };
  }

  async send(bot: string, text: string, clientMessageId: string, images: readonly { mediaType: "image/png" | "image/jpeg" | "image/webp"; data: string }[] = [], files: readonly { path: string }[] = [], replyTo?: string, on?: HeldBubble): Promise<{ ok: true } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) { this.log("send: refused by the engine connection (MOSS isn't connected to its engine)"); return { ok: false, why: windowText("moss.bots.engine.disconnected") }; }
    const started = Date.now();
    try {
      const answers = replyTo === undefined ? undefined : this.messageIdOf(replyTo);
      if (replyTo !== undefined && answers === undefined) return { ok: false, why: windowText("moss.bots.actions.missingThread") };
      const params = { to: { bot }, text, clientMessageId, ...(answers !== undefined ? { replyTo: answers, ...(on !== undefined ? { replyOn: on } : {}) } : {}), ...(files.length > 0 ? { files } : {}) };
      if (images.length) {
        // Each picture has to fit when staged, and all of them travel in one request. Count the
        // base64 without making another copy of it. Leave room for the largest request id.
        const envelope = { jsonrpc: "2.0", id: Number.MAX_SAFE_INTEGER, method: "user.send", params: { ...params, images: images.map(({ mediaType }) => ({ mediaType, data: "" })) } };
        if (images.some((i) => i.data.length > STAGE_IMAGE_B64_MAX_LENGTH) ||
            images.reduce((n, i) => n + i.data.length, Buffer.byteLength(JSON.stringify(envelope))) > NDJSON_MAX_LINE_BYTES) {
          return { ok: false, why: images.length === 1 ? windowText("moss.bots.engine.imageTooLarge") : windowText("moss.bots.engine.imagesTooLarge") };
        }
        // Match the phone's composer. An unlisted model still gets the chance to take a picture.
        const record = this.records.get(bot);
        const list = await client.request<{ models: { id: string; images: boolean }[]; default?: string }>("models.list", { session: record?.mainSession }).catch(() => undefined);
        const current = record?.model ?? list?.default;
        if (list?.models.find((m) => m.id === current)?.images === false) return { ok: false, why: windowText("moss.bots.engine.noImages") };
      }
      await client.request("user.send", images.length ? { ...params, images } : params, 30_000);
      return { ok: true };
    } catch (err) {
      // One line: how it failed and after how long, never the error's own words (an engine's error can quote the call).
      const how = err instanceof RpcCallError ? (err.code === CLIENT_ERR.TIMEOUT ? "no answer in time" : err.code === CLIENT_ERR.CLOSED ? "the connection closed" : `the engine refused (code ${err.code})`) : "failed";
      this.log(`send: the engine took nothing (${how}, ${Date.now() - started} ms after the call)`);
      // The engine's plain sentence about a file (too many, too big, a folder, MOSS's own) is shown as it is.
      if (err instanceof RpcCallError) {
        switch ((err.data as { code?: unknown } | undefined)?.code) {
          case "file_reference_invalid": return { ok: false, why: saidWords(err.message) };
          case "image_input_unsupported": return { ok: false, why: windowText("moss.bots.engine.noImages") };
          case "image_too_large": return { ok: false, why: windowText("moss.bots.engine.imageTooLarge") };
          case "image_data_invalid": case "image_type_mismatch": case "image_type_unsupported":
            return { ok: false, why: windowText("moss.bots.engine.badImage") };
          case "image_reference_invalid": case "image_stage_failed": return { ok: false, why: windowText("moss.bots.engine.imageCopy") };
        }
      }
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noSend") : windowText("moss.bots.engine.messageFailed") };
    }
  }

  async createBot(name: string, model?: string, face?: BotEdit["face"], effort?: string, instructions?: string): Promise<{ ok: true; id: string } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      const r = await client.request<{ bot: BotRecordView }>("bot.create", { name, ...(instructions ? { instructions } : {}), ...(effort ? { effort } : {}), ...(face ? { face } : {}), ...(model !== undefined ? { model } : {}) }, 15_000);
      this.records.set(r.bot.id, r.bot);
      this.sessionBot.set(r.bot.mainSession, r.bot.id);
      this.changed();
      return { ok: true, id: r.bot.id };
    } catch (err) {
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noBots") : windowText("moss.bots.engine.botFailed") };
    }
  }

  /** The bots as `bot-order.ts` takes them. */
  private ordered(): OrderedBot[] {
    return [...this.records.values()].map((r) => { const at = this.summaries.get(r.id)?.last?.at; return { id: r.id, name: textOf(r.name), ...(at === undefined ? {} : { lastAt: at }) }; });
  }

  placeBot(bot: string, to: { pinned: boolean; index: number }): Promise<string | undefined> {
    return this.setOrder(bot, placeBot(this.ordered(), this.order, bot, to));
  }

  pinBot(bot: string, pinned: boolean): Promise<string | undefined> {
    return this.setOrder(bot, pinBot(this.ordered(), this.order, bot, pinned));
  }

  private async setOrder(bot: string, order: OrderOfBots): Promise<string | undefined> {
    const client = this.client;
    if (!client || !this.records.has(bot)) return windowText("moss.bots.engine.disconnected");
    const previous = this.order;
    this.order = order;
    this.changed();
    this.orderSends++;
    try {
      await client.request("bot.setOrder", { order }, 5_000);
      if (client === this.client) return;
      return windowText("moss.bots.engine.disconnected");
    } catch (err) {
      if (client === this.client && this.order === order) {
        this.order = previous;
        this.changed();
        this.heardOrder = false;
        void this.loadOrder().then(() => this.changed());
      }
      return this.changeReason(err, windowText("moss.bots.engine.orderFailed"));
    } finally { if (client === this.client) this.orderSends--; }
  }

  private async loadOrder(): Promise<void> {
    const before = this.order, client = this.client;
    const r = await this.ask<{ order: OrderOfBots }>("bot.order");
    if (Array.isArray(r?.order?.pinned) && !this.heardOrder && !this.orderSends && before === this.order && client === this.client) this.order = r.order;
  }

  markRead(bot: string, at: number): void {
    const s = this.summaries.get(bot);
    if (s !== undefined && s.unread) {
      this.summaries.set(bot, { ...s, unread: false });
      this.changed();
    }
    void this.client?.request("bot.markRead", { id: bot, at }, 5_000).catch(() => undefined);
  }

  async routines(bot: string): Promise<{ rows: RoutineRow[]; away: string[] } | { waiting: true }> {
    const [r, environments] = await Promise.all([
      this.read<{ routines: RoutineView[]; away?: string[] }>("routines", "routine.list", { bot }),
      this.ask<{ computers?: { name: string; link?: string }[] }>("computer.list"),
    ]);
    if (r === undefined) return { waiting: true };
    const here = environments?.computers?.find((c) => c.link === "self")?.name;
    return { rows: r.routines.filter((x) => x.bot === bot).map((x) => ({ ...routineRowOf(x), ...(here === undefined || x.computer === here ? {} : { on: x.computer }) })), away: r.away ?? [] };
  }

  async routineStarts(bot: string): Promise<RoutineStart[] | undefined> {
    const [r, environments] = await Promise.all([
      this.ask<{ computer: string; starts: (Omit<RoutineStart, "connect"> & { connect?: { plugin: string; name: string; card?: true } })[] }>("routine.starts", { bot }),
      this.ask<{ computers?: { name: string; link?: string }[] }>("computer.list"),
    ]);
    const here = environments?.computers?.find((c) => c.link === "self")?.name;
    return r?.starts.map(({ connect, ...start }) => ({ ...start, ...(connect === undefined ? {} : { connect: { ...connect, ...(here === undefined || r.computer === here ? {} : { on: r.computer }) } }) }));
  }

  async connectPart(plugin: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const r = await this.act("plugin.install", { source: { from: "part", id: plugin } }, windowText("moss.bots.actions.connect"), 30_000);
    return r.ok ? { ok: true } : r;
  }

  async routineInstructions(bot: string, id: string): Promise<{ text: string; trigger?: RoutineTrigger; webhook?: { url?: string; keyGiven?: true } } | { ok: false; why: string }> {
    const r = await this.act<{ instructions: string; trigger?: RoutineTrigger; webhook?: { url?: string; keyGiven?: true } }>("routine.get", { bot, id }, windowText("moss.bots.actions.routineRead"));
    return r.ok ? { text: r.value.instructions, ...(r.value.trigger === undefined ? {} : { trigger: r.value.trigger }), ...(r.value.webhook === undefined ? {} : { webhook: r.value.webhook }) } : r;
  }

  async runRoutine(id: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const r = await this.act("routine.runNow", { id }, windowText("moss.bots.actions.routineRun"), 30_000);
    return r.ok ? { ok: true } : r;
  }

  async createRoutine(bot: string, routine: RoutineNew): Promise<{ ok: true; routine: RoutineRow } | { ok: false; why: string }> {
    const r = await this.act<{ routine: RoutineView }>("routine.create", { bot, ...routine }, windowText("moss.bots.actions.routineCreate"), routine.trigger === undefined ? 15_000 : TRIGGER_CHECK_MS);
    return r.ok ? { ok: true, routine: routineRowOf(r.value.routine) } : r;
  }

  async editRoutine(bot: string, id: string, patch: RoutineEdit): Promise<{ ok: true; routine: RoutineRow } | { ok: false; why: string }> {
    const r = await this.act<{ routine: RoutineView }>("routine.edit", { bot, id, patch }, windowText("moss.bots.actions.routineChange"), patch.trigger === undefined ? 15_000 : TRIGGER_CHECK_MS);
    return r.ok ? { ok: true, routine: routineRowOf(r.value.routine) } : r;
  }

  /** The routine's web address with its key in it, handed to `copy` alone: neither is kept, logged or answered to the page. */
  async copyRoutineAddress(id: string, again: boolean, copy: (text: string) => void): Promise<{ ok: true } | { ok: false; why: string }> {
    const r = await this.act<{ url: string; key: string }>("routine.webhookKey", { id, ...(again ? { rotate: true } : {}) }, windowText("moss.bots.actions.routineAddress"), 30_000);
    if (!r.ok) return r;
    // (An error would quote it.)
    if (!URL.canParse(r.value.url)) return { ok: false, why: windowText("moss.bots.actions.failed", { what: windowText("moss.bots.actions.routineAddress") }) };
    const url = new URL(r.value.url);
    url.searchParams.set("key", r.value.key);
    copy(url.href);
    return { ok: true };
  }

  async removeRoutine(bot: string, id: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const r = await this.act("routine.remove", { bot, id }, windowText("moss.bots.actions.routineRemove"), 15_000);
    return r.ok ? { ok: true } : r;
  }

  async memory(bot: string): Promise<MemoryFileRow[] | { waiting: true }> {
    const r = await this.read<{ entries: MemoryFileRow[] }>("memory", "memory.list", { bot });
    if (r === undefined) return { waiting: true };
    return r.entries.map((e) => ({ path: e.path, size: e.size, modifiedAt: e.modifiedAt }));
  }

  async memoryFile(bot: string, path: string): Promise<{ text: string } | { ok: false; why: string }> {
    const r = await this.act<{ text: string }>("memory.read", { bot, path }, windowText("moss.bots.actions.memoryRead"));
    return r.ok ? { text: r.value.text } : r;
  }

  /** A change or a read the person asked for: the engine's answer, or its why in words (an engine's refusal says what
   *  was wrong, never a secret), or that this engine doesn't serve it. */
  private async act<T = unknown>(method: string, params: unknown, what: string, ms = 10_000): Promise<{ ok: true; value: T } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      return { ok: true, value: await client.request<T>(method, params, ms) };
    } catch (err) {
      if (notServed(err)) return { ok: false, why: windowText("moss.bots.actions.unsupported", { what }) };
      const message = err instanceof Error ? err.message.replace(/^[a-z]+\.[a-zA-Z.]+: /, "").slice(0, 300) : "";
      const removal = pairingRemovalWords(message);
      if (removal !== undefined) return { ok: false, why: removal };
      return { ok: false, why: message === "" ? windowText("moss.bots.actions.failed", { what }) : windowText("moss.bots.actions.said", { message: saidWords(message) }) };
    }
  }

  async pictures(bot: string): Promise<PictureRow[] | { waiting: true }> {
    const r = await this.read<{ pictures: PictureView[] }>("pictures", "picture.list", { kind: "bots", bot });
    if (r === undefined) return { waiting: true };
    // The publisher's name from the plugin list, best effort (the id is always there).
    const listed = await this.client?.request<{ plugins: { id: string; name: string | { en: string } }[] }>("plugin.list", {}, 5_000).catch(() => undefined);
    const names = new Map((listed?.plugins ?? []).map((p) => [p.id, textOf(p.name)]));
    for (const p of r.pictures) {
      this.pictureOf.set(p.id, { bot, publisher: p.publisher });
      while (this.pictureOf.size > 200) this.pictureOf.delete(this.pictureOf.keys().next().value!);
    }
    return r.pictures.map((p) => ({ id: p.id, publisher: p.publisher, ...(names.has(p.publisher) ? { publisherName: names.get(p.publisher)! } : {}), ...(p.tool !== undefined ? { tool: p.tool } : {}), width: p.width, height: p.height, screen: p.screen }));
  }

  /** Who uses a computer now, for the card in the chat and the Screen page (the screen-view plugin's `WorkPort`, the window's half of it). */
  private readonly workListeners = new Set<Parameters<WorkPort["changed"]>[0]>();
  readonly work: WorkPort = workPort({
    call: (method, params) => this.client === undefined ? Promise.reject(new Error("MOSS's engine isn't running")) : this.client.request(method, params, 10_000),
    on: (_event, fn) => { const hear = fn as unknown as Parameters<WorkPort["changed"]>[0]; this.workListeners.add(hear); return () => this.workListeners.delete(hear); },
  });

  async openPicture(id: string): Promise<boolean> {
    const request = {}, client = this.client;
    this.openingPictures.set(id, request);
    const r = await this.read<{ stream: string }>("pictures", "picture.open", { id, maxFps: 10 });
    const current = this.openingPictures.get(id) === request;
    if (current) this.openingPictures.delete(id);
    if (r === undefined) return false;
    // The page can close and reopen on the same picture before this answer.
    // Release just the stream that came too late.
    if (!current || client !== this.client) {
      if (client === this.client) {
        this.early.delete(r.stream);
        void client?.request("picture.close", { stream: r.stream }, 5_000).catch(() => undefined);
      }
      return false;
    }
    this.streams.set(r.stream, id);
    const first = this.early.get(r.stream);
    this.early.delete(r.stream);
    if (first !== undefined) for (const l of this.frameListeners) l({ id, seq: first.seq, url: first.url });
    return true;
  }

  closePicture(id: string): void {
    this.openingPictures.delete(id);
    for (const [stream, pic] of [...this.streams]) {
      if (pic !== id) continue;
      this.streams.delete(stream);
      void this.client?.request("picture.close", { stream }, 5_000).catch(() => undefined);
    }
  }

  async plugins(): Promise<PluginRow[] | { waiting: true }> {
    const list = await this.read<{ plugins: { id: string; name: string | { en: string }; enabled: boolean; parent?: string; labels?: string[]; place?: "attached" | "home" }[] }>("plugins", "plugin.list");
    if (list === undefined) return { waiting: true };
    const perms = await this.read<{ plugins: { pluginId: string; name: string; server: string; connector?: boolean; unmarked?: boolean; tools: { name: string; title?: string; permission: "allow" | "ask" | "deny"; availability?: ToolRow["availability"]; declared?: "preload" | "on-demand"; readOnly?: boolean; isNew?: boolean; cardRules?: { bot?: string; computers: string[] }[] }[] }[]; unconnected?: { pluginId: string; name: string }[] }>("tools", "tool.permissions");
    const toolsOf = new Map<string, ToolRow[]>();
    const named = (bot: string): string => { const n = this.records.get(bot)?.name; return n === undefined ? bot : textOf(n); };
    // MOSS's own parts stand in one tree, not one by one; but a connector among them (Google, Slack, an app of this Mac) has a page of its own once it is on.
    const connector = (p: { id: string; enabled: boolean }) => p.enabled && ((perms?.plugins ?? []).some((x) => x.pluginId === p.id && x.connector === true) || (perms?.unconnected ?? []).some((x) => x.pluginId === p.id));
    const servicesOf = (id: string): Pick<PluginRow, "services" | "unconnected" | "unmarked"> => {
      const own = (perms?.plugins ?? []).filter((p) => p.pluginId === id), waiting = (perms?.unconnected ?? []).filter((p) => p.pluginId === id).map((p) => p.name);
      return { ...(own.length + waiting.length > 1 ? { services: own.map((p) => ({ server: p.server, name: p.name })) } : {}), ...(waiting.length > 0 ? { unconnected: waiting } : {}), ...(own.some((p) => p.unmarked === true) ? { unmarked: own.filter((p) => p.unmarked === true).map((p) => p.server) } : {}) };
    };
    for (const p of perms?.plugins ?? []) {
      const rows = p.tools.map((t) => {
        const declared = t.declared === undefined ? undefined : t.declared === "on-demand" ? "on-demand" as const : "always" as const;
        return {
          server: p.server, tool: t.name, permission: t.permission, availability: t.availability ?? declared ?? "always", ...(declared !== undefined ? { declared } : {}),
          ...(t.title !== undefined ? { title: t.title } : {}), ...(t.readOnly !== undefined ? { readOnly: t.readOnly } : {}), ...(t.isNew === true ? { isNew: true } : {}),
          ...(t.cardRules !== undefined && t.cardRules.length > 0 ? { cardRules: t.cardRules.map((r) => ({ ...r, botName: r.bot === undefined ? "" : named(r.bot) })) } : {}),
        };
      });
      toolsOf.set(p.pluginId, [...(toolsOf.get(p.pluginId) ?? []), ...rows]);
    }
    return list.plugins.filter((p) => p.parent === undefined || connector(p)).map((p) => ({ id: p.id, name: textOf(p.name), enabled: p.enabled, labels: p.labels, tools: toolsOf.get(p.id) ?? [], ...servicesOf(p.id), ...(p.place === undefined ? {} : { place: p.place }) }));
  }

  private notTaken(method: string, err: unknown): void { this.log(`engine: ${method} failed (${err instanceof Error ? err.message.slice(0, 160) : "error"})`); }

  /** A change the person made: whether the engine took it. What the window lists stays as it was read. */
  private async took(method: string, params: unknown): Promise<boolean> {
    const client = this.client;
    if (client === undefined) return false;
    return client.request(method, params, 10_000).then(() => client === this.client, (err: unknown) => {
      this.notTaken(method, err);
      return false;
    });
  }

  async setAvailability(server: string, tool: string, availability: ToolRow["availability"]): Promise<boolean> {
    return this.took("tool.setAvailability", { server, tool, availability });
  }

  /** Adds a plugin behind its OK card (the engine raises it; the router places it in this window, the card having no
   *  session). A link that is an `npm:` name installs from npm; any other `https://` link is wrapped as an MCP server. */
  async addPlugin(from: { link: string } | { folder: string } | { file: string }): Promise<{ ok: true } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    let source: unknown;
    if ("folder" in from) source = { from: "folder", path: from.folder };
    // A picked file is an agent file the core wraps into a plugin; a zip is not one (it is unpacked first, by the person).
    else if ("file" in from) {
      if (/\.zip$/i.test(from.file)) return { ok: false, why: windowText("moss.bots.engine.unzip") };
      source = { from: "wrap", kind: "agent-file", value: from.file };
    } else {
      const link = from.link.trim();
      if (link.startsWith("npm:")) source = { from: "npm", name: link.slice(4) };
      else if (/^https:\/\/\S+$/.test(link)) source = { from: "wrap", kind: "mcp-url", value: link };
      else return { ok: false, why: windowText("moss.bots.engine.pluginAddress") };
    }
    try {
      await client.request("plugin.install", { source }, 60_000);
      return { ok: true };
    } catch (err) {
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noPlugins") : windowText("moss.bots.engine.pluginFailed") };
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Settings (spec §6.10, R8): MOSS's own, built in; a section waits while its piece isn't served
  // ---------------------------------------------------------------------------------------------

  async settings(): Promise<SettingsView> {
    const [account, devices, computers, plugins] = await Promise.all([
      this.read<{ signedIn: boolean; user?: { name?: string; email?: string } }>("account", "account.status"),
      this.read<{ devices: { id: string; name: string; kind: string; apps?: ("moss" | "code")[]; isThis?: boolean; isMain?: boolean; online?: boolean; lastSeenAt?: number; addedAt?: number }[]; removedHere?: { id: string; name: string; kind: string }[]; unconfirmed?: { id: string; name: string; kind: string }[] }>("devices", "device.list"),
      this.read<{ computers: { name: string; level: string; self?: boolean; link?: string; state?: string; hasDisplay?: boolean }[] }>("devices", "computer.list"),
      this.read<{ plugins: { id: string; name: string | { en: string }; enabled: boolean; parent?: string }[] }>("plugins", "plugin.list"),
    ]);
    if (devices) for (const d of devices.devices) this.deviceRows.set(d.id, this.deviceKey(d));
    let signIns: SettingsView["signIns"] = "waiting";
    if (plugins !== undefined) {
      const rows: Exclude<SettingsView["signIns"], "waiting"> = [];
      for (const p of plugins.plugins.filter((x) => x.enabled)) {
        const r = await this.client?.request<{ auth: { index: number; method: "api-key" | "oauth-pkce" | "custom" | "core"; state: string; account?: string; reason?: string; secret?: string; from?: { computer: string; at: number }; renewsOn?: { computer: string; self: boolean; waiting?: "off"; id?: string } }[] }>("plugin.auth.list", { id: p.id }, 5_000).catch(() => undefined);
        // A plugin with several sign-ins (Conversation's live-source keys) names each row by its
        // secret, or every row would read alike and none could be found by its source's name.
        const auth = withSavedKey(r?.auth ?? []), several = auth.length > 1;
        for (const a of auth) rows.push({ pluginId: p.id, name: several && a.secret ? `${textOf(p.name)} · ${a.secret.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase())}` : textOf(p.name), index: a.index, method: a.method, state: a.state, ...(a.saved !== undefined ? { saved: a.saved } : {}), ...(a.account !== undefined ? { account: a.account } : {}), ...(a.method === "core" && a.reason !== undefined ? { reason: a.reason } : {}), ...(several && a.secret ? { secret: a.secret } : {}), ...(a.from !== undefined ? { from: a.from } : {}), ...(a.renewsOn !== undefined ? { renewsOn: a.renewsOn } : {}) });
      }
      signIns = rows;
    }
    return {
      account: account === undefined ? "waiting" : { signedIn: account.signedIn, ...(account.user?.name !== undefined ? { name: account.user.name } : {}), ...(account.user?.email !== undefined ? { email: account.user.email } : {}) },
      signIns,
      computers: computers === undefined ? "waiting" : computers.computers.map((c) => ({ name: c.name, level: String(c.level), ...(c.self === true || c.link === "self" ? { self: true as const } : {}),
        ...(c.state !== undefined && c.state !== "online" ? { screenUnavailable: "Offline" as const } : c.hasDisplay === false ? { screenUnavailable: "No display" as const } : {}) })),
      ...((devices?.removedHere?.length ?? 0) > 0 ? { removedHere: devices!.removedHere!.map((d) => ({ id: d.id, name: d.name, kind: d.kind })) } : {}),
      ...((devices?.unconfirmed?.length ?? 0) > 0 ? { unconfirmed: devices!.unconfirmed!.map((d) => ({ id: d.id, name: d.name, kind: d.kind })) } : {}),
      devices: devices === undefined ? "waiting" : devices.devices.map((d) => ({ id: d.id, name: d.name, kind: d.kind, ...(d.apps ? { apps: d.apps } : {}), ...(d.isThis === true ? { here: true } : {}), ...(d.isMain === true ? { main: true } : {}), ...(d.online === true ? { online: true } : {}), ...(typeof d.lastSeenAt === "number" ? { lastSeen: d.lastSeenAt } : {}), ...(typeof d.addedAt === "number" ? { since: d.addedAt } : {}) })),
    };
  }

  /** Keeps the person's pick of how agents reach other environments (`settings.set` on this environment's
   *  `computers.mode` entry, one of the choices the list itself offers). */
  async setAttachMode(mode: string): Promise<boolean> {
    const listed = await this.ask<{ computers: { computer: string; self: boolean; entries: { id: string; value?: unknown; choices?: { value: unknown }[] }[] }[] }>("settings.list", {});
    const mine = (listed?.computers ?? []).find((c) => c.self === true) ?? (listed?.computers ?? [])[0];
    const entry = mine?.entries?.find((x) => x.id === "computers.mode");
    if (mine === undefined || entry === undefined || !(entry.choices ?? []).some((c) => String(c.value) === mode)) return false;
    const r = await this.act("settings.set", { computer: mine.computer, id: "computers.mode", value: mode }, windowText("moss.bots.actions.reach"));
    return r.ok;
  }

  /** One of Settings' own calls (settings-calls.ts names them all; main has already asked for the person's press where it is a
   *  change). A refusal's own words are the page's only where they say what was wrong with a value and can't hold it. */
  async settingsCall(method: string, params: Record<string, unknown>): Promise<{ ok: true; value: unknown } | { ok: false; why?: string }> {
    const client = this.client;
    if (client === undefined || !Object.hasOwn(SETTINGS_CALLS, method)) return { ok: false };
    try {
      return { ok: true, value: await client.request(method, params, method === "library.open" ? 30 * 60_000 : 30_000) };
    } catch (err) {
      // What is missing before a plugin can go on is for the person ("Fill in App id first …").
      if (method === "plugin.setEnabled" && err instanceof Error && err.message.startsWith("Fill in ")) return { ok: false, why: saidWords(err.message.slice(0, 300)) };
      // Why a setting or a private place isn't taken, in the engine's own sentence; never one that repeats what was typed (a key could be in it).
      const typed = method === "settings.set" ? params.value : method === "reads.deny" ? params.rule : undefined;
      if (typed !== undefined && err instanceof RpcCallError && err.code !== CLIENT_ERR.TIMEOUT && err.code !== CLIENT_ERR.CLOSED
        && !(typeof typed === "string" && typed.length > 3 && err.message.includes(typed))) return { ok: false, why: saidWords(err.message.slice(0, 300)) };
      return { ok: false };
    }
  }

  /** Every plugin's bot-scoped settings for one bot (a voice plugin's voice), with this bot's values (`bot.pluginSettings`),
   *  for the window to draw from their schema. A secret is never drawn here. */
  async botSettings(bot: string): Promise<BotSetting[] | { waiting: true }> {
    // A plugin's own words in the window's language, where it has them.
    const lang = this.language, wordsOf = (t: string | { en: string }): string => (typeof t === "string" ? t : (t as Record<string, string>)[lang ?? "en"] ?? t.en);
    type Row = Omit<BotSetting, "pluginId" | "pluginName" | "options"> & { scope?: string; choices?: true; options?: (string | { value: string; title: string | { en: string } })[]; title: string | { en: string }; description?: string | { en: string } };
    const r = await this.read<{ plugins: { pluginId: string; name: string | { en: string }; settings: Row[] }[] }>("bots", "bot.pluginSettings", { id: bot });
    if (r === undefined) return { waiting: true };
    const out: BotSetting[] = [];
    for (const p of r.plugins) {
      for (const s of p.settings) {
        if ((s.scope !== undefined && s.scope !== "bot") || s.type === "secret" || s.idle === true) continue;
        const { scope: _scope, options, choices, title, description, ...rest } = s;
        // A field whose choices its plugin names (`settings.choices`): drawn as a choice; as text where they can't be read.
        const named = choices === true ? await this.pluginChoices(`plugin:${p.pluginId}.${s.key}@${bot}`) : undefined;
        if (named !== undefined) {
          out.push({ ...rest, type: "enum", ...named, title: wordsOf(title), ...(description !== undefined ? { description: wordsOf(description) } : {}), pluginId: p.pluginId, pluginName: wordsOf(p.name) });
          continue;
        }
        out.push({
          ...rest, title: wordsOf(title), ...(description !== undefined ? { description: wordsOf(description) } : {}), pluginId: p.pluginId, pluginName: wordsOf(p.name),
          ...(options !== undefined ? { options: options.map((o) => typeof o === "string" ? { value: o, title: o } : { value: o.value, title: wordsOf(o.title) }) } : {}),
        });
      }
    }
    return out;
  }

  /** What a plugin names for one of its fields on this environment, or undefined when it can't be read. */
  private async pluginChoices(list: string): Promise<Required<Pick<BotSetting, "options">> & Pick<BotSetting, "more" | "reset"> | undefined> {
    const listed = await this.ask<{ computers: { computer: string; self: boolean }[] }>("settings.list", {});
    const computer = listed?.computers.find((c) => c.self)?.computer;
    if (computer === undefined) return undefined;
    const r = await this.ask<{ choices: { value: unknown; title: string; detail?: string; help?: string }[]; more?: unknown; reset?: unknown }>("settings.choices", { computer, list });
    if (r === undefined) return undefined;
    return { ...(r.more === true ? { more: true as const } : {}), ...(r.reset === true ? { reset: true as const } : {}), options: r.choices.flatMap((c) => (typeof c.value === "string" ? [{ value: c.value, title: c.title, ...(c.detail !== undefined ? { detail: c.detail } : {}), ...(c.help !== undefined ? { help: c.help } : {}) }] : [])) };
  }

  /** The person's own press on the window (`moss:set-bot-setting` checks it). */
  async setBotSetting(bot: string, pluginId: string, key: string, value: unknown): Promise<boolean> {
    const set = await this.took("plugin.settings.set", { id: pluginId, key, value, bot, noSecret: true, byHand: true });
    // What the window draws from it (a bot's character) reads it again.
    if (set) { this.settingsRev++; this.changed(); }
    return set;
  }

  // Pairing (spec §8.1). The engine owns the pairing; this keeps the steps it sends for the page. Adding the device is the engine's
  // sealed card, raised by the engine itself once the other device is in (the join result carries the comparison words, and
  // there is no call that confirms), and so is removing one: the router places each in this window.
  async pairBegin(bot?: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const startedAt = Date.now();
    const r = await this.act<{ pairingId: string; code?: string; qr?: string; expiresAt?: number }>("device.pair.begin", {}, windowText("moss.bots.actions.pair"), 15_000);
    if (!r.ok) return r;
    if (bot) this.chatPairResult = undefined;
    this.pairingNow = { id: r.value.pairingId, row: { ...(bot ? { bot, startedAt } : {}), ...(r.value.code !== undefined ? { code: r.value.code } : {}), ...(r.value.qr !== undefined ? { qr: r.value.qr } : {}), ...(typeof r.value.expiresAt === "number" ? { expiresAt: r.value.expiresAt } : {}) } };
    this.changed();
    return { ok: true };
  }

  async pairJoin(code: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const r = await this.act<{ pairingId: string; peerName?: string; words?: string[] }>("device.pair.join", { code: code.trim() }, windowText("moss.bots.actions.pair"), 45_000);
    if (!r.ok) return r;
    this.pairingNow = { id: r.value.pairingId, row: { checking: true, joining: true, ...(r.value.peerName ? { peerName: r.value.peerName } : {}), ...(r.value.words ? { words: r.value.words } : {}) } };
    this.changed();
    return { ok: true };
  }

  async pairCancel(): Promise<boolean> {
    const now = this.pairingNow;
    if (now?.row.bot && !now.row.ended) this.endChatPair(now.row, "Pairing cancelled.");
    this.pairingNow = undefined;
    this.changed();
    if (now !== undefined && now.row.ended === undefined) void this.client?.request("device.pair.cancel", { pairingId: now.id }, 5_000).catch(() => undefined);
    return true;
  }

  /** The relay the links use (the setup guide's relay page, spec §8.3). */
  async relay(): Promise<RelayRow | { waiting: true }> {
    const r = await this.read<RelayRow>("devices", "device.relay.get");
    if (r === undefined) return { waiting: true };
    // The relay plugins installed, by what they bring (a `Relay` label), never by id.
    const listed = await this.read<{ plugins: { id: string; name: string | { en: string }; labels?: string[]; reason?: string }[] }>("plugins", "plugin.list");
    const plugins = (listed?.plugins ?? []).filter((p) => p.labels?.includes("Relay")).map((p) => ({ id: p.id, name: textOf(p.name), ...(p.reason !== undefined ? { why: p.reason.slice(0, 200) } : {}) }));
    return { mode: r.mode, ...(r.url !== undefined ? { url: r.url } : {}), plugins };
  }

  async setRelay(choice: RelayRow): Promise<{ ok: true; relay: RelayRow } | { ok: false; why: string }> {
    const r = await this.act<RelayRow>("device.relay.set", { mode: choice.mode, ...(choice.mode === "custom" && choice.url !== undefined ? { url: choice.url } : {}) }, windowText("moss.bots.actions.relay"), 15_000);
    return r.ok ? { ok: true, relay: { mode: r.value.mode, ...(r.value.url !== undefined ? { url: r.value.url } : {}) } } : r;
  }

  async removeDevice(id: string): Promise<boolean> {
    return this.took("device.revoke", { id });
  }

  private endChatPair(row: PairingRow, ended: string) {
    if (row.bot) this.chatPairResult = { bot: row.bot, startedAt: row.startedAt, ended };
  }

  /** The engine's step of the pairing this window started (`pairing_changed`); another pairing's step is not ours. */
  private pairingStep(e: Record<string, unknown>): void {
    const now = this.pairingNow;
    if (now === undefined || e.pairingId !== now.id) return;
    // The step and the other device's name only: the engine sends the four words to the user's terminal alone.
    const peerName = typeof e.peerName === "string" && e.peerName !== "" ? e.peerName.slice(0, 63) : undefined;
    switch (e.step) {
      case "waiting":
        // A device was turned away at this code's door: the engine says so in its own words, and the code goes on working.
        if (typeof e.reason === "string" && e.reason !== "") now.row = { ...now.row, note: e.reason.slice(0, 300) };
        break;
      case "words":
      case "card":
        now.row = { ...now.row, checking: true, ...(peerName !== undefined ? { peerName } : {}) };
        break;
      case "done":
        this.endChatPair(now.row, "Paired with " + (peerName ?? now.row.peerName ?? "the other device"));
        this.pairingNow = { id: now.id, row: { joined: true, ended: "The device was added." } };
        this.devicesRev++;
        break;
      case "expired":
        this.endChatPair(now.row, "Pairing expired.");
        this.pairingNow = { id: now.id, row: { ended: "The code expired. Show a new one to try again." } };
        break;
      case "failed":
        this.endChatPair(now.row, "Pairing ended.");
        this.pairingNow = { id: now.id, row: { ended: pairingRemovalWords(String(e.reason ?? "")) ?? (typeof e.reason === "string" && e.reason !== "" ? `The pairing didn't finish: ${e.reason.slice(0, 200)}` : "The pairing didn't finish.") } };
        break;
    }
  }

  /** The notifier's switches (the plugin's own fields, which MOSS Code's Settings edits too). A field the
   *  engine doesn't list is on, as the plugin's defaults are. Waiting when the engine has no answer or no such plugin. */
  async notifications(): Promise<NotificationSwitches | { waiting: true }> {
    const id = this.client && await notifierOf(this.client).catch(() => undefined);
    if (!id) return { waiting: true };
    const r = await this.act<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id }, windowText("moss.bots.actions.noticeList"));
    if (!r.ok) return { waiting: true };
    const value = (k: NotificationKey): boolean => { const f = r.value.settings.find((s) => s.key === k); return typeof f?.value === "boolean" ? f.value : true; };
    return { needsYou: value("needsYou"), agentDone: value("agentDone"), sounds: value("sounds") };
  }

  /** Keeps one switch in the notifier's own field. A change the engine puts on a card isn't kept yet: it says so. */
  async setNotification(key: NotificationKey | `push.${string}`, on: boolean): Promise<{ ok: true } | { ok: false; why: string }> {
    if (key.startsWith("push.")) {
      const listed = await this.ask<ListedSettings>("settings.list", {});
      const mine = listed?.computers?.find(c => c.self);
      if (!mine?.entries?.some(e => e.id === key && e.change === "yes" && typeof e.value === "boolean")) return { ok: false, why: windowText("moss.bots.engine.noNotifications") };
      const saved = await this.act<{ applied: boolean }>("settings.set", { computer: mine.computer, id: key, value: on }, windowText("moss.bots.actions.mobile"));
      return saved.ok && saved.value.applied ? { ok: true } : { ok: false, why: windowText("moss.bots.engine.notificationFailed") };
    }
    const id = this.client && await notifierOf(this.client).catch(() => undefined);
    if (!id) return { ok: false, why: windowText("moss.bots.engine.noNotifications") };
    const r = await this.act<{ applied: boolean }>("plugin.settings.set", { id, key, value: on }, windowText("moss.bots.actions.notificationChange"));
    if (!r.ok) return r;
    return r.value.applied ? { ok: true } : { ok: false, why: windowText("moss.bots.engine.confirm") };
  }

  /** The look the person chose (`ui.settings`' appearance); none set is the system's. */
  async appearance(): Promise<{ theme: "light" | "dark" | "system" } | { waiting: true }> {
    const r = await this.act<{ appearance?: "light" | "dark" | "system" }>("ui.settings", {}, windowText("moss.bots.actions.lookRead"));
    return r.ok ? { theme: r.value.appearance ?? "system" } : { waiting: true };
  }

  /** Keeps the person's pick of the look (`ui.set`, the app's own: no card). */
  async setAppearance(theme: "light" | "dark" | "system"): Promise<boolean> {
    return (await this.act("ui.set", { patch: { appearance: theme } }, windowText("moss.bots.actions.lookChange"))).ok;
  }

  /** Another environment's raise is answered only once the person has answered its card here, so it is waited for as long as a card may stand. */
  async setLevel(computer: string, level: string): Promise<{ ok: boolean; why?: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    return client.request("computer.setLevel", { name: computer, level }, 30 * 60_000).then(() => ({ ok: client === this.client }), (err: unknown) => {
      this.notTaken("computer.setLevel", err);
      const said = err instanceof RpcCallError && err.code !== CLIENT_ERR.TIMEOUT && err.code !== CLIENT_ERR.CLOSED ? err.message.trim().slice(0, 300) : "";
      // The engine's own sentence; what it says for its log stays there.
      return { ok: false, ...(/^\p{Lu}.*\.$/u.test(said) ? { why: saidWords(said) } : {}) };
    });
  }

  async setPermission(server: string, tool: string, permission: "allow" | "ask" | "deny"): Promise<boolean> {
    return this.took("tool.setPermission", { server, tool, permission });
  }

  /** One `auth` entry's sign-in: the key goes to the engine's credential store and never comes back; a browser sign-in
   *  answers the page to open, which the caller (main) opens itself. */
  async signIn(pluginId: string, index: number, key?: string): Promise<{ state: string; authorizeUrl?: string } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      return await client.request<{ state: string; authorizeUrl?: string }>("plugin.auth.signIn", { id: pluginId, index, ...(key !== undefined ? { key } : {}) }, 30_000);
    } catch (err) {
      if (notServed(err)) return { ok: false, why: windowText("moss.bots.engine.noSignIn") };
      // A refusal in the engine's own words ("MOSS Cloud isn't open to this account yet."); never one that comes with a key typed.
      const said = key === undefined && err instanceof RpcCallError && err.code !== CLIENT_ERR.TIMEOUT && err.code !== CLIENT_ERR.CLOSED ? err.message.replace(/^[a-z]+\.[a-zA-Z.]+: /, "").trim().slice(0, 300) : "";
      return { ok: false, why: said !== "" ? saidWords(said) : windowText(key === undefined ? "moss.bots.engine.signInFailed" : "moss.bots.engine.keyNotKept") };
    }
  }

  /** The person's "Renew here instead" (`signins.renewHere`), by the sign-in's record id. */
  async renewHere(id: string): Promise<{ state: "renewed" | "sign-in" | "failed" } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      return await client.request<{ state: "renewed" | "sign-in" | "failed" }>("signins.renewHere", { id }, 90_000);
    } catch (err) {
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noRenew") : windowText("moss.bots.engine.renewFailed") };
    }
  }

  async signOut(pluginId: string, index: number): Promise<boolean> {
    return this.took("plugin.auth.signOut", { id: pluginId, index, card: true });
  }

  private async botLan(bot: string, listed?: Promise<ListedSettings | undefined>): Promise<{ computer: string; on: boolean } | undefined> {
    for (const env of (await (listed ?? this.ask<ListedSettings>("settings.list", {})))?.computers ?? []) {
      const e = env.entries?.find((x) => x.id === `bot:${bot}.lan`);
      if (typeof e?.value === "boolean" && e.change === "yes") return { computer: env.computer, on: e.value };
    }
    return undefined;
  }

  async setBotLan(bot: string, on: boolean): Promise<boolean> {
    const row = await this.botLan(bot);
    return row !== undefined && (await this.act("settings.set", { computer: row.computer, id: `bot:${bot}.lan`, value: on }, windowText("moss.bots.actions.lanChange"))).ok;
  }

  private async botToolType(bot: string, listed?: Promise<ListedSettings | undefined>) {
    const id = `bot:${bot}.toolType`;
    const list = await (listed ?? this.ask<ListedSettings>("settings.list", {}));
    for (const env of list?.computers ?? []) {
      const e = env.entries?.find((x) => x.id === id);
      if (!e?.choices?.length || typeof e.value !== "string") continue;
      return { computer: env.computer, id, entry: { title: e.title, help: e.help, value: e.value, change: e.change,
        choices: e.choices.map((c) => ({ value: String(c.value), title: c.title })) } };
    }
    return undefined;
  }

  async setBotToolType(bot: string, value: string): Promise<boolean> {
    const row = await this.botToolType(bot);
    if (!row || row.entry.change !== "yes" || !row.entry.choices.some((c) => c.value === value)) return false;
    return (await this.act("settings.set", { computer: row.computer, id: row.id, value }, windowText("moss.bots.actions.toolChange"))).ok;
  }

  /** One bot's record for its Settings page: the engine's answer when it comes, else the record the events keep. The
   *  answer never goes back into the list: it may have been taken before a `bot_record_removed` or `bot_record_changed`
   *  that came first, and would bring back a bot just archived (the archive row's flake) or an old name. */
  async botRecord(id: string): Promise<BotRecordRow | { waiting: true }> {
    const listed = this.ask<ListedSettings>("settings.list", {});
    const [r, toolType, lan] = await Promise.all([this.read<{ bots: BotRecordView[] }>("bots", "bot.records"), this.botToolType(id, listed), this.botLan(id, listed)]);
    // A read that failed or timed out (an engine busy for longer than the read's 10 s) is no reason to show nothing: the
    // record the events keep is there (the editor row's flake).
    const b = r?.bots.find((x) => x.id === id) ?? (this.records.get(id) as BotRecordView | undefined);
    if (b === undefined || (r !== undefined && !this.records.has(id) && this.removedBots.has(id))) return { waiting: true };
    const isDefault = b.madeBy?.kind === "default" || (b.madeBy?.kind === "move" && b.madeBy.plugin === "alpha");
    return { id: b.id, name: textOf(b.name), ...(toolType ? { toolType: toolType.entry } : {}), ...(lan ? { lan: lan.on } : {}), ...(b.model !== undefined ? { model: b.model } : {}), ...(b.effort !== undefined ? { effort: b.effort } : {}), isDefault, ...(b.visualAnswers !== undefined ? { visualAnswers: b.visualAnswers } : {}), ...(b.ownWork !== undefined ? { ownWork: b.ownWork } : {}), ...(b.face !== undefined ? { face: b.face } : {}), instructionsBytes: b.instructionsBytes };
  }

  async botInstructions(id: string): Promise<{ text: string } | { waiting: true }> {
    const r = await this.read<{ text: string }>("bots", "bot.instructions.get", { id });
    return r === undefined || typeof r.text !== "string" ? { waiting: true } : { text: r.text };
  }

  async editBot(id: string, patch: BotEdit): Promise<boolean> {
    return this.took("bot.edit", { id, patch });
  }

  /** Archives a bot (`bot.remove`, §6.1: nothing is deleted; its conversation, memory and routines stay with it). */
  async archiveBot(id: string): Promise<boolean> {
    const ok = await this.took("bot.remove", { id });
    if (ok) { this.records.delete(id); this.changed(); }
    return ok;
  }

  /** The deletion lane: each ends on the engine's own sealed card (it names what goes and what stays), placed in this
   *  window like any card; only the person's yes there deletes. */
  async deleteBot(id: string): Promise<boolean> {
    return this.askToDelete("bot.delete", { id });
  }

  async deleteConversation(bot: string): Promise<boolean> {
    const session = this.records.get(bot)?.mainSession;
    if (session === undefined) return false;
    return this.askToDelete("session.delete", { id: session });
  }

  async deleteAccount(): Promise<boolean> {
    return this.askToDelete("account.delete", {});
  }

  async eraseEverything(): Promise<boolean> {
    return this.askToDelete("home.erase", {});
  }

  /** Starts the waifucave account's sign-in (`account.signIn`): the engine answers the page to open, which the caller (main)
   *  opens itself in the person's browser. A refusal comes back in the engine's own sentence. */
  async accountSignIn(provider: "discord" | "google"): Promise<{ url: string } | { ok: false; why: string }> {
    const r = await this.accountCall<{ url?: unknown }>("account.signIn", { provider }, "Signing in", 15_000);
    if (!r.ok) return r;
    return typeof r.value?.url === "string" ? { url: r.value.url } : { ok: false, why: windowText("moss.bots.engine.noPage") };
  }

  /** Signs this computer out of the account (`account.signOut`). */
  async accountSignOut(): Promise<{ ok: true } | { ok: false; why: string }> {
    const r = await this.accountCall("account.signOut", {}, "Signing out", 30_000);
    return r.ok ? { ok: true } : r;
  }

  /** One of the account's calls: the answer, or why not in a sentence: the engine's own for a refusal, ours when it didn't answer. */
  private async accountCall<T = unknown>(method: string, params: unknown, what: string, ms: number): Promise<{ ok: true; value: T } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      return { ok: true, value: await client.request<T>(method, params, ms) };
    } catch (err) {
      if (notServed(err)) return { ok: false, why: windowText("moss.bots.actions.unsupported", { what }) };
      if (!(err instanceof RpcCallError) || err.code === CLIENT_ERR.TIMEOUT || err.code === CLIENT_ERR.CLOSED) return { ok: false, why: windowText("moss.bots.engine.noAnswer") };
      const said = err.message.replace(/^[a-z]+\.[a-zA-Z.]+: /, "").trim().slice(0, 300);
      return { ok: false, why: said === "" ? windowText("moss.bots.actions.failed", { what }) : saidWords(said) };
    }
  }

  /** Sends one of the person's deletion asks; true once the engine took it (its card is then up). */
  private async askToDelete(method: string, params: unknown): Promise<boolean> {
    const client = this.client;
    if (client === undefined) return false;
    try {
      await client.request(method, params, 15_000);
      return true;
    } catch {
      // Refused or unanswered: the page says so (false); nothing of it is logged.
      return false;
    }
  }

  /** Try again on a bot's failed latest turn: the engine resends the person's own message that began it, once. */
  async retry(bot: string, action?: "shorten"): Promise<{ ok: true } | { ok: false; why: string }> {
    const client = this.client;
    const session = this.records.get(bot)?.mainSession;
    if (client === undefined || session === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      if (action === "shorten") await client.request("session.compact", { id: session }, 120_000);
      else await client.request("session.resend", { session }, 15_000);
      return { ok: true };
    } catch (err) {
      if (action === "shorten") return { ok: false, why: windowText("moss.bots.failure.shortenFailed") };
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noRetry") : windowText("moss.bots.engine.sendAgain") };
    }
  }

  /** The person's answer to (or skip of) the bot's open question (`session.answer`); a question that is no longer open is said so. */
  async answerQuestion(bot: string, callId: string, answers: Record<string, string>, notes?: Record<string, string>, skipped = false): Promise<{ ok: true } | { ok: false; why: string }> {
    const client = this.client;
    const session = this.records.get(bot)?.mainSession;
    if (client === undefined || session === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    const asks = this.questions.waiting(session, callId);
    if (asks === undefined) return { ok: false, why: windowText("moss.bots.engine.questionClosed") };
    if (Object.keys({ ...answers, ...notes }).some((k) => !asks.includes(k))) return { ok: false, why: windowText("moss.bots.engine.differentQuestion") };
    try {
      await client.request("session.answer", { id: session, callId, answers, ...(notes !== undefined && Object.keys(notes).length > 0 ? { notes } : {}), ...(skipped ? { skipped: true } : {}) }, 15_000);
    } catch (err) {
      if (notServed(err)) return { ok: false, why: windowText("moss.bots.engine.noAnswers") };
      if (err instanceof RpcCallError && (err.data as { code?: unknown } | undefined)?.code === "not_found") return { ok: false, why: windowText("moss.bots.engine.answered") };
      return { ok: false, why: skipped ? windowText("moss.bots.engine.skipFailed") : windowText("moss.bots.engine.answerFailed") };
    }
    // The question reads answered (or skipped) at once; the engine's own `question_resolved` follows and says the same.
    const m = this.questions.answered(session, callId, answers, notes, skipped);
    if (m !== undefined) for (const l of this.messageListeners) l(bot, m);
    return { ok: true };
  }

  /** Each coding agent's mark, read once on a connection (reading them looks at this computer's programs). */
  private agentLooks: { client: EngineClient; looks: Promise<Map<string, CodingSessionNow["agent"]>> } | undefined;
  /** Those of these coding sessions the engine lists, as they are now (`session.list`); undefined when it doesn't answer. */
  codingSessions(ids: readonly string[]): Promise<CodingSessionNow[] | undefined> { return this.sessionsNow((s) => ids.includes(s.id)); }
  /** The coding agents a bot started (every bot, without one) that are still kept, and the tasks a copy of it is at now, the one that moved last first; undefined when
   *  the engine doesn't answer. */
  botAgents(bot?: string): Promise<CodingSessionNow[] | undefined> { return this.sessionsNow((s) => (bot === undefined ? s.bot !== undefined : s.bot === bot) && (!isForkedTask(s) || (s.status !== "stopped" && s.status !== "failed"))); }
  private async sessionsNow(wanted: (s: SessionView) => boolean): Promise<CodingSessionNow[] | undefined> {
    const client = this.client;
    if (client === undefined) return undefined;
    try {
      const { sessions } = await client.request<{ sessions: SessionView[] }>("session.list", { kinds: ["agent", "coding", "side-thread"] }, 10_000);
      // (A bot's own agents, the person's sessions, and what a bot gave to a copy of itself; its routines' runs have a place of their own.)
      const found = sessions.filter((s) => (s.kind !== "side-thread" || isForkedTask(s)) && wanted(s)).sort((a, b) => b.updatedAt - a.updatedAt);
      if (found.length > 0 && this.agentLooks?.client !== client) {
        const looks = client.request<{ backends: AgentBackendView[] }>("agent.backends", {}, 15_000).then(({ backends }) => new Map(backends.map((b) => [b.id, {
          id: b.id, name: textOf(b.name), ...(b.icon !== undefined ? { icon: b.icon } : {}), ...(b.iconDark !== undefined ? { iconDark: b.iconDark } : {}),
          ...(b.color !== undefined ? { color: b.color } : {}), ...(b.color2 !== undefined ? { color2: b.color2 } : {}),
        }])));
        this.agentLooks = { client, looks };
        looks.catch(() => { if (this.agentLooks?.looks === looks) this.agentLooks = undefined; });
      }
      const looks = await this.agentLooks?.looks.catch(() => undefined);
      return found.map((s) => {
        if (isForkedTask(s)) {
          // (Between two of its turns it waits for something it started.)
          const state = s.status === "stopped" ? sessionStates["moss.bots.session.ended"] : s.status === "idle" ? sessionStates["moss.bots.session.waiting"] : sessionWord(s);
          return { id: s.id, computer: s.computer, task: true as const, ...(s.bot !== undefined ? { bot: s.bot } : {}), ...(s.title !== undefined ? { title: s.title } : {}), ...(state !== undefined ? { state } : {}) };
        }
        const state = sessionWord(s), agent = s.backend === undefined ? undefined : looks?.get(s.backend) ?? { id: s.backend, name: s.backend };
        return { id: s.id, computer: s.computer, ...(s.bot !== undefined ? { bot: s.bot } : {}), ...(s.title !== undefined ? { title: s.title } : {}), ...(state !== undefined ? { state } : {}), ...(agent !== undefined ? { agent } : {}) };
      });
    } catch { return undefined; }
  }

  async openCodingSession(session: string): Promise<boolean> {
    if (!this.client) return false;
    try {
      const result = await this.client.request<{ opened: boolean }>("app.openIn",
        { program: "code", what: { kind: "session", session } }, 35_000);
      return result.opened;
    } catch { return false; }
  }

  /** A file a reply listed (`session.replyFileOpen`): open it here, show it in its folder, or ask (`stat`) whether it is still there. */
  async openReplyFile(bot: string, seq: number, n: number, action: "open" | "reveal" | "stat"): Promise<OpenedReplyFile> {
    const client = this.client;
    const session = this.records.get(bot)?.mainSession;
    if (client === undefined || session === undefined) return { ok: false };
    try {
      // One that lies on another environment is got from there first.
      const r = await client.request<Omit<OpenedReplyFile, "ok">>("session.replyFileOpen", { id: session, seq, n, action }, action === "stat" ? 15_000 : 30 * 60_000);
      return { ok: action === "stat" || r.why === undefined, ...(r.exists === undefined ? {} : { exists: r.exists }), ...(r.size === undefined ? {} : { size: r.size }), ...(r.on === undefined ? {} : { on: r.on }), ...(r.state === undefined ? {} : { state: r.state }), ...(r.why === undefined ? {} : { why: r.why }) };
    } catch {
      return { ok: false };
    }
  }

  /** Where a file the window shows is on this disk (`bot.file`); `near`: only when no other environment has to be asked for it. */
  async placeOf(bot: string, file: FileName, near = false): Promise<{ path?: string; why?: string }> {
    // (One on another environment is got from there first.)
    const r = await this.act<{ path?: string; why?: string }>("bot.file", { bot, file, action: near ? "near" : "place" }, windowText("moss.bots.actions.fileGet"), near ? 5_000 : 30 * 60_000);
    return r.ok ? r.value : { why: r.why };
  }

  /** Opens a file the window shows in its usual app, or shows it in its folder. */
  async openShown(bot: string, file: FileName, action: "open" | "reveal"): Promise<{ ok: boolean; why?: string }> {
    const r = await this.act<{ why?: string }>("bot.file", { bot, file, action }, windowText("moss.bots.actions.fileOpen"), 30 * 60_000), why = r.ok ? r.value.why : r.why;
    return why === undefined ? { ok: true } : { ok: false, why };
  }

  async libraryPage(id: string) {
    const client = this.client;
    if (client === undefined) return undefined;
    return readMadePage(id, (params) => client.request("library.read", params, 60_000)).catch(() => undefined);
  }

  /** A small preview of one of the library's files: a picture (a data URL), or a text's beginning. */
  async libraryPreview(id: string): Promise<{ picture?: string; text?: string }> {
    const r = await this.act<{ picture?: string; text?: string }>("library.preview", { id }, windowText("moss.bots.actions.fileRead"), 30_000);
    return !r.ok ? {} : r.value.picture !== undefined ? { picture: `data:image/jpeg;base64,${r.value.picture}` } : r.value;
  }

  /** Who uses this computer now; an event that came first is newer. An older engine has no such list. */
  private atWork: AtWork[] = [];
  private heardAtWork = false;
  private async loadAtWork(client: EngineClient): Promise<void> {
    this.heardAtWork = false;
    const r = await client.request<{ list: AtWork[] }>("computers.atWork", {}, 10_000).catch(() => undefined);
    if (client !== this.client || this.heardAtWork || !Array.isArray(r?.list)) return;
    this.atWork = r.list;
    this.changed();
  }

  /** Who works with this computer's whole screen now, none with the person's switch off: the window that shows one of them goes small meanwhile (index.ts). An
   *  older engine doesn't say. */
  screenUses: ScreenUse[] = [];
  private heardScreenUse = false;
  private screenUse(now: unknown): void {
    const { list, small } = (now ?? {}) as { list?: unknown; small?: unknown };
    this.screenUses = small === true && Array.isArray(list) ? list as ScreenUse[] : [];
  }
  private async loadScreenUse(client: EngineClient): Promise<void> {
    this.heardScreenUse = false;
    const r = await client.request("computers.screenUse", {}, 10_000).catch(() => undefined);
    if (client !== this.client || this.heardScreenUse) return;
    this.screenUse(r);
    this.changed();
  }
  /** The person's Stop in the small window: the one that has the screen for this bot, which can be an agent of its; none left, the bot's own turn. */
  async stopScreenWork(bot: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const use = this.screenUses.find((u) => u.bot === bot);
    if (use === undefined || this.client === undefined) return this.stop(bot);
    try { await this.client.request("session.interrupt", { id: use.session }, 15_000); return { ok: true }; } catch { return { ok: false, why: windowText("moss.bots.engine.stopFailed") }; }
  }
  private smallNow = false;
  /** The window went small, or back to its own size. */
  setSmall(on: boolean): void {
    if (this.smallNow === on) return;
    this.smallNow = on;
    this.changed();
  }

  /** Stops the turn of one that uses this computer, wherever it runs. When it can't be reached, the engine's list says so. */
  async stopWork(session: string): Promise<string | undefined> {
    const client = this.client;
    if (!client) return windowText("moss.bots.engine.disconnected");
    if (!this.atWork.some((w) => w.session === session)) return windowText("moss.bots.engine.stopFailed");
    try {
      await client.request("session.interrupt", { id: session }, 15_000);
      return client === this.client ? undefined : windowText("moss.bots.engine.disconnected");
    } catch (err) {
      return this.changeReason(err, windowText("moss.bots.engine.stopFailed"));
    }
  }

  private changeReason(err: unknown, fallback: string): string {
    const said = err instanceof RpcCallError && err.code !== CLIENT_ERR.TIMEOUT && err.code !== CLIENT_ERR.CLOSED ? err.message.trim().slice(0, 300) : "";
    return /^\p{Lu}.*\.$/u.test(said) ? saidWords(said) : fallback;
  }

  /** Stops the bot's turn now (`session.interrupt`): the one step ends, background tasks keep running. */
  async stop(bot: string): Promise<{ ok: true } | { ok: false; why: string }> {
    const client = this.client;
    const session = this.records.get(bot)?.mainSession;
    if (client === undefined || session === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      await client.request("session.interrupt", { id: session }, 15_000);
      return { ok: true };
    } catch (err) {
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noStop") : windowText("moss.bots.engine.stopFailed") };
    }
  }

  /** The archived bots, to bring one back. */
  async archivedBots(): Promise<{ id: string; name: string }[] | { waiting: true }> {
    const r = await this.read<{ bots: { id: string; name: string | { en: string } }[] }>("bots", "bot.archived");
    return r === undefined ? { waiting: true } : r.bots.map((b) => ({ id: b.id, name: textOf(b.name) }));
  }

  /** Brings an archived bot back, with its conversation whole (`bot.restore`). */
  async restoreBot(id: string): Promise<boolean> {
    const ok = await this.took("bot.restore", { id });
    if (ok) {
      // Restored on purpose: the removal this window heard before no longer holds.
      this.removedBots.delete(id);
      await this.reading.get("bots");
      await this.loadBots().then(() => this.changed());
    }
    return ok;
  }

  async models(): Promise<ModelRow[] | { waiting: true }> {
    // A faster mode names its base model and the provider's word for it (`models.list`'s `variantOf`); read defensively.
    const variantOfRow = (v: unknown): { variantOf?: { model: string; label: string } } => {
      const o = v as { model?: unknown; label?: unknown } | undefined;
      return typeof o?.model === "string" && o.model.length > 0 && typeof o.label === "string" && o.label.length > 0 ? { variantOf: { model: o.model, label: o.label } } : {};
    };
    const r = await this.read<{ models: { id: string; name: string | { en: string }; providerName: string | { en: string }; signedIn?: boolean; efforts?: unknown; defaultEffort?: unknown; variantOf?: unknown; endsOn?: unknown }[] }>("models", "models.list", {});
    if (r === undefined) return { waiting: true };
    return r.models.map((m) => {
      // Read defensively: only non-empty strings, and a default only when it is one of the levels.
      const efforts = Array.isArray(m.efforts) ? m.efforts.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
      return {
        id: m.id, title: textOf(m.name), provider: textOf(m.providerName), ready: m.signedIn !== false,
        ...(efforts.length > 0 ? { efforts } : {}),
        ...(efforts.length > 0 && typeof m.defaultEffort === "string" && efforts.includes(m.defaultEffort) ? { defaultEffort: m.defaultEffort } : {}),
        ...variantOfRow(m.variantOf),
        ...(typeof m.endsOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.endsOn) ? { endsOn: m.endsOn } : {}),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // The setup guide (2026-11-20): the engine holds what is set up; MOSS only draws it
  // ---------------------------------------------------------------------------------------------

  /** Reads the home's setup (`setup.state`); an engine that doesn't serve it leaves the guide closed. */
  private async loadSetup(): Promise<boolean> {
    return (await this.readSetup()) === "read";
  }

  /** One `setup.state` read, and how it ended: `read` (kept), `lost` (no answer in time, or the connection dropped: worth asking
   *  again), `refused` (the engine answered with an error: an older engine, a refused call: not asked again) or `stale` (a newer
   *  read was asked, or the connection changed: that one owns the answer). The client's own codes tell the first two apart
   *  (`CLIENT_ERR.TIMEOUT`, `CLIENT_ERR.CLOSED` in client.ts). */
  private async readSetup(): Promise<"read" | "lost" | "refused" | "stale"> {
    const mine = ++this.seq.setup;
    const client = this.client;
    if (client === undefined) return "stale";
    let r: SetupRow | undefined;
    try {
      r = await client.request<SetupRow>("setup.state", {}, 10_000);
    } catch (err) {
      if (client !== this.client || mine !== this.seq.setup) return "stale";
      return err instanceof RpcCallError && err.code !== CLIENT_ERR.TIMEOUT && err.code !== CLIENT_ERR.CLOSED ? "refused" : "lost";
    }
    if (client !== this.client || mine !== this.seq.setup) return "stale";
    if (r === undefined) return "refused";
    this.setupNow = r;
    this.listed.setup = true;
    return "read";
  }

  /** The setup read after a change the engine told of (a key, a sign-in, a plugin): when it got no answer in time it is asked
   *  again after each pause of `setupWaits`, and the window is told each time it lands. A refusal is asked once. A newer change
   *  starts afresh; a new connection or a lost one ends the tries. */
  private setupAgain(): void {
    const token = {};
    this.stopSetupTries();
    this.setupToken = token;
    const client = this.client;
    const run = async (attempt: number): Promise<void> => {
      const how = await this.readSetup();
      if (this.setupToken !== token || this.client !== client) return;
      // `stale` here (the token and the connection are still this schedule's) means another read, the window's own, took the
      // answer's place: that read may have got none either, so the tries go on like after a lost one, within the same bound.
      if (client !== undefined && (how === "lost" || how === "stale") && attempt < this.setupWaits.length) {
        this.setupTimer = setTimeout(() => { this.setupTimer = undefined; void run(attempt + 1); }, this.setupWaits[attempt]);
        (this.setupTimer as { unref?: () => void }).unref?.();
        return;
      }
      this.changed();
    };
    void run(0);
  }

  private stopSetupTries(): void {
    this.setupToken = undefined;
    if (this.setupTimer !== undefined) { clearTimeout(this.setupTimer); this.setupTimer = undefined; }
  }

  async setup(): Promise<SetupRow | { waiting: true }> {
    await this.loadSetup();
    return this.setupNow ?? { waiting: true };
  }

  /** The model providers the installed model plugins offer (the `models` point's plugins), each with its terms and its
   *  ways in, the ones added first; a provider's terms link stays here (main opens it). */
  async setupProviders(): Promise<ProviderRow[] | { waiting: true }> {
    const points = await this.read<{ points: { name: string; occupants: { pluginId: string }[] }[] }>("plugins", "point.list");
    if (points === undefined) return { waiting: true };
    const ids = [...new Set((points.points.find((p) => p.name === "models")?.occupants ?? []).map((o) => o.pluginId))];
    const rows = await Promise.all(ids.map(async (id): Promise<ProviderRow | undefined> => {
      const [detail, auth] = await Promise.all([
        this.client?.request<{ plugin: { name: string | { en: string }; manifest: { contributes?: { models?: { name?: string | { en: string }; provider?: unknown; terms?: unknown; auth?: { help?: unknown }[] }[] } } } }>("plugin.get", { id }, 10_000).catch(() => undefined),
        this.client?.request<{ auth: ProviderRow["auth"]; local?: { running: boolean; models: number } }>("plugin.auth.list", { id }, 10_000).catch(() => undefined),
      ]);
      if (detail === undefined) return undefined;
      const entries = detail.plugin.manifest.contributes?.models ?? [];
      const first = entries[0];
      const helps = entries.flatMap((e) => e.auth ?? []).map((a) => (typeof a.help === "string" ? a.help : undefined));
      const terms = typeof first?.terms === "string" ? (/^https:\/\//.test(first.terms) ? { link: true as const } : { text: first.terms.slice(0, 4000) }) : undefined;
      if (typeof first?.terms === "string" && /^https:\/\//.test(first.terms)) this.termsLinks.set(id, first.terms);
      const providers = [...new Set(entries.map((e) => e.provider).filter((p): p is string => typeof p === "string"))];
      return {
        pluginId: id,
        name: textOf(first?.name ?? detail.plugin.name) || id,
        ...(providers.length > 0 ? { providers } : {}),
        ...(auth?.local !== undefined ? { local: { running: auth.local.running === true, models: Number(auth.local.models) || 0 } } : {}),
        ...(terms !== undefined ? { terms } : {}),
        auth: withSavedKey(auth?.auth ?? []).map((a) => ({ index: a.index, method: a.method, state: a.state, ...(a.saved !== undefined ? { saved: a.saved } : {}), ...(a.account !== undefined ? { account: a.account } : {}), ...(a.method === "core" && a.reason !== undefined ? { reason: a.reason } : {}), ...(helps[a.index] !== undefined ? { help: helps[a.index]! } : {}) })),
      };
    }));
    // The order both apps' guides share: added first, then the sign-ins and the big API-key providers, then by name.
    const kept = rows.filter((r): r is ProviderRow => r !== undefined);
    return orderProviders(kept.map((r) => ({ ...r, id: r.pluginId })), "").map(({ id: _id, ...r }) => r);
  }

  /** The terms links the guide listed, by plugin: main opens one in the person's browser; the window never has it. */
  private readonly termsLinks = new Map<string, string>();

  termsLink(pluginId: string): string | undefined {
    return this.termsLinks.get(pluginId);
  }

  async setDefaultModel(model: string): Promise<{ ok: true; setup: SetupRow } | { ok: false; why: string }> {
    const client = this.client;
    if (client === undefined) return { ok: false, why: windowText("moss.bots.engine.disconnected") };
    try {
      const r = await client.request<{ setup: SetupRow }>("models.setDefault", { model }, 10_000);
      this.seq.setup++;
      this.setupNow = r.setup;
      this.changed();
      return { ok: true, setup: r.setup };
    } catch (err) {
      return { ok: false, why: notServed(err) ? windowText("moss.bots.engine.noDefault") : err instanceof Error ? saidWords(err.message.slice(0, 300)) : windowText("moss.bots.engine.modelFailed") };
    }
  }

  /** The person skipped the guide: the engine keeps it, so it doesn't open by itself again in MOSS or MOSS Code. */
  async skipSetup(): Promise<boolean> {
    const r = await this.read<SetupRow>("models", "setup.dismiss", { dismissed: true });
    if (r === undefined) return false;
    this.seq.setup++;
    this.setupNow = r;
    this.changed();
    return true;
  }

  /** The Windows sandbox for bots' commands: where it stands (the engine reads a few files and asks nothing). */
  async sandbox(): Promise<SandboxRow | { waiting: true }> {
    return this.sandboxCall("sandbox.state");
  }

  /** The person's press on the sandbox's button: the engine asks Windows for its one permission prompt and sets it up. */
  async setUpSandbox(): Promise<SandboxRow | { waiting: true }> {
    return this.sandboxCall("sandbox.setup");
  }

  /** MOSS Screen's two macOS grants, read (the engine's `screen.permissions`: never a prompt). An engine without the call is "waiting". */
  async screenGrants(): Promise<ScreenGrantsRow | { waiting: true }> {
    return this.screenCall("screen.permissions", { fresh: true });
  }

  /** The person's press on Allow…: the engine asks macOS for the two grants (`screen.ask`). */
  async askScreenGrants(): Promise<ScreenGrantsRow | { waiting: true }> {
    return this.screenCall("screen.ask", {});
  }

  /** "Use moss in the terminal": where it stands (the engine reads the shell startup file, or the user's Path). An engine without the call is "waiting". */
  async cliPath(): Promise<CliPathRow | { waiting: true }> {
    return this.cliPathCall("cli.path.get", {});
  }

  /** The person's press on the switch: the engine adds or removes its one line (and the link to itself). */
  async setCliPath(on: boolean): Promise<CliPathRow | { waiting: true }> {
    return this.cliPathCall("cli.path.set", { on });
  }

  /** Which MOSS this is: its release, when it was built and a dev copy's commit, for Settings. */
  async version(): Promise<{ engine: { release: string; builtAt?: number; mark?: string } } | { waiting: true }> {
    const client = this.client;
    if (client === undefined) return { waiting: true };
    try {
      const { engine: e } = await client.request<{ engine: { release: string; builtAt?: number; mark?: string } }>("release.status", {}, 10_000);
      return { engine: { release: e.release, ...(e.builtAt !== undefined ? { builtAt: e.builtAt } : {}), ...(e.mark !== undefined ? { mark: e.mark } : {}) } };
    } catch { return { waiting: true }; }
  }

  private async cliPathCall(method: string, params: Record<string, unknown>): Promise<CliPathRow | { waiting: true }> {
    const client = this.client;
    if (client === undefined) return { waiting: true };
    try { return await client.request<CliPathRow>(method, params, 30_000); } catch { return { waiting: true }; }
  }

  private async screenCall(method: string, params: Record<string, unknown>): Promise<ScreenGrantsRow | { waiting: true }> {
    const client = this.client;
    if (client === undefined) return { waiting: true };
    try { return await client.request<ScreenGrantsRow>(method, params, 10_000); } catch { return { waiting: true }; }
  }

  /** One call of the sandbox's two methods: an engine without them (or none connected) is "waiting", and no piece of the window changes with it. */
  private async sandboxCall(method: string): Promise<SandboxRow | { waiting: true }> {
    const client = this.client;
    if (client === undefined) return { waiting: true };
    try { return await client.request<SandboxRow>(method, {}, 10_000); } catch { return { waiting: true }; }
  }

  /** For the tests and renders' facts: the placements MOSS holds now. */
  placementsNow(): Record<string, CardPlacement> {
    return Object.fromEntries(this.placements);
  }
}
