// The screen link's frame format, as a viewer reads and writes it (protocol `screen.ts`; the browser stream's header, `packages/core/src/browser/stream.ts`):
// a 16-byte header (version 1, kind, flags, reserved, an i64 timestamp in microseconds, a u32 payload length), then the payload.
// Both the MOSS Code plugin and MOSS's window use this one reader and writer.
// It imports the protocol's TYPES only: MOSS's window bundles this, and the protocol's root pulls in every schema. The few constants it needs
// are written here, and a test holds each to the protocol's own.
import type { ScreenCodec, ScreenControlEvent, ScreenControlMark, ScreenControlStats, ScreenInput, ScreenLimit, ScreenRemoteAgain, ScreenSoundApp, ScreenViewerClip, ScreenViewerNote } from "@waifucave/moss-protocol";

export const FRAME_VERSION = 1;
export const FRAME_HEADER_BYTES = 16;
/** A frame's payload is at most this: a longer one is a broken stream. */
export const FRAME_PAYLOAD_MAX = 16 * 1024 * 1024;
export const FRAME_KIND = { config: 1, frame: 2, ended: 3, ack: 4, event: 5, input: 6, sound: 7 } as const;
/** What a viewer says while the session is relayed (`SCREEN_RELAY_NOTICE`). */
export const RELAY_NOTICE = "Less detail: the connection goes through a relay";
/** The most text one `text` input carries, in UTF-16 code units (`SCREEN_TEXT_MAX`). */
export const TEXT_MAX = 1024;
/** An ack's flags bit 0: "I need a keyframe". A frame's flags bit 0: it is a keyframe. */
export const FLAG_KEYFRAME = 1;
/** The most a notice line shows, in UTF-16 code units (`ScreenControlNotice`'s own limit). */
export const NOTICE_MAX = 256;

/** The most apps listed whose sound can be had (`SCREEN_SOUND_APPS_MAX`). */
export const SOUND_APPS_MAX = 12;

const utf8 = new TextEncoder();
const text = new TextDecoder();

export type Config = { codec: "h264" | "hevc" | "vp8" | "jpeg"; width: number; height: number; codecString: string };
export type Ended = { reason: "stopped" | "closed" | "failed"; message?: string };

/** One frame as the viewer reads it. `timestamp` is the exact i64 of the header, echoed unchanged in an ack. */
export type ScreenFrame =
  | { kind: "config"; config: Config }
  | { kind: "frame"; key: boolean; timestamp: bigint; data: Uint8Array }
  | { kind: "ended"; ended: Ended }
  /** One Opus packet of what the computer plays (`SCREEN_FRAME_SOUND`). */
  | { kind: "sound"; timestamp: bigint; data: Uint8Array }
  | { kind: "event"; event: ScreenControlEvent }
  /** The computer's one plain line for the person (`ScreenControlNotice`): control needs Accessibility there. */
  | { kind: "notice"; text: string; brief?: true; over?: true }
  /** How the session runs, once a second (`ScreenControlStats`), and the answer to a mark (`ScreenControlMark`). */
  | { kind: "stats"; stats: ScreenControlStats }
  | { kind: "mark"; mark: ScreenControlMark };

/** Which of the videos a viewer names (`SCREEN_CODECS`) a config's is; undefined: H.264 Baseline, or no video. */
export const betterCodec = (c: Config): ScreenCodec | undefined => (c.codec === "hevc" ? "hevc" : c.codec === "h264" && /^avc1\.64/i.test(c.codecString) ? "h264-high" : undefined);

const PATHS = ["lan", "direct", "relay"] as const;
const LIMITS: readonly ScreenLimit[] = ["relay", "shared", "preview", "encoder", "link", "busy", "quiet"];

/** Cuts bytes that arrive in any pieces into whole frames. A broken frame throws; a frame of a kind this viewer doesn't know is skipped. */
export class FrameReader {
  private buf = new Uint8Array(0);

  push(bytes: Uint8Array): ScreenFrame[] {
    const all = new Uint8Array(this.buf.byteLength + bytes.byteLength);
    all.set(this.buf, 0);
    all.set(bytes, this.buf.byteLength);
    const out: ScreenFrame[] = [];
    let at = 0;
    while (all.byteLength - at >= FRAME_HEADER_BYTES) {
      const view = new DataView(all.buffer, at, FRAME_HEADER_BYTES);
      const length = view.getUint32(12);
      if (view.getUint8(0) !== FRAME_VERSION) throw new Error("not a screen frame");
      if (length > FRAME_PAYLOAD_MAX) throw new Error(`a frame's payload is at most ${FRAME_PAYLOAD_MAX} bytes`);
      const end = at + FRAME_HEADER_BYTES + length;
      if (end > all.byteLength) break;
      const parsed = parse(view.getUint8(1), view.getUint8(2), view.getBigInt64(4), all.slice(at + FRAME_HEADER_BYTES, end));
      if (parsed !== undefined) out.push(parsed);
      at = end;
    }
    this.buf = all.slice(at);
    return out;
  }
}

