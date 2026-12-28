// The line in which plugins start by themselves. When MOSS starts, every plugin's tools are listed, the ones that run a service start it, and
// each model adapter says who it is: all of them wake a plugin, and all at once they filled a small computer, so its windows and the engine
// itself got no processor for seconds. Here each waits its turn, and only as many run at once as the computer has room for.
//
// Only a start nobody asked for waits. A call to a plugin (a press, a tool, a page of it) starts it at once in the plugin host, whatever
// stands here, and a turn that needs the tools brings the rest of their listings forward (`ask`). Everything in line starts: with nothing else
// running the first always goes, and one that takes long lets the next go after `HOLD_MS`. While something a person opened is starting (`first`)
// no other start begins, so what they wait for has the processors. While a live screen is watched here (`live`) one begins only when the processors have
// time to spare, and otherwise every `LIVE_EVERY_MS`: pictures and sound that wait are lost, a list of tools isn't.
//
// The order: what the window shows comes first (`expect`: the panels that stand open, then those in a list the person has opened), then the
// rank, and among those alike the ones the person opened last; the first few of these (`OPENED_FIRST`) go before every plugin that is only there for
// its tools, so the panel somebody works in every day is up when the window is. Being brought forward changes the order alone, never how many run at once.
import { cpus } from "node:os";

/** What wakes first: a service that is to run at once, something added just now, MOSS's own (all in one process), the ones with a process or a program
 *  of their own, and the model adapters (a provider works on this build's own adapter until its plugin has answered). */
export const START_RANK = { service: 0, added: 1, moss: 2, own: 3, adapter: 4 } as const;
export type StartRank = (typeof START_RANK)[keyof typeof START_RANK];

/** How many of the plugins opened last go right after the services and what was just added. */
export const OPENED_FIRST = 3;
/** A start keeps its place this long at most: one that waits for something itself doesn't keep the others out. */
export const HOLD_MS = 6_000;
/** From here on the processors are busy, whoever keeps them so: then one at a time. */
export const BUSY = 0.75;
/** How long the processors are watched before another starts beside one that runs: long enough to see what the last one took. */
export const WATCH_MS = 300;
/** While a live screen is watched and the processors stay busy, one start goes after this long all the same. */
export const LIVE_EVERY_MS = 10_000;
/** The most at once: half the processors, never more than four. */
export const roomOf = (processors: number): number => Math.max(1, Math.min(4, Math.floor(processors / 2)));

export interface StartLineOptions {
  processors?: number;
  /** All processors' busy and whole time since the computer started, in ms. */
  times?(): { busy: number; whole: number };
  now?(): number;
  after?(ms: number, fn: () => void): () => void;
  /** The place of a plugin among those the person opened last: 0 the last one; undefined, never opened. */
  openedLast?(pluginId: string): number | undefined;
}
interface Waiting { id: string; rank: number; plugin: string | undefined; at: number; go: () => void }

const systemTimes = (): { busy: number; whole: number } => {
  let busy = 0, whole = 0;
  for (const { times: t } of cpus()) { busy += t.user + t.nice + t.sys + t.irq; whole += t.user + t.nice + t.sys + t.irq + t.idle; }
  return { busy, whole };
};
const timer = (ms: number, fn: () => void): (() => void) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return () => clearTimeout(t); };

export class StartLine {
  readonly #room: number;
  readonly #times: () => { busy: number; whole: number };
  readonly #now: () => number;
  readonly #after: (ms: number, fn: () => void) => () => void;
  readonly #openedLast: (pluginId: string) => number | undefined;
  #waiting: Waiting[] = [];
  readonly #requests = new Set<(id: string) => boolean>();
  #arrived = 0;
  /** The plugins the window shows: their open panels, and those in a list it has opened. */
  #open: ReadonlySet<string> = new Set();
  #listed: ReadonlySet<string> = new Set();
  #running = 0;
  /** Starts a person waits for. */
  #pressed = 0;
  /** The processors' times when the last one started, and when that was. */
  #since: { at: number; busy: number; whole: number } | undefined;
  #look: (() => void) | undefined;
  #live = false;
  #liveSince: number | undefined;
  /** The processors' times when they were last looked at for a watched screen. */
  #seen: { at: number; busy: number; whole: number } | undefined;

  constructor(o: StartLineOptions = {}) {
    this.#room = roomOf(o.processors ?? cpus().length);
    this.#times = o.times ?? systemTimes;
    this.#now = o.now ?? (() => performance.now());
    this.#after = o.after ?? timer;
    this.#openedLast = o.openedLast ?? (() => undefined);
  }

  /** Those still in line, the next one first. */
  waiting(): string[] {
    return this.#waiting.map((w) => w.id);
  }

