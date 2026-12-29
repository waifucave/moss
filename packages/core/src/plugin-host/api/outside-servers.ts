// A plugin's own servers (`host.outside.servers`, `api.outside.serve`): long-running programs the ENGINE starts as the
// person, outside the plugin sandbox, exactly as `outside.run` starts a program (`outside.ts`), and keeps running, so a
// plugin's panel can frame the pages they serve on this computer (`http://127.0.0.1:<port>/`).
//
// * Declared: only a server its manifest lists runs, by its name and the program named there (a name on the PATH, an
//   absolute path, a file of one of its own downloads, or a file the build staged (`staged:<path>`, a bundled plugin's own;
//   it runs with its program's folder as its working directory), checked as `outside.run` checks one).
// * Its args and env: `${port}` (a free loopback port the engine picks), `${host}` (`127.0.0.1`), `${tokenFile}` (a file
//   in the plugin's own data folder holding a fresh random token, mode 0600) and `${downloadDir}` (for a program in a
//   download, that download's folder). The args or env must name `${tokenFile}`; requiring the token on every request is
//   the program's own business.
// * Ready: when `readyLine` shows on its output (stdout or stderr), or without one when its port takes a connection,
//   within the time limit. Then its port must answer on 127.0.0.1 and on no other address of this computer; one that
//   answers elsewhere is stopped and refused. It answers `{ url, token }`.
// * One per name per plugin: a second `serve` of a running name answers the running one.
// * Stopped by `stop`, when its plugin stops, is turned off, removed or its folder changes, and when the engine stops.
//   Only the process the engine started is signalled (SIGTERM, then SIGKILL after a grace), never anything by name.
// * An exit nobody asked for starts it again on the same port with the same token, after a delay that grows, and the
//   engine gives up after too many in a window (`registry/restarts.ts`, the helper's rule). Each restart reaches the
//   plugin's components as `OUTSIDE_SERVER_RESTARTED_EVENT`, so a panel can say so.
// * Its output is kept only as a ring of its last lines, written to the log when it ends without being asked or never
//   became ready. One log line each for a start, a stop, a restart and a give-up.
//
// It runs the same on every OS: nothing is fenced, the program runs as the person.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join, sep } from "node:path";
import { OUTSIDE_SERVE_READY_MS, OUTSIDE_SERVER_RESTARTED_EVENT } from "@waifucave/moss-plugin-sdk/api-calls";
import { ContractError } from "../../contracts/common";
import { RUNNING_STATES, type PluginRecord, type PluginRegistry } from "../../contracts/plugin-registry";
import type { PluginDownloads } from "../../plugin-downloads";
import { RestartTracker, type RestartRules } from "../../registry/restarts";
import { pluginPath } from "../paths";
import { programStart } from "../../agents/program-path";
import { envValue, outsideOf, resolveOutsideProgramAsync, stagedCheckText, userEnv, type StagedPrograms } from "./outside";
import { endChild, readInto, restartRulesOf, Ring, SERVER_RING_LINES, SERVER_STOP_GRACE_MS, spawnChild, type ServerChild } from "./outside-process";

// What a server and a spawn share (starting, ending, the ring, the restart rules) is `outside-process.ts`; these are what this file has always exported.
export { SERVER_RING_LINES, SERVER_STOP_GRACE_MS };
export type { ServerChild };

/** The loopback address a server is given and must answer on. */
export const SERVER_HOST = "127.0.0.1";
/** The longest `readyLine`. */
const READY_LINE_MAX = 1_000;
/** How often the port is tried while a server without a `readyLine` starts. */
const PORT_POLL_MS = 100;

/** What a server touches of the computer: starting a process, a free port, a connection, this computer's addresses.
 *  Tests give their own. */
export interface ServerWorld {
  spawn(argv: readonly string[], o: { cwd: string; env: Record<string, string> }): ServerChild;
  /** A loopback port free now. */
  freePort(): Promise<number>;
  /** Whether `port` on loopback is free now (a server started again takes its last port when it is). */
  portFree(port: number): Promise<boolean>;
  /** Whether a TCP connection to `host:port` is taken within `timeoutMs`. */
  connects(host: string, port: number, timeoutMs: number): Promise<boolean>;
  /** This computer's addresses other than loopback ones, each as a host a connection can name. */
  otherAddresses(): string[];
}

