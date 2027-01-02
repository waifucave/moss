// The person's own app watching and driving ANOTHER computer's screen, through this engine (A): protocol `screen.ts`,
// "The person's own app watching ANOTHER computer". Engine A calls computer B's `screen.displays` and `screen.watch`
// as the person through the one door (links/as-person.ts), takes B's `screen.stream` link stream as it arrives, opens `screen.control` to B, and
// carries both to the app's view over a duplex the app side gave it (`attach`: the engine's core streams, `hub-port.ts`):
//
//   B screen.stream --frames, unchanged--> A --downlink--> app view        (kind 5 frames added: cursor events)
//   B screen.stream <--acks, unchanged---- A <--uplink---- app view        (kind 6 frames: input)
//   B screen.control <--input lines------- A
//   B screen.control ---cursor lines-----> A
//
// A holds no picture: a frame is bytes it cuts by their own length and passes on. A downlink that backs up has its deltas
// dropped until the next keyframe (B is told with an ack, bit 0, and the dropped frames are acknowledged so B's window
// moves). When A's link to B goes down, the app's view hears a failed `ended` frame.
import { z } from "zod";
import { ScreenAway, ScreenRemoteAgain, ScreenControlClip, ScreenControlEvent, ScreenControlMark, ScreenControlNotice, ScreenControlStats, ScreenInput, ScreenViewerClip, ScreenViewerNote, ScreenDisplay, ScreenOs, SCREEN_FRAME_EVENT, SCREEN_FRAME_INPUT, SCREEN_REMOTE_ATTACH_MS, SCREEN_CONTROL_LABEL, SCREEN_STREAM_LABEL, SCREEN_CONTROL_LINE_MAX } from "@waifucave/moss-protocol";
import { randomBytes } from "node:crypto";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkStream, LinkTransport } from "../contracts/link-transport";
import { encodeStreamFrame, STREAM_FRAME_VERSION, STREAM_HEADER_BYTES, STREAM_MAX_PAYLOAD } from "../browser/stream";
import type { AsPerson } from "../links/as-person";
import { encodeScreenAck } from "./ack";
import { ClipReader, clipBytes, type Clip } from "./clip";
import { LineReader } from "./host";
import { reportWords } from "./report";
import { FRAME_KIND, peekFrame } from "./wire";

export type ScreenRemoteErrorCode = "not_found" | "offline" | "refused" | "failed" | "closed";

export class ScreenRemoteError extends Error {
  constructor(readonly code: ScreenRemoteErrorCode, message: string) {
    super(message);
    this.name = "ScreenRemoteError";
  }
}

const utf8 = new TextEncoder();
const KIND_ACK = 4;
/** An uplink frame's payload is at most this: an input is a small JSON object, an ack none. */
const UPLINK_PAYLOAD_MAX = 64 * 1024;

/** One frame of the screen link's format with a JSON payload: the header (version 1, `kind`, flags 0, timestamp 0), then the JSON. */
export function encodeJsonFrame(kind: number, value: unknown): Uint8Array {
  const payload = utf8.encode(JSON.stringify(value));
  const out = new Uint8Array(STREAM_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, STREAM_FRAME_VERSION);
  view.setUint8(1, kind);
  view.setUint32(12, payload.byteLength);
  out.set(payload, STREAM_HEADER_BYTES);
  return out;
}

/** Cuts bytes that come in any pieces into whole frames of the format, by each frame's own length. A length over `max` throws. */
export class FrameSplitter {
  private buf = new Uint8Array(0);

  constructor(private readonly max = STREAM_MAX_PAYLOAD) {}

  push(bytes: Uint8Array): Uint8Array[] {
    const all = new Uint8Array(this.buf.byteLength + bytes.byteLength);
    all.set(this.buf, 0);
    all.set(bytes, this.buf.byteLength);
    const out: Uint8Array[] = [];
    let at = 0;
    while (all.byteLength - at >= STREAM_HEADER_BYTES) {
      const length = new DataView(all.buffer, at, STREAM_HEADER_BYTES).getUint32(12);
      if (length > this.max) throw new Error(`a frame's payload is at most ${this.max} bytes`);
      const end = at + STREAM_HEADER_BYTES + length;
      if (end > all.byteLength) break;
      out.push(all.slice(at, end));
      at = end;
    }
    this.buf = all.slice(at);
    return out;
  }
}

