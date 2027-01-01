import type { Told } from "@waifucave/moss-plugin-sdk/ui";
// The conversation view's props contract: everything it draws arrives as plain data (structured-clone
// shapes, spec §5.4's limits), plus callbacks the host routes back. Nothing here is read from the
// daemon directly; in M2 the shell maps the core's conversation stream onto these shapes.
//
// One item per thing that happened, in the order the computer running the bot placed it (spec §8.5).
// `kind` mirrors the `conversation.message` spot's keys (spec §5.5) — user, bot, tool, approval,
// question, task-notification, agent-report, note — plus `thinking`, which the view
// draws itself (its titles moved to the conversation view, spec §12) and which is not a spot key.

/** Epoch milliseconds on the shared clock (spec §6.4): every device sees the same time. */
export type SharedTime = number;

interface ItemBase {
  /** Stable for the item's life: React keys and expansion state hang off it. */
  id: string;
  /** When it happened. For a user message, its send time, even when it was placed later (`late`). */
  at: SharedTime;
}

/** A file the user attached: an image (part of the transcript, spec §8.5) or a folder-tree path. */
export interface Attachment {
  /** The `[Image #n]` / `[File #n]` number in the message text. */
  n: number;
  kind: "image" | "file";
  name: string;
  /** Folder-tree path (`home/Studio/…`, spec §9.1). */
  path: string;
  /** An asset URL the host already resolved for an image's thumbnail. */
  previewUrl?: string;
}

/** The engine's reason for a message the person stopped before it ran: the protocol's constant of the same name (lead L10's
 *  M18); a row in test/delivery.test.tsx checks the two match. */
export const STOPPED_BEFORE_RUN_WHY = "you pressed Stop before this ran";

/** How a message the engine received stands, while it is not simply with the model (the core's `disposition` and
 *  `message_delivery`, lead L10's M6): `queued` waits for the next turn, which it starts; `not_delivered` was dropped, with
 *  the engine's reason when it gave one. Absent: nothing to say. */
export type Delivery = { state: "queued" } | { state: "not_delivered"; why?: string };

export interface UserItem extends ItemBase {
  /** The `seq` of the `user_message` in the session's log: how a message action names it. */
  seq?: number;
  kind: "user";
  text: string;
  attachments?: Attachment[];
  /** The device it was sent from (spec §9.1: each user message says so). */
  device?: DeviceRef;
  /** Its stamp fell before output the model had already produced, so it was placed after that
   *  output; `at` still shows the real send time (spec §6.4). */
  late?: boolean;
  delivery?: Delivery;
}

export interface BotItem extends ItemBase {
  kind: "bot";
  /** The last words of a turn that has ended: the one reply a new session can go on from (the engine refuses every other). */
  ends?: true;
  /** Markdown. Raw HTML never renders, and links go to `onOpenLink`. */
  text: string;
  /** The answer is still arriving. */
  streaming?: boolean;
  /** The user's message cut this answer off (spec §6.4). */
  interrupted?: boolean;
  /** The `seq` of the `assistant_message` that finished it, in the session's log: how a message action (MOSS Voice's speak, say) names it. */
  seq?: number;
  /** The side thread of a routine whose report this reply writes up (its notification is not drawn): its run opens from here. */
  threadId?: string;
  /** The pictures its Markdown images named, checked by the engine: drawn under the text. */
  files?: ReplyFileView[];
}

/** What the host says of such a file. `on`: the other environment it lies on; `state`: that one is off, or the person deleted the file from the
 *  library. */
export interface ReplyFileSaid { exists?: boolean; size?: number; on?: string; state?: "away" | "deleted" }

/** One file a reply showed the person (`send_file`, or a reply's Markdown picture): the engine checked it as
 *  that session, and made a small preview for a picture drawn inline. `path` is where a host that knows file
 *  opens takes it (a folder-tree path); a host with `onReplyFile` names the entry by `seq` and `n` instead. */
export interface ReplyFileView {
  n: number;
  name: string;
  kind: "picture" | "file";
  state: "ok" | "missing" | "refused" | "too_large" | "unchecked";
  size?: number;
  reason?: string;
  /** The sender's own words for this one file. */
  title?: string;
  caption?: string;
  /** A data URL for the preview picture (`data:image/jpeg;base64,…`), when the engine made one. */
  previewUrl?: string;
  /** Folder-tree path (or the path as written) the file was given by. */
  path?: string;
  /** The `seq` of the event listing it, in the session's log. */
  seq?: number;
}

