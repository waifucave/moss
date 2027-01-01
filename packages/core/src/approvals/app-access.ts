// Whether a bot or an agent may use an app on this environment, or the person's own mouse and keyboard (`opensky/access`,
// version 1): asked once per app on a small card, kept here, shown and changed in Settings.
//
// * **Who asks:** OpenSky, before every act that reaches an app, over MCP (`elicitation/create` with the question under
//   `_meta["opensky/access"]`; runtime-sdk/turn-loop/plugin-mcp.ts hands it here, only from a server of the build's own copy
//   and only while the session it names has a call running there). OpenSky keeps nothing: this is the one list of answers.
// * **The answers:** "always" and "refuse" are the person's for every bot and agent on this environment, until they change
//   them in Settings, and the card says so. "session" is a coding session's until it ends; a bot's chat never ends, so for a bot
//   it is that bot's (its chat, its routines, its agents) until MOSS restarts, and the button says that. "once" holds until the
//   turn that used it ends. Both live in memory. In Settings an app answered with either stands as Ask.
// * **The person's own browser is one thing**, as an app and through its extension (`also`): refusing one refuses the other, until
//   the person's later word about that other one. "Always allow" is never a yes to the other.
// * **The card** shows at every level, fully automatic included, until "Always allow" (the owner's word). At read-only an app
//   may be looked at (its card asks for that), and every act is refused with no card.
// * **Waiting:** a bot's turn never waits on it (the bots' rule): the bot is told at once that the answer is still open,
//   the card stays, and the answer reaches the bot as a message. A coding agent waits for `AGENT_WAIT_MS`, then the same.
//   One card at most per conversation and app; an "always" or a "refuse" closes the other conversations' cards for that app.
// * **A bot or an agent of another environment** is asked about where its conversation is (`AccessThere`, app-access-link.ts): the
//   card shows there and names this environment, and the answer is kept here, where the app is.
// * **The file** (`<home>/rules/app-access.json`) lies in the fenced set beside the saved rules, so no bot writes itself an
//   answer. It is this environment's own and never travels. One that can't be read counts as no answers: every app asks.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { whileCardWaits } from "./card-waits";
import { APP_ACCESS_ANSWERS, APP_ACCESS_FOREGROUND, APP_ACCESS_ID_PREFIX, APP_ACCESS_OWN_BROWSER, type AccessKind, type AppAccessAnswer, type Level } from "@waifucave/moss-protocol";
import type { ApprovalDecision } from "../contracts/approval-broker";
import { renameOverSync } from "../platform/rename-retry";
import type { MossApprovalBroker, MossApprovalRequest } from "./broker";
import type { BrowserWord, CardWhy } from "./browser-choice";
import type { QuestionCard } from "./question-card";
import type { LockWord } from "./screen-lock";
import type { QuestionWord } from "./system-question";
import { plainOf } from "./strings";
import type { UnlockQuestion } from "./unlock-card";
import { writeAll } from "../sessions/durable-io";

/** The interface's name in both sides' `capabilities.experimental` and in a question's `_meta`, and its version. */
export const ACCESS_META = "opensky/access";
export const ACCESS_VERSION = 1;
/** The actions that only look (the interface's `READ_ACTIONS`): what read-only leaves. */
export const ACCESS_READ_ACTIONS: readonly string[] = ["get_app_state", "get_screen_state", "get_screenshot"];
/** How long a coding agent's call waits for the person (OpenSky itself gives up after 45 s: one runtime serves every session). */
export const AGENT_WAIT_MS = 43_000;
/** How long a card waits for the app's icon before it shows without one. */
const ICON_WAIT_MS = 700;
/** How many apps are kept: past it the oldest answer that is only Ask goes first, then the oldest. */
export const ACCESS_ROWS_MAX = 200;
const FILE_VERSION = 1;
const FILE_MAX_BYTES = 1024 * 1024;
/** The largest icon kept, as bytes of PNG. */
export const ICON_MAX_BYTES = 48 * 1024;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/** The one line a card adds for an app that can run commands (a terminal): MOSS's own words. */
export const RUNS_COMMANDS_NOTE = "This app can run commands.";
/** How far the first answer reaches, on every such card: it is no answer to this bot alone. */
export const ALWAYS_REACH_LINE = "Always allow counts for all bots and agents.";

