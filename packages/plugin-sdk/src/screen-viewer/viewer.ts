// One watched screen, in the viewer's page: the downlink's bytes come in (`feed`), pictures go out (`draw`), acks and inputs go
// back (`send`). Free of React, the DOM and the transport, so a test drives it with fakes (the way the browser view's `LiveView` is built).
//
//   * Pictures. H.264 (Annex B) goes to a `VideoDecoder`, a still is one whole JPEG decoded as an image, newest first. A new config
//     (the display's size changed, or a relay made the video smaller) drops the decoder and waits for a keyframe.
//   * Acks. Every frame is acknowledged once, in the order it arrived, when it has been decoded or dropped (the computer keeps
//     at most `window` frames unacknowledged). A decode error or a dropped delta asks for a keyframe (flags bit 0), once.
//   * Better video. What this window named (`codecs`) and then can't decode after all is asked for again without it, once, and not named again: the last
//     picture stays up until the new stream's first.
//   * A relayed session shows the relay notice (`RELAY_NOTICE`) (`state.relayed`) beside its smaller video.
//   * Numbers. Once a second the view hears how the session runs (`onNumbers`). The delay is measured on the person's own presses: a `mark`
//     follows one, the computer answers with the stream's time, and the first picture stamped after it closes the measure. Marks and the
//     report for both logs go only to a computer that says it knows them (it sent its own numbers).
//   * Input. Pointer points are the display's own; keys are the computer's virtual key codes; what is held (buttons, keys) is released
//     when the view is hidden, loses the focus or closes.
import type { ScreenCodec, ScreenControlStats, ScreenInput, ScreenSoundApp, ScreenViewerNote } from "@waifucave/moss-protocol";
import { clipLines, pasteProblem, type Pasted } from "./clip";
import { betterCodec, encodeAck, encodeInput, FrameReader, TEXT_MAX, type Config, type Ended, type ScreenFrame } from "./frames";
import { browserSound, type SoundOut } from "./sound";
import type { ViewerNumbers } from "./numbers";
import { keyCodeFor, modifierFlags, type ScreenOs } from "./keys";

