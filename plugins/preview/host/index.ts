// The host half of the device preview (its `host.entry`). It lists the simulators and boots, installs and launches on them through `xcrun simctl`,
// uses a persistent baguette input session for touches and typing, and pumps baguette's `stream` (AVCC) to the panel over
// the `frames` stream, one chunk at a time, so a panel that reads slowly slows the tool. The tool is a download of this plugin: until it is ready
// every command says it needs the tool. How the stream's bytes arrive is `stream-source.ts`'s alone.
//
// Exports (the plugin SDK's host module): start(api) / stop(), and `ui`, what the panel calls: status, fetchTool, boot, install, launch, open,
// close, tap, swipe, key, type.
import type { HostPluginApi, McpServerTransport } from "@waifucave/moss-plugin-sdk";
import { Input } from "./input";
import { KeyRepeat, repeats } from "./key-repeat";
import { cutShort, Simulators, type Pace } from "./simulator";
import { serveSimulator } from "./tools";
import { devicePoint, framePoint, type DevicePoint } from "../shared/geometry";
import { BAGUETTE, DEFAULT_PIXELS_PER_POINT, DOWNLOAD, ENDED_EVENT, FRAMES_STREAM, KEY_CODES, NO_ANSWER, PIXELS_PER_POINT_BY_FAMILY, PLUTIL, TYPE_MAX, XCRUN, type Device, type Done, type OpenAnswer, type PicturePoint, type PictureSwipe, type StatusAnswer, type ToolState } from "../shared/protocol";
import { makeStartStream, type SpawnOutside, type StartStream, type StreamHandle } from "./stream-source";

type Run = { code: number | null; stdout: string; stderr: string };

/** The parts of the plugin API this half uses. */
export interface PreviewHostApi {
  outside: { run(program: string, args?: readonly string[], opts?: { timeoutMs?: number }): Promise<Run> } & SpawnOutside;
  ui?: { send(event: string, data?: unknown): void };
  streams: { open(name: string, options?: { meta?: Record<string, unknown> }): Promise<WritableStream<Uint8Array>> };
  storage?: { readonly dataFolder?: string };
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

interface Session { input: Input; owner?: string; udid: string; handle: StreamHandle; reader: ReadableStreamDefaultReader<Uint8Array>; writer: WritableStreamDefaultWriter<Uint8Array> }

export class PreviewHost {
  readonly #api: PreviewHostApi;
  readonly #startStream: StartStream;
  #session: Session | undefined;
  // Only a successful boot command confers ownership. Listing or viewing never does.
  readonly #owned = new Map<string, { agent?: string; timer?: ReturnType<typeof setTimeout> }>();
  readonly #graceMs: number;
  #lifecycle: Promise<unknown> = Promise.resolve();
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.#lifecycle.then(fn, fn);
    this.#lifecycle = task.catch(() => {});
    return task;
  }
  #bundles = new Map<string, string>();
  #types = new Map<string, { family?: string; bundlePath?: string }>();
  /** One command at a time per device, in the order they came: each is its own process, so nothing else would keep them in order. */
  readonly #queues = new Map<string, Promise<unknown>>();
  /** The simulators as last listed, for the scale of a device a touch is sent to. */
  #known: Device[] = [];
  /** The screen profile by device type bundle, for the reads that worked. */
  readonly #profiles = new Map<string, { scale: number; width: number; height: number; radius?: number } | undefined>();
  /** How long the exit status is waited for once the output has ended. Far above anything the pipe does (a 225 KB key frame crosses it in 44-64 ms,
   *  a steady frame gains about 3 ms at the 95th percentile, 17 ms at worst), so it only ever waits for a program that really is slow to end. */
  static readonly EXIT_WAIT_MS = 2000;

  /** The agents' side: the `Simulator` tool. */
  readonly simulators: Simulators;
  /** One press of a key is one press, for the agents' keys and the person's. */
  readonly keyRepeat: KeyRepeat;
  /** The person's key that waits for it: what they do next comes after it. */
  #keyWaits: Promise<void> | undefined;