export const realServerWorld: ServerWorld = {
  spawn: (argv, o) => spawnChild(argv, { ...o, stdin: "ignore", group: true }),
  freePort: () => new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen({ host: SERVER_HOST, port: 0 }, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  }),
  portFree: (port) => new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen({ host: SERVER_HOST, port, exclusive: true }, () => srv.close(() => resolve(true)));
  }),
  connects: (host, port, timeoutMs) => new Promise((resolve) => {
    const sock = createConnection({ host, port });
    const done = (ok: boolean) => {
      clearTimeout(t);
      sock.destroy();
      resolve(ok);
    };
    const t = setTimeout(() => done(false), timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  }),
  otherAddresses: () => {
    const out: string[] = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list ?? []) {
        if (a.internal) continue;
        // A link-local IPv6 address needs its zone to be reached.
        if (a.family === "IPv6") out.push(a.address.toLowerCase().startsWith("fe80:") && a.scopeid !== undefined && a.scopeid !== 0 ? `${a.address}%${a.scopeid}` : a.address);
        else out.push(a.address);
      }
    }
    return [...new Set(out)];
  },
};

export interface PluginServersOptions {
  /** The MOSS home (`plugin-data/<id>/` holds each server's token file). */
  home: string;
  /** Where a server runs: the user's home. */
  userHome: string;
  registry: Pick<PluginRegistry, "get" | "watch">;
  /** The engine's download store, for servers whose program is in one of the plugin's downloads. */
  downloads?: Pick<PluginDownloads, "program">;
  /** The build's verified copy, for servers whose program is a file the build staged (`staged:<path>`, a bundled plugin's own). */
  staged?: StagedPrograms;
  /** Tells a plugin's components (`host.on`), as a host half's `ui.send` does. */
  notify?: (pluginId: string, event: string, value: unknown) => void;
  log?: (line: string) => void;
  /** The PATH a bare program name is found on (the daemon's, by default). */
  path?: () => string | undefined;
  /** The folders a plugin can write (its picks with write access): no program of the user's is taken from them. */
  writable?: (pluginId: string) => readonly string[];
  world?: ServerWorld;
  readyMs?: number;
  restart?: Partial<RestartRules>;
  stopGraceMs?: number;
}

/** A running server's answer. */
export interface ServeAnswer {
  url: string;
  token: string;
}

interface Server {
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
  readyLine?: string;
  port: number;
  token: string;
  tokenFile: string;
  wanted: boolean;
  child?: ServerChild;
  /** The current start, until it is ready or failed. */
  starting?: Promise<ServeAnswer>;
  /** Ready once at least: a later exit is a crash to restart from. */
  ready: boolean;
  restart?: ReturnType<typeof setTimeout>;
  restarts: RestartTracker;
  ring: Ring;
}

const keyOf = (pluginId: string, name: string) => `${pluginId}\u0000${name}`;
const startable = (r: PluginRecord): boolean => r.enabled && RUNNING_STATES.has(r.state);
const url = (port: number) => `http://${SERVER_HOST}:${port}/`;

/** Puts the engine's values into a server's arg or env value. */
function fill(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\$\{(port|host|tokenFile|downloadDir)\}/g, (all, key: string) => values[key] ?? all);
}

/** The engine's servers, for every plugin. */
export class PluginServers {
  readonly #o: PluginServersOptions;
  readonly #world: ServerWorld;
  readonly #log: (line: string) => void;
  readonly #servers = new Map<string, Server>();
  /** A first start being prepared, by name, before its record exists: a second `serve` of that name waits for it. */
  readonly #pending = new Map<string, Promise<ServeAnswer>>();
  readonly #off: () => void;
  #closed = false;

