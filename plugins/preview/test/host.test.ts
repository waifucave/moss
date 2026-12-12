// The host half, with fakes only: `outside.run` records what it is asked, the stream source gives baguette's AVCC chunks, and the stream to the
// panel is a writable that can hold its writes. No Simulator, no baguette.
import { describe, expect, test } from "bun:test";
import { PreviewHost, type PreviewHostApi } from "../host/index";
import { CANT_STREAM_YET, makeStartStream, SPAWN_NAME, SPAWNS_ENTRY } from "../host/stream-source";
import { AVCC_TAG } from "../shared/avcc";
import { BAGUETTE, FRAMES_STREAM, XCRUN } from "../shared/protocol";
import { bytes, chunk, fakeRun, fakeStream, fakeStreams, SIMCTL_LIST, UDID } from "./fake-tool";

type Download = { state: "absent" | "fetching" | "ready" | "failed"; size: number; got?: number; error?: string };

function make(o: { download?: Download; run?: ReturnType<typeof fakeRun>; streams?: ReturnType<typeof fakeStreams>; source?: ReturnType<typeof fakeStream> | "fail" } = {}) {
  const run = o.run ?? fakeRun((c) => (c.program === XCRUN && c.args[1] === "list" ? { stdout: SIMCTL_LIST } : {}));
  const streams = o.streams ?? fakeStreams();
  const fetched: string[] = [];
  const download: Download = o.download ?? { state: "ready", size: 45_994_033 };
  const started: { program: string; args: readonly string[] }[] = [];
  const api: PreviewHostApi = {
    outside: { run: run.run, stop: async () => {} },
    streams: streams.api,
    downloads: {
      status: async () => download,
      fetch: async (name) => { fetched.push(name); download.state = "ready"; return { base: "/_x/preview/baguette/" }; },
    },
  };
  const host = new PreviewHost(api, {
    startStream: async (r) => {
      started.push(r);
      if (o.source === "fail") throw new Error("this MOSS can't run the stream yet");
      return (o.source ?? fakeStream([])).handle;
    },
  });
  return { host, run, streams, fetched, started, download };
}

const tail = (c: { args: readonly string[] }) => c.args.slice(1);
const flush = () => new Promise((r) => setTimeout(r, 10));

describe("the tool", () => {
  test("until the download exists the status says it needs the tool, with its size; nothing is run", async () => {
    const t = make({ download: { state: "absent", size: 45_994_033 } });
    const s = await t.host.status();
    expect(s.tool).toEqual({ kind: "needs-tool", state: "absent", size: 45_994_033 });
    expect(s.devices).toEqual([]);
    expect(t.run.calls).toEqual([]);
  });

  test("a failed fetch says why; getting the tool fetches it by name, and then it is ready", async () => {
    const t = make({ download: { state: "failed", size: 1, error: "checksum did not match" } });
    expect((await t.host.status()).tool).toEqual({ kind: "needs-tool", state: "failed", size: 1, error: "checksum did not match" });
    await t.host.fetchTool();
    expect(t.fetched).toEqual(["baguette"]);
    expect((await t.host.status()).tool).toEqual({ kind: "ready" });
  });

  test("open without the tool answers needs-tool and starts no stream", async () => {
    const t = make({ download: { state: "absent", size: 9 } });
    expect(await t.host.open({ udid: UDID })).toEqual({ kind: "needs-tool", state: "absent", size: 9 });
    expect(t.started).toEqual([]);
    expect(t.streams.opened).toEqual([]);
  });
});

