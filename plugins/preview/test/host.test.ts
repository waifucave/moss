// The host half, with fakes only: `outside.run` records what it is asked, the stream source gives baguette's AVCC chunks, and the stream to the
// panel is a writable that can hold its writes. No Simulator, no baguette.
import { describe, expect, test } from "bun:test";
import { PreviewHost, type PreviewHostApi } from "../host/index";
import { makeStartStream, SPAWN_NAME, SPAWNS_ENTRY } from "../host/stream-source";
import { AVCC_TAG } from "../shared/avcc";
import { BAGUETTE, ENDED_EVENT, FRAMES_STREAM, PLUTIL, XCRUN } from "../shared/protocol";
import { bytes, chunk, fakeRun, fakeStream, fakeStreams, IPAD, SE, simctlAnswer, UDID } from "./fake-tool";

type Download = { state: "absent" | "fetching" | "ready" | "failed"; size: number; got?: number; error?: string };

function make(o: { graceMs?: number; keyRestMs?: number; input?: PreviewHostApi["outside"]["spawn"]; download?: Download; run?: ReturnType<typeof fakeRun>; streams?: ReturnType<typeof fakeStreams>; source?: ReturnType<typeof fakeStream> | "fail"; spawn?: (program: string, args?: readonly string[], opts?: { name?: string; restart?: boolean }) => Promise<unknown> } = {}) {
  const run = o.run ?? fakeRun(simctlAnswer);
  const streams = o.streams ?? fakeStreams();
  const fetched: string[] = [];
  const download: Download = o.download ?? { state: "ready", size: 45_994_033 };
  const sent: { event: string; data: unknown }[] = [];
  const started: { program: string; args: readonly string[] }[] = [];
  const api: PreviewHostApi = {
    outside: { run: run.run, stop: async () => {}, spawn: (o.input ?? o.spawn ?? (async () => { throw new Error("no spawn in this test"); })) as never },
    ui: { send: (event, data) => { sent.push({ event, data }); } },
    streams: streams.api,
    downloads: {
      status: async () => download,
      fetch: async (name) => { fetched.push(name); download.state = "ready"; return { base: "/_x/preview/baguette/" }; },
    },
  };
  const host = new PreviewHost(api, o.spawn !== undefined ? {} : {
    graceMs: o.graceMs ?? 30_000,
    ...(o.keyRestMs === undefined ? {} : { keyRestMs: o.keyRestMs }),
    startStream: async (r) => {
      started.push(r);
      if (o.source === "fail") throw new Error("the tool didn't start");
      return (started.length === 1 ? o.source ?? fakeStream([]) : { handle: { ...fakeStream([]).handle, stdout: new ReadableStream<Uint8Array>() } }).handle;
    },
  });
  return { host, run, streams, fetched, started, download, sent };
}

const tail = (c: { args: readonly string[] }) => c.args.slice(1);
const flush = () => new Promise((r) => setTimeout(r, 10));

