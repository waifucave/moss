// The panel frames the host half holds a channel to (one per open panel, any tab), what each last said about itself,
// the files waiting for an editor that isn't up yet, and which frame a bot's call goes to.
import type { Channel } from "@waifucave/moss-plugin-sdk";
import { appById, type AppId, type OfficeApp } from "../shared/apps";
import { WHO_EVENT, type PanelState, type ToPanel } from "../shared/wire";

export interface Frame {
  readonly channel: Channel;
  readonly app: AppId;
  readonly session?: string;
  state?: PanelState;
}

/** A file to open in an editor once its panel's editor is up: the latest one per editor. */
export interface PendingOpen { name: string; path?: string; bytes: Uint8Array; at: number }

/** How long the host half waits for a frame to claim a bot's call as its own tab's. */
export const CLAIM_WAIT_MS = 400;
/** How long a call relayed to a panel may take: under the editors' own 30 s. */
export const RELAY_TIMEOUT_MS = 25_000;

export class Frames {
  readonly #frames = new Map<string, Frame>();
  readonly #pending = new Map<AppId, PendingOpen>();
  readonly #claims = new Map<string, (frame: Frame) => void>();
  #seq = 0;

  constructor(private readonly o: { send?: (event: string, data: unknown) => void; now?: () => number; claimWaitMs?: number } = {}) {}

  /** A frame's channel, from `acceptChannels`: kept until it closes. */
  add(channel: Channel, meta: { app?: unknown; session?: unknown }): Frame | undefined {
    const app = typeof meta.app === "string" ? appById(meta.app) : undefined;
    if (app === undefined) {
      void channel.close("not an Office panel").catch(() => undefined);
      return undefined;
    }
    const frame: Frame = { channel, app: app.id, ...(typeof meta.session === "string" ? { session: meta.session } : {}) };
    this.#frames.set(channel.id, frame);
    channel.onClose(() => this.#frames.delete(channel.id));
    channel.on((msg, _bytes, reply) => {
      const m = msg as { op?: unknown; state?: PanelState; nonce?: unknown };
      if (m.op === "state" && m.state !== undefined && typeof m.state === "object") {
        frame.state = m.state;
        if (frame.state.ready) void this.deliver(frame);
        void reply?.({ ok: true });
      } else if (m.op === "mine" && typeof m.nonce === "string") {
        this.#claims.get(m.nonce)?.(frame);
      }
    });
    return frame;
  }

  list(app?: AppId): Frame[] {
    return [...this.#frames.values()].filter((f) => app === undefined || f.app === app);
  }

  pending(app: AppId): PendingOpen | undefined {
    return this.#pending.get(app);
  }

  /** Keeps a file for the editor; a ready frame takes it at once. Answers whether it was handed to a frame now. */
  async open(app: OfficeApp, file: Omit<PendingOpen, "at">, frame?: Frame): Promise<{ delivered: boolean; frame?: Frame }> {
    const target = frame ?? this.mostRecent(app.id, true);
    if (target?.state?.ready === true) {
      await this.#send(target, file);
      return { delivered: true, frame: target };
    }
    this.#pending.set(app.id, { ...file, at: this.o.now?.() ?? Date.now() });
    return { delivered: false, ...(target !== undefined ? { frame: target } : {}) };
  }

  /** A frame whose editor is up takes the file waiting for its editor, if one is. */
  async deliver(frame: Frame): Promise<void> {
    const p = this.#pending.get(frame.app);
    if (p === undefined) return;
    this.#pending.delete(frame.app);
    try {
      await this.#send(frame, p);
    } catch {
      // The frame went before it took it: kept for the next one.
      if (!this.#pending.has(frame.app)) this.#pending.set(frame.app, p);
    }
  }

  async #send(frame: Frame, file: Omit<PendingOpen, "at">): Promise<void> {
    const msg: ToPanel = { op: "open", name: file.name, ...(file.path !== undefined ? { path: file.path } : {}) };
    await frame.channel.request(msg, file.bytes, { timeoutMs: RELAY_TIMEOUT_MS });
  }

  /** The frame of this editor the person used last; with `readyFirst`, one whose editor is up wins over one that isn't. */
  mostRecent(app: AppId, readyFirst = false): Frame | undefined {
    const score = (f: Frame) => (readyFirst && f.state?.ready === true ? 2 : 0) + (f.state?.hidden === false ? 1 : 0);
    return this.list(app).sort((a, b) => score(b) - score(a) || (b.state?.activeAt ?? 0) - (a.state?.activeAt ?? 0))[0];
  }

  /** The frame a bot's call goes to: the one on the calling session's tab when there is one (it claims the call when it
   *  hears `WHO_EVENT` with that session; sent inside the tool call so the app tells each frame whose call it is), else
   *  the one used last. */
  async choose(app: AppId): Promise<Frame | undefined> {
    const frames = this.list(app);
    if (frames.length === 0) return undefined;
    if (this.o.send === undefined) return this.mostRecent(app, true);
    const nonce = `w${++this.#seq}-${Math.random().toString(36).slice(2, 10)}`;
    const claimed = new Promise<Frame | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), this.o.claimWaitMs ?? CLAIM_WAIT_MS);
      this.#claims.set(nonce, (f) => {
        if (f.app !== app) return;
        clearTimeout(timer);
        resolve(f);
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
