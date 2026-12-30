// A plugin's own spawned programs (`host.outside.spawns`, `api.outside.spawn`): a program the ENGINE starts as the person,
// outside the plugin sandbox, exactly as `outside.run` and `outside.serve` start one, and keeps running, whose standard output
// and standard input the plugin's host half gets as byte streams with back-pressure. No port, no token, no network grant: the
// bytes ride the engine's own streams (`streams/hub.ts`, an engine offer named `outside/<attachment>/out` and `/in`).
//
// * Declared: only a spawn its manifest lists runs, by its name and the program named there (resolved as a server's is).
// * No ready wait: `spawn` answers once the process exists; a launch that fails (not found, not executable) is refused with why.
// * stdout: the program's bytes in order, in pieces of at most one stream piece. The engine reads the pipe only while the host
//   half has it attached and only as fast as the hub takes bytes (a write resolves when its bytes fit), so a slow reader pauses
//   the program's own writes once the OS pipe fills. When the run ends, stdout ENDS after its last byte, and the end carries
//   `{ code, signal }` as its detail.
// * stdin: each piece goes to the program's input in order, and the hub is told it was consumed only once the child's pipe took
//   it, so a program that doesn't read slows the writer. Closing it ends the program's input; an exit after that counts as
//   asked (no restart, and the next `spawn` starts it again). While nothing is attached the input stays open.
// * stderr is never handed out: it goes to the ring of its last lines, which is written to the log only when the program ends
//   without being asked.
// * One attachment per running spawn: `spawn` of a running name attaches anew and aborts the earlier attachment's streams, with
//   why (bytes it had not read are lost); `restart: true` stops the run first and starts afresh. `spawn` of a name that is
//   restarting waits for that start. After a give-up, it starts the program again.
// * Stopped by `stop`, when its plugin stops, is turned off, removed or its folder changes, and when the engine stops. Only the
//   process the engine started is signalled (SIGTERM, then SIGKILL after a grace), never anything by name. A host half going
//   (a reload, a restart) ends its streams, not the program: the program keeps running, and the new host half attaches.
// * An exit nobody asked for ends stdout, makes stdin refuse with why, and starts it again after a delay that grows; the engine
//   gives up after too many in a window (`registry/restarts.ts`). One log line each for a start, a stop, a restart and a give-up.
//
// It runs the same on every OS: nothing is fenced, the program runs as the person.
import type { HostProcess } from "@waifucave/moss-protocol";
import { STREAM_CHUNK_MAX } from "@waifucave/moss-plugin-sdk";
import { randomBytes } from "node:crypto";
import { chmodSync, statSync } from "node:fs";
import { sep } from "node:path";
import { ContractError, type Unsubscribe } from "../../contracts/common";
import { RUNNING_STATES, type PluginRecord, type PluginRegistry } from "../../contracts/plugin-registry";
import { RestartTracker, type RestartRules } from "../../registry/restarts";
import { ENGINE, type StreamEvent, type StreamHub } from "../../streams/hub";
import { programStart } from "../../agents/program-path";
import { userEnv } from "./outside";
import { endChild, readInto, restartRulesOf, Ring, SERVER_STOP_GRACE_MS, spawnChild, type ChildInput, type ServerChild } from "./outside-process";

/** The names the engine offers a spawn's two streams under: `outside/<attachment>/out` and `outside/<attachment>/in`. */
export const OUTSIDE_STREAM_PREFIX = "outside/";

/** A process started for a spawn: a server's child with an input to write to. */
export type SpawnChild = ServerChild & { readonly stdin: ChildInput };

/** What a spawn touches of the computer: starting a process. Tests give their own. */
export interface SpawnWorld {
  spawn(argv: readonly string[], o: { cwd: string; env: Record<string, string> }): SpawnChild;
}

export const realSpawnWorld: SpawnWorld = {
  spawn: (argv, o) => spawnChild(argv, { ...o, stdin: "pipe" }) as SpawnChild,
};

