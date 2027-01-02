import { saidWords, toldFrom } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "./window-text";
// The core's session events as the view's items, so the view never reads the core's shapes directly. The events are
// lane B's (on `lane/b-m0`):
// - the inherited stream (`packages/protocol/src/events.ts`): user_message, turn_started, assistant_delta and
//   assistant_message, thinking_delta and thinking_block, tool_call and tool_result, question_asked and
//   question_resolved, turn_completed, session_titled; and approval_requested and approval_resolved, which only old
//   sessions from the app MOSS replaces hold (the archive), drawn as notes since no sealed card exists for them;
// - MOSS's session events (`sessions.ts`): bot_message, agent_message, session_message, agent_finished, routine_notification
//   (never drawn: the bot's reply carries it), note,
//   plugin_message;
// - the cards (`approvals.ts`): card_pending and card_resolved, for this session's cards. A card carries no text; the
//   view places its sealed frames.
// Events the view doesn't know are skipped, as the inherited clients do.
import { coarseStatus, endOfReason, type EndedItem } from "./agent-end";
import { readEdits } from "./edits";
import { S } from "./strings";
import { computerUse, doesByWord, knownTool, splitPluginTool } from "./tool-phrases";
import type { ProposalItem,
  AgentReportItem, ApprovalItem, ApprovalState, BotItem, ConversationItem, Delivery, FilesItem, NoteItem, Question, QuestionItem, ReasoningKind, ReplyFileView,
  FinishedTask, ThinkingItem, ToolCall, ToolItem, TurnState, UserItem,
} from "./types";

export type CoreEvent = Record<string, unknown>;

export interface Projection {
  items: ConversationItem[];
  turn: TurnState;
  /** The event (`seq`) each item came with, by the item's id; a step's by its call's too. */
  came: ReadonlyMap<string, number>;
  /** The person's own last message, one that waits over the box too: a higher number is a message they just sent. 0: none here. */
  sent: number;
  /** The session's title, once the core gave it one. */
  title?: string;
}

export interface ProjectOptions {
  /** Code's own transcript has compact rows for interruptions, compactions and finished background work. */
  coding?: boolean;
  /** A display name for a bot, an agent or a plugin by id; the id when absent. */
  name?: (kind: "bot" | "agent" | "plugin" | "device" | "session", id: string) => string | undefined;
  /** An agent backend's display name by id; the id when absent. */
  backend?: (id: string) => string | undefined;
  /** Whether the session shown started this one. */
  nested?: (id: string) => boolean;
  /** The person's waiting messages stand over the message box (a coding session): the conversation has each once a turn takes it, there. */
  waitingAbove?: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** A tool call's one-line hint, from its arguments: a command's first line, a path, a URL or a query. */
export function toolHint(argsJson: string | undefined): string | undefined {
  return hintOf(readObject(argsJson));
}

function hintOf(args: Record<string, unknown>): string | undefined {
  for (const k of ["command", "file_path", "path", "url", "query", "pattern", "description", "prompt"]) {
    const v = str(args[k]);
    if (v) return v.split("\n")[0]!.slice(0, 200);
  }
  return undefined;
}

const summaryOf = (e: { [key: string]: unknown }): { summary?: string } => { const summary = oneLine(e["summary"], 120); return summary === undefined ? {} : { summary }; };
/** A message to another session, as each make of agent names the call. */
const SENDS = /(^|__|[/.: ])SendMessage$/;
/** What a project's main agent starts a session with, and the session it got. An agent of another make says the tool in its own way
 *  ("Tool: moss/ProjectCreate") and may put its arguments one step in. */
const STARTS = /(^|__|[/.: ])ProjectCreate$/;
/** Another session an agent of a coding session starts for a task of its own (`Sessions`), as its call says it. */
const SESSIONS = /(^|__|[/.: ])Sessions$/;
const startOf = (args: Record<string, unknown>) =>
  [args, inside(args["arguments"]), inside(inside(args["invocation"])["arguments"])].find((x) => x["do"] === "start");
const readObject = (json: string | undefined): Record<string, unknown> => {
  if (!json) return {};
  try { const v: unknown = JSON.parse(json); return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}; } catch { return {}; }
};
const inside = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
/** What a message's step says of it: the line its sender gave it, else how it begins, and where only the notice was asked for, of whom. */
function sentLine(args: Record<string, unknown>): string | undefined {
  const sent = [args, inside(args["arguments"]), inside(inside(args["invocation"])["arguments"])].find((x) => x["to"] !== undefined || x["message"] !== undefined) ?? args;
  return oneLine(sent["summary"], 120) ?? oneLine(str(sent["message"])?.trim().split("\n")[0], 200) ?? oneLine(sent["to"], 120);
}
const roleOf = (args: Record<string, unknown>): unknown => args["role"] ?? inside(args["arguments"])["role"] ?? inside(inside(args["invocation"])["arguments"])["role"];

/** A preview's address, one string for one event: a transcript is projected again as it grows, and a picture that is the very same string
 *  isn't compared letter by letter, nor drawn again. */
