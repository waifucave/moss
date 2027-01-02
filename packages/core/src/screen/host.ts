// The screen host: this computer's side of watching and driving a display from another of the person's devices
// (protocol `screen.ts` says what the calls and the two link streams are). It keeps ONE helper process (`moss-screen`,
// started when first needed, closed when idle) and at most ONE capture on it, shared by every device watching:
//
// * the helper's video frames go to each viewer's `screen.stream` link stream as the helper wrote them (the browser
//   stream's frame format); the config is kept for a viewer that joins late, which waits for a keyframe;
// * each viewer has its own ack window and write backlog, as the browser's tab streams do (`browser/stream.ts`): a viewer
//   that falls behind has deltas dropped and waits for a keyframe, a viewer that catches up asks for one, and a viewer's
//   ack with flags bit 0 asks for one at once. A slow viewer never holds back a fast one: the helper is told a frame
//   arrived when the FIRST viewer that was sent it says so (or at once when no viewer was sent it), and its bitrate
//   ceiling is the lowest any viewer can take;
// * a viewer's input arrives on its `screen.control` link stream, in display points, and goes to the helper in global
//   points; the helper's cursor events go back the same way;
// * the capture stops when its last viewer leaves, its link goes down or its device is revoked, and the helper is shut
//   down a while after (its cursor poll isn't free).
//
// The device a call is for comes only from the authenticated link (the caller's `device`, a stream's `from`).
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  SCREEN_CODECS, type ScreenCodec, SCREEN_CONTROL_LINE_MAX, SCREEN_STREAM_LABEL, SCREEN_WINDOW_DEFAULT, SCREEN_WINDOW_MAX, type ScreenControlClip, ScreenControlEvent, ScreenViewerClip, type ScreenControlMark, type ScreenControlNotice, type ScreenControlStats, ScreenInput, SCREEN_SOUND_APPS_MAX, ScreenSoundApp, ScreenViewerNote,
  type ScreenDisplay, type ScreenEndReason, type ScreenLimit, type ScreenOs, type LinkPath,
} from "@waifucave/moss-protocol";
import type { Clock, TimerHandle } from "../contracts/clock";
import { SystemClock } from "../clock/system-clock";
import { KEY_REQUEST_MIN_MS, KeyframeRequests } from "../streams/keyframe-requests";
import type { DeviceRegistry } from "../contracts/device-registry";
import type { Link, LinkStream, LinkTransport } from "../contracts/link-transport";
import { decodeStreamFrame, encodeStreamFrame } from "../browser/stream";
import { CLIPBOARD_ASKED, type Clip, ClipReader, clipBytes, clipParts, clipProblem } from "./clip";
import { ScreenAckReader } from "./ack";
import { DEFAULT_HELPER_TIMEOUTS, HelperClient, HelperError, type HelperTimeouts, type ScreenHelperStart } from "./helper";
import { NO_DESKTOP_SESSION } from "./desktop-session";
import { ACCESSIBILITY_OFF, ACCESSIBILITY_ON, PERMISSION_STOPPED, SCREEN_RECORDING_OFF, type ScreenGrants, type ScreenPermissionsAnswer } from "./permissions";
import { reportWords, type ScreenReport } from "./report";
import { validRestoreToken } from "./restore-token";
import { FRAME_HEADER_BYTES, FRAME_KIND, peekFrame, plainSound, soundNumber, type FrameHead } from "./wire";

export type ScreenErrorCode = "unavailable" | "no_display" | "busy" | "offline" | "failed" | "not_found" | "closed";

/** A screen refusal, its own code kept for the method layer. Its message never holds more than the person may be told. */
export class ScreenError extends Error {
  constructor(readonly code: ScreenErrorCode, message: string) {
    super(message);
    this.name = "ScreenError";
  }
}

export interface ScreenTuning {
  /** The bitrate a watch starts at when it names no `maxKbps`. */
  defaultKbps: number;
  minKbps: number;
  /** Falling behind multiplies a viewer's bitrate by this… */
  lowerFactor: number;
  /** …at most once in this long. */
  lowerEveryMs: number;
  /** Keeping up for `raiseAfterMs` multiplies it by this, up to its `maxKbps`. */
  raiseFactor: number;
  raiseAfterMs: number;
  /** A viewer's write backlog past `highWaterSeconds` of video (at least `highWaterMinBytes`) is falling behind; under `lowWaterFraction` of that, caught up. */
  highWaterSeconds: number;
  highWaterMinBytes: number;
  lowWaterFraction: number;
  /** A keyframe asked for that hasn't come in this long is asked for again. */
  keyframeRetryMs: number;
  /** A viewer's request for a keyframe (an ack's flags bit 0) is answered at most this often. */
  keyRequestMinMs: number;
  /** A viewer's acks stopping this long clears its window and it goes on from a keyframe. */
  ackTimeoutMs: number;
  /** The viewer's oldest unacknowledged frame this old, with its window full, counts as congestion. */
  ackSlowMs: number;
  /** The frame rate asked of the helper. */
  fps: number;
  /** A relayed link (about 92 KB/s, through a relay others use too) carries a smaller video: at most this many kilobits a second whatever the
   *  viewer asks, this rate, this width, and this window when it asks for none. */
  relayMaxKbps: number;
  relayFps: number;
  relayMaxWidth: number;
  /** A link that is direct again this long gets the full video back. */
  directAgainMs: number;
  /** Stills (a preview's): the bitrate their pacing assumes, their scale, rate and JPEG quality. */
  stillsKbps: number;
  stillsScale: number;
  stillsFps: number;
  stillsQuality: number;
  relayWindow: number;
  /** The ack window the helper gets for stills. For video it gets the viewer's own: the helper then holds a picture back before it is encoded, and
   *  the engine's window for that viewer never has to throw one away. */
  helperWindow: number;
  /** The helper is shut down this long after the last viewer (or display list) is done with it. */
  idleMs: number;
  /** A control stream's unsent cursor bytes past this: cursor moves are skipped for that viewer. */
  controlBacklogMax: number;
  /** A screen that gave fewer pictures than this in a second changes no more often: `quiet`. */
  quietFps: number;
}

export const DEFAULT_SCREEN_TUNING: ScreenTuning = {
  defaultKbps: 20_000,
  minKbps: 100,
  lowerFactor: 0.7,
  lowerEveryMs: 250,
  raiseFactor: 1.15,
  raiseAfterMs: 3000,
  highWaterSeconds: 0.35,
  highWaterMinBytes: 64 * 1024,
  lowWaterFraction: 0.25,
  keyframeRetryMs: 1000,
  keyRequestMinMs: KEY_REQUEST_MIN_MS,
  ackTimeoutMs: 5000,
  ackSlowMs: 400,
  fps: 60,
  relayMaxKbps: 600,
  relayFps: 20,
  relayMaxWidth: 1280,
  directAgainMs: 5000,
  stillsKbps: 450,
  stillsScale: 0.5,
  stillsFps: 1,
  stillsQuality: 0.6,
  relayWindow: 4,
  helperWindow: SCREEN_WINDOW_MAX,
  idleMs: 30_000,
  controlBacklogMax: 64 * 1024,
  quietFps: 20,
};

export interface ScreenHostOptions {
  /** The helper to start when first needed, or why this computer has none. */
  helper: ScreenHelperStart | { unavailable: string };
  /** The platform this engine runs on (what `os` on the display list is read from); the process's own by default. */
  platform?: NodeJS.Platform;
  /** The link to each viewer's device, the links going down, and the streams viewers open to this computer. */
  transport: Pick<LinkTransport, "connect" | "watch">;
  /** Device changes: a revoked device's sessions end. */
  devices?: Pick<DeviceRegistry, "watch">;
  now?: () => number;
  keyframeClock?: Clock;
  newId?: () => string;
  tuning?: Partial<ScreenTuning>;
  helperTimeouts?: Partial<HelperTimeouts>;
  /** A session ended on its own (not by its viewer, not because its device went): told to that device. */
  /** How many watch this computer's live screen changed (stills, a small preview, don't count). */
  watched?(count: number): void;
  /** A device's watch is over, however it ended. */
  ended?(stream: string): void;
  emit?(device: string, event: { type: "screen_ended"; stream: string; display: number; reason: ScreenEndReason; message?: string }): void;
  log?(line: string): void;
}

/** One session as `ScreenHost.sessions()` shows it (diagnostics, tests). */
export interface ScreenSessionInfo {
  stream: string;
  device: string;
  display: number;
  window: number;
  relayed: boolean;
  mode: CaptureMode;
  kbps: number;
  maxKbps: number;
  backlogBytes: number;
  waitingForKey: boolean;
  unacked: number;
  sent: number;
  dropped: number;
  lowered: number;
  raised: number;
  control: boolean;
}

/** What a viewer hears: everything, the app in front there, or one app. */
type Heard = { from: "all" } | { from: "front" } | { from: "app"; app: string };
const heardKey = (h: Heard): string => (h.from === "app" ? `app ${h.app}` : h.from);

interface Control {
  stream: LinkStream;
  backlog: number;
  lines: LineReader;
  offData: () => void;
  offEnd: () => void;
  /** Buttons and keys the viewer holds down: released when the stream ends. */
  buttons: Map<string, { x: number; y: number }>;
  keys: Map<number, string[] | undefined>;
  ignored: number;
  /** When this viewer last pressed something, whether it takes what is copied here, and what of a paste has come. */
  pressedAt: number;
  clips: boolean;
  /** What this viewer wants to hear of the computer, if anything. */
  hears: Heard | undefined;
  clip: ClipReader;
  /** The one line that says control needs Accessibility has been written to this stream. */
  noticed: boolean;
  /** The helper's own notices written to this stream, by text, and when: the same text is not written again within `NOTICE_REPEAT_MS`. */
  said: Map<string, number>;
  /** The lines that still hold, oldest first: the last one stands at the viewer. */
  stands: string[];
}

interface Viewer {
  id: string;
  device: string;
  display: number;
  link: LinkStream;
  window: number;
  maxKbps: number;
  /** The ceiling it has on a link that isn't relayed. */
  fullKbps: number;
  kbps: number;
  /** The link to this device runs through a relay. */
  relayed: boolean;
  /** Running while its link is direct again and not yet taken as such. */
  directTimer?: ReturnType<typeof setTimeout>;
  /** Which way that link runs now, as the link says it. */
  path: LinkPath;
  /** When the session began, and what had been sent when the last second's numbers were taken. */
  since: number;
  counted: { at: number; sent: number };
  /** The acks of the last second: how many, and how long after their pictures were sent; and the mean last told. */
  round: { n: number; ms: number };
  roundMs?: number;
  /** What the viewer last said it sees. */
  report?: ScreenReport;
  /** What the capture sends it: video, or stills (a preview's). */
  mode: CaptureMode;
  /** What it can decode beyond H.264 Baseline, as it named it. */
  codecs: readonly ScreenCodec[];
  backlog: number;
  configSent: boolean;
  needKey: boolean;
  calmSince: number;
  loweredAt?: number;
  keyframes: KeyframeRequests;
  /** Frames sent and not yet acknowledged: their timestamps and when they were sent. */
  unacked: { ts: number; at: number }[];
  /** How long its last answer took; none known: it has answered nothing yet, or its window was let go of unanswered. */
  answerMs?: number;
  ackTimer?: TimerHandle;
  /** When a late answer was last said in the log. */
  lateSaidAt?: number;
  acks: ScreenAckReader;
  /** The watch call that made it has answered. */
  live: boolean;
  done: boolean;
  offData: () => void;
  offEnd: () => void;
  control?: Control;
  sent: number;
  /** The pictures' bytes sent to it. */
  bytes: number;
  dropped: number;
  lowered: number;
  raised: number;
}

/** Where a forwarded frame stands with the helper: the helper hears of it once, from the first viewer that acknowledges it. */
interface FrameRec {
  acked: boolean;
  receivers: Set<Viewer>;
}

export type CaptureMode = "video" | "stills";

