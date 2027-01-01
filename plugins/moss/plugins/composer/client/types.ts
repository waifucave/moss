import type { HintId } from "./hints";
import type { PlanNote } from "./plan-note";
import type { MenuModel } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { ReactNode, RefObject } from "react";
import type { SlashCommand } from "./slash";
import type { SlashEntry } from "./slash-rows";

// The composer's props contract: plain data and callbacks the host routes back (spec §5.5). The
// draft is the host's (controlled), so it survives a remount and waits while the bot is asleep.

export interface ComposerAttachment {
  id: string;
  kind: "image" | "file";
  name: string;
  /** Folder-tree path (`home/Studio/…`, spec §9.1), shown on hover. */
  path?: string;
  /** An asset URL the host resolved for an image's thumbnail. */
  previewUrl?: string;
  /** A part of a page the person pointed at: its picture is drawn small with its name and this, the page, beside it. */
  place?: string;
}

export interface ComposerMessage {
  text: string;
  attachments: ComposerAttachment[];
}

export type ComposerModel = MenuModel;

/** The bot's model and effort, changeable at any time; the next turn uses them (spec §6.3). */
export interface ComposerModelChoice {
  model: string;
  effort?: string;
  models: ComposerModel[];
  /** The current model's effort levels; the menu's Effort section shows when there are any. */
  efforts?: string[];
  /** The level in use while none is chosen: ticked in the menu, not shown on the pill. */
  defaultEffort?: string;
  onChange: (choice: { model: string; effort?: string }) => void;
}

/** One option the session's agent reports and lets the person choose from a fixed list (an ACP config option other than
 *  the model, the effort and the approval level, which have controls of their own). A pick is the person's, through the
 *  engine; the agent may refuse it, which the host shows as it shows a refused model. */
export interface ComposerOption {
  id: string;
  /** The agent's own name for it, or a plain fallback. */
  name: string;
  /** The value now in force, if the agent says. */
  value?: string;
  /** This session's isn't read yet: the pill's room is kept, with nothing in it to press. */
  later?: true;
  values: { value: string; label: string }[];
  onChange: (value: string) => void;
}

/** The composer's buttons, keyed like the `composer.action` spot (spec §5.5). */
export type ComposerActionId = "attach" | "model" | "level" | "send" | "stop";

/** One of the computer's approval levels (spec §9.1). */
export interface ComposerLevelOption {
  id: string;
  label: string;
  detail?: string;
}

/** The approval level the session works under, and the others to pick from. A coding session has its own (it begins with its environment's);
 *  a bot's conversation has its environment's, shown as plain words. */
export interface ComposerLevel {
  /** The environment the session runs on. */
  computer: string;
  level: string;
  levels: ComposerLevelOption[];
  /** The names of all levels, where they aren't the usual ones (a chat's). */
  words?: Readonly<Record<string, { label: string; short: string }>>;
  /** The environment's level now: what the session follows with none of its own. Where the two differ the words stand in a box with a cross. */
  follows?: string;
  /** The person's own pick (a level), or following the environment again (`null`): the host sets it, and MOSS asks before Fully automatic. Without
   *  it the level is plain words. */
  onRequest?: (level: string | null) => void;
}

/** One environment in the attached list: its name and kind, and whether the session acts there now or runs here. */
export interface ComposerAttachedComputer {
  name: string;
  kind?: string;
  os?: string;
  hasDisplay?: boolean;
  state?: string;
  attached?: boolean;
  here?: boolean;
}

/** The environment a coding session is attached to now (not this computer): its name and kind for the pill, and every
 *  environment for the read-only list a press opens. The agent attaches; the person only watches, so there is no pick. */
export interface ComposerAttached {
  name: string;
  kind?: string;
  os?: string;
  hasDisplay?: boolean;
  computers: ComposerAttachedComputer[];
}

/** The slash menu (the composer host's commands, the bundled composer's only). The menu opens while the line starts
 *  with `/` and a command name; a pick runs the command for its plugin alone and never sends the line to the bot. */