const pictureUrls = new WeakMap<CoreEvent, string>();
function pictureUrl(e: CoreEvent): string | undefined {
  const known = pictureUrls.get(e);
  if (known !== undefined) return known;
  const preview = str(e.preview);
  if (!preview) return undefined;
  const url = `data:image/jpeg;base64,${preview}`;
  pictureUrls.set(e, url);
  return url;
}

/** The longest command a call keeps for its opened row. */
/** After its wait an asked-again provider either fails again (the next word of it) or answers: with nothing said for this long, it answers. */
const RETRY_ANSWERS_MS = 5_000;
const COMMAND_MAX = 8_000;

/** What a call's own arguments say of it: which known tool it is under an agent's name for it, what it is for, and its command. */
export function toolFacts(name: string, argsJson: string | undefined): Pick<ToolCall, "tool" | "does" | "about" | "command" | "loads"> {
  return factsOf(name, readObject(argsJson));
}

function factsOf(name: string, args: Record<string, unknown>): ReturnType<typeof toolFacts> {
  const command = str(args.command);
  const known = knownTool(name) ?? (command !== undefined && splitPluginTool(name) === null ? "Bash" : undefined);
  const shell = known === "Bash" || known === "PowerShell";
  const uses = computerUse(name, args), does = uses ?? doesByWord(name, args);
  // Only where the field is made for it: another connector's `title` is what it works on (an issue's), not what the step does.
  const about = shell ? oneLine(args.description, 120) : uses !== undefined ? oneLine(args.title, 120) : undefined;
  return {
    ...(known !== undefined && known !== name ? { tool: known } : {}),
    ...((known ?? name) === "Glossary" && args.load !== undefined ? { loads: true as const } : {}),
    ...(does ? { does } : {}),
    ...(about ? { about } : {}),
    ...(shell && command !== undefined && command.trim() !== "" ? { command: command.slice(0, COMMAND_MAX) } : {}),
  };
}

/** The seqs a `turn_started.messages` or a `message_delivery.messages` names: numbers (the event's own shape), or a record
 *  holding one as `seq`; anything else is skipped. */
function seqsOf(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): number[] => {
    const n = num(x) ?? num((x as { seq?: unknown } | null)?.seq);
    return n === undefined ? [] : [n];
  });
}

const OUTCOME: Record<string, ApprovalState> = { approved: "approved", denied: "denied", expired: "expired", withdrawn: "withdrawn", cancelled: "cancelled" };

const REPLY_FILE_STATES = new Set(["ok", "missing", "refused", "too_large", "unchecked"]);

/** A reply's file entries (`ReplyFile` in the protocol — read as plain records, like every other field here):
 *  only an entry that parses whole is carried; its preview rides as a data URL. */
export function readReplyFiles(v: unknown, seq?: number): ReplyFileView[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ReplyFileView[] = [];
  for (const f of v) {
    if (f === null || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    const n = num(r.n);
    const name = str(r.name);
    const kind = r.kind === "picture" || r.kind === "file" ? r.kind : undefined;
    const state = typeof r.state === "string" && REPLY_FILE_STATES.has(r.state) ? (r.state as ReplyFileView["state"]) : undefined;
    if (n === undefined || !name || kind === undefined || state === undefined) continue;
    const preview = str(r.preview);
    const treePath = str(r.treePath);
    const written = str(r.written);
    out.push({
      n, name, kind, state,
      ...(num(r.size) !== undefined ? { size: num(r.size) } : {}),
      ...(str(r.reason) ? { reason: str(r.reason) } : {}),
      ...(str(r.title)?.trim() ? { title: str(r.title) } : {}),
      ...(str(r.caption)?.trim() ? { caption: str(r.caption) } : {}),
      ...(preview ? { previewUrl: `data:image/jpeg;base64,${preview}` } : {}),
      ...((treePath ?? written) ? { path: treePath ?? written } : {}),
      ...(seq !== undefined ? { seq } : {}),
    });
  }
  return out.length === 0 ? undefined : out;
}

/** Projects a session's events, oldest first, into the view's items and the turn's state. */
/** A plugin's one-line text: a string without line breaks or control characters, cut to `max`; otherwise nothing. */
export function oneLine(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" ? undefined : t.slice(0, max);
}

/** A tool result's `display`: text fields only, the swatch only as a #RRGGBB colour; anything else is dropped. */
export function readDisplay(v: unknown): ToolCall["display"] | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const kind = typeof r.kind === "string" && /^[a-z0-9-]{1,24}$/.test(r.kind) ? r.kind : undefined;
  const label = oneLine(r.label, 40);
  const value = oneLine(r.value, 120);
  if (!kind || !label || !value) return undefined;
  const swatch = typeof r.swatch === "string" && /^#[0-9A-Fa-f]{6}$/.test(r.swatch) ? r.swatch : undefined;
  return { kind, label, value, ...(swatch ? { swatch } : {}) };
}

