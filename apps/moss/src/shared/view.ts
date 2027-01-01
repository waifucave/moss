import { windowText } from "./window-words";
// What MOSS's main process hands its window (spec §3.6 "What the engine gives MOSS as plain data", §6.10): plain data,
// states and names, never a sealed card's text and never markup. The window draws it with React text nodes only. Types
// alone, shared by the main process and the window (no Node, no DOM).
import type { ActivityState, AtWork, BotFace, ChatReach, Told, ToolAvailability } from "@waifucave/moss-protocol";
import type { AgentMarkProps } from "@waifucave/moss-plugin-sdk/ui";
import { modelEnds } from "@waifucave/moss-plugin-sdk/session-words";
import type { RemoteScreenPort } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { WorkPort } from "../../../../plugins/moss/plugins/screen-view/client/work/work";
import type { TabTakeOver } from "./take-over";

/** A face's pinned traits (§6.9, lane BT's record): shape, colour, eyes and temper, each optional, the rest from the name. */
export type { BotFace };

/** The engine pieces the window stands on, each served by its own lane: until a piece is served, the window says it is
 *  waiting for it, never shows something made up. */
export type Piece = "bots" | "summaries" | "activity" | "routines" | "memory" | "pictures" | "router" | "tools" | "plugins" | "account" | "devices" | "models" | "key";
export type PieceState = "ready" | "waiting" | "failed";

export type ConnectionKind = "connecting" | "starting-engine" | "connected" | "reconnecting" | "behind" | "refused" | "unavailable" | "stopped";

/** How large a bot's character stands at the top of its chat. */
export type FigureSize = "small" | "medium" | "large";

export interface BotRow {
  id: string;
  name: string;
  /** The traits the person pinned (shape, colour); the rest comes from the name. */
  face?: BotFace;
  /** Its picture, where it has a character: square, for a circle (a `data:` URL). */
  portrait?: string;
  /** From the activity feed; `idle` until the feed says otherwise. */
  mood: ActivityState;
  /** The tool's wire name while `working`, never its arguments. */
  tool?: string;
  /** What the open bot is doing right now, in the engine's words (`turn_step`), while its turn runs; `null`: it answered. */
  step?: string | null;
  last?: { text: string; from: "user" | "bot" | "note"; at: number };
  unread: boolean;
  /** One of the pinned, which stand on top. */
  pinned?: boolean;
  /** The default bot (her record says the engine made her by default): the one the window opens on by itself. */
  default?: true;
}

/** A card the router placed in MOSS's window: its ids only (its words are sealed, drawn by its own frame). */
export interface CardRow {
  id: string;
  bot?: string;
  /** The session of the coding agent that asks: a press under the card opens it in MOSS Code. */
  session?: string;
  kind: string;
  /** A change the person made themselves (a device added, a level changed): confirmed where they made it, so the strip draws it without "needs you". */
  own?: true;
  /** The person started what it asks about (a plugin, a setting, a device): Settings shows it while it is open, and the bell has it too. */
  mine?: true;
  /** A title and one sentence (the no-internet card): its frame starts small and grows to what the page says it needs. */
  short?: true;
  /** It asks whether an app may be used: its page is a small card, so its frame starts low. */
  small?: true;
  /** The environment that takes its answer, while it can't be reached from here. */
  away?: string;
  /** In the conversation of the bot it belongs to, or in the window's own strip. */
  place: "conversation" | "strip";
  /** Its question in a few words, for its line behind the bell; left out, the line says whose it is. */
  title?: string;
}

/** One of the engine's notices (`notices.list`), as the window's list shows it: the sentence, where it is about as one plain
 *  line, when it was last said and how often. The sentence is drawn as text, never as markup. */
export interface NoticeRow {
  id: string;
  text: string;
  /** The keys of `text` and `said` (`toldWords`), where the engine sends them. */
  told?: { text?: Told; said?: Told };
  reviewFolder?: true;
  /** The computer, folder, file and bot it is about, each as a quoted name shortened in the middle, joined in one line; absent when it names none. */
  where?: string;
  /** How many more of the same kind from the same computer were folded into this one. */
  more?: number;
  at: number;
  count: number;
  seen: boolean;
  /** What a bot can't say itself, a card in its chat too: `text` is its few words, `said` the sentence under them. */
  warning?: Warning;
  said?: string;
}

export interface MossView {
  localEnvironment?: string;
  firstRun?: boolean;
  checkpoint?: string;
  sharedSetup?: boolean;
  /** `why`: the engine that answers isn't one MOSS can use yet; the start page says the reason then. */
  connection: { kind: ConnectionKind; reason?: string; /** A release notice's title, for the start page's card; `asks`: the person has something to do. */ title?: string; asks?: true };
  /** An update that waits for the person's press alone, because they went back from it: its line and its button. No `text`: the connection's
   *  own line says it. */
  update?: { text?: string; button?: string };
  pieces: Partial<Record<Piece, PieceState>>;
  /** The bots list has not been read yet on this connection (the engine is slow to answer, or not ready): the window says
   *  it is loading, never that there are no bots. Absent once the list has answered. */
  botsLoading?: true;
  bots: BotRow[];
  cards: CardRow[];
  /** Whether the microphone can run the voice plugin's talk command now, and why not when it can't. */
  talk?: { ready: true; speaking?: boolean; /** What became of the last hold, for its bot's conversation; `words`: said and not sent, for its message box (once for each `n`); `settings`: where he can change it, the system's own page of the microphone or Settings' Voice page. */ said?: { bot: string; why: string; words?: string; settings?: "microphone" | "voice"; n: number } } | { ready: false; why: string };
  /** The engine's release, when connected. */
  engine?: string;
  /** Who uses an app or the screen of this computer now (the engine's `computers.atWork`), for the menu bar. Absent while nobody does. */
  atWork?: AtWork[];
  /** The window is small in a corner now, while the bot it shows works with the screen (packages/app-release small-window.ts). */
  small?: true;
  /** One plain notice for the person (the background host the engine gave up starting), or none. */
  notice?: string;
  /** What the home's setup needs (the engine's `setup.state`): the setup guide opens by itself while it isn't ready and
   *  the person hasn't skipped it. Absent until the engine answers (an older engine never does). */
  setup?: SetupRow;
  /** A card the setup guide waits behind is pending (the old home's copy), though not drawn in this window. */
  setupWaits?: true;
  /** A pairing under way (Settings, Devices), as the engine's steps have it, and how many times the devices changed (the page reads
   *  its list again when this moves). Absent until the person starts a pairing, and until a device changes. */
  secretPrompts?: import("@waifucave/moss-protocol").SecretPrompt[];
  pairing?: PairingRow;
  /** Last chat pairing outcome, with no pairing credentials. */
  chatPairResult?: Pick<PairingRow, "bot" | "startedAt" | "ended">;
  devicesRev?: number;
  /** Moves when a setting changed (here, on another device, or by a bot): an open Settings and bot panel read theirs again. */
  settingsRev?: number;
  /** Moves when a bot changed, was archived or came back: its panel and the archive read theirs again. */
  botsRev?: number;
  /** The window language shared by both desktop apps on this environment. */
  language?: string;
  /** Moves when a routine changed (its file, or MOSS asked in a chat): an open Routines tab reads them again. */
  routinesRev?: number;
  /** The engine's notices for the person, newest first, and how many are unseen. Absent while there are none (or while the engine
   *  has none to give). The window shows a small count and a short list. */
  notices?: { unseen: number; items: NoticeRow[] };
  /** Who runs the bots now (the engine's lease, `main.get` and `lease_changed`), when known. Absent before the first read. `name` is that computer's name when this computer knows it. */
  botsRun?: BotsRunRow;
}

