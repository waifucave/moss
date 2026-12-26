// The talks (spec §5.4 `user.send`): the person speaks with one session aloud, and the plugin whose button they pressed sends it what it hears them say, as their
// messages. A press opens one and the engine keeps it: which session, which plugin, how long. It is one at a time, as there is one microphone, and it ends by a
// press, by the plugin, with the window it was opened in, when this computer sleeps, when the session or the plugin goes, and after `TALK_MAX_MS`.
//
// The microphone, the voice and the provider's key are this device's; the session may run on any of the person's environments. What they say goes there as a
// typed message of theirs does (`send`), and the answer is heard from the session's records here. That environment out of reach for `AWAY_MS`, the talk ends and says so.
//
// While one is open the window shows it, drawn by the app itself. Talks are behind the person's switch (`on`, `talks.enabled`), off until they turn it on.
import { randomUUID } from "node:crypto";
import { TALK_MAX_MS, type OpenTalk, type SessionView, type SpokenWords, type TalkEnded } from "@waifucave/moss-protocol";
import { awayError } from "../links/away";
import { ContractError, type Unsubscribe } from "../contracts/common";

export interface TalksDeps {
  /** The switch, read each time. */
  on(): boolean;
  /** This environment's name. */
  computer(): string;
  session(id: string): SessionView | undefined;
  /** The environment that runs that session now. */
  place(view: SessionView): string;
  /** Whether that other environment can be reached now. */
  reachable(computer: string): boolean;
  /** Whether it was one of the person's environments and isn't any more. */
  out?(computer: string): boolean;
  /** Whether that plugin runs and may send as the person (`user.send`). */
  mayTalk(plugin: string): boolean;
  /** Sends as the person. */
  send(session: string, input: { text: string; spoken: SpokenWords; clientMessageId: string; device?: string }): Promise<{ seq: number }>;
  log?(line: string): void;
  now?(): number;
  maxMs?: number;
  awayMs?: number;
}

/** Which environment runs that session: its own, or, for a bot, the one the bots run on now. */
export function placeOf(view: SessionView, side: { here: string; runsElsewhere(id: string): boolean; botsRunHere(): readonly string[]; botRunsOn(bot: string): string | undefined }): string {
  if (view.kind === "bot" && view.bot !== undefined) return side.botsRunHere().includes(view.bot) ? side.here : side.botRunsOn(view.bot) ?? view.computer;
  return side.runsElsewhere(view.id) ? view.computer : side.here;
}

/** An environment's link may be made anew within this time without ending the talk. */
const AWAY_MS = 8_000;

/** The most characters one spoken message has. */
export const SPOKEN_MAX = 20_000;
const CUT_MAX = 2_000;

/** `person`: a press. `replaced`: they opened another. */
type Why = "person" | "plugin" | "replaced" | "window" | "sleep" | "session" | "moved" | "time" | "off" | "away";
interface Kept { talk: OpenTalk; window: string; conn: number; device?: string; timer: ReturnType<typeof setTimeout> }

export class Talks {
  #open: Kept | undefined;
  /** The switch as the windows last heard of it. */
  #was: boolean;
  readonly #watchers = new Set<(talks: OpenTalk[], ended?: TalkEnded) => void>();
  #away: ReturnType<typeof setTimeout> | undefined;
  readonly #now: () => number;

  constructor(private readonly o: TalksDeps) {
    this.#now = o.now ?? Date.now;
    this.#was = o.on();
  }

