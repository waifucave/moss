// The engine's end of the helper's wire (native/screen/README.md): it starts the helper when first asked, waits for its
// `ready`, sends control messages, hands its video frames and events to the host, and says when the helper is gone.
// It knows nothing of viewers or links.
import { z } from "zod";
import { ScreenDisplay, type ScreenOs } from "@waifucave/moss-protocol";
import type { Clip } from "./clip";
import type { DesktopSession } from "./desktop-session";
import { PERMISSION_STOPPED, type ScreenGrants } from "./permissions";
import type { RestoreTokenStore } from "./restore-token";
import { encodeControl, WIRE_CONTROL, WIRE_VIDEO, WireBroken, WireReader } from "./wire";

export interface HelperExit {
  code: number | null;
  signal?: string;
}

/** What a started helper process hands back to the client: its stdout's bytes, and its end. */
export interface HelperIo {
  data(chunk: Uint8Array): void;
  exit(exit: HelperExit): void;
  /** One line the helper wrote on its stderr (a helper started directly on Windows or Linux; the Mac's start drops it). */
  stderr?(line: string): void;
}

export interface HelperProcess {
  write(bytes: Uint8Array): void;
  kill(): void;
}

/** Starts a helper process (the real one is `spawnHelperProcess`; a test starts an in-memory one). */
export type SpawnHelper = (io: HelperIo) => HelperProcess;

/** What the engine knows of the helper it can start: how to start it, which kind of computer it is on, and (Linux) the desktop session it
 *  is started in. */
export interface ScreenHelperStart {
  spawn: SpawnHelper;
  /** macOS: what `spawn` starts it with is checked, with the loop turning; waited for right before. Throws where it can't start, as `spawn` does. */
  ready?: () => Promise<void>;
  /** The kind of computer; a choice without one is a Mac's. */
  os?: ScreenOs;
  /** macOS: what is granted now, from a new process that says it and ends. Never a prompt. */
  grants?: () => Promise<ScreenGrants>;
  /** macOS: opens the guide, the small window that takes the person through macOS's permissions; the only place that asks macOS. It is a program of its own
   *  (`moss-guide`), says each reading (`grants`) and each thing it does (`did`, for the log), and `ended` settles when its window is gone. `before`: an app of MOSS's that is
   *  no longer used, which the window says can be removed. */
  guide?: (says: { grants(g: ScreenGrants): void; did(line: string): void }, before?: string) => Promise<{ ended: Promise<void> }>;
  /** Puts something on this computer's own clipboard (what the person copied on the one he watches). */
  copy?: (clip: Clip) => Promise<void>;
  /** Linux: reads the desktop session now (the helper is started in it); `undefined` when no one is signed in to a desktop. */
  desktop?: () => Promise<DesktopSession | undefined>;
  /** Linux: where the Wayland portal's restore token is kept (the engine's home), sent back to the helper on `start`, `ask` and `permissions`. */
  restoreToken?: RestoreTokenStore;
}

export interface HelperHandlers {
  /** One video message: exactly one stream frame, as the helper wrote it. */
  video(frame: Uint8Array): void;
  /** One event (`{"ev": …}`). `ready`, `displays` and `started` are also what a pending request waits on. */
  event(ev: Record<string, unknown> & { ev: string }): void;
  /** The helper ended (it exited, its wire broke, or it was closed). Said once; the client is dead after it. */
  closed(why: string): void;
  /** A handler above threw on a message: the message is lost, the wire goes on. */
  fault?(error: unknown): void;
  /** A line for the daemon log: what the helper wrote on its stderr, and what its `ready` said beyond the wire's own fields. */
  log?(line: string): void;
}

export class HelperError extends Error {
  /** `silent`: the helper didn't answer at all in the time it has. */
  constructor(message: string, readonly silent = false) {
    super(message);
    this.name = "HelperError";
  }
}

export interface StartedInfo {
  display: number;
  width: number;
  height: number;
}

