// A question of macOS that stands in a bot's way ("“claude” is an app downloaded from the Internet. Are you sure you want to open it?", "X would like to
// access the camera"), and its answer. The sibling of the card that unlocks a Mac (screen-lock.ts). OpenSky reads the question and hands it here when the bot
// asks for its answer (`kind: "question"` of `opensky/access`); nothing is pressed by that.
//
// * **The person** gets a card where the conversation is (question-card.ts), at every level. They press one of macOS's own buttons, and MOSS Screen presses
//   that button in that window once, after looking that window, program, text and buttons are those of the card, with nothing over the button. Anything else:
//   nothing is pressed, and a card says so. Where macOS takes no press from a program the question stays, and no other way is tried.
// * **One bot the person gave "Always allow"** (its own list, kept as the unlocking's is: unlock-always.ts) answers such questions by itself, in its routines
//   too: OpenSky makes the same look and the same one press. In a turn a message from outside began, in which the person said nothing, it gets the card.
// * **Only bots.** A coding session, and one a bot started, never gets here: OpenSky isn't told that it may ask, and the daemon refuses it (`questionWho`).
// * **Never asked about, with "Always allow" either:** a question with something to type in, one of Touch ID (OpenSky's driver names none of them), and
//   MOSS's own permissions.
// * **"Not now"** holds for that question until the person writes to the bot again. What a bot, a page or the question itself says is no answer.
// * **A routine's run, a copy at a task and a turn the bot began by itself** ask as well. The card shows in the bot's own conversation, where the person looks,
//   says which of them asks, and outlives the run: what the person presses later goes through the same looks. One card for one question of a bot, however many
//   runs meet it; each later one is told that the person has it. It has macOS's buttons and "Not now": "Always allow" is offered where the person spoke.
// * The bot goes on meanwhile and hears in a message what was chosen: what macOS asked, and which button. So does the run, while it goes. Nothing of it is in
//   a log.
import { createHash } from "node:crypto";
import { isUserTurn, type SessionView } from "@waifucave/moss-protocol";
import { z } from "zod";
import { originOf, type TurnInput } from "../contracts/session-host";
import { ACCESS_VERSION, type AccessAsker } from "./app-access";
import { questionEndOf, type QuestionAnswer, type QuestionCard, type QuestionEnd } from "./question-card";
import { plainOf } from "./strings";
import type { UnlockAlways } from "./unlock-always";
import { newAsk } from "./unlock-card";

/** OpenSky's request for a press, or a look, and the mark on a call of a session that may ask (its src/access.mjs). */
export const QUESTION_REQUEST = "opensky/question";
export const QUESTIONS_META = "moss/questions";

/** One question, as OpenSky's driver read it. */
const Shown = z.object({ id: z.number().int().positive(), pid: z.number().int(), program: z.string().min(1).max(256), words: z.string().min(1).max(1600), buttons: z.array(z.string().min(1).max(60)).min(1).max(6) });
export const QuestionAsked = z.object({
  version: z.literal(ACCESS_VERSION), kind: z.literal("question"), session: z.string().min(1).max(256), question: Shown, wants: z.string().min(1).max(60), why: z.string().min(1).max(512),
}).refine((q) => q.question.buttons.includes(q.wants));
export type QuestionAsked = z.infer<typeof QuestionAsked>;

/** What OpenSky does for the engine's own word. */
export interface QuestionDoor { request(method: string, params: Record<string, unknown>): Promise<unknown> }

export interface QuestionAsker extends AccessAsker {
  /** A message from outside began its turn, and the person said nothing in it. */
  outside?: true;
  /** When the person last wrote to the bot, as its environment counts: only whether it changed is read. */
  said?: number;
  /** Nothing in its turn is the person's own word: a routine's, or what the bot goes on with by itself. */
  alone?: true;
}

/** What a session is to a question of macOS, in the turn it runs. */
export type QuestionTurn = Pick<QuestionAsker, "bot" | "outside" | "quiet" | "said" | "by" | "alone"> & {
  /** Of a run or a copy: the bot's own conversation. */
  main?: string;
};
interface QuestionHost {
  get(id: string): Pick<SessionView, "kind" | "bot" | "parent" | "title"> | undefined;
  fromOutside(id: string): boolean;
  personAt(id: string): number;
  turnInputs(id: string): TurnInput[];
}
/** A bot's own conversation, a run of its routine or a copy of it at a task. Nothing for any other session: a coding session, the person's or one a bot
 *  started, never asks. */
