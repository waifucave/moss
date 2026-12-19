// The FAKE tool: answers like baguette and xcrun do, so no test starts a Simulator, baguette or any program. `run` records what the host half
// asked of `outside.run`; `fakeStream` emits baguette's AVCC chunks, pulled one at a time, so a test can see how far a reader got.
import type { StreamHandle } from "../host/stream-source";

export const UDID = "6A8E3D1B-0C2F-4B7A-9E55-1D2C3B4A5F60";

export interface RunCall { program: string; args: readonly string[]; opts?: unknown }
export interface Reply { code?: number | null; stdout?: string; stderr?: string }

/** `outside.run` as a fake: records each call; `answer` gives what a program prints (by its arguments). */
export function fakeRun(answer: (c: RunCall) => Reply = () => ({})) {
  const calls: RunCall[] = [];
  const run = async (program: string, args: readonly string[] = [], opts?: unknown) => {
    const c: RunCall = { program, args, opts };
    calls.push(c);
    const r = answer(c);
    return { code: r.code === undefined ? 0 : r.code, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
  return { run, calls };
}

export const IPAD = "7B1C2D3E-4F50-4A61-8B72-93A4B5C6D7E8";
export const SE = "0D9E8F7A-6B5C-4D3E-8F2A-1B0C9D8E7F6A";
const TYPE = "com.apple.CoreSimulator.SimDeviceType.";

/** `simctl list devices -j`'s answer for two phones (one booted) and a tablet. */
export const SIMCTL_LIST = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
      { udid: UDID, name: "iPhone 17", state: "Booted", isAvailable: true, deviceTypeIdentifier: `${TYPE}iPhone-17` },
      { udid: "11111111-2222-3333-4444-555555555555", name: "iPhone 17 Pro", state: "Shutdown", isAvailable: true, deviceTypeIdentifier: `${TYPE}iPhone-17-Pro` },
      { udid: IPAD, name: "iPad Pro 11-inch", state: "Booted", isAvailable: true, deviceTypeIdentifier: `${TYPE}iPad-Pro-11-inch` },
      { udid: SE, name: "iPhone SE (3rd generation)", state: "Shutdown", isAvailable: true, deviceTypeIdentifier: `${TYPE}iPhone-SE-3rd-generation` },
    ],
  },
});

/** `simctl list devicetypes -j`'s answer for those three. */
export const SIMCTL_TYPES = JSON.stringify({
  devicetypes: [
    { identifier: `${TYPE}iPhone-17`, name: "iPhone 17", productFamily: "iPhone", bundlePath: "/Xcode/iPhone 17.simdevicetype" },
    { identifier: `${TYPE}iPhone-17-Pro`, name: "iPhone 17 Pro", productFamily: "iPhone", bundlePath: "/Xcode/iPhone 17 Pro.simdevicetype" },
    { identifier: `${TYPE}iPhone-SE-3rd-generation`, name: "iPhone SE (3rd generation)", productFamily: "iPhone", bundlePath: "/Xcode/iPhone SE 3.simdevicetype" },
    { identifier: `${TYPE}iPad-Pro-11-inch`, name: "iPad Pro 11-inch", productFamily: "iPad", bundlePath: "/Xcode/iPad Pro.simdevicetype" },
  ],
});

/** A device type's display as plutil reads it: `mainScreenScale`, and `mainScreenWidth` and `mainScreenHeight` in pixels (a real number prints with decimals). */
const PROFILES: Record<string, Record<string, string>> = {
  "/Xcode/iPhone 17.simdevicetype": { mainScreenScale: "3.000000", mainScreenWidth: "1206", mainScreenHeight: "2622" },
  "/Xcode/iPhone 17 Pro.simdevicetype": { mainScreenScale: "3.000000", mainScreenWidth: "1206", mainScreenHeight: "2622" },
  "/Xcode/iPhone SE 3.simdevicetype": { mainScreenScale: "2.000000", mainScreenWidth: "750", mainScreenHeight: "1334" },
  "/Xcode/iPad Pro.simdevicetype": { mainScreenScale: "2.000000", mainScreenWidth: "1668", mainScreenHeight: "2388" },
};

/** What xcrun prints for the two listings, and plutil for a device type's profile, by the arguments. */
export const simctlAnswer = (c: RunCall): Reply => {
  if (c.program === "xcrun" && c.args[1] === "list") return { stdout: c.args[2] === "devicetypes" ? SIMCTL_TYPES : SIMCTL_LIST };
  if (c.program === "plutil") {
    const bundle = String(c.args[c.args.length - 1]).replace("/Contents/Resources/capabilities.plist", "");
    const v = PROFILES[bundle];
    return v === undefined ? { code: 1, stderr: "no such file" } : { stdout: JSON.stringify({ scale: Number(v.mainScreenScale), width: Number(v.mainScreenWidth), height: Number(v.mainScreenHeight) }) };
  }
  return {};
};

/** One AVCC chunk: a 4-byte big-endian length (tag and payload), the tag, the payload. */
export function chunk(tag: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + 1 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, 1 + payload.byteLength);
  out[4] = tag;
  out.set(payload, 5);
  return out;
}

export const bytes = (...n: number[]) => new Uint8Array(n);

/** A stream of `total` chunks pulled one by one: `pulled()` is how many a reader has asked for so far. */
export function fakeStream(chunks: readonly Uint8Array[], exit: { code: number | null; signal: string | null; why?: string } = { code: null, signal: null }): { handle: StreamHandle; pulled: () => number; stopped: () => boolean; stdinWrites: () => string[] } {
  let n = 0;
  let stop = false;
  const stdin: string[] = [];
  const decoder = new TextDecoder();
  const handle: StreamHandle = {
    stdout: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (n >= chunks.length) controller.close();
        else controller.enqueue(chunks[n++]!);
      },
    }, { highWaterMark: 0 }),
    stdin: new WritableStream<Uint8Array>({ write: (b) => { stdin.push(decoder.decode(b)); } }),
    stop: async () => { stop = true; },
    exited: Promise.resolve(exit),
  };
  return { handle, pulled: () => n, stopped: () => stop, stdinWrites: () => stdin };
}

/** The streams API as a fake: `open` gives a writable that holds each write until `release()` (a panel that reads slowly). */
export function fakeStreams(opts: { hold?: boolean } = {}) {
  const opened: { name: string; meta: unknown }[] = [];
  const written: Uint8Array[] = [];
  let closed = false;
  let aborted: unknown;
  let gate: (() => void) | undefined;
  let waiting: Promise<void> = opts.hold ? new Promise<void>((r) => { gate = r; }) : Promise.resolve();
  const api = {
    async open(name: string, options?: { meta?: unknown }) {
      opened.push({ name, meta: options?.meta });
      return new WritableStream<Uint8Array>({
        write: async (b) => { await waiting; written.push(b); },
        close: () => { closed = true; },
        abort: (reason) => { aborted = reason; },
      });
    },
  };
  return { api, opened, written, closed: () => closed, aborted: () => aborted, release: () => { gate?.(); waiting = Promise.resolve(); } };
}