export interface HelperTimeouts {
  readyMs: number;
  displaysMs: number;
  startMs: number;
  stopMs: number;
  /** How long `permissions` and `ask` wait for the helper's answer (5 s when left out). */
  permissionsMs?: number;
  /** How long a `start` (or `ask`) that waits on someone at the computer (a Wayland desktop's own dialog) may take (3 minutes when left out). */
  portalMs?: number;
}

export const DEFAULT_HELPER_TIMEOUTS: HelperTimeouts = { readyMs: 10_000, displaysMs: 5_000, startMs: 20_000, stopMs: 3_000, permissionsMs: 5_000, portalMs: 180_000 };

interface Waiter {
  /** undefined: not an answer to this wait; `{ value }`: it is; `{ extend }`: not yet, and the wait now ends that many ms from now; a throw: the wait fails. */
  match(ev: Record<string, unknown> & { ev: string }): { value: unknown } | { extend: number } | undefined;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  /** Sets a new timeout (the old one is cleared by the caller). */
  arm(ms: number): ReturnType<typeof setTimeout>;
}

export class HelperClient {
  private readonly proc: HelperProcess;
  private readonly reader = new WireReader();
  private readonly waiters = new Set<Waiter>();
  private dead = false;
  private readonly readyWait: Promise<void>;
  private responsible: boolean | undefined;
  private note: unknown;
  private clips = false;
  private sounds = false;
  private appSounds = false;

  constructor(spawn: SpawnHelper, private readonly handlers: HelperHandlers, private readonly timeouts: HelperTimeouts = DEFAULT_HELPER_TIMEOUTS) {
    // Waiting for `ready` starts before anything can arrive.
    this.readyWait = this.wait((ev) => (ev.ev === "ready" ? { value: ev } : undefined), timeouts.readyMs, "the screen helper didn't start").then((ev) => {
      const said = (ev as { responsible?: unknown }).responsible;
      this.responsible = typeof said === "boolean" ? said : undefined;
      this.clips = (ev as { clipboard?: unknown }).clipboard === true;
      this.sounds = (ev as { sound?: unknown }).sound === true;
      this.appSounds = (ev as { soundApps?: unknown }).soundApps === true;
      // A field the engine doesn't act on (the encoder the helper offers, say) is logged, never refused.
      const video = (ev as { video?: unknown }).video;
      const note = typeof video === "object" && video !== null ? (video as { note?: unknown }).note : undefined;
      this.note = note === undefined || note === null ? undefined : (note as string);
      if (video !== undefined) this.handlers.log?.(`helper ready: video ${JSON.stringify(video).slice(0, 200)}`);
    });
    this.readyWait.catch(() => undefined);
    this.proc = spawn({
      data: (chunk) => this.onData(chunk),
      stderr: (line) => this.handlers.log?.(`helper: ${line.slice(0, 300)}`),
      exit: (exit) => this.end(`the screen helper stopped${exit.code === null ? "" : ` (exit ${exit.code})`}${exit.signal !== undefined ? ` (${exit.signal})` : ""}`),
    });
  }

  get closed(): boolean {
    return this.dead;
  }

  /** Whether this helper answers `permissions` and `ask`: one that says in its `ready` whether it is its own responsible process
   *  does. An older one is neither asked nor refused for want of a grant it cannot report. Known once `ready()` has resolved. */
  get knowsPermissions(): boolean {
    return this.responsible !== undefined;
  }

  /** Whether this helper reads and writes the clipboard (`clipboard`, `clipboardRead`). */
  get knowsClipboard(): boolean {
    return this.clips;
  }

  /** Whether this helper can send what the computer plays (`sound`). */
  get knowsSound(): boolean {
    return this.sounds;
  }

  /** Whether it can send one app's sound, and several sounds at once (`sounds`). */
  get knowsAppSounds(): boolean {
    return this.appSounds;
  }

  /** The plain line the helper's `ready` carried about its video (`video.note`: stills for want of an encoder, and what gives video), if any. */
  get videoNote(): unknown {
    return this.note;
  }

