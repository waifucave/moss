// A bot or an agent that works on another of the person's environments, and the question whether it may use an app there
// (`app-access.ts`): one card, where its conversation is, naming the app and the environment it is on. The answer is kept where
// the app is.
//
// * **The app's environment** asks who the conversation is (`access.who`), then asks for the card (`access.ask`). It alone holds the
//   answers; an answer that counts for others, or a change in its Settings, closes the card again (`access.close`).
// * **The conversation's environment** shows the card for a session of its own, under the name its own registry gives the app's
//   environment, sends the person's answer (`access.answer`), and tells the conversation once the answer is kept. It says when a
//   turn or a conversation ended (`access.ended`), so "once" and "this session" end there too.
// * An answer, or an end, that can't be sent waits in memory until that environment is reached again: a laptop that slept loses
//   nothing. An answer to a question the app's environment no longer has open (its MOSS restarted) is not kept, and the conversation
//   hears that it must ask again.
// * **A browser that can't be used there** (browser-choice.ts) shows its card here in the same way (`access.offer`, closed with
//   `access.unoffer`); the person's choice goes back (`access.chose`) and is carried out there. `access.word` is what the
//   conversation hears later, in this environment's own words. Only where both ends name `LINK_FEATURE_BROWSER_CHOICE`.
// * **A screen that is locked there** (screen-lock.ts): the conversation shows here that it waits, and hears here that it is unlocked (`access.lock`).
//   Only where both ends name `LINK_FEATURE_SCREEN_LOCK`. The card that asks the person to unlock it shows here too (`access.unlock`, closed with
//   `access.unlock.gone`); a password typed on it goes there sealed to that environment (`access.unlock.enter`), then the answer
//   (`access.unlock.answer`). Only where both ends name `LINK_FEATURE_SCREEN_UNLOCK`. "Always allow" is on it where the locked one says it takes that
//   (`always`), and is kept there; a bot or session that is gone here is said so there (`access.ended` with `gone`), and asked about when the link is up
//   again (`access.unlock.still`).
// * **A question of macOS there** (system-question.ts): its card shows here (`access.question`, closed with `access.question.gone`), the person's answer goes
//   there (`access.question.answer`) and is pressed there, and the conversation hears what became of it (`access.question.word`). Whether a session may ask
//   at all, and what began its turn, is this side's to say each time (`access.question.turn`). Only where both ends name `LINK_FEATURE_SYSTEM_QUESTION`.
// * Both ends name `LINK_FEATURE_APP_ACCESS`; with an older one on either end both keep the cards they had. Only the person's own
//   paired environments are heard, as for every other link method (`mayCall`).
import { z } from "zod";
import { LINK_FEATURE_APP_ACCESS, LINK_FEATURE_BROWSER_CHOICE, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK, LINK_FEATURE_SYSTEM_QUESTION } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { accessChoiceOf, accessRequest, lateAnswerText, toldName, type AccessAsker, type AccessChoice, type AppAccess } from "./app-access";
import type { MossApprovalBroker } from "./broker";
import { BLOCKED_WHYS, BROWSER_CHOICES, BROWSER_WORDS, CONNECT_WHYS, blockedRequest, calledApp, browserChoiceOf, browserWord, type BrowserChoice, type BrowserChoiceId } from "./browser-choice";
import { declinedLine, unlockedLine, type ScreenLock } from "./screen-lock";
import { QUESTION_ENDS, questionAnswerOf, questionRequest } from "./question-card";
import { questionWord, type QuestionAsker, type QuestionTurn, type SystemQuestions } from "./system-question";
import type { UnlockAlways } from "./unlock-always";
import { isUnlockNote, sealPassword, unlockRequest, type UnlockCards, type UnlockNote } from "./unlock-card";

/** How many unsent messages are held for an environment that is away; the oldest goes first. */
const OWED_MAX = 200;
/** When a message that failed on a link that is up is sent again. */
const AGAIN_MS = 10_000;
/** How many settled questions are remembered, for an answer that arrives twice (its first reply was lost). */
const SETTLED_MAX = 200;

const Session = z.string().min(1).max(256);
const Ask = z.string().regex(/^[0-9a-f]{24}$/);
const WhoParams = z.object({ session: Session });
const WhoResult = z.object({ bot: z.string().min(1).max(256).optional(), waits: z.boolean(), private: z.literal(true).optional(),
  /** Of a coding session's helper: the session it works for; and what the person calls that one or the bot (never a private chat's). Left out by an older environment. */
  top: Session.optional(), named: z.string().max(200).optional(),
  /** A bot's own conversation, routine's run or copy at a task, which may ask for the answer to a question of macOS. */
  questions: z.literal(true).optional() });