interface Capture {
  display: ScreenDisplay;
  /** What the helper is capturing for: video (H.264), or stills (JPEG pictures). */
  mode: CaptureMode;
  /** What the helper was asked to make beyond H.264 Baseline, the best first, and which of them its pictures are (the config says it; undefined: Baseline). */
  asked: readonly ScreenCodec[];
  runs?: ScreenCodec;
  /** The video is the smaller one a relayed link carries. One capture serves every viewer, so one relayed viewer makes it so for all. */
  narrow: boolean;
  /** The helper was told to begin anew: what it still sends of the stream before is dropped. */
  restarting?: boolean;
  /** What the helper said that still holds, oldest first: a viewer whose control stream opens later hears it then. */
  holds: string[];
  viewers: Set<Viewer>;
  /** Resolves (never rejects) with whether the helper started it. */
  started: Promise<boolean>;
  startError?: string;
  /** The config frame, as the helper wrote it: sent to a viewer that joins. */
  config?: Uint8Array;
  /** The bitrate ceiling last given to the helper. */
  kbps: number;
  keyAskedAt?: number;
  frames: Map<number, FrameRec>;
  /** The helper's `waiting` line while its start waits on someone at the computer (a Wayland desktop's own dialog); cleared once it starts. */
  waiting?: string;
  /** The helper sends stills though video was asked: it has no encoder. */
  noEncoder?: boolean;
  /** The helper's own totals at its last `stats`: pictures the screen gave, and pictures its encoder could not take. */
  told?: { captured: number; busy: number };
  toldAt?: number;
  /** What the helper last said of the session its pictures come from. */
  locked?: boolean;
  otherUser?: boolean;
  /** The apps that play something there now, and the numbers of the sounds whose app isn't open. */
  soundApps?: ScreenSoundApp[];
  soundGone?: number[];
  /** Pictures the screen gave in the last second told. */
  changed?: number;
  /** The bitrate the helper encodes at, how often it had lowered it, and when it last did: the acks came late. */
  pace?: { kbps: number; lowered: number; at?: number };
  /** From the screen's change to the encoded picture, as the helper last said it. */
  encodeMs?: number;
  /** The least time between a picture's stamp and its arrival here, in microseconds: what turns this clock into the stream's. */
  clockUs?: number;
  /** Resolves when the helper says it is waiting (a watch is then answered, and its viewers wait for the picture). */
  waitingSeen?: Promise<void>;
}

/** What `screen.watch` answers: the session, the display, the window, `relayed: true` on a relayed link, and `mode: "stills"` when
 *  the pictures are stills. */
export interface WatchAnswer {
  stream: string;
  display: number;
  window: number;
  relayed?: true;
  mode?: "stills";
}

function answerOf(v: Pick<Viewer, "id" | "display" | "window" | "relayed" | "mode">): WatchAnswer {
  return { stream: v.id, display: v.display, window: v.window, ...(v.relayed ? { relayed: true as const } : {}), ...(v.mode === "stills" ? { mode: "stills" as const } : {}) };
}

const utf8 = new TextEncoder();
/** The most UTF-16 units a helper's note or notice may have (the helper's contract). */
export const HELPER_NOTICE_MAX = 200;
/** A helper's note as a notice line: plain text (control characters turned to spaces). Empty, not text, or over `HELPER_NOTICE_MAX` units is not a notice at all (`undefined`): it is dropped, never clipped. */
export function helperNotice(note: unknown): string | undefined {
  if (typeof note !== "string" || note.length > HELPER_NOTICE_MAX) return undefined;
  const plain = note.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return plain === "" ? undefined : plain;
}
const MAX_SHAPES = 64;
/** A picture answered this long after it was sent is said in the log, at most this often for one viewer. */
const LATE_ANSWER_MS = 500;
/** How long before and after a viewer's answer is due a keyframe is asked for, so that it is encoded when the answer comes. */
const KEY_AHEAD_MS = 100;
const LATE_ANSWER_EVERY_MS = 1000;
/** A link that made the helper lower its bitrate is called slow for this long after. */
const SLOW_SAID_MS = 5000;
/** Input refused for want of Accessibility re-reads the grants at most this often, and holds at most this many inputs while it does. */
export const GRANTS_REREAD_MS = 2000;
/** An answer about the grants kept for a caller that doesn't need the state of this moment (the settings list, read again and again). */
export const GRANTS_KEPT_MS = 5 * 60_000;
/** The sound's bitrate, and through a relay, where it is taken from the pictures' share; a viewer with more than this unwritten gets none meanwhile. */
const SOUND_KBPS = 96;
const SOUND_RELAY_KBPS = 48;
const SOUND_BACKLOG_MAX = 256 * 1024;

/** A clipboard that changes this soon after a viewer's press is taken for what the person copied by it. */
const COPIED_WITHIN_MS = 3_000;
const CLIP_ECHO_MS = 5_000;

/** What waits its turn to the helper: an input, or something pasted, which must be on the clipboard before the paste keys come. */
type HeldInput = ScreenInput | { kind: "clip"; clip: Clip };
const HELD_INPUT_MAX = 64;
/** The person is at work while their last input is no older than this. */
const INPUT_RECENT_MS = 10_000;
/** Said once someone at that computer allowed the watch, in the place of the helper's waiting line. */
export const WAITING_OVER = "It was allowed there.";
/** The same helper notice is not written again to one control stream within this long. */
export const NOTICE_REPEAT_MS = 10_000;

export class ScreenHost {
  private helper: HelperClient | undefined;
  private helperUp: Promise<HelperClient> | undefined;
  private capture: Capture | undefined;
  /** A capture being stopped: the helper has not yet said it stopped, so no new one starts. */
  private settling: Promise<void> | undefined;
  private readonly viewers = new Map<string, Viewer>();
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** Watches in progress: the helper is not shut down under them. */
  private busy = 0;
  private readonly shapes = new Map<string, string>();
  private lastCursor: { x: number; y: number; shapeId: string } | undefined;
  private readonly tuning: ScreenTuning;
  private readonly ackClock: Clock;
  private readonly timeouts: HelperTimeouts;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly offWatch: () => void;
  private readonly offDevices: (() => void) | undefined;
  private helperErrors = 0;
  /** The grants as the helper last said them (`undefined`: not asked yet, or a helper that doesn't report them). */
  private grants: ScreenGrants | undefined;
  /** When the grants were last read, and (while a re-read for input is in flight) the input that waits for it, in order. */
  private grantsReadAt = Number.NEGATIVE_INFINITY;
  private inputAt = Number.NEGATIVE_INFINITY;
  private inputAwaitingGrants: { v: Viewer; c: Control; input: HeldInput }[] | undefined;
  /** Whom the clipboard is being read for. */
  private clipFor: { v: Viewer; c: Control } | undefined;
  private clipId = 0;
  /** What last went over, either way, and when: the same coming back at once is an echo (Apple's clipboard shared between his Macs), not a new copy. */
  private clipLast: { data: string; at: number } | undefined;
  /** What the helper was last told of the sound, as it was sent; undefined: a new stream, which has none. */
  private soundSaid: string | undefined;
  /** The number each thing heard has with the helper, which its packets carry; a number is used again only after all others. */
  private readonly soundNumbers = new Map<string, number>();
  private soundNext = 0;

  private blinded = false;

  constructor(private readonly opts: ScreenHostOptions) {
    this.tuning = { ...DEFAULT_SCREEN_TUNING, ...opts.tuning };
    this.ackClock = opts.keyframeClock ?? new SystemClock();
    this.timeouts = { ...DEFAULT_HELPER_TIMEOUTS, ...opts.helperTimeouts };
    this.now = opts.now ?? Date.now;
    this.newId = opts.newId ?? (() => `sc_${randomBytes(9).toString("base64url")}`);
    this.offWatch = opts.transport.watch((view) => {
      if (!view.up) return this.deviceGone(view.peer);
      if (view.path !== undefined) for (const v of this.viewers.values()) if (v.device === view.peer) v.path = view.path;
      if (view.path === "relay") this.relayedNow(view.peer);
      else if (view.path !== undefined) this.directNow(view.peer);
    });
    this.offDevices = opts.devices?.watch((change) => { if (change.type === "revoked") this.deviceGone(change.id); });
  }

  /** Why this computer has no helper, when it has none. */
  get unavailable(): string | undefined {
    return "unavailable" in this.opts.helper ? this.opts.helper.unavailable : undefined;
  }

  /** The kind of computer this is, for `os` on the display list. */
  get os(): ScreenOs {
    const p = this.opts.platform ?? process.platform;
    return p === "win32" ? "windows" : p === "linux" ? "linux" : "macos";
  }

  /** `screen.displays`: the displays the helper lists; an empty list with a reason where there is none. */
  async displays(): Promise<{ displays: ScreenDisplay[]; reason?: string }> {
    const none = this.unavailable;
    if (none !== undefined) return { displays: [], reason: none };
    // Counted like a watch: the idle timer doesn't shut the helper down under a list in progress.
    this.busy++;
    this.clearIdle();
    try {
      const took = this.parts(), up = await this.ensureHelper();
      took.mark("its program");
      const { helper, grants } = await this.readGrants(up);
      took.mark("the permissions");
      if (grants !== undefined && !grants.screenRecording) return { displays: [], reason: SCREEN_RECORDING_OFF };
      const displays = await helper.displays();
      took.mark("the list");
      this.opts.log?.(`displays listed in ${took.said()}`);
      return { displays };
    } catch (e) {
      return { displays: [], reason: e instanceof Error ? e.message : "the screen helper didn't answer" };
    } finally {
      this.busy--;
      this.touch();
    }
  }

  /** `screen.permissions`: what macOS has granted the helper (MOSS Screen). Reads only, never a prompt. `kept`: an answer of the last minutes will
   *  do, so a reader that comes every few seconds starts nothing. */
  async permissions(o: { kept?: boolean } = {}): Promise<ScreenPermissionsAnswer> {
    const k = this.kept;
    // While the guide is open its own readings are the answer: a copy of the helper started beside it may be the one macOS wants to quit.
    if (k !== undefined && (this.guides > 0 || (o.kept === true && this.now() - k.at < GRANTS_KEPT_MS))) return k.answer;
    const read = this.unavailable === undefined ? (this.opts.helper as ScreenHelperStart).grants : undefined;
    if (read === undefined) return this.grantsAnswer(false);
    const answer = await read().then((g): ScreenPermissionsAnswer => ({ available: true, ...g }),
      (e: unknown) => ({ available: false, reason: e instanceof Error ? e.message : "the screen helper didn't answer", screenRecording: false, accessibility: false }));
    this.kept = { at: this.now(), answer };
    return answer;
  }

  /** `screen.ask`: the person's own press. On a Mac it opens the helper's guide, which asks macOS and takes them through its lists, and answers with
   *  what holds now; elsewhere (a Wayland desktop) the helper raises the desktop's own dialog. */
  async ask(before?: string): Promise<ScreenPermissionsAnswer> {
    const guide = this.unavailable === undefined ? (this.opts.helper as ScreenHelperStart).guide : undefined;
    if (guide === undefined) return this.grantsAnswer(true);
    const now = await this.permissions();
    if (!now.available || (now.screenRecording && now.accessibility && now.limited !== true)) return now;
    // The helper is put away while the person is at macOS's lists, unless someone is watching.
    if (this.viewers.size === 0 && this.busy === 0) {
      const helper = this.helper;
      this.helper = undefined;
      this.grants = undefined;
      helper?.shutdown();
    }
    this.guideOpen(1);
    try {
      const { ended } = await guide({
        grants: (g) => { this.kept = { at: this.now(), answer: { available: true, ...g } }; },
        did: (line) => this.opts.log?.(`permission window: ${line}`),
      }, before);
      void ended.then(() => this.guideOpen(-1));
    } catch (e) {
      this.guideOpen(-1);
      return { ...now, available: false, reason: e instanceof Error ? e.message : "MOSS Screen's window couldn't be opened" };
    }
    return now;
  }

  /** Whether macOS lets the helper's app do both things it is for, for a part of the app that needs them too (OpenSky's). When not, the permission window
   *  opens by itself, once in an engine's life: after that it is the person's press that opens it. `before`: the part's own app until
   *  then, when this computer had it. */
  async partAllowed(before?: string): Promise<boolean> {
    if (this.guides > 0) return false;
    const now = await this.permissions();
    if (now.available && now.screenRecording && now.accessibility) return true;
    if (now.available && !this.guidedForPart) {
      this.guidedForPart = true;
      await this.ask(before);
    }
    return false;
  }
  private guidedForPart = false;

