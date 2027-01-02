// Another computer's screen in a window of the app's own (MOSS's side panel, MOSS Code's floating picture), the main process's half (protocol `screen.ts`, "The person's own app watching ANOTHER
// computer"): the window asks for a session on a computer's display, and main makes the engine calls (`screen.remote.watch`,
// `screen.remote.stop`), opens the session's two streams on the engine's window door (`stream.open` for
// `screen.remote/<session>`, `from` and `into`) and carries their bytes: the downlink's chunks (base64 on the socket) go to the window as bytes
// and are acknowledged to the engine as the window consumes them (`stream.ack`: without it the engine sends no more than a window ahead), the
// window's acks and inputs go to the uplink one piece at a time, at most 32 KiB each (`stream.write`).
//
// The streams belong to this connection: when it goes, the engine ends the sessions, and the window is told they are over. One session
// per `watch`; a failed open ends the session on the engine, so none is left to wait out its 15 second attach.
import { STREAM_EVENT_NOTIFICATION, ScreenDisplay, ScreenOs } from "@waifucave/moss-protocol";

/** What the window's port takes (`RemoteScreenPort` in the plugin SDK's `screen-viewer/port.ts`, which this class fills). */
type RemoteDisplay = ScreenDisplay & { os?: ScreenOs };
type RemoteDisplays = { ok: true; displays: RemoteDisplay[]; reason?: string; away?: string[] };
type RemoteEnvironment = { name: string; state: string; hasDisplay: boolean; link?: string };
type RemoteWatch = { ok: true; session: string; stream?: string; window: number; relayed: boolean; stills: boolean; only?: RemoteDisplay; away?: string[] } | { ok: false; why: string };

/** A window's frame is an ack or an input: a few bytes to a few hundred. */
export const UPLINK_MAX = 64 * 1024;
/** The most pieces main keeps for streams it hasn't been told the id of yet (the engine's first events can come before the open's reply is read). */
const EARLY_MAX = 64;
/** A piece the engine's window door takes: 32 KiB of bytes. */
const PIECE = 32 * 1024;

/** What a window says it can decode, as its page gives it: short words only. */
export const codecNames = (v: unknown): string[] => (Array.isArray(v) ? v.filter((c): c is string => typeof c === "string" && c.length > 0 && c.length <= 32).slice(0, 16) : []);

export interface RemoteScreenDeps {
  /** One request to the engine; rejects with the engine's refusal. */
  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T>;
}

interface Live {
  down: string;
  up: string;
  writes: Promise<void>;
  closed: boolean;
}

type StreamEvent = { stream?: unknown; type?: unknown; data?: unknown; reason?: unknown };

/** The engine's own words for a refusal, or ours. */
function why(e: unknown, lead: string): string {
  const m = e instanceof Error ? e.message.trim() : "";
  return m === "" ? lead : `${lead} ${m}`;
}

const displaysOf = (all: unknown[], kind: unknown): RemoteDisplay[] => {
  const os = ScreenOs.safeParse(kind);
  return all.flatMap((d) => { const p = ScreenDisplay.safeParse(d); return p.success ? [os.success ? { ...p.data, os: os.data } : p.data] : []; });
};
const awayOf = (v: unknown): { away?: string[] } => (Array.isArray(v) ? { away: v.filter((l): l is string => typeof l === "string") } : {});

/** The pictures this window lets the computer have on the way: enough for a far link; the computer sends fewer when they would queue. */
const WINDOW = 8;

export class RemoteScreens {
  readonly #deps: RemoteScreenDeps;
  readonly #live = new Map<string, Live>();
  /** The session of each stream the engine opened for this window. */
  readonly #sessionOf = new Map<string, string>();
  readonly #early = new Map<string, StreamEvent[]>();
  readonly #data = new Set<(session: string, bytes: Uint8Array) => void>();
  readonly #end = new Set<(session: string, why: string) => void>();

  constructor(deps: RemoteScreenDeps) {
    this.#deps = deps;
  }

  /** The person's environments; one the engine can't list is none, and the view's Refresh asks again. */
  async environments(): Promise<RemoteEnvironment[]> {
    const r = await this.#deps.request<{ computers?: { name?: unknown; state?: unknown; hasDisplay?: unknown; link?: unknown; self?: unknown }[] }>("computer.list", {}, 10_000).catch(() => undefined);
    return (r?.computers ?? []).flatMap((c) => typeof c.name !== "string" ? [] : [{
      name: c.name, state: typeof c.state === "string" ? c.state : "online", hasDisplay: c.hasDisplay !== false,
      ...(c.self === true ? { link: "self" } : typeof c.link === "string" ? { link: c.link } : {}),
    }]);
  }

