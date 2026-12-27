// How much the hub carries from the engine to a plugin's own-process host half, through the real path: the daemon side's
// StreamHub and `streamsApi`, the real plugin-host link (NDJSON JSON-RPC, bytes as base64) over a real OS pipe to a
// separate plugin-host process (`process-main.ts`), its worker's runtime, and a Web ReadableStream read by the plugin's
// own code (`api.streams.fromEngine`). Nothing here is a protection or a limit being tested: the row measures and prints.
//
// The engine writes as a pipe reader would (pieces of at most STREAM_CHUNK_MAX, each `hub.write` awaited). Every frame
// carries a 48-byte header: its sequence number, its length, a send timestamp in milliseconds from `performance.timeOrigin + performance.now()` (the wall clock, one clock for every
// process on the machine: the row checks that against the round trip of a call; Bun's `process.hrtime.bigint()` counts from
// each process's own start, so it is not one clock across processes) and the SHA-256 of its payload.
// The reader, in the host half, checks each frame whole (length and hash) and in order (sequence), and takes its delay
// the moment the read that holds the frame's last byte returns.
//
// What fails the row: a frame not whole or not in order in (1), (2) or (3), and L7's 18 fps load not all in within its five
// seconds plus half a second. (3) and (4) print their speed and delays and never fail on them: they depend on the machine.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STREAM_BUFFER_MAX, STREAM_CHUNK_MAX, STREAM_WINDOW_MAX } from "@waifucave/moss-plugin-sdk";
import type { Caller, HostProcess } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { streamsApi } from "../../streams/api";
import { ENGINE, StreamHub } from "../../streams/hub";
import { createApiRouter } from "../api/router";
import { CorePluginHost, type HostedRecord } from "../core-host";
import { HOST_PROCESS_ENTRY, spawnHostProcess } from "../launch";
import type { RpcPeer } from "../link";

const USER: Caller = { kind: "user", client: "app" };
const HDR = 48;
const MB = 1_000_000;
const KEYFRAME = 220 * 1024;
const CAPABILITY = "test.stream-throughput";

/** The plugin's host half: reads the stream the engine offers and checks each frame as it arrives. */
const HOST_JS = `
import { createHash } from "node:crypto";
const HDR = ${HDR};
export function start() {}
const clockMs = () => performance.timeOrigin + performance.now();
export async function clock() { return clockMs(); }
export async function run(args, ctx) {
  const stream = await ctx.api.streams.fromEngine(args.name);
  const reader = stream.getReader();
  const hdr = new Uint8Array(HDR);
  let have = 0;
  let cur = null;
  let want = 0;
  const frames = [];
  const problems = [];
  let bytes = 0;
  let firstAt = 0;
  let lastAt = 0;
  for (;;) {
    const r = await reader.read();
    const now = clockMs();
    if (r.done) break;
    if (firstAt === 0) firstAt = now;
    lastAt = now;
    const chunk = r.value;
    bytes += chunk.length;
    let off = 0;
    while (off < chunk.length) {
      if (cur === null) {
        const take = Math.min(HDR - have, chunk.length - off);
        hdr.set(chunk.subarray(off, off + take), have);
        have += take;
        off += take;
        if (have === HDR) {
          const dv = new DataView(hdr.buffer);
          cur = { seq: dv.getUint32(0, true), len: dv.getUint32(4, true), sent: dv.getFloat64(8, true), sha: Buffer.from(hdr.subarray(16, 48)).toString("hex"), got: 0, hash: createHash("sha256") };
          have = 0;
        }
      } else {
        const take = Math.min(cur.len - cur.got, chunk.length - off);
        cur.hash.update(chunk.subarray(off, off + take));
        cur.got += take;
        off += take;
        if (cur.got === cur.len) {
          if (cur.seq !== want) problems.push("frame " + want + " expected, header says " + cur.seq);
          if (cur.hash.digest("hex") !== cur.sha) problems.push("frame " + cur.seq + " payload hash differs");
          frames.push({ seq: cur.seq, len: cur.len, arrivedMs: now, delayMs: now - cur.sent });
          want = cur.seq + 1;
          cur = null;
        }
      }
    }
  }
  if (cur !== null || have > 0) problems.push("the stream ended inside frame " + want);
  return { frames, problems, bytes, firstAt, lastAt };
}
`;

