// One of the person's environments holds the connection to Slack for all of them. Slack gives each message to only ONE of an app's connections, so with one in each
// environment every routine would hear a part. So the environments that wait for Slack tell each other what their routines wait for (`elsewhere` of the plugin API,
// over the links they have already); one holds the connection, and tells the others where something came that is for them.
//
// * **Only where, never what:** the channel and the time. Each environment reads the message itself, with the person's own sign-in there (`source.ts`), and what it told
//   already isn't told again, whichever way it hears of it.
// * **Nobody is waited for.** Without a link to the one that holds it, an environment opens its own. When they find each other again one stays, the one that was there
//   first, and each hands the other what came meanwhile for it.
// * **Only for the same Slack app** (its App id): another workspace's messages are nobody else's.
import { DEAF_MS, type LineState, type Notice, type SlackLine } from "./line";
import { meantFor, type SlackFields, type Told } from "./source";

/** What a routine waits for. */
export type Want = Pick<SlackFields, "in" | "from" | "words">;
/** The other environments, as `elsewhere` gives them. */
export interface Others {
  tell(says: unknown, to?: string): Promise<string[]>;
  watch(fn: (e: { from: string; up: boolean } | { from: string; says: unknown }) => void): void;
}
type Holds = { since: number; state: "open" | "tells" | "shared" };
/** How an environment stands; the whole of it each time, so that a message that is lost or comes twice harms nothing. */
interface Stand { v: 1; name: string; app: string; waits: Want[]; holds?: Holds; ask?: true }
interface Other { stand?: Stand; /** It took what this environment waits for. */ knows: boolean; out: Notice[]; sending?: true; again?: () => void }

export interface ShareOptions {
  line: SlackLine;
  others?: Others;
  /** This environment, and the person's Slack app. */
  name: string;
  app(): Promise<string | undefined>;
  now(): number;
  after(ms: number, fn: () => void): () => void;
  heard(n: Notice): void;
  changed(): void;
}

/** How long the others are waited for before an own connection is opened, and how long two stay beside each other. */
const ASK_MS = 3_000, BESIDE_MS = 5_000, AGAIN_MS = 5_000;
const PASSED_MOST = 500, WANTS_MOST = 50, OUT_MOST = 500, ONCE = 200;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const CHANNEL = /^[CGD][A-Z0-9]{6,}$/, TS = /^\d{9,11}\.\d{4,6}$/;

function standOf(v: Record<string, unknown>): Stand | undefined {
  const { name, app, waits, holds } = v;
  if (v["v"] !== 1 || typeof name !== "string" || typeof app !== "string" || !Array.isArray(waits)) return undefined;
  const text = (x: unknown): x is string => typeof x === "string" && x !== "" && x.length <= 200;
  const h = isObject(holds) && typeof holds["since"] === "number" && (holds["state"] === "open" || holds["state"] === "tells" || holds["state"] === "shared") ? { since: holds["since"], state: holds["state"] } as Holds : undefined;
  return { v: 1, name, app, ...(h === undefined ? {} : { holds: h }), ...(v["ask"] === true ? { ask: true } : {}),
    waits: waits.slice(0, WANTS_MOST).filter(isObject).map((w) => ({ ...(text(w["in"]) ? { in: w["in"] } : {}), ...(text(w["from"]) ? { from: w["from"] } : {}), ...(text(w["words"]) ? { words: w["words"] } : {}) })).filter((w) => Object.keys(w).length > 0) };
}

export class SlackShare implements Told {
  readonly #o: ShareOptions;
  readonly #others = new Map<string, Other>();
  #app: string | undefined;
  #wanted = false;
  #asking = false;
  #waits: Want[] = [];
  #lastStand = "";
  #holder: string | undefined;
  #yielding: (() => void) | undefined;
  #since: number | undefined;
  #state: LineState = "off";
  /** A message was found that the one who holds the connection didn't tell of. */
  #doubt = false;
  #passed: Notice[] = [];
  readonly #settled = new Set<() => void>();

