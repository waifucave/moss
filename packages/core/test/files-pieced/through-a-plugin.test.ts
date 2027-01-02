// A large document's way through a plugin's host half, as the editors open and save one (Office, Creative, Media, Mochi Maker): from the page to
// the host half over the plugin's channel, from there through `files.*` in pieces, and back. The host half is a real plugin-host process on its
// real link; the page is in this process, its calls and values crossing as a layer's do.
//
// A 20 MB save had come to take half a minute on a slow Mac, and each 1 MB piece held the engine for half a second. Three things did it, and each row counts the
// one it is about, so that it says the same on any machine: the engine listed the keys of a piece (a name for every byte), the link looked again
// by a timer whether a full socket had room (8 KB a millisecond), and a piece left the plugin's worker with the whole file it was cut from.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptStreams, fromLayerWire, openChannel, openStream, toLayerWire, type ChannelApi, type StreamsTransport } from "@waifucave/moss-plugin-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { SystemClock } from "../../src/clock/system-clock";
import { filesApiRoutes } from "../../src/computers/api";
import { MossFence } from "../../src/fence/fence";
import { createApiRouter, type ApiCallContext, type ApiHandler, type ApiHandlers } from "../../src/plugin-host/api/router";
import { CorePluginHost, type HostedRecord } from "../../src/plugin-host/core-host";
import { HOST_PROCESS_ENTRY, spawnHostProcess } from "../../src/plugin-host/launch";
import type { HostModule } from "../../src/contracts/sdk-types";
import { fdLink, type RpcHandler, type RpcPeer } from "../../src/plugin-host/link";
import { HostRuntime } from "../../src/plugin-host/runtime";
import { streamsApi } from "../../src/streams/api";
import { StreamHub } from "../../src/streams/hub";
import { Cluster } from "../tree/cluster-support";

const SIZE = 20_974_211;
const ID = "bigfile";
const USER: Caller = { kind: "user", client: "app" };
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** The plugin's host half: it keeps what the page hands it, and reads and writes as the editors' host halves do. */
const HOST_JS = `
import { createHash } from "node:crypto";
import { acceptChannels, writeLarge } from ${JSON.stringify(join(import.meta.dir, "../../../plugin-sdk/src/index.ts"))};
const PIECE = 1024 * 1024;
const sha = (b) => createHash("sha256").update(b).digest("hex");
let channel, held, accepting;
export async function start(api) {
  accepting = acceptChannels(api, "doc", (c) => { channel = c; c.on(async (_m, bytes, reply) => { held = bytes; await reply?.({ sha: sha(bytes) }); }); });
  accepting.opened.catch(() => {});
}
export async function ready() { await accepting.opened; return {}; }
async function readWhole(files, path) {
  const { size } = await files.stat(path), out = new Uint8Array(size);
  for (let at = 0; at < size; at += PIECE) out.set(await files.readBytes(path, { offset: at, length: Math.min(PIECE, size - at) }), at);
  return out;
}
export async function open(args, ctx) {
  const bytes = await readWhole(ctx.api.files, args.path);
  const answer = await channel.request({ op: "open" }, bytes, { timeoutMs: 120000 });
  return { sha: sha(bytes), page: answer.msg.sha };
}
export async function save(args, ctx) {
  await writeLarge(ctx.api, args.path, held);
  return { sha: sha(await readWhole(ctx.api.files, args.path)) };
}
`;

const ends: (() => void)[] = [];
afterAll(() => { for (const end of ends.splice(0)) end(); });

/** The component's door to the hub: arguments and values cross as JSON text, each value a moment later. */
function pageOf(handlers: ApiHandlers): ChannelApi {
  const wired = (v: unknown): unknown => fromLayerWire(JSON.parse(JSON.stringify(toLayerWire(v) ?? null)));
  const serve = (path: string, args: unknown[]): unknown => (handlers as Record<string, ApiHandler>)[path]!({ pluginId: ID, process: "ui", path } as unknown as ApiCallContext, args);
  const transport: StreamsTransport = {
    call: async (path, args) => wired(await serve(path, wired(args) as unknown[])),
    watch(path, args, at) {
      const listener = args[at] as (v: unknown) => void;
      const sent = wired(args.map((a, i) => (i === at ? null : a))) as unknown[];
      sent[at] = (v: unknown) => { const value = wired(v); setImmediate(() => listener(value)); };
      let stop: (() => void) | undefined;
      const opened = Promise.resolve().then(() => serve(path, sent)).then((fn) => { stop = fn as () => void; });
      return { stop: () => stop?.(), opened, ended: new Promise<string>(() => {}) };
    },
  };
  return { streams: { open: (name, o, on) => openStream(transport, name, o, on), accept: (name, on) => acceptStreams(transport, name, on) } };
}

