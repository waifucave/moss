// The fakes the screen rows run on: a helper that speaks the real wire's bytes (so the codec is covered), and a link
// transport whose streams are in memory. No process, no screen, no network.
import type { LinkPath, LinkView } from "@waifucave/moss-protocol";
import type { Link, LinkPriority, LinkStream, LinkTransport } from "../../src/contracts/link-transport";
import { encodeStreamFrame, decodeStreamFrame } from "../../src/browser/stream";
import type { StreamChunk } from "../../src/browser/contract";
import type { HelperIo, HelperProcess, SpawnHelper } from "../../src/screen/helper";
import { encodeControl, encodeWire, WIRE_VIDEO, WireReader } from "../../src/screen/wire";

export const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
export const until = async (what: () => boolean, ms = 1000): Promise<void> => {
  const t0 = Date.now();
  while (!what()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await flush();
  }
};

export const MAIN = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true };
export const SIDE = { id: 2, x: 1440, y: 0, width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, scale: 1, main: false };

export type Op = Record<string, unknown> & { op: string };

/** What a stream frame of the helper looks like on the wire: video message, the frame's bytes inside. */
export const videoMessage = (frame: Uint8Array): Uint8Array => encodeWire(WIRE_VIDEO, frame);
export const configFrame = (width = 2880, height = 1800): Uint8Array => encodeStreamFrame({ kind: "config", codec: "h264", width, height, codecString: "avc1.640033" });
/** One packet of the computer's sound (`SCREEN_FRAME_SOUND`), as the helper writes it. */
export const soundFrame = (timestamp: number, opus = [9, 9], n = 0): Uint8Array => { const f = frameBytes(false, timestamp, opus); f[1] = 7; f[2] = n; return f; };
export const frameBytes = (key: boolean, timestamp: number, data = [0, 0, 0, 1, key ? 0x65 : 0x41, 7]): Uint8Array => encodeStreamFrame({ kind: "frame", key, timestamp, data: new Uint8Array(data) });

/** The helper's end of the wire, in memory: it answers `displays`, `start`, `stop` and `shutdown` as the real one does and records everything it was sent. */
export class FakeHelper {
  spawned = 0;
  readonly received: Op[] = [];
  displays: Record<string, unknown>[] = [MAIN, SIDE];
  /** `start` fails with this message (an `error` event, as the real helper's). */
  failStart: string | undefined;
  /** `start` is not answered until the test says (`event({ ev: "started" })`). */
  holdStart = false;
  /** Ops the helper records and never answers. */
  readonly deaf = new Set<string>();
  /** It reads and writes the clipboard, and says so. */
  clipboard = false;
  /** It can send what the computer plays, and says so. */
  sound = false;
  /** It can send one app's, and several at once, and says so. */
  appSounds = false;
  /** Said in the same moment as `ready`, as the real helper's first pointer is. */
  first: (Record<string, unknown> & { ev: string })[] = [];
  /** The helper never says `ready`. */
  silent = false;
  /** `spawn` throws (the program isn't there). */
  throwOnSpawn: string | undefined;
  /** Bytes are handed to the host in pieces of this size (the wire's reader must cope). */
  pieces: number | undefined;
  private io: HelperIo | undefined;
  private alive = false;
  private reader = new WireReader();
  /** A stream is running: `stop` then says so, as the real helper does (and says nothing otherwise). */
  running = false;

  readonly spawn: SpawnHelper = (io) => {
    if (this.throwOnSpawn !== undefined) throw new Error(this.throwOnSpawn);
    this.spawned++;
    this.io = io;
    this.alive = true;
    this.running = false;
    this.reader = new WireReader();
    const proc: HelperProcess = {
      write: (bytes) => {
        for (const m of this.reader.push(bytes)) {
          if (m.type === 0) this.onOp(JSON.parse(new TextDecoder().decode(m.payload)) as Op);
        }
      },
      kill: () => { if (this.io === io) this.exit(null); },
    };
    if (!this.silent) queueMicrotask(() => this.event({ ev: "ready", version: 1, pid: 4242, ...(this.clipboard ? { clipboard: true } : {}), ...(this.sound ? { sound: true } : {}), ...(this.appSounds ? { soundApps: true } : {}) }, ...this.first));
    return proc;
  };

  ops(op: string): Op[] {
    return this.received.filter((o) => o.op === op);
  }