  /** Whether the helper said it is its own TCC-responsible process (undefined: it did not say). */
  get isResponsible(): boolean | undefined {
    return this.responsible;
  }

  /** Resolves once the helper said `ready`; rejects when it never does or ends first. */
  ready(): Promise<void> {
    return this.readyWait;
  }

  /** Sends one control message (`{"op": …}`). A message to a helper that has ended is dropped. */
  send(op: Record<string, unknown>): void {
    if (this.dead) return;
    this.proc.write(encodeControl(op));
  }

  async displays(): Promise<ScreenDisplay[]> {
    const pending = this.wait((ev) => (ev.ev === "displays" ? { value: ev.displays } : undefined), this.timeouts.displaysMs, "the screen helper didn't list the displays");
    this.send({ op: "displays" });
    const parsed = z.array(z.unknown()).safeParse(await pending);
    if (!parsed.success) return [];
    return parsed.data.flatMap((d) => {
      const one = ScreenDisplay.safeParse(d);
      return one.success ? [one.data] : [];
    });
  }

  /** The grants as the helper sees them. Reads only: it never raises a macOS prompt. `extra` rides beside the op (a Wayland restore token). */
  permissions(extra: Record<string, unknown> = {}): Promise<ScreenGrants> {
    return this.grants({ ...extra, op: "permissions" }, "the screen helper didn't say what is allowed");
  }

  /** Asks the system for the grants (macOS's prompts, a Wayland desktop's dialog), then reads them. Only ever for a person's own press. */
  ask(extra: Record<string, unknown> = {}, ms?: number): Promise<ScreenGrants> {
    return this.grants({ ...extra, op: "ask" }, "the screen helper didn't answer the request", ms);
  }

  private async grants(op: Record<string, unknown>, onTimeout: string, ms?: number): Promise<ScreenGrants> {
    const pending = this.wait((ev) => (ev.ev === "permissions" ? { value: ev } : undefined), ms ?? this.timeouts.permissionsMs ?? 5_000, onTimeout);
    this.send(op);
    const ev = (await pending) as { screenRecording?: unknown; accessibility?: unknown; limited?: unknown };
    return { screenRecording: ev.screenRecording === true, accessibility: ev.accessibility === true, ...(ev.limited === true ? { limited: true } : {}) };
  }

  /** Starts the stream; resolves with what the helper says it started, rejects with its error. Only one request of this kind should be in flight.
   *  A helper that says it is `waiting` (a Wayland desktop's dialog) gets `portalMs` from then, and `onWaiting` hears its line. */
  async start(
    args: { display: number; maxKbps: number; fps: number; window: number; codec?: "jpeg"; codecs?: readonly string[]; scale?: number; maxWidth?: number; quality?: number; restoreToken?: string },
    onWaiting?: (text: unknown) => void,
  ): Promise<StartedInfo> {
    const pending = this.wait((ev) => {
      if (ev.ev === "waiting") {
        onWaiting?.(ev.text);
        return { extend: this.timeouts.portalMs ?? 180_000 };
      }
      if (ev.ev === "started") {
        const w = typeof ev.width === "number" ? ev.width : 0;
        const h = typeof ev.height === "number" ? ev.height : 0;
        return { value: { display: typeof ev.display === "number" ? ev.display : args.display, width: w, height: h } satisfies StartedInfo };
      }
      if (ev.ev === "error") throw new HelperError(typeof ev.message === "string" ? ev.message : "the screen helper refused");
      if (ev.ev === "stopped" && ev.reason === "failed") throw new HelperError("the screen capture failed to start");
      if (ev.ev === "stopped" && ev.reason === "permission") throw new HelperError(PERMISSION_STOPPED);
      return undefined;
    }, this.timeouts.startMs, "the screen helper didn't start the capture");
    // The narrow-link options go only when asked for: a helper that doesn't know them is never sent them.
    this.send({
      op: "start", display: args.display, maxKbps: args.maxKbps, fps: args.fps, window: args.window,
      ...(args.codec !== undefined ? { codec: args.codec } : {}), ...(args.codecs !== undefined && args.codecs.length > 0 ? { codecs: args.codecs } : {}), ...(args.scale !== undefined ? { scale: args.scale } : {}), ...(args.maxWidth !== undefined ? { maxWidth: args.maxWidth } : {}), ...(args.quality !== undefined ? { quality: args.quality } : {}),
      ...(args.restoreToken !== undefined ? { restoreToken: args.restoreToken } : {}),
    });
    return (await pending) as StartedInfo;
  }