  constructor(o: ShareOptions) {
    this.#o = o;
    o.others?.watch((e) => {
      if ("says" in e) this.#hears(e.from, e.says);
      else if (e.up) { if (!this.#others.has(e.from)) this.#others.set(e.from, { knows: false, out: [] }); if (this.#wanted) void this.#tell(e.from, true); }
      else { this.#others.get(e.from)?.again?.(); this.#others.delete(e.from); this.#decide(); }
    });
  }

  // ---- what the routines go by (`Told`) ----
  get state(): LineState { return this.#state; }
  get why(): string | undefined { return this.#holder === undefined ? this.#o.line.why : undefined; }
  get tells(): boolean { return this.#state === "tells"; }
  get connected(): boolean { return this.#since !== undefined; }
  get since(): number | undefined { return this.#since; }
  notices(): readonly Notice[] { return this.#passed.length === 0 ? this.#o.line.notices() : [...this.#o.line.notices(), ...this.#passed]; }
  missed(channel: string, ts: string): void {
    if (this.notices().some((n) => n.channel === channel && n.ts === ts)) return;
    if (this.#holder === undefined || this.#o.line.connected) return this.#o.line.missed(channel, ts);
    const at = Number(ts) * 1000;
    if (this.#since === undefined || at < this.#since + DEAF_MS || this.#o.now() - at < DEAF_MS) return;
    this.#doubt = true;
    this.#judge();
  }

  /** A routine waits here, or one is being made. */
  async want(on: boolean): Promise<void> {
    if (on === this.#wanted) return;
    this.#wanted = on;
    if (!on) { this.#decide(); return; }
    this.#asking = true;
    this.#app = await this.#o.app().catch(() => undefined);
    // Who holds it already? Whoever answers says so.
    const took = this.#app === undefined ? [] : await Promise.race([
      Promise.all([...this.#others.keys()].map((from) => this.#tell(from, true))).then((all) => all.filter(Boolean)),
      new Promise<true[]>((done) => { this.#o.after(ASK_MS, () => done([])); }),
    ]);
    if (took.length === 0 || [...this.#others.values()].some((x) => x.stand !== undefined)) { this.#asking = false; this.#decide(); return; }
    this.#o.after(ASK_MS, () => { this.#asking = false; this.#decide(); });
  }

  /** What the routines here wait for. */
  waits(all: Want[]): void {
    this.#waits = all.slice(0, WANTS_MOST);
    this.#say();
  }

  /** Once it is clear how it stands, or after so long. */
  settled(ms: number): Promise<void> {
    if (this.#clear()) return Promise.resolve();
    return new Promise((done) => {
      const end = (): void => { undo(); this.#settled.delete(end); done(); }, undo = this.#o.after(ms, end);
      this.#settled.add(end);
    });
  }
  #clear(): boolean { return this.#state !== "off" && this.#state !== "away"; }

  // ---- the connection, as the line tells of it ----
  /** The line stands otherwise now. */
  lineChanged(): void {
    this.#say();
    this.#decide();
  }
  /** The line heard of a message: for the routines here, and for those of the others. */
  lineHeard(n: Notice): void {
    this.#o.heard(n);
    for (const [from, x] of this.#others) if (this.#same(x) && x.stand!.waits.some((w) => meantFor(w, n))) this.#pass(from, x, [n]);
  }

  // ---- between the environments ----
  #same(x: Other): boolean { return x.stand !== undefined && this.#app !== undefined && x.stand.app === this.#app; }
  #mine(): Stand | undefined {
    if (this.#app === undefined) return undefined;
    const l = this.#o.line, holds = l.since !== undefined && (l.state === "open" || l.state === "tells" || l.state === "shared") ? { since: l.since, state: l.state } : undefined;
    return { v: 1, name: this.#o.name, app: this.#app, waits: this.#wanted ? this.#waits : [], ...(holds === undefined ? {} : { holds }) };
  }
  /** Tells everybody how it stands here, where that is another than they were told. */
  #say(): void {
    const mine = this.#mine(), text = JSON.stringify(mine);
    if (mine === undefined || text === this.#lastStand) return;
    this.#lastStand = text;
    for (const from of this.#others.keys()) void this.#tell(from, false);
  }
  async #tell(from: string, ask: boolean): Promise<boolean> {
    const x = this.#others.get(from), mine = this.#mine();
    if (x === undefined || mine === undefined || this.#o.others === undefined) return false;
    const took = await this.#o.others.tell({ ...mine, ...(ask ? { ask: true } : {}) }, from).catch(() => [] as string[]);
    if (this.#others.get(from) !== x) return false;
    if (took.includes(from)) { x.knows = true; this.#decide(); return true; }
    // Its engine is older, or nothing waits for Slack there: nothing to go on with. One that said something of itself is told again.
    x.knows = false;
    if (x.stand !== undefined) { x.again?.(); x.again = this.#o.after(AGAIN_MS, () => { delete x.again; void this.#tell(from, ask); }); this.#decide(); }
    return false;
  }

  #hears(from: string, says: unknown): void {
    if (!isObject(says)) return;
    const x = this.#others.get(from) ?? { knows: false, out: [] };
    this.#others.set(from, x);
    if (Array.isArray(says["came"])) { this.#came(says["came"], says["app"]); return; }
    const stand = standOf(says);
    if (stand === undefined) return;
    const first = x.stand === undefined, held = x.stand?.holds !== undefined;
    x.stand = stand;
    if (stand.ask === true && this.#mine() !== undefined) void this.#tell(from, false);
    // What came for it while there was no link: it tells what it told already apart by itself.
    if (first && this.#same(x)) this.#pass(from, x, this.notices().filter((n) => n.passed !== true && stand.waits.some((w) => meantFor(w, n))));
    // It let its connection go: Slack is asked anew how many there are.
    if (held && stand.holds === undefined && this.#same(x) && this.#o.line.state === "shared") this.#o.line.anew();
    if (this.#asking && ([...this.#others.values()].every((y) => y.stand !== undefined) || (this.#same(x) && stand.holds !== undefined))) this.#asking = false;
    this.#decide();
  }

  #came(came: unknown[], app: unknown): void {
    if (!this.#wanted || app !== this.#app || this.#app === undefined) return;
    const fresh = came.slice(0, ONCE).flatMap((c): Notice[] => {
      const [channel, ts] = Array.isArray(c) ? c as unknown[] : [];
      return typeof channel === "string" && CHANNEL.test(channel) && typeof ts === "string" && TS.test(ts) ? [{ channel, ts, text: "", direct: channel.startsWith("D"), passed: true }] : [];
    });
    if (fresh.length === 0) return;
    this.#passed = [...this.#passed, ...fresh].slice(-PASSED_MOST);
    if (this.#doubt) { this.#doubt = false; this.#judge(); }
    for (const n of fresh) this.#o.heard(n);
  }

  #pass(from: string, x: Other, all: Notice[]): void {
    if (all.length === 0 || this.#o.others === undefined) return;
    x.out = [...x.out, ...all].slice(-OUT_MOST);
    if (x.sending !== true) { x.sending = true; void this.#send(from, x); }
  }
  async #send(from: string, x: Other): Promise<void> {
    while (x.out.length > 0 && this.#others.get(from) === x) {
      const some = x.out.slice(0, ONCE), took = await this.#o.others!.tell({ app: this.#app, came: some.map((n) => [n.channel, n.ts]) }, from).catch(() => [] as string[]);
      if (took.includes(from)) { x.out = x.out.filter((n) => !some.includes(n)); continue; }
      await new Promise<void>((done) => { this.#o.after(AGAIN_MS, done); });
    }
    delete x.sending;
  }

  // ---- who holds it ----
  /** Another that holds the connection, knows what is waited for here, and was there before mine. */
  #findHolder(): string | undefined {
    const mine = this.#mine()?.holds;
    const all = [...this.#others].filter(([, x]) => this.#same(x) && x.stand!.holds !== undefined && x.knows)
      .map(([from, x]) => ({ from, since: x.stand!.holds!.since, name: x.stand!.name })).sort((a, b) => a.since - b.since || (a.name < b.name ? -1 : 1));
    const best = all[0];
    return best !== undefined && (mine === undefined || best.since < mine.since || (best.since === mine.since && best.name < this.#o.name)) ? best.from : undefined;
  }
  #decide(): void {
    const { line } = this.#o;
    if (!this.#wanted) { this.#holder = undefined; this.#stopYielding(); line.want(false); this.#passed = []; this.#doubt = false; this.#judge(); this.#say(); return; }
    const holder = this.#findHolder();
    if (holder !== this.#holder) this.#doubt = false;
    this.#holder = holder;
    if (holder === undefined) { this.#stopYielding(); if (!this.#asking) line.want(true); }
    else if (!line.connected) line.want(false);
    else this.#yielding ??= this.#o.after(BESIDE_MS, () => {
      this.#yielding = undefined;
      if (this.#holder === undefined) return;
      // (What it heard is still to be read.)
      this.#passed = [...this.#passed, ...line.notices()].slice(-PASSED_MOST);
      line.want(false);
    });
    this.#judge();
  }
  #stopYielding(): void { this.#yielding?.(); this.#yielding = undefined; }

  /** How it stands, from my own connection or the other's. */
  #judge(): void {
    const { line } = this.#o, theirs = this.#holder === undefined ? undefined : this.#others.get(this.#holder)?.stand?.holds;
    const state: LineState = line.connected || theirs === undefined ? line.state : this.#doubt && theirs.state === "tells" ? "open" : theirs.state;
    const covered = line.connected || theirs !== undefined, since = covered ? this.#since ?? this.#o.now() : undefined;
    if (state === this.#state && since === this.#since) return;
    this.#state = state;
    this.#since = since;
    if (this.#clear()) for (const done of [...this.#settled]) done();
    this.#o.changed();
  }
}