  constructor(api: PreviewHostApi, deps: { startStream?: StartStream; graceMs?: number; pace?: Partial<Pace>; keyRestMs?: number } = {}) {
    this.#api = api;
    this.keyRepeat = new KeyRepeat((program, args, opts) => api.outside.run(program, args, opts), api.storage?.dataFolder, deps.keyRestMs);
    this.simulators = new Simulators(api, this, deps.pace);
    this.#graceMs = deps.graceMs ?? 30_000;
    this.#startStream = deps.startStream ?? makeStartStream(api.outside);
  }

  async #tool(): Promise<ToolState> {
    let d: Awaited<ReturnType<PreviewHostApi["downloads"]["status"]>>;
    try {
      d = await this.#api.downloads.status(DOWNLOAD);
    } catch (err) {
      // The engine refuses a download that is for another computer ("baguette is not for this computer (it is for darwin-arm64; ...)"):
      // off a Mac that is a plain fact, not an error to show.
      if (/is not for this (?:computer|environment)/i.test(err instanceof Error ? err.message : String(err))) return { kind: "mac-only" };
      throw err;
    }
    if (d.state === "ready") return { kind: "ready" };
    return { kind: "needs-tool", state: d.state, size: d.size, ...(d.got !== undefined ? { got: d.got } : {}), ...(d.error !== undefined ? { error: d.error } : {}) };
  }

  async #devices(preferred?: string): Promise<{ devices: Device[]; problem?: string }> {
    let r: Run;
    try {
      const list = () => this.#api.outside.run(XCRUN, ["simctl", "list", "devices", "available", "-j"], { timeoutMs: SHORT_MS });
      r = await list();
      if (cutShort(r)) r = await list();
    } catch (err) {
      return { devices: [], problem: err instanceof Error ? err.message : String(err) };
    }
    if (r.code !== 0) return { devices: [], problem: cutShort(r) ? NO_ANSWER : why(r) };
    try {
      const all = (JSON.parse(r.stdout) as { devices?: Record<string, { udid?: unknown; name?: unknown; state?: unknown; deviceTypeIdentifier?: unknown }[]> }).devices ?? {};
      // The types are asked for again only when one turns up that wasn't there: every call of an agent comes through here.
      if (Object.values(all).flat().some((d) => typeof d.deviceTypeIdentifier === "string" && !this.#types.has(d.deviceTypeIdentifier))) this.#types = await this.#readTypes();
      const types = this.#types;
      const out: Device[] = [];
      for (const [runtime, list] of Object.entries(all)) {
        if (!runtime.includes(".SimRuntime.iOS-")) continue;
        for (const d of list) {
          if (typeof d.udid !== "string" || !UDID_RE.test(d.udid) || typeof d.name !== "string") continue;
          const type = typeof d.deviceTypeIdentifier === "string" ? types.get(d.deviceTypeIdentifier) : undefined;
          if (type?.bundlePath) this.#bundles.set(d.udid, type.bundlePath);
          const read = type?.bundlePath ? this.#profiles.get(type.bundlePath) : undefined;
          const byFamily = type?.family === undefined ? undefined : PIXELS_PER_POINT_BY_FAMILY[type.family];
          const scale = read?.scale ?? byFamily ?? DEFAULT_PIXELS_PER_POINT;
          out.push({ udid: d.udid, name: d.name, state: typeof d.state === "string" ? d.state : "", runtime: runtimeName(runtime), scale, scaleSource: read !== undefined ? "profile" : byFamily !== undefined ? "productFamily" : "default", ...(read !== undefined ? { points: { width: Math.round(read.width / read.scale), height: Math.round(read.height / read.scale) } } : {}) });
        }
      }
      for (const d of out) if (d.state === "Shutdown") this.#stopped(d.udid);
      this.keyRepeat.running(out.filter((d) => d.state === "Booted").map((d) => d.udid));
      this.#known = out;
      const selected = out.find((d) => d.udid === preferred) ?? out.find((d) => d.state === "Booted");
      if (selected) await this.#measure(selected);
      return { devices: out };
    } catch {
      return { devices: [], problem: "xcrun gave a list MOSS couldn't read" };
    }
  }

  /** Each device type's product family ("iPhone", "iPad") and bundle folder, by identifier; none when simctl can't say. */
  async #readTypes(): Promise<Map<string, { family?: string; bundlePath?: string }>> {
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

  // Recent device types keep the display in capabilities.plist, not profile.plist.
  // Read just the selected device, once per type, including a failed lookup.
  async #measure(d: Device) {
    const bundle = this.#bundles.get(d.udid);
    if (!bundle) return;
    if (!this.#profiles.has(bundle)) {
      this.#profiles.set(bundle, undefined);
      try {
        const r = await this.#api.outside.run(PLUTIL, ["-extract", "capabilities.displays.0", "json", "-o", "-", bundle + "/Contents/Resources/capabilities.plist"], { timeoutMs: SHORT_MS });
        if (r.code === 0) {
          const { scale, width, height, cornerRadiusUL: radius } = JSON.parse(r.stdout);
          if ([scale, width, height].every(Number.isFinite) && scale >= 1 && scale <= 4 && width > 0 && height > 0) {
            this.#profiles.set(bundle, { scale, width, height, ...(Number.isFinite(radius) ? { radius } : {}) });
          }
        }
      } catch { /* use the product family and native frame */ }
    }
    const p = this.#profiles.get(bundle);
    if (p) {
      d.scale = p.scale;
      d.scaleSource = "profile";
      d.points = { width: Math.round(p.width / p.scale), height: Math.round(p.height / p.scale) };
      if (p.radius !== undefined) d.radius = p.radius;
    }
  }

  /** A device as last listed, listing again when it isn't in the list. */
  async #deviceOf(udid: string): Promise<Device | undefined> {
    let d = this.#known.find((x) => x.udid === udid);
    if (d === undefined) {
      await this.#devices(udid);
      d = this.#known.find((x) => x.udid === udid);
    }
    if (d) await this.#measure(d);
    return d;
  }

  /** The device's point for a point of the picture: by the screen's size in points when the profile gave it (independent of how the stream is
   *  scaled), else by the product family's pixels to a point (which takes the picture to be at the screen's native size). */
  async #toPoint(udid: string, x: number, y: number, fw: number, fh: number): Promise<DevicePoint> {
    const d = await this.#deviceOf(udid);
    return d?.points !== undefined ? framePoint(x, y, fw, fh, d.points.width, d.points.height) : devicePoint(x, y, fw, fh, d?.scale ?? DEFAULT_PIXELS_PER_POINT);
  }

  devices() { return this.#devices(); }

  async status(preferred?: string): Promise<StatusAnswer> {
    const tool = await this.#tool();
    if (tool.kind !== "ready") return { tool, devices: [] };
    const { devices, problem } = await this.#devices(preferred);
    return { tool, devices, ...(problem !== undefined ? { problem } : {}) };
  }

  /** Fetches the tool (the engine checks its size and SHA-256 before it unpacks anything). */
  async fetchTool(): Promise<ToolState> {
    const before = await this.#tool();
    if (before.kind !== "needs-tool") return before;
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

  #release(udid: string) {
    const device = this.#owned.get(udid);
    if (!device || device.agent || device.timer) return;
    device.timer = setTimeout(() => {
      void this.#serial(async () => {
        if (this.#owned.get(udid) !== device || this.#session?.udid === udid) return;
        delete device.timer;
        await this.#shutdown(udid);
      });
    }, this.#graceMs);
    device.timer.unref?.();
  }

  #forget(udid: string) {
    clearTimeout(this.#owned.get(udid)?.timer);
    this.#owned.delete(udid);
  }

  #stopped(udid: string) {
    this.#forget(udid);
    this.keyRepeat.gone(udid);
    this.simulators.gone(udid);
  }

  async #shutdown(udid: string): Promise<Done> {
    this.#boots.delete(udid);
    if (this.#session?.udid === udid) await this.#close();
    await this.keyRepeat.back(udid);
    const result = await this.#simctl(["shutdown", udid]);
    if (result.ok) this.#stopped(udid);
    return result;
  }

  shutdown(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" ? a.udid : "";
    return this.#serial(async () => UDID_RE.test(udid) ? this.#shutdown(udid) : refuse("That isn't a simulator's id"));
  }

  async endAgent(id: string) {
    await this.simulators.ended(id);
    return this.#serial(async () => {
      for (const [udid, device] of this.#owned) {
        if (device.agent !== id) continue;
        delete device.agent;
        if (this.#session?.udid !== udid) await this.#shutdown(udid);
      }
    });
  }

  async dispose() {
    await Promise.all([this.simulators.stop(), this.keyRepeat.stop()]);
    return this.#serial(async () => {
      this.#boots.clear();
      await this.#close();
      await Promise.all([...this.#owned.keys()].map((id) => this.#shutdown(id)));
    });
  }

  // A cold runtime can spend minutes in bootstatus. Keep it in the host, with
  // short progress requests below both the host and desktop layer deadlines.
  readonly #boots = new Map<string, { owner: string; job: Promise<Done> }>();
  async panelBoot(a: unknown, waitMs = 1500): Promise<Done | { pending: true }> {
    if (!isObject(a) || typeof a.udid !== "string" || !UDID_RE.test(a.udid)) return refuse("That isn't a simulator's id");
    const id = a.udid;
    const owner = typeof a.owner === "string" ? a.owner : "";
    let request = this.#boots.get(id);
    if (!request) {
      // The layer may have missed the completion or the host may have restarted.
      // Observe the actual device instead of booting it twice or claiming ownership.
      if (a.poll) {
        const { devices, problem } = await this.#devices(id);
        const d = devices.find((v) => v.udid === id);
        if (d?.state === "Booted") return ok;
        if (d?.state === "Booting" || problem) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          return { pending: true };
        }
        return refuse("The simulator did not finish starting. Try starting it again.");
      }
      request = { owner, job: this.boot(a) };
      this.#boots.set(id, request);
    }
    if (request.owner !== owner) return refuse("Another panel is already starting this device.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([request.job, new Promise<{ pending: true }>((resolve) => {
        timer = setTimeout(() => resolve({ pending: true }), waitMs);
      })]);
      if ("ok" in result && !result.ok && this.#boots.get(id) === request) {
        this.#boots.delete(id);
        this.#release(id);
      }
      return result;
    } finally { clearTimeout(timer); }
  }

  async boot(a: unknown, agent?: string): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const booted = await this.#simctl(["boot", udid], BOOT_MS);
    if (!booted.ok) return booted;
    this.#forget(udid);
    this.#owned.set(udid, agent ? { agent } : {});
    const result = await this.#simctl(["bootstatus", udid, "-b"], BOOT_MS);
    if (!agent && !this.#boots.has(udid) && this.#session?.udid !== udid) this.#release(udid);
    return result;
  }

  /** The screen as a PNG file. */
  screenshotFile(udid: string, file: string): Promise<Done> { return this.#simctl(["io", udid, "screenshot", "--type=png", file]); }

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
  open(a: unknown): Promise<OpenAnswer> { return this.#serial(() => this.#open(a)); }

  /** Existing, booted devices only. The phone gets an isolated picture stream and starts no input helper. */
  phoneOpen(a: unknown): Promise<OpenAnswer> {
    return this.#serial(async () => {
      if (!isObject(a) || typeof a.owner !== "string" || !/^phone-[0-9a-f-]{36}$/.test(a.owner)) return { kind: "failed" as const, message: "No viewer." };
      const current = await this.status();
      if (!current.devices.some((device) => device.state === "Booted" && device.udid === a.udid)) {
        return { kind: "failed" as const, message: "Start this simulator on the Mac first." };
      }
      return this.#open(a, true);
    });
  }

  /** A phone starts input on its first gesture, scoped to the watch it opened. */
  phoneInput(a: unknown): Promise<Done> {
    return this.#serial(async () => {
      const session = this.#session;
      if (!session || !isObject(a) || typeof a.owner !== "string" || !a.owner.startsWith("phone-") ||
          a.owner !== session.owner || !isObject(a.input)) return refuse("Device preview is closed.");
      if (!session.input.live && !await session.input.start()) return refuse("Simulator input is unavailable.");
      const action = { ...a.input, udid: session.udid };
      switch (a.input.kind) {
        case "tap": return this.tap(action);
        case "swipe": return this.swipe(action);
        case "type": return this.type(action);
        case "key": return this.key(action);
        default: return refuse("Unknown simulator action.");
      }
    });
  }

  async #open(a: unknown, phone = false): Promise<OpenAnswer> {
    const owner = isObject(a) && typeof a.owner === "string" ? a.owner : undefined;
    if (this.#session && this.#session.owner !== owner) return { kind: "failed", message: "Device preview is open in another panel. Close it there first." };
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return { kind: "failed", message: "that isn't a simulator's id" };
    const tool = await this.#tool();
    if (tool.kind === "mac-only") return { kind: "failed", message: "Device preview works on a Mac with Xcode's iOS Simulator; it is not available on this environment." };
    if (tool.kind !== "ready") return { kind: "needs-tool", state: tool.state, size: tool.size, ...(tool.error !== undefined ? { error: tool.error } : {}) };
    await this.#close();
    let handle: StreamHandle;
    try {
      handle = await this.#startStream({ program: BAGUETTE, args: ["stream", "--udid", udid, "--format", "avcc", "--fps", phone ? "12" : "30", "--scale", "1"] });
    } catch (err) {
      return { kind: "cannot-stream", message: err instanceof Error ? err.message : String(err) };
    }
    let writable: WritableStream<Uint8Array>;
    try {
      writable = await this.#api.streams.open(phone ? FRAMES_STREAM + "/" + owner : FRAMES_STREAM, { meta: { udid } });
    } catch (err) {
      await handle.stop().catch(() => undefined);
      return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    const input = new Input(this.#api.outside, udid);
    const session: Session = { input, ...(owner ? { owner } : {}), udid, handle, reader: handle.stdout.getReader(), writer: writable.getWriter() };
    this.#boots.delete(udid);
    const owned = this.#owned.get(udid);
    if (owned) { clearTimeout(owned.timer); delete owned.timer; }
    this.#session = session;
    void this.#pump(session);
    const liveInput = !phone && await input.start();
    const turn = this.simulators.turnOf(udid);
    return { kind: "streaming", udid, ...(liveInput ? { liveInput } : {}), ...(turn !== undefined ? { turn } : {}) };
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
        await this.#serial(async () => {
          if (this.#session !== s) return;
          await this.#ended(s);
          await this.#close();
        });
      }
    }
  }

  /** The run ended by itself: the panel is told, with the exit code (or the signal that ended it) when the engine has it. */
  async #ended(s: Session): Promise<void> {
    const none = { code: null, signal: null } as { code: number | null; signal: string | null; why?: string };
    const end = await Promise.race([s.handle.exited, new Promise<typeof none>((r) => setTimeout(() => r(none), PreviewHost.EXIT_WAIT_MS))]).catch(() => none);
    try { this.#api.ui?.send(ENDED_EVENT, { ...(s.owner ? { owner: s.owner } : {}), udid: s.udid, code: end.code, signal: end.signal, ...(end.why !== undefined ? { why: end.why } : {}) }); } catch { /* the panel is gone */ }
  }

  close(a?: unknown): Promise<void> {
    return this.#serial(async () => {
      for (const [id, request] of this.#boots) {
        if (isObject(a) && request.owner !== a.owner) continue;
        this.#boots.delete(id);
        this.#release(id);
      }
      if (isObject(a) && this.#session?.owner !== a.owner) return;
      await this.#close();
    });
  }

  async #close(): Promise<void> {
    const s = this.#session;
    if (s === undefined) return;
    this.#session = undefined;
    this.#release(s.udid);
    // A write the panel hasn't taken keeps the writable busy; ending it is left to settle by itself.
    void s.writer.abort("closed").catch(() => undefined);
    void s.reader.cancel("closed").catch(() => undefined);
    await Promise.all([s.input.stop(), s.handle.stop().catch(() => undefined)]);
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

  /** The person's key, pressed once however late the simulator sees its release. One that doesn't take the setting gets the key all the same: they see what it did. */
  async #single(udid: string, press: () => Promise<Done>): Promise<Done> {
    const wait: Promise<void> = Promise.all([this.#keyWaits, this.keyRepeat.off(udid).catch(() => undefined)]).then(() => undefined);
    this.#keyWaits = wait;
    await wait;
    if (this.#keyWaits === wait) this.#keyWaits = undefined;
    try { return await press(); } finally { this.keyRepeat.rest(udid); }
  }

  #input(udid: string) {
    return this.#session?.udid === udid ? this.#session.input : undefined;
  }

  async touch(a: unknown): Promise<Done> {
    if (!isObject(a) || typeof a.phase !== "string" || !["down", "move", "up"].includes(a.phase)) return refuse("Unknown touch phase");
    const frame = this.#frame(a.udid, a.frameWidth, a.frameHeight);
    const x = num(a.x), y = num(a.y);
    if (typeof frame === "string" || x === undefined || y === undefined) return refuse("A touch needs a point");
    if (this.#keyWaits !== undefined) await this.#keyWaits;
    const point = await this.#toPoint(frame.udid, x, y, frame.w, frame.h);
    return this.#input(frame.udid)?.send({ type: "touch1-" + a.phase, ...point }) ?? refuse("Simulator input is reconnecting.");
  }

  async tap(a: unknown): Promise<Done> {
    const p = isObject(a) ? (a as Partial<PicturePoint>) : {};
    const frame = this.#frame(p.udid, p.frameWidth, p.frameHeight);
    const x = num(p.x), y = num(p.y);
    if (typeof frame === "string" || x === undefined || y === undefined) return refuse(typeof frame === "string" ? frame : "a tap needs a point");
    if (this.#keyWaits !== undefined) await this.#keyWaits;
    if (!this.#input(frame.udid) && (await this.#tool()).kind !== "ready") return refuse(NEEDS_TOOL);
    const pt = await this.#toPoint(frame.udid, x, y, frame.w, frame.h);
    return this.#input(frame.udid)?.send({ type: "tap", ...pt }) ?? this.#tooled(frame.udid, () => ["tap", "--udid", frame.udid, "--x", String(pt.x), "--y", String(pt.y), "--width", String(pt.width), "--height", String(pt.height)]);
  }

  async swipe(a: unknown): Promise<Done> {
    const p = isObject(a) ? (a as Partial<PictureSwipe>) : {};
    const frame = this.#frame(p.udid, p.frameWidth, p.frameHeight);
    const [fx, fy, tx, ty] = [num(p.fromX), num(p.fromY), num(p.toX), num(p.toY)];
    if (typeof frame === "string" || fx === undefined || fy === undefined || tx === undefined || ty === undefined) return refuse(typeof frame === "string" ? frame : "a swipe needs two points");
    if (this.#keyWaits !== undefined) await this.#keyWaits;
    const from = await this.#toPoint(frame.udid, fx, fy, frame.w, frame.h);
    const to = await this.#toPoint(frame.udid, tx, ty, frame.w, frame.h);
    return this.#input(frame.udid)?.send({ type: "swipe", startX: from.x, startY: from.y, endX: to.x, endY: to.y, width: from.width, height: from.height }) ?? this.#tooled(frame.udid, () => ["swipe", "--udid", frame.udid, "--start-x", String(from.x), "--start-y", String(from.y), "--end-x", String(to.x), "--end-y", String(to.y), "--width", String(from.width), "--height", String(from.height)]);
  }

  /** One key besides text: Enter, Backspace, Tab, Escape or an arrow, as the tool's `key` takes it. */
  async key(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const code = isObject(a) && typeof a.code === "string" && (KEY_CODES as readonly string[]).includes(a.code) ? a.code : undefined;
    if (code === undefined) return refuse("that key isn't sent");
    return this.#single(udid, () => this.#input(udid)?.send({ type: "key", code }) ?? this.#tooled(udid, () => ["key", "--udid", udid, "--code", code]));
  }

  async type(a: unknown): Promise<Done> {
    const udid = isObject(a) && typeof a.udid === "string" && UDID_RE.test(a.udid) ? a.udid : undefined;
    if (udid === undefined) return refuse("that isn't a simulator's id");
    const text = isObject(a) && typeof a.text === "string" ? a.text : "";
    if (text === "") return refuse("there is no text to type");
    if (text.length > TYPE_MAX) return refuse(`the tool types at most ${TYPE_MAX} characters at a time`);
    // US-ASCII only: tab, new line and the printable characters.
    if (!/^[\t\n\x20-\x7e]+$/.test(text)) return refuse("the tool types plain US-ASCII text only");
    const press = () => this.#input(udid)?.send({ type: "type", text }) ?? this.#tooled(udid, () => ["type", "--udid", udid, `--text=${text}`]);
    if (repeats(text)) return this.#single(udid, press);
    if (this.#keyWaits !== undefined) await this.#keyWaits;
    return press();
  }

  #frame(udid: unknown, w: unknown, h: unknown): { udid: string; w: number; h: number } | string {
    if (typeof udid !== "string" || !UDID_RE.test(udid)) return "that isn't a simulator's id";
    const fw = num(w), fh = num(h);
    if (fw === undefined || fh === undefined || fw <= 0 || fh <= 0 || fw > FRAME_MAX || fh > FRAME_MAX) return "the picture has no size";
    return { udid, w: fw, h: fh };
  }
}

let host: PreviewHost | undefined;

// Core lifetime notifications never come from the component's ui table.
export async function previewReleased(a: { session?: string }) {
  if (a.session) await host?.endAgent(a.session);
  else await host?.dispose();
}

export function start(api: PreviewHostApi): void {
  void host?.dispose();
  host = new PreviewHost(api);
}

export async function stop(): Promise<void> {
  const previous = host;
  host = undefined;
  await previous?.dispose();
}

const ready = (): PreviewHost => {
  if (host === undefined) throw new Error("the device preview's host half isn't started yet");
  return host;
};

/** What the panel calls (`host.call(name, args)`), by name. */
export const ui = {
  phoneOpen: (a: unknown) => ready().phoneOpen(a),
  phoneInput: (a: unknown) => ready().phoneInput(a),
  status: (a?: unknown) => ready().status(isObject(a) && typeof a.udid === "string" ? a.udid : undefined),
  touch: (a: unknown) => ready().touch(a),
  fetchTool: () => ready().fetchTool(),
  shutdown: (a: unknown) => ready().shutdown(a),
  boot: (a: unknown) => ready().panelBoot(a),
  install: (a: unknown) => ready().install(a),
  launch: (a: unknown) => ready().launch(a),
  open: (a: unknown) => ready().open(a),
  close: (a: unknown) => ready().close(a),
  tap: (a: unknown) => ready().tap(a),
  swipe: (a: unknown) => ready().swipe(a),
  key: (a: unknown) => ready().key(a),
  type: (a: unknown) => ready().type(a),
};

export const mcp = {
  preview: (transport: McpServerTransport, api: HostPluginApi) => serveSimulator(transport, ready().simulators, api.tools),
};