interface Reading {
  frames: { seq: number; len: number; arrivedMs: number; delayMs: number }[];
  problems: string[];
  bytes: number;
  firstAt: number;
  lastAt: number;
}

/** What the engine's side wrote: for each frame, when it was due, when its first piece went into the hub. */
interface Plan {
  size(i: number): number;
  /** 0: as fast as the hub takes it. */
  intervalMs: number;
  count?: number;
  durationMs?: number;
}
interface Produced {
  startMs: number;
  sentMs: number[];
  firstWriteMs: number[];
  payloadBytes: number;
}

/** The one clock both processes read: milliseconds since the epoch, to the microsecond. */
const now = (): number => performance.timeOrigin + performance.now();

async function sleepUntil(dueMs: number): Promise<void> {
  for (;;) {
    const wait = dueMs - now();
    if (wait <= 0) return;
    await Bun.sleep(wait);
  }
}

/** Eight distinct payloads of a size, each with its hash (a frame's payload is one of them; its header holds its own seq). */
function pool(size: number) {
  return Array.from({ length: 8 }, () => {
    const p = randomBytes(size);
    return { payload: new Uint8Array(p.buffer, p.byteOffset, p.length), sha: createHash("sha256").update(p).digest() };
  });
}

function frameOf(seq: number, entry: { payload: Uint8Array; sha: Uint8Array }, sentMs: number): Uint8Array {
  const f = new Uint8Array(HDR + entry.payload.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, seq, true);
  dv.setUint32(4, entry.payload.length, true);
  dv.setFloat64(8, sentMs, true);
  f.set(entry.sha, 16);
  f.set(entry.payload, HDR);
  return f;
}

/** The engine's side of one stream: frames written as a pipe reader would, then the end. */
async function produce(hub: StreamHub, id: string, plan: Plan): Promise<Produced> {
  const pools = new Map<number, ReturnType<typeof pool>>();
  const entryOf = (i: number) => {
    const size = plan.size(i);
    let p = pools.get(size);
    if (p === undefined) pools.set(size, (p = pool(size)));
    return p[i % p.length]!;
  };
  for (let i = 0; i < 8; i++) entryOf(i); // the payloads exist before the clock starts
  const out: Produced = { startMs: now(), sentMs: [], firstWriteMs: [], payloadBytes: 0 };
  for (let i = 0; ; i++) {
    if (plan.count !== undefined && i >= plan.count) break;
    if (plan.durationMs !== undefined && now() - out.startMs >= plan.durationMs) break;
    // A paced frame exists at its slot; if the engine is late, the lateness is part of its delay.
    const due = plan.intervalMs > 0 ? out.startMs + i * plan.intervalMs : now();
    await sleepUntil(due);
    const entry = entryOf(i);
    const frame = frameOf(i, entry, due);
    out.sentMs.push(due);
    out.firstWriteMs.push(now());
    for (let at = 0; at < frame.length; at += STREAM_CHUNK_MAX) await hub.write(id, ENGINE, frame.subarray(at, at + STREAM_CHUNK_MAX));
    out.payloadBytes += entry.payload.length;
  }
  hub.end(id, ENGINE);
  return out;
}

const processes: { kill(): void }[] = [];
afterAll(() => {
  for (const p of processes) p.kill();
});