const AppRef = z.object({ id: z.string().min(1).max(512), name: z.string().max(512) });
/** One question, as OpenSky sends it. */
export const AccessQuestion = z.object({
  version: z.literal(ACCESS_VERSION),
  kind: z.enum(["app", "foreground"]),
  id: z.string().min(1).max(512),
  name: z.string().max(512),
  action: z.string().max(512),
  session: z.string().min(1).max(256),
  note: z.string().max(512).optional(),
  app: AppRef.nullish(),
  /** The other ways to the same thing: the person's own browser as an app and through its extension. */
  also: z.array(z.string().min(1).max(512)).max(64).optional(),
  /** The screen is locked, and this works all the same: an app's picture and menus, a menu item pressed, an app opened. It lifts the refusal for the lock
   *  and nothing else: whether the app may be used, and at which level, is asked as ever. */
  locked: z.boolean().optional().catch(undefined),
});
export type AccessQuestion = z.infer<typeof AccessQuestion>;

/** What the asker is told: use it, don't, or no answer yet. */
export type AccessAnswer = "accept" | "decline" | "cancel";

/** What a session attached to a phone reads when it asks for an app, the screen or the person's own browser. The place refuses it,
 *  not the person: no card shows, nothing is kept, and the answers it has count again once it is attached to a computer. */
export function phoneAccessLine(phone: string): string {
  return `Nothing was done: you are attached to ${phone}, a phone, whose apps and screen you can't use: to use apps, the screen or the person's own browser, call attach_environment with an environment that can run apps first.`;
}

/** The conversation whose call asks, as the engine knows it. */
export interface AccessAsker {
  session: string;
  bot?: string;
  /** What the card calls an asker that is no bot ("MOSS Code"). */
  agent?: string;
  /** Whether its call may wait for the person (a coding agent's), or is told at once (a bot's). */
  waits: boolean;
  /** A private chat of another environment: nobody here is told what it does. */
  private?: true;
  /** Asks the asking server for the app's icon, a PNG in base64. */
  icon?: () => Promise<string | null>;
  /** Its conversation is on another environment: the card shows there. */
  there?: AccessThere;
  /** A routine's own run: over by the time a later word comes, and read by nobody. */
  quiet?: true;
  /** Of a routine's run or a copy of a bot at a task: the bot's own conversation, where the person looks. What asks about this Mac itself (its lock, a
   *  question of macOS) asks there, and outlives the run. */
  home?: AccessAsker;
  /** What asks, where the person knows it by a name: the routine, or the task. */
  by?: string;
  /** Of a coding session's helper: the session it works for, whose "Always allow" to unlock this environment is its own too (unlock-always.ts). */
  top?: string;
  /** What the person calls its conversation on another environment, and that environment. */
  named?: string;
  device?: string;
  /** Of a bot on another environment: it may ask for the answer to a question of macOS (system-question.ts). */
  questions?: true;
}

/** Where the card of another environment's conversation shows: there. Each question is asked again as it comes (one that is open already
 *  stays one card), so a conversation whose MOSS restarted has its card back. */
export interface AccessThere {
  /** Shows the card; rejects when that environment can't. */
  ask(q: { ask: string; kind: AccessKind; id: string; name: string; note: boolean }): Promise<void>;
  /** The question was settled here without its card: by an answer that counts for others, in Settings, or with the conversation's end.
   *  `tell`: the conversation went on without the answer, and hears it now. */
  close(ask: string, how: Choice | "cancel", tell: boolean): void;
  /** A browser that can't be used: the card that offers MOSS's own shows there, or goes; and what its conversation hears later
   *  (browser-choice.ts). Left out with an environment that is older. */
  offer?(q: { ask: string; id: string; name: string; why: CardWhy }): Promise<void>;
  unoffer?(ask: string): void;
  word?(what: BrowserWord, id: string, name: string): void;
  /** The conversation waits for the person to unlock this environment's screen, or no longer, and what it hears then (screen-lock.ts). Left out with an
   *  environment that is older. */
  lock?(waits: boolean, word?: LockWord, by?: string): void;
  /** The card that asks to unlock this environment's screen shows there, or goes (unlock-card.ts). Left out with an environment that is older. */
  unlock?(q: UnlockQuestion): Promise<void>;
  unlockGone?(ask: string): void;
  /** The card about a question of macOS here shows there, or goes, and what its conversation hears later (system-question.ts). Left out with an environment
   *  that is older. */
  question?(q: QuestionCard): Promise<void>;
  questionGone?(ask: string): void;
  questionWord?(w: QuestionWord): void;
}