  /** The helper's own event, as the wire carries it. */
  event(...evs: Record<string, unknown>[]): void {
    this.emit(new Uint8Array(Buffer.concat(evs.map((ev) => encodeControl(ev)))));
  }

  /** One stream frame as a video message. */
  video(frame: Uint8Array): void {
    this.emit(videoMessage(frame));
  }

  /** The helper ends: its process is gone. */
  exit(code: number | null): void {
    if (!this.alive) return;
    this.alive = false;
    this.io?.exit({ code });
  }

  private emit(bytes: Uint8Array): void {
    if (!this.alive) return;
    if (this.pieces === undefined) {
      this.io!.data(bytes);
      return;
    }
    for (let at = 0; at < bytes.byteLength; at += this.pieces) this.io!.data(bytes.subarray(at, at + this.pieces));
  }

  private onOp(op: Op): void {
    this.received.push(op);
    if (this.deaf.has(op.op)) return;
    switch (op.op) {
      case "displays":
        queueMicrotask(() => this.event({ ev: "displays", displays: this.displays }));
        break;
      case "start":
        // A stream still running is replaced, as the real helper does it: told with `stopped` (restarted), no ended frame.
        if (this.running) queueMicrotask(() => this.event({ ev: "stopped", reason: "restarted" }));
        if (this.failStart === undefined) this.running = true;
        if (this.holdStart) break;
        queueMicrotask(() => {
          if (this.failStart !== undefined) {
            this.event({ ev: "error", message: this.failStart });
            return;
          }
          this.event({ ev: "started", display: op.display, width: 2880, height: 1800, scale: 2, fps: op.fps, maxKbps: op.maxKbps, window: op.window, encoder: "fake", hardware: true });
        });
        break;
      case "stop":
        if (!this.running) break;
        this.running = false;
        queueMicrotask(() => {
          this.video(encodeStreamFrame({ kind: "ended", reason: "stopped" }));
          this.event({ ev: "stopped", reason: "requested" });
        });
        break;
      case "shutdown":
        const owner = this.io;
        queueMicrotask(() => { if (this.io === owner) this.exit(0); });
        break;
      default:
        break;
    }
  }
}

/** One side of a link stream. `ViewerSide` is what the computer opened to a viewer; `ComputerSide` what a viewer opened to the computer. */
abstract class MemStream implements LinkStream {
  readonly written: Uint8Array[] = [];
  ended = false;
  aborted: string | undefined;
  private dataFns = new Set<(b: Uint8Array) => void>();
  private endFns = new Set<(error?: Error) => void>();
  /** Writes resolve at once unless this is false: then they wait for `drain`. */
  auto = true;
  private pending: (() => void)[] = [];

  constructor(readonly id: string, readonly label: string, readonly priority: LinkPriority, readonly meta: unknown) {}

  write(chunk: Uint8Array): Promise<void> {
    if (this.ended || this.aborted !== undefined) return Promise.reject(new Error("closed"));
    this.written.push(chunk);
    if (this.auto) return Promise.resolve();
    return new Promise((resolve) => this.pending.push(resolve));
  }

  drain(): void {
    for (const r of this.pending.splice(0)) r();
  }

  end(): void {
    this.ended = true;
  }

  abort(reason?: string): void {
    this.aborted = reason ?? "aborted";
  }

  onData(fn: (b: Uint8Array) => void): () => void {
    this.dataFns.add(fn);
    return () => this.dataFns.delete(fn);
  }

  onEnd(fn: (error?: Error) => void): () => void {
    this.endFns.add(fn);
    return () => this.endFns.delete(fn);
  }

  /** The other side sends bytes. */
  push(bytes: Uint8Array): void {
    for (const fn of this.dataFns) fn(bytes);
  }

  /** The other side went away. */
  cut(): void {
    for (const fn of this.endFns) fn(new Error("closed"));
  }
}

/** The stream the computer opened to a viewer: what it wrote, decoded. */
export class ViewerStream extends MemStream {
  chunks(): StreamChunk[] {
    return this.written.map((b) => decodeStreamFrame(b));
  }
  kinds(): string[] {
    return this.chunks().map((c) => (c.kind === "frame" ? (c.key ? "key" : "delta") : c.kind));
  }
  lastEnded(): Extract<StreamChunk, { kind: "ended" }> | undefined {
    return this.chunks().reverse().find((c): c is Extract<StreamChunk, { kind: "ended" }> => c.kind === "ended");
  }
}