  /** Calls `fn` when the permission window opens and once it has closed. */
  /** Whether the permission window is open now. */
  get guiding(): boolean { return this.guides > 0; }

  watchGuide(fn: (open: boolean) => void): () => void {
    this.guideWatchers.add(fn);
    return () => { this.guideWatchers.delete(fn); };
  }
  private readonly guideWatchers = new Set<(open: boolean) => void>();
  private guideOpen(by: 1 | -1): void {
    const was = this.guides > 0;
    this.guides += by;
    if (this.guides > 0 === was || this.closed) return;
    for (const fn of [...this.guideWatchers]) fn(!was);
  }

  /** The answer, with the kind of computer (and, on Linux, which desktop path) added where it isn't a Mac: a Mac's answer is unchanged. */
  private async grantsAnswer(ask: boolean): Promise<ScreenPermissionsAnswer> {
    const session: { type?: "x11" | "wayland" } = {};
    const answer = await this.grantsAnswerOf(ask, session);
    // What the helper choice says it is (a Windows or Linux one), not the platform: a Mac's answer, and a stand-in helper's, say neither.
    const os = (this.opts.helper as { os?: "windows" | "linux" }).os;
    if (os === undefined) return answer;
    return { ...answer, os, ...(session.type !== undefined ? { session: session.type } : {}) };
  }

  private async grantsAnswerOf(ask: boolean, seen: { type?: "x11" | "wayland" }): Promise<ScreenPermissionsAnswer> {
    const off = { screenRecording: false, accessibility: false };
    const none = this.unavailable;
    if (none !== undefined) return { available: false, reason: none, ...off };
    // Windows and an X11 desktop have no grants to hold: both are true at once, nothing is started and nothing is raised (`ask` included).
    // A Wayland desktop's answer is the helper's own.
    const choice = this.opts.helper as ScreenHelperStart;
    if (choice.os === "windows") return { available: true, screenRecording: true, accessibility: true };
    if (choice.os === "linux") {
      const session = await choice.desktop?.().catch(() => undefined);
      if (session === undefined) return { available: false, reason: NO_DESKTOP_SESSION, ...off };
      seen.type = session.type;
      if (session.type === "x11") return { available: true, screenRecording: true, accessibility: true };
      return this.waylandGrants(ask);
    }
    this.busy++;
    this.clearIdle();
    try {
      const helper = await this.ensureHelper();
      if (!helper.knowsPermissions) return { available: false, reason: "this screen helper can't say what is allowed", ...off };
      const { grants } = await this.checkedGrants(helper, ask);
      return { available: true, ...grants };
    } catch (e) {
      return { available: false, reason: e instanceof Error ? e.message : "the screen helper didn't answer", ...off };
    } finally {
      this.busy--;
      this.touch();
    }
  }

  /** The restore token the engine keeps for a Wayland desktop, as the field beside a helper op (none: no field). */
  private tokenField(): { restoreToken?: string } {
    const t = (this.opts.helper as ScreenHelperStart).restoreToken?.read();
    return t !== undefined ? { restoreToken: t } : {};
  }

  /** A Wayland desktop's grants: watching is allowed once the desktop kept the person's choice (the engine holds a restore token), control
   *  when its RemoteDesktop portal is there too; the helper reads which portals there are. `ask` raises the desktop's own dialog (only
   *  ever for a person's press of Allow…): it is answered at once with what holds now, the helper stays up while the dialog is (up to
   *  `portalMs`), and the token it sends after the person allowed is kept, so the Settings card's next read says Allowed. These grants
   *  never gate a watch: the first watch raises the dialog itself. */
  private async waylandGrants(ask: boolean): Promise<ScreenPermissionsAnswer> {
    const off = { screenRecording: false, accessibility: false };
    this.busy++;
    this.clearIdle();
    try {
      const helper = await this.ensureHelper();
      if (ask) {
        this.holdForDialog();
        const quick = await helper.ask(this.tokenField()).catch(() => undefined);
        if (quick !== undefined) return { available: true, ...quick };
      }
      return { available: true, ...(await helper.permissions(this.tokenField())) };
    } catch (e) {
      return { available: false, reason: e instanceof Error ? e.message : "the screen helper didn't answer", ...off };
    } finally {
      this.busy--;
      this.touch();
    }
  }

  /** The helper stays up while a Wayland desktop's dialog an `ask` raised may be up: until the token comes, or `portalMs`. */
  private dialogHold: (() => void) | undefined;
  private holdForDialog(): void {
    this.dialogHold?.();
    this.busy++;
    this.clearIdle();
    const timer = setTimeout(() => release(), this.timeouts.portalMs ?? 180_000);
    (timer as { unref?: () => void }).unref?.();
    const release = (): void => {
      if (this.dialogHold !== release) return;
      this.dialogHold = undefined;
      clearTimeout(timer);
      this.busy--;
      this.touch();
    };
    this.dialogHold = release;
  }

  private kept: { at: number; answer: ScreenPermissionsAnswer } | undefined;
  /** The permission windows open now: a second press starts one that brings the first to the front and ends. */
  private guides = 0;

  // macOS may keep reporting a pre-grant value for this process. Replace only an idle
  // Mac helper, once per read. Never repeat the prompt on its replacement.
  private refreshPending = false;
  private async checkedGrants(helper: HelperClient, ask: boolean) {
    let grants = await (ask ? helper.ask() : helper.permissions());
    if (this.helper === helper && (this.opts.helper as ScreenHelperStart).os === undefined) {
      this.refreshPending ||= ask || !grants.screenRecording;
      if (this.refreshPending && this.busy === 1 && !this.capture && !this.settling && !this.viewers.size) {
        this.retireHelper();
        helper = await this.ensureHelper();
        grants = await helper.permissions();
      }
    }
    if (this.helper === helper) {
      this.tookGrants(grants);
    }
    return { helper, grants };
  }

  /** What macOS allows now, as just read. Who was told that control isn't allowed hears it once it is. */
  private tookGrants(grants: ScreenGrants): void {
    this.grants = grants;
    this.grantsReadAt = this.now();
    if (!grants.accessibility || this.capture === undefined) return;
    this.noticeOver(this.capture, ACCESSIBILITY_OFF, ACCESSIBILITY_ON);
    for (const v of this.capture.viewers) if (v.control !== undefined) v.control.noticed = false;
  }

  private retireHelper(): void {
    this.refreshPending = false;
    const helper = this.helper;
    this.helper = undefined;
    this.grants = undefined;
    this.shapes.clear();
    this.lastCursor = undefined;
    helper?.shutdown();
  }

  /** How long each part of what a person waits for took: `mark` at the end of one, `said` for the log. */
  private parts(): { mark(name: string): void; said(): string } {
    const began = this.now(), done: string[] = [];
    let last = began;
    return {
      mark: (name) => { const t = this.now(); done.push(`${name} ${Math.round(t - last)}`); last = t; },
      said: () => `${Math.round(last - began)} ms (${done.join(", ")})`,
    };
  }

  private async readGrants(helper: HelperClient) {
    if (helper.knowsPermissions) {
      try { return await this.checkedGrants(helper, false); }
      catch (error) { if (this.helper !== helper) throw error; }
    }
    return { helper, grants: undefined };
  }

  /** `screen.watch`: a session for `device` on `display`, its video stream opened to that device. Asking again for the same display answers the same session,
   *  which goes on in what is named now. */
  watch(args: { device: string; display: number; preview?: boolean; maxKbps?: number; window?: number; codecs?: readonly string[] }): Promise<WatchAnswer> {
    this.busy++;
    this.clearIdle();
    return this.exclusive(() => this.watchLocked(args)).finally(() => {
      this.busy--;
      this.touch();
    });
  }

  /** `screen.stop`: ends `device`'s own session. Another device's stream id is no such session. */
  stop(args: { device: string; stream: string }): void {
    const v = this.viewers.get(args.stream);
    if (v === undefined || v.device !== args.device) throw new ScreenError("not_found", "no such screen session");
    this.removeViewer(v, "stopped");
  }

  /** A viewer opened `screen.control` (`from` is the device the link authenticated): for a session its own device started, once. Anything else is aborted. */
  attachControl(stream: LinkStream, meta: unknown, from: string): void {
    const parsed = z.object({ stream: z.string().min(1).max(128) }).safeParse(meta);
    const v = parsed.success ? this.viewers.get(parsed.data.stream) : undefined;
    // The same refusal for a stream that doesn't exist and one that isn't this device's: an id says nothing.
    if (v === undefined || v.done || v.device !== from) {
      stream.abort("no such screen session");
      return;
    }
    if (v.control !== undefined) {
      stream.abort("this screen session's control stream is already open");
      return;
    }
    const control: Control = {
      stream, backlog: 0, lines: new LineReader(SCREEN_CONTROL_LINE_MAX), offData: () => {}, offEnd: () => {},
      buttons: new Map(), keys: new Map(), ignored: 0, noticed: false, said: new Map(), stands: [], pressedAt: Number.NEGATIVE_INFINITY, clips: false, hears: undefined, clip: new ClipReader(),
    };
    v.control = control;
    control.offData = stream.onData((bytes) => this.onControlData(v, control, bytes));
    control.offEnd = stream.onEnd(() => this.detachControl(v, control, false));
    // What a late viewer needs to draw the pointer: every shape known, then where it is.
    for (const line of this.shapes.values()) this.writeLine(control, line);
    const cap = this.capture;
    if (cap !== undefined && this.lastCursor !== undefined) this.sendCursor(control, cap.display, this.lastCursor);
    // What holds there already is said as the stream opens, for most of it was said before there was one; the last is the one that stands. First that control
    // isn't allowed (viewing works), then the helper's own line about its video (stills for want of an encoder, and what to install).
    if (this.grants?.accessibility === false) {
      control.noticed = true;
      this.noticeTo(control, ACCESSIBILITY_OFF);
    }
    const raw = this.helper?.videoNote;
    if (raw !== undefined) {
      const note = helperNotice(raw);
      if (note !== undefined) this.noticeTo(control, note);
      else this.noticeDropped();
    }
    // Then what the helper said of this watch (it is locked), and a start that still waits on someone at the computer.
    for (const line of cap?.holds ?? []) this.noticeTo(control, line);
    if (cap?.waiting !== undefined) this.noticeTo(control, cap.waiting);
  }

  /** The device that watches through this stream now. */
  viewer(stream: string): string | undefined {
    const v = this.viewers.get(stream);
    return v === undefined || v.done ? undefined : v.device;
  }

  sessions(): ScreenSessionInfo[] {
    return [...this.viewers.values()].map((v) => ({
      stream: v.id, device: v.device, display: v.display, window: v.window, relayed: v.relayed, mode: v.mode, kbps: v.kbps, maxKbps: v.maxKbps, backlogBytes: v.backlog,
      waitingForKey: v.needKey, unacked: v.unacked.length, sent: v.sent, dropped: v.dropped, lowered: v.lowered, raised: v.raised, control: v.control !== undefined,
    }));
  }

  /** A device's link went down or it was revoked: its sessions go, quietly. */
  deviceGone(device: string): void {
    for (const v of [...this.viewers.values()]) if (v.device === device) this.removeViewer(v, "gone");
  }