export function questionTurnOf(host: QuestionHost | undefined, session: string): QuestionTurn | undefined {
  const view = host?.get(session);
  if (host === undefined || view?.bot === undefined || (view.kind !== "bot" && view.kind !== "side-thread")) return undefined;
  const main = view.kind === "bot" ? session : view.parent;
  let said: number | undefined;
  try { said = main === undefined ? undefined : host.personAt(main); } catch { /* not a bot's conversation: a "Not now" holds then */ }
  const run = view.kind === "side-thread", outside = host.fromOutside(session), inputs = host.turnInputs(session);
  const by = plainOf((run ? view.title : inputs.find((i) => i.from === "routine")?.name)?.toWellFormed() ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  return {
    bot: view.bot, ...(outside ? { outside: true as const } : {}), ...(run ? { quiet: true as const } : {}), ...(said === undefined ? {} : { said }), ...(run && main !== undefined ? { main } : {}), ...(by === "" ? {} : { by }),
    ...(!outside && !inputs.some((i) => isUserTurn(originOf(i))) ? { alone: true as const } : {}),
  };
}

/** What a conversation hears later. */
export interface QuestionWord { what: QuestionEnd | "declined" | "given" | "over"; words: string; button?: string; /** The routine or task it asked for. */ by?: string }

const short = (s: string): string => { const t = plainOf(s.toWellFormed().replace(/\s+/g, " ")).trim(); return t.length <= 300 ? t : `${t.slice(0, 299).toWellFormed()}…`; };
const AGAIN = "Nothing was pressed. Look again; if it still stands in your way, ask again.";
export const questionWord = (w: QuestionWord, on: string): string => `${wordOf(w, on)}${w.by === undefined ? "" : ` (“${short(w.by)}” asked for it.)`}`;
function wordOf(w: QuestionWord, on: string): string {
  const asked = `macOS's question on ${on} (“${short(w.words)}”)`, chose = `The person chose “${w.button ?? ""}” for ${asked}`;
  switch (w.what) {
    case "pressed": return `${chose}, and it was pressed. Look again and go on.`;
    case "stands": return `${chose}. It was pressed once, and the question still stands: macOS wants it pressed at the Mac itself. The person has a card that says so. Don't ask again: go on with something else, or end the turn.`;
    case "changed": return `${chose}, but it isn't the same question any more. ${AGAIN}`;
    case "gone": return `${chose}, but it is no longer open. ${AGAIN}`;
    case "covered": return `${chose}, but something lies over it. ${AGAIN}`;
    case "locked": return `${chose}, but ${on} is locked. ${AGAIN}`;
    case "unsaid": return `${chose}, and nothing says whether it was pressed. Look at it before you do anything else.`;
    case "declined": return `The person doesn't want to answer ${asked} now. Don't ask for it again unless they say so. Go on without it, or tell them what you can't do.`;
    case "given": return `The person lets you answer macOS's questions on ${on} yourself from now on. ${asked} still waits: if you need its answer, ask for it again, and it is pressed at once.`;
    case "over": return `${asked} is no longer open: it was answered at the Mac itself, or it went away. Look again.`;
  }
}
/** `run`: to a routine's run or a copy at a task, which may be over by then. */
export const questionAskedLine = (on: string, run = false): string =>
  `The person has a card for macOS's question on ${on} and hasn't answered yet. Nothing was pressed. Go on with what you can do beside it, or end ${run ? "with your result: your own conversation with them hears what they chose" : "the turn: a message tells you what they chose"}.`;
/** The one that says to press it at the Mac still is there. */
export const questionStandsLine = (on: string): string =>
  `macOS wants its question on ${on} answered at the Mac itself, and the person has a card that says so. Nothing was pressed. Don't ask again: go on with something else, or end the turn.`;
const MINE = "That question is about a permission of MOSS's own. Only the person answers it, at the Mac itself. Nothing was pressed: go on beside it, and tell them only if it stands in the way.";
const QUIET = "Nobody can be asked from here: this run is over before an answer comes. Nothing was pressed. Say in your result what macOS asks and which answer you need.";
const NO_CARD = "No card can be shown to the person now. Nothing was pressed. Go on beside it, and say in your message what macOS asks and which answer you need; once they answered you, ask again.";

/** The programs that ask for a permission, where MOSS's own name says that it is one of MOSS's. (macOS also names the program a download came with, in
 *  a question that is none about MOSS.) */
const PERMISSIONS: ReadonlySet<string> = new Set(["com.apple.UserNotificationCenter", "com.apple.accessibility.universalAccessAuthWarn"]);
export const isOwnPermission = (q: { program: string; words: string }): boolean => PERMISSIONS.has(q.program) && /(?<![\p{L}\p{N}])moss(?![\p{L}\p{N}])/iu.test(q.words);

/** What the same question is known by, whichever window it comes in. */
const sameness = (q: z.infer<typeof Shown>): string => createHash("sha256").update(JSON.stringify([q.program, q.words, q.buttons])).digest("hex");

export interface SystemQuestionsOptions {
  /** This environment's name. */
  computer(): string;
  /** Shows a card here; its id, or undefined when none can be shown now. */
  show(card: QuestionCard, who: QuestionAsker, answered: (a: QuestionAnswer | undefined) => void): string | undefined;
  withdraw(cardId: string): void;
  tell(session: string, text: string): void;
  always: Pick<UnlockAlways, "has" | "give">;
  /** What the list in Settings calls the bot. */
  called(who: AccessAsker): string;
  /** When the person last wrote to the bot of that conversation here. */
  said?(session: string): number | undefined;
  log?(line: string): void;
  /** Tests: how often it is looked whether the question still is open. */
  lookMs?: number;
}

interface Open {
  ask: string;
  /** The conversation the card shows in: a run's is the bot's own. */
  who: QuestionAsker;
  /** The runs that asked: each hears it too, while it goes. */
  runs: Map<string, AccessAsker>;
  by?: string;
  /** Raised by what the bot does by itself: its card doesn't offer "Always allow". */
  alone?: true;
  asked: QuestionAsked;
  door: QuestionDoor;
  since: number;
  cardId?: string;
  /** Only said any more: what became of the answer. */
  end?: NonNullable<QuestionCard["end"]>;
  given?: true;
  timer?: ReturnType<typeof setTimeout>;
}

const LOOK_MS = 3_000;

export class SystemQuestions {
  readonly #o: SystemQuestionsOptions;
  readonly #open = new Map<string, Open>();
  /** What a bot was told "Not now" to, and when the person had last written to it then. */
  readonly #declined = new Map<string, Map<string, number | undefined>>();
  constructor(o: SystemQuestionsOptions) { this.#o = o; }

  /** The bot asks for an answer: what it is told, or that its button may be pressed at once. */
  async ask(asked: QuestionAsked, who: QuestionAsker, door: QuestionDoor): Promise<{ say: string } | { press: true }> {
    const q = asked.question, on = this.#o.computer(), same = sameness(q), bot = who.bot;
    if (bot === undefined || isOwnPermission(q)) return { say: MINE };
    const no = this.#declined.get(bot);
    if (no?.has(same) === true) {
      if (no.get(same) === who.said) return { say: questionWord({ what: "declined", words: q.words }, on) };
      no.delete(same);
    }
    if (who.outside !== true && this.#o.always.has(who)) { this.#o.log?.("[macOS question] answered by a bot that may"); return { press: true }; }
    // (Of an environment that can't say where the run belongs.)
    if (who.quiet === true && who.home === undefined) return { say: QUIET };
    const run = who.home !== undefined;
    for (const o of [...this.#open.values()]) {
      if (o.who.bot !== bot || o.who.device !== who.device || sameness(o.asked.question) !== same || (o.end !== undefined && o.end !== "stands")) continue;
      // The same question in another window: the one the card was for is gone, as where an app is opened again every few minutes.
      const gone = o.asked.question.id !== q.id && (await door.request(QUESTION_REQUEST, { question: o.asked.question }).catch(() => undefined) as { there?: unknown } | undefined)?.there === false;
      if (this.#open.get(o.ask) !== o || (gone && o.end !== undefined)) continue;
      if (gone) o.asked = { ...o.asked, question: q };
      o.door = door;
      if (run) o.runs.set(who.session, who);
      if (who.by === undefined) delete o.by;
      return { say: o.end === undefined ? questionAskedLine(on, run) : questionStandsLine(on) };
    }
    // (What became of an earlier answer is said no longer once it is asked again.)
    for (const o of [...this.#open.values()]) if (o.end !== undefined && o.who.bot === bot && o.who.device === who.device && sameness(o.asked.question) === same) this.#close(o);
    const at: QuestionAsker = who.home === undefined ? who : { ...who.home, ...(who.said === undefined ? {} : { said: who.said }) };
    const open: Open = { ask: newAsk(), who: at, runs: new Map(run ? [[who.session, who]] : []), ...(who.by === undefined ? {} : { by: who.by }), ...(who.alone === undefined ? {} : { alone: true as const }), asked, door, since: performance.now() };
    if (!(await this.#show(open))) return { say: NO_CARD };
    this.#look(open);
    return { say: questionAskedLine(on, run) };
  }

  /** The person's answer on a card another environment showed; false when nothing waits for it any more. `said`: when they last wrote to the bot there. */
  answered(session: string, ask: string, a: QuestionAnswer | undefined, said?: number): boolean {
    const open = this.#open.get(ask);
    if (open === undefined || open.who.session !== session || open.who.there === undefined) return false;
    void this.#heard(open, a, said);
    return open.end === undefined;
  }

  /** A conversation is over, and its cards go. A run that is over leaves its card to the bot's own. */
  sessionEnded(session: string): void { for (const o of [...this.#open.values()]) if (o.who.session === session) this.#close(o); else o.runs.delete(session); }
  botGone(bot: string): void {
    this.#declined.delete(bot);
    for (const o of [...this.#open.values()]) if (o.who.bot === bot) this.#close(o);
  }
  close(): void { for (const o of [...this.#open.values()]) { clearTimeout(o.timer); this.#open.delete(o.ask); } }

  // ---- the card

  async #show(open: Open): Promise<boolean> {
    const { words, buttons } = open.asked.question, { wants, why } = open.asked, { who, ask } = open;
    const card: QuestionCard = { ask, words, buttons: [...buttons], wants, why, ...(open.by === undefined ? {} : { by: open.by }), ...(open.given === undefined ? {} : { given: true }), ...(open.alone === true || this.#o.always.has(who) ? { may: true } : {}), ...(open.end === undefined ? {} : { end: open.end }) };
    this.#open.set(ask, open);
    let shown: boolean;
    if (who.there !== undefined) shown = await (who.there.question?.(card) ?? Promise.reject(new Error("older"))).then(() => true, () => false);
    else {
      const id = this.#o.show(card, who, (a) => { if (this.#open.get(ask) === open) void this.#heard(open, a); });
      shown = id !== undefined;
      if (id !== undefined) open.cardId = id;
    }
    if (!shown && this.#open.get(ask) === open) this.#drop(open);
    return shown;
  }

  async #heard(open: Open, a: QuestionAnswer | undefined, said?: number): Promise<void> {
    // One card, one answer: whatever comes after it finds nothing.
    this.#drop(open);
    const { who, asked } = open, q = asked.question, after = (o: Partial<Open>): Open => ({ ask: newAsk(), who, runs: open.runs, ...(open.by === undefined ? {} : { by: open.by }), asked, door: open.door, since: performance.now(), ...o });
    if (a === undefined || open.end !== undefined) return;
    if (a === "no") {
      const no = this.#declined.get(who.bot!) ?? new Map<string, number | undefined>();
      this.#declined.set(who.bot!, no.set(sameness(q), said ?? (who.there === undefined ? this.#o.said?.(who.session) : undefined) ?? who.said));
      if (no.size > 50) no.delete(no.keys().next().value!);
      return this.#tell(open, { what: "declined", words: q.words });
    }
    if (a === "always") {
      this.#o.always.give(who, this.#o.called(who));
      const again = after({ given: true });
      if (await this.#show(again)) this.#look(again); else this.#tell(open, { what: "given", words: q.words });
      return;
    }
    const button = q.buttons[a.button];
    if (button === undefined) return;
    const end = await open.door.request(QUESTION_REQUEST, { question: q, button }).then((r) => questionEndOf((r as { end?: unknown } | null)?.end), () => "unsaid" as const);
    this.#o.log?.(`[macOS question] the person's answer: ${end}`);
    this.#tell(open, { what: end, words: q.words, button });
    if (end === "pressed") return;
    const told = after({ end });
    if (await this.#show(told) && end === "stands") this.#look(told);
  }

  /** While the card is there: a question answered at the Mac itself, or gone, takes it along. */
  #look(open: Open): void {
    const age = performance.now() - open.since, first = this.#o.lookMs ?? LOOK_MS;
    if (this.#open.get(open.ask) !== open) return;
    open.timer = setTimeout(() => void (async () => {
      const r = await open.door.request(QUESTION_REQUEST, { question: open.asked.question }).catch(() => undefined) as { there?: unknown } | undefined;
      if (this.#open.get(open.ask) !== open) return;
      if (r?.there !== false) return this.#look(open);
      this.#close(open);
      this.#tell(open, { what: "over", words: open.asked.question.words });
    })(), age < 120_000 ? first : age < 600_000 ? first * 5 : first * 20);
    (open.timer as { unref?: () => void }).unref?.();
  }

  #drop(open: Open): void {
    clearTimeout(open.timer);
    this.#open.delete(open.ask);
  }
  #close(open: Open): void {
    this.#drop(open);
    if (open.who.there !== undefined) open.who.there.questionGone?.(open.ask);
    else if (open.cardId !== undefined) this.#o.withdraw(open.cardId);
  }
  #tell({ who, runs, by }: Open, w: QuestionWord): void {
    const say = (to: AccessAsker, word: QuestionWord): void => { if (to.there !== undefined) to.there.questionWord?.(word); else this.#o.tell(to.session, questionWord(word, this.#o.computer())); };
    say(who, by === undefined ? w : { ...w, by });
    for (const run of runs.values()) say(run, w);
  }
}