/** The app view's end of a remote screen session (the engine's core streams, as one duplex): what the engine wrote to it, and what the view sends. */
export class AppDuplex extends MemStream {
  constructor() {
    super("app", "screen.remote", "control", {});
  }
  /** The frames the engine wrote, whole, by their own lengths. */
  frames(): Uint8Array[] {
    const out: Uint8Array[] = [];
    const all = concat(this.written);
    let at = 0;
    while (all.byteLength - at >= 16) {
      const n = new DataView(all.buffer, all.byteOffset + at, 16).getUint32(12);
      out.push(all.slice(at, at + 16 + n));
      at += 16 + n;
    }
    return out;
  }
  /** The kinds of those frames: config, key, delta, ended, event. */
  kinds(): string[] {
    return this.frames().map((f) => {
      const k = f[1]!;
      return k === 1 ? "config" : k === 2 ? ((f[2]! & 1) === 1 ? "key" : "delta") : k === 3 ? "ended" : k === 5 ? "event" : `kind${k}`;
    });
  }
  /** The JSON of each event frame (kind 5). */
  events(): Record<string, unknown>[] {
    return this.frames().filter((f) => f[1] === 5).map((f) => JSON.parse(new TextDecoder().decode(f.subarray(16))) as Record<string, unknown>);
  }
  /** The view sends bytes up. */
  up(...frames: Uint8Array[]): void {
    for (const f of frames) this.push(f);
  }
}

/** A stream a viewer opened to the computer (`screen.control`): the viewer writes lines, the computer's lines are read back. */
export class ControlStream extends MemStream {
  lines(): Record<string, unknown>[] {
    return new TextDecoder().decode(concat(this.written)).split("\n").filter((l) => l.length > 0).map((l) => JSON.parse(l) as Record<string, unknown>);
  }
  /** The viewer writes input lines. */
  send(...objects: unknown[]): void {
    this.push(new TextEncoder().encode(objects.map((o) => `${typeof o === "string" ? o : JSON.stringify(o)}\n`).join("")));
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** The computer's link transport as the screen host sees it, with the viewers' devices on the other side. */
export class FakeTransport implements Pick<LinkTransport, "connect" | "watch" | "onStream"> {
  readonly streams: ViewerStream[] = [];
  readonly connected: string[] = [];
  offline = new Set<string>();
  /** The path each device's link runs on (none set: the link says none, as a direct one may). */
  readonly paths = new Map<string, LinkPath>();
  private watchers = new Set<(v: LinkView) => void>();
  private handlers = new Map<string, (stream: LinkStream, meta: unknown, from: string) => void>();

  async connect(peer: string): Promise<Link> {
    this.connected.push(peer);
    if (this.offline.has(peer)) throw new Error(`${peer} can't be reached`);
    return {
      peer,
      view: () => ({ peer, up: true, ...(this.paths.has(peer) ? { path: this.paths.get(peer) } : {}) }) as LinkView,
      request: async () => undefined as never,
      notify: () => {},
      openStream: (label: string, priority: LinkPriority, meta?: unknown) => {
        const s = new ViewerStream(`ls_${this.streams.length + 1}`, label, priority, meta);
        this.streams.push(s);
        return s;
      },
    };
  }

  watch(fn: (v: LinkView) => void): () => void {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  onStream(label: string, fn: (stream: LinkStream, meta: unknown, from: string) => void): () => void {
    this.handlers.set(label, fn);
    return () => this.handlers.delete(label);
  }

  /** A viewer's device opens a stream to this computer, as the link does for a paired device. */
  openFromViewer(label: string, meta: unknown, from: string): ControlStream {
    const s = new ControlStream(`in_${label}`, label, "control", meta);
    const fn = this.handlers.get(label);
    if (fn === undefined) throw new Error(`no ${label} handler`);
    fn(s, meta, from);
    return s;
  }

  /** The device's link moved to another path: the transport tells its watchers, as the link does. */
  linkPath(peer: string, path: LinkPath): void {
    this.paths.set(peer, path);
    for (const fn of this.watchers) fn({ peer, up: true, path } as LinkView);
  }

  linkDown(peer: string): void {
    for (const fn of this.watchers) fn({ peer, up: false } as LinkView);
  }

  hasHandler(label: string): boolean {
    return this.handlers.has(label);
  }
}