export interface ComposerSlash {
  /** Undefined while the list is being read. */
  commands: SlashCommand[] | undefined;
  /** What the box can't know itself: the agent's own commands and skills, and MOSS's that act on the whole session. The model, the level
   *  and the rest it has controls for are its own. */
  entries?: readonly SlashEntry[];
  /** The skills used last, by name, the newest first. */
  recent?: readonly string[];
  /** The menu opened: read the list again. */
  onOpen: () => void;
  /** Run `command` with the rest of the line, inside the key press or click that picked it. */
  onRun: (command: SlashCommand, rest: string, display: string) => void;
  /** The last command's result or refusal, a row above the box until dismissed. */
  result?: { name: string; text: string; refused: boolean };
  onDismissResult: () => void;
  goBack?: ComposerGoBack;
  folders?: ComposerFolders;
}

/** What fills the context, part by part, as the agent last said it, and the names behind it (`session.context`). */
export interface ContextFill {
  parts: { messages: number; systemPrompt: number; systemTools: number; mcpTools: number; memoryFiles: number; skills: number; mcpInstructions: number; agents: number };
  /** Loaded only when needed. */
  deferred: { systemTools: number; mcpTools: number };
  items: Record<"mcpTools" | "deferredMcpTools" | "memoryFiles" | "agents" | "skills", { name: string; tokens: number; server?: string }[]>;
}

export interface ComposerContext {
  /** `tokens` of `limit`; no `tokens`: the agent has said nothing of it yet, as before a session's first answer. */
  used: number;
  tokens?: number;
  /** What counts as full: the size chosen, or the model's whole window. */
  limit: number;
  /** Kept free under it: the conversation is made short at `limit - room`; absent where its agent decides that itself. */
  room?: number;
  /** False: nobody counted it yet, it is about that much. */
  measured?: boolean;
  /** When that was read. */
  at?: number;
  /** The agent works: the numbers are those of before. */
  running?: boolean;
  /** Read when the card opens. */
  fill?: ContextFill;
  /** The size the person lets it reach, where they can say so: the one chosen (null: the agent's own place) and those there are. */
  compactAt?: { size: number | null; sizes: { limit: number; room: number }[]; /** It was chosen while a turn runs, which goes on as it began. */ later?: boolean; onChange: (size: number | null) => void };
  /** Makes it short now, or as the running turn ends. */
  onCompact?: () => void;
  /** It is being made short, or will be as the turn ends. */
  compacting?: "now" | "waits";
  /** When it was, while no turn has run since. */
  compactedAt?: number;
  /** Where the person changes a part. */
  leads?: Partial<Record<keyof ContextFill["parts"], () => void>>;
}

/** The folders of the environment a session runs on, to add one from (`/add-dir` where it isn't this one). */
export interface ComposerFolders {
  more?: boolean;
  environment: string;
  /** The one the session goes on in is chosen, not one more. */
  change?: true;
  /** The folder stood in; none: its home. */
  name?: string;
  /** Undefined while they are being read. */
  inside: readonly { name: string; onOpen: () => void }[] | undefined;
  recent: readonly { name: string; branch?: string; onAdd: () => void }[];
  word: string;
  onWord: (word: string) => void;
  onAdd?: () => void;
  onUp?: () => void;
  onClose: () => void;
}

/** Going back to the files of an earlier message, asked first (`/rewind`). */
export interface ComposerGoBack {
  /** That message's first line. */
  to: string;
  /** What it does to each file; undefined while that is being read. */
  files: readonly { path: string; what: "changes" | "goes" | "comes-back"; added?: number; removed?: number; after?: true }[] | undefined;
  total: number;
  /** How many of them were changed after one of the agent's turns. */
  after: number;
  /** The first of the files too large to be kept that changed since, and how many: they stay as they are. */
  large: readonly string[];
  largeTotal: number;
  busy: boolean;
  onGo: () => void;
  onLeave: () => void;
}

/** The card the session's agent left as it ended its turn. */
export interface ComposerClosing {
  card: { recap: string; ask?: string; actions?: readonly string[] };
  /** An answer is on its way. */
  busy: boolean;
  /** Sends the answer's words as the person's message, from inside their press. */
  onAnswer: (words: string) => void;
  onAway: () => void;
}

/** That the plan of the session's agent runs out before it resets: a line over the box. */
export interface ComposerPlanNote { note: PlanNote; onOpen?: () => void; onAway: () => void }

