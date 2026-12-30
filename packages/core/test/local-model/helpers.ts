import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeLocalEngineManifest } from "@waifucave/clover-provider-runtime";
import { LocalModelService, type LocalModelServiceOptions } from "../../src/local-model/service";
import { MOSS_LOCAL_MODEL, type LocalModelFacts } from "../../src/local-model/model";

const GIB = 1024 ** 3;

const cleanups: (() => unknown)[] = [];
export const cleanUpWith = (fn: () => unknown): void => { cleanups.push(fn); };
export async function cleanUp(): Promise<void> { for (const c of cleanups.splice(0).reverse()) await c(); }
export function temp(): string {
  const d = mkdtempSync(join(tmpdir(), "moss-local-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** What stands in for a file of the model, by its name: a few bytes, or `size` of them. */
export function madeUp(name: string, size = 64): Buffer {
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i += 32) createHash("sha256").update(`${name} ${i}`).digest().copy(out, i);
  return out;
}

/** The model with made-up files in place of its own, as its facts name them. */
export function madeUpModel(o: { id?: string; at?: string; weights?: Buffer; vision?: Buffer } = {}): LocalModelFacts & { vision: LocalModelFacts["weights"] } {
  const file = (name: string, body: Buffer) => ({ name, url: `${o.at ?? "https://files.example.com"}/${name}`, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
  return { ...MOSS_LOCAL_MODEL, ...(o.id === undefined ? {} : { id: o.id }), weights: file("small.gguf", o.weights ?? madeUp("small.gguf")), vision: file("eyes.gguf", o.vision ?? madeUp("eyes.gguf")) };
}

/** A folder as an app that carries the model has it (every release up to 1094), with stand-ins for the engine and the weights. */
export function stagedFolder(withModel = true): string {
  const dir = temp();
  mkdirSync(join(dir, "engine"));
  if (withModel) mkdirSync(join(dir, "model"));
  writeFileSync(join(dir, "engine", process.platform === "win32" ? "llama-server.exe" : "llama-server"), "");
  const model = madeUpModel();
  if (withModel) for (const f of [model.weights, model.vision]) writeFileSync(join(dir, "model", f.name), madeUp(f.name));
  writeLocalEngineManifest(dir, model);
  return dir;
}

export interface FakeLocal {
  service: LocalModelService;
  /** The engine's program, as the app has it. */
  program: string;
  /** The requests the engine got, parsed. */
  asked(): { messages: { role: string; content: unknown }[]; tools?: { function: { name: string; description: string } }[] }[];
  starts(): number;
  stops(): number;
  /** Exit events delivered to the host, after its process state has changed. */
  exits(): number;
  /** How many engines have ended, however they were ended (Windows gives a program no word before). */
  ended(): number;
  /** Starts and what was kept and brought back, in order. */
  orders(): string[];
}

export function fakeLocalModel(o: { home?: string; enabled?: () => boolean; totalGb?: number; idleMs?: number; promptTokens?: number; freeGb?: number; /** The most of a request, in characters, that fits its window. */ window?: number; /** It is loading as long as this file is there. */ loadsWhile?: string; /** How long it reads before it answers. */ slowMs?: number; /** It ends at once at its start, with this said. */ dies?: string; /** It ends without a word when it is asked. */ crashes?: true; /** What is started in its place. */ program?: string; /** The model isn't in the app: it is fetched into the home, by these. */ files?: LocalModelServiceOptions["files"] } = {}): FakeLocal {
  const log = join(temp(), "log");
  let exits = 0;
  const lines = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const dir = stagedFolder(o.files === undefined);
  const service = new LocalModelService({
    dir, model: madeUpModel(), ...(o.files === undefined ? {} : { files: o.files }), home: o.home ?? temp(), enabled: o.enabled ?? (() => true),
    engine: {
      ...(o.idleMs === undefined ? {} : { idleMs: o.idleMs }),
      memory: () => ({ totalBytes: (o.totalGb ?? 16) * GIB, freeBytes: (o.freeGb ?? 8) * GIB }),
      launch: (args: string[], env: Record<string, string>) => spawn(o.program ?? process.execPath, [...(o.program === undefined ? [join(import.meta.dir, "fake-llama-server.mjs")] : []), ...args],
        { env: { ...env, FAKE_LOG: log, FAKE_TOKENS: String(o.promptTokens ?? 900), ...(o.window === undefined ? {} : { FAKE_WINDOW: String(o.window) }), ...(o.loadsWhile === undefined ? {} : { FAKE_LOADS: o.loadsWhile }), ...(o.slowMs === undefined ? {} : { FAKE_SLOW: String(o.slowMs) }), ...(o.dies === undefined ? {} : { FAKE_DIES: o.dies }), ...(o.crashes === undefined ? {} : { FAKE_CRASH: "1" }) }, stdio: ["ignore", "ignore", "pipe"] }).once("exit", () => { exits++; }),
    },
  });
  cleanups.push(() => service.close());
  return {
    service, program: join(dir, "engine", process.platform === "win32" ? "llama-server.exe" : "llama-server"),
    asked: () => lines().filter((l) => l.startsWith("ask ")).map((l) => JSON.parse(l.slice(4))),
    starts: () => lines().filter((l) => l.startsWith("start ")).length,
    exits: () => exits,
    ended: () => lines().filter((l) => l.startsWith("start ")).filter((l) => { try { process.kill(Number(l.split(" ")[1]), 0); return false; } catch { return true; } }).length,
    orders: () => lines().filter((l) => /^(start|save|restore)/.test(l)).map((l) => l.replace(/^start .*/, "start")),
    stops: () => lines().filter((l) => l === "stop").length,
  };
}

export interface FileServer {
  /** As the engine's own fetch: `https://files.example.com/<name>` is this server. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** Each request, as `<name>` or `<name> from <byte>`. */
  asked: string[];
  /** Bytes sent of each file, all answers together. */
  sent(name: string): number;
  /** The next answer ends after this many bytes of it. */
  breakAfter(bytes: number): void;
  /** What a file's name gives from now on. */
  put(name: string, body: Buffer): void;
  /** Answers with the whole file whatever part is asked for; or with a status and nothing. */
  whole: boolean;
  status: number | undefined;
  /** Waits this long before each piece of 16 KB. */
  slowMs: number;
}

/** A server on this computer that holds the model's files, as a release's server does: a part of one on request. */
export async function fileServer(files: Record<string, Buffer>): Promise<FileServer> {
  const held = new Map(Object.entries(files)), sent = new Map<string, number>();
  let breakAt: number | undefined;
  const server = createServer(async (req, res) => {
    const name = req.url!.slice(1), body = held.get(name);
    const from = me.whole ? 0 : Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    me.asked.push(from > 0 ? `${name} from ${from}` : name);
    if (me.status !== undefined || body === undefined) { res.statusCode = me.status ?? 404; return void res.end(); }
    if (from > 0) res.setHeader("content-range", `bytes ${from}-${body.length - 1}/${body.length}`);
    res.writeHead(from > 0 ? 206 : 200, { "content-length": body.length - from });
    const stop = breakAt;
    breakAt = undefined;
    for (let at = from; at < body.length; at += 16_384) {
      if (me.slowMs > 0) await Bun.sleep(me.slowMs);
      if (res.destroyed) return;
      const end = Math.min(at + 16_384, body.length, from + (stop ?? Infinity));
      await new Promise<void>((next) => res.write(body.subarray(at, end), () => next()));
      sent.set(name, (sent.get(name) ?? 0) + end - at);
      if (stop !== undefined && end === from + stop) { await Bun.sleep(20); return void res.destroy(); }
    }
    res.end();
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", () => up()));
  cleanups.push(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const { port } = server.address() as { port: number };
  const me: FileServer = {
    asked: [], whole: false, status: undefined, slowMs: 0,
    fetch: (url, init) => fetch(url.replace("https://files.example.com", `http://127.0.0.1:${port}`), init),
    sent: (name) => sent.get(name) ?? 0,
    breakAfter: (bytes) => { breakAt = bytes; },
    put: (name, body) => { held.set(name, body); },
  };
  return me;
}

/** Waits until `what` holds, at most `ms`. */
export async function until(what: () => unknown, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end && !(await what());) await Bun.sleep(5);
}