  /** Runs `start` when it is `id`'s turn; `plugin`: the plugin it wakes. */
  async run<T>(id: string, rank: StartRank, start: () => Promise<T>, plugin?: string): Promise<T> {
    await new Promise<void>((go) => {
      const item = { id, rank, plugin, at: this.#arrived++, go };
      this.#waiting.push(item);
      for (const wanted of this.#requests) if (wanted(id)) return this.#begin(item);
      this.#sort();
      this.#next();
    });
    let held = true;
    const leave = () => { if (held) { held = false; this.#running--; this.#next(); } };
    const stop = this.#after(HOLD_MS, leave);
    try {
      return await start();
    } finally {
      stop();
      leave();
    }
  }

  /** What the window shows now: the plugins whose panels stand open, and those in a list the person has opened. Kept for the ones that join the line later. */
  expect(shown: { open?: Iterable<string>; listed?: Iterable<string> }): void {
    if (shown.open !== undefined) this.#open = new Set(shown.open);
    if (shown.listed !== undefined) this.#listed = new Set(shown.listed);
    this.#sort();
  }

  #sort(): void {
    const key = (w: Waiting): number[] => {
      const p = w.plugin, last = (p === undefined ? undefined : this.#openedLast(p)) ?? Number.MAX_SAFE_INTEGER;
      const first = last < OPENED_FIRST && w.rank > START_RANK.added && w.rank < START_RANK.adapter;
      return [p === undefined ? 2 : this.#open.has(p) ? 0 : this.#listed.has(p) ? 1 : 2, first ? START_RANK.added + 0.5 : w.rank, last, w.at];
    };
    const keyed = this.#waiting.map((w) => ({ w, k: key(w) }));
    keyed.sort((a, b) => { for (let i = 0; i < 4; i++) if (a.k[i] !== b.k[i]) return a.k[i]! - b.k[i]!; return 0; });
    this.#waiting = keyed.map((x) => x.w);
  }

  /** Runs what a person waits for, at once; until it is done (or `HOLD_MS` have passed) nothing in line begins. */
  async first<T>(start: () => Promise<T>): Promise<T> {
    this.#pressed++;
    let held = true;
    const leave = () => { if (held) { held = false; this.#pressed--; this.#next(); } };
    const stop = this.#after(HOLD_MS, leave);
    try {
      return await start();
    } finally {
      stop();
      leave();
    }
  }

  /** Whether a live screen is watched here now: this computer's own by somebody, or another's in a window of this one. */
  live(on: boolean): void {
    if (this.#live === on) return;
    this.#live = on;
    this.#seen = undefined;
    this.#liveSince = on ? this.#now() : undefined;
    this.#next();
  }

  /** Somebody needs these now: each that `which` names starts at once, whatever runs. */
  ask(which: (id: string) => boolean = () => true): void {
    for (const w of this.#waiting.filter((x) => which(x.id))) this.#begin(w);
  }

  /** A request can precede the registry's first listings. Include those that
   *  join while the caller is still waiting, with the same accounting as ask. */
  askUntil(which: (id: string) => boolean, done: Promise<void>): void {
    const wanted = (id: string) => which(id);
    this.#requests.add(wanted);
    const end = () => { this.#requests.delete(wanted); };
    void done.then(end, end);
    this.ask(wanted);
  }

  #begin(w: Waiting): void {
    this.#waiting.splice(this.#waiting.indexOf(w), 1);
    this.#running++;
    this.#since = { at: this.#now(), ...this.#read() };
    // (A watched screen's next look counts from after this start, not from the calm before it.)
    this.#seen = undefined;
    w.go();
  }

  #read(): { busy: number; whole: number } {
    try { return this.#times(); } catch { return { busy: 0, whole: 0 }; }
  }

  /** Whether another may start beside those that run: nobody waits for a start of their own, there is a place, and since the last start the processors had time to spare. */
  #hasRoom(): boolean {
    if (this.#pressed > 0) return false;
    if (this.#live) return this.#running === 0 && this.#spare();
    if (this.#running === 0) return true;
    if (this.#running >= this.#room || this.#since === undefined || this.#now() - this.#since.at < WATCH_MS) return false;
    const t = this.#read(), whole = t.whole - this.#since.whole;
    return whole > 0 && (t.busy - this.#since.busy) / whole < BUSY;
  }

  /** For a watched screen: whether the processors had time to spare since the last look, or the last start is long ago. */
  #spare(): boolean {
    const now = this.#now(), t = this.#read(), last = this.#seen;
    if (last !== undefined && now - last.at < WATCH_MS) return false;
    this.#seen = { at: now, ...t };
    if (last !== undefined && t.whole > last.whole && (t.busy - last.busy) / (t.whole - last.whole) < BUSY) return true;
    // (From the last start, or from when the watching began.)
    return now - Math.max(this.#liveSince ?? 0, this.#since?.at ?? 0) >= LIVE_EVERY_MS;
  }

  #next(): void {
    this.#look?.();
    this.#look = undefined;
    while (this.#waiting.length > 0 && this.#hasRoom()) this.#begin(this.#waiting[0]!);
    // With a place free it is looked at again; with none, the next start to end does.
    if (this.#waiting.length > 0 && this.#pressed === 0 && this.#running < this.#room) this.#look = this.#after(WATCH_MS, () => { this.#look = undefined; this.#next(); });
  }
}