  constructor(o: PluginServersOptions) {
    this.#o = o;
    this.#world = o.world ?? realServerWorld;
    this.#log = o.log ?? (() => {});
    this.#off = o.registry.watch((c) => {
      if (c.type === "removed") return this.stopPlugin(c.id, "its plugin was removed");
      if (c.type !== "plugin") return;
      const r = o.registry.get(c.id);
      if (r === undefined) return this.stopPlugin(c.id, "its plugin is gone");
      if (!startable(r)) return this.stopPlugin(c.id, `its plugin is ${r.enabled ? r.state : "off"}`);
      for (const s of this.#serversOf(c.id)) if (s.treeHash !== r.treeHash) this.stop(c.id, s.name, "its plugin's folder changed");
    });
  }

  /** The pid of a running server (tests and the log). */
  pidOf(pluginId: string, name: string): number | undefined {
    return this.#servers.get(keyOf(pluginId, name))?.child?.pid;
  }

  /** The programs (as the manifest names them) of the running ones of `pluginId`, whose download folder must not be removed. */
  programsOf(pluginId: string): string[] {
    return [...this.#servers.values()].filter((s) => s.pluginId === pluginId && s.child !== undefined).map((s) => s.program);
  }

  /** The pids of the running servers of `pluginId` and of its children (a removal waits for them to end). */
  pidsOf(pluginId: string): number[] {
    const out: number[] = [];
    for (const s of this.#servers.values()) {
      if ((s.pluginId === pluginId || s.pluginId.startsWith(`${pluginId}/`)) && s.child !== undefined) out.push(s.child.pid);
    }
    return out;
  }

  /** `outside.serve`: starts the declared server, or answers the one running under its name. */
  async serve(ctx: { pluginId: string; record: PluginRecord | undefined }, program: unknown, args: unknown, opts: unknown): Promise<ServeAnswer> {
    if (this.#closed) throw new ContractError("refused", "MOSS is stopping, so no server starts");
    if (typeof program !== "string" || program === "") throw new ContractError("invalid", "outside.serve takes the program's name as its manifest names it");
    const argv = args === undefined || args === null ? [] : args;
    if (!Array.isArray(argv) || argv.some((a) => typeof a !== "string")) throw new ContractError("invalid", "outside.serve's arguments are a list of strings");
    const o = (opts ?? {}) as { env?: unknown; readyLine?: unknown; name?: unknown };
    if (o.name !== undefined && (typeof o.name !== "string" || o.name === "")) throw new ContractError("invalid", "outside.serve's name is a server's name in its manifest");
    const env = o.env === undefined ? {} : o.env;
    if (typeof env !== "object" || env === null || Array.isArray(env) || Object.values(env).some((v) => typeof v !== "string")) throw new ContractError("invalid", "outside.serve's env maps names to strings");
    if (o.readyLine !== undefined && (typeof o.readyLine !== "string" || o.readyLine === "" || o.readyLine.length > READY_LINE_MAX)) throw new ContractError("invalid", `outside.serve's readyLine is a text of 1 to ${READY_LINE_MAX} characters`);
    const r = ctx.record ?? this.#o.registry.get(ctx.pluginId);
    if (r === undefined) throw new ContractError("not_found", `${ctx.pluginId} isn't installed`);
    // Declared: by its name, or the first server listed with this program.
    const declared = outsideOf(r).servers;
    const server = typeof o.name === "string" ? declared.find((s) => s.name === o.name) : declared.find((s) => s.program === program);
    if (server === undefined || server.program !== program) {
      throw new ContractError("refused", `${typeof o.name === "string" ? `the server ${o.name} running ${program}` : program} isn't a server ${ctx.pluginId}'s manifest lists (host.outside.servers), so it doesn't start`);
    }
    const key = keyOf(ctx.pluginId, server.name);
    const pending = this.#pending.get(key);
    if (pending !== undefined) return pending;
    const running = this.#servers.get(key);
    if (running !== undefined && running.wanted && !running.restarts.gaveUp) {
      if (running.starting !== undefined) return running.starting;
      return { url: url(running.port), token: running.token };
    }
    if (running !== undefined) this.stop(ctx.pluginId, server.name, "it is started afresh");
    const p = this.#prepare(ctx.pluginId, r, server.name, program, argv as string[], env as Record<string, string>, o.readyLine as string | undefined);
    this.#pending.set(key, p);
    const clear = () => { if (this.#pending.get(key) === p) this.#pending.delete(key); };
    p.then(clear, clear);
    return p;
  }

  async #prepare(pluginId: string, r: PluginRecord, name: string, program: string, argv: string[], env: Record<string, string>, readyLine: string | undefined): Promise<ServeAnswer> {
    const key = keyOf(pluginId, name);
    const all = [...argv, ...Object.values(env)];
    if (!all.some((a) => a.includes("${tokenFile}"))) {
      throw new ContractError("refused", `${name}'s args or env don't name \${tokenFile}: a server is given a token file and must require its token on every request, so it doesn't start`);
    }
    const resolved = await resolveOutsideProgramAsync(program, { pluginId, record: r }, {
      mossHome: this.#o.home, path: this.#o.path?.() ?? envValue(process.env, "PATH"), writable: this.#o.writable?.(pluginId) ?? [],
      ...(this.#o.downloads !== undefined ? { downloads: this.#o.downloads } : {}),
      ...(this.#o.staged !== undefined ? { staged: this.#o.staged } : {}),
    });
    // What a cold open spends before the program runs: the first-use check of a staged program's folder (time and bytes).
    if (resolved.check !== undefined) this.#log(`[plugins] ${pluginId}: server ${name}: ${stagedCheckText(resolved.check)}`);
    // A download's files are placed without the execute bit: its declared program gets it (its size and time stay).
    if (resolved.downloadDir !== undefined) {
      const mode = statSync(resolved.at).mode;
      if ((mode & 0o100) === 0) chmodSync(resolved.at, (mode & 0o777) | 0o500);
    }
    const start = await programStart(resolved.at, { ...userEnv(), ...env });
    // Its last port when it is free (a page's origin, and what the page keeps there, survives a stop), else a new one.
    const folder = join(pluginPath(join(this.#o.home, "plugin-data"), pluginId), ".moss-servers");
    const portFile = join(folder, `${name}.port`);
    let last: number | undefined;
    try {
      const n = Number(readFileSync(portFile, "utf8").trim());
      if (Number.isInteger(n) && n > 1024 && n < 65536) last = n;
    } catch { /* none yet */ }
    const port = last !== undefined && (await this.#world.portFree(last)) ? last : await this.#world.freePort();
    if (this.#closed) throw new ContractError("refused", "MOSS is stopping, so no server starts");
    const now = this.#o.registry.get(pluginId);
    if (now === undefined || !startable(now)) throw new ContractError("refused", `${pluginId} stopped while ${name} was starting, so it doesn't start`);
    const token = randomBytes(32).toString("hex");
    const tokenFile = join(folder, `${name}.token`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (port !== last) writeFileSync(portFile, `${port}\n`, { mode: 0o600 });
    rmSync(tokenFile, { force: true });
    writeFileSync(tokenFile, token, { mode: 0o600, flag: "wx" });
    const values = { port: String(port), host: SERVER_HOST, tokenFile, ...(resolved.downloadDir !== undefined ? { downloadDir: resolved.downloadDir } : {}) };
    const s: Server = {
      pluginId, name, program, treeHash: r.treeHash,
      ...(resolved.cwd !== undefined ? { cwd: resolved.cwd } : {}),
      at: resolved.at, argv: [...start, ...argv.map((a) => fill(a, values))],
      env: { ...userEnv(), ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v, values)])) },
      ...(typeof readyLine === "string" ? { readyLine } : {}),
      port, token, tokenFile, wanted: true, ready: false, restarts: new RestartTracker(), ring: new Ring(),
    };
    this.#servers.set(key, s);
    return this.#start(s);
  }

  /** Stops a plugin's server `name`, if it runs. Nothing restarts it until the next `serve`. */
  stop(pluginId: string, name: string, why: string): void {
    const key = keyOf(pluginId, name);
    const s = this.#servers.get(key);
    if (s === undefined) return;
    this.#servers.delete(key);
    s.wanted = false;
    if (s.restart !== undefined) clearTimeout(s.restart);
    s.restart = undefined;
    const child = s.child;
    s.child = undefined;
    if (child !== undefined) {
      this.#end(child);
      this.#log(`[plugins] ${pluginId}: server ${name} stopped (pid ${child.pid}): ${why}`);
    }
    rmSync(s.tokenFile, { force: true });
  }

  /** Stops every server whose program is inside one of `folders` (real paths: a bundled plugin's placed folders, before the
   *  engine's tree is renamed by an update). Its names, a promise that settles once each has exited, and `restart`: when the
   *  update doesn't happen after all (the rename failed, the old tree is still in use), each starts again on its own port with
   *  its own token, so a page that had it open reaches it again at its next beat. Otherwise one starts again at its plugin's
   *  next `serve` (a panel's next open). */
  stopUnder(folders: readonly string[], why: string): { names: string[]; exited: Promise<unknown>; restart: (why: string) => string[] } {
    const names: string[] = [];
    const exits: Promise<unknown>[] = [];
    const stopped: Server[] = [];
    for (const s of [...this.#servers.values()]) {
      const at = s.at;
      if (!folders.some((f) => at.startsWith(f + sep))) continue;
      names.push(`${s.pluginId}/${s.name}`);
      if (s.child !== undefined) exits.push(s.child.exited.catch(() => undefined));
      this.stop(s.pluginId, s.name, why);
      stopped.push(s);
    }
    return { names, exited: Promise.all(exits), restart: (again) => stopped.filter((s) => this.#startStoppedAgain(s, again)).map((s) => `${s.pluginId}/${s.name}`) };
  }

  /** A server `stopUnder` stopped, started again as it was (its program, port and token), unless MOSS is stopping, its plugin
   *  stopped, or a newer start of it already runs. */
  #startStoppedAgain(s: Server, why: string): boolean {
    const key = keyOf(s.pluginId, s.name);
    const now = this.#o.registry.get(s.pluginId);
    if (this.#closed || this.#servers.has(key) || this.#pending.has(key) || now === undefined || !startable(now)) return false;
    try {
      rmSync(s.tokenFile, { force: true });
      writeFileSync(s.tokenFile, s.token, { mode: 0o600, flag: "wx" });
    } catch {
      return false;
    }
    s.wanted = true;
    s.restarts = new RestartTracker();
    this.#servers.set(key, s);
    this.#log(`[plugins] ${s.pluginId}: server ${s.name} starts again: ${why}`);
    this.#start(s).catch(() => { /* said in the log; its plugin's next serve starts it again */ });
    return true;
  }

  /** Stops every server of `pluginId` (and of its children). */
  stopPlugin(pluginId: string, why: string): void {
    for (const s of [...this.#servers.values()]) if (s.pluginId === pluginId || s.pluginId.startsWith(`${pluginId}/`)) this.stop(s.pluginId, s.name, why);
  }

  /** The engine is stopping: every server is stopped, and none starts again. Settles once each server and what it started have
   *  ended (within the stop's grace), so nothing of a server outlives the engine. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#off();
    for (const s of [...this.#servers.values()]) this.stop(s.pluginId, s.name, "MOSS is stopping");
    await Promise.all([...this.#ending]);
  }

  #serversOf(pluginId: string): Server[] {
    return [...this.#servers.values()].filter((s) => s.pluginId === pluginId);
  }

  /** Stops still being ended (`close` waits for them). */
  readonly #ending = new Set<Promise<void>>();

  #end(child: ServerChild): void {
    const done = endChild(child, this.#o.stopGraceMs ?? SERVER_STOP_GRACE_MS);
    this.#ending.add(done);
    void done.finally(() => this.#ending.delete(done));
  }

  #start(s: Server): Promise<ServeAnswer> {
    const p = this.#launch(s).finally(() => {
      if (s.starting === p) s.starting = undefined;
    });
    s.starting = p;
    return p;
  }

  async #launch(s: Server): Promise<ServeAnswer> {
    s.ring.clear();
    const launchedAt = performance.now();
    let child: ServerChild;
    try {
      child = this.#world.spawn(s.argv, { cwd: s.cwd ?? this.#o.userHome, env: s.env });
    } catch (err) {
      this.#drop(s);
      throw new ContractError("failed", `${s.name} didn't start: ${(err as Error).message}`);
    }
    s.child = child;
    let seen = false;
    let tail = "";
    const readyLine = s.readyLine;
    const onText = (text: string): void => {
      if (readyLine === undefined || seen) return;
      const joined = tail + text;
      if (joined.includes(readyLine)) seen = true;
      else tail = readyLine.length > 1 ? joined.slice(-(readyLine.length - 1)) : "";
    };
    void readInto(s.ring, child.stdout, onText);
    void readInto(s.ring, child.stderr, onText);
    let exited: number | null | undefined;
    let hasExited = false;
    // Until this start has settled, an exit is this start's to judge; after it, a crash to restart from.
    let settled = false;
    void child.exited.then((code) => {
      exited = code;
      hasExited = true;
      if (settled && s.child === child) this.#exitedOnItsOwn(s, child, code);
    });
    // Ready: its line, or its port taking a connection; within the limit.
    const limit = this.#o.readyMs ?? OUTSIDE_SERVE_READY_MS;
    const until = Date.now() + limit;
    let ready = false;
    while (Date.now() < until && !hasExited && s.child === child) {
      if (readyLine !== undefined ? seen : await this.#world.connects(SERVER_HOST, s.port, PORT_POLL_MS)) {
        ready = true;
        break;
      }
      await Bun.sleep(readyLine !== undefined ? 20 : PORT_POLL_MS);
    }
    if (s.child !== child) throw new ContractError("failed", `${s.name} was stopped while it started`);
    if (!ready) {
      const why = hasExited ? `it exited (${exited === null ? "a signal" : `code ${exited}`}) before it was ready` : `it wasn't ready within ${Math.round(limit / 1000)} s`;
      this.#failedStart(s, child, why);
      throw new ContractError("failed", `${s.name} didn't start: ${why}`);
    }
    // On 127.0.0.1, and on no other address of this computer.
    if (!(await this.#world.connects(SERVER_HOST, s.port, 1_000))) {
      this.#failedStart(s, child, `its port ${s.port} doesn't answer on ${SERVER_HOST}`);
      throw new ContractError("refused", `${s.name} doesn't answer on ${SERVER_HOST}:${s.port}, so it was stopped`);
    }
    for (const addr of this.#world.otherAddresses()) {
      if (await this.#world.connects(addr, s.port, 500)) {
        this.#failedStart(s, child, `its port ${s.port} answers on another address of this environment`);
        throw new ContractError("refused", `${s.name} answers on another address of this environment, not only on ${SERVER_HOST}, so it was stopped: start it listening on \${host}`);
      }
    }
    if (s.child !== child || !s.wanted) throw new ContractError("failed", `${s.name} was stopped while it started`);
    s.restarts.started(Date.now());
    const restarted = s.ready;
    s.ready = true;
    this.#log(`[plugins] ${s.pluginId}: server ${s.name} ${restarted ? "started again" : "started"} (pid ${child.pid}) on ${SERVER_HOST}:${s.port}, ready ${Math.round(performance.now() - launchedAt)} ms after its launch`);
    const answer = { url: url(s.port), token: s.token };
    settled = true;
    // It may have ended in the moment since it was found ready.
    if (hasExited && s.child === child) queueMicrotask(() => this.#exitedOnItsOwn(s, child, exited ?? null));
    if (restarted) this.#o.notify?.(s.pluginId, OUTSIDE_SERVER_RESTARTED_EVENT, { name: s.name, url: answer.url });
    return answer;
  }

  /** A start that didn't come up (or answered elsewhere): its process ended, its last lines logged. A first start is
   *  dropped (the call says why); a restart counts as one more end. */
  #failedStart(s: Server, child: ServerChild, why: string): void {
    if (s.child === child) s.child = undefined;
    this.#end(child);
    this.#logRing(s, why);
    if (!s.ready) this.#drop(s);
    else this.#again(s, why);
  }

  #drop(s: Server): void {
    s.wanted = false;
    if (this.#servers.get(keyOf(s.pluginId, s.name)) === s) this.#servers.delete(keyOf(s.pluginId, s.name));
    rmSync(s.tokenFile, { force: true });
  }

  #logRing(s: Server, why: string): void {
    this.#log(`[plugins] ${s.pluginId}: server ${s.name}: ${why}${s.ring.lines.length > 0 ? `; its last lines:\n  ${s.ring.lines.join("\n  ")}` : ""}`);
  }

  /** It ended without being asked, after its start settled. */
  #exitedOnItsOwn(s: Server, child: ServerChild, code: number | null): void {
    if (s.child !== child) return;
    s.child = undefined;
    if (!s.wanted || this.#closed || this.#servers.get(keyOf(s.pluginId, s.name)) !== s) return;
    const why = `it exited (pid ${child.pid}, ${code === null ? "a signal" : `code ${code}`})`;
    this.#logRing(s, why);
    this.#again(s, why);
  }

  /** Started again after a delay, or given up on. */
  #again(s: Server, why: string): void {
    if (!s.wanted || this.#closed || this.#servers.get(keyOf(s.pluginId, s.name)) !== s) return;
    const rules: RestartRules = restartRulesOf(this.#o.restart);
    const next = s.restarts.ended(Date.now(), rules);
    if (next.giveUp) {
      this.#log(`[plugins] ${s.pluginId}: server ${s.name} gave up: it stopped ${next.ends} times in ${Math.round(rules.crashWindowMs / 1000)} s (last: ${why}); its plugin's next outside.serve starts it again`);
      this.#drop(s);
      return;
    }
    this.#log(`[plugins] ${s.pluginId}: server ${s.name} restarting in ${next.delayMs} ms: ${why}`);
    const t = setTimeout(() => {
      s.restart = undefined;
      if (!s.wanted || this.#closed || this.#servers.get(keyOf(s.pluginId, s.name)) !== s) return;
      this.#start(s).catch(() => { /* said in the log; counted as one more end */ });
    }, next.delayMs);
    (t as { unref?: () => void }).unref?.();
    s.restart = t;
  }
}
