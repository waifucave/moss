// A plugin's own spawned programs (`api.outside.spawn`, `outside-spawns.ts`): the engine starts a program as the person and
// the plugin's host half talks to it through its output and input as Web streams, carried by the engine's own streams
// (`outside/…`, the hub). Most rows run a fake world (a program each test drives: its output, its exit, a stuck input pipe)
// through the real runtime (`LoopbackPluginHost`: the SDK's streams over the real link, a host half in a process of its own),
// the real router, the real hub and the real supervisor; one row runs a real program (`/bin/cat`).
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostProcess } from "@waifucave/moss-protocol";
import { STREAM_BUFFER_MAX, STREAM_CHUNK_MAX, STREAM_WINDOW_MAX } from "@waifucave/moss-plugin-sdk";
import { FakeClock } from "../../contracts/fakes/clock";
import type { PluginRecord, RegistryChange } from "../../contracts/plugin-registry";
import type { HandlerContext } from "../../contracts/sdk-types";
import { streamsApi } from "../../streams/api";
import { StreamHub } from "../../streams/hub";
import { outsideOf, outsideServersApi, outsideSpawnsApi } from "../api/outside";
import { createApiRouter, type ApiCallContext, type ApiHandlers } from "../api/router";
import type { ChildInput } from "../api/outside-process";
import { PluginSpawns, realSpawnWorld, type SpawnChild, type SpawnWorld } from "../api/outside-spawns";
import { LoopbackPluginHost } from "../loopback";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
const closers: (() => void)[] = [];
afterAll(() => {
  for (const c of closers) c();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const until = async (cond: () => boolean, what = "a condition", ms = 5_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await Bun.sleep(5);
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
};
const fill = (n: number, v: number) => new Uint8Array(n).fill(v);
const total = (list: readonly Uint8Array[]) => list.reduce((n, b) => n + b.length, 0);
const concat = (list: readonly Uint8Array[]) => {
  const out = new Uint8Array(total(list));
  let at = 0;
  for (const b of list) {
    out.set(b, at);
    at += b.length;
  }
  return out;
};
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof Error ? e.message : String(e)));

/** Reads a stream a piece at a time, keeping the sizes of the pieces it was given. */
function reader(stream: ReadableStream<Uint8Array>) {
  const r = stream.getReader();
  const pieces: Uint8Array[] = [];
  return {
    pieces,
    async readUntil(n: number): Promise<Uint8Array> {
      while (total(pieces) < n) {
        const x = await r.read();
        if (x.done) break;
        pieces.push(x.value);
      }
      return concat(pieces);
    },
    next: () => r.read(),
    cancel: (why: string) => r.cancel(why),
  };
}

/** A program the test drives: what it writes, how it ends, and a stuck input pipe. */
class FakeChild implements SpawnChild {
  static seq = 4_000;
  readonly pid = ++FakeChild.seq;
  readonly signals: string[] = [];
  readonly stdinWrites: Uint8Array[] = [];
  stdinEnded = false;
  /** While set, the input pipe takes nothing: a program that doesn't read. */
  gate: Promise<void> | undefined;
  /** Bytes the engine read off its output. */
  pulled = 0;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number | null>;
  readonly stdin: ChildInput;
  #queue: Uint8Array[] = [];
  #wake: (() => void) | undefined;
  #closed = false;
  #errC!: ReadableStreamDefaultController<Uint8Array>;
  #resolveExit!: (code: number | null) => void;
  #signal: string | null = null;
  #ended = false;

