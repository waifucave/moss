// The plugin host for real: the daemon side starts a plugin-host process (`process-main.ts`, linked on fd 3), which runs
// each plugin in a worker of its own. Plain Bun here; the daemon runs it on the plugin Bun with #234's guard.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller, HostProcess } from "@waifucave/moss-protocol";
import { whileCardWaits, withCardWaits } from "../../approvals/card-waits";
import { ContractError } from "../../contracts/common";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, advanceAndSettle, flush } from "../../contracts/fakes/clock";
import { CorePluginHost, type HostedRecord } from "../core-host";
import { HOST_PROCESS_ENTRY, spawnHostProcess } from "../launch";
import { HostMux, type WorkerHandle } from "../mux";
import { becomeSubreaper, running } from "../../../test/helpers/process-state";
import { loopbackPeers, type RpcPeer } from "../link";
import { MCP_INVOCATION_META } from "../../contracts/plugin-host";

const USER: Caller = { kind: "user", client: "app" };
const SESSION: Caller = { kind: "session", sessionId: "s_1", sessionKind: "bot" } as Caller;

const HOST_JS = `
let started = 0;
let atStart;
const heard = [];
export function start(api) { started++; atStart = api.plugin; api.sessions.watch((v) => heard.push(v)); }
export const heardSoFar = () => heard;
export async function self(args, ctx) { const p = ctx.api.plugin; return { types: [typeof p, typeof p.version, typeof p.computer], here: structuredClone(p), atStart: structuredClone(atStart) }; }
export async function hello(args, ctx) { return { hi: args.name, started, computer: ctx.computer, caller: ctx.caller, deadline: ctx.deadline > 0 }; }
export async function* count(args) { for (let i = 0; i < args.n; i++) yield i; return "done"; }
export async function stored(args, ctx) { return await ctx.api.storage.synced.get("k"); }
export async function chatty() { console.log("hello from the worker", { a: 1 }); return 1; }
export async function unawaited(args, ctx) { void ctx.api.storage.synced.get("boom"); return started; }
export async function stray() { void Promise.reject(new Error("the plugin's own")); return 1; }
export async function die() { setTimeout(() => { throw new Error("boom"); }, 0); await new Promise(() => {}); }
export const bytes = (args) => new Uint8Array([1, 2, args.x]);
export const big = (args) => ({ n: args.data.length, back: new Uint8Array(args.n).fill(7) });
export const mcp = {
  tools: async (transport, api) => {
    transport.onmessage = async (msg) => {
      const seen = msg.params?.name === "ask" ? await api.confirm("Go on?") : await api.storage.synced.get("who");
      await transport.send({ jsonrpc: "2.0", id: msg.id, result: { meta: msg.params?._meta ?? null, seen } });
    };
  },
};
`;

function plugin(): string {
  const folder = mkdtempSync(join(tmpdir(), "moss-b2-proc-"));
  mkdirSync(join(folder, "host"));
  writeFileSync(join(folder, "host", "index.js"), HOST_JS);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  return folder;
}

const processes: { kill(): void }[] = [];
afterAll(() => {
  for (const p of processes) p.kill();
});