/** One quiet line in the bots list: who runs the bots. */
export interface BotsRunRow {
  state: "running" | "paused";
  name?: string;
}

/** The relay this computer's device links use (`device.relay.get`): n0's public relays by default, none, or the person's own server. */
export interface RelayRow {
  mode: "n0" | "off" | "custom";
  url?: string;
  /** The relay plugins installed (listed by what they bring, never by name): shown and not offered, as the links take none yet. Only `relay()` fills it. */
  plugins?: { id: string; name: string; why?: string }[];
}

/** A pairing of this computer with another device (spec §8.1): the code this computer shows (and the text a phone scans) with the time
 *  it stops working, then the step the engine's add card is at. The joining window shows the words for comparison. */
export interface PairingRow {
  startedAt?: number;
  bot?: string;
  joined?: true;
  /** The short code to enter on the other device, when the engine has one. */
  code?: string;
  /** The pairing's text: what the picture a phone scans holds, and what is typed or pasted on a computer when there is no short code. */
  qr?: string;
  /** When the code stops working, in ms. */
  expiresAt?: number;
  /** Another device is in: the engine's add card is up (or on its way) and holds the four words. */
  checking?: boolean;
  /** Only on the joining device, for comparison with the host's card. */
  joining?: boolean;
  words?: string[];
  /** The name the other device gave itself, once known. */
  peerName?: string;
  /** While the code waits: a device tried to join and was turned away, said in the engine's words (never the other device's own text). */
  note?: string;
  /** It ended: said in words (a device added, a failure, an expired code). */
  ended?: string;
}

/** The engine's answer to "is this home set up for a first reply" (`setup.state`). */
/** Where the Windows sandbox for bots' commands stands (the engine's `sandbox.state`): the sentence and the button are the engine's, drawn as they are.
 *  `supported` is false off Windows, and then nothing is shown. */
export interface SandboxRow {
  supported: boolean;
  kind: "ready" | "missing" | "needs-update" | "unavailable" | "unsupported";
  say: string;
  button?: string;
  working: boolean;
  last?: { result: "done" | "declined" | "failed"; say: string };
}

/** "Use moss in the terminal" (the engine's `cli.path.get`): whether a new terminal finds `moss`, read from the shell startup file (Windows:
 *  the user's Path); the line is the engine's. `available` is false where the switch can't be set here, and the line says why. */
export interface CliPathRow { available: boolean; on: boolean; say: string }

/** What macOS has granted MOSS Screen, the program that shares this computer's screen (the engine's `screen.permissions`). `available` is false
 *  where this computer has no such program, with the engine's `reason`. */
export interface ScreenGrantsRow {
  available: boolean;
  reason?: string;
  screenRecording: boolean;
  accessibility: boolean;
  /** Said by a Windows or Linux computer, which has no macOS grants (a Mac says neither). */
  os?: "windows" | "linux";
  /** Linux: X11 (nothing to allow) or Wayland. */
  session?: "x11" | "wayland";
  /** A Mac from macOS 27.3 on, when control may be given for chosen apps only. */
  limited?: boolean;
}

export interface SetupRow {
  ready: boolean;
  missing: ("provider" | "model" | "default-provider")[];
  /** The providers the person added, by catalog id. */
  providers: string[];
  default?: { model: string; source: "chosen" | "computed"; effort?: string };
  /** The default model the settings name while its provider isn't signed in (`missing` has `default-provider`). */
  signedOut?: string;
  /** `not-running`: `signedOut`'s provider is a local server that isn't running (said so, never as signed out). */
  signedOutWhy?: "not-running";
  /** Each added provider's recommended default (its family's model and effort), where it has one. */
  recommended?: Record<string, { model: string; effort?: string }>;
  /** The local servers that answered, each one the person has, with how many models it lists (0: none pulled yet). */
  local?: Record<string, number>;
  /** The model MOSS runs itself, where this environment has it: it answers while nothing is set up. */
  localModel?: { model: string; name: string };
  /** While its files aren't on this environment yet: where they stand, in the engine's sentence. */
  localNotHere?: string;
  dismissed: boolean;
}

/** A model provider the setup guide offers, with its own way in: its terms first (a link main opens, or a short text),
 *  then a key or a sign-in. */
export interface ProviderRow {
  pluginId: string;
  name: string;
  /** The catalog providers the plugin serves (its manifest's `models[].provider`): added when setup counts one of them. */
  providers?: string[];
  /** A local server's plugin: whether it answers now, and how many models it lists that can chat. */
  local?: { running: boolean; models: number };
  terms?: { link: true } | { text: string };
  auth: { index: number; method: "api-key" | "oauth-pkce" | "custom" | "core"; state: string; /** The sign-in that takes over a key saved for another provider. */ saved?: number; secret?: string; account?: string; help?: string; reason?: string }[];
}

export interface Attachment {
  /** The file's name as shown (its last path segment), never its contents. */
  name: string;
  kind: "file" | "image";
  /** A reply file's preview picture (a data URL the engine made), when the reply drew it inline. */
  preview?: string;
  /** The entry's `n` and its event's `seq`, for a reply file the engine's door opens by entry. */
  n?: number;
  seq?: number;
  /** The entry's state as recorded (`ok`, `too_large`, `unchecked`). */
  state?: string;
  /** Whoever sent it wrote these for this one file: shown with it. */
  title?: string;
  caption?: string;
  /** Its id in the library, for the small picture of one that came without. */
  kept?: string;
  /** Its id in the library's list, for one that is opened from there. */
  library?: string;
  /** A picture the person sent, by its number in their message: its small picture comes by it (`preview`). */
  sent?: number;
  /** How large that one is, so its place has its size before the small picture is there. */
  width?: number;
  height?: number;
}

/** A file as the window shows it, and whose it is: one a bot or the person sent (`seq` and `n` where the engine knows it by them), or one in
 *  the bot's own folder (`path`). */
export interface ShownFile extends Attachment { bot: string; path?: string }
/** Only the window's temporary addresses cross the bridge. A `page` comes with its source as `text`. */
export interface FileLook { picture?: string; text?: string; page?: string; media?: { url: string; mediaType: string } }

/** One question a bot asked (`AskUserQuestion`): its words and its options, as plain data. */
export interface QuestionView {
  question: string;
  /** A short chip (12 characters at most). */
  header?: string;
  /** None: answered by typing; two to four: a menu, always with a free-text box beside it. */
  options: { label: string; description?: string; preview?: string }[];
  multiSelect: boolean;
  placeholder?: string;
}

/** A bot's question in its conversation: open until the person answers it (with what was chosen) or skips it; it waits for no turn, so it stays
 *  open across turns, a quit and a restart. Expired and withdrawn are how an older engine ended one. */
export interface QuestionState {
  callId: string;
  questions: QuestionView[];
  state: "pending" | "answered" | "skipped" | "expired" | "withdrawn";
  /** Keyed by the question's text. */
  answers?: Record<string, string>;
  notes?: Record<string, string>;
}

