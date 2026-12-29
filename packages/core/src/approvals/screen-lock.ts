// A bot or an agent that needs an app or the screen here while the screen is locked. The person gets a card where the conversation is (unlock-card.ts), and on
// their yes MOSS Screen opens the screen with their password (screen/unlock.ts). An agent's call waits for the answer a while; a bot, and an agent whose wait
// is over, hears it later, once. Whoever unlocks it, the person themselves too, ends every such card.
//
// * What was opened for an agent is locked again when the last one that used it is done: its turn is over, or it never came back to it.
// * Where the screen can't be opened for them (Windows, Linux, no MOSS Screen, a routine's own run, an environment that is older) the act is refused in one
//   plain line, as is every act after a "Not now" until the agent's next turn is over.
// * What macOS itself allows behind its lock goes on where the person leaves that switch on: an app they allowed is looked at (its window's picture, its
//   menus), a menu item pressed, an app opened. OpenSky marks those questions (`locked`); every other act waits for the unlocking.
// * While it is being opened no act goes through and no picture of the screen is sent to anybody (`blind`).
//
// A conversation of another environment shows its card and hears of it where it is (`AccessThere`, app-access-link.ts).
import { APP_ACCESS_OWN_BROWSER } from "@waifucave/moss-protocol";
import type { DisplayState } from "../screen/display";
import type { ScreenOpener } from "../screen/unlock";
import { AGENT_WAIT_MS, type AccessAsker } from "./app-access";
import { whileCardWaits } from "./card-waits";
import { newAsk, unlockRequest, type UnlockCards, type UnlockNote, type UnlockQuestion } from "./unlock-card";

const STILL = "Files, commands and MOSS's built-in browser still work.";
/** What goes on behind the lock, where it does (`ScreenLockOptions.behind`). */
const BEHIND = "Until then you can still look at an app you may use (its window's picture and its menus), press an item in its menus and open an app; nothing inside a window can be read, clicked or typed in, so don't try again.";
const stillOf = (behind: boolean): string => (behind ? `${BEHIND} ${STILL}` : STILL);
/** What the act is refused with where nobody can be asked. `told`: the conversation hears later that the screen is unlocked. */
export const lockedLine = (computer: string, told: boolean, behind = false): string =>
  `${computer} is locked, and only the person can unlock it. Nothing was done${behind ? "" : ", and none of its apps can be used until then: don't try again"}, and never ask for their password. ${stillOf(behind)} ${
    told ? "Tell the person in one line that you wait for them to unlock it, then do something else or end the turn: a message tells you when it is unlocked." : "Tell the person in one line what you couldn't do."}`;
/** The card shows, and there is no answer yet. */
export const askedLine = (computer: string, behind = false): string =>
  `${computer} is locked. The person has a card that asks them to unlock it and hasn't answered yet. Nothing was done: go on with what you can do without its screen, or end the turn, and never ask for their password. ${stillOf(behind)} A message tells you once it is unlocked, or that they didn't want to.`;
export const unlockedLine = (computer: string): string => `${computer} is unlocked. Look at it again and go on where you were.`;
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
  /** This environment's own public key, which a password typed elsewhere is sealed to, and what opens it. */
  key?(): Promise<{ key: string; open(ask: string, sealed: string): string | undefined }>;
  /** Who asks, by the name the person knows. */
  named?(who: AccessAsker): string;
  /** No picture of the screen goes out, and no input comes in, while this is true. */
  blind?(on: boolean): void;
  log?(line: string): void;
  /** Tests: a shorter wait. */
  agentWaitMs?: number;
  againMs?: number;
}

interface Waiting {
  who: AccessAsker;
  /** The question whose card shows now. */
  ask?: string;
  question?: UnlockQuestion;
  cardId?: string;
  calls: Set<(word: LockWord | undefined) => void>;
  /** A call went on without the answer: the conversation hears it later. */
  tell: boolean;
}

/** How long an agent that was told may take to use the screen before it is locked again, and how soon after its turn it is. */
const USE_MS = 3 * 60_000;
const DONE_MS = 5_000;

export class ScreenLock {
  readonly #o: ScreenLockOptions;
  readonly #waiting = new Map<string, Waiting>();
  /** The agents it was opened for; the timer runs until one uses it, and once its turn is over. */
  readonly #users = new Map<string, { used: boolean; far: boolean; bot?: string; timer?: ReturnType<typeof setTimeout> }>();
  /** Who was told "Not now": whether a turn of theirs ended since. */
  readonly #declined = new Set<string>();
  #opening: Promise<void> | undefined;
  /** Being locked again: no act goes through until it is. */
  #locking: Promise<void> | undefined;
  /** Opened by the password, and not locked again yet. */
  #ours = false;