  async watch(computer: string, display?: number, main?: true, codecs?: readonly string[]): Promise<RemoteWatch | RemoteDisplays> {
    let answer: { session?: unknown; stream?: unknown; window?: unknown; relayed?: unknown; mode?: unknown; only?: unknown; displays?: unknown; reason?: unknown; os?: unknown; away?: unknown };
    try {
      answer = await this.#deps.request("screen.remote.watch", { computer, ...(display !== undefined ? { display } : main === true ? { main } : {}), window: WINDOW, ...(codecs !== undefined && codecs.length > 0 ? { codecs } : {}) }, 40_000);
    } catch (e) {
      return { ok: false, why: why(e, `${computer}'s screen couldn't be watched.`) };
    }
    if (Array.isArray(answer.displays)) return { ok: true, displays: displaysOf(answer.displays, answer.os), ...(typeof answer.reason === "string" ? { reason: answer.reason } : {}), ...awayOf(answer.away) };
    const [only] = displaysOf([answer.only], answer.os);
    const session = typeof answer.session === "string" ? answer.session : undefined;
    if (session === undefined) return { ok: false, why: `${computer}'s screen couldn't be watched.` };
    const name = `screen.remote/${session}`;
    const opened: string[] = [];
    try {
      // The downlink first: the engine attaches the session once both are open.
      const down = (await this.#deps.request<{ stream: string }>("stream.open", { name, dir: "from" }, 15_000)).stream;
      opened.push(down);
      const live: Live = { down, up: "", writes: Promise.resolve(), closed: false };
      this.#sessionOf.set(down, session);
      this.#live.set(session, live);
      const up = (await this.#deps.request<{ stream: string }>("stream.open", { name, dir: "into" }, 15_000)).stream;
      opened.push(up);
      live.up = up;
      this.#sessionOf.set(up, session);
      // What came before the replies were read.
      for (const id of [down, up]) for (const e of this.#early.get(id)?.splice(0) ?? []) this.#event(e);
      this.#early.delete(down);
      this.#early.delete(up);
    } catch (e) {
      this.#forget(session);
      void this.#deps.request("screen.remote.stop", { session }, 10_000).catch(() => undefined);
      return { ok: false, why: why(e, `${computer}'s screen couldn't be opened.`) };
    }
    const w = Number(answer.window);
    return { ok: true, session, ...(typeof answer.stream === "string" ? { stream: answer.stream } : {}), window: w >= 1 && w <= 8 ? w : 2, relayed: answer.relayed === true, stills: answer.mode === "stills", ...(only !== undefined ? { only } : {}), ...awayOf(answer.away) };
  }

  async write(session: string, bytes: Uint8Array): Promise<void> {
    const live = this.#live.get(session);
    if (live === undefined || live.closed || live.up === "" || !(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > UPLINK_MAX) return;
    const up = live.up;
    const copy = bytes.slice();
    // One piece at a time, in order; a failed write ends the session's uplink, which the engine reads as the view going.
    const run = live.writes.then(async () => {
      if (live.closed) return;
      for (let at = 0; at < copy.byteLength; at += PIECE) {
        await this.#deps.request("stream.write", { stream: up, data: Buffer.from(copy.subarray(at, at + PIECE)).toString("base64") }, 15_000);
      }
    });
    live.writes = run.catch(() => undefined);
    await run.catch(() => undefined);
  }

  consumed(session: string, bytes: number): void {
    const live = this.#live.get(session);
    if (live === undefined || live.closed || !Number.isInteger(bytes) || bytes < 1) return;
    void this.#deps.request("stream.ack", { stream: live.down, bytes }, 10_000).catch(() => undefined);
  }

  async stop(session: string): Promise<void> {
    if (!this.#live.has(session)) return;
    this.#forget(session);
    await this.#deps.request("screen.remote.stop", { session }, 10_000).catch(() => undefined);
  }

  /** The window went away: every session it started ends. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.#live.keys()].map((s) => this.stop(s)));
  }

  onData(fn: (session: string, bytes: Uint8Array) => void): () => void {
    this.#data.add(fn);
    return () => this.#data.delete(fn);
  }

  onEnd(fn: (session: string, why: string) => void): () => void {
    this.#end.add(fn);
    return () => this.#end.delete(fn);
  }

  /** The engine's notification (`stream.event`) for one of this window's streams. */
  notification(method: string, params: unknown): void {
    if (method !== STREAM_EVENT_NOTIFICATION) return;
    this.#event(params as StreamEvent);
  }

  /** The connection to the engine went: the engine ends this window's sessions with it. */
  connectionLost(): void {
    for (const session of [...this.#live.keys()]) this.#over(session, "MOSS lost its connection to the engine.");
  }

  #event(e: StreamEvent): void {
    const id = typeof e.stream === "string" ? e.stream : undefined;
    if (id === undefined) return;
    const session = this.#sessionOf.get(id);
    if (session === undefined) {
      // Not named yet (the open's reply is still being read): kept, a few at most.
      if (this.#early.size < EARLY_MAX || this.#early.has(id)) {
        const list = this.#early.get(id) ?? [];
        if (list.length < EARLY_MAX) list.push(e);
        this.#early.set(id, list);
      }
      return;
    }
    const live = this.#live.get(session);
    if (live === undefined || live.closed) return;
    if (e.type === "chunk" && id === live.down && typeof e.data === "string") {
      const bytes = new Uint8Array(Buffer.from(e.data, "base64"));
      for (const fn of [...this.#data]) fn(session, bytes);
    } else if (e.type === "end" || e.type === "aborted") {
      this.#over(session, typeof e.reason === "string" && e.reason !== "" ? e.reason : "The screen session ended.");
    }
  }

  /** The session ended on its own: the window is told once. */
  #over(session: string, reason: string): void {
    if (!this.#live.has(session)) return;
    this.#forget(session);
    for (const fn of [...this.#end]) fn(session, reason);
  }

  #forget(session: string): void {
    const live = this.#live.get(session);
    this.#live.delete(session);
    if (live === undefined) return;
    live.closed = true;
    for (const id of [live.down, live.up]) { this.#sessionOf.delete(id); this.#early.delete(id); }
  }
}
