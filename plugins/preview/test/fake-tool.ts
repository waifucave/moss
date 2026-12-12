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

/** `simctl list devices -j`'s answer for two phones, one booted. */
export const SIMCTL_LIST = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
      { udid: UDID, name: "iPhone 17", state: "Booted", isAvailable: true },
      { udid: "11111111-2222-3333-4444-555555555555", name: "iPhone 17 Pro", state: "Shutdown", isAvailable: true },
    ],
  },
});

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
export function fakeStream(chunks: readonly Uint8Array[]): { handle: StreamHandle; pulled: () => number; stopped: () => boolean; stdinWrites: () => string[] } {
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