function parse(kind: number, flags: number, timestamp: bigint, payload: Uint8Array): ScreenFrame | undefined {
  if (kind === FRAME_KIND.frame) return { kind: "frame", key: (flags & FLAG_KEYFRAME) !== 0, timestamp, data: payload };
  if (kind === FRAME_KIND.sound) return { kind: "sound", timestamp, data: payload };
  if (kind === FRAME_KIND.config) {
    const c = json(payload) as Partial<Config> | undefined;
    if (c === undefined || (c.codec !== "h264" && c.codec !== "hevc" && c.codec !== "vp8" && c.codec !== "jpeg")) throw new Error("a screen config this viewer can't read");
    const width = Number(c.width), height = Number(c.height);
    if (!(width > 0) || !(height > 0)) throw new Error("a screen config with no size");
    return { kind: "config", config: { codec: c.codec, width, height, codecString: typeof c.codecString === "string" ? c.codecString : c.codec } };
  }
  if (kind === FRAME_KIND.ended) {
    const e = json(payload) as { reason?: unknown; message?: unknown } | undefined;
    const reason = e?.reason === "closed" || e?.reason === "stopped" ? e.reason : "failed";
    return { kind: "ended", ended: typeof e?.message === "string" ? { reason, message: e.message.slice(0, 200) } : { reason } };
  }
  if (kind === FRAME_KIND.event) {
    const body = json(payload) as Record<string, unknown> | undefined;
    if (body !== undefined && body !== null && body.ev === "notice") return typeof body.text === "string" && body.text.length > 0 ? { kind: "notice", text: body.text.slice(0, NOTICE_MAX), ...(body.brief === true ? { brief: true as const } : {}), ...(body.over === true ? { over: true as const } : {}) } : undefined;
    if (body !== undefined && body !== null && body.ev === "stats") {
      const path = PATHS.find((p) => p === body.path);
      const limit = LIMITS.find((l) => l === body.limit);
      return path !== undefined && num(body.fps) && num(body.kbps) && num(body.maxKbps)
        ? { kind: "stats", stats: { ev: "stats", path, fps: body.fps, kbps: body.kbps, maxKbps: body.maxKbps, ...(limit !== undefined ? { limit } : {}), ...(body.locked === true ? { locked: true as const } : {}), ...(body.otherUser === true ? { otherUser: true as const } : {}), ...(body.clip === true ? { clip: true as const } : {}), ...(body.sound === true ? { sound: true as const } : {}), ...soundFromOf(body.soundFrom) } }
        : undefined;
    }
    if (body !== undefined && body !== null && body.ev === "mark") return num(body.id) && num(body.at) ? { kind: "mark", mark: { ev: "mark", id: body.id, at: body.at } } : undefined;
    const event = controlEvent(body);
    return event === undefined ? undefined : { kind: "event", event };
  }
  return undefined;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function sharpOf(v: unknown): { sharp?: { png: string; scale: number } } {
  const s = v as Record<string, unknown> | undefined | null;
  return s !== undefined && s !== null && typeof s.png === "string" && s.png.length > 0 && s.png.length <= 2 * 1024 * 1024 && num(s.scale) && s.scale > 1 && s.scale <= 8 ? { sharp: { png: s.png, scale: s.scale } } : {};
}

/** Whose sound can be had there, as the protocol's `soundFrom` says it; an app that isn't one is left out. */
function soundFromOf(v: unknown): Pick<ScreenControlStats, "soundFrom"> {
  const s = v as { apps?: unknown; gone?: unknown } | undefined | null;
  if (s === undefined || s === null || !Array.isArray(s.apps)) return {};
  const word = (x: unknown, max: number): x is string => typeof x === "string" && x.length > 0 && x.length <= max;
  const apps = (s.apps as (Partial<ScreenSoundApp> | null)[]).filter((a): a is ScreenSoundApp => word(a?.app, 256) && word(a?.name, 80)).slice(0, SOUND_APPS_MAX).map(({ app, name }) => ({ app, name }));
  return { soundFrom: { apps, ...(s.gone === true ? { gone: true as const } : {}) } };
}

/** A cursor event as the protocol's `ScreenControlEvent` says it, or undefined for anything else. */
function controlEvent(v: unknown): ScreenControlEvent | undefined {
  const e = v as Record<string, unknown> | undefined;
  if (e === undefined || e === null || typeof e.shapeId !== "string" || e.shapeId.length > 128) return undefined;
  if (e.ev === "cursor") return num(e.x) && num(e.y) ? { ev: "cursor", x: e.x, y: e.y, shapeId: e.shapeId } : undefined;
  if (e.ev === "cursorShape") {
    const h = e.hotspot as Record<string, unknown> | undefined;
    return typeof e.png === "string" && e.png.length <= 2 * 1024 * 1024 && h !== undefined && h !== null && num(h.x) && num(h.y)
      ? { ev: "cursorShape", shapeId: e.shapeId, png: e.png, hotspot: { x: h.x, y: h.y }, ...sharpOf(e.sharp) }
      : undefined;
  }
  return undefined;
}

function json(payload: Uint8Array): unknown {
  try {
    return JSON.parse(text.decode(payload));
  } catch {
    return undefined;
  }
}

function header(kind: number, flags: number, timestamp: bigint, length: number): Uint8Array {
  const out = new Uint8Array(FRAME_HEADER_BYTES + length);
  const view = new DataView(out.buffer);
  view.setUint8(0, FRAME_VERSION);
  view.setUint8(1, kind);
  view.setUint8(2, flags);
  view.setBigInt64(4, timestamp);
  view.setUint32(12, length);
  return out;
}

/** The viewer's ack for the frame stamped `timestamp`: kind 4, no payload; `needKeyframe` sets flags bit 0. */
export function encodeAck(timestamp: bigint, needKeyframe = false): Uint8Array {
  return header(FRAME_KIND.ack, needKeyframe ? FLAG_KEYFRAME : 0, timestamp, 0);
}

/** One input as the uplink's kind 6 frame (timestamp 0), its payload one JSON `ScreenInput` (or the viewer's own `ScreenViewerNote`). */
export function encodeInput(input: ScreenInput | ScreenViewerNote | ScreenViewerClip | ScreenRemoteAgain): Uint8Array {
  const payload = utf8.encode(JSON.stringify(input));
  const out = header(FRAME_KIND.input, 0, 0n, payload.byteLength);
  out.set(payload, FRAME_HEADER_BYTES);
  return out;
}