/** Maximum length of a draft and one outgoing message in this app. */
export const MESSAGE_MAX = 100_000;

export interface Message {
  /** A core receipt in the conversation. The name alone. */
  savedSecret?: string;
  id: string;
  from: "user" | "bot" | "note" | "question" | "report";
  /** A report or a message from someone else (a coding agent, another bot, a session, a plugin), when `from` is `report`: a small card
   *  with its title ("Codex finished", "From Juniper"), tinted by how it ended; `text` is its body, which may be empty (the title still
   *  says it). Markdown unless a plugin wrote it. */
  report?: { title: string; tone: "ok" | "bad" | "quiet"; markdown: boolean };
  /** A bot's question, when `from` is `question` (its text is empty). The same id again is the same question, changed. */
  question?: QuestionState;
  /** The person's and a note's words are drawn as text; the bot's reply as Markdown (bold, lists, code, links), never as
   *  HTML: nothing a model wrote reaches the page as markup. */
  text: string;
  at: number;
  files?: Attachment[];
  /** The one short line a `send_file` call gave over its files, drawn over the chips. */
  replyCaption?: string;
  /** A connector's page (MCP Apps) a bot attached to its own message (`MessagePerson`'s `page`): `callId` names the call it was drawn from, for
   *  `main/app-page.ts`; `from`: the connector, for whoever can't open it. `text` says what it is without it. */
  page?: { callId: string; from: string };
  /** The person's answer to a bot's question: each question with what they answered, or "Skipped". */
  answered?: { question: string; answer: string }[];
  /** The question this bubble answers or skips, named small above it. */
  quoted?: string;
  /** The call id of the question this bubble answers or skips: that question's settled card is not drawn beside it. */
  answers?: string;
  /** A note that a turn ended in an error: the conversation offers Try again while it is the last thing there. */
  failed?: true;
  /** A note that says why the turn that ends right after it failed: the two are drawn as one line. */
  why?: true;
  /** Latest failed turn only. No button for a permanent error. */
  recovery?: "shorten" | "none";
  failureCode?: string;
  failureDetail?: string;
  /** A note about the connection, a plan or the model, which the bot can't say itself: a card like a failed turn's, orange, or red when the model has ended. */
  warning?: Warning;
  /** Its words by their key, where the engine sends one. */
  told?: Told;
  /** The coding session this message says the bot started: its block stands here, and not again where the bot names it. */
  opened?: string;
  /** The `seq` of the event this message was first shown as, which a later delivery change names. */
  seq?: number;
  /** How the message stands while it is not simply with the model: `queued` waits for the next turn, `not_delivered` was dropped
   *  (with the engine's reason when it gave one). Absent: nothing to say. The same id again is the same message, changed. */
  delivery?: MessageDelivery;
  /** The whole bubbles there are of an answer the bot is still writing; there is one at most, and each comes with all of them. */
  coming?: true;
  /** The answer those bubbles begin: it takes their place. */
  came?: true;
  /** It was there before this window followed the conversation: it stands, without coming in. */
  stood?: true;
  /** In a bot's conversation: the engine's id of it (`MessageId`), which a reply to it and a reaction name. */
  message?: string;
  /** The message it answers, when it is a reply to one (its `id`), and how that one begins (`replied`, for when it isn't loaded here); the first message of that thread
   *  (its `id`); the bot's reaction to it and the person's own, each on its piece (`MessagePiece`: the nth of `replyPieces` from "0", a file by its `n` as "f1"); whether its sender corrected it (its words are
   *  the corrected ones), or took it back: then nothing of it is here but its place. The same id again is the same message, changed. */
  replyTo?: string;
  replied?: { from: "user" | "bot"; text: string; files?: string[]; takenBack?: true };
  /** The bubble of it that was held (`HeldBubble`), and the engine's id of that message. */
  replyOn?: HeldBubble & { message: string };
  thread?: string;
  reaction?: string;
  ownReactions?: Record<string, string>;
  edited?: true;
  takenBack?: true;
  /** It leaves the conversation without a trace: the files sent with a message that was taken back. Only ever heard live. */
  gone?: true;
}

/** One bubble of a message, held to answer it (the protocol's `MessageReplyOn`): which piece, and what it says, its own name first where it isn't words. */
export interface HeldBubble { piece: string; words?: string }

/** No internet (it waits, or the local model answered), an allowance or a plan used up, a model that has ended. */
export type Warning = "waiting_for_internet" | "local_model" | "waiting_for_allowance" | "plan" | "model_ended";
export type MessageDelivery = { state: "queued" } | { state: "not_delivered"; why?: string };

export interface ConversationPage {
  bot: string;
  messages: Message[];
  hasMore: boolean;
  /** The seq to page back from. */
  before?: number;
}

/** Where a routine runs (`ROUTINE_THREADS`): in the conversation, or beside it, as a copy of it or with its instructions alone. */
export type RoutineThread = "main" | "fork" | "new";

export interface RoutineRow {
  id: string;
  name: string;
  /** Its triggers in words (`Every day at 9:00`). */
  schedule: string;
  paused: boolean;
  /** The engine's state: on, paused (by the person or by MOSS), waiting for the person's OK on a raised level, a copy
   *  with the same id, or its bot removed. Only an `active` one can run now. */
  state: "active" | "paused" | "waiting-for-ok" | "duplicate" | "bot-removed";
  /** Why MOSS paused it, while it stays paused. */
  pausedWhy?: string;
  /** It runs once, then goes from the list. */
  once?: true;
  /** Its runs of the last 30 days, and how many brought something. */
  lately?: { runs: number; brought: number };
  /** Who made it, as far as that is known, and when. */
  made?: { by: "itself" | "conversation"; at?: number };
  /** Its schedule trigger as written (`every 6h`, `0 8 * * 1-5`), for the edit form; none when it has no schedule. */
  scheduleSpec?: string;
  /** The type of the plugin's trigger that starts it, where that alone does. */
  trigger?: string;
  /** Where it runs. */
  thread: RoutineThread;
  /** The time zone its times are in, where that isn't the person's. */
  zone?: string;
  nextRunAt?: number;
  /** The environment it runs on, when that is another one. */
  on?: string;
}

/** A routine the person makes themselves (`routine.create`): what it is called, when it runs and what it does; the rest as in an edit. */
export type RoutineNew = {
  name: string;
  instructions: string;
  thread?: RoutineThread;
} & ({ schedule: string; trigger?: never } | { trigger: { type: string; fields: Record<string, string> }; schedule?: never });

/** What starts a routine where a plugin's trigger does (`routine.get`): its values, and the fields to change them in, as the plugin describes them. */
export interface RoutineTrigger {
  type: string;
  title: string;
  fields: Record<string, string>;
  /** What a field's value is called, where the value is an id: shown in its place. */
  names?: Record<string, string>;
  /** How it works now, in the plugin's words. */
  note?: string;
  form: { key: string; title: string; required?: true; example?: string; max?: number; /** It has this one value or none: a switch. */ only?: string }[];
}

/** One thing beside the time that can start a routine where its bot runs (`routine.starts`). */
export interface RoutineStart extends Pick<RoutineTrigger, "type" | "title" | "form"> {
  /** Its service has to be connected first; `card`: by its card (`connectPart`), not on its page in Settings; `on`: the environment, when that is another one. */
  connect?: { plugin: string; name: string; card?: true; on?: string };
}

