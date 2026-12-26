// The display on while a bot or an agent uses this environment's apps or screen (`moss-screen --awake`, native/screen): woken when it is off, held on
// through the call that needs it and a moment after, and let go then. The next act wakes it again, so work with long pauses doesn't keep it on.
//
// * One process of the screen helper while anyone needs the display, none otherwise. It is asked at every act, so a display that went off meanwhile is
//   woken before the act and never after it failed.
// * Only once the display is on is the helper's word about the lock taken. A locked screen is held on only for an act that works behind the lock (a picture
//   of an app needs the display): only the person can unlock it, and whoever waits for that hears it once they did.
// * A computer with no display to wake, or without the helper, is left as it is: what needs a display says so itself, as before.

/** What the helper says of the screen: it can be worked on, only the person can unlock it, or there is nothing to wake. */
export type DisplayState = "on" | "locked" | "none";

export interface DisplayHelper { look(): void; end(): void }
export interface DisplayHelperSays { line(line: string): void; gone(): void }

export interface DisplayOptions {
  /** Starts the helper, which looks once by itself; `undefined`: there is none here. */
  start(says: DisplayHelperSays): Promise<DisplayHelper | undefined>;
  /** The screen a conversation waited for (`waitFor`) is unlocked; `false`: nobody looks any more. */
  unlocked(session: string, really: boolean): void;
  log?(line: string): void;
  now?(): number;
  /** How long the display stays on after a call, while the turn goes on; and after the turn. */
  betweenMs?: number;
  afterMs?: number;
  /** How long the helper may take to answer. */
  answerMs?: number;
}

const BETWEEN_MS = 60_000;
const AFTER_MS = 5_000;
const ANSWER_MS = 15_000;
/** How long "there is nothing to wake" is believed: a computer without a display isn't made to look for one at every act. */
const NONE_MS = 30_000;

export class DisplayKeeper {
  readonly #o: DisplayOptions;
  /** The conversations that need the display now; the timer runs once their call is over. */
  readonly #using = new Map<string, ReturnType<typeof setTimeout> | undefined>();
  readonly #waiting = new Set<string>();
  readonly #answers: ((s: DisplayState) => void)[] = [];
  #helper: Promise<DisplayHelper | undefined> | undefined;
  #looking: Promise<DisplayState> | undefined;
  #noneAt = Number.NEGATIVE_INFINITY;

  constructor(o: DisplayOptions) { this.#o = o; }

  /** The conversation is about to use an app or the screen: the display is on when this resolves, where there is one, and stays on through its call.
   *  `behind`: a locked screen too, for an act that works there. */
  async need(session: string, behind = false): Promise<DisplayState> {
    clearTimeout(this.#using.get(session));
    this.#using.set(session, undefined);
    if (this.#now() - this.#noneAt < NONE_MS) return "none";
    const state = await (this.#looking ??= this.#look().finally(() => { this.#looking = undefined; }));
    if (state === "none") this.#noneAt = this.#now();
    if (state !== "on" && !(behind && state === "locked")) this.#letGo(session);
    return state;
  }

  /** Its call is over, its turn goes on; or its turn is over. */
  callOver(session: string): void { this.#in(session, this.#o.betweenMs ?? BETWEEN_MS); }
  ended(session: string): void { this.#in(session, this.#o.afterMs ?? AFTER_MS); }

  /** It hears once the screen is unlocked (`unlocked`), and nothing after `forget`. */
  waitFor(session: string): void { this.#waiting.add(session); }
  forget(session: string): void { if (this.#waiting.delete(session)) this.#rest(); }

  /** Ends the helper at once, whoever needs it; the next act starts one again. */
  stop(): void {
    const helper = this.#helper;
    if (helper === undefined) return;
    this.#gone();
    void helper.then((h) => h?.end());
  }

  close(): void {
    for (const t of this.#using.values()) clearTimeout(t);
    this.#using.clear();
    this.#waiting.clear();
    this.#rest();
  }

  #now(): number { return (this.#o.now ?? Date.now)(); }

  #in(session: string, ms: number): void {
    if (!this.#using.has(session)) return;
    clearTimeout(this.#using.get(session));
    const timer = setTimeout(() => this.#letGo(session), ms);
    (timer as { unref?: () => void }).unref?.();
    this.#using.set(session, timer);
  }

  #letGo(session: string): void {
    clearTimeout(this.#using.get(session));
    // (Whoever waits for the lock is about to be noted: `need` answers first.)
    if (this.#using.delete(session)) setTimeout(() => this.#rest(), 0);
  }

  #rest(): void {
    if (this.#using.size > 0 || this.#waiting.size > 0) return;
    const helper = this.#helper;
    this.#helper = undefined;
    void helper?.then((h) => h?.end());
  }

  async #look(): Promise<DisplayState> {
    const fresh = this.#helper === undefined;
    const says: DisplayHelperSays = { line: (l) => this.#said(l), gone: () => { if (this.#helper === mine) this.#gone(); } };
    const mine: Promise<DisplayHelper | undefined> = this.#helper ??= this.#o.start(says).catch((err: unknown) => {
      this.#o.log?.(`[display] the helper didn't start: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    });
    let answer!: (s: DisplayState) => void;
    const answered = new Promise<DisplayState>((r) => { answer = r; });
    this.#answers.push(answer);
    const helper = await mine;
    if (helper === undefined) { if (this.#helper === mine) this.#helper = undefined; this.#answer("none"); }
    else if (!fresh) helper.look();
    const late = setTimeout(() => {
      this.#o.log?.("[display] the helper didn't answer");
      helper?.end();
      this.#answer("none");
    }, this.#o.answerMs ?? ANSWER_MS);
    try { return await answered; } finally { clearTimeout(late); }
  }

  #answer(s: DisplayState): void { for (const a of this.#answers.splice(0)) a(s); }

  #said(line: string): void {
    let e: { ev?: unknown; awake?: unknown; locked?: unknown };
    try { e = JSON.parse(line) as typeof e; } catch { return; }
    if (e.ev === "screen") this.#answer(e.awake !== true ? "none" : e.locked === true ? "locked" : "on");
    else if (e.ev === "unlocked") this.#tell(true);
  }

  #gone(): void {
    this.#helper = undefined;
    this.#answer("none");
    this.#tell(false);
  }

  #tell(really: boolean): void {
    const sessions = [...this.#waiting];
    this.#waiting.clear();
    for (const s of sessions) this.#o.unlocked(s, really);
    this.#rest();
  }
}