/** One picture to draw; the viewer closes it once `draw` returned. */
export interface Picture {
  image: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

/** What decodes: the browser's own by default (`browserDecoders()`), fakes in tests. */
export interface Decoders {
  decodeImage(jpeg: Uint8Array): Promise<Picture>;
  VideoDecoder?: typeof VideoDecoder;
  EncodedVideoChunk?: typeof EncodedVideoChunk;
}

export function browserDecoders(): Decoders {
  return {
    decodeImage: async (jpeg) => {
      const bitmap = await createImageBitmap(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    },
    ...(typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function" ? { VideoDecoder, EncodedVideoChunk } : {}),
  };
}

/**
 * What is asked of the system: the largest stream a display gives, in each of the videos a window may name (protocol `SCREEN_CODECS`).
 * HEVC isn't among them. The window shows it, but on GitHub's Mac its decoder held a picture longer than H.264 (25 and 30 ms against 24 and 7, run
 * 53312863764), and a picture must not come later. Where a real Mac shows that it doesn't, `["hevc", "hev1.1.6.L153.B0"]` goes in front.
 */
const ASKED: readonly (readonly [ScreenCodec, string])[] = [["h264-high", "avc1.640034"]];
let decodes: Promise<ScreenCodec[]> | undefined;
/** What this window's own decoder says it can show beyond H.264 Baseline, asked once. */
export function decodable(d: Decoders = browserDecoders()): Promise<ScreenCodec[]> {
  const ask = async (): Promise<ScreenCodec[]> => {
    const V = d.VideoDecoder;
    if (typeof V?.isConfigSupported !== "function") return [];
    const can = await Promise.all(ASKED.map(([, codec]) => V.isConfigSupported({ codec, codedWidth: 3840, codedHeight: 2160, optimizeForLatency: true }).then((r) => r.supported === true, () => false)));
    return ASKED.flatMap(([name], i) => (can[i] === true ? [name] : []));
  };
  return d.VideoDecoder === globalThis.VideoDecoder ? (decodes ??= ask()) : ask();
}

export interface CursorShape {
  /** Base64 PNG, `scale` pixels to a point of the display. */
  png: string;
  scale: number;
  /** In points. */
  hotspot: { x: number; y: number };
}

export type ViewerPhase = "waiting" | "live" | "ended";

export interface ViewerState {
  phase: ViewerPhase;
  /** The session runs through a relay: it carries a smaller video, and the view says the relay notice (`RELAY_NOTICE`). */
  relayed: boolean;
  /** The pictures are stills (a computer from before the smaller video sends them through a relay). */
  stills: boolean;
  /** Why it ended (the computer's message, or ours). */
  message?: string;
  /** The computer's plain line about what the person just did, or that something is over; it goes by itself. */
  notice?: string;
  /** The computer's plain line about what holds there now (control needs Accessibility; it is locked). It lasts until that is over, so a view stands it where
   *  it covers none of the picture. */
  lasting?: string;
  /** What is on that screen now, when it is not the person's desktop: its lock screen, or another user's session. */
  session?: "locked" | "otherUser";
  /** Whether the computer is heard here; absent when it can't send its sound. */
  sound?: "on" | "off";
  /** Whose sound is heard, or would be; absent when the computer can only send all of it. */
  soundFrom?: SoundChoice;
}

/** Everything the computer plays, whichever app is in front there, or one app. */
export type SoundOf = "all" | "front" | ScreenSoundApp;
/** The choice, the apps that play something there now, and `gone` while the chosen app isn't open there: then nothing is heard. */
export interface SoundChoice { of: SoundOf; apps: ScreenSoundApp[]; gone?: true }

export interface ViewerOptions {
  /** The watched display's size in points: where a pointer is, and what the cursor's points are relative to. */
  display: { width: number; height: number };
  /** The frames the computer may have unacknowledged for this viewer (the session's `window`). */
  window: number;
  relayed?: boolean;
  /** `watch`'s `mode: "stills"`, when it says so. */
  stills?: boolean;
  /** What the watch named beyond H.264 Baseline (`decodable`). */
  codecs?: readonly ScreenCodec[];
  /** The kind of computer watched (`os` on its display list). A Windows or Linux one gets the viewer's ⌘ as its Ctrl; a missing one is a Mac. */
  os?: ScreenOs;
  /** The person sits at a Mac, whose paste is ⌘V and not Ctrl+V. */
  onMac?: boolean;
  /** Writes bytes on the uplink: whole frames, in order, one call at a time. */
  send(bytes: Uint8Array): Promise<void> | void;
  /** Ends the session (`screen.remote.stop`), once, when the view goes away. */
  stop(): Promise<void> | void;
  draw(picture: Picture): void;
  onState?(state: ViewerState): void;
  /** Where the pointer is on the remote display (display points; it may lie outside the display), and its shape when known. */
  onCursor?(cursor: { x: number; y: number; shape?: CursorShape }): void;
  /** How the session runs, about once a second while it is live. */
  onNumbers?(numbers: ViewerNumbers): void;
  decoders?: Decoders;
  /** Makes what plays the computer's sound, on the person's press. */
  player?: () => SoundOut | undefined;
  /** The least time between two pointer moves sent (16 ms by default; 0 sends every one). */
  moveEveryMs?: number;
  now?: () => number;
}

/** Deltas waiting in the decoder past this many (or past the window, when that is larger) mean it can't keep up: drop them until the next keyframe. */
export const DECODE_QUEUE_MAX = 3;
/** After the person's own move the pointer is where they put it; the computer's word counts again this long after the last one. */
export const POINTER_OWN_MS = 250;
/** How often the numbers are taken, how long a mark waits for its picture, and how many measures the delay is the middle of. */
export const NUMBERS_EVERY_MS = 1000;
export const MARK_MAX_MS = 2000;
const MARK_EVERY_MS = 400;
const DELAYS_KEPT = 7;
/** The viewer's report for the logs: the first after this many seconds of pictures, then one in every `REPORT_EVERY_S`. */
const REPORT_FIRST_S = 5;
const REPORT_EVERY_S = 30;
const LAST_REPORT_MS = 250;
/** How long the paste keys wait for the page to bring what is pasted; without it they go alone. */
const PASTE_WAIT_MS = 500;
/** How long a line about what the person just did stays. */
const NOTICE_BRIEF_MS = 6000;
/** An environment that offers no clipboard (Linux with Wayland, an older MOSS). */
export const OWN_CLIPBOARD = "Copy and paste work only inside that environment.";
/** The most bytes of frames sent together (a door's own piece is 32 KiB). */
const SEND_MAX = 32 * 1024;
const BUTTONS = ["left", "middle", "right"] as const;
export type Button = (typeof BUTTONS)[number];

interface Slot {
  ts: bigint;
  at: number;
  done: boolean;
  needKey: boolean;
}

export class ScreenViewer {
  readonly #o: ViewerOptions;
  readonly #d: Decoders;
  readonly #reader = new FrameReader();
  readonly #now: () => number;
  #state: ViewerState;
  #config: Config | undefined;
  #video: VideoDecoder | undefined;
  /** What is still named; whether this decoder has given a picture; and that the computer was asked for another video, whose config is still to come. */
  #codecs: readonly ScreenCodec[];
  #gave = false;
  #another = false;
  /** The frames not yet acknowledged, oldest first; an ack goes out for the head once it is done. */
  readonly #slots: Slot[] = [];
  /** The frames the decoder holds, oldest first (its outputs come in this order). */
  #inDecoder: Slot[] = [];
  #lastTs = 0n;
  /** Waiting for a keyframe, and whether the computer has been asked for one (a config's keyframe comes unasked). */
  #waitKey = true;
  #asked = true;
  #generation = 0;
  #imageBusy = false;
  #imageNext: { slot: Slot; data: Uint8Array } | undefined;
  #hidden = false;
  #closed = false;
  #stopped = false;
  #chain: Promise<void> = Promise.resolve();
  readonly #pending: Uint8Array[] = [];
  // input
  readonly #buttons = new Map<Button, { x: number; y: number }>();
  readonly #keys = new Map<string, number>();
  /** What plays the computer's sound while it is on, and whether the person wanted it before the computer said that it can. */
  #sound: SoundOut | undefined;
  #wantsSound = false;
  #soundOf: SoundOf = "all";
  /** The computer takes a paste and sends what is copied there. */
  #clips = false;
  #saidOwn = false;
  #clipId = 0;
  /** A paste the person just pressed, whose content the page is about to bring. */
  #pasting: ReturnType<typeof setTimeout> | undefined;
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The lasting line that the brief one on the view said is over. */
  #over: string | undefined;
  #lastMoveSent = -Infinity;
  #moveTimer: ReturnType<typeof setTimeout> | undefined;
  #pendingMove: { x: number; y: number } | undefined;
  readonly #shapes = new Map<string, CursorShape>();
  #pointer: { x: number; y: number; shapeId: string } | undefined;
  #own: { x: number; y: number; at: number } | undefined;
  #ownTimer: ReturnType<typeof setTimeout> | undefined;
  // numbers
  #stats: ScreenControlStats | undefined;
  #numbers: ViewerNumbers | undefined;
  #numbersTimer: ReturnType<typeof setInterval> | undefined;
  #countedAt = 0;
  #drawn = 0;
  #bytes = 0;
  #late = 0;
  #decoded = { n: 0, ms: 0 };
  #decodeMs: number | undefined;
  #seconds = 0;
  #mark: { id: number; sent: number; at?: number } | undefined;
  #marks = 0;
  #markedAt = -Infinity;
  readonly #delays: number[] = [];

  constructor(o: ViewerOptions) {
    this.#o = o;
    this.#d = o.decoders ?? browserDecoders();
    this.#now = o.now ?? Date.now;
    this.#codecs = o.codecs ?? [];
    this.#state = { phase: "waiting", relayed: o.relayed === true, stills: o.stills === true };
  }

  get state(): ViewerState {
    return this.#state;
  }

  /** How the session ran in the last second taken, or undefined before the first. */
  get numbers(): ViewerNumbers | undefined {
    return this.#numbers;
  }

  get closed(): boolean {
    return this.#closed;
  }

  // ---- the downlink ----

  /** The next bytes of the downlink, in any pieces. */
  feed(bytes: Uint8Array): void {
    if (this.#closed) return;
    let frames: ScreenFrame[];
    try {
      frames = this.#reader.push(bytes);
    } catch (e) {
      this.#end({ reason: "failed", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    for (const f of frames) {
      if (this.#closed) break;
      if (f.kind === "config") this.#configure(f.config);
      else if (f.kind === "frame") this.#frame(f.key, f.timestamp, f.data);
      else if (f.kind === "event") this.#event(f.event);
      else if (f.kind === "sound") { if (!this.#hidden) this.#sound?.packet(f.data, Number(f.timestamp)); }
      else if (f.kind === "notice") this.#notice(f.text, f.brief === true, f.over === true);
      else if (f.kind === "stats") this.#told(f.stats);
      else if (f.kind === "mark") { if (this.#mark?.id === f.mark.id) this.#mark.at = f.mark.at; }
      else this.#end(f.ended);
    }
  }

  #told(stats: ScreenControlStats): void {
    this.#stats = stats;
    if (stats.clip === true && !this.#clips) this.#write(encodeInput({ kind: "clips" }));
    this.#clips = stats.clip === true;
    if (stats.sound === true && this.#state.sound === undefined) {
      this.#set({ sound: "off" });
      if (this.#wantsSound) this.setSound(true);
    }
    if (stats.soundFrom !== undefined) {
      const now: SoundChoice = { of: this.#soundOf, apps: stats.soundFrom.apps, ...(stats.soundFrom.gone === true && typeof this.#soundOf === "object" ? { gone: true as const } : {}) };
      if (JSON.stringify(now) !== JSON.stringify(this.#state.soundFrom)) this.#set({ soundFrom: now });
    }
    const session = stats.otherUser === true ? "otherUser" : stats.locked === true ? "locked" : undefined;
    if (session !== this.#state.session) this.#set({ session });
  }

  /** A line for the person: a brief one goes by itself, the other lasts until one says it is over, or another takes its place. */
  #notice(text: string, brief: boolean, over = false): void {
    if (!brief) {
      // (Said again at once: that it was over isn't so either.)
      const again = text === this.#over;
      if (again) clearTimeout(this.#noticeTimer);
      this.#over = undefined;
      this.#set({ lasting: text, ...(again ? { notice: undefined } : {}) });
      return;
    }
    clearTimeout(this.#noticeTimer);
    this.#over = over ? this.#state.lasting : undefined;
    this.#noticeTimer = setTimeout(() => { this.#over = undefined; this.#set({ notice: undefined }); }, NOTICE_BRIEF_MS);
    this.#set({ notice: text, ...(over ? { lasting: undefined } : {}) });
  }

  /** Hears the computer, or no longer; asked before the computer said that it can be heard, it is done once it does. */
  setSound(on: boolean): void {
    this.#wantsSound = on;
    if (this.#closed || this.#state.sound === undefined || (this.#state.sound === "on") === on) return;
    if (on) this.#sound = (this.#o.player ?? browserSound)();
    else this.#silence();
    if (on && this.#sound === undefined) return;
    this.#write(encodeInput(on ? this.#hearing() : { kind: "sound", on: false }));
    this.#set({ sound: on ? "on" : "off" });
  }

  /** What tells the computer whose sound is wanted. Everything goes by the note every version knows; the others by one that an older MOSS in between leaves
   *  out, so that it is silent there and never everything. */
  #hearing(): ScreenViewerNote {
    const of = this.#soundOf;
    return of === "all" ? { kind: "sound", on: true } : of === "front" ? { kind: "hear" } : { kind: "hear", app: of.app };
  }

  /** Hears everything, the app in front or one app from now on, for this session alone. Only where the computer offers it (`soundFrom` in the state). */
  hear(of: SoundOf): void {
    const from = this.#state.soundFrom;
    if (this.#closed || from === undefined) return;
    const on = this.#state.sound === "on";
    const same = JSON.stringify(of) === JSON.stringify(this.#soundOf);
    this.#soundOf = of;
    if (!same) this.#set({ soundFrom: { of, apps: from.apps } });
    if (!on) this.setSound(true);
    else if (!same) this.#write(encodeInput(this.#hearing()));
  }

  #silence(): void {
    this.#sound?.close();
    this.#sound = undefined;
  }

  /** The downlink finished or broke without an `ended` frame. */
  lost(error?: Error): void {
    if (this.#closed || this.#state.phase === "ended") return;
    this.#end({ reason: "failed", message: error === undefined ? "the stream ended without saying why" : `the stream broke: ${error.message.slice(0, 200)}` });
  }

  #set(patch: { [K in keyof ViewerState]?: ViewerState[K] | undefined }): void {
    this.#state = { ...this.#state, ...patch } as ViewerState;
    this.#o.onState?.(this.#state);
  }

  #end(ended: Ended): void {
    if (this.#state.phase === "ended") return;
    this.#stopNumbers();
    this.#releaseDecoders();
    this.#silence();
    this.#set({ phase: "ended", ...(ended.message !== undefined ? { message: ended.message } : { message: ended.reason === "failed" ? "the screen stopped working" : "the screen was stopped" }) });
  }

  #configure(config: Config): void {
    this.#generation++;
    this.#releaseDecoders();
    this.#config = config;
    // A new stream has a new clock: a mark of the old one has no picture in it.
    this.#mark = undefined;
    this.#startNumbers();
    // A keyframe follows a config unasked.
    this.#waitKey = true;
    this.#asked = true;
    this.#another = false;
    if (config.codec === "jpeg") {
      if (!this.#state.stills) this.#set({ stills: true });
      return;
    }
    if (this.#state.stills) this.#set({ stills: false });
    if (!this.#d.VideoDecoder || !this.#d.EncodedVideoChunk) {
      this.#end({ reason: "failed", message: `this window can't decode ${config.codec} video` });
      return;
    }
    this.#openVideo(config);
  }

  /** The decoder can't show this video: the computer is asked for another, without the one that failed, or the view ends when that was the plainest. */
  #cantDecode(config: Config): void {
    const failed = betterCodec(config);
    if (failed === undefined || !this.#codecs.includes(failed)) {
      this.#end({ reason: "failed", message: `this window can't decode ${config.codec} video (${config.codecString})` });
      return;
    }
    this.#codecs = this.#codecs.filter((c) => c !== failed);
    this.#another = true;
    this.#waitKey = true;
    this.#asked = true;
    this.#releaseDecoders();
    this.#write(encodeInput({ kind: "codecs", codecs: [...this.#codecs] }));
  }

  #openVideo(config: Config): void {
    const generation = this.#generation;
    this.#gave = false;
    const Decoder = this.#d.VideoDecoder!;
    try {
      const decoder = new Decoder({
        output: (frame) => {
          this.#gave = true;
          // The picture is the one stamped like a frame in the decoder; a frame the decoder skipped before it is settled with it.
          const at = this.#inDecoder.findIndex((s) => Number(s.ts) === frame.timestamp);
          const done = this.#inDecoder.splice(0, at < 0 ? 1 : at + 1);
          const shown = generation === this.#generation && !this.#closed && !this.#hidden;
          if (shown) this.#show({ image: frame, width: frame.displayWidth, height: frame.displayHeight, close: () => frame.close() }, frame.timestamp);
          else frame.close();
          for (const s of done) {
            this.#decoded.n++;
            this.#decoded.ms += this.#now() - s.at;
            this.#settle(s);
          }
        },
        error: (e) => {
          if (generation !== this.#generation || this.#closed) return;
          this.#video = undefined;
          const lost = this.#inDecoder;
          this.#inDecoder = [];
          // A better video whose very first keyframe fails isn't one this window can show, whatever its system said of it.
          if ((e as { name?: string } | undefined)?.name === "NotSupportedError" || (!this.#gave && lost.length > 0 && betterCodec(config) !== undefined)) {
            for (const s of lost) this.#settle(s);
            this.#cantDecode(config);
            return;
          }
          // One bad frame: the next keyframe opens a new decoder, and the computer is asked for one.
          this.#waitKey = true;
          this.#asked = true;
          // The first frame lost carries the ask; with none in the decoder, an ack of the last frame does. That ack's timestamp is already settled on
          // the engine, which ignores it (screen/host.ts onAck: no such frame in flight) and still takes the keyframe flag.
          if (lost.length === 0) this.#ackNow(true);
          lost.forEach((s, i) => this.#settle(s, i === 0));
        },
      });
      // H.264 and HEVC with no `description` are Annex B, as the computer writes them (the parameter sets in band before each keyframe).
      decoder.configure({ codec: config.codecString, codedWidth: config.width, codedHeight: config.height, optimizeForLatency: true });
      this.#video = decoder;
    } catch {
      this.#cantDecode(config);
    }
  }

  #frame(key: boolean, ts: bigint, data: Uint8Array): void {
    const slot: Slot = { ts, at: this.#now(), done: false, needKey: false };
    this.#slots.push(slot);
    this.#lastTs = ts;
    this.#bytes += data.byteLength;
    const config = this.#config;
    if (config === undefined || this.#state.phase === "ended") return this.#settle(slot);
    // A hidden view decodes nothing: every frame is dropped, and the first keyframe wanted afterwards is asked for once.
    if (this.#hidden || this.#another) return this.#drop(slot);
    if (this.#waitKey && !key) return this.#drop(slot);
    // More frames out than the window allows: the computer isn't pacing itself to us; drop deltas.
    if (!key && this.#slots.length > this.#o.window + 1) return this.#dropLate(slot);
    this.#waitKey = false;
    if (key) this.#asked = false;
    if (config.codec === "jpeg") return this.#image(slot, data);
    if (this.#video === undefined || this.#video.state === "closed") {
      this.#openVideo(config);
      if (this.#video === undefined) return this.#settle(slot);
    }
    if (!key && this.#video.decodeQueueSize > Math.max(DECODE_QUEUE_MAX, this.#o.window)) return this.#dropLate(slot);
    try {
      this.#inDecoder.push(slot);
      this.#video.decode(new this.#d.EncodedVideoChunk!({ type: key ? "key" : "delta", timestamp: Number(ts), data }));
    } catch {
      this.#inDecoder = this.#inDecoder.filter((s) => s !== slot);
      this.#releaseDecoders();
      this.#waitKey = true;
      this.#asked = false;
      this.#drop(slot);
    }
  }

  /** A frame not shown: acknowledged as dropped, and a keyframe asked for once, unless one is already on its way. */
  #drop(slot: Slot): void {
    const ask = !this.#asked;
    this.#asked = true;
    this.#settle(slot, ask);
  }

  /** A frame dropped because this window is behind. */
  #dropLate(slot: Slot): void {
    this.#late++;
    this.#drop(slot);
  }

  /** Newest picture first: while one decodes, only the latest that arrived meanwhile waits, and an older one is acknowledged as dropped. */
  #image(slot: Slot, data: Uint8Array): void {
    if (this.#imageBusy) {
      const old = this.#imageNext;
      this.#imageNext = { slot, data };
      if (old !== undefined) this.#settle(old.slot);
      return;
    }
    this.#imageBusy = true;
    const generation = this.#generation;
    void this.#d.decodeImage(data).then(
      (picture) => {
        if (generation !== this.#generation || this.#closed || this.#hidden) picture.close();
        else this.#show(picture, Number(slot.ts));
      },
      () => {
        // One bad picture: every still is whole, the next replaces it.
      },
    ).finally(() => {
      this.#settle(slot);
      this.#imageBusy = false;
      const next = this.#imageNext;
      this.#imageNext = undefined;
      if (next === undefined) return;
      if (this.#closed) this.#settle(next.slot);
      else this.#image(next.slot, next.data);
    });
  }

  #show(picture: Picture, ts: number): void {
    try {
      this.#o.draw(picture);
    } finally {
      picture.close();
    }
    this.#drawn++;
    const m = this.#mark;
    if (m?.at !== undefined && ts >= m.at) {
      this.#mark = undefined;
      const took = this.#now() - m.sent;
      if (took <= MARK_MAX_MS) {
        this.#delays.push(took);
        if (this.#delays.length > DELAYS_KEPT) this.#delays.shift();
      }
    }
    if (this.#state.phase !== "live") this.#set({ phase: "live" });
  }

  #releaseDecoders(): void {
    const v = this.#video;
    this.#video = undefined;
    if (v !== undefined && v.state !== "closed") {
      try { v.close(); } catch { /* already closed */ }
    }
    for (const s of this.#inDecoder.splice(0)) this.#settle(s);
    const next = this.#imageNext;
    this.#imageNext = undefined;
    if (next !== undefined) this.#settle(next.slot);
  }

  /** Marks a frame done and sends the acks that are due, in the order the frames came. */
  #settle(slot: Slot, needKey = false): void {
    if (slot.done) return;
    slot.done = true;
    slot.needKey = needKey;
    while (this.#slots.length > 0 && this.#slots[0]!.done) {
      const head = this.#slots.shift()!;
      this.#write(encodeAck(head.ts, head.needKey));
    }
  }

  /** An ack with nothing to hang it on (the decoder failed with no frame in it): the last frame's timestamp, asking for a keyframe. */
  #ackNow(needKey: boolean): void {
    this.#write(encodeAck(this.#lastTs, needKey));
  }

  #event(event: Extract<ScreenFrame, { kind: "event" }>["event"]): void {
    if (event.ev === "cursorShape") {
      if (this.#shapes.size >= 64) this.#shapes.delete(this.#shapes.keys().next().value!);
      this.#shapes.set(event.shapeId, { ...(event.sharp ?? { png: event.png, scale: 1 }), hotspot: event.hotspot });
      return;
    }
    this.#pointer = { x: event.x, y: event.y, shapeId: event.shapeId };
    this.#showPointer();
  }

  /** The pointer: the person's own while they move it (it doesn't wait for the way there and back), the computer's otherwise; its shape is always the computer's. */
  #showPointer(): void {
    const p = this.#pointer;
    if (p === undefined) return;
    const own = this.#own;
    const wait = own === undefined ? 0 : own.at + POINTER_OWN_MS - this.#now();
    const at = own !== undefined && wait > 0 ? own : p;
    if (own !== undefined && wait <= 0) this.#own = undefined;
    else if (own !== undefined && this.#ownTimer === undefined) {
      this.#ownTimer = setTimeout(() => {
        this.#ownTimer = undefined;
        if (!this.#closed) this.#showPointer();
      }, wait);
    }
    const shape = this.#shapes.get(p.shapeId);
    this.#o.onCursor?.({ x: at.x, y: at.y, ...(shape !== undefined ? { shape } : {}) });
  }

  // ---- how it runs ----

  #startNumbers(): void {
    if (this.#numbersTimer !== undefined) return;
    this.#countedAt = this.#now();
    this.#numbersTimer = setInterval(() => this.count(), NUMBERS_EVERY_MS);
    (this.#numbersTimer as { unref?: () => void }).unref?.();
  }

  #stopNumbers(): void {
    if (this.#numbersTimer !== undefined) clearInterval(this.#numbersTimer);
    this.#numbersTimer = undefined;
    this.#mark = undefined;
  }

  /** Takes the numbers since they were last taken (the viewer's own timer calls it; a test may). */
  count(): void {
    const config = this.#config;
    if (config === undefined || this.#closed || this.#hidden) return;
    const now = this.#now();
    const seconds = Math.max(1, now - this.#countedAt) / 1000;
    const delays = [...this.#delays].sort((a, b) => a - b);
    const delayMs = delays[Math.floor(delays.length / 2)];
    const limit = this.#stats?.limit ?? (this.#state.relayed ? "relay" as const : undefined);
    const behind = this.#late > this.#drawn / 10 && this.#late > 1;
    this.#numbers = {
      fps: this.#drawn / seconds, kbps: Math.round((this.#bytes * 8) / 1000 / seconds), width: config.width, height: config.height,
      ...(delayMs !== undefined ? { delayMs } : {}), ...(this.#stats !== undefined ? { path: this.#stats.path } : this.#state.relayed ? { path: "relay" as const } : {}),
      ...(behind ? { limit: "viewer" as const } : limit !== undefined ? { limit } : {}),
    };
    this.#decodeMs = this.#decoded.n === 0 ? undefined : this.#decoded.ms / this.#decoded.n;
    this.#decoded = { n: 0, ms: 0 };
    this.#countedAt = now;
    this.#drawn = this.#bytes = this.#late = 0;
    if (this.#mark !== undefined && now - this.#mark.sent > MARK_MAX_MS) this.#mark = undefined;
    this.#o.onNumbers?.(this.#numbers);
    if (this.#stats === undefined || this.#state.phase !== "live") return;
    this.#seconds++;
    if (this.#seconds === REPORT_FIRST_S || this.#seconds % REPORT_EVERY_S === 0) this.#report();
  }

  /** Whether there was anything to say. */
  #report(): boolean {
    const n = this.#numbers;
    if (n === undefined || this.#stats === undefined) return false;
    this.#write(encodeInput({ kind: "report", fps: Math.min(1000, Math.round(n.fps * 10) / 10), width: n.width, height: n.height, ...(n.delayMs !== undefined ? { delayMs: Math.round(n.delayMs) } : {}), ...(this.#decodeMs !== undefined ? { decodeMs: Math.round(this.#decodeMs * 10) / 10 } : {}) }));
    return true;
  }

  /** After a press the person made: asks the computer for the stream's time, once in a while and one at a time. */
  #markPress(): void {
    const now = this.#now();
    if (this.#stats === undefined || this.#mark !== undefined || now - this.#markedAt < MARK_EVERY_MS) return;
    this.#markedAt = now;
    this.#mark = { id: ++this.#marks, sent: now };
    this.#write(encodeInput({ kind: "mark", id: this.#mark.id }));
  }

  // ---- the view's own state ----

  /** The view is covered or its panel is hidden: what is held is released and no picture is decoded until `show`. */
  hide(): void {
    if (this.#closed || this.#hidden) return;
    this.releaseAll();
    this.#mark = undefined;
    this.#hidden = true;
  }

  /** The view is back: the next frame wanted is a keyframe, and the computer is told so with the next ack. */
  show(): void {
    if (this.#closed || !this.#hidden) return;
    this.#hidden = false;
    this.#countedAt = this.#now();
    this.#drawn = this.#bytes = this.#late = 0;
    this.#waitKey = true;
    this.#asked = false;
  }

  /** Ends the view: what is held is released, the decoders go, and the session is stopped on the engine (once). */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.releaseAll();
    const reported = this.#report();
    this.#stopNumbers();
    this.#closed = true;
    this.#silence();
    clearTimeout(this.#noticeTimer);
    clearTimeout(this.#pasting);
    this.#generation++;
    if (this.#moveTimer !== undefined) clearTimeout(this.#moveTimer);
    this.#moveTimer = undefined;
    if (this.#ownTimer !== undefined) clearTimeout(this.#ownTimer);
    this.#ownTimer = undefined;
    this.#releaseDecoders();
    if (this.#stopped) return;
    this.#stopped = true;
    // The last report goes first, but a write stuck on a dead uplink must not hold the session open on the engine: a moment, no more.
    if (reported) await Promise.race([this.#chain, new Promise<void>((r) => setTimeout(r, LAST_REPORT_MS))]);
    try {
      await this.#o.stop();
    } catch {
      // The session may be over already.
    }
  }

  // ---- input ----

  #input(input: ScreenInput): void {
    if (this.#closed || this.#hidden) return;
    this.#write(encodeInput(input));
    if (input.kind === "down" || input.kind === "keyDown" || input.kind === "wheel" || input.kind === "text") this.#markPress();
  }

  /** Frames go in order, one send at a time; what gathers during one goes together in the next, so a press never waits behind a row of acks. */
  #write(bytes: Uint8Array): void {
    this.#pending.push(bytes);
    if (this.#pending.length > 1) return;
    this.#chain = this.#chain.then(async () => {
      while (this.#pending.length > 0) {
        let n = 0, size = 0;
        while (n < this.#pending.length && (n === 0 || size + this.#pending[n]!.byteLength <= SEND_MAX)) size += this.#pending[n++]!.byteLength;
        const all = new Uint8Array(size);
        let at = 0;
        for (const f of this.#pending.splice(0, n)) { all.set(f, at); at += f.byteLength; }
        try { await this.#o.send(all); } catch { /* the session's end says why */ }
      }
    });
  }

  /** Waits for what was sent so far (tests). */
  settled(): Promise<void> {
    return this.#chain;
  }

  /** The pointer moved to a point of the display. At most one move is sent each `moveEveryMs`; the last is sent when the time is up. */
  move(x: number, y: number): void {
    if (this.#closed || this.#hidden) return;
    this.#own = { x, y, at: this.#now() };
    this.#showPointer();
    const every = this.#o.moveEveryMs ?? 16;
    const wait = this.#lastMoveSent + every - this.#now();
    if (wait <= 0) return this.#sendMove({ x, y });
    this.#pendingMove = { x, y };
    if (this.#moveTimer === undefined) {
      this.#moveTimer = setTimeout(() => {
        this.#moveTimer = undefined;
        const p = this.#pendingMove;
        this.#pendingMove = undefined;
        if (p !== undefined && !this.#closed && !this.#hidden) this.#sendMove(p);
      }, wait);
    }
  }

  #sendMove(p: { x: number; y: number }): void {
    this.#pendingMove = undefined;
    this.#lastMoveSent = this.#now();
    this.#input({ kind: "move", x: p.x, y: p.y });
  }

  /** Sends a move that is waiting before a press or release, so the order is the person's. */
  #flushMove(): void {
    if (this.#moveTimer !== undefined) clearTimeout(this.#moveTimer);
    this.#moveTimer = undefined;
    const p = this.#pendingMove;
    if (p !== undefined) this.#sendMove(p);
  }

  /** `button` is the DOM's `MouseEvent.button` (0 left, 1 middle, 2 right); `clicks` its `detail`. */
  down(button: number, x: number, y: number, clicks = 1): void {
    const b = BUTTONS[button] ?? "left";
    this.#flushMove();
    this.#buttons.set(b, { x, y });
    this.#input({ kind: "down", button: b, x, y, clicks: Math.max(1, Math.min(3, Math.round(clicks) || 1)) });
  }

  up(button: number, x: number, y: number, clicks = 1): void {
    const b = BUTTONS[button] ?? "left";
    this.#flushMove();
    if (!this.#buttons.delete(b)) return;
    this.#input({ kind: "up", button: b, x, y, clicks: Math.max(1, Math.min(3, Math.round(clicks) || 1)) });
  }

  /** The DOM wheel's deltas as pixels (`wheelPixels`). */
  wheel(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    this.#input({ kind: "wheel", dx, dy });
  }

  /** A key going down, by `KeyboardEvent.code`; a key with no virtual code is not sent (false). A printable key also types its character on the computer.
   *  A key pressed while Command is held gets no key-up from the page on macOS, so it is let go at once (a shortcut is one press). */
  keyDown(code: string, mods: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
    const vk = keyCodeFor(code, this.#o.os);
    if (vk === undefined) return false;
    // The paste keys go only after what is pasted: the page's own paste event brings it (`paste`), so the page must see the keys.
    const shortcut = !mods.shiftKey && !mods.altKey && (this.#onMac() ? mods.metaKey && !mods.ctrlKey : mods.ctrlKey && !mods.metaKey);
    if (shortcut && !this.#clips && !this.#saidOwn && this.#stats !== undefined && this.#state.notice === undefined && (code === "KeyV" || code === "KeyC" || code === "KeyX")) {
      // The keys go there as they are and do what they do there; that nothing passes between the two is said once.
      this.#saidOwn = true;
      this.#notice(OWN_CLIPBOARD, true);
    }
    if (this.#clips && code === "KeyV" && shortcut) {
      clearTimeout(this.#pasting);
      this.#pasting = setTimeout(() => this.#pasteKeys(), PASTE_WAIT_MS);
      return false;
    }
    const flags = modifierFlags(mods, this.#o.os);
    const chord = mods.metaKey && !code.startsWith("Meta");
    if (!chord) this.#keys.set(code, vk);
    this.#input({ kind: "keyDown", code: vk, ...(flags !== undefined ? { flags } : {}) });
    if (chord) this.#input({ kind: "keyUp", code: vk, ...(flags !== undefined ? { flags } : {}) });
    return true;
  }

  /** A key going up; one that isn't held (a chord's key, already let go, or one released with the focus) sends nothing. */
  keyUp(code: string, mods: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
    const vk = keyCodeFor(code, this.#o.os);
    if (vk === undefined) return false;
    if (!this.#keys.delete(code)) return true;
    const flags = modifierFlags(mods, this.#o.os);
    this.#input({ kind: "keyUp", code: vk, ...(flags !== undefined ? { flags } : {}) });
    return true;
  }

  #onMac(): boolean {
    return this.#o.onMac ?? (typeof navigator !== "undefined" && navigator.platform.startsWith("Mac"));
  }

  /** The page's paste event: its content goes to the computer's clipboard, then the paste keys. */
  async paste(pasted: Pasted): Promise<void> {
    clearTimeout(this.#pasting);
    this.#pasting = undefined;
    if (this.#closed || this.#hidden || !this.#clips) return;
    if (pasted === undefined) return this.#pasteKeys();
    if ("files" in pasted) return this.#notice("Files aren't pasted between the two screens.", true);
    const type = "text" in pasted ? "text" as const : "png" as const;
    const bytes = "text" in pasted ? new TextEncoder().encode(pasted.text) : new Uint8Array(await pasted.picture.arrayBuffer());
    const problem = pasteProblem(type, bytes.byteLength, this.#state.relayed);
    if (problem !== undefined) return this.#notice(problem, true);
    if (this.#closed || this.#hidden) return;
    this.#clipId = (this.#clipId + 1) % 2 ** 31;
    for (const line of clipLines(this.#clipId, type, bytes)) this.#write(encodeInput(line));
    this.#pasteKeys();
  }

  /** ⌘V on a Mac, Ctrl+V on another computer, whichever the person's own keys are. */
  #pasteKeys(): void {
    this.#pasting = undefined;
    const mods = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: true };
    const code = keyCodeFor("KeyV", this.#o.os), flags = modifierFlags(mods, this.#o.os);
    if (code === undefined) return;
    for (const kind of ["keyDown", "keyUp"] as const) this.#input({ kind, code, ...(flags !== undefined ? { flags } : {}) });
  }

  /** Text that came without keys (an input method's commit, dictation, an emoji picker): a key press already types its own character. */
  text(text: string): void {
    for (let at = 0; at < text.length;) {
      let end = Math.min(text.length, at + TEXT_MAX);
      // Not between the halves of a surrogate pair.
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      this.#input({ kind: "text", text: text.slice(at, end) });
      at = end;
    }
  }

  /** Lets go of every button and key held: the view lost the focus, is hidden or closing. */
  /** The pointer was taken away (cancelled, or its capture lost): the buttons held are let go, keys stay. */
  releaseButtons(): void {
    if (this.#closed) return;
    if (this.#moveTimer !== undefined) clearTimeout(this.#moveTimer);
    this.#moveTimer = undefined;
    this.#pendingMove = undefined;
    const held = [...this.#buttons];
    this.#buttons.clear();
    for (const [b, p] of held) this.#write(encodeInput({ kind: "up", button: b, x: p.x, y: p.y, clicks: 1 }));
  }

  releaseAll(): void {
    if (this.#closed) return;
    if (this.#moveTimer !== undefined) clearTimeout(this.#moveTimer);
    this.#moveTimer = undefined;
    this.#pendingMove = undefined;
    // Sent even while hidden: a hide releases first and then covers the view.
    const held = [...this.#buttons];
    const keys = [...this.#keys.values()];
    this.#buttons.clear();
    this.#keys.clear();
    for (const [b, p] of held) this.#write(encodeInput({ kind: "up", button: b, x: p.x, y: p.y, clicks: 1 }));
    for (const vk of keys) this.#write(encodeInput({ kind: "keyUp", code: vk }));
  }
}
