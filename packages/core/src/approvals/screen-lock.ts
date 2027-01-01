// A bot or an agent that needs an app or the screen here while the screen is locked. The person gets a card where the conversation is (unlock-card.ts), and on
// their yes MOSS Screen opens the screen with their password (screen/unlock.ts). An agent's call waits for the answer a while; a bot, and an agent whose wait
// is over, hears it later, once. Whoever unlocks it, the person themselves too, ends every such card.
//
// * One the person gave "Always allow" (unlock-always.ts) has the screen opened with the kept password and no card, a routine's own run too. One try: when it
//   doesn't open, the card shows and says why, and nobody's "Always allow" is tried again until the screen was open.
// * What was opened for an agent is locked again when the last one that used it is done: its turn is over, or it never came back to it.
// * A routine's run and a copy of a bot at a task have the card in the bot's own conversation, where the person looks: one for as long as the screen is locked,
//   however many runs need it, and it outlives them. A "Not now" holds for them, and for what the bot does by itself, until the person writes to the bot or the
//   screen was open once.
// * Where the screen can't be opened for them (Windows, Linux, no MOSS Screen, an environment that is older) the act is refused in one
//   plain line, as is every act after a "Not now" until the agent's next turn is over.
// * What macOS itself allows behind its lock goes on where the person leaves that switch on: an app they allowed is looked at (its window's picture, its
//   menus), a menu item pressed, an app opened. OpenSky marks those questions (`locked`); every other act waits for the unlocking.
// * While it is being opened no act goes through and no picture of the screen is sent to anybody (`blind`).
//
// A conversation of another environment shows its card and hears of it where it is (`AccessThere`, app-access-link.ts).
import { APP_ACCESS_OWN_BROWSER } from "@waifucave/moss-protocol";
import type { DisplayState } from "../screen/display";
import type { ScreenOpener, UnlockEnd, UnlockWith } from "../screen/unlock";
import { AGENT_WAIT_MS, type AccessAsker } from "./app-access";
import { whileCardWaits } from "./card-waits";
import type { QuestionAsker } from "./system-question";
import type { UnlockAlways } from "./unlock-always";
import { newAsk, unlockRequest, type UnlockAnswer, type UnlockCards, type UnlockNote, type UnlockQuestion } from "./unlock-card";

const STILL = "Files, commands and MOSS's built-in browser still work.";
/** What goes on behind the lock, where it does (`ScreenLockOptions.behind`). */
const BEHIND = "Until then you can still look at an app you may use (its window's picture and its menus), press an item in its menus and open an app; nothing inside a window can be read, clicked or typed in, so don't try again.";
const stillOf = (behind: boolean): string => (behind ? `${BEHIND} ${STILL}` : STILL);
/** What the act is refused with where nobody can be asked. `told`: the conversation hears later that the screen is unlocked. */
export const lockedLine = (computer: string, told: boolean, behind = false): string =>
  `${computer} is locked, and only the person can unlock it. Nothing was done${behind ? "" : ", and none of its apps can be used until then: don't try again"}, and never ask for their password. ${stillOf(behind)} ${
    told ? "Tell the person in one line that you wait for them to unlock it, then do something else or end the turn: a message tells you when it is unlocked." : "Tell the person in one line what you couldn't do."}`;
/** The card shows, and there is no answer yet. */
export const askedLine = (computer: string, behind = false, run = false): string =>
  `${computer} is locked. The person has a card that asks them to unlock it and hasn't answered yet. Nothing was done: go on with what you can do without its screen, or end ${run ? "with your result" : "the turn"}, and never ask for their password. ${stillOf(behind)} ${run ? "Your own conversation with them hears" : "A message tells you"} once it is unlocked, or that they didn't want to.`;
/** `by`: the routine or task that needed it, for the conversation that hears it in its place. */
export const unlockedLine = (computer: string, by?: string): string =>
  by === undefined ? `${computer} is unlocked. Look at it again and go on where you were.` : `${computer} is unlocked. “${by}” needed its screen: look at it again and do what is left of that, if anything is.`;
export const declinedLine = (computer: string, behind = false): string => `The person didn't unlock ${computer}. Go on without its screen, or tell them what you can't do. ${stillOf(behind)}`;