/** One row of the list in Settings. */
export interface AccessRow {
  id: string;
  kind: AccessKind;
  name: string;
  answer: AppAccessAnswer;
  /** When it was last answered or changed; 0 for a row that was never asked about. */
  at: number;
}

/** Where the rows live between runs. */
export interface AccessStore {
  load(): AccessRow[];
  save(rows: readonly AccessRow[]): void;
}

const isRow = (r: unknown): r is AccessRow => {
  const o = r as Partial<AccessRow> | null;
  return typeof o === "object" && o !== null && typeof o.id === "string" && o.id !== "" && o.id.length <= 512 && (o.kind === "app" || o.kind === "foreground")
    && typeof o.name === "string" && (APP_ACCESS_ANSWERS as readonly unknown[]).includes(o.answer) && typeof o.at === "number";
};

/** A file of answers, read whole without following a link; `undefined`: there is none. `what`: its name in an error, which never says the path. */
export function readOwnFile(path: string, maxBytes: number, what: string): string | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | NO_FOLLOW); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${what} can't be opened`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) throw new Error(`${what} aren't a file this engine wrote`);
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < buf.length) {
      const got = readSync(fd, buf, n, buf.length - n, n);
      if (got === 0) break;
      n += got;
    }
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The rows' file, written whole and owner-only through a new temporary file and a rename, read without following a link. */
export function fileAccessStore(mossHome: string): AccessStore {
  const dir = join(mossHome, "rules");
  const path = join(dir, "app-access.json");
  return {
    load() {
      const text = readOwnFile(path, FILE_MAX_BYTES, "the apps' answers");
      if (text === undefined) return [];
      const doc = JSON.parse(text) as { version?: unknown; apps?: unknown };
      if (doc.version !== FILE_VERSION || !Array.isArray(doc.apps) || !doc.apps.every(isRow)) throw new Error("the apps' answers aren't ones this engine wrote");
      return doc.apps.map(({ id, kind, name, answer, at }) => ({ id, kind, name, answer, at }));
    },
    save(rows) {
      const apps = rows.map(({ id, kind, name, answer, at }) => ({ id, kind, name, answer, at }));
      writeOwnerOnly(dir, path, `${JSON.stringify({ version: FILE_VERSION, apps }, null, 2)}\n`);
    },
  };
}

export function writeOwnerOnly(dir: string, path: string, data: string | Uint8Array): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (lstatSync(dir).isSymbolicLink()) throw new Error("the folder is a link");
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  const tmp = join(dir, `.app-access.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600);
  try {
    try {
      const bytes = typeof data === "string" ? Buffer.from(data) : data;
      writeAll(bytes.length, (at) => writeSync(fd, bytes, at, bytes.length - at));
    } finally { closeSync(fd); }
    renameOverSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
}