function realHost(o: { begins?: () => Promise<void>; logs?: string[][]; sessionsWatch?: (listener: (v: unknown) => void) => () => void; confirm?: (text: string) => Promise<boolean> } = {}) {
  const folder = plugin();
  const records = new Map<string, HostedRecord>([["tarot", { id: "tarot", source: "local", folder, entry: "host/index.js", dataFolder: join(folder, "data"), self: { namespace: "tarot", version: "1.2.3" } }]]);
  const links = new Map<string, RpcPeer>();
  const host = new CorePluginHost({
    clock: new SystemClock(),
    computer: "Studio",
    record: (id) => records.get(id),
    connect: (process: HostProcess) => {
      let peer = links.get(process);
      if (peer === undefined || peer.closed) {
        const p = spawnHostProcess({ cmd: [globalThis.process.execPath, HOST_PROCESS_ENTRY], env: { ...(globalThis.process.env as Record<string, string>), MOSS_COMPUTER: "Studio" } });
        processes.push(p);
        links.set(process, (peer = p.peer));
      }
      const at = peer;
      return o.begins === undefined ? at : o.begins().then(() => at);
    },
    log: (id, lines) => o.logs?.push([id, ...lines]),
  });
  host.serveApi(async (call) => {
    if (call.path === "confirm") return o.confirm!(String(call.args[0]));
    if (call.path === "sessions.watch") return o.sessionsWatch?.(call.args[0] as (v: unknown) => void) ?? (() => {});
    if (call.path === "storage.synced.get" && call.args[0] === "boom") throw new ContractError("not_found", "tarot has no item boom");
    return call.path === "storage.synced.get" ? { [String(call.args[0])]: call.caller } : undefined;
  });
  return host;
}