/** Whether a call's code names the screen itself: OpenSky looks at what is in front there before it asks about it, so the display is woken before the call. */
export const namesScreen = (code: unknown): boolean => typeof code === "string" && /\bcua\s*\??\.\s*screen\b/.test(code);

/** How a wait for the lock ended. */
export type LockWord = "unlocked" | "declined";

export interface ScreenLockOptions {
  display: { need(session: string): Promise<DisplayState>; waitFor(session: string): void; forget(session: string): void; ended(session: string): void };
  computer(): string;
  tell(session: string, text: string): void;
  /** The conversation waits for the person to unlock this environment, or no longer. */
  waits(session: string, computer: string | undefined): void;
  /** Whether what works behind the lock goes on here: the person's switch, and an OpenSky that can. */
  behind?(): boolean;
  /** What opens the screen here; left out where nothing can. */
  opener?: ScreenOpener;
  cards?: UnlockCards;
  /** More of who asks, read only where the screen is locked: a run's own conversation, and whose turn it is. Nothing for anybody but a bot. */
  turn?(who: AccessAsker): Promise<LockTurn | undefined>;
  /** When the person last wrote to the bot of that conversation here. */
  said?(session: string): number | undefined;
  /** Who needs no card. */
  always?: Pick<UnlockAlways, "has" | "give">;
  /** This environment's own public key, which a password typed elsewhere is sealed to, and what opens it. */
  key?(): Promise<{ key: string; open(ask: string, sealed: string): string | undefined }>;
  /** Who asks, by the name the person knows. */
  named?(who: AccessAsker): string;
  /** What the list of who may unlock it calls them: the bot, or the session at the top by its title. */
  called?(who: AccessAsker): string | undefined;
  /** No picture of the screen goes out, and no input comes in, while this is true. */
  blind?(on: boolean): void;
  log?(line: string): void;
  /** Tests: a shorter wait. */
  agentWaitMs?: number;
  againMs?: number;
}

export type LockTurn = Pick<QuestionAsker, "home" | "by" | "alone" | "said">;

interface Waiting {
  /** The conversation the card shows in: a run's is the bot's own. */
  who: AccessAsker;
  /** The runs that needed it: each hears it too, while it goes. */
  runs: Map<string, AccessAsker>;
  by?: string;
  said?: number;
  /** Somebody needed it in a turn of the person's. */
  asked?: true;
  /** The question whose card shows now. */
  ask?: string;
  question?: UnlockQuestion;
  /** The right password was typed on it. */
  typed?: true;
  cardId?: string;
  calls: Set<(word: LockWord | undefined) => void>;
  /** A call went on without the answer: the conversation hears it later. */
  tell: boolean;
}

/** How long an agent that was told may take to use the screen before it is locked again, and how soon after its turn it is. */
const USE_MS = 3 * 60_000;
const DONE_MS = 5_000;
/** Who watches with the display's helper for the screen being open again, through a try without a card, after one that didn't open it and after a "Not now" of a
 *  bot's: no conversation. */
const WATCH = "unlock:tried";
const noteOf = (end: Exclude<UnlockEnd, "unlocked" | "open">, kept: boolean): UnlockNote => (end === "none" ? "missing" : end === "wrong" && kept ? "changed" : end);

export class ScreenLock {
  readonly #o: ScreenLockOptions;
  readonly #waiting = new Map<string, Waiting>();
  /** The agents it was opened for; the timer runs until one uses it, and once its turn is over. */
  readonly #users = new Map<string, { used: boolean; far: boolean; bot?: string; timer?: ReturnType<typeof setTimeout> }>();
  /** Who was told "Not now": whether a turn of theirs ended since. */
  readonly #declined = new Set<string>();
  /** The same for what a bot does by itself, its routines' runs with it, by its conversation: when the person had last written to it. */
  readonly #declinedAlone = new Map<string, number | undefined>();
  #opening: Promise<void> | undefined;
  /** Being locked again: no act goes through until it is. */
  #locking: Promise<void> | undefined;
  /** Opened by the password, and not locked again yet. */
  #ours = false;
  /** The kept password didn't open it: not tried again without the person. */
  #tried = false;
  /** Conversations that need no card: their environment goes on saying when a turn of theirs is over. */
  readonly #byItself = new Set<string>();

