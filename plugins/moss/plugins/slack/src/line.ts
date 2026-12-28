// Slack tells MOSS that a message came: Socket Mode (https://docs.slack.dev/apis/events-api/using-socket-mode/), a connection that MOSS opens itself, so no public
// address is needed. It takes one more key of the person's own Slack app (app-level, `connections:write`), which the core adds to the one request that asks
// for the connection's address; nothing here ever has it. That address opens the connection by itself, so it is never logged or told.
//
// * **An event is only a hint, never a message.** Slack sends what anybody can see who signed in with this app, so what a bot hears is read again with the person's own
//   sign-in (`source.ts`). Of an event its place, its time, who wrote it and its words are kept in memory, for that.
// * **It isn't counted on before it proved itself:** no page of Slack's says in so many words that a person's events come this way. Until the first one came, and again
//   once a message was found that no event came for, MOSS looks as often as without it (`tells`).
// * **Never two gaps where there is none:** the core closes a connection after five silent minutes and an hour in all, so the next one is opened before. Only an end that
//   nobody planned is a gap (`since`).
// * **Slack gives each event to ANY one of an app's connections.** One that isn't this environment's (`num_connections`) may take some, so then MOSS looks as well.

import type { KeyedSocket } from "@waifucave/moss-plugin-sdk";

/** A message somebody wrote, as an event names it. */
export interface Notice { channel: string; ts: string; user?: string; text: string; /** It came in a direct message between two. */ direct: boolean; /** Another of the person's environments heard of it for a routine here (`share.ts`): it says where alone. */ passed?: true }
export interface LineSocket { send(text: string): unknown; close(): void; onmessage?: ((text: string) => void) | undefined; onclose?: KeyedSocket["onclose"] }
/** Asks Slack for a connection's address. `no-key`: the person gave none yet. `refused`: Slack doesn't take it, `why` by Slack's own code. */
export type Opened = { url: string } | { no: "no-key" } | { no: "refused"; why: string } | { no: "away" };

export type LineState = "off" | "no-key" | "refused" | "away" | "open" | "tells" | "shared";
export interface LineOptions {
  address(): Promise<Opened>;
  open(url: string): Promise<LineSocket>;
  now(): number;
  after(ms: number, fn: () => void): () => void;
  /** Somebody wrote. */
  heard(n: Notice): void;
  /** How it stands is another now. */
  changed(): void;
}

const MINUTE = 60_000;
/** Without a word for so long the next connection is opened: the core ends a silent one after five minutes. */
const SILENT_MS = 4 * MINUTE;
/** So old a connection is replaced: the core ends it after 65 minutes. While others seem to use the app, sooner: a new one says how many there are now. */
const OLD_MS = 55 * MINUTE, SHARED_MS = 10 * MINUTE;
/** The first time sooner still: another of the person's own environments that began at the same moment has let its connection go by then. */
const RECOUNT_MS = 20_000;
/** How long the one before stays open beside the next, for what is on its way. */
const BESIDE_MS = 5_000;
const HELLO_MS = 30_000;
/** Looked at so often whether the computer slept: a connection from before a sleep may be dead without a word, so it counts as gone. */
const AWAKE_MS = 30_000, SLEPT_MS = 20_000;
const AGAIN_MS = [5_000, 30_000, 2 * MINUTE, 10 * MINUTE] as const;
/** While no key is there it is looked for so often; nothing leaves the computer for that. */
const KEY_MS = MINUTE;
const NOTICES_MOST = 500, IDS_MOST = 1_000;
/** A message is that old before it counts as one no event came for. */
export const DEAF_MS = 2 * MINUTE;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const CHANNEL = /^[CGD][A-Z0-9]{6,}$/, TS = /^\d{9,11}\.\d{4,6}$/;
/** What is a new message somebody can read in the place itself; an edit, a deletion or somebody joining is none. */
const NEW = new Set([undefined, "file_share", "me_message", "bot_message", "thread_broadcast"]);

/** The message an event is of; undefined for anything else, a reply inside a thread too (a place's own list doesn't show those). */
export function noticeOf(payload: unknown): Notice | undefined {
  const e = isObject(payload) ? payload["event"] : undefined;
  if (!isObject(e) || e["type"] !== "message" || e["hidden"] === true || !NEW.has(str(e["subtype"]))) return undefined;
  const channel = str(e["channel"]), ts = str(e["ts"]), user = str(e["user"]) ?? str(e["bot_id"]), thread = str(e["thread_ts"]);
  if (channel === undefined || ts === undefined || !CHANNEL.test(channel) || !TS.test(ts)) return undefined;
  if (thread !== undefined && thread !== ts && e["subtype"] !== "thread_broadcast") return undefined;
  return { channel, ts, text: str(e["text"]) ?? "", direct: e["channel_type"] === "im", ...(user === undefined ? {} : { user }) };
}