const AskParams = z.object({ ask: Ask, session: Session, kind: z.enum(["app", "foreground"]), id: z.string().min(1).max(512), name: z.string().max(512), note: z.boolean() });
const OfferParams = z.object({ ask: Ask, session: Session, id: z.string().min(1).max(512), name: z.string().max(512), why: z.enum([...BLOCKED_WHYS, ...CONNECT_WHYS]) });
const UnofferParams = z.object({ ask: Ask });
const ChoseParams = z.object({ ask: Ask, session: Session, choice: z.enum(BROWSER_CHOICES).nullable() });
const WordParams = z.object({ session: Session, what: z.enum(BROWSER_WORDS), id: z.string().min(1).max(512), name: z.string().max(512) });
const LockParams = z.object({ session: Session, waits: z.boolean(), unlocked: z.boolean().optional(), declined: z.boolean().optional(), by: z.string().max(200).optional() });
const UnlockParams = z.object({ ask: Ask, session: Session, field: z.boolean(), key: z.string().regex(/^[A-Za-z0-9_-]{43}$/), note: z.string().max(32).optional(),
  always: z.literal(true).optional(), kept: z.literal(true).optional(), by: z.string().max(200).optional() });
/** `keep` is for an environment from before "Always allow": always false. */
const UnlockEnterParams = z.object({ ask: Ask, session: Session, sealed: z.string().min(1).max(8192), keep: z.boolean() });
const UnlockEnterResult = z.object({ ok: z.boolean(), note: z.string().max(32).optional() });
const UnlockAnswerParams = z.object({ ask: Ask, session: Session, yes: z.boolean().nullable(), always: z.literal(true).optional(), said: z.number().optional() });
const StillParams = z.object({ session: Session.optional(), bot: z.string().min(1).max(256).optional() });
const StillResult = z.object({ still: z.boolean() });
const UnlockAnswerResult = z.object({ open: z.boolean() });
const QuestionParams = z.object({ ask: Ask, session: Session, words: z.string().min(1).max(1600), buttons: z.array(z.string().min(1).max(60)).min(1).max(6), wants: z.string().max(60), why: z.string().max(512), by: z.string().max(200).optional(),
  given: z.literal(true).optional(), may: z.literal(true).optional(), end: z.enum(QUESTION_ENDS).exclude(["pressed"]).optional() });
const QuestionAnswerParams = z.object({ ask: Ask, session: Session, answer: z.union([z.object({ button: z.number().int().min(0).max(5) }), z.enum(["always", "no"])]).nullable(), said: z.number().optional() });
const QuestionWordParams = z.object({ session: Session, what: z.enum([...QUESTION_ENDS, "declined", "given", "over"]), words: z.string().max(1600), button: z.string().max(60).optional(), by: z.string().max(200).optional() });
/** `said`: when the person last wrote to that bot, as this side counts. `main`: of a routine's run or a copy, the bot's own conversation. */
const QuestionTurnResult = z.object({ bot: z.string().min(1).max(256).optional(), outside: z.literal(true).optional(), quiet: z.literal(true).optional(), said: z.number().optional(), alone: z.literal(true).optional(), main: Session.optional(), by: z.string().max(200).optional() });
const CloseParams = z.object({ ask: Ask, how: z.enum(["always", "session", "once", "refuse", "cancel"]), tell: z.boolean() });
const AnswerParams = z.object({ ask: Ask, session: Session, choice: z.enum(["always", "session", "once", "refuse"]).nullable() });
const AnswerResult = z.object({ open: z.boolean(), tell: z.boolean() });
/** `left`: something allowed once still waits for the turn that uses it, so the next turn's end is wanted too. */
const EndedResult = z.object({ left: z.boolean().optional() });
const EndedParams = z.object({ session: Session.optional(), turn: z.boolean().optional(), bot: z.string().min(1).max(256).optional(), /** Deleted, not only over. */ gone: z.literal(true).optional() });

/** One of this environment's conversations, as its card names it. */
export interface AccessConversation {
  bot?: string;
  agent?: string;
  /** Whether its call may wait for the person (a coding agent's), or is told at once (a bot's). */
  waits: boolean;
  /** A private chat (`SessionView.private`). */
  private?: true;
  /** Of a coding session's helper: the session it works for. */
  top?: string;
}