/** The files one `send_file` call showed, at the call's place. */
export interface FilesItem extends ItemBase {
  kind: "files";
  files: ReplyFileView[];
  /** The call's one short line, when it gave one. */
  caption?: string;
  /** The `seq` of its `reply_files` event. */
  seq?: number;
}

/** A session the agent proposed to the person, and what became of it. */
export interface ProposalItem extends ItemBase {
  kind: "proposal";
  proposal: string;
  state: "open" | "started" | "dismissed";
  title: string;
  task: string;
  /** The folder it works in, in the tree. */
  root?: string;
  worktree?: boolean;
  /** It would begin with this whole conversation. */
  knows?: boolean;
  /** The one it became. */
  session?: string;
}

/** `summary | update | exposed | hidden`: what kind of reasoning the block carried. */
export type ReasoningKind = "summary" | "update" | "exposed" | "hidden";

export interface ThinkingItem extends ItemBase {
  kind: "thinking";
  /** Title derived by the core (a provider's heading, an update's sentence); the view never parses
   *  reasoning text. */
  title?: string;
  /** Readable reasoning for the expanded row, from the closed block; empty while live and for a
   *  hidden block. */
  text?: string;
  /** Only live progress has arrived; the closed block has not. */
  live: boolean;
  reasoning: ReasoningKind;
  durationMs?: number;
  truncated?: boolean;
}

/** `waiting`: held for the user's OK on an approval card. `interrupted`: cancelled by the user's
 *  message or a restart, and recorded so (spec §6.4, §3.1). */
export type ToolStatus = "running" | "waiting" | "succeeded" | "failed" | "interrupted";

export interface ToolDiff {
  path: string;
  added: number;
  removed: number;
  diffId: string;
}

/** One edit of one file, by the call that made it: what the changes panel asks the lines of. */
export interface MadeEdit extends FileEdit { call: string }

/** How much of its work a coding session's conversation shows: its answers with one line for the work before each, each run of steps on a
 *  line that opens, or every step open. */
export type TranscriptView = "short" | "standard" | "all";

/** One file a coding agent's call changed, as the engine counted it. No numbers: its lines couldn't be counted. */
export interface FileEdit {
  path: string;
  added?: number;
  removed?: number;
  change?: "added" | "deleted" | "renamed";
}

export interface ToolDisplay {
  kind: string;
  label: string;
  value: string;
  swatch?: string;
}

export interface ToolCall {
  /** The recorded result (as distinct from the call), for opening a saved stream. */
  resultSeq?: number;
  callId: string;
  children?: ToolCall[];
  /** The tool's name as the model sees it: `Bash`, `Read`, `mcp__moss__WebSearch`… */
  name: string;
  /** The known tool it is, when its name says it another way (a coding agent names a call with what it touches: "Read /a/b.ts",
   *  or by the command itself). */
  tool?: string;
  /** It only made a tool callable (`Glossary` with a name to load): the way to the work, no step of it. */
  loads?: true;
  /** What a computer use call does, where the tool's name doesn't say it (`computerUse`). */
  does?: string;
  /** What the agent said the call is for, in its own few words (a command's description). */
  about?: string;
  /** A command, whole. */
  command?: string;
  /** The picture it read, small (`picture_preview`). */
  picture?: { name: string; url: string };
  /** A one-line hint: a command's first line, a path, a URL, a query. */
  detail?: string;
  /** The computer it ran on, given when the user has more than one (spec §9.1). */
  computer?: string;
  status: ToolStatus;
  /** The result text, already capped by the core. */
  output?: string;
  diff?: ToolDiff;
  /** The files it changed (a coding agent's call). */
  edits?: FileEdit[];
  /** The session it started: what that one is for, and its id once it is there. */
  started?: { title: string; session?: string; /** With this whole conversation. */ knows?: true };
  /** The terminal it opened beside the conversation: its name, and which tab it is. */
  opened?: { title: string; tab: string };
  /** Sites a web tool's result named, with the icon the tool reported. */
  /** The sites a web tool named. `icon` is an asset the host resolved (never a web URL): see `links.ts`. */
  sites?: { url: string; icon?: string }[];
  /** The safety reviewer is judging this call right now. */
  reviewing?: boolean;
  /** What this call would cost is asked for now, before its card. */
  pricing?: boolean;
  /** A plugin tool's own title for the call (plain text, one line): shown only with the plugin's name, or in its bot's own strip. */
  displayTitle?: string;
  /** A plugin tool's own short result (plain text; `swatch` is a validated #RRGGBB, used only as a colour). */
  display?: ToolDisplay;
  /** MCP Apps: the tool named a `ui://` page, which shows where the result shows (spec §5.5). */
  app?: { resourceUri: string };
}