export function project(events: readonly CoreEvent[], options: ProjectOptions = {}): Projection {
  const name = (kind: "bot" | "agent" | "plugin" | "device" | "session", id: string) => options.name?.(kind, id) ?? id;
  const items: ConversationItem[] = [];
  // Keep nested calls in the working list until results, stops and approvals have updated them.
  const nested = new Set<ToolCall>();
  const byId = new Map<string, ConversationItem>();
  const taskReports = new Map<string, { row: NoteItem; task: FinishedTask }>();
  const came = new Map<string, number>();
  let from: number | undefined;
  const add = <T extends ConversationItem>(item: T): T => {
    items.push(item);
    byId.set(item.id, item);
    if (from !== undefined) came.set(item.id, from);
    if (from !== undefined && item.kind === "tool") came.set(item.call.callId, from);
    return item;
  };
  let turn: TurnState = { running: false };
  let startedAt: number | undefined;
  let title: string | undefined;
  let streaming: string | undefined;
  /** The running turn's latest words: its end makes them the turn's last (`BotItem.ends`). */
  let lastWords: BotItem | undefined;
  let streams = 0;
  /** The error note the latest `turn_completed` made, while it is still the last item. */
  let failedNote: NoteItem | undefined;
  /** What the engine said about this turn's failure (the provider's reason, or MOSS's): the failed turn's one line. */
  let failedWhy: string | undefined;
  let whyCode: string | undefined;
  let failureCode: string | undefined;
  let failureDetail: string | undefined;
  let outage: NoteItem | undefined;
  const connection = (id: string, at: number) => outage ??= add<NoteItem>({ id, at, kind: "note", variant: "connection", text: S.connectionDetail });
  const lost = () => options.coding && (failureCode === "network" || failureCode === "connection_closed");
  // Background completions can land between a connection interruption and the error that explains it.
  const latestFailure = (note: NoteItem) => items.at(-1) === note || (note.variant === "connection" && items.findLast(i => i.kind !== "note" || !i.finished) === note);
  /** The messages that can carry a delivery mark, by the seq of the event each was first shown as. */
  const marked = new Map<number, ConversationItem & { delivery?: Delivery }>();
  /** Routine runs whose report arrived as a notification (not drawn): the bot's next written reply carries the
   *  quiet way to open its run, so its side thread stays reachable from the words that replace the result. */
  const pendingThreads: string[] = [];
  const takeThread = (item: BotItem): void => {
    if (item.threadId === undefined && pendingThreads.length > 0) item.threadId = pendingThreads.shift();
  };
  /** A turn that ended saying nothing (a routine's report deliberately left quiet) leaves no bubble behind:
   *  its empty streaming item goes, files-bearing ones stay. */
  const pruneEmpty = (item: BotItem): boolean => {
    if (item.text.trim() !== "" || item.files !== undefined) return false;
    const at = items.indexOf(item);
    if (at >= 0) items.splice(at, 1);
    byId.delete(item.id);
    if (streaming === item.id) streaming = undefined;
    return true;
  };
  /** A message as the log first showed it: its `disposition` (the protocol's `MessageDisposition`; this view reads core events as plain
   *  records, as it does every other field, and imports no protocol type). `queued` is the only one that marks; later events change the mark (`turn_started`, `message_delivery`). */
  const mark = <T extends ConversationItem & { delivery?: Delivery }>(item: T, seq: number | undefined, e: CoreEvent): T => {
    if (seq !== undefined) {
      marked.set(seq, item);
      if (item.kind === "agent-report") item.seq = seq;
    }
    if (e.disposition === "queued") item.delivery = { state: "queued" };
    return item;
  };

  /** What a bot sent, by its place in the log. */
  const botsAt = (seq: number | undefined): BotItem | FilesItem | undefined =>
    seq === undefined ? undefined : items.find((x): x is BotItem | FilesItem => (x.kind === "bot" || x.kind === "files") && x.seq === seq);

  /** The model has it now. One that stood over the box until then takes its place where that happened, not where it was typed. */
  const taken = (item: (ConversationItem & { delivery?: Delivery }) | undefined): void => {
    if (item?.delivery?.state !== "queued") return;
    delete item.delivery;
    const at = items.indexOf(item);
    if (options.waitingAbove !== true || item.kind !== "user" || at < 0) return;
    items.splice(at, 1);
    items.push(item);
  };

  // The pictures' small previews first: each comes after what it belongs to, which may be in a page read later.
  const pictures = new Map<string, { name: string; url: string }>();
  for (const e of events) {
    if (e.type !== "picture_preview") continue;
    const url = pictureUrl(e);
    if (url !== undefined) pictures.set(num(e.message) !== undefined ? `m${num(e.message)}:${num(e.n)}` : `c${str(e.callId)}`, { name: str(e.name) ?? "", url });
  }
  for (const e of events) {
    const type = str(e.type);
    const at = num(e.ts) ?? num(e.at) ?? 0;
    const seq = num(e.seq);
    from = seq;
    const key = seq !== undefined ? String(seq) : `${at}-${items.length}`;
    if (outage && (type === "turn_started" || type === "assistant_delta" || type === "assistant_message" || type === "tool_call" || type === "thinking_block")) outage = undefined;
    switch (type) {
      case "user_message": {
        const text = str(e.text) ?? "";
        const images = Array.isArray(e.images) ? (e.images as { n: number; path: string }[]) : [];
        const files = Array.isArray(e.files) ? (e.files as { n: number; path: string }[]) : [];
        const attachments = [
          ...images.map((i) => ({ n: i.n, kind: "image" as const, name: baseName(i.path), path: i.path, ...(pictures.has(`m${seq}:${i.n}`) ? { previewUrl: pictures.get(`m${seq}:${i.n}`)!.url } : {}) })),
          ...files.map((f) => ({ n: f.n, kind: "file" as const, name: baseName(f.path), path: f.path })),
        ];
        const device = str(e.device) ?? str(e.clientName);
        mark(add<UserItem>({ id: `u${key}`, kind: "user", at, text, ...(seq !== undefined ? { seq } : {}), ...(attachments.length ? { attachments } : {}), ...(device ? { device: { id: device, name: name("device", device) } } : {}) }), seq, e);
        break;
      }
      case "turn_started":
        lastWords = undefined;
        // The messages this turn starts with (the one that started it, then the notes that waited): no longer queued.
        for (const n of seqsOf(e.messages)) taken(marked.get(n));
        failedNote = undefined;
        failedWhy = undefined;
        whyCode = undefined;
        failureCode = undefined;
        failureDetail = undefined;
        turn = { running: true, phase: "thinking" };
        startedAt = num(e.ts);
        break;
      case "assistant_delta": {
        const delta = str(e.delta) ?? "";
        const open = streaming ? byId.get(streaming) : undefined;
        if (open && open.kind === "bot") { open.text += delta; takeThread(open); }
        else if (delta.trim() !== "") {
          const item = add<BotItem>({ id: `s${++streams}`, kind: "bot", at, text: delta, streaming: true });
          takeThread(item);
          streaming = item.id;
        }
        turn = { running: true, phase: "working" };
        break;
      }
      // A code session's step says one thing: that the model MOSS runs itself is being loaded, and then that it is there.
      case "turn_step":
        if (options.coding && turn.running) turn = str(e.text) ? { running: true, phase: "loading" } : turn.phase === "loading" ? { running: true, phase: "thinking" } : turn;
        break;
      // Old engines report retries live without a saved interruption. Never show provider text from a retry frame.
      case "provider_retry": {
        const attempt = num(e.attempt), maxRetries = num(e.maxRetries);
        if (!turn.running || attempt === undefined || attempt < (options.coding ? 1 : 2) || maxRetries === undefined) break;
        if (options.coding && e.status === null) connection(`retry${key}`, at);
        turn = { running: true, phase: "retrying", retry: { attempt, maxRetries, ...(options.coding ? { coding: true } : {}), status: num(e.status) ?? null, forMs: (num(e.retryDelayMs) ?? 0) + RETRY_ANSWERS_MS } };
        break;
      }
      // The answer so far, told once as the window starts to follow a session that writes: what it holds from its first word. Never less than what
      // is there already (a bot's own bubbles come beside its words, and a second view of the same session is told again).
      case "reply_bubble": {
        const text = str(e.text) ?? "";
        if (e.first !== true || text.trim() === "") break;
        const open = streaming ? byId.get(streaming) : undefined;
        if (open && open.kind === "bot") { if (text.length > open.text.length) open.text = text; takeThread(open); }
        else {
          const item = add<BotItem>({ id: `s${++streams}`, kind: "bot", at, text, streaming: true });
          takeThread(item);
          streaming = item.id;
        }
        turn = { running: true, phase: "working" };
        break;
      }
      case "assistant_message": {
        const text = str(e.text) ?? "";
        const files = readReplyFiles(e.files, seq);
        const open = streaming ? byId.get(streaming) : undefined;
        if (open && open.kind === "bot") {
          open.text = text;
          delete open.streaming;
          if (seq !== undefined) open.seq = seq;
          if (files !== undefined) open.files = files;
          if (!pruneEmpty(open)) takeThread(open);
          if (text !== "") lastWords = open;
        } else if (text.trim() !== "" || files !== undefined) {
          const item = add<BotItem>({ id: `m${key}`, kind: "bot", at, text, ...(seq !== undefined ? { seq } : {}), ...(files !== undefined ? { files } : {}) });
          takeThread(item);
          if (text !== "") lastWords = item;
        }
        streaming = undefined;
        break;
      }
      case "reply_files": {
        const files = readReplyFiles(e.files, seq);
        if (files !== undefined) {
          const caption = str(e.caption);
          add<FilesItem>({ id: `f${key}`, kind: "files", at, files, ...(caption ? { caption } : {}), ...(seq !== undefined ? { seq } : {}) });
        }
        break;
      }
      case "session_proposal": {
        const proposal = str(e.proposal), state = e.state === "started" || e.state === "dismissed" ? e.state : "open", title = oneLine(e.title, 120);
        if (proposal === undefined || title === undefined) break;
        const had = byId.get(`p${proposal}`), session = str(e.session), root = str(e.root);
        // (What became of it, where a page begins after the card itself: a line of its own.)
        if (had?.kind === "proposal") Object.assign(had, { state, ...(session === undefined ? {} : { session }) });
        else add<ProposalItem>({ id: `p${proposal}`, kind: "proposal", at, proposal, state, title, task: str(e.task) ?? "", ...(root === undefined ? {} : { root }), ...(e.worktree === true ? { worktree: true } : {}), ...(e.conversation === true ? { knows: true } : {}), ...(session === undefined ? {} : { session }) });
        break;
      }
      case "thinking_delta":
      case "thinking_block": {
        const block = str(e.blockId) ?? key;
        const id = `t${block}`;
        const existing = byId.get(id);
        const live = type === "thinking_delta";
        const item: ThinkingItem = existing && existing.kind === "thinking" ? existing : add<ThinkingItem>({ id, kind: "thinking", at, live, reasoning: (str(e.kind) ?? "summary") as ReasoningKind });
        item.live = live;
        const t = str(e.title);
        if (t) item.title = t;
        if (!live) {
          item.text = str(e.text) ?? "";
          const d = num(e.durationMs);
          if (d !== undefined) item.durationMs = d;
          if (e.truncated === true) item.truncated = true;
        }
        break;
      }
      case "tool_call": {
        const callId = str(e.callId) ?? key;
        const call: ToolCall = { callId, name: str(e.name) ?? "tool", status: "running" };
        const args = readObject(str(e.argsJson));
        Object.assign(call, factsOf(call.name, args));
        const hint = SENDS.test(call.name) ? sentLine(args) : hintOf(args);
        if (hint) call.detail = hint;
        const start = SESSIONS.test(call.name) ? startOf(args) : undefined;
        if (start) {
          call.does = "does:Sessions:start";
          call.started = { title: oneLine(start.title, 120) ?? oneLine(str(start.task)?.split("\n")[0], 120) ?? S.newSession, ...(start.begin_with === "conversation" ? { knows: true as const } : {}) };
        } else if (STARTS.test(call.name)) {
          const role = oneLine(roleOf(args), 120);
          if (role) call.started = { title: role };
        }
        const computer = str(e.computer);
        if (computer) call.computer = computer;
        const picture = pictures.get(`c${callId}`);
        if (picture) call.picture = picture;
        const title = oneLine(e.displayTitle, 60);
        if (title) call.displayTitle = title;
        const parentId = str(e.parentCallId);
        const parent = parentId && parentId !== callId ? byId.get(`c${parentId}`) : undefined;
        // A transcript page can start inside a script. Keep those actions visible on their own.
        if (parent?.kind === "tool") {
          (parent.call.children ??= []).push(call);
          nested.add(call);
        }
        add<ToolItem>({ id: `c${callId}`, kind: "tool", at, call });
        // (A step under a call that has ended is of an agent in the background: it goes on whether a turn runs or not.)
        if (parent?.kind !== "tool" || parent.call.status === "running") turn = { running: true, phase: "working" };
        break;
      }
      // Live only: what the call would cost is being asked for, and its card comes after.
      case "tool_pricing": {
        const item = byId.get(`c${str(e.callId)}`);
        if (item?.kind !== "tool") break;
        if (e.on === true && item.call.status === "running") item.call.pricing = true;
        else delete item.call.pricing;
        break;
      }
      case "tool_result": {
        const item = byId.get(`c${str(e.callId)}`);
        if (item?.kind !== "tool") break;
        delete item.call.pricing;
        // The core's own result for a call cut off (a stop, a restart, a takeover) reads as interrupted, not failed.
        item.call.status = e.interrupted === true ? "interrupted" : e.isError === true ? "failed" : "succeeded";
        item.call.output = str(e.output) ?? "";
        if (seq !== undefined && item.call.output.includes("characters shown. Full output: ")) item.call.resultSeq = seq;
        if (item.call.started !== undefined) {
          const start = SESSIONS.test(item.call.name);
          const member = start ? /^Session (\S+) works on it now\b/.exec(item.call.output)?.[1] : str(readObject(item.call.output)["member"]);
          if (member && item.call.status === "succeeded") item.call.started = { ...item.call.started, session: member };
          else {
            delete item.call.started;
            if (start && item.call.status === "failed") item.call.does = /^Session \S+ is there, but your task didn't reach it:/.test(item.call.output)
              ? "does:taskUnsent" : "does:startFailed";
          }
        }
        const shown = readDisplay(e.display);
        if (shown) item.call.display = shown.kind === "cost" ? { ...shown, value: saidWords(shown.value) } : shown;
        const tab = shown?.kind === "terminal" && e.isError !== true ? /^(tab_[A-Za-z0-9_]{1,60}) /.exec(item.call.output)?.[1] : undefined;
        if (tab !== undefined) item.call.opened = { title: shown!.value, tab };
        const diff = e.fileDiff as { path?: string; added?: number; removed?: number; diffId?: string } | undefined;
        if (diff?.path && diff.diffId) item.call.diff = { path: diff.path, added: diff.added ?? 0, removed: diff.removed ?? 0, diffId: diff.diffId };
        const edits = readEdits(e.edits);
        if (edits) item.call.edits = edits;
        else delete item.call.edits;
        const icons = e.siteIcons as { url: string; icon?: string }[] | undefined;
        if (Array.isArray(icons)) item.call.sites = icons.map((s) => ({ url: s.url, ...(s.icon ? { icon: s.icon } : {}) }));
        // MCP Apps: the engine stamped the page this result names (§5.5); `<AppView>` asks the core for it.
        const app = e.app as { resourceUri?: unknown } | undefined;
        if (typeof app?.resourceUri === "string") item.call.app = { resourceUri: app.resourceUri };
        break;
      }
      case "card_pending":
      case "card_requested": {
        const card = e.card as { id: string; kind?: ApprovalItem["cardKind"]; subject?: string; access?: ApprovalItem["access"]; computer?: string | null; away?: string; options?: ApprovalItem["options"]; pluginId?: string; expiresAt?: number | null; issuedAt?: number } | undefined;
        if (!card?.id || byId.has(`a${card.id}`)) break;
        add<ApprovalItem>({
          id: `a${card.id}`, kind: "approval", at: card.issuedAt ?? at, cardId: card.id, state: "pending",
          ...(card.kind ? { cardKind: card.kind } : {}),
          ...(card.subject ? { subject: card.subject } : {}),
          ...(card.access ? { access: card.access } : {}),
          ...(card.options?.length ? { options: card.options.map((o) => ({ id: o.id, kind: o.kind, ...(o.remember ? { remember: o.remember } : {}), ...(o.more ? { more: o.more } : {}) })) } : {}),
          ...(card.computer ? { computer: card.computer } : {}),
          ...(card.away ? { away: card.away } : {}),
          ...(card.pluginId ? { pluginId: card.pluginId } : {}),
          ...(card.expiresAt ? { expiresAt: card.expiresAt } : {}),
        });
        for (const it of items) if (it.kind === "tool" && it.call.status === "running") it.call.status = "waiting";
        turn = { running: true, phase: "waiting" };
        break;
      }
      case "card_resolved": {
        const item = byId.get(`a${str(e.id)}`);
        if (item?.kind !== "approval") break;
        item.state = OUTCOME[str(e.outcome) ?? ""] ?? "withdrawn";
        const device = str(e.device);
        if (device) item.answeredOn = name("device", device);
        for (const it of items) if (it.kind === "tool" && it.call.status === "waiting") it.call.status = item.state === "approved" ? "running" : "interrupted";
        if (turn.phase === "waiting") turn = { running: turn.running, phase: "working" };
        break;
      }
      case "approval_requested":
      case "approval_resolved": {
        // Only an old session from the app MOSS replaces holds these (the archive): no sealed card exists for them, so they read as notes.
        const tool = str(e.toolName);
        const text = type === "approval_requested" ? `Asked to use ${tool ?? "a tool"}${str(e.summary) ? `: ${str(e.summary)}` : ""}` : e.approved === true ? windowText("moss.conversation.dynamic.allowed") : windowText("moss.conversation.dynamic.denied");
        add<NoteItem>({ id: `n${key}`, kind: "note", at, text: saidWords(text), tone: "info" });
        break;
      }
      case "question_asked": {
        const callId = str(e.callId) ?? key;
        const questions = (Array.isArray(e.questions) ? e.questions : []) as Record<string, unknown>[];
        add<QuestionItem>({
          id: `q${callId}`, kind: "question", at, callId, state: "pending",
          questions: questions.map((q): Question => ({
            question: str(q.question) ?? "",
            ...(str(q.header) ? { header: str(q.header)! } : {}),
            options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).map((o) => ({
              label: str(o.label) ?? "",
              ...(str(o.description) ? { description: str(o.description)! } : {}),
              ...(str(o.preview) ? { preview: str(o.preview)! } : {}),
            })),
            multiSelect: q.multiSelect === true,
            ...(str(q.plan) ? { plan: str(q.plan)! } : {}),
          })),
        });
        turn = { running: true, phase: "waiting" };
        break;
      }
      case "question_resolved": {
        const item = byId.get(`q${str(e.callId)}`);
        if (item?.kind !== "question") break;
        item.state = e.skipped === true ? "skipped" : "answered";
        if (e.answers && typeof e.answers === "object") item.answers = e.answers as Record<string, string>;
        if (e.notes && typeof e.notes === "object") item.notes = e.notes as Record<string, string>;
        if (turn.phase === "waiting") turn = { running: true, phase: "working" };
        break;
      }
      case "turn_completed": {
        if (lastWords !== undefined) lastWords.ends = true;
        lastWords = undefined;
        // A notification this turn never wrote up carries no run link into the next turn's reply.
        pendingThreads.length = 0;
        failedNote = undefined;
        const open = streaming ? byId.get(streaming) : undefined;
        if (open && open.kind === "bot") {
          delete open.streaming;
          if (e.stopReason === "aborted") open.interrupted = true;
          pruneEmpty(open);
        }
        streaming = undefined;
        for (const it of items) if (it.kind === "tool" && (it.call.status === "running" || it.call.status === "waiting")) it.call.status = "interrupted";
        // One line: the reason the engine gave just before the turn's end, or the plain one when it gave none.
        if (e.stopReason === "error") {
          if (lost() || (failureCode === undefined && outage)) {
            failedNote = connection(`n${key}`, at);
            if (failedWhy) {
              failedNote.text = failedWhy;
              if (whyCode) failedNote.failureCode = whyCode;
            }
          } else {
            failedNote = add<NoteItem>({ id: `n${key}`, kind: "note", at, text: failedWhy ?? windowText("moss.conversation.dynamic.endedError"), tone: "error", ...(whyCode ? { failureCode: whyCode } : {}), ...(failureDetail ? { failureDetail } : {}) });
          }
        }
        failedWhy = undefined;
        whyCode = undefined;
        turn = { running: false };
        break;
      }
      case "bg_task_exited": {
        const title = oneLine(e.title, 300);
        if (!options.coding || !title) break;
        const task: FinishedTask = { title, status: e.killed === true ? "stopped" : e.failed === true || (num(e.exitCode) ?? 0) !== 0 ? "failed" : "completed" };
        const last = items.at(-1);
        const row = last?.kind === "note" && last.finished ? last : add<NoteItem>({ id: `n${key}`, kind: "note", at, text: title, finished: [] });
        row.finished!.push(task);
        if (typeof e.taskId === "string") taskReports.set(e.taskId, { row, task });
        break;
      }
      case "continuity_warning": {
        if (options.coding && e.warning === "connection_problem") {
          connection(`n${key}`, at);
          break;
        }
        if (options.coding && e.warning === "compacted") {
          const n = num(e.preTokens);
          const count = n !== undefined && Number.isSafeInteger(n) && n > 0 ? (n < 1000 ? String(n) : `${Number((n / 1000).toFixed(1))}K`) : undefined;
          add<NoteItem>({ id: `n${key}`, kind: "note", at, variant: "compacted", text: count ? S.compactedFrom(count) : S.compacted });
          if (turn.running) turn = { running: true, phase: "working" };
          break;
        }
        // No internet: the model MOSS runs itself answered, or the message waits. The runtime's other notices aren't shown here.
        const text = str(e.text)?.trim();
        if (e.warning === "runtime_notice" && text) add<NoteItem>({ id: `n${key}`, kind: "note", at, text: saidWords(text), tone: "warning" });
        if ((e.warning === "local_model" || e.warning === "waiting_for_internet" || e.warning === "waiting_for_allowance" || e.warning === "model_ended" || e.warning === "project_rules_unfinished") && text) add<NoteItem>({ id: `n${key}`, kind: "note", at, text, notice: e.warning, ...(toldFrom(e.told) === undefined ? {} : { told: toldFrom(e.told)! }), tone: "info" });
        break;
      }
      case "agent_error": {
        const words = str(e.message)?.trim();
        if (!words) break;
        failureCode = str(e.code);
        failureDetail = failureCode === "malformed_request" || failureCode === "history_still_invalid" ? str(e.detail) : undefined;
        if (failedNote !== undefined && latestFailure(failedNote)) {
          failedNote.text = words;
          if (failureCode) failedNote.failureCode = failureCode;
          else delete failedNote.failureCode;
          if (lost()) { failedNote.variant = "connection"; delete failedNote.tone; }
          if (failureDetail) failedNote.failureDetail = failureDetail;
          else delete failedNote.failureDetail;
        }
        else { failedWhy = words; whyCode = failureCode; }
        break;
      }
      case "hook_notice": {
        // The engine's word on why a turn failed (`agent_notice` in a code session's agent log) says it in the failed turn's own
        // line, never as a second one; it comes just before the turn's end, or just after it. Other notices aren't shown here.
        // Keep the original for the tooltip. The note renders a bounded preview.
        const text = str(e.text)?.trim();
        if (text === undefined || text === "" || e.level !== "notice") break;
        if (failedNote !== undefined && latestFailure(failedNote)) {
          failedNote.text = text;
          delete failedNote.failureCode;
        } else { failedWhy = text; whyCode = undefined; }
        break;
      }
      case "session_titled":
        title = str(e.title) ?? title;
        break;
      case "bot_message": {
        const from = str(e.from) ?? "bot";
        mark(add<AgentReportItem>({ id: `r${key}`, kind: "agent-report", at, from: { kind: "bot", id: from, name: name("bot", from) }, text: str(e.text) ?? "", ...summaryOf(e), folded: turn.running }), seq, e);
        break;
      }
      case "agent_message": {
        const agent = str(e.agent) ?? "agent";
        mark(add<AgentReportItem>({ id: `r${key}`, kind: "agent-report", at, from: { kind: "agent", id: agent, name: name("agent", agent) }, text: str(e.text) ?? "", ...summaryOf(e), folded: turn.running }), seq, e);
        break;
      }
      case "session_message": {
        // Another session's message (spec §9.5), drawn like a report, never as the person's words.
        const from = str(e.fromSession) ?? "session";
        mark(add<AgentReportItem>({ id: `r${key}`, kind: "agent-report", at, from: { kind: "session", id: from, name: name("session", from), ...(options.nested?.(from) === true ? { nested: true as const } : {}) }, text: str(e.text) ?? "", ...summaryOf(e), folded: turn.running }), seq, e);
        break;
      }
      case "plugin_message": {
        const from = e.from as { pluginId?: string; sender?: string } | undefined;
        const id = from?.pluginId ?? "plugin", sender = str(from?.sender);
        const app = e.app as { callId?: string } | undefined;
        mark(add<AgentReportItem>({ id: `r${key}`, kind: "agent-report", at, from: { kind: "plugin", id, name: `${name("plugin", id)}${sender ? ` · ${sender}` : ""}` }, text: str(e.text) ?? "", ...(app?.callId ? { app: { callId: app.callId } } : {}) }), seq, e);
        break;
      }
      case "agent_finished": {
        const agent = str(e.agent) ?? "agent";
        const rawBackend = str(e.backend);
        const backend = rawBackend === undefined ? undefined : options.backend?.(rawBackend) ?? rawBackend;
        const reason = str(e.stopReason);
        const end = endOfReason(reason);
        mark(add<EndedItem>({
          id: `f${key}`, kind: "task-notification", at,
          task: { kind: "agent", agentId: agent, name: name("agent", agent), ...(backend ? { backend } : {}) },
          status: coarseStatus(end),
          end,
          ...(str(e.text) ? { report: str(e.text)! } : {}),
          ...(typeof e.tookMs === "number" && e.tookMs >= 0 ? { durationMs: e.tookMs } : {}),
          ...(str(e.transcript) ? { transcriptPath: str(e.transcript)! } : {}),
        }), seq, e);
        break;
      }
      case "routine_notification": {
        // The bot's report, not the person's: never drawn. Its run waits for the bot's written reply to carry.
        const thread = str(e.sideThread);
        if (thread) pendingThreads.push(thread);
        break;
      }
      case "note": {
        const from = e.from as { kind?: string; pluginId?: string } | undefined;
        const label = str(e.label);
        const words = str(e.text) ?? "";
        const outcome = from?.kind === "core" && label ? S.outcome(label, words) : undefined;
        const text = from?.kind === "core" && !label ? S.coreNote(words) : words;
        const ended = from?.kind === "core" && typeof e.taskId === "string" ? taskReports.get(e.taskId) : undefined;
        if (ended && !e.approval && ended.task.report === undefined) {
          ended.task.report = text;
          mark(ended.row, seq, e);
          break;
        }
        mark(add<NoteItem>({
          id: `n${key}`, kind: "note", at, text: outcome ?? (label ? `${label}: ${text}` : text),
          ...(from?.kind === "plugin" && from.pluginId ? { from: { kind: "plugin" as const, id: from.pluginId, name: name("plugin", from.pluginId) } } : {}),
        }), seq, e);
        break;
      }
      case "message_delivery": {
        // Messages already shown changed how they stand: taken by the model (no longer queued), put back in line (queued again),
        // or dropped, with the engine's reason.
        const state = str(e.state);
        const why = oneLine(e.why, 500);
        for (const n of seqsOf(e.messages)) {
          const item = marked.get(n);
          if (e.takenBack === true) { const gone = item ?? botsAt(n), at = gone === undefined ? -1 : items.indexOf(gone); if (at >= 0) items.splice(at, 1); continue; }
          if (item === undefined) continue;
          if (state === "taken") taken(item);
          else if (state === "waiting") item.delivery = { state: "queued" };
          else if (state === "not_delivered") item.delivery = { state: "not_delivered", ...(why ? { why } : {}) };
        }
        break;
      }
      case "message_changed": {
        // A bot corrected a message of its own: its words, or the line over files it sent without any.
        const item = botsAt(num(e.of)), text = str(e.text);
        if (item !== undefined && text !== undefined) { if (item.kind === "bot") item.text = text; else item.caption = text; }
        break;
      }
      case "agent_start_refused": {
        // A bot's agent start MOSS refused before anything began: one line, naming the backend as the registry does.
        const backend = str(e.backend);
        const reason = oneLine(e.reason, 500);
        if (backend === undefined || reason === undefined) break;
        const shown = options.backend?.(backend) ?? backend;
        add<NoteItem>({ id: `n${key}`, kind: "note", at, text: S.agentNotStarted(shown.charAt(0).toUpperCase() + shown.slice(1), reason), tone: "warning" });
        break;
      }
      default:
        break;
    }
  }
  // The failed turn's note offers Try again only while it is the last thing in the transcript and no turn runs.
  if (failedNote !== undefined && latestFailure(failedNote) && !turn.running) {
    if (failureCode === "malformed_request" || failureCode === "context_overflow") failedNote.shorten = true;
    // A coding session's own: the same message can only fail again on these (`Send fewer`, `in a new chat`, `before sending another`).
    else if (options.coding) { if (failureCode !== "image_limit" && failureCode !== "history_still_invalid" && failureCode !== "retry_still_failed") failedNote.retry = true; }
    else if (failureCode === undefined || ["server", "network", "request_conflict", "process_death", "connection_closed", "protocol_decode"].includes(failureCode)) failedNote.retry = true;
  }
  const waits = (item: ConversationItem) => options.waitingAbove === true && item.kind === "user" && item.delivery?.state === "queued";
  const visible = nested.size || options.waitingAbove ? items.filter((item) => !waits(item) && (item.kind !== "tool" || !nested.has(item.call))) : items;
  const sent = items.reduce((n, i) => (i.kind === "user" && i.seq !== undefined && i.seq > n ? i.seq : n), 0);
  return { items: visible, came, sent, turn: turn.running && startedAt !== undefined ? { ...turn, startedAt } : turn, ...(title ? { title } : {}) };
}