describe("the tool", () => {
  test("off a Mac the engine refuses the download as not for this computer: the status says mac-only, with no error and nothing run", async () => {
    const t = make();
    const refusing = new PreviewHost({
      outside: { run: t.run.run, stop: async () => {}, spawn: (async () => { throw new Error("no spawn"); }) as never },
      streams: t.streams.api,
      downloads: { status: async () => { throw new Error("baguette is not for this computer (it is for darwin-arm64; this is linux-x64)"); }, fetch: async () => ({ base: "" }) },
    });
    expect(await refusing.status()).toEqual({ tool: { kind: "mac-only" }, devices: [] });
    expect(await refusing.open({ udid: UDID })).toMatchObject({ kind: "failed", message: expect.stringContaining("works on a Mac") });
    expect(t.run.calls).toEqual([]);
  });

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
      { udid: UDID, name: "iPhone 17", state: "Booted", runtime: "iOS 26.2", scale: 3, scaleSource: "profile", points: { width: 402, height: 874 } },
      { udid: "11111111-2222-3333-4444-555555555555", name: "iPhone 17 Pro", state: "Shutdown", runtime: "iOS 26.2", scale: 3, scaleSource: "productFamily" },
      { udid: IPAD, name: "iPad Pro 11-inch", state: "Booted", runtime: "iOS 26.2", scale: 2, scaleSource: "productFamily" },
      { udid: SE, name: "iPhone SE (3rd generation)", state: "Shutdown", runtime: "iOS 26.2", scale: 3, scaleSource: "productFamily" },
    ]);
  });

  test("a cold boot outlives a layer call and progress checks never issue another boot", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((done) => { finish = done; });
    const run = fakeRun();
    const t = make({ run: { calls: run.calls, run: async (program, args, opts) => {
      if (args?.[1] === "bootstatus") await pending;
      return run.run(program, args, opts);
    } } });
    expect(await t.host.panelBoot({ udid: UDID }, 5)).toEqual({ pending: true });
    expect(await t.host.panelBoot({ udid: UDID, poll: true }, 5)).toEqual({ pending: true });
    finish();
    expect(await t.host.panelBoot({ udid: UDID, poll: true })).toEqual({ ok: true });
    expect(run.calls.map((c) => c.args[1])).toEqual(["boot", "bootstatus"]);
    await t.host.dispose();
  });

  test("a delayed layer keeps the completed boot until it opens or closes, and a lost reply checks state", async () => {
    const t = make({ graceMs: 10 });
    const request = { owner: "window", udid: UDID };
    await t.host.panelBoot(request);
    await Bun.sleep(35);
    expect(await t.host.panelBoot({ ...request, poll: true })).toEqual({ ok: true });
    expect(t.run.calls.map((c) => c.args[1])).toEqual(["boot", "bootstatus"]);
    await t.host.close(request);
    await Bun.sleep(35);
    expect(t.run.calls.at(-1)?.args).toEqual(["simctl", "shutdown", UDID]);
    const fresh = make();
    expect(await fresh.host.panelBoot({ ...request, poll: true })).toEqual({ ok: true });
    await fresh.host.dispose();
    expect(fresh.run.calls.some((c) => ["boot", "shutdown"].includes(c.args[1]!))).toBe(false);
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
  test("a paired viewer opens only an already booted device, on its own stream, without an input process", async () => {
    const owner = "phone-00000000-0000-0000-0000-000000000001";
    let input = false;
    const t = make({ source: fakeStream([]), input: async () => { input = true; throw new Error("no input"); } });
    expect(await t.host.phoneOpen({ udid: SE, owner })).toMatchObject({ kind: "failed" });
    expect(t.started).toEqual([]);
    expect(await t.host.phoneOpen({ udid: UDID, owner })).toEqual({ kind: "streaming", udid: UDID });
    expect(t.streams.opened).toEqual([{ name: FRAMES_STREAM + "/" + owner, meta: { udid: UDID } }]);
    expect(input).toBe(false);
    await t.host.close({ owner });
  });
  test("open starts baguette's stream for the device, as AVCC at 30 frames a second, and opens the frames stream to the panel", async () => {
    const t = make({ source: fakeStream([]) });
    expect(await t.host.open({ udid: UDID })).toEqual({ kind: "streaming", udid: UDID });
    expect(t.started).toEqual([{ program: BAGUETTE, args: ["stream", "--udid", UDID, "--format", "avcc", "--fps", "30", "--scale", "1"] }]);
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

  test("pieces of 32 KiB, a key frame of 220 KB cut across several, pass through whole and in order", async () => {
    const key = chunk(AVCC_TAG.key, new Uint8Array(220_000).map((_, i) => i % 251));
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < key.byteLength; i += 32 * 1024) pieces.push(key.slice(i, i + 32 * 1024));
    expect(pieces.length).toBeGreaterThan(5);
    const t = make({ source: fakeStream(pieces) });
    await t.host.open({ udid: UDID });
    await flush();
    const got = new Uint8Array(t.streams.written.reduce((n, w) => n + w.byteLength, 0));
    let at = 0;
    for (const w of t.streams.written) { got.set(w, at); at += w.byteLength; }
    expect([...got.slice(0, 40)]).toEqual([...key.slice(0, 40)]);
    expect(got.byteLength).toBe(key.byteLength);
    expect(got.every((b, i) => b === key[i])).toBe(true);
  });

  test("a run cut short by the engine (another attach, a stop) tells the panel why, with neither code nor signal", async () => {
    const t = make({ source: fakeStream([], { code: null, signal: null, why: "attached again" }) });
    await t.host.open({ udid: UDID });
    await flush();
    expect(t.sent).toEqual([{ event: ENDED_EVENT, data: { udid: UDID, code: null, signal: null, why: "attached again" } }]);
  });

  test("a program that ends tells the panel how: its exit code, or the signal that ended it; one that says nothing gives neither", async () => {
    const t = make({ source: fakeStream([chunk(AVCC_TAG.key, bytes(1))], { code: 3, signal: null }) });
    await t.host.open({ udid: UDID });
    await flush();
    expect(t.sent).toEqual([{ event: ENDED_EVENT, data: { udid: UDID, code: 3, signal: null } }]);
    const k = make({ source: fakeStream([], { code: null, signal: "SIGKILL" }) });
    await k.host.open({ udid: UDID });
    await flush();
    expect(k.sent).toEqual([{ event: ENDED_EVENT, data: { udid: UDID, code: null, signal: "SIGKILL" } }]);
    const u = make({ source: fakeStream([]) });
    await u.host.open({ udid: UDID });
    await flush();
    expect(u.sent).toEqual([{ event: ENDED_EVENT, data: { udid: UDID, code: null, signal: null } }]);
  });

  test("close stops the tool's stream and ends the panel's", async () => {
    const source = fakeStream(Array.from({ length: 50 }, () => chunk(AVCC_TAG.delta, bytes(1))));
    const t = make({ source, streams: fakeStreams({ hold: true }) });
    await t.host.open({ udid: UDID });
    await t.host.close({ udid: UDID });
    expect(source.stopped()).toBe(true);
    // The writable ends once the write it was holding does.
    t.streams.release();
    await flush();
    expect(t.streams.aborted()).toBeDefined();
  });

  test("when the stream can't be started, open says why in plain words, and opens no stream to the panel", async () => {
    const t = make({ source: "fail" });
    expect(await t.host.open({ udid: UDID })).toEqual({ kind: "cannot-stream", message: "the tool didn't start" });
    expect(t.streams.opened).toEqual([]);
  });

  test("a spawn the engine refuses (the download isn't ready, the program won't start) is said in its own words, and opens no stream to the panel", async () => {
    const t = make({ spawn: async () => { throw new Error("download:baguette/Baguette isn't ready"); } });
    expect(await t.host.open({ udid: UDID })).toEqual({ kind: "cannot-stream", message: "download:baguette/Baguette isn't ready" });
    expect(t.streams.opened).toEqual([]);
  });

  test("with the engine's spawn call it runs the tool by the manifest's name and hands its output and input over; stop ends it by that name", async () => {
    const spawned: unknown[] = [];
    const stopped: string[] = [];
    const out = new ReadableStream<Uint8Array>();
    const inn = new WritableStream<Uint8Array>();
    const start = makeStartStream({
      spawn: async (program: string, args: readonly string[] | undefined, opts: { name?: string; restart?: boolean } | undefined) => { spawned.push([program, args, opts?.name, opts?.restart]); return { name: opts?.name ?? "", stdout: out, stdin: inn, exited: Promise.resolve({ code: 0, signal: null }) }; },
      stop: async (n: string) => { stopped.push(n); },
    });
    const h = await start({ program: BAGUETTE, args: ["stream", "--udid", UDID] });
    // A fresh run each time: a re-attach to a live one loses the avcC config and the key frame, and the panel would wait for ever.
    expect(spawned).toEqual([[BAGUETTE, ["stream", "--udid", UDID], SPAWN_NAME, true]]);
    expect(h.stdout).toBe(out);
    expect(h.stdin).toBe(inn);
    expect(await h.exited).toEqual({ code: 0, signal: null });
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
    expect(t.run.calls.find((c) => c.program === BAGUETTE)).toMatchObject({ program: BAGUETTE, args: ["tap", "--udid", UDID, "--x", "201", "--y", "437", "--width", "402", "--height", "874"] });
  });

  test("the scale is the device type's own display scale from capabilities.plist: a 2x iPhone is divided by two", async () => {
    const t = make();
    await t.host.tap({ udid: SE, x: 374, y: 666, frameWidth: 750, frameHeight: 1334 });
    expect(t.run.calls.find((c) => c.program === BAGUETTE)?.args).toEqual(["tap", "--udid", SE, "--x", "187", "--y", "333", "--width", "375", "--height", "667"]);
    const plists = t.run.calls.filter((c) => c.program === PLUTIL).map((c) => c.args.join(" "));
    expect(plists).toEqual(["-extract capabilities.displays.0 json -o - /Xcode/iPhone SE 3.simdevicetype/Contents/Resources/capabilities.plist"]);
  });

  test("when the profile can't be read the product family's usual scale stands, and the list says so", async () => {
    const t = make({ run: fakeRun((c) => (c.program === PLUTIL ? { code: 1, stderr: "denied" } : simctlAnswer(c))) });
    const s = await t.host.status();
    expect(s.devices.map((d) => [d.name, d.scale, d.scaleSource])).toEqual([
      ["iPhone 17", 3, "productFamily"], ["iPhone 17 Pro", 3, "productFamily"], ["iPad Pro 11-inch", 2, "productFamily"], ["iPhone SE (3rd generation)", 3, "productFamily"],
    ]);
  });

  test("a missing capability costs just one call for the selected type across refreshes", async () => {
    const t = make({ run: fakeRun((c) => c.program === PLUTIL ? { code: 1 } : simctlAnswer(c)) });
    await t.host.status();
    await t.host.status();
    expect(t.run.calls.filter((c) => c.program === PLUTIL)).toHaveLength(1);
  });

  test("a scale plutil prints that is no scale is not used", async () => {
    const t = make({ run: fakeRun((c) => (c.program === PLUTIL ? { stdout: "banana\n" } : simctlAnswer(c))) });
    expect((await t.host.status()).devices.map((d) => d.scaleSource)).toEqual(["productFamily", "productFamily", "productFamily", "productFamily"]);
  });

  test("a tablet's pixels are divided by two, an iPhone's by three: the scale comes from the device type's product family", async () => {
    const t = make();
    await t.host.tap({ udid: IPAD, x: 820, y: 1180, frameWidth: 1640, frameHeight: 2360 });
    expect(t.run.calls.find((c) => c.program === BAGUETTE)?.args).toEqual(["tap", "--udid", IPAD, "--x", "417", "--y", "597", "--width", "834", "--height", "1194"]);
    expect(t.run.calls.some((c) => c.args.join(" ") === "simctl list devicetypes -j")).toBe(true);
  });

  test("without the profile the product family's scale is the fallback: a tablet's pixels over two, on the picture taken as native size", async () => {
    const t = make({ run: fakeRun((c) => (c.program === PLUTIL ? { code: 1 } : simctlAnswer(c))) });
    await t.host.tap({ udid: IPAD, x: 820, y: 1180, frameWidth: 1640, frameHeight: 2360 });
    expect(t.run.calls.find((c) => c.program === BAGUETTE)?.args).toEqual(["tap", "--udid", IPAD, "--x", "410", "--y", "590", "--width", "820", "--height", "1180"]);
  });

  test("a touch doesn't depend on how the stream is scaled: a half-size picture lands on the same points as the full-size one", async () => {
    const t = make();
    await t.host.tap({ udid: UDID, x: 603, y: 1311, frameWidth: 1206, frameHeight: 2622 });
    await t.host.tap({ udid: UDID, x: 302, y: 656, frameWidth: 604, frameHeight: 1312 });
    const taps = t.run.calls.filter((c) => c.program === BAGUETTE).map((c) => c.args.join(" "));
    expect(taps[0]).toBe(`tap --udid ${UDID} --x 201 --y 437 --width 402 --height 874`);
    expect(taps[1]).toBe(taps[0]!);
    await t.host.swipe({ udid: UDID, fromX: 302, fromY: 656, toX: 302, toY: 0, frameWidth: 604, frameHeight: 1312 });
    expect(t.run.calls.filter((c) => c.program === BAGUETTE)[2]?.args.join(" ")).toBe(`swipe --udid ${UDID} --start-x 201 --start-y 437 --end-x 201 --end-y 0 --width 402 --height 874`);
  });

  test("a device type simctl can't name is read as an iPhone, and the list says the scale was the default", async () => {
    const t = make({ run: fakeRun((c) => (c.args[2] === "devicetypes" ? { code: 1, stderr: "no types" } : simctlAnswer(c))) });
    const s = await t.host.status();
    expect(s.devices.map((d) => [d.scale, d.scaleSource])).toEqual([[3, "default"], [3, "default"], [3, "default"], [3, "default"]]);
  });

  test("commands for one device run one at a time, in the order they came, however fast they arrive", async () => {
    let live = 0, most = 0;
    const order: string[] = [];
    const run = fakeRun(simctlAnswer);
    const slow = async (program: string, args: readonly string[] = []) => {
      if (program !== BAGUETTE) return run.run(program, args);
      live++; most = Math.max(most, live);
      order.push(args.join(" "));
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return { code: 0, stdout: "", stderr: "" };
    };
    const t = make({ run: { run: slow, calls: run.calls } as never });
    await Promise.all(["h", "e", "l", "l", "o"].map((c) => t.host.type({ udid: UDID, text: c })).concat(t.host.key({ udid: UDID, code: "Enter" }), t.host.tap({ udid: UDID, x: 10, y: 10, frameWidth: 1206, frameHeight: 2622 })));
    expect(most).toBe(1);
    expect(order.map((o) => o.split(" ").slice(0, 1).concat(o.split(" ").slice(-1)).join(" "))).toEqual(["type --text=h", "type --text=e", "type --text=l", "type --text=l", "type --text=o", "key Enter", "tap 874"]);
  });

  test("a command that fails doesn't hold up the ones behind it", async () => {
    let n = 0;
    const t = make({ run: fakeRun((c) => (c.program === BAGUETTE && ++n === 1 ? { code: 1, stderr: "rejected" } : simctlAnswer(c))) });
    const [a, b] = await Promise.all([t.host.key({ udid: UDID, code: "Enter" }), t.host.key({ udid: UDID, code: "Tab" })]);
    expect(a).toEqual({ ok: false, message: "rejected" });
    expect(b).toEqual({ ok: true });
  });

  test("a swipe is the device-point swipe", async () => {
    const t = make();
    await t.host.swipe({ udid: UDID, fromX: 603, fromY: 2100, toX: 603, toY: 900, frameWidth: 1206, frameHeight: 2622 });
    expect(t.run.calls.find((c) => c.program === BAGUETTE)).toMatchObject({ program: BAGUETTE, args: ["swipe", "--udid", UDID, "--start-x", "201", "--start-y", "700", "--end-x", "201", "--end-y", "300", "--width", "402", "--height", "874"] });
  });

  test("Enter, Backspace, Tab, Escape and the arrows are sent as the tool's key, by their W3C code", async () => {
    const t = make();
    for (const code of ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) expect(await t.host.key({ udid: UDID, code })).toEqual({ ok: true });
    expect(t.run.calls.filter((c) => c.program === BAGUETTE).map((c) => c.args.join(" "))).toEqual(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map((code) => `key --udid ${UDID} --code ${code}`));
  });

  test("a key that isn't on the list, or a bad id, is refused and runs nothing", async () => {
    const t = make();
    expect((await t.host.key({ udid: UDID, code: "F5" })).ok).toBe(false);
    expect((await t.host.key({ udid: UDID, code: "--help" })).ok).toBe(false);
    expect((await t.host.key({ udid: "x", code: "Enter" })).ok).toBe(false);
    expect(t.run.calls).toEqual([]);
  });

  test("typed text arrives as baguette's type, whole", async () => {
    const t = make();
    expect(await t.host.type({ udid: UDID, text: "hello world" })).toEqual({ ok: true });
    expect(t.run.calls.find((c) => c.program === BAGUETTE)).toMatchObject({ program: BAGUETTE, args: ["type", "--udid", UDID, "--text=hello world"] });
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

describe("one picture and input process", () => {
  const tap = { udid: UDID, x: 603, y: 1311, frameWidth: 1206, frameHeight: 2622 };
  const held = () => ({ source: fakeStream([bytes(1)]), streams: fakeStreams({ hold: true }) });
  test("a phone starts one input process only on its first gesture and stops with its watch", async () => {
    const owner = "phone-00000000-0000-0000-0000-000000000001";
    const commands: unknown[] = [];
    let starts = 0;
    const t = make({ ...held(), input: async () => {
      starts++;
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({ start(c) { output = c; } });
      const stdin = new WritableStream<Uint8Array>({ write(b) {
        commands.push(JSON.parse(new TextDecoder().decode(b)));
        output.enqueue(new TextEncoder().encode('{"ok":true}\n'));
      } });
      return { name: "input", stdout, stdin, exited: new Promise(() => {}) };
    } });
    await t.host.phoneOpen({ udid: UDID, owner });
    expect(starts).toBe(0);
    expect(await t.host.phoneInput({ owner, input: { kind: "tap", x: 603, y: 1311, frameWidth: 1206, frameHeight: 2622 } })).toEqual({ ok: true });
    expect(await t.host.phoneInput({ owner, input: { kind: "key", code: "Enter" } })).toEqual({ ok: true });
    expect(starts).toBe(1);
    expect(commands).toEqual([{ type: "tap", x: 201, y: 437, width: 402, height: 874 }, { type: "key", code: "Enter" }]);
    await t.host.close({ owner });
    t.streams.release();
  });

  test("the person's Backspace is pressed once on a slow Mac, a tap after it comes after it, and the simulator is then as it was", async () => {
    const done: string[] = [];
    const t = make({ keyRestMs: 20, run: fakeRun((c) => {
      if (c.args[3] !== "defaults") return simctlAnswer(c);
      if (c.args[4] !== "read") done.push(c.args[4]!);
      return c.args[4] === "read" ? { code: 1, stderr: "does not exist" } : {};
    }), ...held(), input: (async () => {
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const stdin = new WritableStream<Uint8Array>({ write(b) {
        const line = JSON.parse(new TextDecoder().decode(b)) as { type: string; text?: string };
        done.push(line.text ?? line.type);
        output.enqueue(new TextEncoder().encode('{"ok":true}\n'));
      } });
      return { name: "input", stdin, stdout: new ReadableStream<Uint8Array>({ start(c) { output = c; } }), exited: new Promise(() => {}) };
    }) as never });
    expect(await t.host.open({ udid: UDID })).toMatchObject({ liveInput: true });
    await t.host.type({ udid: UDID, text: "abc1" });
    expect(done).toEqual(["abc1"]);
    await Promise.all([t.host.key({ udid: UDID, code: "Backspace" }), t.host.type({ udid: UDID, text: "d" }), t.host.type({ udid: UDID, text: "e f" }), t.host.tap(tap)]);
    expect(done).toEqual(["abc1", "write", "key", "d", "e f", "tap"]);
    await Bun.sleep(60);
    expect(done.at(-1)).toBe("delete");
    await t.host.close();
    t.streams.release();
  });

  test("ten taps, a drag, text and a key use one input process, with a new one after exit", async () => {
    const commands: unknown[] = [];
    let starts = 0;
    let exit!: () => void;
    const t = make({ ...held(), input: async (program, args, opts) => {
      expect([program, args, opts?.name]).toEqual([BAGUETTE, ["input", "--udid", UDID], "input"]);
      starts++;
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({ start(c) { output = c; } });
      const stdin = new WritableStream<Uint8Array>({ write(b) {
        commands.push(JSON.parse(new TextDecoder().decode(b)));
        output.enqueue(bytes(123, 34));
        output.enqueue(new TextEncoder().encode('ok":true}\n'));
      } });
      return { name: "input", stdout, stdin, exited: new Promise((resolve) => { exit = () => resolve({ code: 1, signal: null }); }) };
    } });
    expect(await t.host.open({ udid: UDID })).toMatchObject({ liveInput: true });
    for (let i = 0; i < 10; i++) expect(await t.host.tap(tap)).toEqual({ ok: true });
    for (const phase of ["down", "move", "up"]) await t.host.touch({ ...tap, phase });
    await t.host.type({ udid: UDID, text: "hello" });
    await t.host.key({ udid: UDID, code: "Enter" });
    expect(starts).toBe(1);
    expect(commands.slice(0, 10)).toEqual(Array(10).fill({ type: "tap", x: 201, y: 437, width: 402, height: 874 }));
    expect(commands.slice(10).map((c) => (c as { type: string }).type)).toEqual(["touch1-down", "touch1-move", "touch1-up", "type", "key"]);
    exit();
    await Bun.sleep(350);
    expect(starts).toBe(2);
    expect(await t.host.tap(tap)).toEqual({ ok: true });
    expect(t.run.calls.filter((c) => c.program === BAGUETTE)).toHaveLength(0);
    await t.host.dispose();
    t.streams.release();
  });

  test("input startup failure falls back to one-shot taps, and a second panel cannot steal or close the first", async () => {
    const t = make(held());
    await t.host.open({ udid: UDID, owner: "one" });
    expect(await t.host.open({ udid: UDID, owner: "two" })).toMatchObject({ kind: "failed" });
    await t.host.close({ owner: "two" });
    expect(t.streams.aborted()).toBeUndefined();
    await t.host.tap(tap);
    expect(t.run.calls.filter((c) => c.program === BAGUETTE)).toHaveLength(1);
    await t.host.dispose();
    t.streams.release();
  });

  const shutdowns = (t: ReturnType<typeof make>) => t.run.calls.filter((c) => c.args[1] === "shutdown").map((c) => c.args[2]);
  test("closing or switching releases only a simulator we booted after the grace", async () => {
    for (const switching of [false, true]) {
      const t = make({ ...held(), graceMs: 20 });
      await t.host.boot({ udid: UDID });
      await t.host.open({ udid: UDID });
      if (switching) await t.host.open({ udid: IPAD });
      else await t.host.close();
      expect(shutdowns(t)).toEqual([]);
      await Bun.sleep(45);
      expect(shutdowns(t)).toEqual([UDID]);
      await t.host.dispose();
      t.streams.release();
    }
  });
  test("reopening cancels the grace and stopping the plugin releases immediately", async () => {
    const t = make({ graceMs: 30, source: { ...fakeStream([]), handle: { ...fakeStream([]).handle, stdout: new ReadableStream() } } });
    await t.host.boot({ udid: UDID });
    await t.host.open({ udid: UDID });
    await t.host.close();
    await t.host.open({ udid: UDID });
    await Bun.sleep(60);
    expect(shutdowns(t)).toEqual([]);
    await t.host.dispose();
    expect(shutdowns(t)).toEqual([UDID]);
  });
  test("an already running device stays up until explicitly shut down", async () => {
    const t = make({ ...held(), graceMs: 10 });
    await t.host.open({ udid: UDID });
    await t.host.close();
    await Bun.sleep(30);
    expect(shutdowns(t)).toEqual([]);
    expect(await t.host.shutdown({ udid: UDID })).toEqual({ ok: true });
    expect(shutdowns(t)).toEqual([UDID]);
    t.streams.release();
  });
  test("an agent's boot is released by that session ending unless a panel is using it", async () => {
    const t = make(held());
    await t.host.boot({ udid: UDID }, "s");
    await t.host.boot({ udid: IPAD }, "s");
    await t.host.open({ udid: IPAD });
    await t.host.endAgent("s");
    expect(shutdowns(t)).toEqual([UDID]);
    await t.host.dispose();
    expect(shutdowns(t)).toEqual([UDID, IPAD]);
    t.streams.release();
  });
});