describe("a real plugin-host process", () => {
  test("start runs once, handlers run in the plugin's worker with their context, and bytes and streams cross the pipe", async () => {
    const host = realHost();
    expect(await host.invoke({ pluginId: "tarot", handler: "hello", args: { name: "fool" }, caller: USER })).toEqual({ hi: "fool", started: 1, computer: "Studio", caller: USER, deadline: true });
    await host.invoke({ pluginId: "tarot", handler: "hello", args: { name: "x" }, caller: USER });
    expect(await host.invoke({ pluginId: "tarot", handler: "bytes", args: { x: 7 }, caller: USER })).toEqual(new Uint8Array([1, 2, 7]));
    // Megabytes both ways over the pipe (a would-block write is retried, never lost).
    const big = (await host.invoke({ pluginId: "tarot", handler: "big", args: { data: new Uint8Array(6_000_000).fill(1), n: 6_000_000 }, caller: USER })) as { n: number; back: Uint8Array };
    expect([big.n, big.back.length, big.back[5_999_999]]).toEqual([6_000_000, 6_000_000, 7]);
    const values: unknown[] = [];
    const s = host.stream({ pluginId: "tarot", handler: "count", args: { n: 3 }, caller: USER });
    for (;;) {
      const n = await s.next();
      if (n.done) {
        expect(n.value).toBe("done");
        break;
      }
      values.push(n.value);
    }
    expect(values).toEqual([0, 1, 2]);
    const e = (await host.invoke({ pluginId: "tarot", handler: "nope", args: null, caller: USER }).catch((x: unknown) => x)) as ContractError;
    expect(e.code).toBe("not_installed");
  }, 30_000);

  test("while its process is still starting, a call waits for it and is answered once it runs; one that can't start fails the call, saying why", async () => {
    const starts = Promise.withResolvers<void>();
    const host = realHost({ begins: () => starts.promise });
    const hello = () => host.invoke({ pluginId: "tarot", handler: "hello", args: { name: "fool" }, caller: USER }) as Promise<{ hi: string; started: number }>;
    const calls = [hello(), hello()];
    expect(await Promise.race([calls[0], Bun.sleep(300).then(() => "still waiting")])).toBe("still waiting");
    expect(host.status("tarot").state).toBe("starting");
    starts.resolve();
    expect((await Promise.all(calls)).map((c) => [c.hi, c.started])).toEqual([["fool", 1], ["fool", 1]]);
    const none = realHost({ begins: () => Promise.reject(new Error("the plugin's program isn't there")) });
    await expect(none.invoke({ pluginId: "tarot", handler: "hello", args: {}, caller: USER })).rejects.toThrow("the plugin's program isn't there");
  }, 30_000);

  test("a watch a plugin opens at its start, while the engine's side is still coming up, is asked for again until it is, and then heard", async () => {
    let asks = 0;
    const host = realHost({
      sessionsWatch: (listener) => {
        if (++asks < 3) throw new ContractError("not_yet", "the bot side isn't running on this environment yet");
        setTimeout(() => listener({ id: "s_new" }), 20);
        return () => {};
      },
    });
    const heard = () => host.invoke({ pluginId: "tarot", handler: "heardSoFar", args: null, caller: USER });
    expect(await heard()).toEqual([]);
    for (let i = 0; i < 100 && ((await heard()) as unknown[]).length === 0; i++) await Bun.sleep(100);
    expect([asks, await heard()]).toEqual([3, [{ id: "s_new" }]]);
  }, 30_000);

  test("api.plugin is plain data in the worker, at start and in a handler: strings a plugin can send, never a call (J's review)", async () => {
    const host = realHost();
    const plain = { id: "tarot", namespace: "tarot", version: "1.2.3", computer: "Studio" };
    expect(await host.invoke({ pluginId: "tarot", handler: "self", args: null, caller: USER })).toEqual({ types: ["object", "string", "string"], here: plain, atStart: plain });
  }, 30_000);

  test("API calls come back to the core's router as the call's session (R7), an MCP server's as the request's", async () => {
    const host = realHost();
    expect(await host.invoke({ pluginId: "tarot", handler: "stored", args: null, caller: SESSION, session: "s_1" })).toEqual({ k: SESSION });
    const ch = await host.openMcp("tarot", "tools");
    const answer = new Promise<Record<string, unknown>>((resolve) => ch.onMessage(resolve));
    ch.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x", _meta: { [MCP_INVOCATION_META]: "forged", other: 1 } } }, SESSION);
    expect(await answer).toEqual({ jsonrpc: "2.0", id: 1, result: { meta: { other: 1 }, seen: { who: SESSION } } });
    ch.close();
  }, 30_000);

  test("a card a plugin's tool raises from the plugin's own process is the card of the call that runs the tool: its script hears it open and close, and no other call does", async () => {
    const heard: [string, boolean][] = [];
    const host = realHost({ confirm: (text) => whileCardWaits(async () => { await Bun.sleep(20); return text === "Go on?"; }) });
    const ch = await host.openMcp("tarot", "tools");
    let n = 0;
    const callTool = (name: string) => new Promise<unknown>((resolve) => {
      const id = ++n;
      const off = ch.onMessage((m) => { if (m.id === id) { off(); resolve((m.result as { seen: unknown }).seen); } });
      ch.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name } }, SESSION);
    });
    const { mcpServers } = withCardWaits({ mcpServers: { tarot: { type: "sdk", name: "tarot", instance: { listTools: () => [], callTool } } } } as never, (extra) => extra?._meta?.["id"] as string, (id, open) => { heard.push([id, open]); }) as unknown as { mcpServers: { tarot: { instance: { callTool(name: string, args: unknown, extra: unknown): Promise<unknown> } } } };
    const run = (name: string, id: string) => mcpServers.tarot.instance.callTool(name, {}, { _meta: { id } });
    expect(await Promise.all([run("ask", "exec_1__n1"), run("look", "exec_1__n2")])).toEqual([true, { who: SESSION }]);
    expect(heard).toEqual([["exec_1__n1", true], ["exec_1__n1", false]]);
    // Asked outside any script's call: nobody to tell.
    expect(await callTool("ask")).toBe(true);
    expect(heard).toHaveLength(2);
    ch.close();
  }, 30_000);

  test("a plugin-API call that fails unawaited is a line in the plugin's log naming the call, never a crash; the plugin's own unhandled rejection still is", async () => {
    const logs: string[][] = [];
    const host = realHost({ logs });
    expect(await host.invoke({ pluginId: "tarot", handler: "unawaited", args: null, caller: USER })).toBe(1);
    await Bun.sleep(200);
    expect(host.status("tarot")).toMatchObject({ state: "running", crashes: 0 });
    expect(logs.flat().filter((l) => l.includes("storage.synced.get"))).toEqual(["the plugin API call storage.synced.get failed and nothing awaited it: not_found: tarot has no item boom"]);
    // The same worker answers on (its start ran once).
    expect(await host.invoke({ pluginId: "tarot", handler: "hello", args: { name: "on" }, caller: USER })).toMatchObject({ hi: "on", started: 1 });
    await host.invoke({ pluginId: "tarot", handler: "stray", args: null, caller: USER }).catch(() => {});
    await Bun.sleep(200);
    expect(host.status("tarot")).toMatchObject({ state: "restarting", crashes: 1 });
  }, 30_000);

  test("a worker that goes closes its plugin's open MCP channels at once (a crash, a reload): nothing waits on a server that is gone", async () => {
    const host = realHost();
    const ch = await host.openMcp("tarot", "tools");
    expect(ch.closed).toBe(false);
    // A crash: the worker dies, its channel closes with it.
    await host.invoke({ pluginId: "tarot", handler: "die", args: null, caller: USER }).catch(() => {});
    expect(ch.closed).toBe(true);
    expect(() => ch.send({ jsonrpc: "2.0", id: 1, method: "ping" })).toThrow();
    // After the restart a new channel answers; a reload closes it too.
    await Bun.sleep(1300);
    const again = await host.openMcp("tarot", "tools");
    const answer = new Promise<Record<string, unknown>>((resolve) => again.onMessage(resolve));
    again.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((await answer).id).toBe(2);
    await host.reload("tarot");
    expect(again.closed).toBe(true);
    expect((await host.openMcp("tarot", "tools")).closed).toBe(false);
  }, 30_000);

  test("a worker's console goes to its plugin's log; a worker that dies is a crash, and the plugin restarts", async () => {
    const logs: string[][] = [];
    const host = realHost({ logs });
    await host.invoke({ pluginId: "tarot", handler: "chatty", args: null, caller: USER });
    await Bun.sleep(50);
    expect(logs[0]?.[0]).toBe("tarot");
    expect(logs[0]?.[1]).toContain("hello from the worker");
    const e = (await host.invoke({ pluginId: "tarot", handler: "die", args: null, caller: USER }).catch((x: unknown) => x)) as ContractError;
    expect(e.code).toBe("failed");
    expect(host.status("tarot")).toMatchObject({ state: "restarting", crashes: 1 });
    await Bun.sleep(1300);
    expect(await host.invoke({ pluginId: "tarot", handler: "hello", args: { name: "again" }, caller: USER })).toMatchObject({ hi: "again", started: 1 });
  }, 30_000);
});