export interface AccessLinkOptions {
  transport: LinkTransport;
  /** A paired environment of the person's that runs MOSS, not revoked. */
  mayCall(device: string): boolean;
  /** What a peer named in its hello, while its link is up. */
  features(device: string): readonly string[] | undefined;
  /** This environment's own answers, for the questions about apps here. */
  access: Pick<AppAccess, "answered" | "dropped" | "turnEnded" | "sessionEnded" | "botGone">;
  /** The browsers here that can't be used, for another environment's conversations. */
  choice?: Pick<BrowserChoice, "answered" | "turnEnded" | "sessionEnded" | "botGone">;
  /** A session of this environment that is still running, for the questions about apps elsewhere. */
  conversation(session: string): AccessConversation | undefined;
  /** An environment's name, as this environment knows it. */
  nameOf(device: string): string | undefined;
  broker(): Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld"> | undefined;
  /** Tells a conversation here of an answer its call didn't wait for. */
  tell(session: string, text: string): void;
  /** A conversation here waits for the person to stop using an app elsewhere, or no longer. */
  waits?(session: string, app: string | undefined): void;
  /** The locked screen here, for another environment's conversations, and the cards about one there that show here. */
  lock?: Pick<ScreenLock, "answered" | "entered" | "sessionEnded" | "botGone" | "opensByItself">;
  unlockCards?: UnlockCards;
  /** Who may unlock this environment without a card, those of other environments among them. */
  always?: Pick<UnlockAlways, "list" | "gone">;
  /** The questions of macOS here, for another environment's bots; and what a session here is to them: nothing for one that may not ask. */
  questions?: Pick<SystemQuestions, "answered" | "sessionEnded" | "botGone">;
  questionTurn?(session: string): QuestionTurn | undefined;
  /** Whether a session or a bot of this environment still is there, stopped or not; rejects while that can't be told. */
  still?(who: { session?: string; bot?: string }): boolean;
  /** One of this environment's conversations, by the name the person knows. */
  named?(session: string): string;
  /** The bot, or a session by its title, for the list of who may unlock another environment. */
  called?(session: string): string | undefined;
  /** A conversation here waits for the person to unlock that environment, or no longer. */
  waitsForUnlock?(session: string, computer: string | undefined): void;
  /** A card here for what a session's call does on `device`, until what this gives is called: the script that made the call isn't out of time
   *  meanwhile. */
  holds?(device: string, session: string): () => void;
  log?(line: string): void;
}

/** A conversation of another environment, as this environment keeps its answers: never one of its own by accident. */
export const peerSession = (device: string, session: string): string => `peer:${device}:${session}`;
export function partsOfPeerSession(key: string): { device: string; session: string } | undefined {
  const [, device, session] = /^peer:([^:]+):(.+)$/.exec(key) ?? [];
  return device === undefined || session === undefined ? undefined : { device, session };
}

/** The environment a session's call of a plugin's tool runs on, as the router will send it: an attached session follows its attachment (a phone uses the browser helper
 *  at home), the one the call names, else the first that runs the server.
 *  `undefined`: nowhere. */
export function callRunsOn(o: { self: string; attached?: { name: string; follows: boolean; phone?: boolean }; named?: string; computers: readonly string[] }): string | undefined {
  if (o.attached !== undefined) return o.attached.phone === true ? o.self : o.attached.name;
  return o.named ?? o.computers[0];
}

interface Shown {
  device: string;
  ask: string;
  session: string;
  bot?: string;
  id: string;
  name: string;
  cardId?: string;
  /** A card about a browser that can't be used: its answer goes back another way. */
  offer?: true;
  /** A card that asks to unlock it. */
  unlock?: true;
  /** A card about a question of macOS there. */
  question?: true;
  /** The calls it holds go on (`AccessLinkOptions.holds`). */
  over?: () => void;
}

export class AccessLink {
  readonly #o: AccessLinkOptions;
  readonly #off: Unsubscribe[] = [];
  /** The apps' side: who each conversation of another environment is, asked once. */
  readonly #who = new Map<string, Promise<z.infer<typeof WhoResult>>>();
  /** The conversations' side: the cards shown here for apps elsewhere, by `<device> <ask>`. */
  readonly #shown = new Map<string, Shown>();
  /** Where each conversation, and each bot, was asked about an app: they hear when it ends. */
  readonly #asked = new Map<string, Set<string>>();
  /** Where a conversation was allowed something once: they hear when its turn ends. */
  readonly #once = new Map<string, Set<string>>();
  /** Conversations that wait for a screen there to be unlocked, by `<device> <session>`: what lets their calls go on. */
  readonly #locked = new Map<string, () => void>();
  readonly #settled = new Map<string, { open: boolean; tell: boolean }>();
  /** What an environment that is away still has to hear, in order. */
  readonly #owed = new Map<string, (() => Promise<void>)[]>();

