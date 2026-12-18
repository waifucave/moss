// The host half of the device preview (its `host.entry`). It lists the simulators and boots, installs and launches on them through `xcrun simctl`,
// runs baguette's `tap`, `swipe` and `type` for the touches and the typing the panel sends, and pumps baguette's `stream` (AVCC) to the panel over
// the `frames` stream, one chunk at a time, so a panel that reads slowly slows the tool. The tool is a download of this plugin: until it is ready
// every command says it needs the tool. How the stream's bytes arrive is `stream-source.ts`'s alone.
//
// Exports (the plugin SDK's host module): start(api) / stop(), and `ui`, what the panel calls: status, fetchTool, boot, install, launch, open,
// close, tap, swipe, key, type.
import { devicePoint, framePoint, type DevicePoint } from "../shared/geometry";
import { BAGUETTE, DEFAULT_PIXELS_PER_POINT, DOWNLOAD, ENDED_EVENT, FRAMES_STREAM, KEY_CODES, PIXELS_PER_POINT_BY_FAMILY, PLUTIL, TYPE_MAX, XCRUN, type Device, type Done, type OpenAnswer, type PicturePoint, type PictureSwipe, type StatusAnswer, type ToolState } from "../shared/protocol";
import { makeStartStream, type SpawnOutside, type StartStream, type StreamHandle } from "./stream-source";

type Run = { code: number | null; stdout: string; stderr: string };

/** The parts of the plugin API this half uses. */
export interface PreviewHostApi {
  outside: { run(program: string, args?: readonly string[], opts?: { timeoutMs?: number }): Promise<Run> } & SpawnOutside;
  ui?: { send(event: string, data?: unknown): void };
  streams: { open(name: string, options?: { meta?: Record<string, unknown> }): Promise<WritableStream<Uint8Array>> };
  downloads: { status(name: string): Promise<{ state: "absent" | "fetching" | "ready" | "failed"; size: number; got?: number; error?: string }>; fetch(name: string): Promise<{ base: string }> };
}

const UDID_RE = /^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/;
const BUNDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const FRAME_MAX = 20_000;
const SHORT_MS = 30_000;
const BOOT_MS = 5 * 60_000;
const NEEDS_TOOL = "needs the tool";

const ok: Done = { ok: true };
const refuse = (message: string): Done => ({ ok: false, message });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** "com.apple.CoreSimulator.SimRuntime.iOS-26-2" as "iOS 26.2". */
function runtimeName(id: string): string {
  const m = /SimRuntime\.([A-Za-z]+)-(\d+(?:-\d+)*)$/.exec(id);
  return m === null ? id : `${m[1]} ${m[2]!.replace(/-/g, ".")}`;
}

/** What a command printed, in a few words, when it failed. */
function why(r: Run): string {
  const text = (r.stderr.trim() || r.stdout.trim() || `it ended with ${r.code === null ? "a signal" : `exit ${r.code}`}`).slice(0, 300);
  return text;
}

interface Session { udid: string; handle: StreamHandle; reader: ReadableStreamDefaultReader<Uint8Array>; writer: WritableStreamDefaultWriter<Uint8Array> }

export class PreviewHost {
  readonly #api: PreviewHostApi;
  readonly #startStream: StartStream;
  #session: Session | undefined;
  /** One command at a time per device, in the order they came: each is its own process, so nothing else would keep them in order. */
  readonly #queues = new Map<string, Promise<unknown>>();
  /** The simulators as last listed, for the scale of a device a touch is sent to. */
  #known: Device[] = [];
  /** The screen profile by device type bundle, for the reads that worked. */
  readonly #profiles = new Map<string, { scale: number; width: number; height: number }>();
  /** How long the exit status is waited for once the output has ended. Far above anything the pipe does (a 225 KB key frame crosses it in 44-64 ms,
   *  a steady frame gains about 3 ms at the 95th percentile, 17 ms at worst), so it only ever waits for a program that really is slow to end. */
  static readonly EXIT_WAIT_MS = 2000;