/** A message of the person's that waits for the running turn's end: a row over the box. */
export interface ComposerWaiting {
  id: string;
  text: string;
  /** How many files and pictures go with it. */
  attachments: number;
  /** Each says whether it was done: a refused one can be pressed again. */
  onSendNow: () => void | Promise<boolean>;
  onTakeBack: () => void | Promise<boolean>;
  /** Back into the box; absent where its files can't come with it. */
  onEdit?: () => void | Promise<boolean>;
}

export interface ComposerProps {
  botName: string;
  value: string;
  onChange: (value: string) => void;
  /** Called inside the key press or click that sent, so the app can count the send as the user's
   *  (spec §5.5: one hardware key press or click covers one send). */
  onSend: (message: ComposerMessage, o?: { /** It waits until the running turn is over. */ wait: true }) => void;
  /** What a message sent while a turn runs does: goes in after the next step, waits for the turn's end, or stops the running step (a
   *  bot's conversation, and where nothing is said); null: not known yet. */
  whileRunning?: "joins" | "waits" | "interrupts" | null;
  planNote?: ComposerPlanNote;
  closing?: ComposerClosing;
  /** The messages that wait for the turn's end, in the order they go. */
  waiting?: ComposerWaiting[];
  /** Whose they are: another session's list keeps nothing of this one's. */
  waitingOf?: string;
  /** A short line by the composer: why the last send did not go (the draft is still in the box). */
  /** Messages the person might write next, over an empty box. A press puts one into it. */
  next?: { messages: readonly string[]; onPick: (text: string) => void };
  notice?: string;
  attachments?: ComposerAttachment[];
  onAttach?: () => void;
  onRemoveAttachment?: (id: string) => void;
  /** Any file goes with a message here, not only pictures (a coding session): the menu says so. */
  takesFiles?: boolean;
  /** A message with something attached is on its way: Send waits until it has landed. */
  sending?: boolean;
  /** Files pasted or dropped into the composer. */
  onAddFiles?: (files: File[]) => void;
  /** The bot's main conversation has a turn running: a message sent now interrupts it (spec §6.4). */
  running?: boolean;
  onStop?: () => void;
  /** Over a background agent's transcript in the tasks, whose head stops it: no stop here, and the arrow stands also while there is nothing to send. */
  task?: true;
  /** Set while no computer running the bot can be reached: the draft stays, sending waits (spec
   *  §6.4: sending needs a live connection). */
  asleep?: { reason: string };
  model?: ComposerModelChoice;
  /** Whether the session may split a big task among many agents at once: a switch at the foot of the model's menu; absent: it can't. `atOnce`: how many work at the
   *  same time. `helpers`: its environment has only the agent's ordinary helpers for it. `asks`: each of them asks before every action. */
  many?: { on: boolean; atOnce: number; helpers?: boolean; asks?: boolean; onSwitch: (on: boolean) => void };
  /** The agent's other selectable options, one pill each (after the model's). */
  options?: ComposerOption[];
  /** The approval-level pill. */
  level?: ComposerLevel;
  /** The environment the session is attached to, when it isn't this computer: a pill in the controls row. */
  attached?: ComposerAttached;
  /** Where the session works, at the start of the row under the box: its folder, and the environment it runs on. */
  /** How full the model's context is: a small meter at the row's end, and its card. */
  context?: ComposerContext;
  /** Its card opened: read what fills it. */
  onContextOpen?: () => void;
  /** The meter comes with the session's first answer: its room is kept until then, so nothing in the row moves under the pointer. */
  contextLater?: boolean;
  /** Its session is still being read: the row under the box keeps its room, so the box stands from its first drawing where it stays. */
  rowLater?: boolean;
  /** What the branch's name can do; none: the name alone. There with no branch in `place`: the folder is on a commit alone. */
  branches?: ComposerBranches;
  /** The plugins this session has, in the + menu, each with a switch for this session; the way to their page. */
  plugins?: { list: { id: string; name: string; needSignIn: boolean; off?: boolean }[]; onOpen: (id?: string) => void; onSwitch?: (id: string, on: boolean) => void };
  /** Another folder for the session, in the + menu. */
  onAddFolder?: () => void;
  /** The session goes on in another folder, instead of its own; absent where it can't. */
  onChangeFolder?: () => void;
  /** What the folder's name can do; each part left out has no row. */
  folder?: { onShow?: () => void; onTerminal?: () => void; repository?: { name: string; onOpen: () => void }; onCopyPath?: () => void };
  /** The person's other environments (`off` says why one can't be had now): the session goes on in one (`onContinue`, where it can be moved), and a new
   *  one begins in the same folder, here or, by name, there (`onNew`). None: the environment's name alone. */
  environments?: { others: { name: string; kind?: string; hasDisplay?: boolean; off?: string }[]; onContinue?: (name: string) => void; onNew?: (name?: string) => void };
  place?: { folder?: { name: string; path: string }; branch?: string; computer?: { name: string; kind?: string; hasDisplay?: boolean } };
  /** At most this many attachments ride one message. */
  maxAttachments?: number;
  placeholder?: string;
  /** A coding session's grey words, in the placeholder's stead (`hints.tsx`). */
  hint?: HintId;
  /** Its keys as a Mac writes them; the computer it runs on when absent. */
  mac?: boolean;
  autoFocus?: boolean;
  /** The box's name, under which typing goes on in it while the window loads anew (the SDK's hand-over.ts). */
  typesOn?: string;
  /** The session the box is for: its menus, and how it stands, are not the next one's. */
  of?: string;
  /** The text box, for its host: where the cursor is. */
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  /** The `composer.action` spot: draw one button another way, or not at all (null). */
  renderAction?: (id: ComposerActionId, standard: ReactNode) => ReactNode;
  /** The buttons plugins add (`composer.action` entries under keys of their own), in the spot's order, before stop and send. */
  added?: ReactNode;
  /** The microphone button (a voice plugin's `composer.action` entry, handed here by the entry): it stands before Stop and Send,
   *  whatever is in the box, and with nothing to send it stands alone. */
  mic?: ReactNode;
  /** The wave (a voice plugin's button, handed here by the entry) beside the microphone: it opens a talk with this session, and ends it. */
  wave?: ReactNode;
  /** The talk that is open, or has just ended: its line over the box. */
  talk?: ComposerTalkNow;
  /** The slash menu of plugin commands; without it a `/` is just text. */
  slash?: ComposerSlash;
  /** Open a menu at first (the gallery's still frame of it). */
  /** The level's menu opens, once it can be changed: a new number is a new ask. */
  openLevel?: number;
  /** Window search opens the menu directly when the person is already writing. */
  openSetting?: { menu: "model" | "effort" | "level" };
  initialMenu?: "model" | "level" | "environment";
  /** The row under the text sits inside the box, send at its end (the theme's `composer.controls.inside`); otherwise
   *  that row is under the box and send beside the text. */
  controlsInside?: boolean;
}