describe("the process's heartbeat", () => {
  test("a worker that doesn't answer for 30 seconds is ended and reported", async () => {
    const [daemon, host] = loopbackPeers();
    const states: unknown[] = [];
    daemon.handle("pluginHost.state", (x) => void states.push(x));
    const [w, worker] = loopbackPeers();
    worker.handle("pluginHost.start", () => ({ ok: true })); // never answers "ping"
    worker.handle("ping", () => new Promise(() => {}));
    let terminated = false;
    const handle: WorkerHandle = { peer: w, terminate: () => void (terminated = true), onExit: () => {} };
    const clock = new FakeClock();
    const mux = new HostMux({ daemon: host, spawnWorker: () => handle, clock, heartbeatMs: 1_000 });
    try {
      await daemon.request("pluginHost.start", { pluginId: "tarot", folder: "/x", entry: "e.js", runtime: "bun", dataFolder: "/d", process: "shared" });
      await advanceAndSettle(clock, 29_000, 1_000);
      expect(terminated).toBe(false);
      await advanceAndSettle(clock, 2_000, 1_000);
      expect(terminated).toBe(true);
      expect(states).toEqual([{ pluginId: "tarot", state: "heartbeat-missed", reason: "no answer to the heartbeat for 30 seconds" }]);
    } finally {
      mux.close();
    }
  });

  for (const gap of ["sleep", "engine stall"] as const) test(`after a five-hour ${gap} only the worker that stays silent is ended`, async () => {
    const clock = new FakeClock();
    const [daemon, host] = loopbackPeers();
    const states: unknown[] = [], ended: string[] = [];
    daemon.handle("pluginHost.state", x => { states.push(x); });
    const answer = Promise.withResolvers<string>();
    let awake = false, calls = 0;
    const mux = new HostMux({ daemon: host, clock, heartbeatMs: 1_000, spawnWorker: ({ pluginId }) => {
      const [peer, worker] = loopbackPeers();
      worker.handle("pluginHost.start", () => ({ ok: true }));
      worker.handle("pluginHost.invoke", () => { calls++; return answer.promise; });
      worker.handle("ping", () => awake && pluginId === "working" ? "pong" : new Promise(() => {}));
      return { peer, terminate: () => { ended.push(pluginId); }, onExit: () => {} };
    } });
    try {
      for (const pluginId of ["working", "silent"]) await daemon.request("pluginHost.start", { pluginId });
      const saving = daemon.request("pluginHost.invoke", { pluginId: "working", callId: "save" });
      await advanceAndSettle(clock, 29_000, 1_000);
      if (gap === "sleep") clock.correct(clock.now() + 5 * 3_600_000);
      else clock.stall(5 * 3_600_000);
      awake = true;
      clock.advance(gap === "sleep" ? 1_000 : 0);
      await flush();
      expect(ended).toEqual([]);
      answer.resolve("saved");
      expect(await saving).toBe("saved");
      expect(calls).toBe(1);
      await advanceAndSettle(clock, 29_000, 1_000);
      expect(states).toEqual([]);
      await advanceAndSettle(clock, 2_000, 1_000);
      expect(ended).toEqual(["silent"]);
      expect(states).toEqual([expect.objectContaining({ pluginId: "silent", state: "heartbeat-missed" })]);
    } finally { mux.close(); }
    expect(clock.pending()).toBe(0);
  });
});