describe("the simulators", () => {
  test("they are listed from simctl's JSON, with their state", async () => {
    const t = make();
    const s = await t.host.status();
    expect(t.run.calls[0]).toMatchObject({ program: XCRUN, args: ["simctl", "list", "devices", "available", "-j"] });
    expect(s.devices).toEqual([
      { udid: UDID, name: "iPhone 17", state: "Booted", runtime: "iOS 26.2" },
      { udid: "11111111-2222-3333-4444-555555555555", name: "iPhone 17 Pro", state: "Shutdown", runtime: "iOS 26.2" },
    ]);
  });

  test("boot, install and launch go through xcrun simctl, one call each", async () => {
    const t = make();
    expect(await t.host.boot({ udid: UDID })).toEqual({ ok: true });
    expect(await t.host.install({ udid: UDID, path: "/Users/me/build/App.app" })).toEqual({ ok: true });
    expect(await t.host.launch({ udid: UDID, bundle: "com.example.App" })).toEqual({ ok: true });
    expect(t.run.calls.map((c) => [c.program, ...c.args])).toEqual([
      [XCRUN, "simctl", "boot", UDID],
      [XCRUN, "simctl", "bootstatus", UDID, "-b"],
      [XCRUN, "simctl", "install", UDID, "/Users/me/build/App.app"],
      [XCRUN, "simctl", "launch", UDID, "com.example.App"],
    ]);
  });

  test("a command that fails answers its own words; a bad id, a bad path or a bad bundle name runs nothing", async () => {
    const t = make({ run: fakeRun(() => ({ code: 1, stderr: "Unable to boot device in current state: Booted\n" })) });
    expect(await t.host.boot({ udid: UDID })).toEqual({ ok: false, message: "Unable to boot device in current state: Booted" });
    const n = t.run.calls.length;
    expect((await t.host.boot({ udid: "../x" })).ok).toBe(false);
    expect((await t.host.install({ udid: UDID, path: "relative/App.app" })).ok).toBe(false);
    expect((await t.host.install({ udid: UDID, path: "/Users/me/App.zip" })).ok).toBe(false);
    expect((await t.host.launch({ udid: UDID, bundle: "--help" })).ok).toBe(false);
    expect(t.run.calls.length).toBe(n);
  });
});

describe("the stream", () => {
  test("open starts baguette's stream for the device, as AVCC at 30 frames a second, and opens the frames stream to the panel", async () => {
    const t = make({ source: fakeStream([]) });
    expect(await t.host.open({ udid: UDID })).toEqual({ kind: "streaming", udid: UDID });
    expect(t.started).toEqual([{ program: BAGUETTE, args: ["stream", "--udid", UDID, "--format", "avcc", "--fps", "30", "--scale", "2"] }]);
    expect(t.streams.opened).toEqual([{ name: FRAMES_STREAM, meta: { udid: UDID } }]);
  });

  test("the chunks reach the panel's stream as they came, in order, and the stream ends when baguette's does", async () => {
    const parts = [chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)), chunk(AVCC_TAG.key, bytes(2, 2)), chunk(AVCC_TAG.delta, bytes(3))];
    const t = make({ source: fakeStream(parts) });
    await t.host.open({ udid: UDID });
    await flush();
    expect(t.streams.written.map((w) => [...w])).toEqual(parts.map((p) => [...p]));
    expect(t.streams.closed()).toBe(true);
  });

  test("backpressure: a panel that reads slowly slows baguette's stream; it is not read ahead without bound", async () => {
    const many = Array.from({ length: 200 }, () => chunk(AVCC_TAG.delta, bytes(1, 2, 3)));
    const source = fakeStream(many);
    const t = make({ source, streams: fakeStreams({ hold: true }) });
    await t.host.open({ udid: UDID });
    await flush();
    expect(source.pulled()).toBeLessThanOrEqual(3);
    expect(t.streams.written.length).toBe(0);
    t.streams.release();
    await flush();
    expect(t.streams.written.length).toBe(200);
    expect(source.pulled()).toBe(200);
  });

  test("close stops the tool's stream and ends the panel's", async () => {
    const source = fakeStream(Array.from({ length: 50 }, () => chunk(AVCC_TAG.delta, bytes(1))));
    const t = make({ source, streams: fakeStreams({ hold: true }) });
    await t.host.open({ udid: UDID });
    await t.host.close({ udid: UDID });
    expect(source.stopped()).toBe(true);
    expect(t.streams.aborted()).toBeDefined();
  });

  test("while this MOSS can't run the stream, open says so in plain words, and opens no stream to the panel", async () => {
    const t = make({ source: "fail" });
    expect(await t.host.open({ udid: UDID })).toEqual({ kind: "cannot-stream", message: "this MOSS can't run the stream yet" });
    expect(t.streams.opened).toEqual([]);
  });

  test("the real stream source, with no spawn call in this MOSS, says so in plain words", async () => {
    const start = makeStartStream({ stop: async () => {} });
    await expect(start({ program: BAGUETTE, args: [] })).rejects.toThrow(CANT_STREAM_YET);
  });

  test("with the engine's spawn call it runs the tool by the manifest's name and hands its output and input over; stop ends it by that name", async () => {
    const spawned: unknown[] = [];
    const stopped: string[] = [];
    const out = new ReadableStream<Uint8Array>();
    const inn = new WritableStream<Uint8Array>();
    const start = makeStartStream({
      spawn: async (program: string, args: readonly string[], opts: { name?: string }) => { spawned.push([program, args, opts.name]); return { name: opts.name ?? "", stdout: out, stdin: inn }; },
      stop: async (n: string) => { stopped.push(n); },
    });
    const h = await start({ program: BAGUETTE, args: ["stream", "--udid", UDID] });
    expect(spawned).toEqual([[BAGUETTE, ["stream", "--udid", UDID], SPAWN_NAME]]);
    expect(h.stdout).toBe(out);
    expect(h.stdin).toBe(inn);
    await h.stop();
    expect(stopped).toEqual([SPAWN_NAME]);
  });

  test("the manifest entry that names it (host.outside.spawns) is kept in one place until the manifest schema takes it", () => {
    expect(SPAWNS_ENTRY).toEqual({ name: SPAWN_NAME, program: BAGUETTE });
  });
});