/** What the person changes on a routine (`routine.edit`): its file is rewritten by the engine. */
export interface RoutineEdit {
  name?: string;
  schedule?: string;
  /** Other values for its trigger's fields; an empty one takes the field out. */
  trigger?: { type: string; fields: Record<string, string> };
  instructions?: string;
  paused?: boolean;
  thread?: RoutineThread;
}

/** One file of a bot's memory, as the engine serves it to MOSS (`memory.list`): read only here. */
export interface MemoryFileRow {
  path: string;
  size: number;
  modifiedAt: number;
}

export interface PictureRow {
  id: string;
  /** The plugin that publishes it (its id, shown beside the picture), and its name when the engine lists it. */
  publisher: string;
  publisherName?: string;
  tool?: string;
  width: number;
  height: number;
  screen: boolean;
}

/** One frame of a live picture: inert pixels, a data URL of an image the engine checked. */
export interface PictureFrameView {
  id: string;
  seq: number;
  url: string;
}

export interface ToolRow {
  server: string;
  tool: string;
  availability: ToolAvailability;
  /** What the plugin declares, which is the default (`preload` is always on, `on-demand` on demand). */
  declared?: ToolAvailability;
  permission: "allow" | "ask" | "deny";
  title?: string;
  /** The server marks it as changing nothing: which of the page's two groups it stands in. */
  readOnly?: boolean;
  isNew?: boolean;
  /** What a card's "Always allow" kept, for one bot or, with none, for the coding sessions. */
  cardRules?: { bot?: string; botName: string; computers: string[] }[];
}

export interface PluginRow {
  labels?: string[] | undefined;
  id: string;
  name: string;
  enabled: boolean;
  tools: ToolRow[];
  /** Its services by the names the person knows them by, when it has several, and those that list no tools until they are connected. */
  services?: { server: string; name: string }[];
  unconnected?: string[];
  /** The servers of its connectors that say of none of their tools whether it only reads. */
  unmarked?: string[];
  /** From where its tools on a device are used; absent where it has none there. */
  place?: "attached" | "home";
}

/** MOSS's own Settings (spec §6.10, R8): each section is the engine's data, or "waiting" while its piece isn't served. */
export interface SettingsView {
  account: { signedIn: boolean; name?: string; email?: string } | "waiting";
  /** The keys and sign-ins of the plugins that have any (models, voices): their state, never a key. */
  signIns: { pluginId: string; name: string; index: number; method: "api-key" | "oauth-pkce" | "custom" | "core"; state: string; /** The sign-in that takes over a key saved for another provider, when there is one that fits. */ saved?: number; account?: string; /** Why it isn't on, in the engine's words. */ reason?: string; /** The secret it fills, when the plugin has several sign-ins. */ secret?: string; from?: { computer: string; at: number }; renewsOn?: { computer: string; self: boolean; waiting?: "off"; id?: string } }[] | "waiting";
  /** The approval level of each computer (this one first). */
  computers: { name: string; level: string; /** This computer: its own screen is not watched from itself. */ self?: true; screenUnavailable?: "Offline" | "No display" }[] | "waiting";
  devices: { id: string; name: string; kind: string; apps?: ("moss" | "code")[]; here?: boolean; main?: boolean; online?: boolean; lastSeen?: number; since?: number }[] | "waiting";
  /** Devices this environment alone had removed: the person's others have them, and one can be added back. */
  removedHere?: { id: string; name: string; kind: string }[];
  /** Devices the list names that this environment's MOSS never confirmed: none is let in. */
  unconfirmed?: { id: string; name: string; kind: string }[];
}

/** A choice as the one settings list describes it: its title, choices and help, and the one in force. */
export interface ListedChoice { title: string; help?: string; value: string; choices: { value: string; title: string }[]; change: string }

/** One of a plugin's declared bot-scoped settings (a voice plugin's voice for this bot), drawn generically from its schema. */
export interface BotSetting {
  pluginId: string;
  pluginName: string;
  key: string;
  type: "string" | "number" | "boolean" | "enum" | "color" | "secret";
  title: string;
  description?: string;
  /** `detail`: a few words beside it, such as its price; `help`: a sentence shown while it is the one picked. */
  options?: { value: string; title: string; detail?: string; help?: string }[];
  /** The options aren't all there is: another may be typed. */
  more?: true;
  /** The plugin offers its default through a null write. */
  reset?: true;
  min?: number;
  max?: number;
  value?: unknown;
  set: boolean;
  /** `look`: about how the bot looks, so it stands on its look page. */
  about?: "look";
  /** What it needs isn't there now: not shown. */
  idle?: true;
}

/** A bot's own record for its Edit view (the person's: name, model, effort, face pins). The instructions' text is read on
 *  its own (`botInstructions`). */
export interface BotRecordRow {
  toolType?: ListedChoice;
  id: string;
  name: string;
  model?: string;
  effort?: string;
  isDefault?: boolean;
  /** The "visual answers" switch: absent reads as on. */
  visualAnswers?: boolean;
  /** "Sets routines by itself": absent reads as on. */
  ownWork?: boolean;
  /** Whether its pages may open what is on the local network (the settings list's entry); absent where that can't be changed. */
  lan?: boolean;
  face?: BotFace;
  instructionsBytes: number;
}

/** A change to a bot's record or instructions; `null` clears a field back to the default. */
export interface BotEdit {
  name?: string;
  instructions?: string;
  model?: string | null;
  effort?: string | null;
  /** `null` is on again (the switch's default). */
  visualAnswers?: boolean | null;
  ownWork?: boolean | null;
  face?: BotFace | null;
}

/** A model the person can give a bot (`models.list`). */
export interface ModelRow {
  id: string;
  title: string;
  provider: string;
  /** Its provider is signed in, so it can run a turn now. */
  ready: boolean;
  /** The effort levels it lists (none: it has no effort choice). */
  efforts?: string[];
  /** Its own default level, one of `efforts`. */
  defaultEffort?: string;
  /** A faster mode of another listed model (`models.list`'s `variantOf`, the catalog row's own field): the base model's id
   *  and the provider's own word for the mode. The bot page lists the base model once and offers its modes as Speed. */
  variantOf?: { model: string; label: string };
  /** The day its provider ends it (`YYYY-MM-DD`), from a month before (`models.list`'s `endsOn`). */
  endsOn?: string;
}

/** A model's row in a picker: its name, its provider, and what is to be known before picking it. */
export function modelRowText(m: Pick<ModelRow, "title" | "provider" | "ready" | "endsOn">): string {
  return `${m.title} · ${m.provider}${m.ready ? "" : ` ${windowText("moss.bots.model.notSignedIn")}`}${m.endsOn === undefined ? "" : ` · ${modelEnds(m.endsOn)}`}`;
}

/** What the window may ask MOSS's main process: a fixed list, never a generic call (preload.ts). */
/** One thing picked or dropped for the composer: its name and id (never a path or bytes); `note` is one plain line to show
 *  (a picture over 5.8 MB goes as a file). */
export interface Attached { id: string; name: string; kind: "image" | "file"; note?: string; /** A small picture of it (a data URL), where there is one. */ preview?: string }