export interface ScreenRemoteOptions {
  transport: Pick<LinkTransport, "connect" | "onStream" | "watch">;
  /** The device of a computer by its name (the person's own list), or undefined. */
  deviceOf(computer: string): string | undefined;
  /** The person's own call there (links/as-person.ts). */
  call: AsPerson;
  /** Puts what the person copied on B on this computer's clipboard; without it B is not told that this viewer takes any. */
  copy?: (clip: Clip) => Promise<void>;
  /** How many live screens of other computers are watched here changed (stills don't count). */
  watched?(count: number): void;
  now?: () => number;
  newId?: () => string;
  log?(line: string): void;
  /** How long B's video stream may take to arrive after B's answer. */
  streamWaitMs?: number;
  /** How long a session waits for its app view to attach. */
  attachMs?: number;
  /** The downlink's unwritten bytes past which deltas are dropped. */
  backlogMax?: number;
}

interface Session {
  id: string;
  owner: string | number;
  /** What a plugin component of the owner's window must name to open the session's streams, and the one plugin that may. */
  viewer: string;
  viewerPlugin: string | undefined;
  computer: string;
  device: string;
  /** B's own id for it (what its `screen.stop` takes). */
  remote: string;
  display: number;
  stills: boolean;
  video: LinkStream;
  control: LinkStream | undefined;
  port: LinkStream | undefined;
  /** What is held for the app view until it attaches: B's config, then what came since. */
  held: Uint8Array[];
  heldBytes: number;
  config: Uint8Array | undefined;
  backlog: number;
  needKey: boolean;
  /** Dropped frames since the last one sent, the first of which asked B for a keyframe. */
  asked: boolean;
  attachTimer: ReturnType<typeof setTimeout> | undefined;
  offs: Unsubscribe[];
  done: boolean;
  lines: LineReader;
  clip: ClipReader;
  uplink: FrameSplitter;
  /** B's bytes cut into frames. */
  split: FrameSplitter;
}

