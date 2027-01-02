// A plugin's `stdio` MCP servers, run on this computer (spec §5.1, §5.4, §9.1; the controller's assignment to lane J).
// A stdio server is a local server: it runs on the computers ticked for it (`mcp-ticks.ts`), and the bots on every
// computer reach it through `McpRouter`. Lane A's `PluginMcp` lists, keys, scopes and calls it exactly as a `host`
// server, through this launcher's `openMcp` (the `PluginHost.openMcp` contract) in place of the plugin host's.
//
// * **Started** through lane B's `resolvedPluginStdioMcpServer`: the plugin's guarded environment, its fence
//   (`toolFence`: its own folders, its tree's network proxy, its secret files) and its `${…}` filled in, in its data
//   folder. One process per open: the channel is its stdin and stdout, a JSON-RPC message per line (MCP's stdio
//   transport). The channel ignores the caller (`as`): a stdio server makes no plugin API calls to bind.
// * **Stopped** on every path, each releasing what `resolvedPluginStdioMcpServer` wrote (its secret files) exactly once:
//   the channel's close (the normal stop: `PluginMcp` closes it when the server is unticked, its plugin goes or the
//   daemon stops), a crash (the process exits on its own), `stop` (one server, unticked here), `stopPlugin` (the
//   plugin removed) and `close` (the daemon stops). A stop ends the whole process group: SIGTERM, then SIGKILL after
//   the grace.
// * **One for each session**, where the server says so (`process: "session"`): `openMcp` with the session's id. Its process has the id in `MOSS_SESSION`,
//   and everything here holds for each such process on its own; the crashes count for the plugin, as any server's.
// * **Crashes** (§5.1, "Crashes and logs"): a server that exits on its own is a crash of its plugin on this computer.
//   The next open waits 1 second after it, the wait doubling with each crash in a row up to 1 minute (a run that lasted
//   the whole window starts the count again). After 3 crashes in 10 minutes the plugin stops here: every open of its
//   servers answers "plugin stopped: <reason>" (`plugin_stopped`), which its tools then answer (lane A keeps the last
//   listing), until `restart`, which has the MCP host list them again. Nothing restarts on its
//   own: a crashed server starts again at its next open, so none runs that nothing wants.
// * **Bounded:** a line from the server over `lineMax` (8 MiB), more than 10,000 messages in a second, or more than
//   `stdinMax` (8 MiB) waiting in its input (it stopped reading) ends it as a crash. Its stderr goes to the plugin's log
//   through lane B's `pluginLogWriter` (its size, per-window and window caps: `stdioStderrLog`), and its last 50 lines,
//   each cut to 1,000 characters, to Settings (`lastLines`); never into the reason a tool answers: a server may print
//   its own key.
// * **Signals** go to its group only while its leader runs (a group id is reused only once the group is gone), and once
//   more right after its exit, for what it left in the group.
// * **A daemon that died** leaves its servers running (they are detached). Each start records its pid, start time and
//   program under `run/stdio-mcp/`, and puts a random mark in the server's environment (`MOSS_STDIO_RUN`), which
//   every process it starts inherits. The next daemon, holding its lock, reaps before it starts any
//   (`reapStdioMcpLeftovers`): a leader still running that leads its own group, runs the recorded program and started
//   at the recorded time has its group killed (a live leader holds its group id, so it can't be another's); with the
//   leader gone, only processes that visibly carry the mark are killed, each on its own. A process whose environment
//   can't be read is left alone: so the orphans of a server whose binary hides its environment (the plugin Bun, signed
//   with `restrict`) aren't reaped once their leader is gone (fail-safe), nor anything on Windows. Never the daemon
//   itself, its parent or its group. Of each process only its ids, start time, program and whether it carries a mark
//   are kept: no command line or environment is held beyond the line or buffer being read.
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { homedir } from "node:os";
import { parseInterpolation } from "@waifucave/moss-plugin-sdk";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { McpChannel } from "../contracts/plugin-host";
import type { Contribution, PluginRegistry } from "../contracts/plugin-registry";
import type { Secret } from "../contracts/secret-store";
import type { PluginHelperAccess } from "../registry/plugin-helper";
import { isBunCommand, pluginBunForStart, serverReach, type PluginRunGuard } from "../registry/plugin-run";
import { readyToStart } from "../registry/plugin-fence-thread";
import type { PluginSecretFiles } from "../registry/secret-files";
import { resolvedPluginStdioMcpServer } from "../runtime-sdk/external-mcp";
import { foldersHere } from "../registry/outside-homes";
import { blocking } from "../loop-watch";
import { pluginLogWriter } from "../plugin-host/daemon-host";

/** A server ready to start: its command (guarded and fenced), the folder it starts in, and what to undo when it stops. */
export interface StdioServerSpec {
  config: { command: string; args?: string[]; env?: Record<string, string> };
  cwd: string;
  /** Undoes what preparing it did (its secret files, and a helper lease `beforeCall` took). Called once, whenever it stops. */
  release(): void;
  /** Runs once, before the server's FIRST `tools/call` is written to it (a lease on its plugin's helper, waited for):
   *  nothing is sent to the server from that call on until it settles, so the helper is ready when the call arrives.
   *  Listing its tools (`tools/list`) never runs it. Never rejects. */
  beforeCall?(): Promise<void>;
}

/** Prepares `server` (its name in the manifest) of `pluginId` to start; throws when it can't (a missing setting or
 *  secret: it never starts half-configured). `session`: whose process it is, for a server with one for each (`process: "session"`). */
export type StdioPrepare = (pluginId: string, server: string, session?: string) => Promise<StdioServerSpec>;