/** What the main process asks the window to show: a bot's conversation, the settings page (the app menu's Settings item), or the panel a new bot is made in. */
export type ShowWhat = { bot: string } | { page: "settings"; section?: string; item?: string } | { page: "new-bot" }
  /** What the person started and has to confirm, from its notification: it stands over the window, or over Settings while those are open. */
  | { card: string };

/** The notifier's switches, by its own field names. */
export const NOTIFICATION_KEYS = ["needsYou", "agentDone", "sounds"] as const;
export type NotificationKey = (typeof NOTIFICATION_KEYS)[number];
export type NotificationSwitches = Record<NotificationKey, boolean>;

/** The window's look: light, dark, or the system's. */
export type Theme = "light" | "dark" | "system";

/** A coding session a bot points to, as it is now. */
export interface CodingSessionNow {
  id: string;
  title?: string;
  /** The environment it runs in, and what it is doing in a word; none when there is nothing to say. */
  computer: string;
  state?: string;
  /** The bot that started it. */
  bot?: string;
  /** No coding agent's: a task its bot gave to a copy of itself. There is nothing to open. */
  task?: true;
  /** The coding agent it runs on, as its mark is drawn. */
  agent?: AgentMarkProps["backend"];
}

/** What came of a file a reply listed. `on`: the other environment it lies on; `state`: that one is off, or the person deleted the file from
 *  the library; `why`: a sentence for the person when it wasn't opened. */
export interface OpenedReplyFile { ok: boolean; exists?: boolean; size?: number; on?: string; state?: "away" | "deleted"; why?: string }