  constructor(private readonly ignoreTerm: boolean, private readonly holdOutput = false) {
    // High-water mark 0: `pull` runs only while a read waits, so `pulled` is what the engine asked for.
    this.stdout = new ReadableStream<Uint8Array>({
      pull: async (c) => {
        for (;;) {
          const q = this.#queue.shift();
          if (q !== undefined) {
            this.pulled += q.length;
            c.enqueue(q);
            return;
          }
          if (this.#closed) return void c.close();
          await new Promise<void>((resolve) => { this.#wake = resolve; });
        }
      },
    }, { highWaterMark: 0 });
    this.stderr = new ReadableStream<Uint8Array>({ start: (c) => void (this.#errC = c) });
    this.exited = new Promise((resolve) => { this.#resolveExit = resolve; });
    this.stdin = {
      write: async (b) => {
        if (this.gate !== undefined) await this.gate;
        if (this.stdinEnded) throw new Error("EPIPE");
        this.stdinWrites.push(b);
      },
      end: () => { this.stdinEnded = true; },
    };
  }

  exitSignal = () => this.#signal;
  /** The program writes to its output. */
  emit(b: Uint8Array): void {
    this.#queue.push(b);
    this.#wake?.();
  }
  err(text: string): void {
    this.#errC.enqueue(new TextEncoder().encode(text));
  }
  /** The program ends (its output ends after what it wrote). */
  exit(code: number | null, signal: string | null = null): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#signal = signal;
    // A program that left a grandchild holding its output: the pipe stays open after it ends.
    if (!this.holdOutput) this.#closed = true;
    this.#wake?.();
    try { this.#errC.close(); } catch { /* closed */ }
    this.#resolveExit(code);
  }
  kill(signal: NodeJS.Signals): void {
    this.signals.push(signal);
    if (signal === "SIGKILL" || !this.ignoreTerm) queueMicrotask(() => this.exit(null, signal));
  }
}

class FakeWorld implements SpawnWorld {
  readonly children: FakeChild[] = [];
  readonly starts: { argv: string[]; cwd: string; env: Record<string, string> }[] = [];
  failWith: string | undefined;
  ignoreTerm = false;
  holdOutput = false;
  spawn(argv: readonly string[], o: { cwd: string; env: Record<string, string> }): SpawnChild {
    if (this.failWith !== undefined) throw new Error(this.failWith);
    this.starts.push({ argv: [...argv], cwd: o.cwd, env: o.env });
    const c = new FakeChild(this.ignoreTerm, this.holdOutput);
    this.children.push(c);
    return c;
  }
}

function recordOf(id: string, spawns: { name: string; program: string }[] = []): PluginRecord {
  return { id, folder: `/plugins/${id}`, enabled: true, state: "running", treeHash: "tree-1", granted: [], manifest: { manifest: 1, id, name: id, host: { entry: "host/index.js", process: "own", outside: { spawns } } } } as unknown as PluginRecord;
}

function registryOf(...records: PluginRecord[]) {
  const map = new Map(records.map((r) => [r.id, r]));
  const fns = new Set<(c: RegistryChange) => void>();
  return {
    get: (id: string) => map.get(id),
    watch: (fn: (c: RegistryChange) => void) => {
      fns.add(fn);
      return () => void fns.delete(fn);
    },
    set(id: string, patch: Partial<PluginRecord>) {
      map.set(id, { ...map.get(id)!, ...patch } as PluginRecord);
      for (const fn of fns) fn({ type: "plugin", id, state: map.get(id)!.state });
    },
    remove(id: string) {
      map.delete(id);
      for (const fn of fns) fn({ type: "removed", id });
    },
  };
}

function rig(o: { userHome?: string; world?: SpawnWorld; resolve?: (program: string) => { at: string; downloadDir?: string }; restart?: { delaysMs?: number[]; crashLimit?: number }; graceMs?: number; drainMs?: number; declared?: { name: string; program: string }[] } = {}) {
  const logs: string[] = [];
  const serverStops: string[] = [];
  const hub = new StreamHub();
  const reg = registryOf(recordOf("pa", o.declared ?? [{ name: "cat", program: "cat" }, { name: "b", program: "b" }]), recordOf("qa"));
  const world = o.world ?? new FakeWorld();
  const spawns = new PluginSpawns({
    hub, userHome: o.userHome ?? "/home/person", registry: reg, world,
    declared: (id) => outsideOf(reg.get(id)).spawns,
    resolve: (_id, _r, program) => (o.resolve ?? ((p: string) => ({ at: `/fake/${p}` })))(program),
    log: (l) => logs.push(l),
    restart: { delaysMs: [30], crashLimit: 3, crashWindowMs: 60_000, ...o.restart },
    stopGraceMs: o.graceMs ?? 100,
    ...(o.drainMs !== undefined ? { drainMs: o.drainMs } : {}),
  });
  closers.push(() => spawns.close());
  const plugins = new LoopbackPluginHost({ clock: new FakeClock({ start: 1_000_000 }) });
  const handlers: ApiHandlers[] = [
    streamsApi({ hub }),
    outsideSpawnsApi(spawns),
    outsideServersApi({ serve: async () => ({ url: "", token: "" }), stop: (id, name) => void serverStops.push(`${id}/${name}`) }, spawns),
  ];
  plugins.serveApi(createApiRouter({ registry: reg, handlers }));
  const apis = new Map<string, HandlerContext["api"]>();
  // A host half in a process of its own (a node plugin's record is `own`), as outside.spawn needs.
  for (const id of ["pa", "qa"]) plugins.define(id, { start: async (api: HandlerContext["api"]) => void apis.set(id, api), ping: async () => "pong" }, { runtime: "node" });
  const start = async () => {
    for (const id of ["pa", "qa"]) await plugins.invoke({ pluginId: id, handler: "ping", args: null, caller: { kind: "user", client: "app" } });
    return { p: apis.get("pa")!, q: apis.get("qa")! };
  };
  const spawnCat = async (api: HandlerContext["api"], extra: { restart?: boolean } = {}) => api.outside!.spawn("cat", [], { name: "cat", ...extra });
  return { hub, reg, serverStops, world: world as FakeWorld, spawns, start, logs, spawnCat };
}

const ctxOf = (pluginId: string, process: HostProcess | "ui"): ApiCallContext => ({ pluginId, process, caller: { kind: "user", client: "app" }, record: { granted: [] } as never, path: "streams.fromEngine" as never });

describe("outside.spawn: a plugin talks to a program the engine runs", () => {
  test("the runtime gives spawn working Web streams and exited: bytes both ways in order, in pieces of at most one stream piece", async () => {
    const r = rig();
    const { p } = await r.start();
    const { world } = r;
    const proc = await p.outside!.spawn("cat", ["-u", "${port}"], { name: "cat" });
    expect(proc.name).toBe("cat");
    const child = world.children[0]!;
    // Args go as given (no `${port}` here), the program runs in the person's home.
    expect(world.starts[0]).toMatchObject({ argv: ["/fake/cat", "-u", "${port}"], cwd: "/home/person" });
    child.emit(fill(40_000, 1));
    child.emit(fill(40_000, 2));
    child.emit(fill(40_000, 3));
    const out = reader(proc.stdout);
    const got = await out.readUntil(120_000);
    expect([got[0], got[40_000], got[80_000], got.length]).toEqual([1, 2, 3, 120_000]);
    expect(Math.max(...out.pieces.map((b) => b.length))).toBeLessThanOrEqual(STREAM_CHUNK_MAX);
    const w = proc.stdin.getWriter();
    await w.write(fill(10, 7));
    await w.write(fill(70_000, 8));
    await w.write(fill(5, 9));
    await until(() => total(child.stdinWrites) === 70_015, "the program's input");
    const sent = concat(child.stdinWrites);
    expect([sent[0], sent[10], sent[70_009], sent[70_010], sent[70_014]]).toEqual([7, 8, 8, 9, 9]);
    // It ends after its last byte, with how it ended.
    child.emit(fill(3, 4));
    child.exit(0);
    expect((await out.readUntil(120_003)).length).toBe(120_003);
    expect((await out.next()).done).toBe(true);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  test("a slow reader pauses the program's own writes: the engine reads its output only as the hub takes bytes, and a reader that leaves stops it reading", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    for (let i = 0; i < 40; i++) child.emit(fill(STREAM_CHUNK_MAX, i));
    // Nobody reads: it stops short of what the hub's window and buffer hold (and a piece or two in hand).
    await until(() => child.pulled > 0, "the first read");
    await Bun.sleep(150);
    const held = child.pulled;
    expect(held).toBeGreaterThanOrEqual(STREAM_WINDOW_MAX);
    expect(held).toBeLessThanOrEqual(STREAM_WINDOW_MAX + STREAM_BUFFER_MAX + 3 * STREAM_CHUNK_MAX);
    expect(held).toBeLessThan(40 * STREAM_CHUNK_MAX);
    await Bun.sleep(100);
    expect(child.pulled).toBe(held);
    // It reads, and the rest comes through, in order.
    const out = reader(proc.stdout);
    const got = await out.readUntil(40 * STREAM_CHUNK_MAX);
    expect(got.length).toBe(40 * STREAM_CHUNK_MAX);
    expect([got[0], got[20 * STREAM_CHUNK_MAX], got[39 * STREAM_CHUNK_MAX]]).toEqual([0, 20, 39]);
    // A reader that leaves: the engine reads no more than the one piece it was already waiting for.
    await out.cancel("done reading").catch(() => {});
    await Bun.sleep(50);
    const before = child.pulled;
    for (let i = 0; i < 10; i++) child.emit(fill(STREAM_CHUNK_MAX, 1));
    await Bun.sleep(150);
    expect(child.pulled - before).toBeLessThanOrEqual(STREAM_CHUNK_MAX);
  });

  test("the input is acknowledged only as the program's pipe drains: a program that doesn't read holds the writer, and it finishes once it does", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    let open!: () => void;
    child.gate = new Promise<void>((resolve) => { open = resolve; });
    const w = proc.stdin.getWriter();
    const big = fill(1_000_000, 5);
    let done = false;
    const writing = w.write(big).then(() => { done = true; });
    await Bun.sleep(200);
    expect(done).toBe(false);
    expect(child.stdinWrites.length).toBe(0);
    open();
    await writing;
    await until(() => total(child.stdinWrites) === 1_000_000, "every byte in the program's input");
    expect(concat(child.stdinWrites).every((b) => b === 5)).toBe(true);
  });

  test("closing stdin means no restart: the exit that follows is one that was asked for, and the next spawn starts the program again", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    const w = proc.stdin.getWriter();
    await w.write(fill(4, 1));
    await w.close();
    await until(() => child.stdinEnded, "the program's input to close");
    expect(total(child.stdinWrites)).toBe(4);
    child.exit(0);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
    await Bun.sleep(150);
    expect(r.world.children.length).toBe(1);
    expect(r.spawns.has("pa", "cat")).toBe(false);
    expect(r.logs.some((l) => l.includes("restarting"))).toBe(false);
    await p.outside!.spawn("cat", [], { name: "cat" });
    expect(r.world.children.length).toBe(2);
  });

  test("an exit nobody asked for ends stdout after its last byte with how it ended, makes stdin refuse with why, logs the stderr ring, and starts it again after a delay", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    child.err("first line\nit crashed because of boom\n");
    child.emit(fill(6, 2));
    child.exit(3);
    const out = reader(proc.stdout);
    expect((await out.readUntil(6)).length).toBe(6);
    expect((await out.next()).done).toBe(true);
    expect(await proc.exited).toEqual({ code: 3, signal: null });
    const w = proc.stdin.getWriter();
    const refused = await outcome((async () => { for (let i = 0; i < 50; i++) { await w.write(fill(1, 1)); await Bun.sleep(5); } })());
    expect(refused).toContain("the program ended (code 3)");
    // Stderr is never handed out; its last lines are in the log, with the exit.
    await until(() => r.logs.some((l) => l.includes("its last lines")), "the log line of the exit");
    const log = r.logs.find((l) => l.includes("its last lines"))!;
    expect(log).toContain("code 3");
    expect(log).toContain("it crashed because of boom");
    await until(() => r.world.children.length === 2, "the restart");
    expect(r.spawns.pidOf("pa", "cat")).toBe(r.world.children[1]!.pid);
    expect(r.logs.some((l) => l.includes("restarting in 30 ms"))).toBe(true);
    // The host half attaches again by calling spawn(name): the running program, not a third.
    const again = await p.outside!.spawn("cat", [], { name: "cat" });
    r.world.children[1]!.emit(fill(2, 6));
    expect((await reader(again.stdout).readUntil(2)).length).toBe(2);
    expect(r.world.children.length).toBe(2);
  });

  test("a signal that ended it is how it ended: the code is null and the signal's name is given", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    r.world.children[0]!.exit(null, "SIGSEGV");
    expect(await proc.exited).toEqual({ code: null, signal: "SIGSEGV" });
  });

  test("a spawn of a name that is restarting waits for that start and attaches to the new program", async () => {
    const r = rig({ restart: { delaysMs: [200] } });
    const { p } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    r.world.children[0]!.exit(1);
    await until(() => r.logs.some((l) => l.includes("restarting in 200 ms")), "the restart to be set");
    expect(r.world.children.length).toBe(1);
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    expect(r.world.children.length).toBe(2);
    r.world.children[1]!.emit(fill(3, 3));
    expect((await reader(proc.stdout).readUntil(3)).length).toBe(3);
  });

  test("the engine gives up after too many ends in the window, says so in the log, and the next spawn starts it again", async () => {
    const r = rig({ restart: { delaysMs: [10], crashLimit: 3 } });
    const { p } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    for (let n = 1; n <= 3; n++) {
      await until(() => r.world.children.length === n, `start ${n}`);
      r.world.children[n - 1]!.exit(1);
    }
    await until(() => r.logs.some((l) => l.includes("gave up")), "the give-up");
    await Bun.sleep(80);
    expect(r.world.children.length).toBe(3);
    expect(r.spawns.has("pa", "cat")).toBe(false);
    await p.outside!.spawn("cat", [], { name: "cat" });
    expect(r.world.children.length).toBe(4);
  });

  test("a program that exits while a grandchild holds its output ends stdout within the grace, with its code, after the bytes it wrote", async () => {
    const world = new FakeWorld();
    world.holdOutput = true;
    const r = rig({ world, drainMs: 80 });
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = world.children[0]!;
    child.emit(fill(10, 1));
    child.exit(7);
    const started = Date.now();
    const out = reader(proc.stdout);
    expect((await out.readUntil(10)).length).toBe(10);
    expect((await out.next()).done).toBe(true);
    expect(await proc.exited).toEqual({ code: 7, signal: null });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("a slow reader still gets everything the program wrote before it exited: the grace is for output that never comes, not for output that waits", async () => {
    const world = new FakeWorld();
    world.holdOutput = true;
    const r = rig({ world, drainMs: 60 });
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = world.children[0]!;
    for (let i = 0; i < 30; i++) child.emit(fill(STREAM_CHUNK_MAX, i));
    child.exit(0);
    await Bun.sleep(300);
    const out = reader(proc.stdout);
    const got = await out.readUntil(30 * STREAM_CHUNK_MAX);
    expect(got.length).toBe(30 * STREAM_CHUNK_MAX);
    expect((await out.next()).done).toBe(true);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  test("a run holds O(1) however many reads it has had: 20,000 small pieces add no reaction to its end, and at most one exit hook is pending", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    const run = r.spawns.runForTest("pa", "cat")!;
    // What a read adds to a run's `ended` promise is counted: each `then` on it (an `await` makes one) is a reaction held until the program ends.
    let reactions = 0;
    const ended = run.ended as Promise<unknown>;
    const then = ended.then.bind(ended);
    ended.then = ((...a: Parameters<typeof then>) => { reactions++; return then(...a); }) as typeof ended.then;
    const pieces = 20_000;
    for (let i = 0; i < pieces; i++) child.emit(fill(64, i & 255));
    const out = reader(proc.stdout);
    let hooks = 0;
    const watch = setInterval(() => { if (run.onExit !== undefined) hooks = Math.max(hooks, 1); }, 1);
    const got = await out.readUntil(pieces * 64);
    clearInterval(watch);
    expect(got.length).toBe(pieces * 64);
    expect(out.pieces.length).toBeGreaterThanOrEqual(pieces);
    expect(reactions).toBeLessThanOrEqual(2);
    expect(hooks).toBeLessThanOrEqual(1);
    // Its end settles the hook it has, and nothing is left.
    child.exit(0);
    expect((await out.next()).done).toBe(true);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
    expect(run.onExit).toBeUndefined();
  }, 60_000);

  test("a spawn that cannot launch is refused with why, and nothing is left running under its name", async () => {
    const r = rig();
    const { p } = await r.start();
    r.world.failWith = "ENOENT: no such file";
    expect(await outcome(p.outside!.spawn("cat", [], { name: "cat" }))).toContain("cat didn't start: ENOENT: no such file");
    expect(r.spawns.has("pa", "cat")).toBe(false);
    r.world.failWith = undefined;
    await p.outside!.spawn("cat", [], { name: "cat" });
    expect(r.world.children.length).toBe(1);
  });

  test("a program the manifest doesn't list is refused and nothing starts; a name must go with its own program", async () => {
    const r = rig();
    const { p } = await r.start();
    expect(await outcome(p.outside!.spawn("evil", [], {}))).toContain("isn't a spawn pa's manifest lists");
    expect(await outcome(p.outside!.spawn("b", [], { name: "cat" }))).toContain("isn't a spawn pa's manifest lists");
    expect(await outcome(p.outside!.spawn("cat", ["a", 1 as never], {}))).toContain("a list of strings");
    expect(r.world.children.length).toBe(0);
    // Another plugin with no spawns listed gets nothing either.
    const { q } = await r.start();
    expect(await outcome(q.outside!.spawn("cat", [], { name: "cat" }))).toContain("isn't a spawn qa's manifest lists");
    expect(r.world.children.length).toBe(0);
  });

  test("only ${downloadDir} is filled; env goes on top of the person's, and a download's program gets its execute bit", async () => {
    const dir = temp("moss-spawns-dl-");
    const file = join(dir, "tool");
    writeFileSync(file, "#!/bin/sh\n");
    chmodSync(file, 0o600);
    const r = rig({ resolve: () => ({ at: file, downloadDir: dir }) });
    const { p } = await r.start();
    await p.outside!.spawn("cat", ["--data=${downloadDir}/x", "${port}", "${tokenFile}"], { name: "cat", env: { SPAWN_X: "${downloadDir}", HOME_PLUS: "1" } });
    expect(r.world.starts[0]!.argv).toEqual([file, `--data=${dir}/x`, "${port}", "${tokenFile}"]);
    expect(r.world.starts[0]!.env).toMatchObject({ SPAWN_X: dir, HOME_PLUS: "1" });
    expect(statSync(file).mode & 0o100).toBe(0o100);
  });
});

describe("outside.spawn: attachments", () => {
  test("a newer spawn of a running name aborts the earlier attachment's streams with why, and the program is the same one", async () => {
    const r = rig();
    const { p } = await r.start();
    const first = await p.outside!.spawn("cat", [], { name: "cat" });
    const pid = r.spawns.pidOf("pa", "cat");
    const second = await p.outside!.spawn("cat", [], { name: "cat" });
    expect(r.world.children.length).toBe(1);
    expect(r.spawns.pidOf("pa", "cat")).toBe(pid);
    const gone = await first.exited;
    expect(gone.code).toBeNull();
    expect(gone.why).toContain("a newer outside.spawn of cat took its input and output");
    expect(await outcome(reader(first.stdout).next())).toContain("a newer outside.spawn of cat");
    expect(await outcome(first.stdin.getWriter().write(fill(1, 1)).then(() => first.stdin.getWriter().write(fill(1, 1))))).toContain("a newer outside.spawn of cat");
    r.world.children[0]!.emit(fill(5, 9));
    expect((await reader(second.stdout).readUntil(5)).length).toBe(5);
  });

  test("a plugin that cancels its stdout settles exited with why, and the program keeps running", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    await proc.stdout.cancel("done reading");
    const gone = await proc.exited;
    expect(gone.code).toBeNull();
    expect(gone.why).toContain("the plugin cancelled the stream: done reading");
    expect(r.spawns.has("pa", "cat")).toBe(true);
  });

  test("another plugin's outside.stop of the same name stops nothing of this one's", async () => {
    const r = rig({ declared: [{ name: "cat", program: "cat" }] });
    const { p, q } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    await q.outside!.stop("cat");
    await Bun.sleep(60);
    expect(r.spawns.has("pa", "cat")).toBe(true);
    expect(r.world.children[0]!.signals).toEqual([]);
    expect(r.serverStops).toEqual(["qa/cat"]);
  });

  test("restart: true stops the run first and starts afresh: a new process, the old one signalled, the old attachment aborted", async () => {
    const r = rig();
    const { p } = await r.start();
    const first = await p.outside!.spawn("cat", [], { name: "cat" });
    const pid = r.spawns.pidOf("pa", "cat");
    const second = await r.spawnCat(p, { restart: true });
    expect(r.world.children.length).toBe(2);
    expect(r.spawns.pidOf("pa", "cat")).not.toBe(pid);
    expect(r.world.children[0]!.signals).toEqual(["SIGTERM"]);
    expect((await first.exited).why).toContain("restart: true");
    r.world.children[1]!.emit(fill(2, 2));
    expect((await reader(second.stdout).readUntil(2)).length).toBe(2);
  });

  test("close() while restart: true waits for a child that ignores SIGTERM starts nothing, and no child is left", async () => {
    const world = new FakeWorld();
    world.ignoreTerm = true;
    const r = rig({ world, graceMs: 120 });
    const { p } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    const second = outcome(r.spawnCat(p, { restart: true }));
    await until(() => world.children[0]!.signals.includes("SIGTERM"), "the old program to be signalled");
    r.spawns.close();
    expect(await second).toContain("MOSS is stopping");
    expect(world.children.length).toBe(1);
    await until(() => world.children[0]!.signals.includes("SIGKILL"), "the old program to be killed");
    expect(r.spawns.pidsOf("pa")).toEqual([]);
  });

  test("the plugin turned off while restart: true waits for the old program starts nothing", async () => {
    const world = new FakeWorld();
    world.ignoreTerm = true;
    const r = rig({ world, graceMs: 120 });
    const { p } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    const second = outcome(r.spawnCat(p, { restart: true }));
    await until(() => world.children[0]!.signals.includes("SIGTERM"), "the old program to be signalled");
    r.reg.set("pa", { enabled: false });
    expect(await second).toContain("pa is off");
    expect(world.children.length).toBe(1);
    expect(r.spawns.has("pa", "cat")).toBe(false);
  });

  test("the host half going (a reload or a restart) ends its streams but keeps the program: the new host half attaches to the same one", async () => {
    const r = rig();
    const { p } = await r.start();
    const first = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    r.hub.endPlugin("pa", "its host half restarted", (side) => side === "own");
    expect((await first.exited).why).toContain("its host half restarted");
    expect(await outcome(reader(first.stdout).next())).toContain("its host half restarted");
    expect(child.signals).toEqual([]);
    expect(r.spawns.has("pa", "cat")).toBe(true);
    const second = await p.outside!.spawn("cat", [], { name: "cat" });
    child.emit(fill(4, 4));
    expect((await reader(second.stdout).readUntil(4)).length).toBe(4);
    expect(r.world.children.length).toBe(1);
  });

  test("while the host half's streams are closed to it the engine reads at most the one piece it was already waiting for, and the next attach gets what the program wrote after", async () => {
    const r = rig();
    const { p } = await r.start();
    const first = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    await first.stdout.cancel("leaving").catch(() => {});
    await Bun.sleep(50);
    const before = child.pulled;
    child.emit(fill(100, 1));
    child.emit(fill(100, 2));
    await Bun.sleep(100);
    // Nothing is attached to read the pipe: at most the one read already waiting took a piece.
    expect(child.pulled - before).toBeLessThanOrEqual(100);
    const second = await p.outside!.spawn("cat", [], { name: "cat" });
    const got = await reader(second.stdout).readUntil(100);
    expect(got.length).toBeGreaterThanOrEqual(100);
    expect(got[got.length - 1]).toBe(2);
  });
});

describe("outside.spawn: stopping", () => {
  test("outside.stop's engine side ends the program with SIGTERM, aborts the streams with why, and nothing restarts it", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    expect(r.spawns.stop("pa", "cat", "outside.stop(cat)")).toBe(true);
    expect(r.spawns.stop("pa", "cat", "again")).toBe(false);
    expect((await proc.exited).why).toContain("outside.stop(cat)");
    expect(await outcome(reader(proc.stdout).next())).toContain("outside.stop(cat)");
    expect(child.signals).toEqual(["SIGTERM"]);
    await Bun.sleep(100);
    expect(r.world.children.length).toBe(1);
    expect(r.logs.some((l) => l.includes("restarting") || l.includes("gave up"))).toBe(false);
  });

  test("a program that ignores SIGTERM is killed after the grace; only the process the engine started is signalled", async () => {
    const world = new FakeWorld();
    world.ignoreTerm = true;
    const r = rig({ world, graceMs: 80 });
    const { p } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    const child = world.children[0]!;
    r.spawns.stop("pa", "cat", "stopped");
    await Bun.sleep(30);
    expect(child.signals).toEqual(["SIGTERM"]);
    await until(() => child.signals.includes("SIGKILL"), "SIGKILL after the grace");
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  for (const [what, change] of [
    ["is turned off", (reg: ReturnType<typeof rig>["reg"]) => reg.set("pa", { enabled: false })],
    ["is stopped", (reg: ReturnType<typeof rig>["reg"]) => reg.set("pa", { state: "stopped" } as never)],
    ["is removed", (reg: ReturnType<typeof rig>["reg"]) => reg.remove("pa")],
    ["has its folder changed", (reg: ReturnType<typeof rig>["reg"]) => reg.set("pa", { treeHash: "tree-2" })],
  ] as const) {
    test(`it stops when its plugin ${what}: the program is signalled, the streams aborted, and it isn't restarted`, async () => {
      const r = rig();
      const { p } = await r.start();
      const proc = await p.outside!.spawn("cat", [], { name: "cat" });
      change(r.reg);
      expect((await proc.exited).code).toBeNull();
      expect(r.world.children[0]!.signals).toEqual(["SIGTERM"]);
      expect(r.spawns.has("pa", "cat")).toBe(false);
      await Bun.sleep(100);
      expect(r.world.children.length).toBe(1);
    });
  }

  test("a change that leaves its folder as it was, or the plugin waiting for a point, leaves it running", async () => {
    const r = rig();
    const { p } = await r.start();
    await p.outside!.spawn("cat", [], { name: "cat" });
    r.reg.set("pa", {});
    r.reg.set("pa", { state: "waiting" } as never);
    await Bun.sleep(60);
    expect(r.spawns.has("pa", "cat")).toBe(true);
    expect(r.world.children[0]!.signals).toEqual([]);
  });

  test("when the engine stops every program is stopped and every stream aborted, nothing starts again, and its offer is withdrawn", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    r.spawns.close();
    expect((await proc.exited).why).toContain("MOSS is stopping");
    expect(r.world.children[0]!.signals).toEqual(["SIGTERM"]);
    expect(await outcome(p.outside!.spawn("cat", [], { name: "cat" }))).toContain("MOSS is stopping");
    expect(r.world.children.length).toBe(1);
    expect(r.hub.offerFor("outside/x/out")).toBeUndefined();
  });

  test("the stderr ring goes to the log only when the program ends without being asked: never on a stop, never in its output", async () => {
    const r = rig();
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", [], { name: "cat" });
    const child = r.world.children[0]!;
    child.err("secret-diagnostic\n");
    child.emit(fill(1, 1));
    expect((await reader(proc.stdout).readUntil(1)).length).toBe(1);
    r.spawns.stop("pa", "cat", "asked");
    await proc.exited;
    await Bun.sleep(50);
    expect(r.logs.some((l) => l.includes("secret-diagnostic"))).toBe(false);
    expect(r.logs.some((l) => l.includes("stopped") && l.includes("asked"))).toBe(true);
  });
});

describe("outside.spawn: the manifest and outside.stop", () => {
  test("outsideOf reads the manifest's spawns beside its servers", () => {
    expect(outsideOf(recordOf("pa", [{ name: "cat", program: "cat" }]))).toMatchObject({ spawns: [{ name: "cat", program: "cat" }], servers: [] });
    expect(outsideOf(undefined).spawns).toEqual([]);
    expect(outsideOf({ manifest: { host: { outside: { spawns: [{ name: 1 }, "x", { name: "ok", program: "p" }] } } } } as never).spawns).toEqual([{ name: "ok", program: "p" }]);
  });

  test("the plugin's outside.stop(name) stops a spawn by its name (and asks the servers for it too: a name is unique across both); a name it has none of changes nothing", async () => {
    const r = rig();
    const { p: pa } = await r.start();
    const proc = await pa.outside!.spawn("cat", [], { name: "cat" });
    await pa.outside!.stop("nothing-here");
    expect(r.spawns.has("pa", "cat")).toBe(true);
    await pa.outside!.stop("cat");
    expect((await proc.exited).why).toContain("outside.stop");
    expect(r.world.children[0]!.signals).toEqual(["SIGTERM"]);
    expect(r.spawns.has("pa", "cat")).toBe(false);
    expect(r.serverStops).toEqual(["pa/nothing-here", "pa/cat"]);
    expect(await outcome(pa.outside!.stop(""))).toContain("takes a server's or a spawn's name");
  });
});

describe("outside.spawn: who may open its streams", () => {
  test("only the host half that made the spawn opens its two streams: another plugin, a component and another process of the plugin are refused, a name made up is, and it opens once", async () => {
    const r = rig();
    await r.start();
    const answer = await r.spawns.spawn({ pluginId: "pa", process: "own", record: r.reg.get("pa") }, "cat", [], { name: "cat" });
    expect(answer.name).toBe("cat");
    expect(answer.out).toMatch(/^outside\/[0-9a-f]{24}\/out$/);
    expect(answer.in).toBe(answer.out.replace(/\/out$/, "/in"));
    const api = streamsApi({ hub: r.hub });
    const heard: unknown[] = [];
    const listener = (e: unknown) => heard.push(e);
    for (const call of ["streams.fromEngine", "streams.intoEngine"] as const) {
      const name = call === "streams.fromEngine" ? answer.out : answer.in;
      for (const ctx of [ctxOf("qa", "own"), ctxOf("pa", "ui"), ctxOf("pa", "shared")]) {
        expect(() => api[call]!(ctx, [name, {}, listener])).toThrow(/isn't open to this caller/);
      }
      expect(() => api[call]!(ctxOf("pa", "own"), [`outside/${"0".repeat(24)}/${call === "streams.fromEngine" ? "out" : "in"}`, {}, listener])).toThrow(/isn't open to this caller/);
    }
    expect(heard).toEqual([]);
    expect(r.hub.size).toBe(0);
    expect(() => api["streams.fromEngine"]!(ctxOf("pa", "own"), [answer.in, {}, listener])).toThrow();
    const stop = api["streams.fromEngine"]!(ctxOf("pa", "own"), [answer.out, {}, listener]) as () => void;
    expect(r.hub.size).toBe(1);
    expect(() => api["streams.fromEngine"]!(ctxOf("pa", "own"), [answer.out, {}, listener])).toThrow(/already open/);
    stop();
    // An attachment that was aborted opens nothing.
    r.spawns.stop("pa", "cat", "stopped");
    expect(() => api["streams.intoEngine"]!(ctxOf("pa", "own"), [answer.in, {}, listener])).toThrow(/isn't open to this caller/);
  });
});

describe("outside.spawn: a real program", () => {
  test("/bin/cat (on Windows a script under Bun) echoes what the host half writes, whole and in order, and its end carries its exit code", async () => {
    const windows = process.platform === "win32";
    let echo = "";
    if (windows) {
      echo = join(temp("moss-spawns-echo-"), "echo.js");
      writeFileSync(echo, "process.stdin.pipe(process.stdout);\n");
    }
    const r = rig({ world: realSpawnWorld, userHome: temp("moss-spawns-home-"), resolve: () => ({ at: windows ? process.execPath : "/bin/cat" }) });
    const { p } = await r.start();
    const proc = await p.outside!.spawn("cat", windows ? [echo] : [], { name: "cat" });
    const pid = r.spawns.pidOf("pa", "cat")!;
    expect(pid).toBeGreaterThan(0);
    const data = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31 + 7) & 255);
    const w = proc.stdin.getWriter();
    const out = reader(proc.stdout);
    const writing = (async () => {
      await w.write(data);
      await w.close();
    })();
    const echoed = await out.readUntil(data.length);
    await writing;
    expect(echoed.length).toBe(data.length);
    expect(createHash("sha256").update(echoed).digest("hex")).toBe(createHash("sha256").update(data).digest("hex"));
    expect((await out.next()).done).toBe(true);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
    // Its input was closed, so that end was asked for: it isn't started again.
    await Bun.sleep(100);
    expect(r.spawns.has("pa", "cat")).toBe(false);
    expect(r.logs.some((l) => l.includes("restarting"))).toBe(false);
  });
});
