// The talks (spec §5.4 `user.send`): the person speaks with one session aloud, and the plugin whose button they pressed sends it what it hears them say, as their
// messages. A press opens one and the engine keeps it: which session, which plugin, how long. It is one at a time, as there is one microphone, and it ends by a
// press, by the plugin, with the window it was opened in, when this computer sleeps, when the session or the plugin goes, and after `TALK_MAX_MS`.
//
// While one is open the window shows it, drawn by the app itself. Talks are behind the person's switch (`on`, `talks.enabled`), off until they turn it on.
import { randomUUID } from "node:crypto";
import { TALK_MAX_MS, type OpenTalk, type SessionView, type SpokenWords } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";

export interface TalksDeps {
  /** The switch, read each time. */
  on(): boolean;
  /** This environment's name. */
  computer(): string;
  session(id: string): SessionView | undefined;
  /** Whether another environment runs that session (here is only a copy of it). */
  elsewhere(id: string): boolean;
  /** Whether that plugin runs and may send as the person (`user.send`). */
  mayTalk(plugin: string): boolean;
  /** Sends as the person. */
  send(session: string, input: { text: string; spoken: SpokenWords; clientMessageId: string; device?: string }): Promise<{ seq: number }>;
  log?(line: string): void;
  now?(): number;
  maxMs?: number;
}

/** Whether another environment runs that session: its own runner, or, for a bot, the one the bots run on now. */
export function runsElsewhere(view: SessionView | undefined, side: { runsElsewhere(id: string): boolean; botsRunHere(): readonly string[] }): boolean {
  if (view === undefined) return false;
  return side.runsElsewhere(view.id) || (view.kind === "bot" && view.bot !== undefined && !side.botsRunHere().includes(view.bot));
}

/** The most characters one spoken message has. */
export const SPOKEN_MAX = 20_000;
const CUT_MAX = 2_000;

/** `person`: a press. `replaced`: they opened another. */
type Why = "person" | "plugin" | "replaced" | "window" | "sleep" | "session" | "moved" | "time" | "off";
interface Kept { talk: OpenTalk; window: string; conn: number; device?: string; timer: ReturnType<typeof setTimeout> }

export class Talks {
  #open: Kept | undefined;
  /** The switch as the windows last heard of it. */
  #was: boolean;
  readonly #watchers = new Set<(talks: OpenTalk[]) => void>();
  readonly #now: () => number;

  constructor(private readonly o: TalksDeps) {
    this.#now = o.now ?? Date.now;
    this.#was = o.on();
  }

  /** The person's press. `conn`: the app's connection it came over, with which it ends. */
  open(p: { session: string; environment?: string; plugin: string; window: string; conn: number; device?: string }): OpenTalk {
    if (!this.o.on()) throw new ContractError("refused", "Talking with a session aloud is switched off.");
    if (!this.o.mayTalk(p.plugin)) throw new ContractError("refused", `${p.plugin} may not send messages as you`);
    const here = this.o.computer();
    const view = this.o.session(p.session);
    if ((p.environment !== undefined && p.environment !== here) || (view !== undefined && (view.computer !== here || this.o.elsewhere(p.session)))) {
      throw new ContractError("not_main", `This session runs on ${view?.computer ?? p.environment}. For now you can talk with it there only.`);
    }
    if (view === undefined) throw new ContractError("not_found", `no session ${p.session}`);
    if (view.kind !== "bot" && view.kind !== "coding") throw new ContractError("refused", "You can talk with a bot, a chat or a coding session.");
    this.#over("replaced");
    const since = this.#now(), most = this.o.maxMs ?? TALK_MAX_MS;
    const talk: OpenTalk = { id: `talk_${randomUUID()}`, session: p.session, environment: here, plugin: p.plugin, since, until: since + most };
    const timer = setTimeout(() => this.#over("time"), most);
    timer.unref?.();
    this.o.log?.(`talks: ${talk.id} with ${talk.session} began (${talk.plugin})`);
    this.#open = { talk, window: p.window, conn: p.conn, ...(p.device !== undefined ? { device: p.device } : {}), timer };
    this.#told();
    return talk;
  }

  /** Whether one can be opened: the person's switch. */
  get on(): boolean { return this.o.on(); }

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
    if (t === undefined || t.session !== view.id) return;
    if (view.computer !== t.environment || this.o.elsewhere(view.id)) this.#over("moved");
  }
  sessionRemoved(id: string): void { if (this.#open?.talk.session === id) this.#over("session"); }

  /** A plugin, or the switch, changed. */
  look(): void {
    const on = this.o.on(), turned = on !== this.#was;
    this.#was = on;
    const had = this.#open;
    if (this.#open !== undefined && (!this.o.on() || !this.o.mayTalk(this.#open.talk.plugin))) this.#over("off");
    if (turned && had === this.#open) this.#told();
  }

  /** Hears those that are open, each time one begins or ends. */
  watch(fn: (talks: OpenTalk[]) => void): Unsubscribe { this.#watchers.add(fn); return () => { this.#watchers.delete(fn); }; }

  dispose(): void { clearTimeout(this.#open?.timer); this.#open = undefined; this.#watchers.clear(); }

  #mine(plugin: string, id: string): Kept {
    this.look();
    this.#due();
    if (this.#open !== undefined && this.o.elsewhere(this.#open.talk.session)) this.#over("moved");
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
    this.#open = undefined;
    this.o.log?.(`talks: ${t.talk.id} with ${t.talk.session} is over (${why})`);
    if (why !== "replaced") this.#told();
  }

  #told(): void { for (const fn of [...this.#watchers]) fn(this.#open === undefined ? [] : [this.#open.talk]); }
}