describe("touch and typing", () => {
  test("a tap at a point of the picture is the device-point tap: pixels divided by three, with the device's size in points", async () => {
    const t = make();
    expect(await t.host.tap({ udid: UDID, x: 603, y: 1311, frameWidth: 1206, frameHeight: 2622 })).toEqual({ ok: true });
    expect(t.run.calls[0]).toMatchObject({ program: BAGUETTE, args: ["tap", "--udid", UDID, "--x", "201", "--y", "437", "--width", "402", "--height", "874"] });
  });

  test("a swipe is the device-point swipe", async () => {
    const t = make();
    await t.host.swipe({ udid: UDID, fromX: 603, fromY: 2100, toX: 603, toY: 900, frameWidth: 1206, frameHeight: 2622 });
    expect(t.run.calls[0]).toMatchObject({ program: BAGUETTE, args: ["swipe", "--udid", UDID, "--start-x", "201", "--start-y", "700", "--end-x", "201", "--end-y", "300", "--width", "402", "--height", "874"] });
  });

  test("typed text arrives as baguette's type, whole", async () => {
    const t = make();
    expect(await t.host.type({ udid: UDID, text: "hello world" })).toEqual({ ok: true });
    expect(t.run.calls[0]).toMatchObject({ program: BAGUETTE, args: ["type", "--udid", UDID, "--text=hello world"] });
  });

  test("text the tool can't type (not plain ASCII), too much of it, or none is refused in words, and runs nothing", async () => {
    const t = make();
    expect((await t.host.type({ udid: UDID, text: "café" })).ok).toBe(false);
    expect((await t.host.type({ udid: UDID, text: "x".repeat(1025) })).ok).toBe(false);
    expect((await t.host.type({ udid: UDID, text: "" })).ok).toBe(false);
    expect((await t.host.tap({ udid: UDID, x: Number.NaN, y: 1, frameWidth: 1206, frameHeight: 2622 })).ok).toBe(false);
    expect((await t.host.tap({ udid: "no", x: 1, y: 1, frameWidth: 1206, frameHeight: 2622 })).ok).toBe(false);
    expect(t.run.calls).toEqual([]);
  });

  test("a touch before the tool exists says it needs the tool and runs nothing", async () => {
    const t = make({ download: { state: "absent", size: 9 } });
    expect(await t.host.tap({ udid: UDID, x: 1, y: 1, frameWidth: 1206, frameHeight: 2622 })).toEqual({ ok: false, message: "needs the tool" });
    expect(t.run.calls).toEqual([]);
  });
});