export interface ToolItem extends ItemBase {
  kind: "tool";
  call: ToolCall;
}

/** An approval card. Its text is sealed: the view knows only its id, computer and state, and places
 *  the core's sealed frames (spec §5.5). */
/** Lane B's `CardOutcome`, plus pending: `cancelled` is a card whose session stopped. */
export type ApprovalState = "pending" | "approved" | "denied" | "expired" | "withdrawn" | "cancelled";

/** A device by its id (what comparisons use) and its name (what shows). */
export interface DeviceRef {
  id: string;
  name: string;
}

/** What a card is about (lane B's `CARD_KINDS`). */
export type ApprovalCardKind = "tool" | "agent-permission" | "plugin-ok" | "change" | "confirm" | "elicitation";

/** An option as a plugin hears it (lane B's `CardMeta.options`): never its label. */
export interface ApprovalOption {
  id: string;
  kind: "approve" | "deny";
  remember?: "always";
  /** One of the answers behind "More options". */
  more?: true;
}

export interface ApprovalItem extends ItemBase {
  kind: "approval";
  cardId: string;
  /** What the card asks about. Absent: a tool call. */
  cardKind?: ApprovalCardKind;
  /** What a `change` card changes, when the engine says. */
  subject?: string;
  /** It asks whether an app, or the mouse and keyboard, may be used: the small card of its own. */
  access?: "app" | "foreground";
  /** The card's options, in the core's order: one sealed button each. Absent: one Deny, one Approve. */
  options?: ApprovalOption[];
  /** A plugin's card (`confirm`, `plugin-ok`): whose. The sealed `source` field names it too. */
  pluginId?: string;
  computer?: string;
  /** The environment that takes its answer, while it can't be reached from here. */
  away?: string;
  /** The tool call it holds, when it holds one. */
  callId?: string;
  state: ApprovalState;
  /** Set when the turn was not started by the user's own message: unanswered, the card is denied at
   *  this time (spec §5.5, §9.1). Absent: it waits. */
  expiresAt?: SharedTime;
  /** The device whose answer won (every device shows the card; the first answer wins). */
  answeredOn?: string;
  /** Why it was withdrawn, when it was: the user's interrupt, or the turn ending another way. */
  withdrawnBy?: "interrupt" | "turn-end";
}

export interface QuestionOption {
  label: string;
  description?: string;
  /** A preview shown beside the options (a snippet, a scheme). Plain text. */
  preview?: string;
}

export interface Question {
  question: string;
  /** A short chip (≤ 12 characters) above the question in a card of several. */
  header?: string;
  /** None: answered by typing. Two to four: a menu, always with a free-text box under it. */
  options: QuestionOption[];
  multiSelect: boolean;
  placeholder?: string;
  /** The finished plan it asks about (markdown): drawn as a card of its own (messages/PlanCard.tsx). */
  plan?: string;
}

/** `AskUserQuestion`: readable, unlike approvals (spec §5.5). */
export interface QuestionItem extends ItemBase {
  kind: "question";
  callId: string;
  questions: Question[];
  state: "pending" | "answered" | "skipped" | "expired" | "withdrawn";
  /** Keyed by question text: the chosen labels (joined with ", " for several), or the typed text. */
  answers?: Record<string, string>;
  notes?: Record<string, string>;
  answeredOn?: string;
  expiresAt?: SharedTime;
  /** Why it was withdrawn, when it was: the user's interrupt, or the turn ending another way. */
  withdrawnBy?: "interrupt" | "turn-end";
}

/** A background agent or a background command finished (spec §9.3). */
export interface TaskNotificationItem extends ItemBase {
  kind: "task-notification";
  task:
    | { kind: "agent"; agentId: string; name: string; backend?: string; computer?: string }
    | { kind: "command"; taskId: string; command: string; computer?: string; exitCode?: number | null };
  status: "completed" | "failed" | "stopped" | "stalled";
  /** Markdown: the agent's final report. */
  report?: string;
  /** Folder-tree path to the full transcript (`bots/<bot>/agents/…`). */
  transcriptPath?: string;
  durationMs?: number;
  delivery?: Delivery;
}

/** A message another session sent this bot with `SendMessage`: a background agent reporting while it
 *  works, or another bot. It folded into the running turn after a tool call (spec §6.4). */
