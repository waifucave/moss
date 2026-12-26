// The panel frames the host half holds a channel to (one per open panel, any tab), what each last said about itself,
// the files waiting for an editor that isn't up yet, and which frame a bot's call goes to.
import type { Channel } from "@waifucave/moss-plugin-sdk";
import { hashOf } from "../../office/shared/last-saved";
import { appById, PENDING_OPEN_MS, type CreativeApp } from "../shared/apps";
import { LIBRARY } from "../shared/library";
import { WHO_EVENT, type OpenAnswer, type PanelApp, type PanelState, type ToPanel } from "../shared/wire";

export interface Frame {
  readonly channel: Channel;
  readonly app: PanelApp;
  readonly session?: string;
  readonly documentId?: string;
  /** The person's own file, in no session: only an open that names its `documentId` reaches it. */
  readonly aside?: true;
  state?: PanelState;
}

/** The session a panel is on now. */
export const sessionOf = (f: Frame): string | undefined => f.state?.session ?? f.session;

/** A file to open in an editor once its panel's editor is up: the latest one per editor. Without bytes the panel reads it at `path` itself, and `read` gives them should it not be able to. */
export interface PendingOpen { name: string; path?: string; bytes?: Uint8Array; read?: () => Promise<Uint8Array>; at: number; /** The session that asked: another's panel takes the file only while nothing is open in it. */ by?: string }

/** What came of an open: handed to a frame and opened (the editor showed it), refused by it (unsaved work), not opened (the
 *  editor didn't show it: nothing in the panel changed), or kept for the panel. */
export type OpenResult = { delivered: true; frame: Frame } | { delivered: false; refused: string; frame: Frame } | { delivered: false; failed: string; frame: Frame } | { delivered: false; kept: true; frame?: Frame; restarting?: true };

/** How long the host half waits for a frame to claim a bot's call as its own tab's. */
export const CLAIM_WAIT_MS = 400;
/** How long a call relayed to a panel may take: under the editors' own 30 s. */
export const RELAY_TIMEOUT_MS = 25_000;
/** An open is answered when the editor has shown the file, which takes a big one a while (the panel waits up to
 *  OPEN_CONFIRM_MAX_MS, 120 s, plus its close of the document it replaces). */
export const OPEN_RELAY_MS = 150_000;

export class Frames {
  readonly #frames = new Map<string, Frame>();
  readonly #pending = new Map<string, PendingOpen>();
  readonly #claims = new Map<string, (frame: Frame) => void>();
  #seq = 0;

  constructor(private readonly o: { send?: (event: string, data: unknown) => void; now?: () => number; claimWaitMs?: number; /** A frame's editor has come up (or shows again). */ onReady?: (frame: Frame) => void } = {}) {}