export interface PluginSpawnsOptions {
  /** The engine's streams: this offers `outside/` on it. */
  hub: StreamHub;
  /** Where a program runs: the user's home. */
  userHome: string;
  registry: Pick<PluginRegistry, "get" | "watch">;
  /** The spawns a plugin's manifest lists (`host.outside.spawns`). */
  declared(pluginId: string): readonly { name: string; program: string }[];
  /** Where a program named there is, checked as `outside.run` checks one (throws a `ContractError` saying why not). */
  resolve(pluginId: string, record: PluginRecord, program: string): { at: string; downloadDir?: string; cwd?: string } | Promise<{ at: string; downloadDir?: string; cwd?: string }>;
  log?: (line: string) => void;
  world?: SpawnWorld;
  restart?: Partial<RestartRules>;
  stopGraceMs?: number;
  /** How long its output has to be read out after the program ended (a grandchild may hold the pipe open): default 500 ms. */
  drainMs?: number;
}

/** What `spawn` answers (the runtime opens the two streams and hands the plugin Web streams): the manifest's name for it and the
 *  names of its output and input streams. */
export interface SpawnAnswer {
  name: string;
  out: string;
  in: string;
}

/** One process of a spawn, from its start to its end. */
interface Run {
  child: SpawnChild;
  /** Reads stdout only when an attachment asks. */
  stdout: StdoutSource;
  ring: Ring;
  /** Its stderr was read to the end. */
  errDone: Promise<void>;
  /** The program's input was closed: its exit is one that was asked for. */
  inputClosed: boolean;
  /** Set once it ended. */
  exit?: { code: number | null; signal: string | null };
  ended: Promise<{ code: number | null; signal: string | null }>;
  /** The one read in flight asks to be told when the program ends (its drain grace starts then): one slot per run, set while a read
   *  waits and cleared when it settles, so a run holds O(1) however many reads it has had. */
  onExit?: () => void;
}

/** One host half's hold on a spawn's input and output: its two streams. Each `spawn` call makes one. */
interface Attachment {
  id: string;
  spawn: Spawn;
  run: Run;
  who: { pluginId: string; process: HostProcess };
  out?: string;
  in?: string;
  /** Why it was aborted: nothing opens or writes after. */
  over?: string;
  /** The input's writes, in order. */
  writes: Promise<void>;
  /** The output's stream has ended (or its writer is gone). */
  outDone: boolean;
}

interface Spawn {
  pluginId: string;
  name: string;
  /** The program as the manifest names it, and the tree it was started from. */
  program: string;
  treeHash: string | undefined;
  /** Where the program is, and what is started for it with its arguments (`programStart`). */
  at: string;
  argv: string[];
  /** Where it runs when not in the user's home: a staged program's own folder. */
  cwd?: string;
  env: Record<string, string>;
  wanted: boolean;
  run?: Run;
  attachment?: Attachment;
  restart?: ReturnType<typeof setTimeout>;
  restarts: RestartTracker;
  /** `spawn` calls waiting for a restart to start. */
  waiters: { resolve(): void; reject(err: unknown): void }[];
}

const keyOf = (pluginId: string, name: string) => `${pluginId}\u0000${name}`;
/** After the program ended, its output has this long to be read out: a program that left a grandchild holding the pipe is not waited for. */
export const OUTPUT_DRAIN_MS = 500;
const startable = (r: PluginRecord): boolean => r.enabled && RUNNING_STATES.has(r.state);

/** The program's output, read only when asked: one read in flight at most, shared by whoever asks while it is, so an attachment
 *  that is aborted mid-read hands the bytes to the next one asking rather than racing it for the next. */
class StdoutSource {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #reading: Promise<Uint8Array | null> | undefined;

  constructor(stream: ReadableStream<Uint8Array> | null) {
    this.#reader = stream?.getReader();
  }

  /** The reader lets go of the pipe. */
  release(): void {
    void this.#reader?.cancel().catch(() => undefined);
  }