async function rig() {
  const cluster = new Cluster();
  ends.push(() => cluster.close());
  const studio = await cluster.add("Studio", { fence: (_name, home, mossHome) => new MossFence({ home, mossHome }) });
  await cluster.join();
  const folder = mkdtempSync(join(tmpdir(), "moss-big-file-"));
  mkdirSync(join(folder, "host"));
  writeFileSync(join(folder, "host", "index.js"), HOST_JS);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  const record: HostedRecord = { id: ID, source: "local", process: "own", folder, entry: "host/index.js", dataFolder: join(folder, "data"), self: { namespace: ID, version: "1.0.0" } };
  let spawned: ReturnType<typeof spawnHostProcess> | undefined;
  const host = new CorePluginHost({
    clock: new SystemClock(), computer: "Studio", record: (id) => (id === ID ? record : undefined),
    connect: () => {
      spawned ??= spawnHostProcess({ cmd: [process.execPath, HOST_PROCESS_ENTRY], env: { ...(process.env as Record<string, string>), MOSS_COMPUTER: "Studio" } });
      ends.push(() => spawned!.kill());
      return spawned.peer;
    },
  });
  const calls: Record<string, number> = {};
  const files = Object.fromEntries(Object.entries(filesApiRoutes(studio.node.tree)).map(([name, fn]) => [name, (ctx: ApiCallContext, args: readonly unknown[]) => {
    calls[name] = (calls[name] ?? 0) + 1;
    return fn([...args], ctx);
  }])) as ApiHandlers;
  const streams = streamsApi({ hub: new StreamHub() });
  const plugin = { id: ID, enabled: true, state: "running", granted: ["files"] };
  host.serveApi(createApiRouter({ registry: { get: (id: string) => (id === ID ? (plugin as never) : undefined) }, handlers: [files, streams] }));
  const run = (handler: string, path: string) => host.invoke({ pluginId: ID, handler, args: { path }, caller: USER, timeoutMs: 120_000 }) as Promise<Record<string, string>>;
  await run("ready", "");
  return { home: studio.home, run, calls, page: pageOf(streams) };
}

/** What a stretch took, and the longest this process answered nothing in it. Said, never asserted: both are the machine's too. */
async function timed<T>(what: string, fn: () => Promise<T>): Promise<T> {
  let last = performance.now(), hold = 0;
  const timer = setInterval(() => { const now = performance.now(); hold = Math.max(hold, now - last - 2); last = now; }, 2);
  const from = performance.now();
  try { return await fn(); } finally {
    clearInterval(timer);
    console.log(`${what}: ${Math.round(performance.now() - from)} ms, the engine's side held for at most ${Math.round(hold)} ms`);
  }
}