function rig() {
  const folder = mkdtempSync(join(tmpdir(), "moss-stream-tput-"));
  mkdirSync(join(folder, "host"));
  writeFileSync(join(folder, "host", "index.js"), HOST_JS);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  const record: HostedRecord = { id: "tput", source: "local", process: "own", folder, entry: "host/index.js", dataFolder: join(folder, "data"), self: { namespace: "tput", version: "1.0.0" } };
  const links = new Map<string, RpcPeer>();
  const host = new CorePluginHost({
    clock: new SystemClock(),
    computer: "Studio",
    record: (id) => (id === "tput" ? record : undefined),
    connect: (process: HostProcess) => {
      let peer = links.get(process);
      if (peer === undefined || peer.closed) {
        const p = spawnHostProcess({ cmd: [globalThis.process.execPath, HOST_PROCESS_ENTRY], env: { ...(globalThis.process.env as Record<string, string>), MOSS_COMPUTER: "Studio" } });
        processes.push(p);
        links.set(process, (peer = p.peer));
      }
      return peer;
    },
  });
  // The daemon side as it is wired: the real hub, the real `streams.*` handlers behind the real router; one offer of a stream
  // the plugin may open (its capability is in its record), whose writer is the test's `produce`.
  const hub = new StreamHub();
  const plans = new Map<string, Plan>();
  const produced = new Map<string, Promise<Produced>>();
  hub.offer({
    prefix: "tput/",
    capability: CAPABILITY,
    from: (who, rest, listener) => {
      const plan = plans.get(rest);
      if (plan === undefined) throw new Error(`no plan for ${rest}`);
      const s = hub.openFromEngine({ ...who, listener }, `tput/${rest}`);
      const made = new Promise((resolve) => setTimeout(resolve, 0)).then(() => produce(hub, s.id, plan));
      made.catch(() => {}); // a failed engine side is read where the row awaits it; never an unhandled rejection
      produced.set(rest, made);
      return s.stop;
    },
  });
  const plugin = { id: "tput", enabled: true, state: "running", granted: [CAPABILITY] };
  host.serveApi(createApiRouter({ registry: { get: (id: string) => (id === "tput" ? (plugin as never) : undefined) }, handlers: [streamsApi({ hub })] }));
  let apart = 0;
  return {
    host,
    hub,
    /** How far the host half's clock runs ahead of this one's, in ms: its readings are told in this process's time. */
    clocksApart(ms: number): void { apart = ms; },
    async read(rest: string, plan: Plan): Promise<{ reading: Reading; produced: Produced }> {
      plans.set(rest, plan);
      const there = (await host.invoke({ pluginId: "tput", handler: "run", args: { name: `tput/${rest}` }, caller: USER, timeoutMs: 90_000 })) as Reading;
      const reading: Reading = {
        ...there, firstAt: there.firstAt - apart, lastAt: there.lastAt - apart,
        frames: there.frames.map((f) => ({ ...f, arrivedMs: f.arrivedMs - apart, delayMs: f.delayMs - apart })),
      };
      return { reading, produced: await produced.get(rest)! };
    },
  };
}

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
const f1 = (n: number): string => n.toFixed(1);
const f2 = (n: number): string => n.toFixed(2);
function spread(label: string, delays: number[]): string {
  const s = [...delays].sort((a, b) => a - b);
  return `${label}: p50 ${f1(percentile(s, 0.5))} ms, p95 ${f1(percentile(s, 0.95))} ms, max ${f1(s[s.length - 1]!)} ms  (${s.length} frames)`;
}

/** The checks every frame row makes: whole (length, hash: the reader's problems), in order (sequence), all of them. */
function expectWholeAndInOrder(r: { reading: Reading; produced: Produced }): void {
  expect(r.reading.problems).toEqual([]);
  expect(r.reading.frames.length).toBe(r.produced.sentMs.length);
  expect(r.reading.frames.map((f) => f.seq)).toEqual(r.reading.frames.map((_, i) => i));
  expect(r.reading.bytes).toBe(r.produced.payloadBytes + HDR * r.produced.sentMs.length);
}

/** Per-frame delay from the frame's slot, and from its first write into the hub. */
function delays(r: { reading: Reading; produced: Produced }) {
  return {
    fromSlot: r.reading.frames.map((f) => f.delayMs),
    fromFirstWrite: r.reading.frames.map((f) => f.arrivedMs - r.produced.firstWriteMs[f.seq]!),
    engineLate: r.produced.firstWriteMs.map((w, i) => w - r.produced.sentMs[i]!),
  };
}