  constructor(o: ScreenLockOptions) { this.#o = o; }

  /** The display is on for this act and the screen open when it resolves; else the line it is refused with. `works`: OpenSky says that it works behind the
   *  lock, so it only needs the display, which is woken for each such act and not held on. `held`:
   *  the call it belongs to took the lock as it was when it began, so once the person has unlocked it meanwhile it has to look anew. `about`: the app's id. The person's own browser through its extension needs no display. */
  async ready(about: string, who: AccessAsker, waitMs = this.#o.agentWaitMs ?? AGENT_WAIT_MS, works = false, held = false, again = false): Promise<string | undefined> {
    const until = performance.now() + waitMs;
    if (about === APP_ACCESS_OWN_BROWSER) return undefined;
    await this.#opening;
    await this.#locking;
    const behind = this.#o.behind?.() === true;
    const state = await this.#o.display.need(who.session);
    // ("none": nobody could look.)
    if (state === "on") this.#wasOpen();
    if (state !== "locked") { this.#uses(who); return undefined; }
    // Locked again meanwhile, by the person or by macOS.
    this.#letGo();
    if (works && behind) return undefined;
    const on = this.#o.computer();
    const turn = who.bot === undefined ? undefined : await this.#o.turn?.(who), at = turn?.home ?? who, run = turn?.home !== undefined;
    const refused = (): boolean => this.#declined.has(at.session) || (turn?.alone === true && this.#declinedAlone.has(at.session) && this.#declinedAlone.get(at.session) === turn.said);
    if (refused()) return declinedLine(on, behind);
    const alone = again ? undefined : await this.#alone(who);
    if (alone === true) return held ? unlockedLine(on) : this.ready(about, who, until - performance.now(), works, held, true);
    const heard = (who.quiet !== true || run) && (at.there === undefined || at.there.lock !== undefined);
    if (!heard) return lockedLine(on, false, behind);
    const w = this.#wait(at);
    if (run) { w.runs.set(who.session, who); w.tell = true; }
    // (The bot's own conversation needs it as well: then it isn't for the routine alone.)
    if (turn?.by === undefined) delete w.by;
    else if (w.ask === undefined && w.cardId === undefined) w.by = turn.by;
    if (turn?.said !== undefined) w.said = turn.said;
    if (turn?.alone !== true) w.asked = true;
    if (w.cardId === undefined && w.ask === undefined && !(await this.#ask(w, alone))) return lockedLine(on, true, behind);
    // (An environment whose MOSS restarted has its card back.)
    else if (w.question !== undefined && at.there !== undefined) await at.there.unlock?.(w.question).catch(() => {});
    // Answered, or unlocked, while the card was being shown.
    if (this.#waiting.get(at.session) !== w) return refused() ? declinedLine(on, behind) : held ? unlockedLine(on) : this.ready(about, who, until - performance.now(), works);
    if (!who.waits) { w.tell = true; return askedLine(on, behind, run); }
    const word = await this.#answer(w, Math.max(0, until - performance.now()));
    return word === undefined ? askedLine(on, behind) : word === "declined" ? declinedLine(on, behind) : held ? unlockedLine(on) : this.ready(about, who, until - performance.now(), works);
  }

  /** Whether the display is on and the screen open, for a call that was let through already: nobody is asked, and nothing waits. */
  async open(session: string): Promise<boolean> {
    await this.#opening;
    await this.#locking;
    return await this.#o.display.need(session) !== "locked";
  }

  /** The screen is open: whoever opened it, no card asks any more. `really` false: nobody looks any more. */
  unlocked(session: string, really: boolean): void {
    if (really) this.#wasOpen();
    // (Being opened now: said once that is over.)
    if (this.#opening !== undefined) return;
    this.#over(session, really ? "unlocked" : undefined);
  }

  /** The person's answer on a card another environment showed; false when the question is over. */
  answered(session: string, ask: string, how: UnlockAnswer | undefined, said?: number): boolean {
    const w = this.#waiting.get(session);
    if (w === undefined || w.ask !== ask) return false;
    this.#heard(w, how, said);
    return true;
  }

  /** A password typed on a card another environment showed, sealed to this one. */
  async entered(session: string, ask: string, sealed: string): Promise<{ ok: boolean; note?: UnlockNote }> {
    const w = this.#waiting.get(session);
    if (w === undefined || w.ask !== ask) return { ok: false, note: "missing" };
    return this.#enter(w, { sealed });
  }

  /** The agent's turn is over. True while the screen was opened for it and it hasn't used it yet: its next turn's end is wanted too. */
  turnEnded(session: string): boolean {
    for (const w of this.#waiting.values()) w.runs.delete(session);
    const u = this.#users.get(session);
    if (u === undefined) { this.#declined.delete(session); return false; }
    if (!u.used) return true;
    this.#leaves(session, this.#o.againMs ?? DONE_MS);
    return false;
  }

  /** Whether its environment is to say when each turn of it is over, as no card says that it was opened. */
  opensByItself(session: string): boolean { return this.#byItself.has(session); }

  sessionEnded(session: string): void {
    this.#byItself.delete(session);
    this.#declined.delete(session);
    this.#declinedAlone.delete(session);
    for (const w of this.#waiting.values()) w.runs.delete(session);
    if (this.#waiting.has(session)) { this.#over(session, undefined); this.#o.display.forget(session); }
    if (this.#users.has(session)) this.#leaves(session, 0);
  }
  botGone(bot: string): void {
    for (const w of [...this.#waiting.values()]) if (w.who.bot === bot) this.sessionEnded(w.who.session);
    for (const [session, u] of [...this.#users]) if (u.bot === bot) this.#leaves(session, 0);
  }

  /** The agent's call is over. True while the screen was opened for it: the display stays on through its turn then, or it would lock itself. */
  callOver(session: string): boolean {
    const u = this.#users.get(session);
    // (The end of another environment's turn may never be heard here.)
    if (u?.far === true && u.used) this.#leaves(session, USE_MS);
    return u !== undefined;
  }

  // ---- the question

  #wait(who: AccessAsker): Waiting {
    this.#o.display.waitFor(who.session);
    let w = this.#waiting.get(who.session);
    if (w === undefined) {
      w = { who, runs: new Map(), calls: new Set(), tell: false };
      this.#waiting.set(who.session, w);
      if (who.there === undefined) this.#o.waits(who.session, this.#o.computer());
      else who.there.lock!(true);
    }
    return w;
  }

  /** Shows the card; false where there is none to show, and the conversation only waits for the person to unlock it themselves. */
  async #ask(w: Waiting, note?: UnlockNote): Promise<boolean> {
    const { opener, cards, key } = this.#o, { there, session } = w.who;
    if (opener === undefined || cards === undefined || key === undefined || (there !== undefined && there.unlock === undefined)) { w.tell = true; return false; }
    const ask = w.ask = newAsk();
    const [kept, mine] = await Promise.all([opener.kept(), key()]).catch(() => [undefined, undefined] as const);
    if (this.#waiting.get(session) !== w || w.ask !== ask) return true;
    if (kept === undefined || mine === undefined) { delete w.ask; w.tell = true; return false; }
    const question: UnlockQuestion = { ask, field: true, key: mine.key, ...(note === undefined ? {} : { note }), ...(this.#o.always === undefined ? {} : { always: true }), ...(kept ? { kept: true } : {}), ...(w.by === undefined ? {} : { by: w.by }) };
    w.question = question;
    if (there !== undefined) {
      const shown = await there.unlock!(question).then(() => true, () => false);
      if (!shown && this.#waiting.get(session) === w && w.ask === ask) { delete w.ask; w.tell = true; return false; }
      return true;
    }
    const on = this.#o.computer();
    const { bot, agent, waits } = w.who;
    const cardId = cards.show(
      unlockRequest(question, { session, ...(bot === undefined ? {} : { bot }), ...(agent === undefined ? {} : { agent }), waits, named: this.#o.named?.(w.who) ?? agent ?? "it" }, on, on),
      { computer: on, question, enter: (password) => this.#enter(w, password) },
      (how) => { if (this.#waiting.get(session) === w && w.ask === ask) this.#heard(w, how); },
    );
    if (cardId === undefined) { delete w.ask; w.tell = true; return false; }
    w.cardId = cardId;
    return true;
  }

  #answer(w: Waiting, waitMs: number): Promise<LockWord | undefined> {
    return whileCardWaits(() => new Promise((resolve) => {
      const done = (word: LockWord | undefined): void => { clearTimeout(timer); w.calls.delete(done); if (word === undefined) w.tell = true; resolve(word); };
      const timer = setTimeout(() => done(undefined), waitMs);
      (timer as { unref?: () => void }).unref?.();
      w.calls.add(done);
    }));
  }

  async #enter(w: Waiting, password: { typed: string } | { sealed: string }): Promise<{ ok: boolean; note?: UnlockNote }> {
    const plain = "typed" in password ? password.typed : (await this.#o.key!()).open(w.ask ?? "", password.sealed);
    if (plain === undefined || !(await this.#o.opener!.enter(plain))) return { ok: false, note: "wrong" };
    w.typed = true;
    return { ok: true };
  }

  #heard(w: Waiting, how: UnlockAnswer | undefined, said?: number): void {
    const typed = w.typed === true;
    delete w.ask;
    delete w.question;
    delete w.cardId;
    delete w.typed;
    if (how === "once" || how === "always") { this.#start(w, how, typed); return; }
    // The card ended without an answer (the engine is stopping, its conversation is gone): the person can still unlock it themselves.
    if (how === undefined) { w.tell = true; for (const c of [...w.calls]) c(undefined); return; }
    if (w.who.bot === undefined || w.asked === true) this.#declined.add(w.who.session);
    if (w.who.bot !== undefined) {
      this.#declinedAlone.set(w.who.session, said ?? (w.who.there === undefined ? this.#o.said?.(w.who.session) : undefined) ?? w.said);
      // Until the screen was open once: somebody looks for that.
      this.#o.display.waitFor(WATCH);
    }
    this.#over(w.who.session, "declined");
    this.#o.display.forget(w.who.session);
  }

  /** One after the other. An answer that comes while it is being opened for somebody else counts after that: it may still be closed, and "Always allow" is kept. */
  #start(w: Waiting, how: "once" | "always", typed: boolean): void {
    if (this.#opening !== undefined) { void this.#opening.then(() => { if (how === "always" ? this.#isHere(w) : this.#waiting.get(w.who.session) === w) this.#start(w, how, typed); }); return; }
    this.#opening = this.#open(w, how, typed).finally(() => { this.#opening = undefined; });
  }
  /** Its conversation still waits, or the screen was opened for it. */
  #isHere(w: Waiting): boolean { return this.#waiting.get(w.who.session) === w || this.#users.has(w.who.session); }

  /** On the person's answer: once, with what they typed on that card and nothing else; always, with that or, where none was typed, with the kept one. */
  async #open(w: Waiting, how: "once" | "always", typed: boolean): Promise<void> {
    const end = how === "once" && !typed ? "none" : await this.#run(how === "once" ? "typed" : typed ? "typed-and-keep" : "kept");
    // It counts once the password is kept: without one there is nothing to open it with.
    if (how === "always" && end !== "wrong" && end !== "none" && (await this.#o.opener!.kept().catch(() => undefined)) === true && this.#isHere(w)) {
      this.#o.always?.give(w.who, w.who.named ?? this.#o.called?.(w.who) ?? this.#o.named?.(w.who) ?? w.who.agent ?? "");
      this.#byItself.add(w.who.session);
    }
    if (end === "unlocked" || end === "open") { this.#opened(end); return; }
    if (this.#waiting.get(w.who.session) === w) void this.#ask(w, noteOf(end, how === "always" && !typed));
  }

  /** For one the person gave "Always allow": true once the screen is open; else what its card says, or nothing. */
  async #alone(who: AccessAsker): Promise<true | UnlockNote | undefined> {
    const { opener, always } = this.#o;
    if (opener === undefined || always?.has(who) !== true || this.#tried) return undefined;
    // Noted before anything is waited for: the helper rests at once where nobody needs it, and nobody would hear the person unlock it themselves.
    this.#o.display.waitFor(WATCH);
    if (this.#opening !== undefined) { await this.#opening; return true; }
    let after: true | UnlockNote | undefined;
    this.#opening = (async () => {
      if (await opener.kept() !== true) return;
      const end = await this.#run("kept");
      if (end !== "unlocked" && end !== "open") { after = noteOf(end, true); return; }
      after = true;
      this.#opened(end, who);
    })().catch(() => {}).finally(() => { this.#opening = undefined; });
    await this.#opening;
    return after;
  }

  /** One try, with no picture of the screen going out meanwhile. */
  async #run(how: UnlockWith): Promise<UnlockEnd> {
    this.#o.blind?.(true);
    let end: UnlockEnd;
    try { end = await this.#o.opener!.unlock(how); } catch { end = "unexpected"; } finally { this.#o.blind?.(false); }
    if (end === "unlocked" || end === "open") this.#tried = false;
    // (A typed one that wasn't right, or is no longer held, says nothing of the kept one.)
    else if (how === "kept" || (end !== "wrong" && end !== "none")) { this.#tried = true; this.#o.display.waitFor(WATCH); }
    return end;
  }
  #wasOpen(): void {
    this.#tried = false;
    this.#declinedAlone.clear();
    this.#o.display.forget(WATCH);
  }

  /** It is open: everyone who waited goes on, and `who` needed no card. */
  #opened(end: "unlocked" | "open", who?: AccessAsker): void {
    this.#ours ||= end === "unlocked";
    if (who !== undefined) { this.#byItself.add(who.session); if (this.#ours) this.#comes(who); void this.#o.display.need(who.session); }
    for (const [session, one] of [...this.#waiting]) {
      if (this.#ours) for (const who of [one.who, ...one.runs.values()]) this.#comes(who);
      // On until it uses it, so the display doesn't sleep and lock it before that.
      if (one.calls.size === 0) void this.#o.display.need(session);
      this.#over(session, "unlocked");
      this.#o.display.forget(session);
    }
    // Whoever it was for is gone meanwhile.
    this.#lockAgain();
  }

  /** The question is over: its card goes, its calls go on, and a conversation that went on without the answer hears it. */
  #over(session: string, word: LockWord | undefined): void {
    const w = this.#waiting.get(session);
    if (w === undefined) return;
    this.#waiting.delete(session);
    if (w.cardId !== undefined) this.#o.cards?.withdraw(w.cardId);
    if (w.ask !== undefined && w.who.there !== undefined) w.who.there.unlockGone?.(w.ask);
    const tell = w.tell ? word : undefined;
    for (const c of [...w.calls]) c(word);
    const say = (to: AccessAsker, by?: string): void => {
      if (to.there !== undefined) { if (to === w.who || tell !== undefined) to.there.lock!(false, tell, tell === "unlocked" ? by : undefined); return; }
      if (to === w.who) this.#o.waits(session, undefined);
      if (tell !== undefined) this.#o.tell(to.session, tell === "unlocked" ? unlockedLine(this.#o.computer(), by) : declinedLine(this.#o.computer()));
    };
    say(w.who, w.by);
    for (const r of w.runs.values()) say(r);
  }

  // ---- locked again after

  #comes({ session, there, bot }: AccessAsker): void {
    clearTimeout(this.#users.get(session)?.timer);
    this.#users.set(session, { used: false, far: there !== undefined, ...(bot === undefined ? {} : { bot }) });
    this.#leaves(session, USE_MS);
  }
  #uses({ session, there, bot }: AccessAsker): void {
    const u = this.#users.get(session);
    if (u === undefined && !this.#ours) return;
    clearTimeout(u?.timer);
    this.#users.set(session, { used: true, far: there !== undefined, ...(bot === undefined ? {} : { bot }) });
  }
  #leaves(session: string, ms: number): void {
    const u = this.#users.get(session)!;
    clearTimeout(u.timer);
    u.timer = setTimeout(() => {
      this.#users.delete(session);
      this.#o.display.ended(session);
      this.#lockAgain();
    }, ms);
    (u.timer as { unref?: () => void }).unref?.();
  }
  /** Once nobody uses what was opened. */
  #lockAgain(): void {
    if (this.#users.size > 0 || !this.#ours) return;
    this.#ours = false;
    this.#locking = this.#o.opener!.lock().catch(() => this.#o.log?.("[unlock] it couldn't be locked again")).finally(() => { this.#locking = undefined; });
  }
  #letGo(): void {
    if (!this.#ours) return;
    this.#ours = false;
    for (const u of this.#users.values()) clearTimeout(u.timer);
    this.#users.clear();
    // (Locked already: MOSS Screen does nothing more than let go of it.)
    void this.#o.opener!.lock().catch(() => {});
  }
}