/** The talk that is open. From the engine: that there is one, with whom and since when. From the voice plugin: the rest. */
export interface ComposerTalkNow {
  /** It is with another session than this one: its name, where this window knows it, and the way there. */
  with?: { name?: string; onGo?: () => void };
  /** The session it was with until a press moved it here. */
  movedFrom?: string;
  since: number;
  /** The time the strip shows, fixed (the gallery's). */
  now?: number;
  phase?: "starting" | "listening" | "thinking" | "speaking" | "over";
  /** The newest line of either, as far as it is known. */
  words?: { who: "person" | "voice"; text: string };
  /** The person's microphone is off; the talk goes on. */
  muted?: boolean;
  /** One sentence for the person: why it ended, or what did not go through. */
  why?: string;
  /** What the voices cost, once it is known. */
  costUsd?: number;
  /** Nobody knows what it cost: the voice's model has no price here. */
  unpriced?: boolean;
  onEnd?: () => void;
  onMicrophone?: (on: boolean) => void;
  /** The voice stops; the talk goes on. */
  onHush?: () => void;
  onSettings?: () => void;
  /** Puts away the line of one that ended. */
  onAway?: () => void;
}

export interface ComposerBranches {
  read: () => Promise<{ name: string; remote?: boolean; elsewhere?: boolean }[]>;
  onSwitch: (branch: string, create: boolean) => void;
  onCopy: (branch: string) => void;
}