  /** The person's press. `conn`: the app's connection it came over, with which it ends. */
  open(p: { session: string; environment?: string; plugin: string; window: string; conn: number; device?: string; phone?: true }): OpenTalk {
    if (!this.o.on()) throw new ContractError("refused", "Talking with a session aloud is switched off.");
    if (!this.o.mayTalk(p.plugin)) throw new ContractError("refused", `${p.plugin} may not send messages as you`);
    const view = this.o.session(p.session);
    if (view === undefined) throw new ContractError("not_found", p.environment === undefined || p.environment === this.o.computer() ? `no session ${p.session}` : `That session isn't listed here yet. Open it once, or talk with it on ${p.environment}.`);
    if (view.kind !== "bot" && view.kind !== "coding") throw new ContractError("refused", "You can talk with a bot, a chat or a coding session.");
    const environment = this.o.place(view);
    if (environment !== this.o.computer() && !this.o.reachable(environment)) throw awayError(environment, { out: this.o.out, there: "this session is there" });
    this.#over("replaced");
    const since = this.#now(), most = this.o.maxMs ?? TALK_MAX_MS;
    const talk: OpenTalk = { id: `talk_${randomUUID()}`, session: p.session, environment, plugin: p.plugin, since, until: since + most, ...(p.phone ? { phone: true as const } : {}) };
    const timer = setTimeout(() => this.#over("time"), most);
    timer.unref?.();
    this.o.log?.(`talks: ${talk.id} with ${talk.session} began (${talk.plugin})`);
    this.#open = { talk, window: p.window, conn: p.conn, ...(p.device !== undefined ? { device: p.device } : {}), timer };
    this.#told();
    return talk;
  }

  /** Whether one can be opened: the person's switch. */
  get on(): boolean { return this.o.on(); }
  mayUse(plugin: string): boolean { return this.o.on() && this.o.mayTalk(plugin); }

  list(plugin?: string): OpenTalk[] {
    this.#due();
    return this.#open === undefined || (plugin !== undefined && this.#open.talk.plugin !== plugin) ? [] : [this.#open.talk];
  }

  /** What the person said, from the talk's own plugin. */
  async say(plugin: string, id: string, words: { text: string; cut?: { heard?: string; unheard?: string }; through?: { asks: string; said?: string } }): Promise<{ seq: number }> {
    const { talk, device } = this.#mine(plugin, id);
    const text = words.text.trim();
    if (text === "") throw new ContractError("invalid", "a message needs text");
    if (text.length > SPOKEN_MAX) throw new ContractError("invalid", `a spoken message is at most ${SPOKEN_MAX} characters`);
    const { cut, through } = words;
    // Of a long answer the end of what was heard and the beginning of what wasn't.
    const last = (s: string): string => s.slice(-CUT_MAX).toWellFormed(), first = (s: string): string => s.slice(0, CUT_MAX).toWellFormed();
    const spoken: SpokenWords = {
      ...(cut === undefined ? {} : { cut: { ...(cut.heard !== undefined ? { heard: last(cut.heard) } : {}), ...(cut.unheard !== undefined ? { unheard: first(cut.unheard) } : {}) } }),
      ...(through === undefined ? {} : { through: { asks: first(through.asks), ...(through.said !== undefined ? { said: last(through.said) } : {}) } }),
    };
    return this.o.send(talk.session, { text, spoken, clientMessageId: `spoken-${randomUUID()}`, ...(device !== undefined ? { device } : {}) });
  }

  /** The plugin is done with it. */
  close(plugin: string, id: string): void {
    if (this.#open?.talk.id === id && this.#open.talk.plugin === plugin) this.#over("plugin");
  }

  /** The person ends it, or the app for them. */
  end(p: { id?: string; window?: string; sleep?: true }): void {
    const t = this.#open;
    if (t === undefined || (p.id !== undefined && t.talk.id !== p.id) || (p.window !== undefined && t.window !== p.window)) return;
    this.#over(p.sleep === true ? "sleep" : p.window !== undefined ? "window" : "person");
  }

  /** The app's connection closed: no window is left to show it. */
  dropped(conn: number): void { if (this.#open?.conn === conn) this.#over("window"); }

  sessionChanged(view: SessionView): void {
    const t = this.#open?.talk;
    if (t !== undefined && t.session === view.id && this.o.place(view) !== t.environment) this.#over("moved");
  }
  sessionRemoved(id: string): void { if (this.#open?.talk.session === id) this.#over("session"); }

  /** The way to that environment came up or went down. */
  linkChanged(computer: string): void {
    const t = this.#open?.talk;
    if (t === undefined || t.environment.toLowerCase() !== computer.toLowerCase()) return;
    clearTimeout(this.#away);
    this.#away = undefined;
    if (this.o.reachable(t.environment)) return;
    this.#away = setTimeout(() => { if (this.#open?.talk.id === t.id && !this.o.reachable(t.environment)) this.#over("away"); }, this.o.awayMs ?? AWAY_MS);
    this.#away.unref?.();
  }

  /** A plugin, or the switch, changed. */
  look(): void {
    const on = this.o.on(), turned = on !== this.#was;
    this.#was = on;
    const had = this.#open;
    if (this.#open !== undefined && (!this.o.on() || !this.o.mayTalk(this.#open.talk.plugin))) this.#over("off");
    if (turned && had === this.#open) this.#told();
  }

  /** Hears those that are open, each time one begins or ends. */
  watch(fn: (talks: OpenTalk[], ended?: TalkEnded) => void): Unsubscribe { this.#watchers.add(fn); return () => { this.#watchers.delete(fn); }; }

  dispose(): void { clearTimeout(this.#open?.timer); clearTimeout(this.#away); this.#open = undefined; this.#watchers.clear(); }

  #mine(plugin: string, id: string): Kept {
    this.look();
    this.#due();
    const view = this.#open === undefined ? undefined : this.o.session(this.#open.talk.session);
    if (view !== undefined) this.sessionChanged(view);
    const t = this.#open;
    if (t === undefined || t.talk.id !== id || t.talk.plugin !== plugin) throw new ContractError("closed", "This talk is over.");
    return t;
  }

  /** A timer stands still while the computer sleeps. */
  #due(): void { if (this.#open !== undefined && this.#now() >= this.#open.talk.until) this.#over("time"); }

  #over(why: Why): void {
    const t = this.#open;
    if (t === undefined) return;
    clearTimeout(t.timer);
    clearTimeout(this.#away);
    this.#open = undefined;
    this.o.log?.(`talks: ${t.talk.id} with ${t.talk.session} is over (${why})`);
    if (why === "replaced") return;
    const said = this.#said(why, t.talk);
    this.#told(said === undefined ? undefined : { id: t.talk.id, session: t.talk.session, why: said });
  }

  /** Why it ended, for the person; nothing where they did it themselves, or see it. */
  #said(why: Why, t: OpenTalk): string | undefined {
    if (why === "away") return `${t.environment} can't be reached any more, so the talk ended.`;
    if (why === "time") return `A talk lasts ${Math.round((t.until - t.since) / 60_000)} minutes at most.`;
    if (why !== "moved") return undefined;
    const view = this.o.session(t.session);
    return view === undefined ? "The session moved, so the talk ended." : `The session moved to ${this.o.place(view)}, so the talk ended.`;
  }

  #told(ended?: TalkEnded): void { for (const fn of [...this.#watchers]) fn(this.#open === undefined ? [] : [this.#open.talk], ended); }
}