  /** Every session ends (the engine is closing) and the helper goes. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.offWatch();
    this.offDevices?.();
    for (const v of [...this.viewers.values()]) this.removeViewer(v, "stopped");
    this.clearIdle();
    const helper = this.helper;
    this.helper = undefined;
    helper?.shutdown();
  }

  // -----------------------------------------------------------------------------------------------
  // Watching
  // -----------------------------------------------------------------------------------------------

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private find(device: string, display: number): Viewer | undefined {
    for (const v of this.viewers.values()) if (v.device === device && v.display === display && !v.done) return v;
    return undefined;
  }

  private async watchLocked(a: { device: string; display: number; preview?: boolean; maxKbps?: number; window?: number; codecs?: readonly string[] }): Promise<WatchAnswer> {
    if (this.closed) throw new ScreenError("closed", "this environment's screen control is closing");
    const none = this.unavailable;
    if (none !== undefined) throw new ScreenError("unavailable", `screen control is not on this environment yet (${none})`);
    const same = this.find(a.device, a.display), codecs = SCREEN_CODECS.filter((c) => a.codecs?.includes(c) === true);
    if (same !== undefined && same.live) {
      // (A preview asks for pictures: it says nothing about the video that runs.)
      if (a.preview === true) return answerOf(same);
      same.codecs = codecs;
      if (this.capture?.viewers.has(same) === true) this.suit(this.capture, `watch ${same.id} names other video now (${codecs.join(", ") || "H.264 Baseline alone"})`);
      return answerOf(same);
    }
    const took = this.parts(), up = await this.ensureHelper();
    took.mark("its program");
    const { helper, grants } = await this.readGrants(up);
    took.mark("the permissions");
    this.clearIdle();
    if (grants !== undefined && !grants.screenRecording) {
      this.touch();
      throw new ScreenError("unavailable", SCREEN_RECORDING_OFF);
    }
    const display = (await helper.displays()).find((d) => d.id === a.display);
    if (display === undefined) {
      this.touch();
      throw new ScreenError("no_display", `this environment has no display ${a.display}`);
    }
    if (this.settling !== undefined) await this.settling;
    took.mark("the display");
    if (this.capture !== undefined && this.capture.display.id !== display.id) {
      throw new ScreenError("busy", `this environment's display ${this.capture.display.id} is being watched: one display at a time, until its viewers have gone`);
    }
    let link: Link;
    try {
      link = await this.opts.transport.connect(a.device);
    } catch (e) {
      this.touch();
      throw new ScreenError("offline", e instanceof Error ? e.message : "that device can't be reached");
    }
    took.mark("the link");
    if (this.closed) throw new ScreenError("closed", "this environment's screen control is closing");
    if (helper.closed || this.helper !== helper) throw new ScreenError("failed", "the screen helper stopped");
    if (this.capture !== undefined && this.capture.display.id !== display.id) {
      throw new ScreenError("busy", `this environment's display ${this.capture.display.id} is being watched: one display at a time, until its viewers have gone`);
    }
    // A relayed link carries about 92 KB/s: a smaller video, held to a ceiling. The capture is one for every viewer, so while a relayed one
    // watches, the others get the smaller video too.
    const path = link.view().path ?? "direct";
    const relayed = path === "relay";
    const t = this.tuning;
    const window = a.window === undefined && relayed ? t.relayWindow : windowOf(a.window);
    const fullKbps = Math.max(t.minKbps, Math.round(a.maxKbps ?? t.defaultKbps));
    const maxKbps = relayed ? Math.min(t.relayMaxKbps, fullKbps) : fullKbps;
    const mode: CaptureMode = (!this.capture && a.preview) || this.capture?.mode === "stills" ? "stills" : "video";
    const id = this.newId();
    const stream = link.openStream(SCREEN_STREAM_LABEL, "screenshots", { v: 1, stream: id, display: display.id, acks: true, window, ...(relayed ? { relayed: true } : {}), ...(mode === "stills" ? { mode: "stills" } : {}) });
    const viewer: Viewer = {
      keyframes: new KeyframeRequests(this.tuning.keyRequestMinMs, this.opts.keyframeClock, this.opts.now),
      id, device: a.device, display: display.id, link: stream, window, maxKbps, fullKbps, kbps: maxKbps, relayed, path, since: this.now(), counted: { at: this.now(), sent: 0 }, round: { n: 0, ms: 0 }, mode, codecs, backlog: 0, configSent: false, needKey: true,
      calmSince: this.now(), unacked: [], acks: new ScreenAckReader(), live: false, done: false, offData: () => {}, offEnd: () => {},
      sent: 0, bytes: 0, dropped: 0, lowered: 0, raised: 0,
    };
    viewer.offData = stream.onData((bytes) => this.onAck(viewer, bytes));
    viewer.offEnd = stream.onEnd(() => this.removeViewer(viewer, "gone"));
    let cap = this.capture;
    const fresh = cap === undefined;
    if (cap === undefined) {
      const made: Capture = { display, mode, asked: [], narrow: relayed, holds: [], viewers: new Set([viewer]), started: Promise.resolve(false), kbps: maxKbps, frames: new Map() };
      made.started = this.startCapture(helper, made, maxKbps, window);
      this.capture = made;
      cap = made;
    } else {
      cap.viewers.add(viewer);
      if (cap.mode === "video" && relayed && !cap.narrow) {
        // A relayed viewer joins a running full video: it goes smaller, for everyone watching, with a brief gap.
        cap.narrow = true;
        cap.kbps = Math.min(cap.kbps, maxKbps);
        this.restart(helper, cap, "a relayed viewer joined: the video is made smaller");
      } else this.suit(cap, "a viewer joined that can't show this video: it goes on in one that everyone can");
    }
    this.viewers.set(id, viewer);
    this.tellWatched();
    if (!fresh) {
      // Joining a running capture: its config first (a restart has none yet: it comes with the new stream), then a keyframe of its own.
      if (cap.config !== undefined) this.send(viewer, cap.config, peekFrame(cap.config)!);
      this.askKey(cap, true);
      this.syncKbps(cap);
    }
    // A start that waits on someone at the computer (a Wayland desktop's own dialog) is answered now: the viewer's control stream then
    // shows the waiting line, and the session ends in words if the person declines.
    const first = await Promise.race([cap.started, (cap.waitingSeen ?? new Promise<void>(() => {})).then(() => "waiting" as const)]);
    if (first === "waiting" && cap.waiting !== undefined && !viewer.done) {
      const waited = cap;
      void waited.started.then((ok) => { if (!ok && this.capture === waited) this.failCapture(waited, waited.startError ?? "the screen helper couldn't start the capture", "failed"); });
      viewer.live = true;
      return answerOf(viewer);
    }
    if (!(await cap.started)) {
      const message = cap.startError ?? "the screen helper couldn't start the capture";
      if (this.capture === cap) {
        this.capture = undefined;
        cap.frames.clear();
      }
      // The capture never ran: its viewers go, quietly (nobody was told a session began).
      for (const v of [...cap.viewers]) this.removeViewer(v, "gone");
      this.touch();
      throw new ScreenError("failed", message);
    }
    if (viewer.done) throw new ScreenError("failed", "the screen session ended before it began");
    viewer.live = true;
    took.mark("the capture");
    this.opts.log?.(`watch ${viewer.id} of display ${display.id} started: ${viewer.mode}, ${viewer.path}, at most ${viewer.maxKbps} kbps, window ${viewer.window}; ready in ${took.said()}`);
    return answerOf(viewer);
  }

  /** A device's link now runs through a relay: its sessions are marked, and a capture that is sending the full video goes smaller (a brief gap), for
   *  every viewer on it. */
  private relayedNow(device: string): void {
    const cap = this.capture;
    let any = false;
    for (const v of this.viewers.values()) {
      if (v.device !== device || v.done) continue;
      clearTimeout(v.directTimer);
      v.directTimer = undefined;
      if (v.relayed) continue;
      v.relayed = true;
      v.maxKbps = Math.min(v.maxKbps, this.tuning.relayMaxKbps);
      v.kbps = Math.min(v.kbps, v.maxKbps);
      any = true;
    }
    const helper = this.helper;
    if (!any || cap === undefined || helper === undefined || cap.mode !== "video" || cap.narrow) return;
    cap.narrow = true;
    cap.kbps = Math.min(cap.kbps, this.tuning.relayMaxKbps);
    this.restart(helper, cap, "a link fell back to a relay: the video is made smaller");
  }

  /** A device's link is direct: once it has stayed so for a while, its sessions get their own ceiling back, and with no relayed viewer left the
   *  capture gives the full video again. */
  private directNow(device: string): void {
    for (const v of this.viewers.values()) {
      if (v.device !== device || !v.relayed || v.done || v.directTimer !== undefined) continue;
      v.directTimer = setTimeout(() => {
        v.directTimer = undefined;
        if (v.done) return;
        v.relayed = false;
        v.maxKbps = v.kbps = v.fullKbps;
        v.calmSince = this.now();
        const cap = this.capture;
        if (cap !== undefined && cap.viewers.has(v) && !this.widen(cap, "the link is direct again: the full video")) this.syncKbps(cap);
      }, this.tuning.directAgainMs);
      (v.directTimer as { unref?: () => void }).unref?.();
    }
  }

  /** The full video again when no relayed viewer is left on a smaller one. Whether it was begun. */
  private widen(cap: Capture, why: string): boolean {
    if (this.helper === undefined || cap.mode !== "video" || !cap.narrow || [...cap.viewers].some((v) => v.relayed)) return false;
    cap.narrow = false;
    cap.kbps = Math.min(...[...cap.viewers].map((v) => v.kbps));
    this.restart(this.helper, cap, why);
    return true;
  }

  /** What every viewer of `cap` can decode beyond H.264 Baseline, the best first. None for a Windows or Linux helper, which makes Baseline alone. */
  private shared(cap: Capture): ScreenCodec[] {
    if ((this.opts.helper as { os?: "windows" | "linux" }).os !== undefined) return [];
    return SCREEN_CODECS.filter((c) => cap.viewers.size > 0 && [...cap.viewers].every((v) => v.codecs.includes(c)));
  }

  /** Begins the video anew when a viewer can't decode the one that runs, or when there is a better one for everybody that the helper wasn't asked for. */
  private suit(cap: Capture, why: string): boolean {
    if (this.capture !== cap || this.helper === undefined || cap.mode !== "video") return false;
    const shared = this.shared(cap), runs = cap.config === undefined ? cap.asked[0] : cap.runs;
    const better = shared.slice(0, runs !== undefined && shared.includes(runs) ? shared.indexOf(runs) : shared.length);
    if ((runs === undefined || shared.includes(runs)) && better.every((c) => cap.asked.includes(c))) return false;
    this.restart(this.helper, cap, why);
    return true;
  }

  /** The helper's `start` for `cap`: H.264 at `maxKbps` (or the better video all its viewers can decode), smaller for a relay, or JPEG stills. Resolves (never rejects) with whether it started. */
  private startCapture(helper: HelperClient, cap: Capture, maxKbps: number, window = this.tuning.helperWindow): Promise<boolean> {
    const t = this.tuning;
    cap.asked = cap.mode === "stills" ? [] : this.shared(cap);
    const base = cap.mode === "stills"
      ? { display: cap.display.id, maxKbps: t.stillsKbps, fps: t.stillsFps, window: t.helperWindow, codec: "jpeg" as const, scale: t.stillsScale, quality: t.stillsQuality }
      : { display: cap.display.id, maxKbps, fps: cap.narrow ? t.relayFps : t.fps, window, ...(cap.asked.length > 0 ? { codecs: cap.asked } : {}), ...(cap.narrow ? { maxWidth: t.relayMaxWidth } : {}) };
    const args = { ...base, ...this.tokenField() };
    let seen: () => void = () => {};
    cap.waitingSeen = new Promise<void>((r) => { seen = r; });
    const onWaiting = (text: unknown): void => {
      const line = helperNotice(text);
      if (line === undefined) { this.noticeDropped(); return; }
      cap.waiting = line;
      this.opts.log?.("the screen helper is waiting for someone at the environment to allow the watch");
      for (const v of cap.viewers) if (v.control !== undefined) this.noticeTo(v.control, line);
      seen();
    };
    return helper.start(args, onWaiting).then(
      () => {
        if (cap.waiting !== undefined) this.noticeOver(cap, cap.waiting, WAITING_OVER);
        cap.waiting = undefined;
        return true;
      },
      (e: unknown) => {
        cap.startError = e instanceof Error ? e.message : "the screen helper couldn't start the capture";
        // One that doesn't even answer is stuck: the next try gets a new one.
        if (e instanceof HelperError && e.silent && this.helper === helper) {
          this.opts.log?.("the screen helper didn't answer a start: it is replaced");
          this.helper = undefined;
          this.grants = undefined;
          helper.shutdown();
        }
        return false;
      },
    );
  }

  /** Begins a running video capture anew, at what `cap` now says: every viewer waits for the new stream's config, and the helper (told to start again) doesn't end the old stream, so nobody is told it ended. */
  private restart(helper: HelperClient, cap: Capture, why: string): void {
    cap.restarting = true;
    cap.told = undefined;
    cap.pace = undefined;
    cap.clockUs = undefined;
    cap.config = undefined;
    cap.runs = undefined;
    cap.keyAskedAt = undefined;
    cap.frames.clear();
    for (const v of cap.viewers) {
      v.keyframes.cancel();
      this.cancelAckTimer(v);
      v.unacked.length = 0;
      v.configSent = false;
      v.needKey = true;
      v.backlog = 0;
    }
    this.opts.log?.(why);
    cap.started = this.startCapture(helper, cap, cap.kbps);
    // A restart the helper can't make ends every viewer on it, told (the same path either way a capture is restarted).
    void cap.started.then((ok) => { if (!ok && this.capture === cap) this.failCapture(cap, cap.startError ?? "the screen helper couldn't start again", "failed"); });
  }