export interface MossBridge {
  menuDraft?(bot: string): Promise<string>;
  menuPreferences?(change?: { enabled: boolean; shortcut: string }): Promise<MenuPreferences | undefined>;
  menuAction?(action: MenuAction): void | Promise<string | undefined>;
  view(): Promise<MossView>;
  onView(fn: (view: MossView) => void): () => void;
  /** What the window shows now: a bot's conversation, or a page with none (presence's `showing`). */
  showing(page: { bot: string } | { page: "plugins" | "settings" | "none" }): void;
  /** A bot's conversation the engine asked this window to show (`app.show` with `what: { kind: "bot" }`, "Open in MOSS" from
   *  MOSS Code): the one waiting when the window loads, and each after it. */
  pendingShow(): Promise<ShowWhat | undefined>;
  onShow(fn: (what: ShowWhat) => void): () => void;
  conversation(bot: string, before?: number): Promise<ConversationPage | { waiting: true }>;
  onMessage(fn: (bot: string, message: Message) => void): () => void;
  /** A bot's conversation must be read again whole: the engine's log of it was set back on this computer (another computer
   *  runs the bot now). Absent on an older main process. */
  onConversationReset?(fn: (bot: string) => void): () => void;
  /** Sends the person's words to a bot, with the pictures and the files they picked (`pickAttachments`' and `dropAttachments`'
   *  ids, by kind); main takes it only right after their own key press or click. The engine's refusal of a file (too many,
   *  too big, a folder) comes back as its own plain sentence in `why`. */
  /** `about`: the file the person looks at while writing; it goes along as an attached one does. */
  send(bot: string, text: string, images?: readonly string[], files?: readonly string[], about?: ShownFile, /** The message this answers. */ replyTo?: string, /** The bubble of it that was held. */ on?: HeldBubble): Promise<{ ok: true } | { ok: false; why: string; /** It was `about` that couldn't go along. */ about?: false }>;
  /** The person reacts to a message, or takes the reaction back (`null`), by their own press. `message`: its `id`; `piece`: which piece of it (`MessagePiece`; left
   *  out: the first bubble); `words`: what the piece says, for the bot. The message comes again with it (`onMessage`). Absent on an older main process. */
  react?(bot: string, message: string, emoji: string | null, piece?: string, words?: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** The whole thread of replies a message is in, oldest first, also what isn't loaded; `more`: some between its first message and these were left out. */
  replyThread?(bot: string, message: string): Promise<{ messages: Message[]; more: boolean } | undefined>;
  /** Opens a connector's page a message of `bot`'s names (`Message.page`): the address its frame loads, and the most height it gets. Undefined: it
   *  can't be shown any more. */
  pageOpen?(bot: string, callId: string): Promise<{ src: string; maxHeight: number } | "waiting" | undefined>;
  pageClose?(src: string): void;
  /** One JSON-RPC message from the page at `src`. Whether the person pressed in it is main's to say. */
  pageRequest?(bot: string, callId: string, message: unknown, src: string): Promise<{ messages: Record<string, unknown>[]; size?: { width: number; height: number }; openLink?: string } | undefined>;
  /** The person picks what to attach (main's own file dialog, any file): a PNG, JPEG or WebP up to 5.8 MB is a picture (at most
   *  4), anything else a file (at most 10); their names and the ids `send` takes. Never their bytes or paths in the window. */
  pickAttachments(): Promise<Attached[] | { why: string }>;
  /** Files dropped or pasted, including pictures without paths. Main keeps them as it does the dialog's. */
  dropAttachments(files: readonly File[]): Promise<Attached[] | { why: string }>;
  /** The person removed a chip, or its composer went away (they switched bots): main lets go of what it kept for these ids. */
  releaseAttachments(ids: readonly string[]): void;
  /** Attaches a file the window shows to the message being written to a bot; it comes back through `onHanded`. */
  handFile?(bot: string, file: ShownFile): Promise<void>;
  /** Main brings something for the message to a bot, whichever one is open: the window opens that bot, and its message box takes it, unsent. `why`:
   *  what couldn't be brought. */
  onHanded?(fn: (bot: string, items: Attached[], why?: string) => void): () => void;
  /** A shown file is about to be dragged (the button went down on it: true once the system could take it), or is dragged now (`start`): the system's
   *  own drag, out of the window too. */
  dragOut?(file: ShownFile, start: boolean): Promise<boolean>;
  /** A file's tab is in front, and how it is closed: W with Cmd or Ctrl closes it before the window. None: the chat is in front. */
  fileInFront?(close: (() => void) | undefined): void;
  /** Opens a shown file in its own app, or shows it in its folder. */
  openShown?(file: ShownFile, action: "open" | "reveal"): Promise<{ ok: boolean; why?: string }>;
  editorCatalogue?(): Promise<import("./editors").EditorCatalogue>;
  editorOpen?(file: ShownFile, mode: "draft" | "open" | "preview"): Promise<string | undefined>;
  editorClose?(src: string): void;
  /** The document of a bot's character, or undefined where it has none; `have`: the one shown now, answered again while it still holds. */
  figureOpen?(bot: string, have?: string, still?: boolean, small?: boolean): Promise<{ src: string; size: FigureSize } | undefined>;
  figureClose?(src: string): void;
  fileLook?(file: ShownFile): Promise<FileLook>;
  libraryPage?(id: string): Promise<string | undefined>;
  /** A small preview of one of the library's files: a picture (a data URL) or a text's beginning. */
  libraryPreview?(id: string): Promise<{ picture?: string; text?: string }>;
  /** Makes a bot with the model the person chose in the + flow (one of `models`), so its first turn has a credential. */
  createBot(name: string, model?: string, face?: BotFace, effort?: string, /** What it should do, in the person's words; its instructions. */ instructions?: string): Promise<{ ok: true; id: string } | { ok: false; why: string }>;
  markRead(bot: string): void;
  /** Puts a bot at `index` of the pinned or of the others, counted without it (`bot.setOrder`). */
  placeBot(bot: string, to: { pinned: boolean; index: number }): void | Promise<string | undefined>;
  pinBot(bot: string, pinned: boolean): void | Promise<string | undefined>;
  /** The bot's routines on every environment; `away`: those that can't be reached now, so theirs aren't among them. */
  routines(bot: string): Promise<{ rows: RoutineRow[]; away: string[] } | { waiting: true }>;
  /** What can start one of the bot's routines beside a time, where the bot runs; undefined when it can't be read, as from an environment whose MOSS is older. */
  routineStarts(bot: string): Promise<RoutineStart[] | undefined>;
  /** Asks for one of the Mac's own apps to be connected (`plugin.install` from `part`), after the person's own press: its card comes up in the window. */
  connectPart(plugin: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** A routine's instructions as its file has them now (`routine.get`), for the edit form, with what starts it where a plugin's trigger does. */
  routineInstructions(bot: string, id: string): Promise<{ text: string; trigger?: RoutineTrigger; /** One a call of its web address starts: the address, once there is one, and whether its key was given already. */ webhook?: { url?: string; keyGiven?: true } } | { ok: false; why: string }>;
  /** Runs a routine now (`routine.runNow`), after the person's own press. */
  runRoutine(id: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** Makes a routine of the person's own (`routine.create`), after their own press; the engine's why on a refusal. */
  createRoutine(bot: string, routine: RoutineNew): Promise<{ ok: true; routine: RoutineRow } | { ok: false; why: string }>;
  /** Pauses, resumes or edits a routine (`routine.edit`), after the person's own press; the engine's why on a refusal. */
  editRoutine(bot: string, id: string, patch: RoutineEdit): Promise<{ ok: true; routine: RoutineRow } | { ok: false; why: string }>;
  /** Takes a routine away for good (`routine.remove`), after the person's own press. */
  /** The person's press: the routine's web address with its key in it, from the engine to the clipboard; the page is never given it. `again`: with a new key, and
   *  the one before stops working. */
  copyRoutineAddress?(bot: string, id: string, again: boolean): Promise<{ ok: true } | { ok: false; why: string }>;
  removeRoutine?(bot: string, id: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** A bot's memory files and one file's text (`memory.list`, `memory.read`): read only. */
  memory(bot: string): Promise<MemoryFileRow[] | { waiting: true }>;
  memoryFile(bot: string, path: string): Promise<{ text: string } | { ok: false; why: string }>;
  pictures(bot: string): Promise<PictureRow[] | { waiting: true }>;
  openPicture(id: string): Promise<boolean>;
  closePicture(id: string): void;
  onPictureFrame(fn: (frame: PictureFrameView) => void): () => void;
  /** A card's sealed frame for this window: its single-use `moss-sealed://` URL, or undefined. */
  /** `place`: a card can stand in the message box and behind the bell at once, each a page of its own. */
  cardFrame(cardId: string, place?: "box" | "bell"): Promise<string | undefined>;
  onCardPaint?(fn: (cardId: string) => void): () => void;
  onCardHeight(fn: (cardId: string, height: number, place?: "box" | "bell") => void): () => void;
  /** Why a press on a card's button was refused, in plain words, to show beside the card. */
  onCardSaid(fn: (cardId: string, words: string) => void): () => void;
  /** The microphone button in `bot`'s conversation: held down and let go (main runs the voice plugin's talk command, for that bot alone). */
  talk(phase: "down" | "up", bot: string): void;
  /** Opens the system's own settings where he lets MOSS use the microphone. */
  openMicrophoneSettings?(): Promise<boolean>;
  plugins(): Promise<PluginRow[] | { waiting: true }>;
  setAvailability(server: string, tool: string, availability: ToolAvailability): Promise<boolean>;
  /** Adds a plugin from a link, behind the normal OK card (the router draws it here); a file is picked by main. */
  addPlugin(from: { link: string } | { file: true } | { folder: true }): Promise<{ ok: true } | { ok: false; why: string }>;
  settings(): Promise<SettingsView>;
  botSettings(bot: string): Promise<BotSetting[] | { waiting: true }>;
  /** A person's change to a bot's plugin setting; main takes it only right after their own press. */
  setBotSetting(bot: string, pluginId: string, key: string, value: unknown): Promise<boolean>;
  /** The look the person chose (`ui.settings`' appearance, the one MOSS Code's Settings sets too): light, dark or the system's.
   *  Main applies it to the window as it answers. */
  guideStep?(step: string): Promise<void>;
  retryEngine(): Promise<void>;
  /** Installs the update of `MossView.update`; main takes it only right after the person's own press. */
  installUpdate(): Promise<boolean>;
  appearance(): Promise<{ theme: Theme } | { waiting: true }>;
  /** A person's pick of the look; main takes it only right after their own press, and applies it once the engine kept it. */
  setAppearance(theme: Theme): Promise<boolean>;
  /** The app-icon choice main keeps (`app-icon.json`): automatic, or one face of the six. */
  appIcon(): Promise<string>;
  /** A person's pick of the app icon; main takes it only right after their own press and wears it at once. */
  setAppIcon(choice: string): Promise<boolean>;
  /** The notifier's own switches (the desktop notifier's settings, as MOSS Code's Settings and its Plugins page edit
   *  them): none when the engine has no such plugin. */
  notifications(): Promise<NotificationSwitches | { waiting: true }>;
  /** A person's flip of one switch; main takes it only right after their own press. The engine's why when it isn't kept. */
  setNotification(key: NotificationKey | `push.${string}`, on: boolean): Promise<{ ok: true } | { ok: false; why: string }>;
  /** A computer's approval level: the engine raises a sealed card (a sensitive change), which the router places here. */
  setLevel(computer: string, level: string): Promise<{ ok: boolean; why?: string }>;
  /** One of Settings' own engine calls (main/settings-calls.ts names them all): a change only right after the person's press.
   *  Absent on an older main process. */
  settingsCall?(method: string, params: unknown): Promise<{ ok: true; value: unknown } | { ok: false; why?: string }>;
  /** How agents reach other environments (`computers.mode`, through the one settings list): the person's own pick in
   *  Settings. Absent on an older main process. */
  setAttachMode?(mode: string): Promise<boolean>;
  setBotToolType?(bot: string, value: string): Promise<boolean>;
  setBotLan?(bot: string, on: boolean): Promise<boolean>;
  /** Pairing another device (spec §8.1), each the person's own press: show a code here, or enter the other device's. Only the host approves.
   *  The joining window shows the words for comparison. The engine's why on a refusal. */
  submitSecret(request: string, value: string | null): Promise<boolean>;
  pairBegin(): Promise<{ ok: true } | { ok: false; why: string }>;
  pairJoin(code: string): Promise<{ ok: true } | { ok: false; why: string }>;
  pairCancel(): Promise<boolean>;
  removeDevice(id: string): Promise<boolean>;
  /** A tool's permission (always allow / ask / always block), the person's own, after their press. */
  setPermission(server: string, tool: string, permission: "allow" | "ask" | "deny"): Promise<boolean>;
  /** Signs in with one of a plugin's `auth` entries: a key goes in once and never comes back; for a browser sign-in
   *  main opens the page itself (the window never sees the link). `then`: what the same press is for besides, the sign-in to the person's
   *  account the provider is reached with, or the choice a key was given for (`picked`: whether it was kept). */
  signIn(pluginId: string, index: number, key?: string, then?: { account?: "discord" | "google"; pick?: { computer: string; id: string; value: string } }): Promise<{ state: string; picked?: boolean } | { ok: false; why: string }>;
  /** Signs out of one entry, after the person's yes on a sealed card the router places here. */
  signOut(pluginId: string, index: number): Promise<boolean>;
  /** "Renew here instead" on a sign-in whose renewing computer is off (`renewsOn.id`): this computer renews it from then
   *  on. `sign-in`: its token ended; `failed`: nothing changed. */
  renewHere?(id: string): Promise<{ state: "renewed" | "sign-in" | "failed" } | { ok: false; why: string }>;
  /** Starts the waifucave account's sign-in with Discord or Google after the person's press: main opens the engine's page in
   *  their browser (https only; the window never sees it). A refusal comes back in the engine's own sentence. */
  accountSignIn(provider: "discord" | "google"): Promise<{ ok: true } | { ok: false; why: string }>;
  /** Signs this computer out of the account, after the person's press. */
  accountSignOut(): Promise<{ ok: true } | { ok: false; why: string }>;
  botRecord(id: string): Promise<BotRecordRow | { waiting: true }>;
  /** The bot's instructions as they are now (`bot.instructions.get`, the person's own client only), so an edit never
   *  writes over text the person couldn't see; waiting while the engine doesn't serve it. */
  botInstructions(id: string): Promise<{ text: string } | { waiting: true }>;
  editBot(id: string, patch: BotEdit): Promise<boolean>;
  /** Archives a bot after the person's press (nothing is deleted); `archivedBots` lists them and `restoreBot` brings one
   *  back with its conversation whole. */
  archiveBot(id: string): Promise<boolean>;
  /** The deletion lane: each asks the engine, which raises its own sealed card naming what goes and what stays; only the
   *  person's yes there deletes. `false` when the engine didn't take the ask. A bot, listed or archived (`bot.delete`); a
   *  bot's conversation (`session.delete` of its main session: it starts again empty); the account (`account.delete`);
   *  and everything MOSS keeps here (`home.erase`: the apps quit, then the engine erases). */
  deleteBot(id: string): Promise<boolean>;
  deleteConversation(bot: string): Promise<boolean>;
  deleteAccount(): Promise<boolean>;
  eraseEverything(): Promise<boolean>;
  archivedBots(): Promise<{ id: string; name: string }[] | { waiting: true }>;
  restoreBot(id: string): Promise<boolean>;
  /** Try again on the bot's failed latest turn (`session.resend`): the engine sends the same words once more, after the
   *  person's own press. */
  retry(bot: string, action?: "shorten"): Promise<{ ok: true } | { ok: false; why: string }>;
  /** Answers the bot's waiting question (`session.answer`), after the person's own press: the answers are keyed by the
   *  question's text, and a question that no longer waits is refused in plain words. */
  answer(bot: string, callId: string, answers: Record<string, string>, notes?: Record<string, string>): Promise<{ ok: true } | { ok: false; why: string }>;
  /** Skips the bot's open question (`session.answer` with `skipped`), after the person's own press; the bot is told it was skipped. */
  skipQuestion(bot: string, callId: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** Stops the bot's turn now (`session.interrupt`, background tasks keep running), after the person's own press; a question
   *  waiting in it is withdrawn. */
  stop(bot: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** The window is small and the person wants it large again. */
  enlarge?(): void;
  /** Stops the one that works with the screen for this bot, after the person's own press. */
  stopScreenWork?(bot: string): Promise<{ ok: true } | { ok: false; why: string }>;
  /** Opens a link of a bot's reply in the person's browser: http, https or mailto, after the person's own click. */
  openLink(url: string): Promise<boolean>;
  openCodingSession?(id: string): Promise<boolean>;
  /** Those of these coding sessions the engine knows, as they are now; undefined when it doesn't answer. */
  codingSessions?(ids: readonly string[]): Promise<CodingSessionNow[] | undefined>;
  /** The coding agents a bot started (of every bot without one), as they are now, the last to move first; undefined when the engine doesn't answer. */
  botAgents?(bot?: string): Promise<CodingSessionNow[] | undefined>;
  showPlaces?(places: { title: string; lat: number; lon: number }[]): Promise<boolean>;
  streetTiles?(z: number, x: number, y: number): Promise<Record<string, string>>;
  /** A file a reply listed, by its entry (`seq` + `n` in this bot's conversation): open it, show it in its folder
   *  (after the person's own press), or ask whether it is still there (`stat`). */
  openReplyFile?(bot: string, seq: number, n: number, action: "open" | "reveal" | "stat"): Promise<OpenedReplyFile>;
  /** The person tried to act on a bot's screen (a click, a key, a scroll): it is watch only, and main says so. */
  pictureInput(kind: "pointer" | "key" | "wheel"): void;
  /** Taking a bot's browser tab over from the side panel (the owner's ruling of 2026-12-10). Absent: every picture is watch only. */
  takeOver?: TabTakeOver;
  /** Watching and driving another of the person's computers from the side panel. Absent: the panel offers no remote screen. */
  remoteScreen?: RemoteScreenPort;
  /** Who uses a computer now: the card in a bot's chat and its Screen page. */
  work?: WorkPort;
  models(): Promise<ModelRow[] | { waiting: true }>;
  /** The setup guide: the home's setup as the engine has it now, the model providers to add, a provider's terms opened in
   *  the person's browser by main, the default model picked, and the guide skipped (the engine's, for both apps). */
  setup(): Promise<SetupRow | { waiting: true }>;
  setupProviders(): Promise<ProviderRow[] | { waiting: true }>;
  openTerms(pluginId: string): Promise<boolean>;
  setDefaultModel(model: string): Promise<{ ok: true; setup: SetupRow } | { ok: false; why: string }>;
  skipSetup(): Promise<boolean>;
  /** The Windows sandbox for bots' commands (the guide's Windows step and a Settings row): where it stands, and the person's press on its button
   *  (Windows asks for its one permission prompt; the answer comes at once, and `working` says the setup is going: ask again). */
  sandbox(): Promise<SandboxRow | { waiting: true }>;
  setUpSandbox(): Promise<SandboxRow | { waiting: true }>;
  /** MOSS Screen's two macOS grants (a Settings row): what is allowed now (never a prompt), and the person's press on Allow… (macOS's own prompts;
   *  the answer is what is allowed at that moment, which may not yet include a grant the person is still giving). */
  screenGrants(): Promise<ScreenGrantsRow | { waiting: true }>;
  askScreenGrants(): Promise<ScreenGrantsRow | { waiting: true }>;
  /** "Use moss in the terminal" (a Settings row): where it stands, and the person's press on the switch (the engine adds or removes its one line). */
  cliPath(): Promise<CliPathRow | { waiting: true }>;
  setCliPath(on: boolean): Promise<CliPathRow | { waiting: true }>;
  /** Which MOSS this is (Settings' version line): the engine's `release.status`. */
  version?(): Promise<unknown>;
  /** The guide's relay page (spec §8.3): which relay this computer's links use, and the person's choice of another (their own
   *  press); the engine's why on a refusal. */
  relay(): Promise<RelayRow | { waiting: true }>;
  setRelay(choice: RelayRow): Promise<{ ok: true; relay: RelayRow } | { ok: false; why: string }>;
  /** The engine's notices: one seen or dismissed, or every one when `id` is left out. `false` when the engine didn't take it. */
  noticesSeen(id?: string): Promise<boolean>;
  noticesDismiss(id?: string): Promise<boolean>;
  /** Asks on a local card. The window never supplies a folder or answers the card. */
  reviewFolder(id: string): Promise<boolean>;
}

/** Whether each of these changes a setting, and then how MOSS's own agent does the same when asked in a chat (the protocol's chat-reach.ts): `call`: it is a
 *  call of the engine, which says so itself; `none`: it changes no setting (it reads, draws, talks or opens something). The type asks for a line for every member. */
export const BRIDGE_CHAT: { readonly [K in keyof Required<MossBridge>]: ChatReach | "call" | "none" } = {
  menuDraft: "none",
  menuPreferences: { setting: "window.menuBar" },
  menuAction: "none",
  view: "none",
  onView: "none",
  showing: "none",
  pendingShow: "none",
  onShow: "none",
  conversation: "none",
  botAgents: "none",
  onMessage: "none",
  onConversationReset: "none",
  send: "none",
  replyThread: "none", pageOpen: "none", pageClose: "none", pageRequest: "none",
  pickAttachments: "none",
  dropAttachments: "none",
  releaseAttachments: "none",
  react: "none",
  handFile: "none",
  onHanded: "none",
  dragOut: "none",
  fileInFront: "none",
  openShown: "none",
  editorCatalogue: "none", editorOpen: "none", editorClose: "none", figureOpen: "none", figureClose: "none",
  fileLook: "none",
  libraryPage: "none",
  libraryPreview: "none",
  createBot: "call",
  markRead: "none",
  placeBot: "none",
  pinBot: "none",
  routines: "none", routineStarts: "none", connectPart: "call",
  routineInstructions: "none",
  runRoutine: "call",
  editRoutine: "call", removeRoutine: "call", copyRoutineAddress: "call", createRoutine: "call",
  memory: "none",
  memoryFile: "none",
  pictures: "none",
  openPicture: "none",
  closePicture: "none",
  onPictureFrame: "none",
  cardFrame: "none",
  onCardPaint: "none",
  onCardHeight: "none",
  onCardSaid: "none",
  talk: "none",
  openMicrophoneSettings: "none",
  plugins: "none",
  setAvailability: "call",
  addPlugin: { hand: "pluginFromFile" }, // a link of an MCP server or an npm name is plugin.install's
  settings: "none",
  botSettings: "none",
  setBotSetting: "call",
  guideStep: "none",
  retryEngine: "none",
  installUpdate: "none",
  appearance: "none",
  setAppearance: "call",
  appIcon: "none",
  setAppIcon: { setting: "window.appIcon" },
  notifications: "none",
  setNotification: "call",
  setLevel: "call",
  settingsCall: "call",
  setAttachMode: "call",
  setBotToolType: "call",
  setBotLan: "call",
  submitSecret: "call",
  pairBegin: "call",
  pairJoin: { hand: "pairJoin" },
  pairCancel: { hand: "pairCancel" },
  removeDevice: "call",
  setPermission: "call",
  signIn: "call",
  signOut: "call",
  renewHere: "call",
  accountSignIn: { hand: "accountSignIn" },
  accountSignOut: "call",
  botRecord: "none",
  botInstructions: "none",
  editBot: "call",
  archiveBot: "call",
  deleteBot: "call",
  deleteConversation: "call",
  deleteAccount: "call",
  eraseEverything: "call",
  archivedBots: "none",
  restoreBot: "call",
  retry: "none",
  answer: "none",
  skipQuestion: "none",
  stop: "none",
  enlarge: "none",
  stopScreenWork: "none",
  openLink: "none",
  openCodingSession: "none",
  codingSessions: "none",
  showPlaces: "none",
  streetTiles: "none",
  openReplyFile: "none",
  pictureInput: "none",
  takeOver: "none",
  remoteScreen: "none",
  work: "none",
  models: "none",
  setup: "none",
  setupProviders: "none",
  openTerms: "none",
  setDefaultModel: "call",
  skipSetup: "none",
  sandbox: "none",
  setUpSandbox: { hand: "sandboxSetup" },
  screenGrants: "none",
  askScreenGrants: { hand: "screenPermission" },
  cliPath: "none",
  version: "none",
  setCliPath: "call",
  relay: "none",
  setRelay: "call",
  noticesSeen: "none",
  noticesDismiss: "none",
  reviewFolder: "call",
};

/** The notices' words (the window's list), in one place. */
export const NOTICE_WORDS = {
  get row() { return windowText("moss.bots.notice_words.row"); },
  get title() { return windowText("moss.bots.notice_words.title"); },
  get dismiss() { return windowText("moss.bots.notice_words.dismiss"); },
  get dismissAll() { return windowText("moss.bots.notice_words.dismissAll"); },
  get reviewFolder() { return windowText("moss.bots.notice_words.reviewFolder"); },
  get reviewing() { return windowText("moss.bots.notice_words.reviewing"); },
  get reviewFailed() { return windowText("moss.bots.notice_words.reviewFailed"); },
  get repeats() { return windowText("moss.bots.notice_words.repeats"); },
  get more() { return windowText("moss.bots.notice_words.more"); },
  get unseen() { return windowText("moss.bots.notice_words.unseen"); },
} as const;

/** A name shown as a value: in quotes, cut in the middle past `max` characters. Control characters and newlines become a
 *  space and a backslash or quote inside it is escaped, so a name that comes from another computer or folder (one containing
 *  `" was removed. "`) always reads as ONE quoted name. (Kept the same in apps/moss/src/shared/view.ts and
 *  apps/desktop/src/core/notices.ts: the two packages share no module.) */
export function asName(value: string, max = 40): string {
  const plain = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
  const chars = [...plain];
  const cut = chars.length <= max ? plain : `${chars.slice(0, Math.ceil((max - 1) / 2)).join("")}…${chars.slice(chars.length - Math.floor((max - 1) / 2)).join("")}`;
  return `"${cut.replace(/[\\"]/g, "\\$&")}"`;
}

/** A mood in words, said beside every face (the kit's README: "a mood is shown by motion alone"). */
export const MOOD_WORDS: Readonly<Record<ActivityState, string>> = {
  get idle() { return windowText("moss.bots.mood_words.idle"); },
  get listening() { return windowText("moss.bots.mood_words.listening"); },
  get thinking() { return windowText("moss.bots.mood_words.thinking"); },
  get working() { return windowText("moss.bots.mood_words.working"); },
  get asking() { return windowText("moss.bots.mood_words.asking"); },
  get stuck() { return windowText("moss.bots.mood_words.stuck"); },
  get done() { return windowText("moss.bots.mood_words.done"); },
  get asleep() { return windowText("moss.bots.mood_words.asleep"); },
};

export interface MenuPreferences { enabled: boolean; shortcut: string; tip: boolean; selected?: string; unavailable?: boolean }
export type MenuAction = { bot: string; draft: string; /** Clear only this sent draft, never newer words from the other window. */ sent?: string } | { select: string } | { height: number; reduced: boolean } | { open: "settings" | "conversation" } | { dismiss: true } | { stopWork: string };