export interface AgentReportItem extends ItemBase {
  kind: "agent-report";
  /** The `seq` of its event: what the search finds is gone to by it. */
  seq?: number;
  /** Who sent it: a background agent, another bot, another session, or a plugin. A plugin's message is
   *  lane B's `plugin_message` session event (`{ from: { kind: "plugin", pluginId }, text, app? }`): `id` is
   *  its `pluginId`, `name` the plugin's name as the host resolves it, with who the plugin says wrote it (`from.sender`). It is never drawn as the user's. */
  from: { kind: "agent" | "bot" | "session" | "plugin"; id: string; name: string; backend?: string; computer?: string; /** A session this one started. */ nested?: true };
  /** A plugin's message that came from its MCP Apps page (`ui/message`): the tool call that drew the page. */
  app?: { callId: string };
  /** What it is about, in its sender's few words: the row's one line. */
  summary?: string;
  /** Markdown. */
  text: string;
  /** It joined a turn already running rather than starting one. */
  folded?: boolean;
  delivery?: Delivery;
}

/** Where a note came from. A plugin's note says which plugin (spec §5.4, `conversation.post`). */
export type NoteSource =
  | { kind: "core" }
  | { kind: "plugin"; id: string; name: string }
  | { kind: "hook"; plugin: string };

export interface FinishedTask {
  title: string;
  status: "failed" | "completed" | "stopped";
  /** A host command or connector may send its report in a separate note. Always plain text. */
  report?: string;
}

/** A quiet line: an error, a model switch, a compaction, a hook's notice, a plugin's note. */
export interface NoteItem extends ItemBase {
  kind: "note";
  /** Plain text: a note is never Markdown, since plugins and hooks write it. */
  text: string;
  tone?: "info" | "warning" | "error";
  from?: NoteSource;
  /** `divider` draws it across the conversation, as for a compaction. */
  variant?: "line" | "divider" | "connection" | "compacted";
  /** Adjacent background task endings share one disclosure in Code. */
  finished?: FinishedTask[];
  /** The error that ends the conversation's latest turn, with nothing after it: the host may offer Try again here. */
  retry?: true;
  shorten?: true;
  failureCode?: string;
  failureDetail?: string;
  /** The engine's own notice (no internet, an allowance used up, a model that has ended), said in the window's language. */
  notice?: string;
  /** Its words by their key, where the engine sends one. */
  told?: Told;
  delivery?: Delivery;
}

/** A run of consecutive tool calls, as the `tool` key of `conversation.message` gets it. */
export interface ToolRunItem {
  id: string;
  kind: "tool";
  at: SharedTime;
  calls: ToolCall[];
  /** When the call that runs now began. */
  since?: SharedTime;
}

export type ConversationItem =
  | UserItem
  | BotItem
  | FilesItem
  | ProposalItem
  | ThinkingItem
  | ToolItem
  | ApprovalItem
  | QuestionItem
  | TaskNotificationItem
  | AgentReportItem
  | NoteItem;

export type ConversationItemKind = ConversationItem["kind"];

/** The `conversation.message` spot's keys (spec §5.5): every kind but `thinking` and `files` (the view draws
 *  a `send_file` row itself, like `thinking`). */
export type MessageKind = Exclude<ConversationItemKind, "thinking" | "files" | "proposal">;

export const MESSAGE_KINDS: readonly MessageKind[] = [
  "user", "bot", "tool", "approval", "question", "task-notification", "agent-report", "note",
];

/** What the bot's main conversation is doing now. Side threads and background agents never show
 *  here (spec §6.4). */
export interface TurnState {
  running: boolean;
  /** `waiting`: held on an approval or a question; `loading`: the model MOSS runs itself is being loaded. */
  phase?: "loading" | "thinking" | "working" | "waiting" | "compacting" | "retrying";
  /** A provider retry: "busy, retrying 3 of 10". */
  retry?: { attempt: number; maxRetries: number; coding?: true; /** Null: no answer at all. */ status?: number | null; /** It holds this long; no newer one by then means that the provider answers. */ forMs?: number };
  /** When this turn began, by the shared clock; none when the transcript read doesn't reach its start. */
  startedAt?: SharedTime;
}

export interface QuestionAnswer {
  answers: Record<string, string>;
  notes?: Record<string, string>;
}

/** Callbacks the host routes back. Every one is optional: a view without one draws that control as
 *  plain text. */
/** A plugin's small button in a message's row of actions (`conversation.message.action`, data the view draws). */
export interface MessageAction {
  /** The entry's ref (`<plugin>#<id>`): all a press names; main finds the handler from it. */
  ref: string;
  /** Its tooltip and its name to a screen reader. */
  title: string;
  /** Its picture, as the app serves a plugin's own image (`/_t/…`); a plain glyph without one. */
  icon?: string;
  /** Which messages carry it: a finished reply, the user's own, or both. */
  on: "assistant" | "user" | "both";
}