/** The apps' icons, one small PNG per app id, beside the answers: a picture of the app, no answer. */
export interface IconStore {
  read(id: string): string | null;
  write(id: string, png: string): void;
}

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A PNG's bytes from base64, when it is one and small enough. */
export function iconBytes(png: string): Uint8Array | undefined {
  if (png.length > Math.ceil(ICON_MAX_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(png)) return undefined;
  const bytes = Buffer.from(png, "base64");
  return bytes.length > 32 && bytes.length <= ICON_MAX_BYTES && PNG_HEAD.every((b, i) => bytes[i] === b) ? bytes : undefined;
}

export function fileIconStore(mossHome: string): IconStore {
  const dir = join(mossHome, "rules", "app-icons");
  const pathOf = (id: string) => join(dir, `${createHash("sha256").update(id).digest("hex")}.png`);
  return {
    read(id) {
      try {
        const png = readFileSync(pathOf(id)).toString("base64");
        return iconBytes(png) === undefined ? null : png;
      } catch { return null; }
    },
    write(id, png) {
      const bytes = iconBytes(png);
      if (bytes !== undefined) writeOwnerOnly(dir, pathOf(id), bytes);
    },
  };
}

/** An app's row in the settings list: its id there, within an entry id's bound (a longer one stands as its hash). */
export function accessRowId(id: string): string {
  return id.length <= 280 ? `${APP_ACCESS_ID_PREFIX}${id}` : `${APP_ACCESS_ID_PREFIX}#${createHash("sha256").update(id).digest("hex")}`;
}

/** What a card and Settings call the two rows that are no app. */
const OWN_NAMES: Readonly<Record<string, { card: string; row: string; kind: AccessKind }>> = {
  [APP_ACCESS_FOREGROUND]: { card: "your mouse and keyboard", row: "Your mouse and keyboard", kind: "foreground" },
  [APP_ACCESS_OWN_BROWSER]: { card: "your own browser", row: "Your own browser", kind: "app" },
};

/** A name for a card and a row: one line, nothing hidden in it, not longer than reads. */
function shownName(name: string, id: string): string {
  const one = plainOf(name.toWellFormed().replace(/\s+/g, " ")).trim() || plainOf(id.toWellFormed()).trim() || "an app";
  return one.length > 80 ? `${one.slice(0, 79)}…` : one;
}

/** What a card and a message call it: the app by its name, the two that are no app in the engine's own words. */
export const cardName = (id: string, name: string): string => OWN_NAMES[id]?.card ?? shownName(name, id);

/** The same, to the one who asked: what is the person's isn't "your". */
export const toldName = (id: string, name: string): string => cardName(id, name).replace(/^your /, "their ");

/** What the conversation is told when the answer comes after its call went on without it. */
export function lateAnswerText(name: string, allowed: boolean, answer: "always" | "session" | "once" | "refuse", bot = false): string {
  if (!allowed) return `The person doesn't want you to use ${name}. Go on without it, or tell them what you can't do.`;
  return `The person lets you use ${name}${answer === "once" ? " this once" : answer === "session" ? (bot ? " until MOSS restarts" : " in this session") : ""}. Go on with what you needed it for.`;
}

export type AccessChoice = "always" | "session" | "once" | "refuse";
type Choice = AccessChoice;
export const ACCESS_CHOICES: readonly AccessChoice[] = ["always", "session", "once", "refuse"];

/** What the person pressed on such a card, or `undefined` when it ended unanswered. */
export function accessChoiceOf(d: ApprovalDecision): AccessChoice | undefined {
  const choice = d.by === "card" ? ACCESS_CHOICES.find((c) => c === d.optionId) : undefined;
  return choice === undefined || (choice !== "refuse") !== d.allowed ? undefined : choice;
}

/** A card's options: the first in view, the rest behind "More options". Each says what it does for the one who asks: a coding session
 *  ends, a bot's chat doesn't. */
export const accessOptions = (bot: boolean, elsewhere = false): NonNullable<MossApprovalRequest["options"]> => [
  { id: "always", kind: "approve", label: "Always allow" },
  { id: "session", kind: "approve", label: bot ? `Allow until MOSS restarts${elsewhere ? " there" : ""}` : "Allow this session", more: true },
  { id: "once", kind: "approve", label: "Allow once", more: true },
  { id: "refuse", kind: "deny", label: "Deny", more: true },
];

/** Whose a "session" answer is: the bot's, wherever it works, or the one coding session's. */
const holderOf = (who: { session: string; bot?: string }): string => (who.bot === undefined ? `session:${who.session}` : `bot:${who.bot}`);

/** The card, raised on the environment of the conversation that asks. `on`: the app's environment, when that is another one. */
export function accessRequest(
  q: { kind: AccessKind; id: string; name: string; note: boolean },
  who: { session: string; bot?: string; agent?: string; waits: boolean },
  computer: string, on?: string,
): MossApprovalRequest {
  return {
    kind: "tool", session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), origin: who.waits ? "user" : "bot", computers: [computer],
    effect: "screen", cardAlways: true,
    access: { kind: q.kind, row: accessRowId(q.id), name: cardName(q.id, q.name), ...(who.agent === undefined ? {} : { who: who.agent }), ...(on === undefined ? {} : { on }) },
    fields: { ...(q.note ? { reason: { type: "text", text: RUNS_COMMANDS_NOTE } } : {}), computer: { type: "text", text: plainOf(computer) } },
    options: accessOptions(who.bot !== undefined, on !== undefined),
    words: { always: on === undefined ? ALWAYS_REACH_LINE : `${ALWAYS_REACH_LINE.slice(0, -1)} on ${on}.` },
  };
}