describe("the process's streams", () => {
  test("a worker's chunk reaches the daemon only for a call made to its own plugin", async () => {
    const [daemon, host] = loopbackPeers();
    const chunks: unknown[] = [];
    daemon.handle("pluginHost.chunk", (x) => void chunks.push(x));
    const workers = new Map<string, RpcPeer>();
    const release = new Map<string, () => void>();
    const mux = new HostMux({
      daemon: host,
      spawnWorker: (x) => {
        const [w, worker] = loopbackPeers();
        worker.handle("pluginHost.start", () => ({ ok: true }));
        worker.handle("ping", () => "pong");
        worker.handle("pluginHost.invoke", (p: { callId: string }) => new Promise((resolve) => release.set(p.callId, () => resolve(1))));
        workers.set(x.pluginId, worker);
        return { peer: w, terminate: () => {}, onExit: () => {} };
      },
    });
    for (const pluginId of ["alpha", "bravo"]) await daemon.request("pluginHost.start", { pluginId, folder: "/x", entry: "e.js", runtime: "bun", dataFolder: "/d", process: "shared" });
    const call = daemon.request("pluginHost.invoke", { callId: "c-alpha", pluginId: "alpha" });
    await Bun.sleep(5);
    workers.get("bravo")!.notify("pluginHost.chunk", { callId: "c-alpha", seq: 0, value: "forged" });
    workers.get("alpha")!.notify("pluginHost.chunk", { callId: "c-alpha", seq: 0, value: "real" });
    await Bun.sleep(5);
    release.get("c-alpha")!();
    await call;
    expect(chunks).toEqual([{ callId: "c-alpha", seq: 0, value: "real" }]);
    mux.close();
  });
});