/** What a message action's handler answered: done, or one sentence to show under the message. */
export interface ActionOutcome {
  ok?: boolean;
  note?: string;
}

/** A command of a reply the person ran, in the terminal it has (`SessionView.terminals`). */
export interface RanLine { id: string; running: boolean; line: { seq: number; at: number }; code?: number | null; /** Its environment can't be reached now. */ away?: true }

export interface ConversationActions {
  /** May return a promise: if it rejects, the card takes answers again. */
  onAnswerQuestion?: (callId: string, answer: QuestionAnswer) => void | Promise<unknown>;
  /** The person skips a question that does not wait for them (a bot's): the card shows a Skip button only where a host gives this. */
  onSkipQuestion?: (callId: string) => void | Promise<unknown>;
  /** The person starts a finished plan, or keeps the agent planning, with words when they wrote some. */
  onAnswerPlan?: (callId: string, start: boolean, words?: string) => Promise<unknown>;
  /** The level the session goes on with once its plan is started. */
  onPlanLevel?: (level: string) => Promise<unknown>;
  /** Starts a session the agent proposed, or sets it aside. Without it the card only shows. */
  onAnswerProposal?: (proposal: string, start: boolean) => Promise<unknown>;
  /** Open a link in the user's browser; the view never navigates itself. */
  onOpenLink?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenOutput?: (seq: number, name: string) => void;
  /** A file a reply listed, by the `seq` of its event and the entry's `n`: open it, show it in its folder, or ask
   *  whether it is still there (`stat` answers `exists`). The engine checks the entry again; a host without this
   *  falls back to `onOpenFile(path)`. Resolves false-ish (undefined) when the file is gone or cannot be opened. */
  onReplyFile?: (seq: number, n: number, action: "open" | "reveal" | "stat") => Promise<ReplyFileSaid | void> | ReplyFileSaid | void;
  onOpenDiff?: (diffId: string) => void;
  /** Open the session's changes at these files, or at one of them. */
  /** Pins an answer, or takes the pin off; refused with a sentence. */
  onPin?: (seq: number | readonly number[], on: boolean) => Promise<unknown>;
  onOpenChanges?: (files: readonly string[], file?: string, made?: readonly MadeEdit[]) => void;
  /** Brings a terminal that holds a command (the agent's, or one of a reply the person ran) to the front; `type`: with the cursor in it. */
  onOpenTerminal?: (tab: string, type?: true) => void;
  /** Runs a command that stands in a reply, at the person's press: the reply's `seq`, where its block begins, and the line. Rejects with the reason. */
  onRunLine?: (at: { seq: number; at: number }, line: string) => Promise<unknown>;
  /** What such a terminal says: all of it so far, then again with each piece. */
  followTerminal?: (tab: string, on: (raw: string) => void) => () => void;
  /** Open a routine run's side thread. */
  onOpenThread?: (threadId: string) => void;
  /** Open a background agent's live tab (spec §9.3). */
  onOpenAgent?: (agentId: string) => void;
  onCopy?: (text: string) => void | Promise<boolean>;
  /** Runs a plugin's message action for one message from the log (its `seq`), by the user's click. */
  onMessageAction?: (action: MessageAction, item: { seq?: number }) => Promise<ActionOutcome | void>;
  /** Asks about a reply, by its words, beside the session (a side chat). */
  onSideChat?: (text: string) => void;
  /** Goes on from a reply, by its `seq`, in a new session. */
  onBranch?: (seq: number) => void;
  /** Sends the last message's words once more; `failed`: its turn failed, which the engine's own "Try again" takes. Rejects with the reason. */
  onAgain?: (text: string, failed: boolean) => Promise<unknown>;
  /** Writes a message of a chat anew, by its `seq`: the chat goes on from there with these words. Rejects with the reason. */
  onEditMessage?: (at: { seq: number; text: string }) => Promise<unknown>;
  /** Shows another version of a message, by its session, and what followed it. */
  onVersion?: (session: string, at: number) => void;
  /** In a side chat: puts words of it into the session it stands beside, as the person's message. Rejects with the reason. */
  onSendOn?: (text: string) => Promise<unknown>;
  /** Send the message that began the failed turn again (the host checks all of it and refuses what it can't). It rejects
   *  with the host's reason, a short plain sentence. */
  onTryAgain?: (action?: "shorten") => Promise<unknown>;
}

/** Formatting the host pins (tests and the gallery pin both, so output is stable). */
export interface ConversationFormat {
  locale?: string;
  timeZone?: string;
}