/** What Slack answers for a connection's address. Its codes for a key it doesn't take are told by name; the address never is. */
const NOT_TAKEN = new Set(["access_denied", "account_inactive", "forbidden_team", "invalid_auth", "missing_scope", "no_permission", "not_allowed_token_type", "not_authed", "team_access_not_granted", "token_expired", "token_revoked"]);
export async function addressFrom(ask: () => Promise<Response>): Promise<Opened> {
  let a: unknown;
  try { a = await (await ask()).json(); }
  catch (err) { return { no: (err as { code?: unknown } | null)?.code === "no_credential" ? "no-key" : "away" }; }
  if (!isObject(a)) return { no: "away" };
  const url = str(a["url"]), why = str(a["error"]);
  if (a["ok"] !== true) return why !== undefined && NOT_TAKEN.has(why) ? { no: "refused", why } : { no: "away" };
  return url !== undefined && /^wss:\/\/[a-z0-9.-]+\.slack\.com\//i.test(url) ? { url } : { no: "away" };
}

interface Connection { socket: LineSocket; began: number; said: number; hello: boolean; ended?: true; late?: () => void }

export class SlackLine {
  readonly #o: LineOptions;
  #wanted = false;
  #opening = false;
  #state: LineState = "off";
  #why: string | undefined;
  #now: Connection | undefined;
  readonly #open = new Set<Connection>();
  #timer: (() => void) | undefined;
  #awake: (() => void) | undefined;
  #tries = 0;
  /** Since when it was never without a connection. */
  #since: number | undefined;
  #proved = false;
  #others = false;
  #recounted = false;
  #notices: Notice[] = [];
  readonly #ids = new Set<string>();
  readonly #waiting = new Set<() => void>();