  constructor(api: PreviewHostApi, deps: { startStream?: StartStream } = {}) {
    this.#api = api;
    this.#startStream = deps.startStream ?? makeStartStream(api.outside);
  }

  async #tool(): Promise<ToolState> {
    let d: Awaited<ReturnType<PreviewHostApi["downloads"]["status"]>>;
    try {
      d = await this.#api.downloads.status(DOWNLOAD);
    } catch (err) {
      // The engine refuses a download that is for another computer ("baguette is not for this computer (it is for darwin-arm64; ...)"):
      // off a Mac that is a plain fact, not an error to show.
      if (/is not for this computer/i.test(err instanceof Error ? err.message : String(err))) return { kind: "mac-only" };
      throw err;
    }
    if (d.state === "ready") return { kind: "ready" };
    return { kind: "needs-tool", state: d.state, size: d.size, ...(d.got !== undefined ? { got: d.got } : {}), ...(d.error !== undefined ? { error: d.error } : {}) };
  }

  async #devices(): Promise<{ devices: Device[]; problem?: string }> {
    let r: Run;
    try {
      r = await this.#api.outside.run(XCRUN, ["simctl", "list", "devices", "available", "-j"], { timeoutMs: SHORT_MS });
    } catch (err) {
      return { devices: [], problem: err instanceof Error ? err.message : String(err) };
    }
    if (r.code !== 0) return { devices: [], problem: why(r) };
    const types = await this.#types();
    try {
      const all = (JSON.parse(r.stdout) as { devices?: Record<string, { udid?: unknown; name?: unknown; state?: unknown; deviceTypeIdentifier?: unknown }[]> }).devices ?? {};
      const out: Device[] = [];
      for (const [runtime, list] of Object.entries(all)) {
        for (const d of list) {
          if (typeof d.udid !== "string" || !UDID_RE.test(d.udid) || typeof d.name !== "string") continue;
          const type = typeof d.deviceTypeIdentifier === "string" ? types.get(d.deviceTypeIdentifier) : undefined;
          const read = type === undefined ? undefined : await this.#profile(type.bundlePath);
          const byFamily = type?.family === undefined ? undefined : PIXELS_PER_POINT_BY_FAMILY[type.family];
          const scale = read?.scale ?? byFamily ?? DEFAULT_PIXELS_PER_POINT;
          out.push({ udid: d.udid, name: d.name, state: typeof d.state === "string" ? d.state : "", runtime: runtimeName(runtime), scale, scaleSource: read !== undefined ? "profile" : byFamily !== undefined ? "productFamily" : "default", ...(read !== undefined ? { points: { width: Math.round(read.width / read.scale), height: Math.round(read.height / read.scale) } } : {}) });
        }
      }
      this.#known = out;
      return { devices: out };
    } catch {
      return { devices: [], problem: "xcrun gave a list MOSS couldn't read" };
    }
  }

  /** Each device type's product family ("iPhone", "iPad") and bundle folder, by identifier; none when simctl can't say. */
  async #types(): Promise<Map<string, { family?: string; bundlePath?: string }>> {
    const out = new Map<string, { family?: string; bundlePath?: string }>();
    try {
      const r = await this.#api.outside.run(XCRUN, ["simctl", "list", "devicetypes", "-j"], { timeoutMs: SHORT_MS });
      if (r.code !== 0) return out;
      for (const t of (JSON.parse(r.stdout) as { devicetypes?: { identifier?: unknown; productFamily?: unknown; bundlePath?: unknown }[] }).devicetypes ?? []) {
        if (typeof t.identifier !== "string") continue;
        out.set(t.identifier, {
          ...(typeof t.productFamily === "string" ? { family: t.productFamily } : {}),
          ...(typeof t.bundlePath === "string" && t.bundlePath.startsWith("/") && t.bundlePath.endsWith(".simdevicetype") && !t.bundlePath.includes("\0") ? { bundlePath: t.bundlePath } : {}),
        });
      }
    } catch { /* the default scale stands */ }
    return out;
  }

  /** The device type's own screen, read from its profile.plist by plutil: `mainScreenScale`, and `mainScreenWidth` and `mainScreenHeight` (pixels).
   *  None when it can't be read. Kept per type. */
  async #profile(bundlePath: string | undefined): Promise<{ scale: number; width: number; height: number } | undefined> {
    if (bundlePath === undefined) return undefined;
    if (this.#profiles.has(bundlePath)) return this.#profiles.get(bundlePath);
    let out: { scale: number; width: number; height: number } | undefined;
    try {
      const read = async (key: string): Promise<number> => {
        const r = await this.#api.outside.run(PLUTIL, ["-extract", key, "raw", "-o", "-", `${bundlePath}/Contents/Resources/profile.plist`], { timeoutMs: SHORT_MS });
        return r.code === 0 ? Number(r.stdout.trim()) : Number.NaN;
      };
      const scale = await read("mainScreenScale");
      if (Number.isFinite(scale) && scale >= 1 && scale <= 4) {
        const width = await read("mainScreenWidth");
        const height = await read("mainScreenHeight");
        if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) out = { scale, width, height };
      }
    } catch { /* the product family's scale stands */ }
    // Only a good read is kept: a failed one is tried again at the next listing.
    if (out !== undefined) this.#profiles.set(bundlePath, out);
    return out;
  }

  /** A device as last listed, listing again when it isn't in the list. */
  async #deviceOf(udid: string): Promise<Device | undefined> {
    let d = this.#known.find((x) => x.udid === udid);
    if (d === undefined) {
      await this.#devices();
      d = this.#known.find((x) => x.udid === udid);
    }
    return d;
  }

  /** The device's point for a point of the picture: by the screen's size in points when the profile gave it (independent of how the stream is
   *  scaled), else by the product family's pixels to a point (which takes the picture to be at the screen's native size). */
  async #toPoint(udid: string, x: number, y: number, fw: number, fh: number): Promise<DevicePoint> {
    const d = await this.#deviceOf(udid);
    return d?.points !== undefined ? framePoint(x, y, fw, fh, d.points.width, d.points.height) : devicePoint(x, y, fw, fh, d?.scale ?? DEFAULT_PIXELS_PER_POINT);
  }

  async status(): Promise<StatusAnswer> {
    const tool = await this.#tool();
    if (tool.kind !== "ready") return { tool, devices: [] };
    const { devices, problem } = await this.#devices();
    return { tool, devices, ...(problem !== undefined ? { problem } : {}) };
  }

  /** Fetches the tool (the engine checks its size and SHA-256 before it unpacks anything). */
  async fetchTool(): Promise<ToolState> {
    try {
      await this.#api.downloads.fetch(DOWNLOAD);
    } catch (err) {
      const t = await this.#tool();
      return t.kind !== "needs-tool" ? t : { ...t, error: err instanceof Error ? err.message : String(err) };
    }
    return this.#tool();
  }

  async #simctl(args: readonly string[], timeoutMs = SHORT_MS): Promise<Done> {
    try {
      const r = await this.#api.outside.run(XCRUN, ["simctl", ...args], { timeoutMs });
      return r.code === 0 ? ok : refuse(why(r));
    } catch (err) {
      return refuse(err instanceof Error ? err.message : String(err));
    }
  }

  async boot(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const booted = await this.#simctl(["boot", udid]);
    return booted.ok ? this.#simctl(["bootstatus", udid, "-b"], BOOT_MS) : booted;
  }

  async install(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const path = isObject(a) && typeof a.path === "string" ? a.path : "";
    if (!path.startsWith("/") || !path.endsWith(".app") || path.includes("\0") || path.length > 1024) return refuse("an app to install is a full path ending in .app");
    return this.#simctl(["install", udid, path]);
  }

  async launch(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const bundle = isObject(a) && typeof a.bundle === "string" && BUNDLE_RE.test(a.bundle) ? a.bundle : undefined;
    if (bundle === undefined) return refuse("that isn't an app's bundle name");
    return this.#simctl(["launch", udid, bundle]);
  }

  /** The screen: baguette's stream for the device, pumped to the panel's `frames` stream. */
  async open(a: unknown): Promise<OpenAnswer> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return { kind: "failed", message: "that isn't a simulator's id" };
    const tool = await this.#tool();
    if (tool.kind === "mac-only") return { kind: "failed", message: "Device preview works on a Mac with Xcode's iOS Simulator; it is not available on this computer." };
    if (tool.kind !== "ready") return { kind: "needs-tool", state: tool.state, size: tool.size, ...(tool.error !== undefined ? { error: tool.error } : {}) };
    await this.close();
    let handle: StreamHandle;
    try {
      handle = await this.#startStream({ program: BAGUETTE, args: ["stream", "--udid", udid, "--format", "avcc", "--fps", "30", "--scale", "2"] });
    } catch (err) {
      return { kind: "cannot-stream", message: err instanceof Error ? err.message : String(err) };
    }
    let writable: WritableStream<Uint8Array>;
    try {
      writable = await this.#api.streams.open(FRAMES_STREAM, { meta: { udid } });
    } catch (err) {
      await handle.stop().catch(() => undefined);
      return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    const session: Session = { udid, handle, reader: handle.stdout.getReader(), writer: writable.getWriter() };
    this.#session = session;
    void this.#pump(session);
    return { kind: "streaming", udid };
  }

  /** One chunk at a time: the next is not read until the panel's stream took the last (its write resolves). */
  async #pump(s: Session): Promise<void> {
    try {
      for (;;) {
        const { done, value } = await s.reader.read();
        if (done) break;
        await s.writer.write(value);
      }
      await s.writer.close();
    } catch (err) {
      await s.writer.abort(err).catch(() => undefined);
    } finally {
      if (this.#session === s) {
        this.#session = undefined;
        await this.#ended(s);
        await s.handle.stop().catch(() => undefined);
      }
    }
  }

  /** The run ended by itself: the panel is told, with the exit code (or the signal that ended it) when the engine has it. */
  async #ended(s: Session): Promise<void> {
    const none = { code: null, signal: null } as { code: number | null; signal: string | null; why?: string };
    const end = await Promise.race([s.handle.exited, new Promise<typeof none>((r) => setTimeout(() => r(none), PreviewHost.EXIT_WAIT_MS))]).catch(() => none);
    try { this.#api.ui?.send(ENDED_EVENT, { udid: s.udid, code: end.code, signal: end.signal, ...(end.why !== undefined ? { why: end.why } : {}) }); } catch { /* the panel is gone */ }
  }

  async close(_a?: unknown): Promise<void> {
    const s = this.#session;
    if (s === undefined) return;
    this.#session = undefined;
    // A write the panel hasn't taken keeps the writable busy; ending it is left to settle by itself.
    void s.writer.abort("closed").catch(() => undefined);
    void s.reader.cancel("closed").catch(() => undefined);
    await s.handle.stop().catch(() => undefined);
  }

  /** Runs one of the tool's own commands; refused in words until the tool is there. `args` is built once the tool is known to be there. */
  async #tooled(udid: string, args: () => readonly string[] | Promise<readonly string[]>): Promise<Done> {
    const before = this.#queues.get(udid) ?? Promise.resolve();
    const run = before.then(async (): Promise<Done> => {
      if ((await this.#tool()).kind !== "ready") return refuse(NEEDS_TOOL);
      try {
        const r = await this.#api.outside.run(BAGUETTE, await args(), { timeoutMs: SHORT_MS });
        return r.code === 0 ? ok : refuse(why(r));
      } catch (err) {
        return refuse(err instanceof Error ? err.message : String(err));
      }
    });
    const tail = run.catch(() => undefined);
    this.#queues.set(udid, tail);
    void tail.then(() => { if (this.#queues.get(udid) === tail) this.#queues.delete(udid); });
    return run;
  }

  async tap(a: unknown): Promise<Done> {
    const p = isObject(a) ? (a as Partial<PicturePoint>) : {};
    const frame = this.#frame(p.udid, p.frameWidth, p.frameHeight);
    const x = num(p.x), y = num(p.y);
    if (typeof frame === "string" || x === undefined || y === undefined) return refuse(typeof frame === "string" ? frame : "a tap needs a point");
    return this.#tooled(frame.udid, async () => {
      const pt = await this.#toPoint(frame.udid, x, y, frame.w, frame.h);
      return ["tap", "--udid", frame.udid, "--x", String(pt.x), "--y", String(pt.y), "--width", String(pt.width), "--height", String(pt.height)];
    });
  }

  async swipe(a: unknown): Promise<Done> {
    const p = isObject(a) ? (a as Partial<PictureSwipe>) : {};
    const frame = this.#frame(p.udid, p.frameWidth, p.frameHeight);
    const [fx, fy, tx, ty] = [num(p.fromX), num(p.fromY), num(p.toX), num(p.toY)];
    if (typeof frame === "string" || fx === undefined || fy === undefined || tx === undefined || ty === undefined) return refuse(typeof frame === "string" ? frame : "a swipe needs two points");
    return this.#tooled(frame.udid, async () => {
      const from = await this.#toPoint(frame.udid, fx, fy, frame.w, frame.h);
      const to = await this.#toPoint(frame.udid, tx, ty, frame.w, frame.h);
      return ["swipe", "--udid", frame.udid, "--start-x", String(from.x), "--start-y", String(from.y), "--end-x", String(to.x), "--end-y", String(to.y), "--width", String(from.width), "--height", String(from.height)];
    });
  }

  /** One key besides text: Enter, Backspace, Tab, Escape or an arrow, as the tool's `key` takes it. */
  async key(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const code = isObject(a) && typeof a.code === "string" && (KEY_CODES as readonly string[]).includes(a.code) ? a.code : undefined;
    if (code === undefined) return refuse("that key isn't sent");
    return this.#tooled(udid, () => ["key", "--udid", udid, "--code", code]);
  }

  async type(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const text = isObject(a) && typeof a.text === "string" ? a.text : "";
    if (text === "") return refuse("there is no text to type");
    if (text.length > TYPE_MAX) return refuse(`the tool types at most ${TYPE_MAX} characters at a time`);
    // US-ASCII only: tab, new line and the printable characters.
    if (!/^[\t\n\x20-\x7e]+$/.test(text)) return refuse("the tool types plain US-ASCII text only");
    return this.#tooled(udid, () => ["type", "--udid", udid, `--text=${text}`]);
  }

  #frame(udid: unknown, w: unknown, h: unknown): { udid: string; w: number; h: number } | string {
    if (typeof udid !== "string" || !UDID_RE.test(udid)) return "that isn't a simulator's id";
    const fw = num(w), fh = num(h);
    if (fw === undefined || fh === undefined || fw <= 0 || fh <= 0 || fw > FRAME_MAX || fh > FRAME_MAX) return "the picture has no size";
    return { udid, w: fw, h: fh };
  }
}

let host: PreviewHost | undefined;

export function start(api: PreviewHostApi): void {
  void host?.close();
  host = new PreviewHost(api);
}

export function stop(): void {
  void host?.close();
  host = undefined;
}

const ready = (): PreviewHost => {
  if (host === undefined) throw new Error("the device preview's host half isn't started yet");
  return host;
};

/** What the panel calls (`host.call(name, args)`), by name. */
export const ui = {
  status: () => ready().status(),
  fetchTool: () => ready().fetchTool(),
  boot: (a: unknown) => ready().boot(a),
  install: (a: unknown) => ready().install(a),
  launch: (a: unknown) => ready().launch(a),
  open: (a: unknown) => ready().open(a),
  close: (a: unknown) => ready().close(a),
  tap: (a: unknown) => ready().tap(a),
  swipe: (a: unknown) => ready().swipe(a),
  key: (a: unknown) => ready().key(a),
  type: (a: unknown) => ready().type(a),
};