  // -----------------------------------------------------------------------------------------------
  // The helper
  // -----------------------------------------------------------------------------------------------

  private ensureHelper(): Promise<HelperClient> {
    if (this.closed) return Promise.reject(new ScreenError("closed", "this environment's screen control is closing"));
    if (this.helper !== undefined && !this.helper.closed) return Promise.resolve(this.helper);
    // The person is allowing screen viewing at this moment: nothing can be seen before that, and no copy of the helper runs meanwhile.
    if (this.guides > 0 && this.kept?.answer.screenRecording === false) return Promise.reject(new ScreenError("unavailable", SCREEN_RECORDING_OFF));
    if (this.helperUp !== undefined) return this.helperUp;
    const choice = this.opts.helper;
    if ("unavailable" in choice) return Promise.reject(new ScreenError("unavailable", choice.unavailable));
    const up = (async (): Promise<HelperClient> => {
      let client: HelperClient | undefined;
      // Linux: the helper is started in the desktop session that is there now, and none is a plain refusal.
      if (choice.desktop !== undefined && (await choice.desktop().catch(() => undefined)) === undefined) throw new ScreenError("unavailable", NO_DESKTOP_SESSION);
      try {
        if (choice.ready !== undefined) await choice.ready();
        client = new HelperClient(
          choice.spawn,
          {
            video: (frame) => { if (this.helper === client) this.onVideo(frame); },
            // The pointer's first shape comes with `ready`, before this helper is the one in use, and each shape is said once.
            event: (ev) => { if (this.helper === client || (this.helper === undefined && (ev.ev === "cursorShape" || ev.ev === "cursor"))) this.onEvent(ev); },
            closed: (why) => this.onHelperClosed(client, why),
            log: (line) => this.opts.log?.(line),
            fault: (e) => this.opts.log?.(`helper: a handler threw: ${e instanceof Error ? e.message.slice(0, 200) : "an error"}`),
          },
          this.timeouts,
        );
        await client.ready();
      } catch (e) {
        client?.shutdown();
        throw new ScreenError("unavailable", e instanceof Error ? e.message : "the screen helper couldn't start");
      }
      if (this.closed) {
        client.shutdown();
        throw new ScreenError("closed", "this environment's screen control is closing");
      }
      this.helper = client;
      return client;
    })();
    this.helperUp = up;
    const clear = (): void => { if (this.helperUp === up) this.helperUp = undefined; };
    up.then(clear, clear);
    return up;
  }

  private onHelperClosed(client: HelperClient | undefined, why: string): void {
    if (client === undefined || this.helper !== client) return;
    // The helper is gone (it exited, or its wire broke and it is being killed): nothing can inject a release now, so a button or key a
    // viewer held stays as the system has it. When the helper is alive (a stream that stopped, the engine closing, a viewer going) the
    // release goes first, in `detachControl`; and a helper whose engine died lets go of what it holds itself, as it exits (the helper's
    // own `shutdown`).
    this.helper = undefined;
    this.grants = undefined;
    this.shapes.clear();
    this.lastCursor = undefined;
    const cap = this.capture;
    if (cap !== undefined) this.failCapture(cap, why, "failed");
  }