  constructor(o: AccessLinkOptions) {
    this.#o = o;
    const t = o.transport;
    const serve = <P>(method: string, params: z.ZodType<P>, fn: (p: P, from: string) => unknown) => {
      this.#off.push(t.handle(method, async (raw, from) => {
        if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
        const p = params.safeParse(raw);
        if (!p.success) throw new ContractError("invalid", `${method}: ${p.error.issues[0]?.message ?? "bad params"}`);
        return (await fn(p.data, from)) ?? {};
      }));
    };
    serve("access.who", WhoParams, ({ session }) => {
      const c = this.#conversation(session);
      const named = c.private === true ? undefined : o.called?.(c.top ?? session);
      return { ...(c.bot === undefined ? {} : { bot: c.bot }), waits: c.waits, ...(c.private === undefined ? {} : { private: true as const }), ...(c.top === undefined ? {} : { top: c.top }), ...(named === undefined ? {} : { named }), ...(o.questionTurn?.(session) === undefined ? {} : { questions: true as const }) };
    });
    serve("access.ask", AskParams, (p, from) => this.#show(p, from));
    serve("access.close", CloseParams, (p, from) => this.#close(p, from));
    serve("access.offer", OfferParams, (p, from) => this.#offer(p, from));
    serve("access.unoffer", UnofferParams, (p, from) => this.#unshow(`${from} ${p.ask}`));
    serve("access.chose", ChoseParams, (p, from) => { o.choice?.answered(peerSession(from, p.session), p.ask, p.choice ?? undefined); });
    serve("access.word", WordParams, (p, from) => {
      this.#conversation(p.session);
      if (p.what === "busy" || p.what === "through") {
        o.waits?.(p.session, p.what === "busy" ? `${calledApp(p)} on ${o.nameOf(from) ?? "that environment"}` : undefined);
        return;
      }
      o.tell(p.session, browserWord(p.what, `${toldName(p.id, p.name)} on ${o.nameOf(from) ?? "that environment"}`));
    });
    serve("access.lock", LockParams, (p, from) => {
      this.#conversation(p.session);
      const there = o.nameOf(from) ?? "That environment";
      o.waitsForUnlock?.(p.session, p.waits ? there : undefined);
      const lock = `${from} ${p.session}`;
      this.#locked.get(lock)?.();
      this.#locked.delete(lock);
      if (p.waits && o.holds !== undefined) this.#locked.set(lock, o.holds(from, p.session));
      if (!p.waits && p.unlocked === true) o.tell(p.session, unlockedLine(there, p.by));
      if (!p.waits && p.declined === true) o.tell(p.session, declinedLine(there));
    });
    serve("access.unlock", UnlockParams, (p, from) => this.#unlock(p, from));
    serve("access.unlock.gone", UnofferParams, (p, from) => this.#unshow(`${from} ${p.ask}`));
    serve("access.unlock.enter", UnlockEnterParams, (p, from) => o.lock?.entered(peerSession(from, p.session), p.ask, p.sealed) ?? { ok: false });
    serve("access.unlock.answer", UnlockAnswerParams, (p, from) => ({ open: o.lock?.answered(peerSession(from, p.session), p.ask, p.yes === null ? undefined : !p.yes ? "no" : p.always === true ? "always" : "once", p.said) ?? false }));
    serve("access.unlock.still", StillParams, (p) => ({ still: o.still?.(p) ?? true }));
    serve("access.question", QuestionParams, (p, from) => this.#question(p, from));
    serve("access.question.gone", UnofferParams, (p, from) => this.#unshow(`${from} ${p.ask}`));
    serve("access.question.answer", QuestionAnswerParams, (p, from) => ({ open: o.questions?.answered(peerSession(from, p.session), p.ask, p.answer ?? undefined, p.said) ?? false }));
    serve("access.question.turn", WhoParams, ({ session }, from) => {
      const turn = o.questionTurn?.(session);
      // A run's card is its bot's: that environment hears when the run itself is over all the same, so it isn't waited for there.
      if (turn?.main !== undefined) { add(this.#asked, session, from); add(this.#once, session, from); }
      return turn ?? {};
    });
    serve("access.question.word", QuestionWordParams, (p, from) => {
      this.#conversation(p.session);
      o.tell(p.session, questionWord({ what: p.what, words: p.words, ...(p.button === undefined ? {} : { button: p.button }), ...(p.by === undefined ? {} : { by: p.by }) }, o.nameOf(from) ?? "that environment"));
    });
    serve("access.answer", AnswerParams, (p, from) => {
      const session = peerSession(from, p.session);
      if (p.choice === null) { o.access.dropped(session, p.ask); return { open: false, tell: false }; }
      const key = `${session} ${p.ask}`;
      const r = this.#settled.get(key) ?? o.access.answered(session, p.ask, p.choice);
      if (r.open) this.#settled.set(key, r);
      if (this.#settled.size > SETTLED_MAX) this.#settled.delete(this.#settled.keys().next().value!);
      return r;
    });
    serve("access.ended", EndedParams, (p, from) => {
      if (p.gone === true) for (const h of o.always?.list() ?? []) if (h.device === from && (h.holder === `bot:${p.bot}` || (p.session !== undefined && h.holder === `session:${peerSession(from, p.session)}`))) o.always!.gone(h.holder);
      if (p.bot !== undefined) { o.access.botGone(p.bot); o.choice?.botGone(p.bot); o.lock?.botGone(p.bot); o.questions?.botGone(p.bot); }
      if (p.session === undefined) return;
      const session = peerSession(from, p.session);
      if (p.turn === true) { o.choice?.turnEnded(session); return { left: o.access.turnEnded(session) || o.lock?.opensByItself(session) === true }; }
      this.#who.delete(session);
      o.access.sessionEnded(session);
      o.choice?.sessionEnded(session);
      o.lock?.sessionEnded(session);
      o.questions?.sessionEnded(session);
    });
    this.#off.push(t.watch((v) => { if (v.up) { void this.#flush(v.peer); void this.#stillThere(v.peer); } }));
  }

  close(): void {
    for (const off of this.#off.splice(0)) off();
    for (const go of this.#locked.values()) go();
    this.#locked.clear();
    this.#owed.clear();
  }

  /** Whether both ends ask where the conversation is. */
  with(device: string): boolean {
    return (this.#o.features(device) ?? []).includes(LINK_FEATURE_APP_ACCESS);
  }

  // ---- the app's environment

  /** Who asks, for a call another environment sent here: its conversation, whose card shows there. `undefined`: that environment
   *  is older, or can't say. */
  async asker(device: string, session: string): Promise<AccessAsker | undefined> {
    if (!this.with(device)) return undefined;
    const key = peerSession(device, session);
    let who = this.#who.get(key);
    if (who === undefined) {
      who = this.#request(device, "access.who", { session }).then((r) => WhoResult.parse(r));
      this.#who.set(key, who);
      who.catch(() => this.#who.delete(key));
    }
    let w: z.infer<typeof WhoResult>;
    try { w = await who; } catch (err) { this.#log(`${session} on ${device} isn't known there`, err); return undefined; }
    return {
      session: key, ...(w.bot === undefined ? {} : { bot: w.bot }), waits: w.waits, ...(w.private === undefined ? {} : { private: true as const }),
      ...(w.top === undefined ? {} : { top: peerSession(device, w.top) }), ...(w.named === undefined ? {} : { named: w.named }), ...(w.questions === true && this.#questions(device) ? { questions: true as const } : {}), device,
      there: {
        ask: async (q) => { await this.#request(device, "access.ask", { ...q, session }); },
        close: (ask, how, tell) => void this.#send(device, "access.close", { ask, how, tell }),
        ...((this.#o.features(device) ?? []).includes(LINK_FEATURE_BROWSER_CHOICE) ? {
          offer: async (q) => { await this.#request(device, "access.offer", { ...q, session }); },
          unoffer: (ask) => void this.#send(device, "access.unoffer", { ask }),
          word: (what, id, name) => void this.#send(device, "access.word", { session, what, id, name }),
        } : {}),
        ...((this.#o.features(device) ?? []).includes(LINK_FEATURE_SCREEN_LOCK) ? {
          lock: (waits, word, by) => void this.#send(device, "access.lock", { session, waits, ...(word === undefined ? {} : { [word]: true }), ...(by === undefined ? {} : { by }) }),
        } : {}),
        ...((this.#o.features(device) ?? []).includes(LINK_FEATURE_SCREEN_UNLOCK) ? {
          unlock: async (q) => { await this.#request(device, "access.unlock", { ...q, session }); },
          unlockGone: (ask) => void this.#send(device, "access.unlock.gone", { ask }),
        } : {}),
        ...(this.#questions(device) ? {
          question: async (q) => { await this.#request(device, "access.question", { ...q, session }); },
          questionGone: (ask) => void this.#send(device, "access.question.gone", { ask }),
          questionWord: (word) => void this.#send(device, "access.question.word", { session, ...word }),
        } : {}),
      },
    };
  }

  #questions(device: string): boolean { return (this.#o.features(device) ?? []).includes(LINK_FEATURE_SYSTEM_QUESTION); }

  /** Who asks for the answer to a question of macOS here, or needs its screen, when that is a bot of that environment's, as it says for this turn. */
  async questionAsker(device: string, session: string): Promise<QuestionAsker | undefined> {
    const who = await this.asker(device, session);
    if (who?.bot === undefined || who.questions !== true) return undefined;
    const turn = await this.#request(device, "access.question.turn", { session }).then((r) => QuestionTurnResult.parse(r)).catch(() => undefined);
    if (turn?.bot !== who.bot) return undefined;
    const home = turn.main === undefined ? undefined : await this.asker(device, turn.main);
    return {
      ...who, ...(turn.outside === undefined ? {} : { outside: true as const }), ...(turn.quiet === undefined ? {} : { quiet: true as const }), ...(turn.said === undefined ? {} : { said: turn.said }),
      ...(turn.alone === undefined ? {} : { alone: true as const }), ...(home?.bot !== who.bot ? {} : { home }), ...(turn.by === undefined ? {} : { by: turn.by }),
    };
  }

  // ---- the conversation's environment

  #conversation(session: string): AccessConversation {
    const c = this.#o.conversation(session);
    if (c === undefined) throw new ContractError("not_found", `there is no session ${session} here`);
    return c;
  }

  #show(p: z.infer<typeof AskParams>, device: string): void {
    const key = `${device} ${p.ask}`;
    if (this.#shown.has(key)) return;
    const who = this.#conversation(p.session);
    const on = this.#o.nameOf(device);
    const broker = this.#o.broker();
    if (on === undefined || broker === undefined) throw new ContractError("busy", "no card can be shown here yet");
    const shown: Shown = { device, ask: p.ask, session: p.session, ...(who.bot === undefined ? {} : { bot: who.bot }), id: p.id, name: p.name };
    this.#shown.set(key, shown);
    add(this.#asked, p.session, device);
    if (who.bot !== undefined) add(this.#asked, `bot:${who.bot}`, device);
    const cardId = broker.raiseHeld(accessRequest(p, { session: p.session, ...who }, on, on), (d) => {
      if (this.#shown.get(key) !== shown) return;
      this.#gone(key);
      this.#answer(shown, accessChoiceOf(d));
    });
    if (cardId === undefined) { this.#gone(key); throw new ContractError("busy", "no card can be shown here now"); }
    shown.cardId = cardId;
    if (this.#shown.get(key) === shown) shown.over = this.#o.holds?.(device, p.session);
  }

  /** The card about a browser there that can't be used: what the person chooses is done there. */
  #offer(p: z.infer<typeof OfferParams>, device: string): void {
    const key = `${device} ${p.ask}`;
    if (this.#shown.has(key)) return;
    const who = this.#conversation(p.session);
    const on = this.#o.nameOf(device);
    const broker = this.#o.broker();
    if (on === undefined || broker === undefined) throw new ContractError("busy", "no card can be shown here yet");
    const shown: Shown = { device, ask: p.ask, session: p.session, ...(who.bot === undefined ? {} : { bot: who.bot }), id: p.id, name: p.name, offer: true };
    this.#shown.set(key, shown);
    add(this.#asked, p.session, device);
    if (who.bot !== undefined) add(this.#asked, `bot:${who.bot}`, device);
    const cardId = broker.raiseHeld(blockedRequest(p, { session: p.session, ...who }, on, on), (d) => {
      if (this.#shown.get(key) !== shown) return;
      this.#gone(key);
      const choice: BrowserChoiceId | undefined = browserChoiceOf(d);
      void this.#send(device, "access.chose", { ask: p.ask, session: p.session, choice: choice ?? null });
    });
    if (cardId === undefined) { this.#gone(key); throw new ContractError("busy", "no card can be shown here now"); }
    shown.cardId = cardId;
    if (this.#shown.get(key) === shown) shown.over = this.#o.holds?.(device, p.session);
  }

  /** The card that asks to unlock that environment's screen: a password typed on it goes there sealed, and there the screen is opened. */
  #unlock(p: z.infer<typeof UnlockParams>, device: string): void {
    const key = `${device} ${p.ask}`;
    if (this.#shown.has(key)) return;
    const who = this.#conversation(p.session);
    const on = this.#o.nameOf(device), cards = this.#o.unlockCards;
    if (on === undefined || cards === undefined) throw new ContractError("busy", "no card can be shown here yet");
    const shown: Shown = { device, ask: p.ask, session: p.session, ...(who.bot === undefined ? {} : { bot: who.bot }), id: "", name: on, unlock: true };
    this.#shown.set(key, shown);
    add(this.#asked, p.session, device);
    if (who.bot !== undefined) add(this.#asked, `bot:${who.bot}`, device);
    const question = { ask: p.ask, field: p.field, key: p.key, ...(isUnlockNote(p.note) ? { note: p.note } : {}), ...(p.always === undefined ? {} : { always: p.always }), ...(p.kept === undefined ? {} : { kept: p.kept }), ...(p.by === undefined ? {} : { by: p.by }) };
    const cardId = cards.show(unlockRequest(question, { session: p.session, ...who, named: this.#o.named?.(p.session) ?? who.agent ?? "it" }, on, on), {
      computer: on, question,
      enter: async (password) => {
        const sealed = "sealed" in password ? password.sealed : sealPassword(p.key, p.ask, password.typed);
        const r = UnlockEnterResult.parse(await this.#request(device, "access.unlock.enter", { ask: p.ask, session: p.session, sealed, keep: false }));
        return { ok: r.ok, ...(isUnlockNote(r.note) ? { note: r.note as UnlockNote } : {}) };
      },
    }, (how) => {
      if (this.#shown.get(key) !== shown) return;
      this.#gone(key);
      const yes = how === undefined ? null : how !== "no", said = this.#o.questionTurn?.(p.session)?.said;
      // Until the turn that uses it is over, that environment stays open; and a "Not now" holds there until a turn is over.
      if (yes !== null) add(this.#once, p.session, device);
      this.#send(device, "access.unlock.answer", { ask: p.ask, session: p.session, yes, ...(how === "always" ? { always: true } : {}), ...(said === undefined ? {} : { said }) }, (r) => {
        if (yes === true && !UnlockAnswerResult.parse(r).open) this.#o.tell(p.session, `The person wanted to unlock ${on}, but nothing there waits for it any more, so nothing was typed. If you still need its screen, try again and they are asked again.`);
      });
    });
    if (cardId === undefined) { this.#gone(key); throw new ContractError("busy", "no card can be shown here now"); }
    shown.cardId = cardId;
    if (this.#shown.get(key) === shown) shown.over = this.#o.holds?.(device, p.session);
  }

  /** The card about a question of macOS there: the button pressed on it is pressed there, and nothing here. */
  #question(p: z.infer<typeof QuestionParams>, device: string): void {
    const key = `${device} ${p.ask}`;
    if (this.#shown.has(key)) return;
    const who = this.#conversation(p.session);
    if (who.bot === undefined || this.#o.questionTurn?.(p.session) === undefined) throw new ContractError("refused", "only a bot's conversation shows such a card");
    const on = this.#o.nameOf(device), broker = this.#o.broker();
    if (on === undefined || broker === undefined) throw new ContractError("busy", "no card can be shown here yet");
    const shown: Shown = { device, ask: p.ask, session: p.session, bot: who.bot, id: "", name: on, question: true };
    this.#shown.set(key, shown);
    add(this.#asked, p.session, device);
    add(this.#asked, `bot:${who.bot}`, device);
    const { session: _session, ...card } = p;
    const cardId = broker.raiseHeld(questionRequest(card, { session: p.session, ...who, named: this.#o.named?.(p.session) ?? "The bot" }, on, on), (d) => {
      if (this.#shown.get(key) !== shown) return;
      this.#gone(key);
      const answer = questionAnswerOf(d, p.buttons.length), said = this.#o.questionTurn?.(p.session)?.said;
      this.#send(device, "access.question.answer", { ask: p.ask, session: p.session, answer: answer ?? null, ...(said === undefined ? {} : { said }) }, (r) => {
        if (answer !== undefined && !UnlockAnswerResult.parse(r).open) this.#o.tell(p.session, `The person answered the card about macOS's question on ${on}, but nothing there waits for it any more, so nothing was pressed. Look again; if it still stands in your way, ask again.`);
      });
    });
    if (cardId === undefined) { this.#gone(key); throw new ContractError("busy", "no card can be shown here now"); }
    shown.cardId = cardId;
  }

  /** A card is no longer up: the calls it held go on. */
  #gone(key: string): void {
    const shown = this.#shown.get(key);
    this.#shown.delete(key);
    shown?.over?.();
  }

  #unshow(key: string): void {
    const shown = this.#shown.get(key);
    if (shown?.offer !== true && shown?.unlock !== true && shown?.question !== true) return;
    this.#gone(key);
    if (shown.cardId !== undefined) this.#o.broker()?.withdrawHeld({ cardId: shown.cardId });
  }

  /** The person's answer goes to where the app is and is kept there; only then is the conversation told. */
  #answer(shown: Shown, choice: AccessChoice | undefined): void {
    const { device, ask, session } = shown;
    if (choice === "once") add(this.#once, session, device);
    void this.#send(device, "access.answer", { ask, session, choice: choice ?? null }, (r) => {
      const a = AnswerResult.parse(r);
      if (choice === undefined) return;
      const name = this.#named(shown);
      if (a.tell) this.#o.tell(session, lateAnswerText(name, choice !== "refuse", choice, shown.bot !== undefined));
      else if (!a.open) this.#o.tell(session, `The person's answer about ${name} couldn't be kept there, because MOSS restarted there in the meantime. If you still need it, try again and they are asked again.`);
    });
  }

  #close(p: z.infer<typeof CloseParams>, device: string): void {
    const key = `${device} ${p.ask}`;
    const shown = this.#shown.get(key);
    if (shown === undefined || shown.offer === true || shown.unlock === true || shown.question === true) return;
    this.#gone(key);
    if (shown.cardId !== undefined) this.#o.broker()?.withdrawHeld({ cardId: shown.cardId });
    if (p.tell && p.how !== "cancel") this.#o.tell(shown.session, lateAnswerText(this.#named(shown), p.how !== "refuse", p.how, shown.bot !== undefined));
  }

  #named(s: Shown): string {
    return `${toldName(s.id, s.name)} on ${this.#o.nameOf(s.device) ?? "that environment"}`;
  }

  /** A conversation's turn ended here. */
  turnEnded(session: string): void {
    for (const device of this.#once.get(session) ?? []) {
      void this.#send(device, "access.ended", { session, turn: true }, (r) => {
        if (EndedResult.parse(r).left !== true) this.#once.get(session)?.delete(device);
      });
    }
  }

  /** A conversation is over here: its cards go, and what it was allowed elsewhere ends. */
  sessionEnded(session: string): void {
    this.#drop((s) => s.session === session);
    for (const device of this.#asked.get(session) ?? []) void this.#send(device, "access.ended", { session });
    this.#asked.delete(session);
    this.#once.delete(session);
  }

  /** A bot was removed, archived or deleted here. */
  botGone(bot: string): void {
    this.#drop((s) => s.bot === bot);
    for (const device of this.#asked.get(`bot:${bot}`) ?? []) void this.#send(device, "access.ended", { bot });
    this.#asked.delete(`bot:${bot}`);
  }

  /** A bot or a session was deleted here (a bot archived or removed too): what it may always do on the environments that are up goes. One that is away asks
   *  once it is back. */
  goneForGood(who: { session: string } | { bot: string }): void {
    for (const v of this.#o.transport.links()) if (v.up && this.#o.mayCall(v.peer) && (this.#o.features(v.peer) ?? []).includes(LINK_FEATURE_SCREEN_UNLOCK)) void this.#send(v.peer, "access.ended", { ...who, gone: true });
  }

  /** Whether those of that environment who may unlock this one without a card are still there. An older MOSS, or one that can't say now, is believed. */
  async #stillThere(device: string): Promise<void> {
    for (const h of this.#o.always?.list() ?? []) {
      if (h.device !== device) continue;
      const session = h.holder.startsWith("session:") ? partsOfPeerSession(h.holder.slice(8))?.session : undefined;
      try {
        const r = StillResult.parse(await this.#request(device, "access.unlock.still", h.holder.startsWith("bot:") ? { bot: h.holder.slice(4) } : { session }));
        if (!r.still) this.#o.always!.gone(h.holder);
      } catch { /* asked again with the next link */ }
    }
  }

  #drop(which: (s: Shown) => boolean): void {
    for (const [key, s] of [...this.#shown]) {
      if (!which(s)) continue;
      this.#gone(key);
      if (s.cardId !== undefined) this.#o.broker()?.withdrawHeld({ cardId: s.cardId });
    }
  }

  // ---- the link

  async #request(device: string, method: string, params: unknown): Promise<unknown> {
    const link = await this.#o.transport.connect(device);
    return link.request(method, params, { priority: "control" });
  }

  /** Sends it now, or once that environment is reached again; what waits goes in the order it was said. */
  async #send(device: string, method: string, params: unknown, then?: (result: unknown) => void): Promise<void> {
    const one = async () => {
      const r = await this.#request(device, method, params);
      try { then?.(r); } catch (err) { this.#log(`${method}'s answer from ${device} wasn't understood`, err); }
    };
    let owed = this.#owed.get(device);
    if (owed === undefined) this.#owed.set(device, owed = []);
    owed.push(one);
    if (owed.length > OWED_MAX) owed.shift();
    await this.#flush(device);
  }

  readonly #flushing = new Set<string>();
  async #flush(device: string): Promise<void> {
    if (this.#flushing.has(device)) return;
    this.#flushing.add(device);
    try {
      for (let owed = this.#owed.get(device); owed !== undefined && owed.length > 0;) {
        const next = owed[0]!;
        try { await next(); } catch (err) {
          // Away: it waits for the link. Anything else that environment refused is not said again.
          if (!(err instanceof ContractError) || AWAY.has(err.code)) {
            if (this.#o.transport.links().some((l) => l.peer === device && l.up)) (setTimeout(() => void this.#flush(device), AGAIN_MS) as { unref?: () => void }).unref?.();
            return;
          }
          this.#log(`${device} refused what it was told`, err);
        }
        if (owed[0] === next) owed.shift();
      }
      this.#owed.delete(device);
    } finally {
      this.#flushing.delete(device);
    }
  }

  #log(what: string, err: unknown): void {
    this.#o.log?.(`[app access] ${what}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function add(map: Map<string, Set<string>>, key: string, device: string): void {
  let at = map.get(key);
  if (at === undefined) map.set(key, at = new Set());
  at.add(device);
}

/** The link's own codes for an environment that can't be reached now. */
const AWAY: ReadonlySet<string> = new Set(["offline", "computer_offline", "timeout", "closed", "busy"]);