describe("a 20 MB file through a plugin's host half", () => {
  test("opened in the page and saved from it, it is whole each time, and no byte of it is ever listed by its key", async () => {
    const { home, run, calls, page } = await rig();
    mkdirSync(join(home, "Decks"));
    const disk = join(home, "Decks", "big.docx"), path = "home/Studio/Decks/big.docx";
    const before = new Uint8Array(randomBytes(SIZE)), after = new Uint8Array(randomBytes(SIZE));
    writeFileSync(disk, before);
    const channel = await openChannel(page, "doc");
    let shown: Uint8Array | undefined;
    channel.on((_msg, bytes, reply) => { shown = bytes; void reply?.({ sha: sha(bytes!) }); });
    let listed = 0;
    const spies = (["keys", "entries", "values"] as const).map((name) => {
      const real = Object[name] as (v: object) => unknown;
      return spyOn(Object, name).mockImplementation(((v: object) => { if (ArrayBuffer.isView(v)) listed++; return real(v); }) as never);
    });
    try {
      const opened = await timed("read by the host half and handed to the page", () => run("open", path));
      expect([opened.sha, opened.page, shown?.length]).toEqual([sha(before), sha(before), SIZE]);
      const handed = await timed("handed by the page to the host half", () => channel.request({ op: "write" }, after, { timeoutMs: 120_000 }));
      expect((handed.msg as { sha: string }).sha).toBe(sha(after));
      const saved = await timed("written by the host half, and read back", () => run("save", path));
      expect(saved.sha).toBe(sha(after));
    } finally { for (const s of spies) s.mockRestore(); }
    expect(sha(readFileSync(disk))).toBe(sha(after));
    expect(readdirSync(join(home, "Decks"))).toEqual(["big.docx"]);
    console.log(`calls: ${JSON.stringify(calls)}; bytes listed by their keys: ${listed} times`);
    expect(listed).toBe(0);
    await channel.close();
  }, 180_000);

  // On Windows the link is a named pipe, which has told of room since it was made (`socketLink`).
  test.skipIf(process.platform === "win32")("the link waits for the other end's word, not for a timer", async () => {
    const lines = 8, line = "x".repeat(1_400_000), last = "é漢";
    const reader = `let s = ""; const d = new TextDecoder(); for await (const c of Bun.file(3).stream()) { s += d.decode(c, { stream: true }); if (s.endsWith("${last}\\n")) { const l = s.split("\\n"); console.log(JSON.stringify([l.length - 1, l.slice(0, -2).every((x) => x.length === ${line.length})])); process.exit(0); } }`;
    const child = Bun.spawn([process.execPath, "-e", reader], { stdio: ["ignore", "pipe", "inherit", "pipe"] });
    ends.push(() => child.kill());
    const link = fdLink(child.stdio[3] as unknown as number);
    // The link's own timers alone: what else runs in this process has timers of its own, short ones too.
    const real = globalThis.setTimeout, ofTheLink: unknown[] = [];
    globalThis.setTimeout = ((...a: Parameters<typeof setTimeout>) => {
      if (new Error().stack?.includes("plugin-host/link.ts")) ofTheLink.push(a[1]);
      return real(...a);
    }) as typeof setTimeout;
    try {
      for (let i = 0; i < lines; i++) link.write(`${line}\n`);
      link.write(`${last}\n`);
      expect(JSON.parse(await new Response(child.stdout).text())).toEqual([lines + 1, true]);
      expect(ofTheLink).toEqual([]);
    } finally { globalThis.setTimeout = real; }
  }, 60_000);

  test("a piece of a file leaves the plugin's worker as itself, without the file it is cut from", async () => {
    const size = 1024 * 1024, piece = 32 * 1024, file = new Uint8Array(size).fill(7);
    // What the worker's end of the link is given to send: a message copies the whole memory of each array in it.
    const handlers = new Map<string, RpcHandler>(), sent: { call: string; bytes: Uint8Array }[] = [];
    const peer: RpcPeer = {
      closed: false, notify() {}, onClose() {}, close() {},
      handle: (method, fn) => void handlers.set(method, fn),
      async request(_method, p) {
        const { call, args } = p as { call: string; args: unknown[] };
        for (const a of args) if (a instanceof Uint8Array) sent.push({ call, bytes: a });
        return { result: null };
      },
    };
    const pieces = async (_args: unknown, ctx: { api: { files: { writePiece(h: string, b: Uint8Array, at: number): Promise<unknown> } } }) => {
      for (let at = 0; at < size; at += piece) await ctx.api.files.writePiece("pw_1", file.subarray(at, at + piece), at);
      await ctx.api.files.writePiece("pw_1", file, 0);
    };
    new HostRuntime({ peer, computer: "Studio", load: () => ({ pieces, stream: () => file }) as unknown as HostModule });
    await handlers.get("pluginHost.start")!({ pluginId: ID, folder: "/", entry: "x.js", runtime: "bun", dataFolder: "/", process: "own" });
    for (const [callId, handler, more] of [["c1", "pieces", {}], ["c2", "stream", { streamId: "strm_1" }]] as const) {
      await handlers.get("pluginHost.invoke")!({ callId, pluginId: ID, handler, args: null, caller: USER, timeoutMs: 10_000, ...more });
    }
    const whole = sent.filter((m) => m.bytes === file); // one that is its own memory isn't copied
    const cut = sent.filter((m) => m.bytes !== file);
    expect([whole.length, cut.filter((m) => m.call === "files.writePiece").length, cut.filter((m) => m.call === "streams.write").length]).toEqual([1, size / piece, size / piece]);
    expect(cut.filter((m) => m.bytes.length !== piece || m.bytes.buffer.byteLength !== piece || m.bytes[0] !== 7)).toEqual([]);
  });
});