/** The computer's lines about the session itself (its notice, how it runs, a mark's answer), or undefined for anything else. */
function aboutSession(value: unknown): ScreenControlNotice | ScreenControlStats | ScreenControlMark | undefined {
  for (const schema of [ScreenControlNotice, ScreenControlStats, ScreenControlMark]) {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

const WatchAnswer = z.object({
  stream: z.string().min(1).max(128),
  display: z.number().int(),
  window: z.number().int().min(1).max(8),
  relayed: z.literal(true).optional(),
  mode: z.literal("stills").optional(),
});

export class ScreenRemote {
  private readonly sessions = new Map<string, Session>();
  /** B's video streams that arrived before the answer that names them was read: by `<device>|<stream>`. */
  private readonly early = new Map<string, { stream: LinkStream; timer: ReturnType<typeof setTimeout> }>();
  private readonly waiting = new Map<string, (stream: LinkStream) => void>();
  /** `<computer>|<display>` of a watch under way (its session isn't registered yet). */
  private readonly stopping = new Map<string, Promise<unknown>>();
  private readonly watching = new Set<string>();
  private readonly endedFns = new Set<(session: string) => void>();
  private readonly newId: () => string;
  private readonly offs: Unsubscribe[] = [];
  private closed = false;

  constructor(private readonly o: ScreenRemoteOptions) {
    this.newId = o.newId ?? (() => `sr_${randomBytes(9).toString("base64url")}`);
    this.offs.push(o.transport.onStream(SCREEN_STREAM_LABEL, (stream, meta, from) => this.onVideoStream(stream, meta, from)));
    this.offs.push(o.transport.watch((view) => { if (!view.up) this.deviceGone(view.peer); }));
  }

  /** The displays of `computer`, as it lists them. */
  async displays(computer: string): Promise<{ displays: z.infer<typeof ScreenDisplay>[]; reason?: string; os?: ScreenOs; away?: string[] }> {
    const result = await this.call(computer, "screen.displays", {});
    const parsed = z.object({ displays: z.array(ScreenDisplay).max(64), reason: z.string().max(256).optional(), os: ScreenOs.optional(), away: ScreenAway.optional().catch(undefined) }).safeParse(result);
    if (!parsed.success) throw new ScreenRemoteError("failed", `${computer} answered the displays in a form this one doesn't read`);
    const { displays, reason, os, away } = parsed.data;
    return { displays, ...(reason !== undefined ? { reason } : {}), ...(os !== undefined ? { os } : {}), ...(away !== undefined ? { away } : {}) };
  }

  /** Watches `computer`'s one display, or with `main` its main one; with none or several nothing is watched, and what it said of them is the answer. */
  async watchOnly(owner: string | number, a: { computer: string; main?: true; preview?: boolean; maxKbps?: number; window?: number; codecs?: string[]; viewerPlugin?: string }) {
    const listed = await this.displays(a.computer);
    const only = (a.main === true ? listed.displays.find((d) => d.main) : undefined) ?? listed.displays[0];
    if (only === undefined || (listed.displays.length > 1 && a.main !== true)) return listed;
    const { displays: _one, reason: _none, ...about } = listed;
    return { ...await this.watch(owner, { ...a, display: only.id }), only, ...about };
  }

  /** Starts watching `computer`'s `display`: B's answer, its stream taken, its control stream opened. The app view then `attach`es. */
  async watch(owner: string | number, a: { computer: string; display: number; preview?: boolean; maxKbps?: number; window?: number; codecs?: string[]; viewerPlugin?: string }): Promise<{ session: string; viewer: string; stream: string; computer: string; display: number; window: number; relayed?: true; mode?: "stills" }> {
    if (this.closed) throw new ScreenRemoteError("closed", "this environment's screen control is closing");
    const device = this.o.deviceOf(a.computer);
    if (device === undefined) throw new ScreenRemoteError("not_found", `no environment named ${a.computer}`);
    // One view of a display at a time from this computer: the other computer answers a second watch with the same session and opens
    // no second stream, so asking again would break the first view. Refused cleanly, the first view untouched.
    const key = `${a.computer}|${a.display}`;
    if (this.watching.has(key) || [...this.sessions.values()].some((x) => x.computer === a.computer && x.display === a.display)) {
      throw new ScreenRemoteError("refused", `${a.computer}'s display ${a.display} is already being watched from this computer: stop that view first`);
    }
    this.watching.add(key);
    try {
      // Take over may immediately follow a preview. Wait for the old stream to be
      // retired before asking the host for the same display again.
      const stop = this.stopping.get(key);
      if (stop) await stop;
      if (this.closed || this.o.deviceOf(a.computer) !== device) throw new ScreenRemoteError("closed", "The environment disconnected.");
      return await this.watchOne(owner, a, device);
    } finally {
      this.watching.delete(key);
    }
  }

  private async watchOne(owner: string | number, a: { computer: string; display: number; preview?: boolean; maxKbps?: number; window?: number; codecs?: string[]; viewerPlugin?: string }, device: string): Promise<{ session: string; viewer: string; stream: string; computer: string; display: number; window: number; relayed?: true; mode?: "stills" }> {
    const raw = await this.call(a.computer, "screen.watch", { display: a.display, ...(a.preview ? { preview: true } : {}), ...(a.maxKbps !== undefined ? { maxKbps: a.maxKbps } : {}), ...(a.window !== undefined ? { window: a.window } : {}), ...(a.codecs !== undefined && a.codecs.length > 0 ? { codecs: a.codecs } : {}) });
    const answer = WatchAnswer.safeParse(raw);
    if (!answer.success) throw new ScreenRemoteError("failed", `${a.computer} answered the watch in a form this one doesn't read`);
    const remote = answer.data.stream;
    const stopB = (): void => void this.call(a.computer, "screen.stop", { stream: remote }).catch(() => undefined);
    let video: LinkStream;
    try {
      video = await this.videoStream(device, remote);
    } catch (e) {
      stopB();
      throw e;
    }
    let control: LinkStream | undefined;
    try {
      if (!a.preview) {
        const link = await this.o.transport.connect(device);
        control = link.openStream(SCREEN_CONTROL_LABEL, "control", { stream: remote });
      }
    } catch {
      // Input and the cursor are missing; the picture still comes.
      control = undefined;
    }
    const id = this.newId();
    const s: Session = {
      id, owner, viewer: randomBytes(16).toString("base64url"), viewerPlugin: a.viewerPlugin, computer: a.computer, device, remote, display: answer.data.display, stills: answer.data.mode !== undefined, video, control, port: undefined, held: [], heldBytes: 0, config: undefined, backlog: 0, needKey: false, asked: false,
      attachTimer: undefined, offs: [], done: false, lines: new LineReader(SCREEN_CONTROL_LINE_MAX), clip: new ClipReader(), uplink: new FrameSplitter(UPLINK_PAYLOAD_MAX), split: new FrameSplitter(),
    };
    this.sessions.set(id, s);
    this.tellWatched();
    s.offs.push(video.onData((bytes) => this.onVideoData(s, bytes)));
    s.offs.push(video.onEnd(() => this.finish(s, "B ended the stream", false, "stopped")));
    if (control !== undefined) {
      s.offs.push(control.onData((bytes) => this.onControlData(s, bytes)));
      s.offs.push(control.onEnd(() => { s.control = undefined; }));
    }
    s.attachTimer = setTimeout(() => this.finish(s, "the app's view didn't attach in time", true, "failed"), this.o.attachMs ?? SCREEN_REMOTE_ATTACH_MS);
    (s.attachTimer as { unref?: () => void }).unref?.();
    return {
      session: id, viewer: s.viewer, stream: remote, computer: a.computer, display: answer.data.display, window: answer.data.window,
      ...(answer.data.relayed ? { relayed: true as const } : {}), ...(answer.data.mode ? { mode: "stills" as const } : {}),
    };
  }

  /** The app view's duplex (its two core streams): the downlink is written to, the uplink read. Once per session. */
  attach(session: string, port: LinkStream): void {
    const s = this.sessions.get(session);
    if (s === undefined || s.done) {
      port.abort("no such screen session");
      throw new ScreenRemoteError("not_found", "no such screen session");
    }
    if (s.port !== undefined) {
      port.abort("this screen session already has its view");
      throw new ScreenRemoteError("refused", "this screen session already has its view");
    }
    if (s.attachTimer !== undefined) clearTimeout(s.attachTimer);
    s.attachTimer = undefined;
    s.port = port;
    s.offs.push(port.onData((bytes) => this.onUplink(s, bytes)));
    s.offs.push(port.onEnd(() => this.finish(s, "the app's view ended", true, undefined)));
    // What came before the view: B's config, then what followed, in order.
    const held = s.held.splice(0);
    s.heldBytes = 0;
    for (const f of held) this.toApp(s, f);
  }

  /** `screen.remote.stop`: the owner's own session; both sides end. */
  stop(owner: string | number, session: string): void {
    const s = this.sessions.get(session);
    if (s === undefined || s.owner !== owner) throw new ScreenRemoteError("not_found", "no such screen session");
    this.finish(s, "stopped", true, "stopped");
  }

  /** The app connection `owner` closed: its sessions end. */
  closeOwner(owner: string | number): void {
    for (const s of [...this.sessions.values()]) if (s.owner === owner) this.finish(s, "the app's connection closed", true, undefined);
  }

  /** Hears each session that ends, once, by its id (the view's streams close with it: `RemoteHubPorts`). */
  onEnded(fn: (session: string) => void): Unsubscribe {
    this.endedFns.add(fn);
    return () => this.endedFns.delete(fn);
  }

  /** The owner of a session (the app connection that started it), for a door that attaches its streams. */
  ownerOf(session: string): string | number | undefined {
    return this.sessions.get(session)?.owner;
  }

  /** What a plugin component must show to open a session's streams (`watch`'s `viewer`), and the one plugin that may. */
  viewerOf(session: string): { token: string; plugin: string | undefined } | undefined {
    const s = this.sessions.get(session);
    return s === undefined ? undefined : { token: s.viewer, plugin: s.viewerPlugin };
  }

  list(): { session: string; computer: string; attached: boolean; backlog: number }[] {
    return [...this.sessions.values()].map((s) => ({ session: s.id, computer: s.computer, attached: s.port !== undefined, backlog: s.backlog }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const off of this.offs.splice(0)) off();
    for (const s of [...this.sessions.values()]) this.finish(s, "the engine is closing", true, "stopped");
    for (const e of this.early.values()) {
      clearTimeout(e.timer);
      e.stream.abort("the engine is closing");
    }
    this.early.clear();
  }

  // -----------------------------------------------------------------------------------------------

  /** One call to `computer` as the person; the result B's method answered. */
  private async call(computer: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.o.deviceOf(computer) === undefined) throw new ScreenRemoteError("not_found", `no environment named ${computer}`);
    try {
      return await this.o.call(computer, method, params);
    } catch (e) {
      const code = e instanceof ContractError ? e.code : undefined;
      throw new ScreenRemoteError(code === "offline" || code === "computer_offline" ? "offline" : code === "refused" ? "refused" : "failed", e instanceof Error ? e.message : String(e));
    }
  }

  /** B's `screen.stream` named `stream`, from the device `device`: it may already have come, or comes soon. */
  private videoStream(device: string, stream: string): Promise<LinkStream> {
    const key = `${device}|${stream}`;
    const got = this.early.get(key);
    if (got !== undefined) {
      clearTimeout(got.timer);
      this.early.delete(key);
      return Promise.resolve(got.stream);
    }
    return new Promise<LinkStream>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(key);
        reject(new ScreenRemoteError("failed", "the other environment's screen stream didn't arrive"));
      }, this.o.streamWaitMs ?? 10_000);
      (timer as { unref?: () => void }).unref?.();
      this.waiting.set(key, (s) => {
        clearTimeout(timer);
        resolve(s);
      });
    });
  }

  private onVideoStream(stream: LinkStream, meta: unknown, from: string): void {
    const m = z.object({ stream: z.string().min(1).max(128) }).safeParse(meta);
    if (!m.success || this.closed) {
      stream.abort("not a screen stream this environment asked for");
      return;
    }
    const key = `${from}|${m.data.stream}`;
    const waiter = this.waiting.get(key);
    if (waiter !== undefined) {
      this.waiting.delete(key);
      waiter(stream);
      return;
    }
    // Before the answer that names it was read: kept a moment, and one that nobody claims is let go. A second one under the same name
    // replaces the first, which is aborted and its timer cleared.
    const older = this.early.get(key);
    if (older !== undefined) {
      clearTimeout(older.timer);
      older.stream.abort("replaced by a newer stream of the same name");
      this.early.delete(key);
    }
    const timer = setTimeout(() => {
      this.early.delete(key);
      stream.abort("no screen watch of this environment's named it");
    }, this.o.streamWaitMs ?? 10_000);
    (timer as { unref?: () => void }).unref?.();
    this.early.set(key, { stream, timer });
  }

  private deviceGone(device: string): void {
    for (const s of [...this.sessions.values()]) if (s.device === device) this.finish(s, "the environment went away", false, "failed");
  }

  /** B's bytes: whole frames, passed to the app's view. */
  private onVideoData(s: Session, bytes: Uint8Array): void {
    if (s.done) return;
    let frames: Uint8Array[];
    try {
      frames = s.split.push(bytes);
    } catch {
      this.finish(s, "the other environment's stream broke", true, "failed");
      return;
    }
    for (const f of frames) this.fromB(s, f);
  }

  private fromB(s: Session, frame: Uint8Array): void {
    const head = peekFrame(frame);
    if (head === undefined) return;
    if (head.kind === FRAME_KIND.config) s.config = frame;
    // Sound that waits is worth nothing.
    if (head.kind === FRAME_KIND.sound && (s.port === undefined || s.backlog > 1024 * 1024)) return;
    if (s.port === undefined) {
      this.hold(s, frame, head.kind, head.key);
      return;
    }
    if (head.kind === FRAME_KIND.frame) {
      // A downlink that has backed up: deltas wait for a keyframe (and so does a keyframe while it is still full).
      if (s.backlog > (this.o.backlogMax ?? 4 * 1024 * 1024) && (!head.key || s.backlog > (this.o.backlogMax ?? 4 * 1024 * 1024))) s.needKey = true;
      if (s.needKey && !head.key) {
        this.dropped(s, head.timestamp);
        return;
      }
      if (s.needKey && head.key && s.backlog > (this.o.backlogMax ?? 4 * 1024 * 1024) / 4) {
        this.dropped(s, head.timestamp);
        return;
      }
      if (head.key) {
        s.needKey = false;
        s.asked = false;
      }
    }
    this.toApp(s, frame);
    if (head.kind === FRAME_KIND.ended) this.finish(s, "ended", false, undefined);
  }

  /** Kept for the view that hasn't attached: the config, and what came after the last keyframe, bounded. */
  private hold(s: Session, frame: Uint8Array, kind: number, key: boolean): void {
    if (kind === FRAME_KIND.frame && key) s.held = s.held.filter((f) => peekFrame(f)?.kind !== FRAME_KIND.frame);
    s.held.push(frame);
    s.heldBytes += frame.byteLength;
    if (s.heldBytes > 8 * 1024 * 1024) {
      // Too much waiting: only the config is kept, and a keyframe is asked of B.
      s.held = s.config === undefined ? [] : [s.config];
      s.heldBytes = s.config?.byteLength ?? 0;
      s.needKey = true;
      this.askKey(s, 0);
    }
  }

  private dropped(s: Session, timestamp: number): void {
    // The frame is acknowledged to B so its window moves; the first one of a run also asks for a keyframe.
    this.askKey(s, timestamp);
  }

  private askKey(s: Session, timestamp: number): void {
    const ask = !s.asked;
    s.asked = true;
    s.video.write(encodeScreenAck(timestamp, { needKeyframe: ask })).catch(() => undefined);
  }

  /** Bytes to the app's view, counted until it takes them. */
  private toApp(s: Session, frame: Uint8Array): void {
    const port = s.port;
    if (port === undefined || s.done) return;
    s.backlog += frame.byteLength;
    port.write(frame).then(
      () => { s.backlog -= frame.byteLength; },
      () => {
        s.backlog -= frame.byteLength;
        this.finish(s, "the app's view can't be written to", true, undefined);
      },
    );
  }

  /** B's control lines: the cursor and its shapes, as kind 5 frames. */
  private onControlData(s: Session, bytes: Uint8Array): void {
    let lines: string[];
    try {
      lines = s.lines.push(bytes);
    } catch {
      s.control?.abort("a control line is too long");
      s.control = undefined;
      return;
    }
    for (const line of lines) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      // The cursor and its shapes, and the computer's one plain line for the person (`ScreenControlNotice`: control needs Accessibility there).
      const part = ScreenControlClip.safeParse(value);
      if (part.success) {
        const clip = s.clip.push(part.data);
        if (clip !== undefined && s.port !== undefined && this.o.copy !== undefined) {
          this.o.log?.(`remote screen ${s.id} of ${s.computer}: ${clip.type === "png" ? "a picture" : "text"} copied there, ${clipBytes(clip.data)} bytes`);
          this.o.copy(clip).catch(() => this.toApp(s, encodeJsonFrame(SCREEN_FRAME_EVENT, { ev: "notice", text: "What you copied there couldn't be put on this environment's clipboard.", brief: true })));
        }
        continue;
      }
      const ev = ScreenControlEvent.safeParse(value);
      const body = ev.success ? ev.data : aboutSession(value);
      if (body === undefined) continue;
      // A cursor move over a backed-up downlink is not worth keeping: the next one comes.
      if (body.ev === "cursor" && s.backlog > (this.o.backlogMax ?? 4 * 1024 * 1024) / 4) continue;
      const frame = encodeJsonFrame(SCREEN_FRAME_EVENT, body);
      if (s.port === undefined) {
        if (s.heldBytes < 1024 * 1024) {
          s.held.push(frame);
          s.heldBytes += frame.byteLength;
        }
      } else this.toApp(s, frame);
    }
  }

  /** The app view's bytes: acks go on to B as they are, inputs to B's control stream as JSON lines. */
  private onUplink(s: Session, bytes: Uint8Array): void {
    let frames: Uint8Array[];
    try {
      frames = s.uplink.push(bytes);
    } catch {
      this.finish(s, "the app's view sent a bad frame", true, "failed");
      return;
    }
    for (const f of frames) {
      const view = new DataView(f.buffer, f.byteOffset, f.byteLength);
      if (view.getUint8(0) !== STREAM_FRAME_VERSION) continue;
      const kind = view.getUint8(1);
      if (kind === KIND_ACK) {
        s.video.write(f.slice(0, STREAM_HEADER_BYTES)).catch(() => undefined);
      } else if (kind === SCREEN_FRAME_INPUT) {
        let value: unknown;
        try {
          value = JSON.parse(new TextDecoder().decode(f.subarray(STREAM_HEADER_BYTES)));
        } catch {
          continue;
        }
        const again = ScreenRemoteAgain.safeParse(value);
        if (again.success) {
          // This view's decoder failed: B is asked again, and its stream goes on in what is named now. An answer that never comes leaves the last picture up.
          this.o.log?.(`remote screen ${s.id} of ${s.computer}: this view can't decode its video, asked again with ${again.data.codecs.join(", ") || "H.264 Baseline alone"}`);
          this.call(s.computer, "screen.watch", { display: s.display, ...(again.data.codecs.length > 0 ? { codecs: again.data.codecs } : {}) }).catch((e: unknown) => this.finish(s, e instanceof Error ? e.message : "the video can't be shown here", true, "failed"));
          continue;
        }
        const input = ScreenInput.safeParse(value);
        const note = input.success ? undefined : ScreenViewerNote.safeParse(value);
        const clip = input.success || note?.success ? undefined : ScreenViewerClip.safeParse(value);
        const line = input.success ? input.data : note?.success ? note.data : clip?.success ? clip.data : undefined;
        if (line === undefined || (line.kind === "clips" && this.o.copy === undefined)) continue;
        if (line.kind === "report") this.o.log?.(`remote screen ${s.id} of ${s.computer}: ${reportWords(line)}`);
        if (s.control === undefined) continue;
        s.control.write(utf8.encode(`${JSON.stringify(line)}\n`)).catch(() => undefined);
      }
    }
  }

  private tellWatched(): void {
    this.o.watched?.([...this.sessions.values()].filter((s) => !s.stills).length);
  }

  /** Ends a session: B stopped when `tellB`, the app's view told (an `ended` frame with `reason`, when there is one), every stream ended. */
  private finish(s: Session, why: string, tellB: boolean, reason: "stopped" | "failed" | undefined): void {
    if (s.done) return;
    s.done = true;
    this.sessions.delete(s.id);
    this.tellWatched();
    if (s.attachTimer !== undefined) clearTimeout(s.attachTimer);
    for (const off of s.offs.splice(0)) off();
    const port = s.port;
    if (port !== undefined && reason !== undefined) {
      port.write(encodeStreamFrame({ kind: "ended", reason, message: why.slice(0, 200) })).catch(() => undefined);
    }
    port?.end();
    s.control?.end();
    s.video.end();
    if (tellB) {
      const key = `${s.computer}|${s.display}`;
      const stop = this.call(s.computer, "screen.stop", { stream: s.remote }).catch(() => undefined);
      this.stopping.set(key, stop);
      void stop.then(() => { if (this.stopping.get(key) === stop) this.stopping.delete(key); });
    }
    for (const fn of [...this.endedFns]) {
      try {
        fn(s.id);
      } catch {
        // a listener's own failure
      }
    }
    this.o.log?.(`remote screen ${s.id} of ${s.computer} ended: ${why}`);
  }
}