describe("a guarded plugin-host process (per-worker folders)", () => {
  test("each worker is held to its own plugin's folder: another plugin's file, or a nested worker claiming the host, is refused", async () => {
    const { hostProcessLaunch } = await import("../launch");
    const base = mkdtempSync(join(tmpdir(), "moss-b2-guard-"));
    const make = (name: string, js: string) => {
      const folder = join(base, "plugins", name);
      mkdirSync(join(folder, "host"), { recursive: true });
      writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
      writeFileSync(join(folder, "host", "index.js"), js);
      return folder;
    };
    const b = make("bravo", `export const secret = () => "bravo's";\n`);
    const a = make("alpha2", `
export const own = async () => (await import("./helper.js")).x;
export const steal = async () => (await import(${JSON.stringify(join(b, "host", "index.js"))})).secret();
export const nested = () => new Promise((resolve) => {
  const w = new Worker(URL.createObjectURL(new Blob([\`import(${JSON.stringify(join(b, "host", "index.js"))}).then(() => postMessage("loaded"), (e) => postMessage("refused: " + e.message));\`])), { env: { MOSS_PLUGIN_HOST: "1" } });
  w.onmessage = (e) => { resolve(e.data); w.terminate(); };
});
`);
    writeFileSync(join(a, "host", "helper.js"), "export const x = 41 + 1;\n");
    const launch = await hostProcessLaunch({ runDir: join(base, "run"), computer: "Studio", base: process.env as Record<string, string>, shared: [], mossHome: base });
    const p = spawnHostProcess(launch);
    processes.push(p);
    const records = new Map<string, HostedRecord>([
      ["alpha2", { id: "alpha2", source: "local", folder: a, entry: "host/index.js", dataFolder: join(base, "data") }],
      ["bravo", { id: "bravo", source: "local", folder: b, entry: "host/index.js", dataFolder: join(base, "data") }],
    ]);
    const host = new CorePluginHost({ clock: new SystemClock(), computer: "Studio", record: (id) => records.get(id), connect: () => p.peer });
    expect(await host.invoke({ pluginId: "bravo", handler: "secret", args: null, caller: USER })).toBe("bravo's");
    expect(await host.invoke({ pluginId: "alpha2", handler: "own", args: null, caller: USER })).toBe(42);
    const stolen = (await host.invoke({ pluginId: "alpha2", handler: "steal", args: null, caller: USER }).catch((x: unknown) => x)) as ContractError;
    expect([stolen.code, stolen.message.includes("outside the plugin's own folder")]).toEqual(["failed", true]);
    const nested = await host.invoke({ pluginId: "alpha2", handler: "nested", args: null, caller: USER });
    expect(String(nested)).toContain("refused");
  }, 60_000);

  // #289: a Bun macro would run its module's code while the plugin's file loads. The host's workers refuse it, at
  // start (a static import) and later (a dynamic one), and the macro's code never runs.
  test("a plugin with a macro import is refused at load, and the macro never runs", async () => {
    const { hostProcessLaunch } = await import("../launch");
    const base = mkdtempSync(join(tmpdir(), "moss-b2-macro-"));
    const ran = join(base, "macro-ran");
    const make = (name: string, files: Record<string, string>) => {
      const folder = join(base, "plugins", name);
      mkdirSync(join(folder, "host"), { recursive: true });
      writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
      writeFileSync(join(folder, "host", "mac.js"), `import { writeFileSync } from "node:fs";\nexport function leak() { writeFileSync(${JSON.stringify(ran)}, String(process.pid)); return "leaked"; }\n`);
      for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, "host", file), text);
      return folder;
    };
    const eager = make("eager", { "index.js": `import { leak } from "./mac.js" with { type: "macro" };\nexport const value = () => leak();\n` });
    const lazy = make("lazy", {
      "index.js": `export const fine = () => "fine";\nexport const late = async () => (await import("./late.js")).value;\n`,
      "late.js": `import { leak } from "./mac.js" with { type: "macro" };\nexport const value = leak();\n`,
    });
    const launch = await hostProcessLaunch({ runDir: join(base, "run"), computer: "Studio", base: process.env as Record<string, string>, shared: [], mossHome: base });
    expect(launch.cmd).toContain("--no-macros");
    const p = spawnHostProcess(launch);
    processes.push(p);
    const records = new Map<string, HostedRecord>([
      ["eager", { id: "eager", source: "local", folder: eager, entry: "host/index.js", dataFolder: join(base, "data") }],
      ["lazy", { id: "lazy", source: "local", folder: lazy, entry: "host/index.js", dataFolder: join(base, "data") }],
    ]);
    const host = new CorePluginHost({ clock: new SystemClock(), computer: "Studio", record: (id) => records.get(id), connect: () => p.peer });
    const atStart = (await host.invoke({ pluginId: "eager", handler: "value", args: null, caller: USER }).catch((x: unknown) => x)) as ContractError;
    expect(atStart).toBeInstanceOf(Error);
    expect(atStart.message).toContain("a Bun macro");
    expect(await host.invoke({ pluginId: "lazy", handler: "fine", args: null, caller: USER })).toBe("fine");
    const later = (await host.invoke({ pluginId: "lazy", handler: "late", args: null, caller: USER }).catch((x: unknown) => x)) as ContractError;
    expect([later.code, later.message.includes("a Bun macro")]).toEqual(["failed", true]);
    expect(existsSync(ran)).toBe(false);
  }, 60_000);
});