  private onEvent(ev: Record<string, unknown> & { ev: string }): void {
    switch (ev.ev) {
      case "stopped": {
        // A stream the helper replaced (a restart we asked for) is not an end.
        if (ev.reason === "restarted") return;
        // macOS ended the capture because the permission was declined or is pending: the viewers are told in words, as a failure.
        if (ev.reason === "permission") {
          const gone = this.capture;
          if (gone !== undefined) this.failCapture(gone, PERMISSION_STOPPED, "failed");
          return;
        }
        // One we asked for has no capture any more; one with a capture is the helper's own. A start still waiting on someone at the computer
        // ends through its start's own error (its words: declined at the computer), not here.
        const cap = this.capture;
        if (cap !== undefined && cap.waiting !== undefined) return;
        if (cap !== undefined) this.failCapture(cap, `the screen capture stopped${typeof ev.reason === "string" ? ` (${ev.reason})` : ""}`, ev.reason === "failed" ? "failed" : "stopped");
        return;
      }
      case "started": {
        const cap = this.capture;
        if (cap !== undefined) cap.restarting = false;
        if (cap !== undefined && cap.mode === "video" && ev.codec === "jpeg") cap.noEncoder = true;
        // The sound ends with the stream it went with.
        this.soundSaid = undefined;
        this.tuneSound();
        this.opts.log?.(`capture started: ${Number(ev.width) || 0}x${Number(ev.height) || 0}, ${typeof ev.codec === "string" ? ev.codec.slice(0, 16) : "video"}, encoder ${typeof ev.encoder === "string" ? ev.encoder.slice(0, 100) : "not named"}${ev.hardware === true ? " (hardware)" : ""}${typeof ev.encoderMs === "number" && typeof ev.captureMs === "number" ? `, the encoder in ${Math.round(ev.encoderMs)} ms, the system's capture in ${Math.round(ev.captureMs)} ms` : ""}`);
        return;
      }
      case "codecFailed": {
        // Its encoder for the better video stopped working: the helper makes no more of it, and begins anew with the next one.
        const cap = this.capture;
        if (cap !== undefined && this.helper !== undefined && cap.mode === "video" && cap.restarting !== true) this.restart(this.helper, cap, `the encoder for ${typeof ev.codec === "string" ? ev.codec.slice(0, 16) : "the better video"} failed: the video goes on in the next one`);
        return;
      }
      case "stats":
        this.onHelperStats(ev);
        return;
      case "cursor":
        if (typeof ev.x === "number" && typeof ev.y === "number" && typeof ev.shapeId === "string") this.onCursor({ x: ev.x, y: ev.y, shapeId: ev.shapeId });
        return;
      case "cursorShape": {
        const shape = ScreenControlEvent.safeParse({ ev: "cursorShape", shapeId: ev.shapeId, png: ev.png, hotspot: ev.hotspot, sharp: ev.sharp });
        if (shape.success && shape.data.ev === "cursorShape") this.onShape(shape.data);
        return;
      }
      case "notice": {
        // A line the helper has for the person while the watch goes on (this computer is locked; a window that can't be controlled).
        const text = helperNotice(ev.text);
        if (text === undefined) { this.noticeDropped(); return; }
        const cap = this.capture;
        if (cap === undefined) return;
        const over = helperNotice(ev.over);
        if (over !== undefined) {
          cap.holds = cap.holds.filter((t) => t !== over);
          this.noticeOver(cap, over, text);
          return;
        }
        if (ev.brief !== true) cap.holds = [...cap.holds.filter((t) => t !== text).slice(-7), text];
        for (const v of cap.viewers) if (v.control !== undefined) this.noticeTo(v.control, text, ev.brief === true);
        return;
      }
      case "clipboardChanged": {
        // Read only for the viewer whose own press just now may have copied: nobody's copy at this computer goes anywhere.
        let of: { v: Viewer; c: Control } | undefined;
        for (const v of this.capture?.viewers ?? []) {
          const c = v.control;
          if (c?.clips === true && this.now() - c.pressedAt <= COPIED_WITHIN_MS && (of === undefined || c.pressedAt > of.c.pressedAt)) of = { v, c };
        }
        // A copy of someone at that computer meanwhile isn't sent, not even when an earlier question is answered only now.
        this.clipFor = of;
        if (of !== undefined) this.helper?.send({ op: "clipboardRead" });
        return;
      }
      case "clipboard": {
        const of = this.clipFor;
        // A question of macOS's would stand on the screen he sees; what he copied comes once it can be read.
        if (ev.none === "asking") {
          if (of !== undefined && of.v.control === of.c) this.writeLine(of.c, JSON.stringify({ ev: "notice", text: CLIPBOARD_ASKED, brief: true } satisfies ScreenControlNotice));
          return;
        }
        this.clipFor = undefined;
        if (of === undefined || of.v.control !== of.c) return;
        if (typeof ev.data !== "string" || (ev.type !== "text" && ev.type !== "png")) {
          const why = ev.none === "files" ? "Files aren't copied between the two screens." : ev.none === "denied" ? "macOS doesn't let MOSS Screen read the clipboard there. System Settings there, Privacy & Security, allows it." : ev.none === "large" ? clipProblem("text", Number.MAX_SAFE_INTEGER, false) : undefined;
          if (why !== undefined) this.writeLine(of.c, JSON.stringify({ ev: "notice", text: why, brief: true } satisfies ScreenControlNotice));
          return;
        }
        const clip: Clip = { type: ev.type, data: ev.data };
        const last = this.clipLast;
        this.clipLast = { data: clip.data, at: this.now() };
        if (last !== undefined && last.data === clip.data && this.now() - last.at < CLIP_ECHO_MS) return;
        const problem = clipProblem(clip.type, clipBytes(clip.data), of.v.relayed);
        if (problem !== undefined) { this.writeLine(of.c, JSON.stringify({ ev: "notice", text: problem, brief: true } satisfies ScreenControlNotice)); return; }
        this.opts.log?.(`watch ${of.v.id}: ${clip.type === "png" ? "a picture" : "text"} copied here, ${clipBytes(clip.data)} bytes`);
        void this.sendClip(of.c, clip);
        return;
      }
      case "restoreToken": {
        // A Wayland desktop kept the person's choice: the token is kept for the next start (never logged, never sent to a viewer).
        const store = (this.opts.helper as ScreenHelperStart).restoreToken;
        if (store === undefined || !validRestoreToken(ev.token)) return;
        this.dialogHold?.();
        try {
          store.write(ev.token);
          this.opts.log?.("the desktop's restore token was kept");
        } catch {
          this.opts.log?.("the desktop's restore token couldn't be kept");
        }
        return;
      }
      case "error":
        // An input the helper couldn't post and the like: a few lines in the log, never more.
        if (this.helperErrors++ < 20) this.opts.log?.(`helper: ${typeof ev.message === "string" ? ev.message.slice(0, 200) : "an error"}`);
        return;
      default:
        return;
    }
  }

  /** One line at a time, so what else the control stream carries goes between them. */
  private async sendClip(c: Control, clip: Clip): Promise<void> {
    this.clipId = (this.clipId + 1) % 2 ** 31;
    for (const part of clipParts(this.clipId, clip)) {
      try { await c.stream.write(utf8.encode(`${JSON.stringify({ ev: "clip", ...part } satisfies ScreenControlClip)}\n`)); } catch { return; }
    }
  }

  /** The helper's capture or process ended on its own: its viewers are told and go. */
  private failCapture(cap: Capture, why: string, reason: ScreenEndReason): void {
    if (this.capture === cap) {
      this.capture = undefined;
      cap.frames.clear();
    }
    for (const v of [...cap.viewers]) this.removeViewer(v, reason, why, true);
    this.touch();
  }

  // -----------------------------------------------------------------------------------------------
  // Video: the helper's frames to each viewer
  // -----------------------------------------------------------------------------------------------

  /** While this Mac's lock screen is opened with the person's password no picture of it goes to anybody, and no viewer types into it (screen/unlock.ts). */
  blind(on: boolean): void {
    this.blinded = on;
    const cap = this.capture;
    if (on || cap === undefined) return;
    for (const v of cap.viewers) v.needKey = true;
    this.askKey(cap, true);
  }

  private onVideo(frame: Uint8Array): void {
    const head = peekFrame(frame);
    const cap = this.capture;
    if (this.blinded && head !== undefined && (head.kind === FRAME_KIND.frame || head.kind === FRAME_KIND.sound)) {
      if (head.kind === FRAME_KIND.frame) this.helperAck(head.timestamp);
      return;
    }
    if (head === undefined) {
      this.opts.log?.("helper: a video message that is not a stream frame was dropped");
      return;
    }
    // Of a stream that is being replaced nothing is sent on: the viewers wait for the new one's config.
    if (cap === undefined || (cap.restarting === true && head.kind !== FRAME_KIND.ended)) return;
    switch (head.kind) {
      case FRAME_KIND.config: {
        // Stills where video was asked are a helper with no encoder: its pictures are shown as they are.
        const says = configSays(frame);
        if (says?.codec === "jpeg" && cap.mode === "video") cap.noEncoder = true;
        const is = says?.codec === "hevc" ? "hevc" : says?.codec === "h264" && /^avc1\.64/i.test(says.codecString) ? "h264-high" : undefined;
        cap.runs = is !== undefined && cap.asked.includes(is) ? is : undefined;
        cap.config = frame;
        if (this.suit(cap, "a viewer can't show the video that came: it goes on in one that everyone can")) return;
        for (const v of cap.viewers) {
          // (Of a stream another start has already taken the place of.)
          if (is === "hevc" && !v.codecs.includes("hevc")) continue;
          this.send(v, frame, head);
          v.needKey = true; // a config is followed by a keyframe
        }
        return;
      }
      case FRAME_KIND.ended: {
        // The helper ended the stream on its own: its viewers are told (the helper's own frame) and go.
        const ended = endedInfo(frame);
        this.capture = undefined;
        cap.frames.clear();
        for (const v of [...cap.viewers]) this.endViewerWith(v, frame, ended.reason === "failed" ? "failed" : "stopped", ended.message, true);
        this.touch();
        return;
      }
      case FRAME_KIND.frame:
        this.frame(cap, frame, head);
        return;
      case FRAME_KIND.sound: {
        // Each viewer gets what it chose and nothing else: a packet says which of them it is. Late sound is worth nothing: a viewer that is behind misses some.
        const n = this.helper?.knowsAppSounds === true ? soundNumber(frame) : undefined;
        const plain = plainSound(frame);
        for (const v of cap.viewers) {
          const h = v.control?.hears;
          if (h === undefined || (n === undefined ? h.from !== "all" : this.soundNumbers.get(heardKey(h)) !== n)) continue;
          if (v.configSent && v.backlog < SOUND_BACKLOG_MAX) this.send(v, plain, head);
        }
        return;
      }
    }
  }

  private high(v: Viewer): number {
    return Math.max(this.tuning.highWaterMinBytes, Math.round(((v.kbps * 1000) / 8) * this.tuning.highWaterSeconds));
  }

  private low(v: Viewer): number {
    return this.high(v) * this.tuning.lowWaterFraction;
  }

  private frame(cap: Capture, bytes: Uint8Array, head: FrameHead): void {
    const now = this.now();
    cap.clockUs = Math.min(cap.clockUs ?? Infinity, now * 1000 - head.timestamp);
    if (head.key) cap.keyAskedAt = undefined;
    const rec: FrameRec = { acked: false, receivers: new Set() };
    for (const v of cap.viewers) {
      if (!v.configSent) {
        v.dropped++;
        continue;
      }
      const high = this.high(v);
      const low = this.low(v);
      if (v.backlog > low) v.calmSince = now;
      if (v.backlog > high) this.fellBehind(v, now);
      if (v.needKey && (!head.key || v.backlog > low)) {
        // Deltas wait for a keyframe; so does a keyframe while the link is still full (newest only, for video).
        v.dropped++;
        continue;
      }
      if (v.unacked.length >= v.window) {
        // The window's frames are out and unanswered: this one is not sent, and the deltas after it wait for a keyframe.
        if (now - v.unacked[0]!.at > this.tuning.ackTimeoutMs) {
          this.clearUnacked(cap, v); // acks stopped: let the window go and start again from a keyframe
          delete v.answerMs;
          v.needKey = true;
        } else {
          v.dropped++;
          // A window full for a round trip is no sign of a narrow link; one full for `ackSlowMs` is, once per lowering.
          const oldest = v.unacked[0]!;
          if (now - oldest.at > this.tuning.ackSlowMs && (v.loweredAt === undefined || oldest.at > v.loweredAt)) this.fellBehind(v, now);
          else v.needKey = true;
        }
        continue;
      }
      v.needKey = false;
      this.send(v, bytes, head);
      rec.receivers.add(v);
      if (v.kbps < v.maxKbps && now - v.calmSince >= this.tuning.raiseAfterMs) {
        v.kbps = Math.min(v.maxKbps, Math.round(v.kbps * this.tuning.raiseFactor));
        v.calmSince = now;
        v.raised++;
      }
    }
    // Nobody was sent it: the helper needn't wait for it.
    if (rec.receivers.size === 0) this.helperAck(head.timestamp);
    else cap.frames.set(head.timestamp, rec);
    if ([...cap.viewers].some((v) => v.needKey && v.configSent && v.backlog <= this.low(v) && this.hasRoom(v, now))) this.askKey(cap, false);
    this.syncKbps(cap);
  }

  /** A keyframe that came now would be sent on. With the window full it would be dropped like any other picture: then only when the viewer's next answer is
   *  due, so that the keyframe is there with it (its answer, or the timer that lets the window go, asks for one in any case). */
  private hasRoom(v: Viewer, now: number): boolean {
    if (v.unacked.length < v.window) return true;
    return v.answerMs !== undefined && Math.abs(now - v.unacked[0]!.at - v.answerMs) <= KEY_AHEAD_MS;
  }

  private fellBehind(v: Viewer, now: number): void {
    v.needKey = true;
    if (v.loweredAt !== undefined && now - v.loweredAt < this.tuning.lowerEveryMs) return;
    const next = Math.max(Math.min(v.maxKbps, this.tuning.minKbps), Math.round(v.kbps * this.tuning.lowerFactor));
    if (next < v.kbps) v.lowered++;
    v.kbps = next;
    v.loweredAt = now;
  }

  private send(v: Viewer, bytes: Uint8Array, head: FrameHead): void {
    if (v.done) return;
    v.backlog += bytes.byteLength;
    if (head.kind === FRAME_KIND.config) v.configSent = true;
    if (head.kind === FRAME_KIND.frame) {
      v.sent++;
      v.bytes += bytes.byteLength;
      v.unacked.push({ ts: head.timestamp, at: this.now() });
      if (v.ackTimer === undefined) this.watchAcks(v);
    }
    if (head.kind === FRAME_KIND.sound) v.bytes += bytes.byteLength;
    const size = bytes.byteLength;
    v.link.write(bytes).then(
      () => {
        v.backlog -= size;
        // Caught up while waiting for a keyframe: ask for one now rather than at the next frame.
        const cap = this.capture;
        if (!v.done && cap !== undefined && v.needKey && v.configSent && v.backlog <= this.low(v)) this.askKey(cap, false);
      },
      () => {
        v.backlog -= size;
        this.removeViewer(v, "gone");
      },
    );
  }

  /** A viewer's acks: each frees its frame and the ones before it. */
  private onAck(v: Viewer, bytes: Uint8Array): void {
    const cap = this.capture;
    let stamps: number[];
    try {
      stamps = v.acks.push(bytes);
    } catch {
      this.removeViewer(v, "gone");
      return;
    }
    for (const ts of stamps) {
      const at = v.unacked.findIndex((u) => u.ts === ts);
      if (at < 0) continue;
      const now = this.now();
      const took = now - v.unacked[at]!.at;
      v.round.n++;
      v.round.ms += took;
      v.answerMs = took;
      // The picture stood still about that long for this viewer: how long, and whether the link had taken the bytes by then.
      if (took >= LATE_ANSWER_MS && now - (v.lateSaidAt ?? -Infinity) >= LATE_ANSWER_EVERY_MS) {
        v.lateSaidAt = now;
        this.opts.log?.(`watch ${v.id}: a picture was answered ${Math.round(took)} ms after it was sent (${v.unacked.length} of ${v.window} out, ${v.backlog} bytes the link had not taken, stream time ${Math.round(ts / 1000)} ms)`);
      }
      for (const gone of v.unacked.splice(0, at + 1)) this.release(cap, v, gone.ts, true);
    }
    if (v.unacked.length === 0) this.cancelAckTimer(v);
    if (v.done || cap === undefined) return;
    if (v.acks.takeKeyRequest()) this.keyRequest(cap, v);
    if (stamps.length > 0 && v.needKey && v.configSent && v.backlog <= this.low(v) && v.unacked.length < v.window) this.askKey(cap, false);
  }

  /** The viewer is done with a frame it was sent (`acked`, or let go): the helper hears of it from the first viewer that acks it, or from the last that lets it go. */
  private release(cap: Capture | undefined, v: Viewer, ts: number, acked: boolean): void {
    const rec = cap?.frames.get(ts);
    if (cap === undefined || rec === undefined) return;
    rec.receivers.delete(v);
    if (!rec.acked && (acked || rec.receivers.size === 0)) {
      rec.acked = true;
      this.helperAck(ts);
    }
    if (rec.receivers.size === 0) cap.frames.delete(ts);
  }

  /** The helper may be waiting on these very frames, so the next frame can't
   *  be the only place we check for a stalled viewer. One timer per viewer,
   *  left running across partial acks instead of resetting it every frame. */
  private watchAcks(v: Viewer): void {
    const oldest = v.unacked[0];
    if (!oldest) return;
    const left = this.tuning.ackTimeoutMs - (this.now() - oldest.at);
    v.ackTimer = this.ackClock.setTimeout(() => {
      delete v.ackTimer;
      const cap = this.capture, first = v.unacked[0];
      if (v.done || !cap || !first) return;
      if (this.now() - first.at < this.tuning.ackTimeoutMs) return this.watchAcks(v);
      this.clearUnacked(cap, v);
      delete v.answerMs;
      v.needKey = true;
      if (v.configSent && v.backlog <= this.low(v)) this.askKey(cap, false);
    }, Math.max(1, Math.ceil(left)));
  }

  private cancelAckTimer(v: Viewer): void {
    if (v.ackTimer !== undefined) this.ackClock.clearTimeout(v.ackTimer);
    delete v.ackTimer;
  }

  private clearUnacked(cap: Capture | undefined, v: Viewer): void {
    this.cancelAckTimer(v);
    for (const u of v.unacked.splice(0)) this.release(cap, v, u.ts, false);
  }

  private helperAck(timestamp: number): void {
    this.helper?.send({ op: "ack", timestamp, needKeyframe: false });
  }

  /** Ask the helper once per viewer interval, even if the screen stays still. */
  private keyRequest(cap: Capture, v: Viewer): void {
    v.keyframes.request(() => {
      if (v.done || this.capture !== cap) return;
      v.needKey = true;
      this.askKey(cap, true);
    });
  }

  /** Asks the helper for a keyframe, at most once per `keyframeRetryMs` unless `force` (a viewer joined or asked). */
  private askKey(cap: Capture, force: boolean): void {
    if (this.capture !== cap) return;
    const now = this.now();
    if (!force && cap.keyAskedAt !== undefined && now - cap.keyAskedAt < this.tuning.keyframeRetryMs) return;
    cap.keyAskedAt = now;
    this.helper?.send({ op: "keyframe" });
  }

  /** The helper's bitrate ceiling is the lowest any viewer can take. */
  private syncKbps(cap: Capture): void {
    if (this.capture !== cap || cap.viewers.size === 0 || cap.mode === "stills") return;
    // A relay's share is one for pictures and sound together.
    const kbps = Math.min(...[...cap.viewers].map((v) => v.kbps - (v.relayed && v.control?.hears !== undefined ? SOUND_RELAY_KBPS : 0)));
    if (kbps === cap.kbps) return;
    cap.kbps = kbps;
    this.helper?.send({ op: "bitrate", kbps });
  }

  // -----------------------------------------------------------------------------------------------
  // Ending a viewer, and the capture with its last one
  // -----------------------------------------------------------------------------------------------

  /** A viewer goes. `stopped`: it asked, or the engine closes, or the helper ended the stream (told: an `ended` frame, then the stream ends). `gone`: its device or link went (the stream is aborted). `failed`: the capture or the helper failed (told, and the device hears `screen_ended`). */
  private removeViewer(v: Viewer, how: "stopped" | "gone" | "failed", message?: string, emit = false): void {
    if (v.done) return;
    if (how === "gone") {
      this.detach(v);
      v.link.abort("the screen session ended");
      this.afterRemove(v);
      return;
    }
    const frame = encodeStreamFrame({ kind: "ended", reason: how, ...(message !== undefined ? { message: message.slice(0, 256) } : {}) });
    this.endViewerWith(v, frame, how, message, emit);
  }

  /** Ends a viewer with a frame of the stream that says why (the helper's own, or the engine's), and tells its device when the session was running and ended on its own. */
  private endViewerWith(v: Viewer, frame: Uint8Array, how: "stopped" | "failed", message?: string, emit = false): void {
    if (v.done) return;
    const wasLive = v.live;
    this.detach(v);
    v.link.write(frame).catch(() => undefined);
    v.link.end();
    if (wasLive && emit) {
      this.opts.emit?.(v.device, { type: "screen_ended", stream: v.id, display: v.display, reason: how, ...(message !== undefined ? { message: message.slice(0, 256) } : {}) });
    }
    this.afterRemove(v);
  }

  /** The helper's numbers, once a second while it captures: each viewer that has a control stream is told how its session runs. */
  private onHelperStats(ev: Record<string, unknown>): void {
    const cap = this.capture;
    if (cap === undefined) return;
    this.keepGrantsFresh(cap);
    const askedAt = cap.toldAt;
    cap.toldAt = this.now();
    cap.locked = ev.locked === true;
    cap.otherUser = ev.away === true;
    cap.soundApps = (Array.isArray(ev.soundApps) ? ev.soundApps : []).flatMap((a: unknown) => {
      const one = ScreenSoundApp.safeParse(typeof a === "object" && a !== null && typeof (a as { name?: unknown }).name === "string" ? { ...a, name: (a as { name: string }).name.slice(0, 80) } : a);
      return one.success ? [one.data] : [];
    }).slice(0, SCREEN_SOUND_APPS_MAX);
    cap.soundGone = Array.isArray(ev.soundGone) ? ev.soundGone.filter((n): n is number => typeof n === "number") : [];
    const captured = typeof ev.captured === "number" ? ev.captured : undefined;
    const busy = typeof ev.busy === "number" ? ev.busy : 0;
    const before = cap.told;
    cap.told = captured === undefined ? undefined : { captured, busy };
    const second = captured === undefined || before === undefined ? undefined : { changed: captured - before.captured, busy: busy - before.busy };
    cap.encodeMs = typeof ev.encodeMs === "number" && ev.encodeMs >= 0 ? Math.round(ev.encodeMs * 10) / 10 : undefined;
    const now = this.now();
    cap.changed = second === undefined || askedAt === undefined ? undefined : Math.round((second.changed * 1000) / Math.max(1, now - askedAt));
    if (typeof ev.kbps === "number" && typeof ev.lowered === "number") {
      const at = cap.pace !== undefined && ev.lowered > cap.pace.lowered ? now : cap.pace?.at;
      cap.pace = { kbps: ev.kbps, lowered: ev.lowered, ...(at !== undefined ? { at } : {}) };
    }
    for (const v of cap.viewers) {
      v.roundMs = v.round.n === 0 ? undefined : Math.round((v.round.ms / v.round.n) * 10) / 10;
      v.round = { n: 0, ms: 0 };
      const took = Math.max(1, now - v.counted.at);
      const fps = Math.round(((v.sent - v.counted.sent) * 10_000) / took) / 10;
      v.counted = { at: now, sent: v.sent };
      if (v.control === undefined || v.control.backlog > this.tuning.controlBacklogMax) continue;
      const limit = this.limitOf(cap, v, second);
      this.writeLine(v.control, JSON.stringify({ ev: "stats", path: v.path, fps: Math.min(1000, fps), kbps: this.kbpsOf(cap, v), maxKbps: Math.round(v.maxKbps), ...(limit !== undefined ? { limit } : {}), ...(cap.locked === true ? { locked: true as const } : {}), ...(cap.otherUser === true ? { otherUser: true as const } : {}), ...(this.helper?.knowsClipboard === true && this.grants?.accessibility !== false ? { clip: true as const } : {}), ...(this.helper?.knowsSound === true && cap.mode === "video" ? { sound: true as const } : {}), ...this.soundFrom(cap, v), ...(cap.encodeMs !== undefined ? { encodeMs: cap.encodeMs } : {}), ...(v.roundMs !== undefined ? { roundMs: v.roundMs } : {}) } satisfies ScreenControlStats));
    }
  }

  /** The bitrate a viewer's pictures are held to: its own ceiling, or less where the helper paces itself below it. */
  private kbpsOf(cap: Capture | undefined, v: Viewer): number {
    return Math.round(cap?.mode === "video" && cap.pace !== undefined ? Math.min(v.kbps, cap.pace.kbps) : v.kbps);
  }

  /** What holds a viewer's pictures back now, the first that applies, or undefined for nothing. */
  private limitOf(cap: Capture, v: Viewer, second: { changed: number; busy: number } | undefined): ScreenLimit | undefined {
    if (cap.mode === "stills") return "preview";
    if (cap.noEncoder === true) return "encoder";
    if (cap.narrow) return v.relayed ? "relay" : "shared";
    if (v.kbps < v.maxKbps || (cap.pace?.at !== undefined && this.now() - cap.pace.at < SLOW_SAID_MS)) return "link";
    if (second !== undefined && second.busy > second.changed / 4) return "busy";
    if (second !== undefined && second.changed < this.tuning.quietFps) return "quiet";
    return undefined;
  }

  /** The helper sends what its viewers want to hear, each thing once, and less of it where one of them goes through a relay. */
  private tuneSound(): void {
    if (this.helper?.knowsSound !== true || this.capture === undefined) return;
    this.syncKbps(this.capture);
    const apps = this.helper.knowsAppSounds;
    const wanted = new Map<string, { heard: Heard; kbps: number }>();
    for (const v of this.capture.mode === "video" ? this.capture.viewers : []) {
      const heard = v.control?.hears;
      // A helper that sends only everything is never asked for less: that viewer hears nothing.
      if (heard === undefined || (!apps && heard.from !== "all")) continue;
      const key = heardKey(heard), kbps = v.relayed ? SOUND_RELAY_KBPS : SOUND_KBPS;
      wanted.set(key, { heard, kbps: Math.min(kbps, wanted.get(key)?.kbps ?? kbps) });
    }
    for (const key of [...this.soundNumbers.keys()]) if (!wanted.has(key)) this.soundNumbers.delete(key);
    for (const key of wanted.keys()) if (!this.soundNumbers.has(key)) this.soundNumbers.set(key, this.freeSoundNumber());
    const all = wanted.get("all");
    const op = apps
      ? { op: "sounds", list: [...wanted].map(([key, w]) => ({ n: this.soundNumbers.get(key)!, kbps: w.kbps, ...w.heard })) }
      : all === undefined ? { op: "sound", on: false } : { op: "sound", on: true, kbps: all.kbps };
    const said = JSON.stringify(op);
    if (said === this.soundSaid || (this.soundSaid === undefined && wanted.size === 0)) return;
    this.soundSaid = said;
    this.helper.send(op);
  }

  private freeSoundNumber(): number {
    const used = new Set(this.soundNumbers.values());
    do this.soundNext = (this.soundNext + 1) % 256; while (used.has(this.soundNext));
    return this.soundNext;
  }

  /** What a viewer is told of whose sound it can have: the helper's own list, each app as the protocol has it. */
  private soundFrom(cap: Capture, v: Viewer): Pick<ScreenControlStats, "soundFrom"> {
    if (this.helper?.knowsAppSounds !== true || cap.mode !== "video") return {};
    const h = v.control?.hears, n = h?.from === "app" ? this.soundNumbers.get(heardKey(h)) : undefined;
    return { soundFrom: { apps: cap.soundApps ?? [], ...(n !== undefined && cap.soundGone?.includes(n) === true ? { gone: true as const } : {}) } };
  }

  /** A viewer's own line: a mark is answered with the stream's time now, a report goes to the log. */
  private onNote(v: Viewer, c: Control, note: ScreenViewerNote): void {
    if (note.kind === "report") {
      v.report = note;
      this.opts.log?.(`watch ${v.id}: ${reportWords(note)}, ${this.capture?.runs ?? this.capture?.mode ?? "video"}, ${v.path}, ${this.kbpsOf(this.capture, v)} of ${Math.round(v.maxKbps)} kbps, ${v.dropped} dropped, ${v.lowered + (this.capture?.pace?.lowered ?? 0)} times lowered${this.capture?.changed === undefined ? "" : `, the screen gave ${this.capture.changed} a second`}${this.capture?.encodeMs === undefined ? "" : `, capture to encoded ${this.capture.encodeMs} ms`}${v.roundMs === undefined ? "" : `, sent to acknowledged ${v.roundMs} ms`}`);
      return;
    }
    if (note.kind === "clips") { c.clips = true; return; }
    if (note.kind === "sound" || note.kind === "hear") {
      c.hears = note.kind === "sound" ? (note.on ? { from: "all" } : undefined) : note.app === undefined ? { from: "front" } : { from: "app", app: note.app };
      this.tuneSound();
      return;
    }
    const clock = this.capture?.clockUs;
    if (clock === undefined) return;
    this.writeLine(c, JSON.stringify({ ev: "mark", id: note.id, at: Math.max(0, Math.round(this.now() * 1000 - clock)) } satisfies ScreenControlMark));
  }

  /** Takes a viewer out of every table; its control stream ends with it, after what it held is released. */
  private detach(v: Viewer): void {
    v.done = true;
    v.keyframes.cancel();
    clearTimeout(v.directTimer);
    if (v.live) this.opts.log?.(`watch ${v.id} ended after ${Math.round((this.now() - v.since) / 1000)} s: ${v.sent} pictures sent (${Math.round(v.bytes / 1000)} KB), ${v.dropped} dropped, ${v.lowered} times lowered, ${v.path}${v.report !== undefined ? `; the viewer last saw ${reportWords(v.report)}` : ""}`);
    v.offData();
    v.offEnd();
    this.viewers.delete(v.id);
    this.tellWatched();
    const cap = this.capture;
    if (v.control !== undefined) this.detachControl(v, v.control, true);
    this.clearUnacked(cap, v);
    cap?.viewers.delete(v);
  }

  private tellWatched(): void {
    this.opts.watched?.([...this.viewers.values()].filter((v) => v.mode === "video").length);
  }

  private afterRemove(v: Viewer): void {
    this.opts.ended?.(v.id);
    const cap = this.capture;
    if (cap === undefined) {
      this.touch();
      return;
    }
    if (cap.viewers.size > 0) {
      if (!this.widen(cap, "no relayed viewer is left: the full video") && !this.suit(cap, "everyone who is left can show a better video")) this.syncKbps(cap);
      return;
    }
    this.releaseCapture(cap);
  }

  /** No viewer is left: the capture stops, and the next one waits for the helper's word that it has. */
  private releaseCapture(cap: Capture): void {
    if (this.capture !== cap) return;
    this.capture = undefined;
    cap.frames.clear();
    const helper = this.helper;
    const settle = (async () => {
      // Started late (every viewer left while the helper was starting it): it is stopped once it has started.
      const ran = await cap.started;
      if (ran && helper !== undefined && !helper.closed) await helper.stop();
    })();
    this.settling = settle;
    void settle.finally(() => {
      if (this.settling === settle) this.settling = undefined;
      this.touch();
    });
  }

  // -----------------------------------------------------------------------------------------------
  // Input and the cursor (`screen.control`)
  // -----------------------------------------------------------------------------------------------

  private onControlData(v: Viewer, c: Control, bytes: Uint8Array): void {
    let lines: string[];
    try {
      lines = c.lines.push(bytes);
    } catch {
      c.stream.abort("a control line is too long");
      this.detachControl(v, c, false);
      return;
    }
    for (const line of lines) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        c.ignored++;
        continue;
      }
      const input = ScreenInput.safeParse(value);
      if (!input.success) {
        const note = ScreenViewerNote.safeParse(value);
        if (note.success) { this.onNote(v, c, note.data); continue; }
        const part = ScreenViewerClip.safeParse(value);
        if (!part.success) { c.ignored++; continue; }
        const clip = c.clip.push(part.data);
        // In its place among the inputs: the paste keys come right after it.
        if (clip !== undefined && this.helper?.knowsClipboard === true) this.forwardInput(v, c, { kind: "clip", clip });
        continue;
      }
      this.forwardInput(v, c, input.data);
    }
  }

  /** The grants read again in a running session: a withdrawn Screen Recording ends its viewers. Never rejects. */
  private rereadGrants(helper: HelperClient, cap: Capture): Promise<void> {
    return helper.permissions().then(
      (g) => {
        if (this.helper !== helper || this.capture !== cap) return;
        this.tookGrants(g);
        this.kept = undefined;
        if (!g.screenRecording) for (const viewer of [...cap.viewers]) this.removeViewer(viewer, "failed", PERMISSION_STOPPED, true);
      },
      () => undefined,
    );
  }

  /** While input comes, the grants are read again before they are too old for it: the read then runs beside the person's input, not in front of it. While
   *  someone reads that control isn't allowed they are read too, so that line goes once it is. */
  private keepGrantsFresh(cap: Capture): void {
    const now = this.now();
    if (this.helper === undefined || this.inputAwaitingGrants !== undefined) return;
    if (this.grants?.accessibility === false && [...cap.viewers].some((v) => v.control?.stands.includes(ACCESSIBILITY_OFF))) {
      if (now - this.grantsReadAt < GRANTS_REREAD_MS) return;
    } else if (this.grants?.accessibility !== true || now - this.inputAt > INPUT_RECENT_MS || now - this.grantsReadAt < GRANTS_REREAD_MS / 4) return;
    void this.rereadGrants(this.helper, cap);
  }

  /** One input to the helper: display points become global points by adding the display's origin; a point off the display is brought to its edge. */
  private forwardInput(v: Viewer, c: Control, input: HeldInput): void {
    const cap = this.capture;
    const helper = this.helper;
    if (cap === undefined || helper === undefined || !cap.viewers.has(v) || v.control !== c || this.blinded) return;
    // Recheck on input so both a new Accessibility grant and its withdrawal reach an
    // existing session. No process restart; while the person is at work the read is renewed beside the input (`keepGrantsFresh`), so theirs rarely waits. The input that arrives
    // while that read is in flight waits for it, in order (a button's down is never sent without its up). Refused input is answered once
    // with one plain line, and dropped.
    this.inputAt = this.now();
    if (input.kind !== "move" && input.kind !== "clip") c.pressedAt = this.inputAt;
    if (this.grants !== undefined) {
      if (this.inputAwaitingGrants !== undefined) {
        // Full: a move is the one input that may go (a later move says where the pointer is); anything else takes the oldest move's place,
        // so a button's up or a key is never dropped for the moves before it.
        if (this.inputAwaitingGrants.length < HELD_INPUT_MAX) this.inputAwaitingGrants.push({ v, c, input });
        else if (input.kind !== "move") {
          const oldestMove = this.inputAwaitingGrants.findIndex((h) => h.input.kind === "move");
          if (oldestMove >= 0) {
            this.inputAwaitingGrants.splice(oldestMove, 1);
            this.inputAwaitingGrants.push({ v, c, input });
          }
        }
        return;
      }
      if (this.now() - this.grantsReadAt >= GRANTS_REREAD_MS) {
        const held = [{ v, c, input }];
        this.inputAwaitingGrants = held;
        this.grantsReadAt = this.now();
        void this.rereadGrants(helper, cap).finally(() => {
          if (this.inputAwaitingGrants === held) this.inputAwaitingGrants = undefined;
          for (const h of held) this.forwardInput(h.v, h.c, h.input);
        });
        return;
      }
    }
    if (this.grants?.accessibility === false) {
      if (!c.noticed) {
        c.noticed = true;
        this.noticeTo(c, ACCESSIBILITY_OFF);
      }
      return;
    }
    const d = cap.display;
    const gx = (x: number): number => d.x + Math.min(Math.max(x, 0), Math.max(0, d.width - 1));
    const gy = (y: number): number => d.y + Math.min(Math.max(y, 0), Math.max(0, d.height - 1));
    switch (input.kind) {
      case "move":
        helper.send({ op: "input", kind: "move", x: gx(input.x), y: gy(input.y) });
        return;
      case "down":
      case "up": {
        const x = gx(input.x);
        const y = gy(input.y);
        if (input.kind === "down") c.buttons.set(input.button, { x, y });
        else c.buttons.delete(input.button);
        helper.send({ op: "input", kind: input.kind, button: input.button, x, y, clicks: input.clicks });
        return;
      }
      case "wheel":
        helper.send({ op: "input", kind: "wheel", dx: input.dx, dy: input.dy });
        return;
      case "keyDown":
      case "keyUp":
        if (input.kind === "keyDown") c.keys.set(input.code, input.flags);
        else c.keys.delete(input.code);
        helper.send({ op: "input", kind: input.kind, code: input.code, ...(input.flags !== undefined ? { flags: input.flags } : {}) });
        return;
      case "text":
        helper.send({ op: "input", kind: "text", text: input.text });
        return;
      case "clip":
        this.opts.log?.(`watch ${v.id}: ${input.clip.type === "png" ? "a picture" : "text"} pasted here, ${clipBytes(input.clip.data)} bytes`);
        this.clipLast = { data: input.clip.data, at: this.now() };
        helper.send({ op: "clipboard", type: input.clip.type, data: input.clip.data });
        return;
    }
  }

  /** The control stream ended (the viewer's, or the session's): what it still held down is released. `end`: the session ended, so the stream is ended from here. */
  private detachControl(v: Viewer, c: Control, end: boolean): void {
    if (v.control !== c) return;
    v.control = undefined;
    if (c.hears !== undefined) this.tuneSound();
    c.offData();
    c.offEnd();
    // Released whenever the helper is there, whether or not the capture still runs: a capture that ended on its own leaves a
    // button or a key held down on this computer otherwise.
    const helper = this.helper;
    if (helper !== undefined) {
      for (const [button, at] of c.buttons) helper.send({ op: "input", kind: "up", button, x: at.x, y: at.y, clicks: 1 });
      for (const [code, flags] of c.keys) helper.send({ op: "input", kind: "keyUp", code, ...(flags !== undefined ? { flags } : {}) });
    }
    c.buttons.clear();
    c.keys.clear();
    if (end) c.stream.end();
  }

  private onShape(shape: Extract<ScreenControlEvent, { ev: "cursorShape" }>): void {
    let line = JSON.stringify(shape);
    // A very large pointer: without the picture for a sharp display, and if that is still too much for a line, not at all.
    if (line.length > SCREEN_CONTROL_LINE_MAX) line = JSON.stringify({ ...shape, sharp: undefined });
    if (line.length > SCREEN_CONTROL_LINE_MAX) return;
    this.shapes.delete(shape.shapeId);
    this.shapes.set(shape.shapeId, line);
    if (this.shapes.size > MAX_SHAPES) this.shapes.delete(this.shapes.keys().next().value as string);
    const cap = this.capture;
    if (cap === undefined) return;
    for (const v of cap.viewers) if (v.control !== undefined) this.writeLine(v.control, line);
  }

  private onCursor(at: { x: number; y: number; shapeId: string }): void {
    this.lastCursor = at;
    const cap = this.capture;
    if (cap === undefined) return;
    for (const v of cap.viewers) {
      if (v.control !== undefined && v.control.backlog <= this.tuning.controlBacklogMax) this.sendCursor(v.control, cap.display, at);
    }
  }

  private sendCursor(c: Control, d: ScreenDisplay, at: { x: number; y: number; shapeId: string }): void {
    this.writeLine(c, JSON.stringify({ ev: "cursor", x: at.x - d.x, y: at.y - d.y, shapeId: at.shapeId } satisfies ScreenControlEvent));
  }

  private noticeDroppedLogged = false;
  /** A helper's note or notice that was empty, not text or too long is dropped; the log says so once. */
  private noticeDropped(): void {
    if (this.noticeDroppedLogged) return;
    this.noticeDroppedLogged = true;
    this.opts.log?.("helper notice dropped: too long, empty or not text");
  }

  /** A notice line on `c`, unless the same text went there in the last `NOTICE_REPEAT_MS` (a condition that flaps says itself once). One that isn't brief
   *  stands there until `noticeOver`; a brief one is shown beside it. */
  private noticeTo(c: Control, text: string, brief = false): void {
    const last = c.said.get(text);
    if (last !== undefined && this.now() - last < NOTICE_REPEAT_MS && (brief || c.stands.includes(text))) return;
    if (!brief) c.stands = [...c.stands.filter((t) => t !== text).slice(-7), text];
    this.sayNotice(c, { text, ...(brief ? { brief } : {}) });
  }

  private sayNotice(c: Control, line: Omit<ScreenControlNotice, "ev">): void {
    c.said.set(line.text, this.now());
    if (c.said.size > 16) c.said.delete(c.said.keys().next().value as string);
    this.writeLine(c, JSON.stringify({ ev: "notice", ...line } satisfies ScreenControlNotice));
  }

  /** What `text` said is no longer so: every viewer that was told hears `now` for a moment, and then what else still holds. */
  private noticeOver(cap: Capture, text: string, now: string): void {
    for (const { control: c } of cap.viewers) {
      if (c === undefined || !c.stands.includes(text)) continue;
      const stood = c.stands.at(-1) === text;
      c.stands = c.stands.filter((t) => t !== text);
      c.said.delete(text);
      if (!stood) continue;
      this.sayNotice(c, { text: now, brief: true, over: true });
      const still = c.stands.at(-1);
      if (still !== undefined) this.sayNotice(c, { text: still });
    }
  }

  private writeLine(c: Control, line: string): void {
    const bytes = utf8.encode(`${line}\n`);
    c.backlog += bytes.byteLength;
    c.stream.write(bytes).then(
      () => { c.backlog -= bytes.byteLength; },
      () => { c.backlog -= bytes.byteLength; },
    );
  }

  // -----------------------------------------------------------------------------------------------
  // The helper's idle life
  // -----------------------------------------------------------------------------------------------

  private clearIdle(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  /** Something used the helper: it is shut down `idleMs` after the last use, if nothing is watching by then. */
  private touch(): void {
    this.clearIdle();
    if (this.closed || this.helper === undefined || this.busy > 0) return;
    if (this.refreshPending && !this.capture && !this.settling && !this.viewers.size) return this.retireHelper();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.capture !== undefined || this.settling !== undefined || this.viewers.size > 0 || this.busy > 0) return;
      this.retireHelper();
    }, this.tuning.idleMs);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }
}