interface Open {
  /** Its name between two environments. */
  ask: string;
  there?: AccessThere;
  kind: AccessKind;
  session: string;
  bot?: string;
  id: string;
  name: string;
  cardId?: string;
  /** Calls of an agent that wait for it now. */
  waiting: Set<(a: AccessAnswer) => void>;
  /** A call went on without the answer: the conversation is told when it comes. */
  tell: boolean;
}

export interface AppAccessOptions {
  store: AccessStore;
  icons?: IconStore;
  /** The daemon's broker, read at each card (it comes up with the daemon's parts). */
  broker: () => Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld"> | undefined;
  /** This environment's name, for the card. */
  computer: () => string;
  now: () => number;
  /** The rows that are no app and stand in the list once it isn't empty (the mouse and keyboard only where OpenSky has them). */
  standing?: () => readonly string[];
  /** One line about a row that doesn't work on this environment as elsewhere (the mouse and keyboard in a Wayland session). */
  about?: (id: string) => string | undefined;
  /** Tells a conversation of an answer its call didn't wait for. */
  tell?: (session: string, text: string) => void;
  /** The list changed: Settings reads it again. */
  changed?: () => void;
  /** The app may be used: the environment is made ready for it, or the line the act is refused with (screen-lock.ts). */
  /** `waitMs`: how long it may still wait for the person, of an agent's call. */
  ready?: (q: AccessQuestion, who: AccessAsker, waitMs: number) => Promise<string | undefined>;
  /** An act was let through; and the conversation's turn, or itself, ended (at-work.ts): true while something for it still waits for its next turn. */
  acted?: (q: AccessQuestion, who: AccessAsker) => void | Promise<void>;
  ended?: (session: string) => boolean | void;
  /** The person took the answer for their screen, mouse and keyboard back. */
  screenBack?: () => void;
  log?: (line: string) => void;
  /** Tests: a shorter wait. */
  agentWaitMs?: number;
}

export class AppAccess {
  readonly #o: AppAccessOptions;
  readonly #rows = new Map<string, AccessRow>();
  /** The ids allowed for a coding session or a bot (`holderOf`), and those allowed once in a conversation (whether a call used the answer yet). */
  readonly #session = new Map<string, Set<string>>();
  readonly #once = new Map<string, Map<string, boolean>>();
  readonly #open = new Map<string, Open>();
  /** The conversations whose call now running was judged at read-only: they only look. */
  readonly #readOnly = new Set<string>();