  constructor(o: ScreenLockOptions) { this.#o = o; }

  /** The display is on for this act and the screen open when it resolves; else the line it is refused with. `works`: OpenSky says that it works behind the
   *  lock, so it only needs the display, which is woken for each such act and not held on. `held`:
   *  the call it belongs to took the lock as it was when it began, so once the person has unlocked it meanwhile it has to look anew. `about`: the app's id. The person's own browser through its extension needs no display. */
  async ready(about: string, who: AccessAsker, waitMs = this.#o.agentWaitMs ?? AGENT_WAIT_MS, works = false, held = false): Promise<string | undefined> {
    const until = performance.now() + waitMs;
    if (about === APP_ACCESS_OWN_BROWSER) return undefined;
    await this.#opening;
    await this.#locking;
    const behind = this.#o.behind?.() === true;
    if (await this.#o.display.need(who.session) !== "locked") { this.#uses(who); return undefined; }
    // Locked again meanwhile, by the person or by macOS.
    this.#letGo();
    if (works && behind) return undefined;
    const on = this.#o.computer();
    if (this.#declined.has(who.session)) return declinedLine(on, behind);
    const heard = who.quiet !== true && (who.there === undefined || who.there.lock !== undefined);
    if (!heard) return lockedLine(on, false, behind);
    const w = this.#wait(who);
    if (w.cardId === undefined && w.ask === undefined && !(await this.#ask(w))) return lockedLine(on, true, behind);
    // (An environment whose MOSS restarted has its card back.)
    else if (w.question !== undefined && who.there !== undefined) await who.there.unlock?.(w.question).catch(() => {});
    // Answered, or unlocked, while the card was being shown.
    if (this.#waiting.get(who.session) !== w) return this.#declined.has(who.session) ? declinedLine(on, behind) : held ? unlockedLine(on) : this.ready(about, who, until - performance.now(), works);
    if (!who.waits) { w.tell = true; return askedLine(on, behind); }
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
    // (Being opened now: said once that is over.)
    if (this.#opening !== undefined) return;
    this.#over(session, really ? "unlocked" : undefined);
  }

  /** The person's answer on a card another environment showed; false when the question is over. */
  answered(session: string, ask: string, yes: boolean | undefined): boolean {
    const w = this.#waiting.get(session);
    if (w === undefined || w.ask !== ask) return false;
    this.#heard(w, yes);
    return true;
  }

  /** A password typed on a card another environment showed, sealed to this one. */
  async entered(session: string, ask: string, sealed: string, keep: boolean): Promise<{ ok: boolean; note?: UnlockNote }> {
    const w = this.#waiting.get(session);
    if (w === undefined || w.ask !== ask) return { ok: false, note: "missing" };
    return this.#enter(ask, { sealed }, keep);
  }

  /** The agent's turn is over. True while the screen was opened for it and it hasn't used it yet: its next turn's end is wanted too. */
  turnEnded(session: string): boolean {
    const u = this.#users.get(session);
    if (u === undefined) { this.#declined.delete(session); return false; }
    if (!u.used) return true;
    this.#leaves(session, this.#o.againMs ?? DONE_MS);
    return false;
  }

  sessionEnded(session: string): void {
    this.#declined.delete(session);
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
      w = { who, calls: new Set(), tell: false };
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
    const question: UnlockQuestion = { ask, field: !kept, key: mine.key, ...(note === undefined ? {} : { note }) };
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
      { computer: on, question, enter: (password, keep) => this.#enter(ask, password, keep) },
      (yes) => { if (this.#waiting.get(session) === w && w.ask === ask) this.#heard(w, yes); },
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

  async #enter(ask: string, password: { typed: string } | { sealed: string }, keep: boolean): Promise<{ ok: boolean; note?: UnlockNote }> {
    const plain = "typed" in password ? password.typed : (await this.#o.key!()).open(ask, password.sealed);
    if (plain === undefined || !(await this.#o.opener!.enter(plain, keep))) return { ok: false, note: "wrong" };
    return { ok: true };
  }

  #heard(w: Waiting, yes: boolean | undefined): void {
    delete w.ask;
    delete w.question;
    delete w.cardId;
    if (yes === true) { this.#opening ??= this.#open(w).finally(() => { this.#opening = undefined; }); return; }
    // The card ended without an answer (the engine is stopping, its conversation is gone): the person can still unlock it themselves.
    if (yes === undefined) { w.tell = true; for (const c of [...w.calls]) c(undefined); return; }
    this.#declined.add(w.who.session);
    this.#over(w.who.session, "declined");
    this.#o.display.forget(w.who.session);
  }

  async #open(w: Waiting): Promise<void> {
    this.#o.blind?.(true);
    let end;
    try { end = await this.#o.opener!.unlock(); } catch { end = "unexpected" as const; } finally { this.#o.blind?.(false); }
    if (end === "unlocked" || end === "open") {
      this.#ours ||= end === "unlocked";
      for (const [session, one] of [...this.#waiting]) {
        if (this.#ours) this.#comes(one.who);
        // On until it uses it, so the display doesn't sleep and lock it before that.
        if (one.calls.size === 0) void this.#o.display.need(session);
        this.#over(session, "unlocked");
        this.#o.display.forget(session);
      }
      // Whoever it was for is gone meanwhile.
      this.#lockAgain();
      return;
    }
    if (this.#waiting.get(w.who.session) === w) void this.#ask(w, end === "none" ? "missing" : end);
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
    if (w.who.there !== undefined) { w.who.there.lock!(false, tell); return; }
    this.#o.waits(session, undefined);
    if (tell !== undefined) this.#o.tell(session, (tell === "unlocked" ? unlockedLine : declinedLine)(this.#o.computer()));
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