export const STDIO_MCP_FIRST_DELAY_MS = 1_000;
export const STDIO_MCP_MAX_DELAY_MS = 60_000;
export const STDIO_MCP_CRASH_WINDOW_MS = 10 * 60_000;
export const STDIO_MCP_CRASHES_TO_STOP = 3;
export const STDIO_MCP_LINE_MAX = 8 * 1024 * 1024;
/** What may wait in a server's input before it counts as not reading it. */
export const STDIO_MCP_STDIN_MAX = 8 * 1024 * 1024;
/** Messages a server may send in a second. */
export const STDIO_MCP_MESSAGES_PER_SECOND = 10_000;
/** The variable each start's mark is in (`reapStdioMcpLeftovers`). */
export const STDIO_RUN_ENV = "MOSS_STDIO_RUN";
const STOP_GRACE_MS = 3_000;
const STDERR_LINES = 50;
const STDERR_LINE_MAX = 1_000;

/** The names a server's process takes from MOSS's own environment; everything else is its config's (`guardedMcpServer`
 *  sets PATH and the guard's), as the MCP stdio transport does. */
const BASE_ENV = process.platform === "win32"
  ? ["APPDATA", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATH", "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERNAME", "USERPROFILE", "PROGRAMFILES"]
  : ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];

export interface StdioMcpLauncherOptions {
  prepare: StdioPrepare;
  clock?: { now(): number };
  log?: (line: string) => void;
  /** Each line a server writes to stderr (the plugin's log, `logs/plugins/<id>.log`). */
  stderr?: (pluginId: string, server: string, line: string) => void;
  /** Told after `restart`: the MCP host lists the plugin's servers again (lane A's `PluginMcp.refresh`), which clears
   *  their stopped listing. */
  onRestart?: (pluginId: string) => void;
  /** Waits the crash delay (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** How long a stop waits after SIGTERM before SIGKILL. */
  stopGraceMs?: number;
  lineMax?: number;
  stdinMax?: number;
  messagesPerSecond?: number;
  /** Where each start is recorded for `reapStdioMcpLeftovers` (`stdioMcpRecordsDir`); left out, none is. */
  records?: string;
  /** The files the user picked for a plugin (`PluginGrants.fencePaths`, what `prepare` puts in its fence): read at each
   *  start, so `picksChanged` knows what a running server's fence holds. Left out: none. */
  picked?: (pluginId: string) => Picks;
  /** How long an added pick waits for a server's calls to end before it is replaced anyway (`STDIO_PICK_WAIT_MS`). */
  pickWaitMs?: number;
  /** How long calls in flight get when a server is replaced for its picks (`STDIO_PICK_GRACE_MS`). */
  pickGraceMs?: number;
}

/** The files picked for a plugin, as its fence opens them. */
export interface Picks {
  read: readonly string[];
  write: readonly string[];
}
/** How long an added pick waits for a server's calls to end before it is replaced anyway (the coordinator's ruling,
 *  as for a host that runs programs). */
export const STDIO_PICK_WAIT_MS = 10 * 60_000;
/** How long calls in flight get when a server is replaced for its picks (a pick taken back, or the wait above run out). */
export const STDIO_PICK_GRACE_MS = 5_000;
const NO_PICKS: Picks = { read: [], write: [] };
const picksKey = (p: Picks) => JSON.stringify([[...p.read].sort(), [...p.write].sort()]);
/** Whether `now` takes back anything `was` opened (a read pick gone, or a write pick no longer written). */
const picksLost = (was: Picks, now: Picks): boolean => {
  const kept = new Set([...now.read, ...now.write]);
  return was.read.some((p) => !kept.has(p)) || was.write.some((p) => !now.write.includes(p));
};

/** One plugin's crashes on this computer. */
interface PluginCrashes {
  /** When each crash in the window was. */
  times: number[];
  /** Crashes in a row (a run that lasted the window starts it again), for the delay. */
  streak: number;
  last?: number;
  stopped?: string;
  /** The last stderr lines of its last crash, for Settings (never in the reason). */
  lines?: string[];
}

interface Running {
  pluginId: string;
  server: string;
  /** Whose process it is, for a server with one for each session. */
  session?: string;
  child: ChildProcess;
  channel: StdioChannel;
  spec: StdioServerSpec;
  startedAt: number;
  stopping: boolean;
  released: boolean;
  exited: Promise<void>;
  stderr: string[];
  /** Why it ended, when it ended on its own. */
  crash?: string;
  /** The picks its fence was made with (`picked` at its start). */
  picks: Picks;
  /** Its replacement for changed picks, while one waits (`picksChanged`), and how to wake that wait. */
  refencing?: Promise<void>;
  nudge?: () => void;
}

class StdioChannel implements McpChannel {
  #closed = false;
  readonly #listeners = new Listeners<Record<string, unknown>>();
  /** The requests sent to the server it hasn't answered yet (their ids, as JSON): its calls in flight. */
  readonly #pending = new Set<string>();
  readonly #idle = new Set<() => void>();
  /** What waits for the server's first call's `before`: the lines sent from that call on, in order. */
  #held: string[] | undefined;
  constructor(private readonly write: (line: string) => void, private readonly stop: () => void, private before?: () => Promise<void>) {}

  get closed(): boolean {
    return this.#closed;
  }

  /** Whether a request to the server waits for its answer. */
  get busy(): boolean {
    return this.#pending.size > 0;
  }

  /** Calls `fn` once the server has no request waiting (at once when it has none); the result takes it away. */
  whenIdle(fn: () => void): () => void {
    const once = () => {
      this.#idle.delete(once);
      fn();
    };
    this.#idle.add(once);
    this.#checkIdle();
    return () => this.#idle.delete(once);
  }

  #checkIdle(): void {
    if (this.#pending.size === 0) for (const fn of [...this.#idle]) fn();
  }