  /** The next bytes the program wrote, or null at its end. */
  take(): Promise<Uint8Array | null> {
    if (this.#reader === undefined) return Promise.resolve(null);
    this.#reading ??= this.#reader.read().then((r) => (r.done ? null : r.value), () => null).finally(() => { this.#reading = undefined; });
    return this.#reading;
  }
}

/** The engine's spawns, for every plugin. */
export class PluginSpawns {
  readonly #o: PluginSpawnsOptions;
  readonly #world: SpawnWorld;
  readonly #log: (line: string) => void;
  readonly #spawns = new Map<string, Spawn>();
  readonly #attachments = new Map<string, Attachment>();
  /** `spawn` calls of one name run one after the other. */
  readonly #queue = new Map<string, Promise<unknown>>();
  readonly #off: () => void;
  readonly #unoffer: Unsubscribe;
  #closed = false;

  constructor(o: PluginSpawnsOptions) {
    this.#o = o;
    this.#world = o.world ?? realSpawnWorld;
    this.#log = o.log ?? (() => {});
    this.#off = o.registry.watch((c) => {
      if (c.type === "removed") return this.stopPlugin(c.id, "its plugin was removed");
      if (c.type !== "plugin") return;
      const r = o.registry.get(c.id);
      if (r === undefined) return this.stopPlugin(c.id, "its plugin is gone");
      if (!startable(r)) return this.stopPlugin(c.id, `its plugin is ${r.enabled ? r.state : "off"}`);
      for (const s of [...this.#spawns.values()]) if (s.pluginId === c.id && s.treeHash !== r.treeHash) this.stop(c.id, s.name, "its plugin's folder changed");
    });
    this.#unoffer = o.hub.offer({
      prefix: OUTSIDE_STREAM_PREFIX,
      allows: (who, rest) => this.#attachmentFor(who, rest) !== undefined,
      from: (who, rest, listener) => this.#openOut(who, rest, listener),
      into: (who, rest, listener) => this.#openIn(who, rest, listener),
    });
  }

  /** Whether `pluginId` has a spawn running or restarting under `name`. */
  has(pluginId: string, name: string): boolean {
    return this.#spawns.has(keyOf(pluginId, name));
  }

  /** The pid of a running spawn (tests and the log). */
  pidOf(pluginId: string, name: string): number | undefined {
    return this.#spawns.get(keyOf(pluginId, name))?.run?.child.pid;
  }

  /** Tests only: a spawn's current run, to count what it holds (its `ended` promise and its one exit slot). */
  runForTest(pluginId: string, name: string): { ended: Promise<unknown>; onExit: (() => void) | undefined } | undefined {
    const run = this.#spawns.get(keyOf(pluginId, name))?.run;
    return run === undefined ? undefined : { ended: run.ended, get onExit() { return run.onExit; } };
  }

  /** The programs (as the manifest names them) of the running ones of `pluginId`, whose download folder must not be removed. */
  programsOf(pluginId: string): string[] {
    return [...this.#spawns.values()].filter((s) => s.pluginId === pluginId && s.run !== undefined).map((s) => s.program);
  }

  /** The pids of the running spawns of `pluginId` and of its children (a removal waits for them to end). */
  pidsOf(pluginId: string): number[] {
    const out: number[] = [];
    for (const s of this.#spawns.values()) {
      if ((s.pluginId === pluginId || s.pluginId.startsWith(`${pluginId}/`)) && s.run !== undefined) out.push(s.run.child.pid);
    }
    return out;
  }

  /** `outside.spawn`: starts the declared program, or attaches to the one running under its name. The caller is the host half
   *  (`process`) of the plugin; only that half may open the two streams it is answered with. */
  spawn(ctx: { pluginId: string; process: HostProcess; record: PluginRecord | undefined }, program: unknown, args: unknown, opts: unknown): Promise<SpawnAnswer> {
    if (this.#closed) return Promise.reject(new ContractError("refused", "MOSS is stopping, so no program starts"));
    if (typeof program !== "string" || program === "") return Promise.reject(new ContractError("invalid", "outside.spawn takes the program's name as its manifest names it"));
    const argv = args === undefined || args === null ? [] : args;
    if (!Array.isArray(argv) || argv.some((a) => typeof a !== "string")) return Promise.reject(new ContractError("invalid", "outside.spawn's arguments are a list of strings"));
    const o = (opts ?? {}) as { env?: unknown; name?: unknown; restart?: unknown };
    if (o.name !== undefined && (typeof o.name !== "string" || o.name === "")) return Promise.reject(new ContractError("invalid", "outside.spawn's name is a spawn's name in its manifest"));
    const env = o.env === undefined ? {} : o.env;
    if (typeof env !== "object" || env === null || Array.isArray(env) || Object.values(env).some((v) => typeof v !== "string")) return Promise.reject(new ContractError("invalid", "outside.spawn's env maps names to strings"));
    if (o.restart !== undefined && typeof o.restart !== "boolean") return Promise.reject(new ContractError("invalid", "outside.spawn's restart is true or false"));
    const r = ctx.record ?? this.#o.registry.get(ctx.pluginId);
    if (r === undefined) return Promise.reject(new ContractError("not_found", `${ctx.pluginId} isn't installed`));
    // Declared: by its name, or the first spawn listed with this program.
    const declared = this.#o.declared(ctx.pluginId);
    const entry = typeof o.name === "string" ? declared.find((s) => s.name === o.name) : declared.find((s) => s.program === program);
    if (entry === undefined || entry.program !== program) {
      return Promise.reject(new ContractError("refused", `${typeof o.name === "string" ? `the spawn ${o.name} running ${program}` : program} isn't a spawn ${ctx.pluginId}'s manifest lists (host.outside.spawns), so it doesn't start`));
    }
    const key = keyOf(ctx.pluginId, entry.name);
    const run = (this.#queue.get(key) ?? Promise.resolve()).then(() => this.#spawn({ pluginId: ctx.pluginId, process: ctx.process }, r, entry.name, program, argv as string[], env as Record<string, string>, o.restart === true));
    const settled = run.then(() => undefined, () => undefined);
    this.#queue.set(key, settled);
    void settled.then(() => { if (this.#queue.get(key) === settled) this.#queue.delete(key); });
    return run;
  }

  async #spawn(who: { pluginId: string; process: HostProcess }, r: PluginRecord, name: string, program: string, args: string[], env: Record<string, string>, fresh: boolean): Promise<SpawnAnswer> {
    let now = this.#startableNow(who.pluginId, name);
    const key = keyOf(who.pluginId, name);
    let s = this.#spawns.get(key);
    // Every wait below can outlast the engine or the plugin: what lets a program start is checked again after each.
    if (s !== undefined && fresh) {
      await this.#halt(s, "restart: true stopped it to start it afresh");
      now = this.#startableNow(who.pluginId, name);
      s = undefined;
    }
    if (s !== undefined && (!s.wanted || s.restarts.gaveUp)) {
      await this.#halt(s, "it is started afresh");
      now = this.#startableNow(who.pluginId, name);
      s = undefined;
    }
    if (s === undefined) {
      const resolved = await this.#o.resolve(who.pluginId, r, program);
      // A download's files are placed without the execute bit: its declared program gets it (its size and time stay).
      if (resolved.downloadDir !== undefined) {
        const mode = statSync(resolved.at).mode;
        if ((mode & 0o100) === 0) chmodSync(resolved.at, (mode & 0o777) | 0o500);
      }
      const start = await programStart(resolved.at, { ...userEnv(), ...env });
      now = this.#startableNow(who.pluginId, name);
      const values: Record<string, string> = resolved.downloadDir !== undefined ? { downloadDir: resolved.downloadDir } : {};
      s = {
        pluginId: who.pluginId, name, program, treeHash: now.treeHash,
        ...(resolved.cwd !== undefined ? { cwd: resolved.cwd } : {}),
        at: resolved.at, argv: [...start, ...args.map((a) => fill(a, values))],
        env: { ...userEnv(), ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v, values)])) },
        wanted: true, restarts: new RestartTracker(), waiters: [],
      };
      this.#spawns.set(key, s);
      try {
        this.#launch(s, false);
      } catch (err) {
        this.#spawns.delete(key);
        s.wanted = false;
        throw new ContractError("failed", `${name} didn't start: ${(err as Error).message}`);
      }
    } else if (s.run === undefined) {
      // It is restarting: this waits for that start.
      await new Promise<void>((resolve, reject) => s!.waiters.push({ resolve, reject }));
      this.#startableNow(who.pluginId, name);
    }
    if (this.#spawns.get(key) !== s || s.run === undefined) throw new ContractError("failed", `${name} was stopped while it started`);
    return this.#attach(s, who);
  }

  /** The plugin's record now, when the engine is running and the plugin is on and running; else throws why no program starts. */
  #startableNow(pluginId: string, name: string): PluginRecord {
    if (this.#closed) throw new ContractError("refused", "MOSS is stopping, so no program starts");
    const now = this.#o.registry.get(pluginId);
    if (now === undefined || !startable(now)) throw new ContractError("refused", `${pluginId} is ${now === undefined ? "gone" : now.enabled ? now.state : "off"}, so ${name} doesn't start`);
    return now;
  }

  /** The host half takes the run's input and output: the earlier attachment's streams are aborted. */
  #attach(s: Spawn, who: { pluginId: string; process: HostProcess }): SpawnAnswer {
    if (s.attachment !== undefined) this.#abort(s.attachment, `a newer outside.spawn of ${s.name} took its input and output`);
    const a: Attachment = { id: randomBytes(12).toString("hex"), spawn: s, run: s.run!, who: { pluginId: who.pluginId, process: who.process }, writes: Promise.resolve(), outDone: false };
    s.attachment = a;
    this.#attachments.set(a.id, a);
    return { name: s.name, out: `${OUTSIDE_STREAM_PREFIX}${a.id}/out`, in: `${OUTSIDE_STREAM_PREFIX}${a.id}/in` };
  }

  /** Stops a plugin's spawn `name`, if it runs. Nothing restarts it until the next `spawn`. Whether there was one. */
  stop(pluginId: string, name: string, why: string): boolean {
    const s = this.#spawns.get(keyOf(pluginId, name));
    if (s === undefined) return false;
    void this.#halt(s, why);
    return true;
  }

  /** Stops every spawn whose program is inside one of `folders` (real paths), as `PluginServers.stopUnder`. */
  stopUnder(folders: readonly string[], why: string): { names: string[]; exited: Promise<unknown> } {
    const names: string[] = [];
    const exits: Promise<unknown>[] = [];
    for (const s of [...this.#spawns.values()]) {
      const at = s.at;
      if (!folders.some((f) => at.startsWith(f + sep))) continue;
      names.push(`${s.pluginId}/${s.name}`);
      exits.push(this.#halt(s, why));
    }
    return { names, exited: Promise.all(exits) };
  }

  /** Stops every spawn of `pluginId` (and of its children). */
  stopPlugin(pluginId: string, why: string): void {
    for (const s of [...this.#spawns.values()]) if (s.pluginId === pluginId || s.pluginId.startsWith(`${pluginId}/`)) this.stop(s.pluginId, s.name, why);
  }

  /** The engine is stopping: every spawn is stopped, its streams aborted, and none starts again. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#off();
    for (const s of [...this.#spawns.values()]) this.stop(s.pluginId, s.name, "MOSS is stopping");
    this.#unoffer();
  }

  /** Stopped for good: its attachment aborted with why, its process ended. Resolves once the process is gone (or its grace is). */
  async #halt(s: Spawn, why: string): Promise<void> {
    if (this.#spawns.get(keyOf(s.pluginId, s.name)) === s) this.#spawns.delete(keyOf(s.pluginId, s.name));
    s.wanted = false;
    if (s.restart !== undefined) clearTimeout(s.restart);
    s.restart = undefined;
    if (s.attachment !== undefined) this.#abort(s.attachment, why);
    for (const w of s.waiters.splice(0)) w.reject(new ContractError("failed", `${s.name} was stopped while it started`));
    const run = s.run;
    s.run = undefined;
    if (run === undefined) return;
    this.#log(`[plugins] ${s.pluginId}: spawn ${s.name} stopped (pid ${run.child.pid}): ${why}`);
    void endChild(run.child, this.#o.stopGraceMs ?? SERVER_STOP_GRACE_MS);
    const limit = new Promise<void>((resolve) => { const t = setTimeout(resolve, (this.#o.stopGraceMs ?? SERVER_STOP_GRACE_MS) + 1_000); (t as { unref?: () => void }).unref?.(); });
    await Promise.race([run.ended.then(() => undefined), limit]);
  }

  /** An attachment's streams end with why, from the engine's side, and it is forgotten. */
  #abort(a: Attachment, why: string): void {
    if (a.over !== undefined) return;
    a.over = why;
    this.#attachments.delete(a.id);
    if (a.spawn.attachment === a) a.spawn.attachment = undefined;
    for (const id of [a.out, a.in]) {
      if (id === undefined) continue;
      try { this.#o.hub.cancel(id, ENGINE, why); } catch { /* it already ended */ }
    }
  }

  /** The attachment `rest` (`<id>/out` or `<id>/in`) names, when `who` is the host half that made it. */
  #attachmentFor(who: { pluginId: string; side: HostProcess | "ui" }, rest: string): Attachment | undefined {
    const [id, dir, more] = rest.split("/");
    if (id === undefined || more !== undefined || (dir !== "out" && dir !== "in")) return undefined;
    const a = this.#attachments.get(id);
    if (a === undefined || a.over !== undefined || a.who.pluginId !== who.pluginId || a.who.process !== who.side) return undefined;
    return a;
  }

  #openOut(who: { pluginId: string; side: HostProcess | "ui" }, rest: string, listener: (event: StreamEvent) => void): Unsubscribe {
    const a = this.#attachmentFor(who, rest);
    if (a === undefined || !rest.endsWith("/out")) throw new ContractError("refused", `the stream "${OUTSIDE_STREAM_PREFIX}${rest}" isn't open to this caller`);
    if (a.out !== undefined) throw new ContractError("conflict", "this program's output is already open");
    const s = this.#o.hub.openFromEngine({ ...who, listener }, `${OUTSIDE_STREAM_PREFIX}${rest}`);
    a.out = s.id;
    void this.#pump(a, s.id);
    return () => {
      s.stop();
      a.outDone = true;
    };
  }

  #openIn(who: { pluginId: string; side: HostProcess | "ui" }, rest: string, listener: (event: StreamEvent) => void): Unsubscribe {
    const a = this.#attachmentFor(who, rest);
    if (a === undefined || !rest.endsWith("/in")) throw new ContractError("refused", `the stream "${OUTSIDE_STREAM_PREFIX}${rest}" isn't open to this caller`);
    if (a.in !== undefined) throw new ContractError("conflict", "this program's input is already open");
    const s = this.#o.hub.openIntoEngine({ ...who, listener }, `${OUTSIDE_STREAM_PREFIX}${rest}`, (e) => this.#input(a, e));
    a.in = s.id;
    return s.stop;
  }

  /** What the host half wrote to the program's input: each piece in order, acknowledged only once the child's pipe took it. */
  #input(a: Attachment, e: StreamEvent): void {
    const { run } = a;
    if (e.type === "chunk") {
      const { id, data } = e;
      a.writes = a.writes.then(async () => {
        if (a.over === undefined && run.exit === undefined) {
          try { await run.child.stdin.write(data); } catch { /* the program's input is gone: its exit says so */ }
        }
        try { this.#o.hub.ack(id, ENGINE, data.length); } catch { /* the stream is over */ }
      });
    } else if (e.type === "end") {
      // Its input closes after every piece before it; an exit after that is one that was asked for.
      a.writes = a.writes.then(() => {
        if (a.over !== undefined || run.exit !== undefined) return;
        run.inputClosed = true;
        run.child.stdin.end();
      });
    }
    // `aborted`: the host half went (a reload) or cancelled; the program's input stays open for the next attachment.
  }

  /** The program's output into the stream, piece by piece, each write awaited (the hub's back-pressure); at its end, the end with
   *  how it ended. */
  async #pump(a: Attachment, id: string): Promise<void> {
    const { run } = a;
    try {
      for (;;) {
        // The program's output ends when its pipe does; or, once it has ended, a grace after (a grandchild may still hold the pipe).
        const bytes = await this.#read(run);
        if (a.over !== undefined || a.out !== id) return;
        if (bytes === null) break;
        for (let at = 0; at < bytes.length; at += STREAM_CHUNK_MAX) {
          if (a.over !== undefined) return;
          await this.#o.hub.write(id, ENGINE, bytes.subarray(at, at + STREAM_CHUNK_MAX));
        }
      }
      // The output is at its end: the program has ended, or closed its output (then this waits for its end).
      const exit = await run.ended;
      if (a.over !== undefined) return;
      run.stdout.release();
      this.#o.hub.end(id, ENGINE, { code: exit.code, signal: exit.signal });
    } catch {
      // The stream ended under the writer (its host half went, or this attachment was aborted): nothing more to write.
    } finally {
      a.outDone = true;
      if (run.exit !== undefined) this.#forget(a);
    }
  }

  /** The program's next bytes, or null at the end of its output. While it runs, a read waits as long as the program does; once it
   *  has ended, a read waits only the grace for more (a grandchild that still holds the pipe is not waited for). */
  #read(run: Run): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let over = false;
      const finish = (v: Uint8Array | null) => {
        if (over) return;
        over = true;
        if (timer !== undefined) clearTimeout(timer);
        if (run.onExit === startGrace) run.onExit = undefined;
        resolve(v);
      };
      const startGrace = () => {
        if (over || timer !== undefined) return;
        timer = setTimeout(() => finish(null), this.#o.drainMs ?? OUTPUT_DRAIN_MS);
        (timer as { unref?: () => void }).unref?.();
      };
      void run.stdout.take().then(finish);
      if (run.exit !== undefined) startGrace();
      else run.onExit = startGrace;
    });
  }

  /** An attachment of a run that ended, whose output is over: forgotten. */
  #forget(a: Attachment): void {
    this.#attachments.delete(a.id);
    if (a.spawn.attachment === a) a.spawn.attachment = undefined;
  }

  /** Starts the process. Throws when it can't be started. */
  #launch(s: Spawn, again: boolean): void {
    const child = this.#world.spawn(s.argv, { cwd: s.cwd ?? this.#o.userHome, env: s.env });
    const ring = new Ring();
    let finish!: (x: { code: number | null; signal: string | null }) => void;
    const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => { finish = resolve; });
    const run: Run = {
      child, stdout: new StdoutSource(child.stdout), ring, errDone: readInto(ring, child.stderr), inputClosed: false, ended,
    };
    s.run = run;
    s.restarts.started(Date.now());
    this.#log(`[plugins] ${s.pluginId}: spawn ${s.name} ${again ? "started again" : "started"} (pid ${child.pid})`);
    void child.exited.then((code) => {
      run.exit = { code, signal: code === null ? (child.exitSignal?.() ?? null) : null };
      finish(run.exit);
      run.onExit?.();
      this.#exited(s, run);
    }, () => {
      run.exit = { code: null, signal: null };
      finish(run.exit);
      run.onExit?.();
      this.#exited(s, run);
    });
    for (const w of s.waiters.splice(0)) w.resolve();
  }

  /** The process ended. */
  #exited(s: Spawn, run: Run): void {
    const a = s.attachment;
    if (a !== undefined && a.run === run) {
      // Its input refuses with why; its output ends by itself, after the last byte (the pump).
      if (a.in !== undefined) try { this.#o.hub.cancel(a.in, ENGINE, `the program ended (${exitText(run.exit!)})`); } catch { /* it already ended */ }
      if (a.out === undefined || a.outDone) this.#forget(a);
    }
    if (s.run !== run) return; // stopped, or replaced
    s.run = undefined;
    if (!s.wanted || this.#closed || this.#spawns.get(keyOf(s.pluginId, s.name)) !== s) return;
    if (run.inputClosed) {
      // Its input was closed: this end was asked for. It is forgotten; the next `spawn` starts it again.
      this.#spawns.delete(keyOf(s.pluginId, s.name));
      s.wanted = false;
      this.#log(`[plugins] ${s.pluginId}: spawn ${s.name} ended after its input was closed (pid ${run.child.pid}, ${exitText(run.exit!)})`);
      return;
    }
    const why = `it exited (pid ${run.child.pid}, ${exitText(run.exit!)})`;
    // Its last lines are what it wrote up to its end: the log waits for its stderr to be read out (a grandchild holding the pipe open is not waited for).
    let settle!: () => void;
    const drained = new Promise<void>((resolve) => { settle = resolve; });
    const wait = setTimeout(() => settle(), 500);
    (wait as { unref?: () => void }).unref?.();
    void run.errDone.then(() => settle());
    void drained.then(() => {
      clearTimeout(wait);
      this.#log(`[plugins] ${s.pluginId}: spawn ${s.name}: ${why}${run.ring.lines.length > 0 ? `; its last lines:\n  ${run.ring.lines.join("\n  ")}` : ""}`);
    });
    this.#again(s, why);
  }

  /** Started again after a delay, or given up on. */
  #again(s: Spawn, why: string): void {
    if (!s.wanted || this.#closed || this.#spawns.get(keyOf(s.pluginId, s.name)) !== s) return;
    const rules = restartRulesOf(this.#o.restart);
    const next = s.restarts.ended(Date.now(), rules);
    if (next.giveUp) {
      this.#log(`[plugins] ${s.pluginId}: spawn ${s.name} gave up: it stopped ${next.ends} times in ${Math.round(rules.crashWindowMs / 1000)} s (last: ${why}); its plugin's next outside.spawn starts it again`);
      this.#spawns.delete(keyOf(s.pluginId, s.name));
      s.wanted = false;
      if (s.attachment !== undefined) this.#abort(s.attachment, `it gave up: ${why}`);
      for (const w of s.waiters.splice(0)) w.reject(new ContractError("failed", `${s.name} keeps ending, so it gave up (${why})`));
      return;
    }
    this.#log(`[plugins] ${s.pluginId}: spawn ${s.name} restarting in ${next.delayMs} ms: ${why}`);
    const t = setTimeout(() => {
      s.restart = undefined;
      if (!s.wanted || this.#closed || this.#spawns.get(keyOf(s.pluginId, s.name)) !== s) return;
      try {
        this.#launch(s, true);
      } catch (err) {
        // Counted as one more end.
        this.#again(s, `it didn't start: ${(err as Error).message}`);
      }
    }, next.delayMs);
    (t as { unref?: () => void }).unref?.();
    s.restart = t;
  }
}

/** Puts the engine's values into a spawn's arg or env value: only `${downloadDir}`, for a program in a download. */
function fill(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\$\{downloadDir\}/g, (all) => values.downloadDir ?? all);
}

const exitText = (x: { code: number | null; signal: string | null }): string => (x.code === null ? `signal ${x.signal ?? "unknown"}` : `code ${x.code}`);