  /** A frame's channel, from `acceptChannels`: kept until it closes. */
  add(channel: Channel, meta: { app?: unknown; session?: unknown; documentId?: unknown; aside?: unknown }): Frame | undefined {
    const app: { id: PanelApp } | undefined = meta.app === LIBRARY.id ? { id: LIBRARY.id } : typeof meta.app === "string" ? appById(meta.app) : undefined;
    if (app === undefined) {
      void channel.close("not an Creative panel").catch(() => undefined);
      return undefined;
    }
    const frame: Frame = { channel, app: app.id, ...(typeof meta.documentId === "string" ? { documentId: meta.documentId } : {}), ...(meta.aside === true ? { aside: true as const } : {}), ...(typeof meta.session === "string" ? { session: meta.session } : {}) };
    this.#frames.set(channel.id, frame);
    channel.onClose(() => this.#frames.delete(channel.id));
    channel.on((msg, bytes, reply) => {
      const m = msg as { op?: unknown; state?: PanelState; nonce?: unknown };
      if (m.op === "state" && m.state !== undefined && typeof m.state === "object") {
        frame.state = m.state;
        if (frame.state.ready) {
          void this.deliver(frame);
          this.o.onReady?.(frame);
        }
        void reply?.({ ok: true });
      } else if (m.op === "keep" && typeof (m as { name?: unknown }).name === "string" && bytes !== undefined) {
        this.#pending.set(frame.app, { name: (m as { name: string }).name, bytes, at: this.#now() });
        void reply?.({ ok: true });
        // A frame that is ready and clean takes it at once.
        void this.deliver(frame);
      } else if (m.op === "mine" && typeof m.nonce === "string") {
        this.#claims.get(m.nonce)?.(frame);
      }
    });
    return frame;
  }

  list(app?: PanelApp): Frame[] {
    return [...this.#frames.values()].filter((f) => f.aside !== true && (app === undefined || f.app === app));
  }

  #now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** The file waiting for this editor's panel, while it is younger than PENDING_OPEN_MS. */
  pending(app: string): PendingOpen | undefined {
    const p = this.#pending.get(app);
    if (p !== undefined && this.#now() - p.at > PENDING_OPEN_MS) this.#pending.delete(app);
    return this.#pending.get(app);
  }

  /** Hands a file to the editor's ready frame, or keeps it for the panel. A frame with unsaved work refuses it unless
   *  `discard` says it may be replaced. */
  async open(app: CreativeApp, file: Omit<PendingOpen, "at">, frame?: Frame, discard = false, documentId?: string): Promise<OpenResult> {
    // A preview opens a new frame. Never send its bytes to the old foreground
    // editor while the new frame mounts, even if the old editor is clean.
    const key = documentId ? app.id + ":" + documentId : app.id;
    const target = documentId ? [...this.#frames.values()].find((f) => f.app === app.id && f.documentId === documentId) : frame ?? this.mostRecent(app.id, true);
    for (const id of this.#pending.keys()) this.pending(id);
    // A panel that isn't showing can't confirm an open (its editor answers only while it shows): the file waits for it.
    if (target?.state?.ready === true && target.state.hidden !== true) {
      const a = await this.#send(target, file, { discard });
      if (a.opened) return { delivered: true, frame: target };
      // The panel starts its editor again to drop the unsaved work: the file waits for the frame that comes back.
      if (!a.opened && a.restarting === true) {
        this.#pending.set(key, { ...file, at: this.#now() });
        return { delivered: false, kept: true, restarting: true, frame: target };
      }
      return a.unsaved === true ? { delivered: false, refused: a.reason, frame: target } : { delivered: false, failed: a.reason, frame: target };
    }
    this.#pending.set(key, { ...file, at: this.#now() });
    return { delivered: false, kept: true, ...(target !== undefined ? { frame: target } : {}) };
  }

  /** A frame whose editor is up takes the file waiting for its editor, if one is: never one older than PENDING_OPEN_MS,
   *  never over unsaved work, and never over a document opened after it was asked for (the frame says so). */
  async deliver(frame: Frame): Promise<void> {
    const own = frame.documentId ? frame.app + ":" + frame.documentId : frame.app;
    const key = this.pending(own) ? own : frame.app;
    const p = this.pending(key);
    if (p === undefined || frame.state?.dirty === true || frame.state?.hidden === true) return;
    if (p.by !== undefined && sessionOf(frame) !== p.by && (frame.state?.name ?? frame.state?.target) !== undefined) return;
    this.#pending.delete(key);
    try {
      await this.#send(frame, p, { at: p.at });
    } catch {
      // The frame went before it took it: kept for the next one.
      if (!this.#pending.has(key)) this.#pending.set(key, p);
    }
  }

  async #send(frame: Frame, file: Omit<PendingOpen, "at">, o: { discard?: boolean; at?: number }): Promise<OpenAnswer> {
    const msg = (bytes?: Uint8Array): ToPanel => ({ op: "open", name: file.name, ...(file.path !== undefined ? { path: file.path, ...(bytes !== undefined ? { was: hashOf(bytes) } : {}) } : {}), ...(o.discard === true ? { discard: true } : {}), ...(o.at !== undefined ? { at: o.at } : {}) });
    const ask = async (bytes?: Uint8Array) => (await frame.channel.request(msg(bytes), bytes, { timeoutMs: OPEN_RELAY_MS })).msg as { opened?: unknown; reason?: unknown; unsaved?: unknown; restarting?: unknown; unread?: unknown } | null;
    let a = await ask(file.bytes);
    if (a?.unread === true && file.read !== undefined) a = await ask(await file.read());
    // Only the panel's own word that its editor shows the file counts as an open.
    if (a?.opened === true) return { opened: true };
    if (a?.restarting === true) return { opened: false, reason: "restarting", restarting: true };
    return { opened: false, reason: typeof a?.reason === "string" ? a.reason : "the panel didn't confirm it", ...(a?.unsaved === true ? { unsaved: true as const } : {}) };
  }

  /** The frame of this editor the person used last; with `readyFirst`, one whose editor is up wins over one that isn't. */
  mostRecent(app: PanelApp, readyFirst = false): Frame | undefined {
    const score = (f: Frame) => (readyFirst && f.state?.ready === true ? 2 : 0) + (f.state?.hidden === false ? 1 : 0);
    return this.list(app).sort((a, b) => score(b) - score(a) || (b.state?.activeAt ?? 0) - (a.state?.activeAt ?? 0))[0];
  }

  /** The frame a bot's call goes to: the one on the calling session's tab when there is one (it claims the call when it
   *  hears `WHO_EVENT` with that session; sent inside the tool call so the app tells each frame whose call it is), else
   *  the one used last. */
  async choose(app: PanelApp): Promise<Frame | undefined> {
    const frames = this.list(app);
    if (frames.length === 0) return undefined;
    if (this.o.send === undefined) return this.mostRecent(app, true);
    const nonce = `w${++this.#seq}-${Math.random().toString(36).slice(2, 10)}`;
    const claimed = new Promise<Frame | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), this.o.claimWaitMs ?? CLAIM_WAIT_MS);
      this.#claims.set(nonce, (f) => {
        if (f.app !== app) return;
        clearTimeout(timer);
        // The claim identifies the session. Several tabs there can answer
        // together, so choose the visible tab, then the last one used.
        const same = frames.filter(other => other.session === f.session);
        resolve(f.session === undefined ? f : same.sort((a, b) =>
          Number(a.state?.hidden === true) - Number(b.state?.hidden === true) ||
          (b.state?.activeAt ?? 0) - (a.state?.activeAt ?? 0))[0] ?? f);
      });
    });
    try {
      this.o.send(WHO_EVENT, { nonce, app });
    } catch {
      // A refused send (the rate cap): the most recent frame answers.
    }
    const frame = await claimed;
    this.#claims.delete(nonce);
    return frame ?? this.mostRecent(app, true);
  }
}