  constructor(o: AppAccessOptions) {
    this.#o = o;
    try { for (const r of o.store.load()) this.#rows.set(r.id, r); } catch { o.log?.("[app access] the answers can't be read: every app asks again"); }
  }

  /** The list in Settings: empty until the first answer; then the mouse and keyboard, the person's own browser, and the apps by name. */
  rows(): AccessRow[] {
    if (this.#rows.size === 0) return [];
    const rank = (id: string) => (id === APP_ACCESS_FOREGROUND ? 0 : id === APP_ACCESS_OWN_BROWSER ? 1 : 2);
    const all = new Map(this.#rows);
    for (const id of this.#o.standing?.() ?? []) if (!all.has(id) && OWN_NAMES[id] !== undefined) all.set(id, { id, kind: OWN_NAMES[id]!.kind, name: id, answer: "ask", at: 0 });
    return [...all.values()]
      .map((r) => ({ ...r, name: OWN_NAMES[r.id]?.row ?? shownName(r.name, r.id) }))
      .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** The same list by each row's id in the settings list, and a change there. */
  settingRows(): { row: string; name: string; answer: AppAccessAnswer; at: number; help?: string }[] {
    return this.rows().map((r) => {
      const help = this.#o.about?.(r.id);
      return { row: accessRowId(r.id), name: r.name, answer: r.answer, at: r.at, ...(help !== undefined ? { help } : {}) };
    });
  }
  setRow(row: string, answer: AppAccessAnswer): void {
    const id = this.rows().find((r) => accessRowId(r.id) === row)?.id;
    if (id === undefined) throw new Error("There is no such app in the list");
    this.set(id, answer);
  }

  /** The person's change in Settings: it counts from the next act on, and answers a card still open for that app. */
  set(id: string, answer: AppAccessAnswer): void {
    const known = this.#rows.get(id);
    if (known === undefined && !(OWN_NAMES[id] !== undefined && (this.#o.standing?.() ?? []).includes(id))) throw new Error("There is no such app in the list");
    this.#keep({ id, kind: known?.kind ?? OWN_NAMES[id]!.kind, name: known?.name ?? id, answer, at: this.#o.now() });
    if (answer !== "always") this.#dropGrants(id);
    if (answer !== "ask") this.#closeOthers(id, answer);
  }

  /** The app's icon, by its row's id in Settings. */
  icon(rowId: string): string | null {
    const row = [...this.#rows.values()].find((r) => accessRowId(r.id) === rowId)?.id ?? [...this.#open.values()].find((o) => accessRowId(o.id) === rowId)?.id;
    return row === undefined || OWN_NAMES[row] !== undefined ? null : this.#o.icons?.read(row) ?? null;
  }

  /** The level a conversation's call was let through at, just before it runs. */
  judged(session: string, level: Level | undefined): void {
    if (level === "read-only") this.#readOnly.add(session);
    else this.#readOnly.delete(session);
  }

  /** One question. Never rejects: anything unclear is "no answer yet". */
  async ask(q: AccessQuestion, who: AccessAsker): Promise<AccessAnswer | { refused: string }> {
    const began = performance.now();
    const answer = await this.#answer(q, who);
    if (answer !== "accept") return answer;
    // Both waits together stay under what the asking server gives one question.
    const refused = await this.#o.ready?.(q, who, Math.max(0, (this.#o.agentWaitMs ?? AGENT_WAIT_MS) - (performance.now() - began)));
    if (refused !== undefined) return { refused };
    // Only an act that is let through makes room for itself (the small window), and that takes its moment with the display on.
    await this.#o.acted?.(q, who);
    return answer;
  }

  async #answer(q: AccessQuestion, who: AccessAsker): Promise<AccessAnswer> {
    if (this.#readOnly.has(who.session) && !ACCESS_READ_ACTIONS.includes(q.action)) return "decline";
    if (q.kind === "foreground" && q.app) {
      // An app the person refused stays refused; one they allowed needs no question of its own for the mouse and keyboard.
      const app = this.#known(who, q.app.id, q.also);
      if (app !== undefined) return app;
    }
    const also = q.kind === "app" ? q.also : undefined;
    const known = this.#known(who, q.id, also);
    if (known !== undefined) return known;
    const key = `${who.session}\u0000${q.id}`;
    let open = this.#open.get(key);
    const fresh = open === undefined;
    if (open === undefined) {
      open = {
        ask: randomBytes(12).toString("hex"), ...(who.there === undefined ? {} : { there: who.there }), kind: q.kind,
        session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), id: q.id, name: q.name, waiting: new Set(), tell: false,
      };
      this.#open.set(key, open);
      await this.#loadIcon(q, who);
      // Answered in Settings, or the conversation gone, while the icon was read.
      if (this.#open.get(key) !== open) return this.#known(who, q.id, also) ?? "cancel";
    }
    if (open.there !== undefined || fresh) {
      const shown = open.there === undefined ? this.#raise(key, open, q, who)
        : await open.there.ask({ ask: open.ask, kind: q.kind, id: q.id, name: q.name, note: q.note !== undefined }).then(() => true, () => false);
      // Settled while it was being shown, or at once (a broker that is stopping).
      if (this.#open.get(key) !== open) return this.#known(who, q.id, also) ?? "cancel";
      if (!shown) { this.#open.delete(key); return "cancel"; }
    }
    if (!who.waits) { open.tell = true; return "cancel"; }
    return this.#wait(open);
  }

  #wait(open: Open): Promise<AccessAnswer> {
    return whileCardWaits(() => new Promise((resolve) => {
      const done = (a: AccessAnswer) => { clearTimeout(timer); open.waiting.delete(done); resolve(a); };
      const timer = setTimeout(() => { open.tell = true; done("cancel"); }, this.#o.agentWaitMs ?? AGENT_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
      open.waiting.add(done);
    }));
  }

  async #loadIcon(q: AccessQuestion, who: AccessAsker): Promise<void> {
    if (OWN_NAMES[q.id] !== undefined || who.icon === undefined || this.#o.icons === undefined || this.#o.icons.read(q.id) !== null) return;
    const got = Promise.resolve().then(who.icon).then((png) => {
      if (png !== null) this.#o.icons!.write(q.id, png);
    }).catch(() => { /* a card without a picture is still a card */ });
    await Promise.race([got, new Promise<void>((r) => { (setTimeout(r, ICON_WAIT_MS) as { unref?: () => void }).unref?.(); })]);
  }

  #raise(key: string, open: Open, q: AccessQuestion, who: AccessAsker): boolean {
    const broker = this.#o.broker();
    if (broker === undefined) return false;
    const req = accessRequest({ kind: q.kind, id: q.id, name: q.name, note: q.note !== undefined }, who, this.#o.computer());
    const cardId = broker.raiseHeld(req, (d) => this.#settled(key, open, accessChoiceOf(d)));
    if (cardId === undefined) return false;
    open.cardId = cardId;
    return true;
  }

  #settled(key: string, open: Open, choice: Choice | undefined): void {
    if (this.#open.get(key) !== open) return;
    if (choice === undefined) { this.#finish(key, open, "cancel"); return; }
    const { id } = open;
    this.#keep({ id, kind: open.kind, name: open.name, answer: choice === "always" || choice === "refuse" ? choice : "ask", at: this.#o.now() });
    if (choice === "session") this.#of(this.#session, holderOf(open), () => new Set<string>()).add(id);
    if (choice === "once") this.#of(this.#once, open.session, () => new Map<string, boolean>()).set(id, false);
    this.#finish(key, open, choice);
    if (choice === "refuse") this.#dropGrants(id);
    if (choice === "always" || choice === "refuse") this.#closeOthers(id, choice);
    if (choice === "session") this.#closeOthers(id, choice, holderOf(open));
  }

  /** The person's answer on the card another environment showed (`AccessThere`): taken only for a question still open for that
   *  conversation, and kept before anyone is told. `tell`: the conversation went on without it. */
  answered(session: string, ask: string, choice: Choice): { open: boolean; tell: boolean } {
    const found = [...this.#open].find(([, o]) => o.ask === ask && o.session === session && o.there !== undefined);
    if (found === undefined) return { open: false, tell: false };
    const [key, open] = found;
    const tell = open.tell;
    // Its own environment tells its conversation, with this answer.
    delete open.there;
    open.tell = false;
    this.#settled(key, open, choice);
    return { open: true, tell };
  }

  /** The card another environment showed ended unanswered (its session or its MOSS is gone). */
  dropped(session: string, ask: string): void {
    this.#withdraw((open) => open.ask === ask && open.session === session);
  }

  /** Ends an open question: its waiting calls hear the answer, and a conversation that went on without it is told. */
  #finish(key: string, open: Open, how: Choice | "cancel"): void {
    this.#open.delete(key);
    const a: AccessAnswer = how === "cancel" ? "cancel" : how === "refuse" ? "decline" : "accept";
    if (how === "once" && open.waiting.size > 0) this.#once.get(open.session)?.set(open.id, true);
    for (const w of [...open.waiting]) w(a);
    if (open.there !== undefined) { open.there.close(open.ask, how, how !== "cancel" && open.tell); return; }
    if (how === "cancel" || !open.tell) return;
    try { this.#o.tell?.(open.session, lateAnswerText(toldName(open.id, open.name), how !== "refuse", how, open.bot !== undefined)); } catch (err) { this.#o.log?.(`[app access] ${open.session} couldn't be told of an answer: ${err instanceof Error ? err.message : String(err)}`); }
  }

  /** An answer that counts for others settles their cards open for the same app: every conversation's, or one bot's (`holder`). */
  #closeOthers(id: string, how: "always" | "refuse" | "session", holder?: string): void {
    for (const [key, open] of [...this.#open]) {
      if (open.id !== id || (holder !== undefined && holderOf(open) !== holder)) continue;
      this.#finish(key, open, how);
      if (open.cardId !== undefined) this.#o.broker()?.withdrawHeld({ cardId: open.cardId });
    }
  }

  /** Whether the person refused this one for good. */
  refused(id: string): boolean { return this.#rows.get(id)?.answer === "refuse"; }

  /** Whether a conversation's call now running may only look. */
  readOnly(session: string): boolean { return this.#readOnly.has(session); }

  #known(who: { session: string; bot?: string }, id: string, also: readonly string[] = []): "accept" | "decline" | undefined {
    const mine = this.#rows.get(id);
    const answer = mine?.answer;
    if (answer === "refuse" || this.#refusedAs(also, mine?.at ?? 0)) return "decline";
    if (answer === "always" || this.#session.get(holderOf(who))?.has(id) === true) return "accept";
    const once = this.#once.get(who.session);
    if (once?.has(id) !== true) return undefined;
    once.set(id, true);
    return "accept";
  }

  /** Refused under one of its other names (whatever their case), and not allowed or set to ask under this one since. */
  #refusedAs(also: readonly string[], since: number): boolean {
    if (also.length === 0) return false;
    const names = new Set(also.map((a) => a.toLowerCase()));
    return [...this.#rows.values()].some((r) => r.answer === "refuse" && r.at >= since && names.has(r.id.toLowerCase()));
  }

  #of<V>(map: Map<string, V>, key: string, make: () => V): V {
    let v = map.get(key);
    if (v === undefined) map.set(key, v = make());
    return v;
  }

  #dropGrants(id: string): void {
    if (id === APP_ACCESS_FOREGROUND) this.#o.screenBack?.();
    for (const ids of this.#session.values()) ids.delete(id);
    for (const ids of this.#once.values()) ids.delete(id);
  }

  #keep(row: AccessRow): void {
    this.#rows.set(row.id, row);
    while (this.#rows.size > ACCESS_ROWS_MAX) {
      const others = [...this.#rows.values()].filter((r) => r.id !== row.id).sort((a, b) => Number(a.answer !== "ask") - Number(b.answer !== "ask") || a.at - b.at);
      this.#rows.delete(others[0]!.id);
    }
    // A fixed line: the error could name the file.
    try { this.#o.store.save([...this.#rows.values()]); } catch { this.#o.log?.("[app access] saving the answers failed; they hold until the engine restarts"); }
    this.#o.changed?.();
  }

  /** A conversation's turn ended: what was allowed once and used is over. An answer that came after its call went on waits for the
   *  turn it starts: true while one does. */
  turnEnded(session: string): boolean {
    const more = this.#o.ended?.(session) === true;
    const once = this.#once.get(session);
    if (once === undefined) return more;
    for (const [id, used] of [...once]) if (used) once.delete(id);
    if (once.size === 0) this.#once.delete(session);
    return once.size > 0 || more;
  }

  /** A conversation is over (stopped, deleted): its own answers go, and its open cards with them. */
  sessionEnded(session: string): void {
    this.#o.ended?.(session);
    this.#session.delete(holderOf({ session }));
    this.#once.delete(session);
    this.#readOnly.delete(session);
    this.#withdraw((open) => open.session === session);
  }

  /** A bot was removed, archived or deleted: its answers and its open cards go. */
  botGone(bot: string): void {
    this.#session.delete(holderOf({ session: "", bot }));
    this.#withdraw((open) => open.bot === bot);
  }

  #withdraw(which: (open: Open) => boolean): void {
    for (const [key, open] of [...this.#open]) {
      if (!which(open)) continue;
      this.#finish(key, open, "cancel");
      if (open.cardId !== undefined) this.#o.broker()?.withdrawHeld({ cardId: open.cardId });
    }
  }
}