  constructor(o: LineOptions) { this.#o = o; }

  get state(): LineState { return this.#state; }
  /** Slack's own code for why it doesn't take the key. */
  get why(): string | undefined { return this.#why; }
  /** Whether Slack is counted on to tell. */
  get tells(): boolean { return this.#state === "tells"; }
  /** Since when nothing can have been missed; undefined while there is no connection. */
  get since(): number | undefined { return this.#since; }
  get connected(): boolean { return this.#since !== undefined; }
  notices(): readonly Notice[] { return this.#notices; }

  /** Opens the next connection now: how many there are is only said to a new one. */
  anew(): void { if (this.#now === undefined) return; this.#timer?.(); this.#timer = undefined; void this.#next(); }

  /** Holds the connection while somebody waits for it. */
  want(on: boolean): void {
    if (on === this.#wanted) return;
    this.#wanted = on;
    if (on) { this.#stayAwake(); void this.#next(); return; }
    this.#awake?.();
    this.#awake = undefined;
    this.#timer?.();
    this.#timer = undefined;
    for (const c of [...this.#open]) this.#end(c);
    this.#now = undefined;
    this.#since = undefined;
    this.#notices = [];
    this.#tries = 0;
    this.#set("off");
  }

  #stayAwake(): void {
    const due = this.#o.now() + AWAKE_MS;
    this.#awake = this.#o.after(AWAKE_MS, () => {
      if (this.#o.now() - due > SLEPT_MS) this.#afresh();
      this.#stayAwake();
    });
  }
  /** After a sleep: what is open counts as gone, and a new one is opened at once. */
  #afresh(): void {
    for (const c of [...this.#open]) this.#end(c);
    this.#now = undefined;
    this.#since = undefined;
    this.#tries = 0;
    if (this.#state !== "no-key" && this.#state !== "refused") this.#set("away");
    this.#timer?.();
    this.#timer = undefined;
    void this.#next();
  }

  /** Once it is clear how it stands, or after so long. */
  settled(ms: number): Promise<void> {
    if (this.#state !== "off" && this.#state !== "away") return Promise.resolve();
    return new Promise((done) => {
      const end = (): void => { undo(); this.#waiting.delete(end); done(); }, undo = this.#o.after(ms, end);
      this.#waiting.add(end);
    });
  }

  /** A message was found that Slack should have told of. */
  missed(channel: string, ts: string): void {
    const at = Number(ts) * 1000;
    if (!this.#proved || this.#since === undefined || at < this.#since + DEAF_MS || this.#o.now() - at < DEAF_MS || this.#notices.some((n) => n.channel === channel && n.ts === ts)) return;
    this.#proved = false;
    this.#judge();
  }

  #set(state: LineState, why?: string): void {
    const was = this.#state;
    this.#state = state;
    this.#why = why;
    if (state !== "off" && state !== "away") for (const w of [...this.#waiting]) w();
    if (was !== state) this.#o.changed();
  }
  #judge(): void { if (this.connected) this.#set(this.#others ? "shared" : this.#proved ? "tells" : "open"); }

  #again(ms: number): void {
    this.#timer?.();
    this.#timer = this.#o.after(ms, () => { this.#timer = undefined; void this.#next(); });
  }

  #end(c: Connection): void {
    c.ended = true;
    c.late?.();
    this.#open.delete(c);
    c.socket.onclose = undefined;
    c.socket.onmessage = undefined;
    c.socket.close();
  }

  /** Opens the connection, or the one that takes the place of the one there is. */
  async #next(): Promise<void> {
    if (!this.#wanted || this.#opening) return;
    this.#opening = true;
    let c: Connection | undefined;
    try {
      const a = await this.#o.address();
      if (!this.#wanted) return;
      if (!("url" in a)) {
        // (The one that is still there stays as long as it does.)
        if (!this.connected) this.#set(a.no, a.no === "refused" ? a.why : undefined);
        this.#again(a.no === "no-key" ? KEY_MS : a.no === "refused" ? AGAIN_MS.at(-1)! : this.#wait());
        return;
      }
      const socket = await this.#o.open(a.url);
      c = { socket, began: this.#o.now(), said: this.#o.now(), hello: false };
      if (!this.#wanted) { socket.close(); return; }
    } catch {
      // (Whatever it says may name the address.)
      if (!this.connected) this.#set("away");
      this.#again(this.#wait());
      return;
    } finally { this.#opening = false; }
    const mine = c;
    this.#open.add(mine);
    mine.socket.onclose = () => this.#gone(mine);
    mine.socket.onmessage = (text) => this.#said(mine, text);
    mine.late = this.#o.after(HELLO_MS, () => { if (!mine.hello) { this.#end(mine); if (!this.connected) this.#set("away"); this.#again(this.#wait()); } });
  }
  #wait(): number { return AGAIN_MS[Math.min(this.#tries++, AGAIN_MS.length - 1)]!; }

  #gone(c: Connection): void {
    if (c.ended === true) return;
    c.ended = true;
    c.late?.();
    this.#open.delete(c);
    // One that was replaced already ends nothing; one that was to take the place of another and never spoke is opened again.
    if (this.#now !== c && this.#now !== undefined) { if (!c.hello && this.#wanted) this.#again(this.#wait()); return; }
    this.#now = undefined;
    this.#since = undefined;
    if (!this.#wanted) return;
    this.#set("away");
    this.#again(this.#wait());
  }

  /** Looks now and then whether the connection has to be replaced before the core ends it. */
  #watch(c: Connection): void {
    c.late?.();
    const old = this.#others ? this.#recounted ? SHARED_MS : RECOUNT_MS : OLD_MS, now = this.#o.now(), due = Math.min(c.said + SILENT_MS, c.began + old);
    c.late = this.#o.after(Math.max(1_000, due - now), () => {
      if (c.ended === true || this.#now !== c) return;
      if (this.#o.now() < Math.min(c.said + SILENT_MS, c.began + old)) return this.#watch(c);
      if (this.#others) this.#recounted = true;
      // (Where that fails it is tried again by itself, and this one stays as long as it does.)
      this.#timer?.();
      this.#timer = undefined;
      void this.#next();
    });
  }

  #said(c: Connection, text: string): void {
    let m: unknown;
    try { m = JSON.parse(text); } catch { return; }
    if (!isObject(m)) return;
    c.said = this.#o.now();
    const envelope = str(m["envelope_id"]);
    // Slack sends again what isn't taken. (It is a hint alone: a look finds what a stop in between lost.)
    if (envelope !== undefined) c.socket.send(JSON.stringify({ envelope_id: envelope }));
    if (m["type"] === "hello") return this.#hello(c, m);
    if (m["type"] === "disconnect") {
      if (m["reason"] === "link_disabled") { this.#end(c); this.#now = undefined; this.#since = undefined; this.#set("refused", "link_disabled"); this.#again(AGAIN_MS.at(-1)!); return; }
      // It ends in some seconds: the next one is opened before it does.
      if (this.#now === c) { this.#timer?.(); this.#timer = undefined; void this.#next(); }
      return;
    }
    if (m["type"] !== "events_api" || !isObject(m["payload"])) return;
    const id = str(m["payload"]["event_id"]);
    if (id !== undefined) {
      if (this.#ids.has(id)) return;
      this.#ids.add(id);
      if (this.#ids.size > IDS_MOST) this.#ids.delete(this.#ids.values().next().value!);
    }
    if (!this.#proved) { this.#proved = true; this.#judge(); }
    const n = noticeOf(m["payload"]);
    if (n === undefined) return;
    this.#notices.push(n);
    if (this.#notices.length > NOTICES_MOST) this.#notices.shift();
    this.#o.heard(n);
  }

  #hello(c: Connection, m: Record<string, unknown>): void {
    c.hello = true;
    const before = this.#now, count = Number(m["num_connections"]);
    this.#now = c;
    this.#tries = 0;
    this.#others = Number.isInteger(count) && count > this.#open.size;
    if (!this.#others) this.#recounted = false;
    if (before === undefined) this.#since = this.#o.now();
    else if (before !== c) { before.late?.(); before.late = this.#o.after(BESIDE_MS, () => this.#end(before)); }
    this.#watch(c);
    this.#judge();
  }
}