/** What a config frame says of its codec ("h264", "hevc" or "jpeg", and the codec string), or undefined when it can't be read. */
function configSays(frame: Uint8Array): { codec: string; codecString: string } | undefined {
  const c = z.object({ codec: z.string().max(16), codecString: z.string().max(64) });
  try {
    return c.parse(JSON.parse(new TextDecoder().decode(frame.subarray(FRAME_HEADER_BYTES))));
  } catch {
    return undefined;
  }
}

/** What a helper's `ended` frame says: its reason and message, or a plain stop when it can't be read. */
function endedInfo(frame: Uint8Array): { reason: "stopped" | "closed" | "failed"; message?: string } {
  try {
    const c = decodeStreamFrame(frame);
    if (c.kind === "ended") return c.message !== undefined ? { reason: c.reason, message: c.message } : { reason: c.reason };
  } catch {
    // Not a frame this reads: a plain stop.
  }
  return { reason: "stopped" };
}

/** The window a viewer gets for the one it asked for: a whole number from 1 to 8, 2 when it asked for none. */
export function windowOf(asked: number | undefined): number {
  if (asked === undefined || !Number.isFinite(asked)) return SCREEN_WINDOW_DEFAULT;
  return Math.min(SCREEN_WINDOW_MAX, Math.max(1, Math.floor(asked)));
}

/** Splits a stream's bytes into lines (UTF-8, "\n"), however they arrive. A line over `max` bytes throws. */
export class LineReader {
  private readonly decoder = new TextDecoder("utf-8");
  private partial = "";

  constructor(private readonly max: number) {}

  push(chunk: Uint8Array): string[] {
    const text = this.partial + this.decoder.decode(chunk, { stream: true });
    const parts = text.split("\n");
    this.partial = parts.pop() ?? "";
    if (this.partial.length > this.max) throw new Error("a line is too long");
    const out: string[] = [];
    for (const raw of parts) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (utf8.encode(line).byteLength + 1 > this.max) throw new Error("a line is too long");
      if (line.length > 0) out.push(line);
    }
    return out;
  }
}