  send(message: Record<string, unknown>): void {
    if (this.#closed) throw new ContractError("closed", "the MCP server stopped");
    const line = `${JSON.stringify(message)}\n`;
    // The first call starts what it needs (its helper) and waits for it; the lines after it wait behind it, in order.
    if (this.#held === undefined && this.before !== undefined && message.method === "tools/call") {
      const before = this.before;
      this.before = undefined;
      const held: string[] = (this.#held = []);
      // A `before` that throws as it is called settles like one that rejects: the hold never stays set.
      void new Promise<void>((resolve) => resolve(before())).catch(() => {}).then(() => {
        this.#held = undefined;
        if (this.#closed) return;
        try {
          for (const l of held) this.write(l);
        } catch {
          this.stop();
        }
      });
    }
    if (this.#held !== undefined) this.#held.push(line);
    else this.write(line);
    // A request waits for its answer; a cancelled one gets none (MCP), so it waits no more.
    if (typeof message.method === "string" && "id" in message) this.#pending.add(JSON.stringify(message.id));
    else if (message.method === "notifications/cancelled" && isObject(message.params) && "requestId" in message.params) {
      this.#pending.delete(JSON.stringify(message.params.requestId));
      this.#checkIdle();
    }
  }

  onMessage(fn: (message: Record<string, unknown>) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.stop();
  }

  /** The process ended (or is ending): nothing more is sent or heard, and nothing waits for it. */
  ended(): void {
    this.#closed = true;
    this.#pending.clear();
    this.#checkIdle();
  }

  deliver(message: Record<string, unknown>): void {
    if (this.#closed) return;
    this.#listeners.emit(message);
    if ("id" in message && !("method" in message) && this.#pending.delete(JSON.stringify(message.id))) this.#checkIdle();
  }
}

const keyOf = (pluginId: string, server: string, session?: string) => `${pluginId}\u0000${server}${session === undefined ? "" : `\u0000${session}`}`;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export class StdioMcpLauncher {
  readonly #o: StdioMcpLauncherOptions;
  readonly #now: () => number;
  readonly #running = new Map<string, Running>();
  readonly #crashes = new Map<string, PluginCrashes>();
  /** Each server's opens and stops, one at a time. */
  readonly #queue = new Map<string, Promise<unknown>>();
  #closed = false;

  constructor(o: StdioMcpLauncherOptions) {
    this.#o = o;
    this.#now = () => (o.clock ?? Date).now();
  }

  /** Starts `server` of `pluginId` and answers its channel (`PluginHost.openMcp`'s contract). A running one is stopped
   *  first (one process per server; with `session`, one per server and session). */
  openMcp(pluginId: string, server: string, session?: string): Promise<McpChannel> {
    return this.#serial(keyOf(pluginId, server, session), () => this.#open(pluginId, server, session));
  }

  /** Stops one server here (unticked), every session's process of it included; its plugin's crash record stays. */
  async stop(pluginId: string, server: string): Promise<void> {
    const keys = new Set([keyOf(pluginId, server), ...[...this.#running.values()].filter((r) => r.pluginId === pluginId && r.server === server).map((r) => keyOf(pluginId, server, r.session))]);
    await Promise.all([...keys].map((key) => this.#serial(key, () => this.#stop(this.#running.get(key)))));
  }

  /** Stops every server of `pluginId` (removed), and forgets its crashes. */
  async stopPlugin(pluginId: string): Promise<void> {
    const mine = [...this.#running.values()].filter((r) => r.pluginId === pluginId);
    await Promise.all(mine.map((r) => this.stop(r.pluginId, r.server)));
    this.#crashes.delete(pluginId);
  }

  /** The user restarts a stopped plugin: its crashes are forgotten, and its servers start at their next open. */
  restart(pluginId: string): void {
    this.#crashes.delete(pluginId);
    try {
      this.#o.onRestart?.(pluginId);
    } catch (err) {
      this.#o.log?.(`stdio MCP ${pluginId}: the MCP host didn't take the restart: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Why `pluginId` stopped here, if it did, and its crashes in the window. */
  state(pluginId: string): { stopped?: string; crashes: number } {
    const c = this.#crashes.get(pluginId);
    return { crashes: c?.times.length ?? 0, ...(c?.stopped === undefined ? {} : { stopped: c.stopped }) };
  }

  /** The last stderr lines of `pluginId`'s last crash here (Settings shows them, §5.1); empty when none. */
  lastLines(pluginId: string): string[] {
    return [...(this.#crashes.get(pluginId)?.lines ?? [])];
  }

  /** The files picked for `pluginId` changed (`plugin.grant.add`/`remove`): each of its servers running with other
   *  picks in its fence is replaced, its channel closing (the MCP host opens it again at the next use, with the picks as
   *  they are then). The coordinator's ruling: a pick taken back replaces it once its calls in flight end, or after the
   *  grace (`pickGraceMs`); a pick added never cuts a call short: it is replaced as soon as no call is in flight, or
   *  after `pickWaitMs` with the grace. Resolves once each is replaced (or needs nothing). */
  async picksChanged(pluginId: string): Promise<void> {
    const mine = [...this.#running.values()].filter((r) => r.pluginId === pluginId && !r.stopping && !r.released);
    await Promise.all(mine.map((r) => {
      if (r.refencing !== undefined) {
        r.nudge?.();
        return r.refencing;
      }
      const p = this.#refence(r).finally(() => {
        if (r.refencing === p) r.refencing = undefined;
      });
      r.refencing = p;
      return p;
    }));
  }

  async #refence(r: Running): Promise<void> {
    let addedSince: number | undefined;
    for (;;) {
      if (r.stopping || r.released || this.#closed) return;
      const now = this.#o.picked?.(r.pluginId) ?? NO_PICKS;
      if (picksKey(now) === picksKey(r.picks)) return;
      const lost = picksLost(r.picks, now);
      if (!r.channel.busy) break;
      addedSince ??= Date.now();
      const left = lost ? this.#o.pickGraceMs ?? STDIO_PICK_GRACE_MS : addedSince + (this.#o.pickWaitMs ?? STDIO_PICK_WAIT_MS) - Date.now();
      const woke = await this.#waitIdle(r, Math.max(0, left));
      if (woke === "changed") continue; // the picks changed again (one taken back hurries it): judged anew
      if (woke === "timeout" && !lost) await this.#waitIdle(r, this.#o.pickGraceMs ?? STDIO_PICK_GRACE_MS);
      break;
    }
    if (r.stopping || r.released || this.#closed) return;
    this.#o.log?.(`stdio MCP ${r.pluginId}/${r.server}: the files picked for it changed; it starts again at its next use`);
    await this.#serial(keyOf(r.pluginId, r.server, r.session), () => this.#stop(r));
  }

  /** Until `r` has no call in flight ("idle"), `ms` pass ("timeout"), or its plugin's picks change again ("changed"). */
  #waitIdle(r: Running, ms: number): Promise<"idle" | "timeout" | "changed"> {
    return new Promise((resolve) => {
      let ended = false;
      let off: (() => void) | undefined;
      const done = (why: "idle" | "timeout" | "changed") => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        off?.();
        if (r.nudge === nudge) r.nudge = undefined;
        resolve(why);
      };
      const nudge = () => done("changed");
      r.nudge = nudge;
      const timer = setTimeout(() => done("timeout"), ms);
      off = r.channel.whenIdle(() => done("idle"));
      if (ended) off();
    });
  }

  /** The servers running now, as `pluginId`/`server` (and whose, for one with a process for each session). */
  running(): { pluginId: string; server: string; session?: string; pid?: number }[] {
    return [...this.#running.values()].map((r) => ({ pluginId: r.pluginId, server: r.server, ...(r.session === undefined ? {} : { session: r.session }), ...(r.child.pid === undefined ? {} : { pid: r.child.pid }) }));
  }

  /** The daemon stops: every server stops, and nothing starts again. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#running.values()].map((r) => this.#stop(r)));
  }

  #serial<T>(key: string, run: () => Promise<T>): Promise<T> {
    const next = (this.#queue.get(key) ?? Promise.resolve()).then(run, run);
    const settled = next.then(() => {}, () => {});
    this.#queue.set(key, settled);
    void settled.then(() => {
      if (this.#queue.get(key) === settled) this.#queue.delete(key);
    });
    return next;
  }

  #refuseIfStopped(pluginId: string): void {
    if (this.#closed) throw new ContractError("closed", "MOSS is stopping");
    const stopped = this.#crashes.get(pluginId)?.stopped;
    if (stopped !== undefined) throw new ContractError("plugin_stopped", `plugin stopped: ${stopped}`);
  }

  async #open(pluginId: string, server: string, session: string | undefined): Promise<McpChannel> {
    this.#refuseIfStopped(pluginId);
    await this.#stop(this.#running.get(keyOf(pluginId, server, session)));
    const c = this.#crashes.get(pluginId);
    if (c !== undefined && c.streak > 0 && c.last !== undefined) {
      const delay = Math.min(STDIO_MCP_FIRST_DELAY_MS * 2 ** (c.streak - 1), STDIO_MCP_MAX_DELAY_MS);
      const left = c.last + delay - this.#now();
      if (left > 0) await (this.#o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(left);
      this.#refuseIfStopped(pluginId);
    }
    // The picks before `prepare` reads them for its fence: one that changes meanwhile is caught just below.
    const picks = this.#o.picked?.(pluginId) ?? NO_PICKS;
    const spec = await (session === undefined ? this.#o.prepare(pluginId, server) : this.#o.prepare(pluginId, server, session));
    if (this.#closed) {
      spec.release();
      throw new ContractError("closed", "MOSS is stopping");
    }
    const channel = this.#spawn(pluginId, server, spec, picks, session);
    if (picksKey(this.#o.picked?.(pluginId) ?? NO_PICKS) !== picksKey(picks)) void this.picksChanged(pluginId);
    return channel;
  }

  #spawn(pluginId: string, server: string, spec: StdioServerSpec, picks: Picks, session?: string): McpChannel {
    const key = keyOf(pluginId, server, session);
    const env: Record<string, string> = {};
    for (const k of BASE_ENV) {
      const v = process.env[k];
      if (v !== undefined) env[k] = v;
    }
    Object.assign(env, spec.config.env ?? {});
    // This start's mark: what it and every process it starts carry, so the next daemon knows them after a crash
    // (`reapStdioMcpLeftovers`). Only the launcher's records hold it; MOSS's own name, which no manifest may set.
    const nonce = randomBytes(16).toString("hex");
    env[STDIO_RUN_ENV] = nonce;
    try {
      mkdirSync(spec.cwd, { recursive: true, mode: 0o700 });
    } catch {
      // The spawn says why it can't start there.
    }
    let child: ChildProcess;
    try {
      child = blocking("plugin MCP: its process started", () => nodeSpawn(spec.config.command, spec.config.args ?? [], {
        cwd: spec.cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
      }));
    } catch (err) {
      spec.release();
      throw new ContractError("failed", `${server} couldn't start: ${err instanceof Error ? err.message : String(err)}`);
    }
    let resolveExited!: () => void;
    const exited = new Promise<void>((r) => { resolveExited = r; });
    const r: Running = {
      pluginId, server, ...(session === undefined ? {} : { session }), child, spec, startedAt: this.#now(), stopping: false, released: false, exited, stderr: [],
      channel: undefined as unknown as StdioChannel,
      picks,
    };
    const stdinMax = this.#o.stdinMax ?? STDIO_MCP_STDIN_MAX;
    // What waits in its input: counted from the first write the pipe didn't take until it drains (Bun's
    // `writableLength` stays 0 while it buffers), never less than the stream's own count.
    let waiting = 0;
    let full = false;
    child.stdin?.on("drain", () => {
      full = false;
      waiting = 0;
    });
    r.channel = new StdioChannel(
      (line) => {
        const stdin = child.stdin;
        if (stdin === null || !stdin.writable) throw new ContractError("closed", "the MCP server stopped");
        const bytes = Buffer.byteLength(line);
        if (Math.max(waiting, stdin.writableLength) + bytes > stdinMax) {
          r.crash ??= `${server} stopped reading its input`;
          this.#kill(r);
          throw new ContractError("closed", "the MCP server stopped reading its input");
        }
        if (full) waiting += bytes;
        if (!stdin.write(line) && !full) {
          full = true;
          waiting += bytes;
        }
      },
      () => { void this.#stop(r); },
      spec.beforeCall,
    );
    this.#running.set(key, r);
    const record = this.#o.records !== undefined && child.pid !== undefined ? join(this.#o.records, `${child.pid}.json`) : undefined;
    if (record !== undefined) {
      try {
        mkdirSync(this.#o.records!, { recursive: true, mode: 0o700 });
        // The program that runs (inside the fence's `sandbox-exec -p <profile>`, the one after it), for the leader's check.
        const args = spec.config.args ?? [];
        const exe = spec.config.command === "/usr/bin/sandbox-exec" && args[0] === "-p" && args[2] !== undefined ? args[2] : spec.config.command;
        writeFileSync(record, JSON.stringify({ pid: child.pid, startedAt: Date.now(), nonce, exe, pluginId, server }), { mode: 0o600 });
      } catch (err) {
        this.#o.log?.(`stdio MCP ${pluginId}/${server}: its start couldn't be recorded (${err instanceof Error ? err.message : String(err)}); a daemon crash would leave it running`);
      }
    }
    child.stdin?.on("error", () => {});
    // Its messages, a line each, held to the line cap.
    let buffer = "";
    const lineMax = this.#o.lineMax ?? STDIO_MCP_LINE_MAX;
    const perSecond = this.#o.messagesPerSecond ?? STDIO_MCP_MESSAGES_PER_SECOND;
    let second = 0;
    let inSecond = 0;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line.trim() === "") continue;
        const now = Date.now();
        if (now - second >= 1_000) {
          second = now;
          inSecond = 0;
        }
        if (++inSecond > perSecond) {
          buffer = "";
          r.crash ??= `${server} sent more than ${perSecond} messages in a second`;
          this.#kill(r);
          return;
        }
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (isObject(message)) r.channel.deliver(message);
      }
      if (buffer.length > lineMax) {
        buffer = "";
        r.crash ??= `${server} sent a line over ${lineMax} bytes`;
        this.#kill(r);
      }
    });
    // Its stderr: the plugin's log, and the last lines for the reason.
    let errBuffer = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      errBuffer += chunk;
      const lines = errBuffer.split("\n");
      errBuffer = (lines.pop() ?? "").slice(-STDERR_LINE_MAX);
      for (const raw of lines) {
        const line = raw.replace(/\r$/, "").slice(0, STDERR_LINE_MAX);
        if (line.trim() === "") continue;
        r.stderr.push(line);
        if (r.stderr.length > STDERR_LINES) r.stderr.shift();
        this.#o.stderr?.(pluginId, server, line);
      }
    });
    const ended = (why: string) => {
      if (r.released) return;
      r.channel.ended();
      // What it left running in its group goes with it (the one signal sent after its exit).
      this.#signalGroup(child, "SIGKILL", true);
      this.#release(r);
      if (record !== undefined) rmSync(record, { force: true });
      if (this.#running.get(key) === r) this.#running.delete(key);
      if (!r.stopping) this.#crashed(r, r.crash ?? why);
      resolveExited();
    };
    child.on("error", (err) => ended(`${server} couldn't start: ${err.message}`));
    // The reason names how it ended, never what it printed: it reaches the bots' tool results, and a server may print
    // its own key. Its last lines go to the plugin's log and `state` (Settings) only.
    child.on("exit", (code, signal) => ended(`${server} exited ${signal !== null ? `on ${signal}` : `with code ${code ?? "?"}`}`));
    return r.channel;
  }

  #release(r: Running): void {
    if (r.released) return;
    r.released = true;
    try {
      r.spec.release();
    } catch (err) {
      this.#o.log?.(`stdio MCP ${r.pluginId}/${r.server}: its files couldn't be removed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  #crashed(r: Running, reason: string): void {
    const now = this.#now();
    const c = this.#crashes.get(r.pluginId) ?? { times: [], streak: 0 };
    if (now - r.startedAt >= STDIO_MCP_CRASH_WINDOW_MS) c.streak = 0;
    c.streak++;
    c.last = now;
    c.lines = [...r.stderr];
    c.times = [...c.times.filter((t) => now - t < STDIO_MCP_CRASH_WINDOW_MS), now];
    if (c.times.length >= STDIO_MCP_CRASHES_TO_STOP) c.stopped = `it crashed ${c.times.length} times in 10 minutes (last: ${reason})`;
    this.#crashes.set(r.pluginId, c);
    this.#o.log?.(`stdio MCP ${r.pluginId}/${r.server}: crashed (${reason})${c.stopped === undefined ? "" : `; the plugin stopped on this environment`}`);
  }

  /** Signals `child`'s group (its tree on Windows). Only while it runs, unless `afterExit` (the sweep right after its
   *  exit, while what it left still holds the group id): a late chunk from its output never signals a reused id. */
  #signalGroup(child: ChildProcess, signal: NodeJS.Signals, afterExit = false): void {
    if (child.pid === undefined) return;
    if (!afterExit && (child.exitCode !== null || child.signalCode !== null)) return;
    try {
      // Windows has no process groups: `taskkill /T` ends the tree (forced: a console program takes no SIGTERM).
      if (process.platform === "win32") nodeSpawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill(signal));
      else process.kill(-child.pid, signal);
    } catch {
      // Already gone.
    }
  }

  #kill(r: Running): void {
    this.#signalGroup(r.child, "SIGKILL");
  }

  /** Stops `r` on purpose (not a crash) and waits for it; its files are released whatever happens. */
  async #stop(r: Running | undefined): Promise<void> {
    if (r === undefined || r.released) return;
    r.stopping = true;
    r.channel.ended();
    this.#signalGroup(r.child, "SIGTERM");
    const grace = this.#o.stopGraceMs ?? STOP_GRACE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([r.exited, new Promise<void>((res) => { timer = setTimeout(res, grace); })]);
    clearTimeout(timer);
    if (!r.released) {
      this.#kill(r);
      await Promise.race([r.exited, new Promise<void>((res) => { timer = setTimeout(res, 1_000); })]);
      clearTimeout(timer);
    }
    // Released even if the process never said it exited.
    this.#release(r);
    const key = keyOf(r.pluginId, r.server, r.session);
    if (this.#running.get(key) === r) this.#running.delete(key);
  }
}

/** A plugin's stdio entry as its manifest gives it. */
interface StdioEntry {
  type: "stdio";
  name?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  outside?: { write?: unknown };
}

/** The daemon's `prepare`: `server` (by name) of `pluginId` from the registry's active `mcpServers` entries, its
 *  settings read once, the secrets its `${secret:…}` and `${secretFile:…}` name fetched for this start only, and lane
 *  B's `resolvedPluginStdioMcpServer` (the guard, the fence, the proxy, the secret files), started in its data folder. */
export function pluginStdioPrepare(o: {
  registry: Pick<PluginRegistry, "entries" | "get">;
  guard: PluginRunGuard;
  /** `pluginDataFolder(mossHome, id)`. */
  dataDir: (pluginId: string) => string;
  /** The plugin's own settings (`filePluginSettings(mossHome).read(id)`): a device value wins over the account's. */
  settings: (pluginId: string) => { account: Record<string, unknown>; device: Record<string, unknown> };
  /** The plugin's own secrets (`pluginHost.pluginSecrets.forPlugin(id)`). */
  secrets: (pluginId: string) => { get(name: string): Promise<{ value: Secret } | null> };
  secretFiles: PluginSecretFiles;
}): StdioPrepare {
  const nameOf = (c: Contribution) => (c.value as { name?: string }).name ?? c.entryId ?? c.ref.split("/").pop()!;
  // The homes the folders a server names outside its data folder are held to (`outside.write`): the ones its fence has.
  const homes = () => ({ userHome: (o.guard.fence === false ? undefined : o.guard.fence?.userHome) ?? homedir(), mossHome: o.guard.files.mossHome });
  const entryOf = (pluginId: string, server: string): { entry: StdioEntry; folder: string } => {
    const c = o.registry.entries("mcpServers").find((e) => e.pluginId === pluginId && e.state === "active" && isObject(e.value) && e.value.type === "stdio" && nameOf(e) === server);
    const folder = o.registry.get(pluginId)?.folder;
    if (c === undefined || folder === undefined) throw new ContractError("not_installed", `${pluginId} has no stdio MCP server ${server} here`);
    return { entry: c.value as StdioEntry, folder };
  };
  return async (pluginId, server, session) => {
    const { entry, folder } = entryOf(pluginId, server);
    if (typeof entry.command !== "string") throw new ContractError("invalid", `${pluginId}'s MCP server ${server} has no command`);
    // The helper it may use (§5.2: its plugin's own, or the one whose owner lists its plugin). Its paths fill the server's
    // `${helperSocket}`, `${helperData}` and `${helperName}`, and its fence gets them (`guardedMcpServer`), but nothing starts it here: the
    // lease is taken at the server's FIRST `tools/call` (`beforeCall`, waited for a bounded time, so the helper listens
    // when that call reaches the server), so listing the server's tools never starts the helper, nor do the macOS
    // prompts it brings come before a bot uses it. Held while the server runs, given back on every stop path (`release`).
    const helper = o.guard.helper?.(pluginId);
    let lease: ReturnType<PluginHelperAccess["acquire"]> | undefined;
    let ended = false;
    const beforeCall = helper === undefined ? undefined : async () => {
      if (ended) return;
      lease = helper.acquire();
      await lease.ready;
    };
    const secrets = new Map<string, string>();
    try {
      // The secrets it names, fetched now and dropped once it's prepared.
      const names = new Set<string>();
      for (const v of [entry.command, ...(entry.args ?? []), ...Object.values(entry.env ?? {})]) {
        const parsed = parseInterpolation(v);
        if (!parsed.ok) continue;
        for (const p of parsed.parts) if (p.kind === "secret" || p.kind === "secretFile") names.add(p.key);
      }
      const store = o.secrets(pluginId);
      for (const name of names) {
        const v = await store.get(name);
        if (v !== null) secrets.set(name, v.value.reveal());
      }
      // The plugin Bun's own check with the loop turning, where its answer isn't kept (macOS: `codesign`; `guardedMcpServer` then finds it kept).
      // On Windows nothing is kept: the check is `guardedMcpServer`'s own.
      if (process.platform !== "win32" && isBunCommand(entry.command)) await pluginBunForStart(o.guard.files.mossHome);
      // What it may reach, and its sandbox's profile worked out off the engine's main thread. Read once more right before the start: one whose plugin was turned
      // off or replaced meanwhile isn't started.
      const asked = JSON.stringify([entry, folder]);
      const { ready, profile } = await readyToStart({
        what: "plugin MCP", who: pluginId,
        read: () => {
          const now = entryOf(pluginId, server);
          if (JSON.stringify([now.entry, now.folder]) !== asked) throw new ContractError("cancelled", `${pluginId} changed as its MCP server ${server} started`);
          const writes = entry.outside === undefined ? undefined : foldersHere(Array.isArray(entry.outside.write) ? entry.outside.write.filter((p): p is string => typeof p === "string") : [], homes());
          const reach = serverReach(folder, o.guard, pluginId, undefined, writes === undefined ? {} : { writes });
          return { writes, reach, ...(reach === undefined ? {} : { fence: reach.fence }) };
        },
        also: (r) => r.reach?.env,
      });
      const settings = o.settings(pluginId);
      const dataDir = o.dataDir(pluginId);
      const { config, release } = resolvedPluginStdioMcpServer(entry, folder, o.guard, {
        pluginId, server, dataDir, secretFiles: o.secretFiles,
        start: { ...(session === undefined ? {} : { session }), ...(ready.writes === undefined ? {} : { writes: ready.writes }), ...(ready.reach === undefined ? {} : { reach: { ...ready.reach, ...(profile === undefined ? {} : { profile }) } }) },
        ...(helper !== undefined ? { helper: { socket: helper.socket, data: helper.data, name: helper.name } } : {}),
        setting: (k) => {
          const v = Object.prototype.hasOwnProperty.call(settings.device, k) ? settings.device[k] : Object.prototype.hasOwnProperty.call(settings.account, k) ? settings.account[k] : undefined;
          return v === undefined || v === null ? undefined : String(v);
        },
        secret: (k) => secrets.get(k),
      });
      const c2 = config as { command: string; args?: string[]; env?: Record<string, string> };
      const both = () => {
        ended = true;
        release();
        lease?.release();
      };
      return { config: { command: c2.command, ...(c2.args === undefined ? {} : { args: c2.args }), ...(c2.env === undefined ? {} : { env: c2.env }) }, cwd: dataDir, release: both, ...(beforeCall === undefined ? {} : { beforeCall }) };
    } finally {
      secrets.clear();
    }
  };
}

/** `<home>/run/stdio-mcp`: one record per running server, for `reapStdioMcpLeftovers`. */
export function stdioMcpRecordsDir(mossHome: string): string {
  return join(mossHome, "run", "stdio-mcp");
}

/** How far a process's start time may be from its record's (`ps` gives seconds; the record is written just after). */
const START_SLACK_MS = 3_000;

/** One process as the reaper keeps it: its ids, start time (undefined when it can't be read), its program (undefined
 *  when unknown) and the nonce of the record whose mark its environment visibly carries. Nothing else of it is kept. */
export interface SeenProcess {
  pid: number;
  pgid: number;
  started?: number;
  program?: string;
  marked?: string;
}

/** A record of a start (`run/stdio-mcp/<pid>.json`). */
export interface StdioRunRecord {
  pid: number;
  startedAt: number;
  nonce: string;
  exe: string;
}

/** What to kill, by the controller's identity ruling: for a record whose leader still runs, leads its own group, runs
 *  the recorded program and started within 3 s of the record, its group (a live leader holds the group id, so no other
 *  group can have it); and, for every record, each process that visibly carries its mark and started after it. Never
 *  this daemon, its parent or its group. */
export function reapTargets(records: readonly StdioRunRecord[], seen: readonly SeenProcess[], self: { pid: number; ppid: number; pgid?: number }): { groups: number[]; pids: number[] } {
  const spared = (pid: number, pgid: number) => pid <= 1 || pid === self.pid || pid === self.ppid || (self.pgid !== undefined && pgid === self.pgid);
  const groups = new Set<number>();
  const pids = new Set<number>();
  for (const r of records) {
    const leader = seen.find((p) => p.pid === r.pid);
    if (leader !== undefined && leader.pgid === leader.pid && !spared(leader.pid, leader.pgid) && leader.program !== undefined && sameProgram(leader.program, r.exe)
      && leader.started !== undefined && Math.abs(leader.started - r.startedAt) <= START_SLACK_MS) {
      groups.add(leader.pid);
    }
    for (const p of seen) {
      if (p.marked !== r.nonce || spared(p.pid, p.pgid) || p.started === undefined || p.started < r.startedAt - START_SLACK_MS) continue;
      if (!groups.has(p.pgid)) pids.add(p.pid);
    }
  }
  return { groups: [...groups].sort((a, b) => a - b), pids: [...pids].sort((a, b) => a - b) };
}

/** Whether a process's program is the recorded one: the same path, or the same file once links are resolved. */
function sameProgram(program: string, exe: string): boolean {
  if (program === exe) return true;
  try {
    return realpathSync(program) === realpathSync(exe);
  } catch {
    return false;
  }
}

/** `ps`'s start time (`lstart`), or undefined when it doesn't parse. */
function lstart(text: string): number | undefined {
  const t = Date.parse(text.trim());
  return Number.isFinite(t) ? t : undefined;
}

/** `ps` with only what it needs in its environment (never this daemon's), each line handed to `line` as it comes and
 *  dropped. */
function psLines(args: string[], line: (text: string) => void): Promise<void> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = nodeSpawn("ps", args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C", LANG: "C" } });
    } catch {
      resolve();
      return;
    }
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    lines.on("line", (l) => {
      try {
        line(l);
      } catch {
        // One line that doesn't parse: skipped.
      }
    });
    child.on("error", () => resolve());
    lines.on("close", () => resolve());
  });
}

const LSTART = String.raw`[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}`;

/** Every process this user can see, reduced as it is read to `SeenProcess`: its ids, start time and program from one
 *  `ps` listing; whether it carries one of `marks` (by nonce) is decided on each line or buffer, which is then dropped.
 *  The environment is read only of the processes that could be a target (the stage 1 review's narrowing): started at
 *  or after `since` (the earliest record's start, less the slack; a mark is inherited only by a server's descendants,
 *  which start after it, and `reapTargets` takes no other), and never this daemon, its parent or its group. macOS:
 *  `ps -wwE -p <those>` (an exact `NAME=value` word), `comm` for the program; Linux: `/proc/<pid>/environ` of those,
 *  and `/proc/<pid>/exe` for the program. */
async function seenProcesses(marks: ReadonlyMap<string, string>, since: number): Promise<SeenProcess[]> {
  const byPid = new Map<number, SeenProcess>();
  const head = new RegExp(String.raw`^\s*(\d+)\s+(\d+)\s+(${LSTART})\s+(.*)$`);
  await psLines(["-A", "-o", "pid=,pgid=,lstart=,comm="], (l) => {
    const m = head.exec(l);
    if (!m) return;
    const started = lstart(m[3]!);
    const pid = Number(m[1]);
    const comm = m[4]!.trim();
    byPid.set(pid, { pid, pgid: Number(m[2]), ...(started === undefined ? {} : { started }), ...(process.platform === "darwin" && comm !== "" ? { program: comm } : {}) });
  });
  const self = byPid.get(process.pid);
  const candidates = [...byPid.values()].filter((p) => p.started !== undefined && p.started >= since && p.pid > 1
    && p.pid !== process.pid && p.pid !== process.ppid && (self === undefined || p.pgid !== self.pgid));
  const markOf = (words: Iterable<string>): string | undefined => {
    for (const w of words) {
      const nonce = marks.get(w);
      if (nonce !== undefined) return nonce;
    }
    return undefined;
  };
  if (process.platform === "darwin") {
    const pidOf = /^\s*(\d+)\s/;
    // A bounded `-p` list per call.
    for (let i = 0; i < candidates.length; i += 200) {
      await psLines(["-wwE", "-o", "pid=,command=", "-p", candidates.slice(i, i + 200).map((p) => p.pid).join(",")], (l) => {
        const m = pidOf.exec(l);
        const p = m ? byPid.get(Number(m[1])) : undefined;
        if (p === undefined || !l.includes(`${STDIO_RUN_ENV}=`)) return;
        const nonce = markOf(l.split(/\s+/));
        if (nonce !== undefined) p.marked = nonce;
      });
    }
    return [...byPid.values()];
  }
  for (const p of byPid.values()) {
    try {
      p.program = readlinkSync(`/proc/${p.pid}/exe`);
    } catch {
      // Unknown: never a leader match.
    }
  }
  for (const p of candidates) {
    try {
      const nonce = markOf(readFileSync(`/proc/${p.pid}/environ`, "utf8").split("\0"));
      if (nonce !== undefined) p.marked = nonce;
    } catch {
      // Not readable (another user's, or gone): not marked.
    }
  }
  return [...byPid.values()];
}

/** The daemon starts, holding its lock and before any plugin server starts: stops what a daemon before it left running
 *  (it died without stopping its servers), by `reapTargets` (a matched leader's group, else each visibly marked
 *  process on its own), and clears the records. Windows shows no other process's environment and has no groups to
 *  match, so there nothing is killed: the records are cleared and what they named is logged. */
export async function reapStdioMcpLeftovers(o: { dir: string; log?: (line: string) => void; seen?: (marks: ReadonlyMap<string, string>, since: number) => Promise<SeenProcess[]> }): Promise<{ groups: number[]; pids: number[] }> {
  const none = { groups: [], pids: [] };
  let names: string[];
  try {
    names = readdirSync(o.dir).filter((n) => n.endsWith(".json"));
  } catch {
    return none;
  }
  const records: StdioRunRecord[] = [];
  const labels = new Map<number, string>();
  for (const n of names) {
    const file = join(o.dir, n);
    try {
      const r = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (typeof r.pid === "number" && Number.isInteger(r.pid) && r.pid > 1 && `${r.pid}.json` === n && typeof r.startedAt === "number"
        && typeof r.nonce === "string" && /^[0-9a-f]{32}$/.test(r.nonce) && typeof r.exe === "string" && r.exe !== "") {
        records.push({ pid: r.pid, startedAt: r.startedAt, nonce: r.nonce, exe: r.exe });
        labels.set(r.pid, `${String(r.pluginId)}/${String(r.server)}`);
      }
    } catch {
      // Unreadable: nothing is known of it.
    }
    rmSync(file, { force: true });
  }
  if (records.length === 0) return none;
  if (process.platform === "win32" && o.seen === undefined) {
    for (const r of records) o.log?.(`stdio MCP: ${labels.get(r.pid)} (pid ${r.pid}) may still run from a daemon before; Windows doesn't show its mark, so it was left alone`);
    return none;
  }
  // The exact words to look for, built once: `MOSS_STDIO_RUN=<nonce>` → nonce.
  const marks = new Map(records.map((r) => [`${STDIO_RUN_ENV}=${r.nonce}`, r.nonce]));
  // Only processes started since the earliest of these starts can carry a mark (`seenProcesses`).
  const since = Math.min(...records.map((r) => r.startedAt)) - START_SLACK_MS;
  const seen = await (o.seen ?? seenProcesses)(marks, since);
  const me = seen.find((p) => p.pid === process.pid);
  const targets = reapTargets(records, seen, { pid: process.pid, ppid: process.ppid, ...(me === undefined ? {} : { pgid: me.pgid }) });
  const groups: number[] = [];
  const pids: number[] = [];
  for (const g of targets.groups) {
    try {
      process.kill(-g, "SIGKILL");
      groups.push(g);
    } catch {
      // Gone meanwhile.
    }
  }
  for (const pid of targets.pids) {
    try {
      process.kill(pid, "SIGKILL");
      pids.push(pid);
    } catch {
      // Gone meanwhile.
    }
  }
  if (groups.length + pids.length > 0) o.log?.(`stdio MCP: stopped what a daemon before left running (${groups.length} group(s), ${pids.length} process(es)) of ${[...new Set(records.map((r) => labels.get(r.pid)))].join(", ")}`);
  return { groups, pids };
}

/** A server's stderr into its plugin's log (`logs/plugins/<id>.log`), through lane B's writer and its caps: the file's
 *  size (rotated past `maxBytes`), and lines per window (the rest counted and noted once). */
export function stdioStderrLog(o: { mossHome: string; log: (line: string) => void; now?: () => number; maxBytes?: number; perWindow?: number; windowMs?: number }): (pluginId: string, server: string, line: string) => void {
  const write = pluginLogWriter({
    dir: join(o.mossHome, "logs", "plugins"), log: o.log, now: o.now ?? Date.now,
    ...(o.maxBytes === undefined ? {} : { maxBytes: o.maxBytes }), ...(o.perWindow === undefined ? {} : { perWindow: o.perWindow }), ...(o.windowMs === undefined ? {} : { windowMs: o.windowMs }),
  });
  return (pluginId, server, line) => write(pluginId, [`[mcp ${server}] ${line}`]);
}