  /** Stops the stream and waits for the helper's `stopped` (the video before it, the stream's last frame included, has then been read). Never rejects. */
  async stop(): Promise<void> {
    if (this.dead) return;
    const pending = this.wait((ev) => (ev.ev === "stopped" ? { value: undefined } : undefined), this.timeouts.stopMs, "the screen helper didn't confirm the stop");
    this.send({ op: "stop" });
    await pending.catch(() => undefined);
  }

  /** Asks the helper to exit, and kills it if it hasn't a moment later. */
  shutdown(): void {
    if (this.dead) return;
    this.send({ op: "shutdown" });
    const kill = setTimeout(() => this.proc.kill(), 1500);
    (kill as { unref?: () => void }).unref?.();
    this.end("the screen helper was closed");
  }

  private wait(match: Waiter["match"], ms: number, onTimeout: string): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const arm = (after: number): ReturnType<typeof setTimeout> => {
        const t = setTimeout(() => {
          this.waiters.delete(w);
          reject(new HelperError(onTimeout, true));
        }, after);
        (t as { unref?: () => void }).unref?.();
        return t;
      };
      const timer = arm(ms);
      const w: Waiter = { match, resolve, reject, timer, arm };
      if (this.dead) {
        clearTimeout(timer);
        reject(new HelperError("the screen helper isn't running"));
        return;
      }
      this.waiters.add(w);
    });
  }

  private onData(chunk: Uint8Array): void {
    if (this.dead) return;
    let messages;
    try {
      messages = this.reader.push(chunk);
    } catch (e) {
      if (e instanceof WireBroken) {
        this.end("the screen helper's wire broke");
        this.proc.kill();
        return;
      }
      throw e;
    }
    for (const m of messages) {
      if (this.dead) return;
      if (m.type === WIRE_VIDEO) {
        try {
          this.handlers.video(m.payload);
        } catch (e) {
          this.handlers.fault?.(e);
        }
      } else if (m.type === WIRE_CONTROL) {
        let ev: unknown;
        try {
          ev = JSON.parse(new TextDecoder().decode(m.payload));
        } catch {
          continue;
        }
        if (typeof ev !== "object" || ev === null || typeof (ev as { ev?: unknown }).ev !== "string") continue;
        try {
          this.onEvent(ev as Record<string, unknown> & { ev: string });
        } catch (e) {
          this.handlers.fault?.(e);
        }
      }
    }
  }

  private onEvent(ev: Record<string, unknown> & { ev: string }): void {
    for (const w of [...this.waiters]) {
      let hit: { value: unknown } | { extend: number } | undefined;
      try {
        hit = w.match(ev);
      } catch (e) {
        this.waiters.delete(w);
        clearTimeout(w.timer);
        w.reject(e instanceof Error ? e : new HelperError(String(e)));
        continue;
      }
      if (hit !== undefined && "extend" in hit) {
        clearTimeout(w.timer);
        w.timer = w.arm(hit.extend);
        continue;
      }
      if (hit !== undefined) {
        this.waiters.delete(w);
        clearTimeout(w.timer);
        w.resolve(hit.value);
      }
    }
    this.handlers.event(ev);
  }

  private end(why: string): void {
    if (this.dead) return;
    this.dead = true;
    for (const w of [...this.waiters]) {
      this.waiters.delete(w);
      clearTimeout(w.timer);
      w.reject(new HelperError(why));
    }
    this.handlers.closed(why);
  }
}