describe("the hub's load from the engine to an own-process host half", () => {
  test("the hub carries a 220 KB chunk whole and in order and 2 MB/s of 200 KB frames from the engine to an own-process host half", async () => {
    const { host, read, clocksApart } = rig();
    const report: string[] = [];
    const checks: (() => void)[] = []; // every expect runs after the numbers are printed
    try {
      // The host half runs in a process of its own, as outside.spawn's does.
      const process_ = host.processOf("tput");
      report.push(`the plugin's host half runs in the ${process_} host process (a separate OS process, linked over a pipe)`);
      checks.push(() => expect(process_).toBe("own"));

      // The two processes' clocks run together: twenty readings taken in the host half each fall within a few ms of the bracket of two taken
      // here around the call (the call's round trip bounds how far apart the two clocks can be; the few ms are for a loaded Windows runner),
      // once ONE distance is taken off all of them. Each process fixes its time origin by the machine's clock at its own start, so a machine that sets
      // its clock between the two starts leaves them that far apart for good (118 ms on a GitHub Mac, 2026-12-26).
      const TOLERANCE_MS = 5;
      const trips: number[] = [];
      let least = Number.NEGATIVE_INFINITY, most = Number.POSITIVE_INFINITY; // every reading allows a distance from inHost - after to inHost - before
      for (let n = 0; n < 20; n++) {
        const before = now();
        const inHost = (await host.invoke({ pluginId: "tput", handler: "clock", args: null, caller: USER })) as number;
        const after = now();
        trips.push(after - before);
        least = Math.max(least, inHost - after);
        most = Math.min(most, inHost - before);
      }
      const apart = (least + most) / 2;
      const outside = Math.max(0, (least - most) / 2); // the most any reading falls outside its bracket with that distance taken off
      clocksApart(apart);
      const shared = outside <= TOLERANCE_MS;
      const narrowest = Math.min(...trips.slice(1)); // the first call starts the worker: its round trip says nothing about the clocks
      report.push(`clock: performance.timeOrigin + performance.now() on ${process.platform}/${process.arch}, Bun ${Bun.version}; ${trips.length} readings in the host process, each against the bracket of two taken here around the call: the host's clock is ${f2(apart)} ms ahead, and with that taken off the worst fell ${f2(outside)} ms outside its bracket (allowed ${TOLERANCE_MS} ms): ${shared}; the narrowest bracket was ${f2(narrowest)} ms wide`);
      checks.push(() => expect(shared).toBe(true));
      report.push(
        `hub: pieces of ${STREAM_CHUNK_MAX} bytes, ${STREAM_BUFFER_MAX} buffered, ${STREAM_WINDOW_MAX} window; path: hub, daemon-side link (NDJSON, a piece's bytes as { "$bytes": base64 } in one pluginHost.deliver line), pipe, host process main thread (decodes the line, hands it on by structured clone), the plugin's Worker, the SDK's ReadableStream; 1 MB = ${MB} bytes; each frame has a ${HDR}-byte header, and the reader hashes every payload byte (SHA-256), which costs the reader time`,
      );

      // (1) the keyframe: one 220 KB chunk, written as pieces
      const key = await read("key", { size: () => KEYFRAME, intervalMs: 0, count: 1 });
      checks.push(() => { expectWholeAndInOrder(key); expect(key.reading.frames).toHaveLength(1); expect(key.reading.frames[0]!.len).toBe(KEYFRAME); });
      const keyDelay = key.reading.frames.length === 1 ? delays(key).fromFirstWrite[0]! : Number.NaN;
      const warm: number[] = [];
      for (let n = 0; n < 5; n++) {
        const again = await read(`key${n}`, { size: () => KEYFRAME, intervalMs: 0, count: 1 });
        checks.push(() => expectWholeAndInOrder(again));
        if (again.reading.frames.length === 1) warm.push(delays(again).fromFirstWrite[0]!);
      }
      report.push(
        `(1) keyframe: one ${KEYFRAME}-byte chunk (${Math.ceil((KEYFRAME + HDR) / STREAM_CHUNK_MAX)} pieces of the hub; the window lets ${Math.floor(STREAM_WINDOW_MAX / STREAM_CHUNK_MAX)} through before the reader's first ack, so the last waits one ack round trip) arrived whole and in order: ${key.reading.problems.length === 0 && key.reading.frames.length === 1}; delay from the engine's first write to the host half having its last byte (a new stream, the first in this process): ${f1(keyDelay)} ms; five more, each a new stream: ${warm.map(f1).join(", ")} ms`,
      );

      // (2) L7's load: H.264 at 18 fps, a 220 KB keyframe then about 3 KB frames, for 5 s
      const h264 = await read("h264", { size: (i) => (i === 0 ? KEYFRAME : 3 * 1024), intervalMs: 1000 / 18, count: 90 });
      checks.push(() => { expectWholeAndInOrder(h264); expect(h264.reading.frames).toHaveLength(90); });
      // L7's load keeps pace: the last frame's slot is at 4.94 s; all of it is in within its time plus half a second.
      checks.push(() => expect(h264.reading.lastAt - h264.produced.startMs).toBeLessThanOrEqual(5_500));
      const d2 = delays(h264);
      report.push(
        `(2) 18 fps H.264 load, ${h264.reading.frames.length} frames in 5 s (one ${KEYFRAME}-byte keyframe, then 3072-byte frames), ${f1(h264.reading.bytes / 1000 / ((h264.reading.lastAt - h264.produced.startMs) / 1000))} KB/s on the stream (the keyframe included), whole and in order: ${h264.reading.problems.length === 0}`,
        `    ${spread("every frame, from its slot", d2.fromSlot)}`,
        `    ${spread("steady frames (without the keyframe), from its slot", d2.fromSlot.slice(1))}`,
        `    ${spread("every frame, from its first write", d2.fromFirstWrite)}; the engine was never later than ${f1(Math.max(...d2.engineLate))} ms to a slot`,
      );

      // (3) headroom: 200 KB frames at 10 fps for 5 s
      const head = await read("head", { size: () => 200_000, intervalMs: 100, count: 50 });
      checks.push(() => { expectWholeAndInOrder(head); expect(head.reading.frames).toHaveLength(50); });
      const d3 = delays(head);
      const elapsed3 = (head.reading.lastAt - head.produced.startMs) / 1000; // (3) and (4) print their speed; it doesn't fail the row: the rate depends on the machine
      const rate3 = head.reading.bytes / MB / elapsed3;
      report.push(
        `(3) headroom: ${head.reading.frames.length} frames of 200000 bytes at 10 fps, whole and in order: ${head.reading.problems.length === 0}; ${f2(head.reading.bytes / MB)} MB in ${f2(elapsed3)} s (first slot to last byte) = ${f2(rate3)} MB/s achieved (the schedule is 2.0)`,
        `    ${spread("every frame, from its slot", d3.fromSlot)}`,
        `    ${spread("every frame, from its first write", d3.fromFirstWrite)}; the engine was never later than ${f1(Math.max(...d3.engineLate))} ms to a slot`,
      );

      // (4) unpaced: 200 KB frames as fast as the hub takes them, for 3 s
      const fast = await read("fast", { size: () => 200_000, intervalMs: 0, durationMs: 3000 });
      checks.push(() => expectWholeAndInOrder(fast));
      const elapsed4 = (fast.reading.lastAt - fast.produced.startMs) / 1000;
      const rate4 = fast.reading.bytes / MB / elapsed4;
      report.push(`(4) unpaced: ${fast.reading.frames.length} frames of 200000 bytes in ${f2(elapsed4)} s, whole and in order: ${fast.reading.problems.length === 0}; ${f2(rate4)} MB/s (${f1(rate4 / 2)}x of 2 MB/s), the reader hashing every byte`);
    } catch (err) {
      report.push(`the row stopped: ${err instanceof Error ? err.message : String(err)}`);
      checks.push(() => { throw err; });
    } finally {
      console.log(`\nstream throughput, engine to an own-process host half (the hub, the real link over a pipe, a separate host process):\n${report.join("\n")}\n`);
    }
    for (const check of checks) check();
  }, 120_000);
});