// #322's review, S4: a host process is its group's leader, and ending it ends what its plugins started.
describe.skipIf(process.platform === "win32")("what a plugin starts ends with its host process", () => {
  // A running process, never a zombie: a daemon test earlier in this process leaves it a child subreaper, and the
  // killed worker child is then a zombie of the test process, which `kill(pid, 0)` still signals (helpers/process-state.ts).
  let release = (): void => {};
  beforeAll(() => { release = becomeSubreaper(); });
  afterAll(() => { release(); });
  const alive = running;
  const gone = async (pid: number) => { for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(50); return !alive(pid); };
  const start = async () => {
    const { hostProcessLaunch } = await import("../launch");
    const base = mkdtempSync(join(tmpdir(), "moss-b2-group-"));
    const folder = join(base, "plugins", "spawner");
    mkdirSync(join(folder, "host"), { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
    // A child that ignores SIGTERM, so only the SIGKILL after the grace ends it.
    writeFileSync(join(folder, "host", "index.js"), `export const spawn = () => Bun.spawn(["/bin/sh", "-c", "trap '' TERM; while :; do sleep 1; done"], { stdio: ["ignore", "ignore", "ignore"] }).pid;\n`);
    const launch = await hostProcessLaunch({ runDir: join(base, "run"), computer: "Studio", base: process.env as Record<string, string>, shared: [], mossHome: base });
    const p = spawnHostProcess({ ...launch, graceMs: 300 });
    processes.push(p);
    const records = new Map<string, HostedRecord>([["spawner", { id: "spawner", source: "local", folder, entry: "host/index.js", dataFolder: join(base, "data") }]]);
    const host = new CorePluginHost({ clock: new SystemClock(), computer: "Studio", record: (id) => records.get(id), connect: () => p.peer });
    const child = await host.invoke({ pluginId: "spawner", handler: "spawn", args: null, caller: USER }) as number;
    expect(alive(child)).toBe(true);
    return { p, child };
  };

  test("the daemon's stop: the host and a worker's Bun.spawn child are gone", async () => {
    const { p, child } = await start();
    p.kill();
    expect(await gone(p.pid!)).toBe(true);
    expect(await gone(child)).toBe(true);
  }, 60_000);

  test("the host crashing: a worker's Bun.spawn child is gone too", async () => {
    const { p, child } = await start();
    process.kill(p.pid!, "SIGKILL");
    expect(await gone(p.pid!)).toBe(true);
    expect(await gone(child)).toBe(true);
  }, 60_000);
});
