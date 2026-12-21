// THE WINDOWS LIVE FOLDER (lane WM): another computer's folder as a WinFsp volume in a bot's scratch folder, served by
// `moss-mount.exe` (native/mount/src/windows), which runs as the person's own account. docs/design/windows-mount.md.
//   * ONE HELPER PER BOT AND COMPUTER, session-scoped (`MountStarter` for the manager): the engine starts it inside a job
//     of its own (no breakaway, every process in it ended when the job closes, so the helper ends with the engine), with
//     only its standard input, output and error; the token is the first line on its standard input, the link (`link.ts`)
//     the lines after it, the helper's answers on its standard output.
//   * THE POINT is a junction the helper makes by handle in `<scratch>\home\` (it refuses any folder that isn't the one
//     `--expect` names: the scratch folder's and `home`'s identities); it is live once the helper says `mount.mounted`.
//   * LEASES: the helper serves only the sandbox accounts it is told of (`mount.callers`). A bot's command runs as a
//     sandbox account the fence leased for it alone; for the command's life that account is leased on the bot's live
//     folders (`<account SID>/*`), and the lease is let go when the command has ended, before the fence lets the
//     account go. A change request names the lease that opened its file (`as`): it rides the write grants of the command
//     holding that account's lease.
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { dirname, win32 } from "node:path";
import { MOUNT_DEADLINE, type Caller, type Os } from "@waifucave/moss-protocol";
import type { LiveMounts } from "../fence/live-mounts";
import { AgentJob } from "../platform/win-job";
import { helperReason } from "./refusal-line";
import { MountError, MountLink, type MountRequests } from "./link";
import type { MountHandle, MountStarter } from "./manager";
import { mountTrace, mountTraceOn } from "./trace";
import { ACCOUNT_SID_RE } from "./windows-leases";
import { blocking, during, point as passed } from "../loop-watch";

/** What a person reads when WinFsp isn't on this computer (the bot passes it on). */
export const WINFSP_MISSING = "WinFsp isn't installed on this environment; install it from https://winfsp.dev (the free installer, as it comes), and the other environments' folders appear here at the next command";

/** The helper beside the engine (its protected copy's folder). */
export function windowsHelperPath(execPath: string = process.execPath): string {
  return win32.join(dirname(execPath), "moss-mount.exe");
}

/** WinFsp's install folder as its installer records it (`HKLM\SOFTWARE\WinFsp` `InstallDir`, the 32-bit view: where
 *  the helper loads WinFsp's DLL from), or null when nothing is recorded. */
export function winfspInstallDirOf(regOut: string): string | null {
  const m = /^\s*InstallDir\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(regOut);
  return m === null ? null : m[1]!;
}

function readInstallDir(): string | null {
  if (process.platform !== "win32") return null;
  const reg = win32.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "reg.exe");
  const r = blocking("reg query (child process)", () => spawnSync(reg, ["query", "HKLM\\SOFTWARE\\WinFsp", "/v", "InstallDir", "/reg:32"], { encoding: "utf8", timeout: 5_000, windowsHide: true }));
  return r.status === 0 ? winfspInstallDirOf(r.stdout ?? "") : null;
}

/** `readInstallDir` off the engine's main thread: `reg query` as a child process the engine does not wait on (up to 5 s), its answer awaited. */
async function readInstallDirAsync(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const reg = win32.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "reg.exe");
  return new Promise<string | null>((resolve) => {
    let out = "";
    const child = nodeSpawn(reg, ["query", "HKLM\\SOFTWARE\\WinFsp", "/v", "InstallDir", "/reg:32"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => { child.kill(); resolve(null); }, 5_000);
    child.stdout?.on("data", (d: Buffer) => { out += d.toString("utf8"); });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0 ? winfspInstallDirOf(out) : null); });
  });
}

let installedSeen: { at: number; v: boolean } | undefined;
/** Whether WinFsp is installed: its DLL in the folder its installer recorded (read again at most every 30 s). */
export function winfspInstalled(o: { installDir?: () => string | null; exists?: (p: string) => boolean; now?: () => number } = {}): boolean {
  const now = (o.now ?? Date.now)();
  const cached = o.installDir === undefined && o.exists === undefined;
  if (cached && installedSeen !== undefined && now - installedSeen.at < 30_000) return installedSeen.v;
  const dir = (o.installDir ?? readInstallDir)();
  const exists = o.exists ?? existsSync;
  const v = dir !== null && (exists(win32.join(dir, "bin", "winfsp-x64.dll")) || exists(win32.join(dir, "bin", "winfsp-a64.dll")));
  if (cached) installedSeen = { at: now, v };
  return v;
}

/** Whether WinFsp is installed, read fresh WITHOUT waiting on the engine's main thread: the registry through a child process awaited
 *  (`readInstallDirAsync`), then the DLL's presence. What it finds is what the cached `winfspInstalled` then says (the 30 s memory is
 *  refreshed), so a decision made after an install sees it at once. */
export async function winfspInstalledAsync(o: { installDir?: () => Promise<string | null>; exists?: (p: string) => boolean; now?: () => number } = {}): Promise<boolean> {
  const dir = await (o.installDir ?? readInstallDirAsync)();
  const exists = o.exists ?? accessible;
  const v = dir !== null && (await exists(win32.join(dir, "bin", "winfsp-x64.dll")) || await exists(win32.join(dir, "bin", "winfsp-a64.dll")));
  if (o.installDir === undefined && o.exists === undefined) installedSeen = { at: (o.now ?? Date.now)(), v };
  return v;
}

/** A file tool's path as the folder tree names it when it is in a live folder (`tree/route.ts`'s `mountTreePath`): an
 *  absolute path under a live point (`LiveMounts.treePathOf`), or, on Windows, `home\<Computer>\…` written relative to
 *  the scratch folder with backslashes, for a computer with a live folder here (it goes to that computer, never through
 *  the kernel from the engine, which the helper doesn't serve). */
export function windowsMountTreePath(live: Pick<LiveMounts, "treePathOf" | "points">, os: Os, path: string): string | undefined {
  const tree = live.treePathOf(path, os);
  if (tree !== undefined || os !== "windows") return tree;
  const m = /^home\\([^\\/]+)(?:[\\/](.*))?$/i.exec(path);
  if (m === null) return undefined;
  const name = m[1]!;
  const point = live.points().find((p) => win32.basename(p).toLowerCase() === name.toLowerCase());
  if (point === undefined) return undefined;
  const computer = win32.basename(point);
  const rest = (m[2] ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return rest === "" ? `home/${computer}` : `home/${computer}/${rest}`;
}

/** This computer's Windows piece: the helper, or why there is none. `tell`: the bot passes it on to the person. */
export function windowsMountPiece(o: { helper?: string; installed?: () => boolean; exists?: (p: string) => boolean } = {}): { helper: string } | { why: string; tell?: boolean } {
  const helper = o.helper ?? windowsHelperPath();
  if (!(o.exists ?? existsSync)(helper)) return { why: "no mount helper is installed beside the engine" };
  if (!(o.installed ?? winfspInstalled)()) return { why: WINFSP_MISSING, tell: true };
  return { helper };
}

const accessible = (path: string) => access(path).then(() => true, () => false);

/** The prompt may use the last known installation. Command preparation and
 * helper launch always ask the disk, even when the prompt saw the helper. */
let helperSeen: { at: number; found: boolean } | undefined;
let checkingHint = false;
export function windowsMountHint(): ReturnType<typeof windowsMountPiece> {
  if (helperSeen === undefined) {
    const initial = windowsMountPiece();
    helperSeen = { at: Date.now(), found: "helper" in initial || initial.tell === true };
    return initial;
  }
  if (!checkingHint && Date.now() - helperSeen.at >= 30_000) {
    checkingHint = true;
    void windowsMountPieceAsync().finally(() => { checkingHint = false; });
  }
  return windowsMountPiece({ exists: () => helperSeen!.found, installed: () => installedSeen?.v === true });
}
export async function windowsMountPieceAsync(o: { helper?: string; exists?: (path: string) => Promise<boolean>; installed?: () => Promise<boolean> } = {}): Promise<ReturnType<typeof windowsMountPiece>> {
  const helper = o.helper ?? windowsHelperPath();
  const found = await during("live folders: Windows helper lookup", () => (o.exists ?? accessible)(helper)).catch(() => false);
  const installed = found && await (o.installed ? o.installed() :
    installedSeen && Date.now() - installedSeen.at < 30_000 ? Promise.resolve(installedSeen.v) : winfspInstalledAsync()).catch(() => false);
  const piece = windowsMountPiece({ helper, exists: () => found, installed: () => installed });
  if (!o.helper && !o.exists && !o.installed) helperSeen = { at: Date.now(), found };
  return piece;
}

/** A spawned helper, as the starter needs it (tests fake it). */
export interface WinHelper {
  readonly pid: number | undefined;
  running(): boolean;
  readonly exit: Promise<number | null>;
  write(bytes: Uint8Array | string): void;
  onData(fn: (chunk: Uint8Array) => void): void;
  stderr(): string;
  /** Each whole stderr line from now on (the helper's `served:` counts and, traced, its `trace:` lines go to the engine's log). */
  onLine?(fn: (line: string) => void): void;
  kill(): void;
}

export function spawnWinHelper(argv: readonly string[]): WinHelper {
  const child = nodeSpawn(argv[0]!, argv.slice(1), {
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false,
    env: { SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows", windir: process.env["windir"] ?? "C:\\Windows" },
  });
  let err = "";
  let partial = "";
  const lineFns: ((line: string) => void)[] = [];
  child.stderr?.on("data", (b: Buffer) => {
    const text = b.toString("utf8");
    if (err.length < 8192) err += text;
    if (lineFns.length === 0) return;
    const lines = (partial + text).split("\n");
    partial = (lines.pop() ?? "").slice(-4096);
    for (const l of lines) for (const fn of lineFns) { try { fn(l.replace(/\r$/, "")); } catch { /* a listener's own trouble */ } }
  });
  const exit = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  child.on("error", () => { /* a spawn that fails exits */ });
  child.stdin?.on("error", () => { /* the helper went away */ });
  return {
    pid: child.pid,
    running: () => child.exitCode === null && child.signalCode === null,
    exit,
    write: (b) => { try { blocking("live folder helper: write to pipe", () => child.stdin?.write(b)); } catch { /* gone */ } },
    onData: (fn) => { child.stdout?.on("data", (b: Buffer) => fn(new Uint8Array(b))); },
    stderr: () => err,
    onLine: (fn) => { lineFns.push(fn); },
    kill: () => { try { child.kill(); } catch { /* gone */ } },
  };
}

/** The job the helper runs in (`AgentJob`: no breakaway, ended with its handle). */
export interface HelperJob { assign(pid: number): boolean; close(): void }

export interface WindowsStarterOptions {
  helperPath: () => string | undefined | Promise<string | undefined>;
  requests: (computer: string, sessions: readonly string[]) => MountRequests;
  writable: (computer: string) => boolean;
  spawn?: (argv: readonly string[]) => WinHelper;
  job?: () => HelperJob | null;
  /** `--clear-leftover`: exit code and output. */
  run?: (argv: readonly string[]) => Promise<{ code: number | null; out: string }>;
  readyMs?: number;
  endMs?: number;
  appliedMs?: number;
  log?: (line: string) => void;
}

/** A Windows mount: the manager's handle, and its leases. */
export interface WindowsMount extends MountHandle {
  readonly point: string;
  readonly computer: string;
  alive(): boolean;
  /** Leases `account` (its SID) on this mount until the returned function is called; settles once the helper has it
   *  in force. Throws with a plain reason when it couldn't be. */
  lease(account: string): Promise<() => Promise<void>>;
}

const firstLine = (s: string) => helperReason(s, 300);

function runQuiet(argv: readonly string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = nodeSpawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: false, env: { SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows" } });
    let out = "";
    const take = (b: Buffer) => { if (out.length < 4096) out += b.toString("utf8"); };
    c.stdout?.on("data", take); c.stderr?.on("data", take);
    const t = setTimeout(() => { try { c.kill(); } catch { /* gone */ } }, 30_000);
    c.once("error", () => { clearTimeout(t); resolve({ code: null, out }); });
    c.once("exit", (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

export class WindowsStarter implements MountStarter {
  /** The helper opens the scratch folder and `home` by handle, checks each is the folder `--expect` names, and makes
   *  the point in `home` itself. */
  readonly byHandle = true;
  readonly #mounts = new Set<WindowsMount>();
  constructor(private readonly o: WindowsStarterOptions) {}

  /** The live mounts now. */
  mounts(): WindowsMount[] {
    return [...this.#mounts];
  }

  /** A junction an earlier helper left at the point is removed by the helper itself (by handle); a live one is left. */
  async clearLeftover(c: { point: string; expect: string }): Promise<true | string> {
    const helper = await this.o.helperPath();
    if (helper === undefined) return "no mount helper for this environment";
    const r = await (this.o.run ?? runQuiet)([helper, "--clear-leftover", "--mount", c.point, "--expect", c.expect]);
    if (r.code === 0) return true;
    const said = firstLine(r.out.replace(/^clear-leftover:\s*/gm, ""));
    return `home/${win32.basename(c.point)} in your scratch folder couldn't be cleared${said === undefined ? "" : ` (${said})`}`;
  }

  async start(s: { computer: string; point: string; expect: string; sessions: readonly string[] }): Promise<WindowsMount> {
    const helper = await this.o.helperPath();
    if (helper === undefined) throw new Error("no mount helper for this environment");
    const mountId = `m_${randomBytes(12).toString("base64url")}`;
    const token = randomBytes(32).toString("hex");
    passed("live folder helper: start asked");
    const job = blocking("live folder helper: job made", () => (this.o.job ?? (() => AgentJob.create()))());
    if (job === null) throw new Error("the mount helper couldn't be given a job of its own");
    let child: WinHelper;
    try {
      // `--trace` under the test seam (as Form A passes it on Linux): the helper's own per-request and per-file lines.
      child = blocking("live folder helper: spawn", () => (this.o.spawn ?? spawnWinHelper)([helper, "--mount", s.point, "--expect", s.expect, ...(mountTraceOn ? ["--trace"] : [])]));
    } catch {
      job.close();
      throw new Error("the mount helper could not start");
    }
    if (child.pid === undefined || !blocking("live folder helper: job assign", () => job.assign(child.pid!))) {
      child.kill();
      job.close();
      throw new Error("the mount helper couldn't be held in the engine's job");
    }
    const c = child;
    // Where the live folder's time goes, from the helper itself (sizes and times only): its `served:` counts to the
    // engine's log, and under the test seam its `trace:` lines beside the engine's own trace.
    c.onLine?.((line) => {
      if (line.startsWith("moss-mount: served: ")) this.o.log?.(`mount: ${s.computer} ${line.slice("moss-mount: ".length).slice(0, 600)}`);
      else if (mountTraceOn && line.startsWith("moss-mount trace: ")) mountTrace(`helper ${line.slice("moss-mount trace: ".length).slice(0, 2000)}`);
    });
    let mountedAt: (() => void) | undefined;
    const mounted = new Promise<void>((r) => { mountedAt = r; });
    const applied = new Map<number, (() => void)[]>();
    let appliedUpTo = -1;
    const requests = this.o.requests(s.computer, s.sessions);
    const handle: MountRequests = async (method, params, signal) => {
      if (method === "mount.mounted") {
        const p = params as { mountPoint: string; fstype: string };
        if (p.fstype !== "winfsp" || win32.normalize(p.mountPoint).toLowerCase() !== win32.normalize(s.point).toLowerCase()) throw new MountError("EINVAL", "not this mount's point");
        mountedAt?.();
        return { ok: true };
      }
      if (method === "mount.callersApplied") {
        const g = (params as { generation: number }).generation;
        if (g > appliedUpTo) appliedUpTo = g;
        for (const [gen, done] of applied) if (gen <= appliedUpTo) { applied.delete(gen); for (const d of done) d(); }
        return { ok: true };
      }
      return requests(method, params, signal);
    };
    let helloed!: () => void;
    const hello = new Promise<void>((r) => { helloed = r; });
    const link = new MountLink({
      token, expect: { os: "windows", mechanism: "winfsp" }, deadlineMs: MOUNT_DEADLINE.windowsEngineMs,
      facts: () => ({ mountId, computer: s.computer, writable: this.o.writable(s.computer), watch: "none" }),
      handle, onHello: helloed,
      send: (b) => c.write(b),
      close: () => { /* the helper's pipes close with it */ },
    });
    c.onData((chunk) => link.receive(chunk));
    c.write(`${token}\n`);
    const fail = async (why: string): Promise<never> => {
      passed("live folder helper: start failed");
      link.lost(why);
      blocking("live folder helper: kill", () => c.kill());
      blocking("live folder helper: job close", () => job.close());
      await c.exit.catch(() => null);
      throw new Error(why);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      Promise.all([hello, mounted]).then(() => "ready" as const),
      c.exit.then((code) => ({ exited: code })),
      link.closed.then((why) => ({ lost: why })),
      new Promise<"late">((r) => { timer = setTimeout(() => r("late"), this.o.readyMs ?? 20_000); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === "late") return fail("the mount helper didn't mount in time");
    if (typeof outcome === "object" && "exited" in outcome) return fail(firstLine(c.stderr())?.replace(/^moss-mount:\s*/, "") ?? `the mount helper exited (${outcome.exited ?? "signal"})`);
    if (typeof outcome === "object" && "lost" in outcome) return fail(`the mount helper's link ended: ${outcome.lost}`);
    passed("live folder helper: mounted");

    // The leases: each account's count of commands holding it, the set sent whole with a new generation; the generation
    // that put each held account in, so every command holding it waits for that one (at once when it is in force).
    const held = new Map<string, number>();
    const addedAt = new Map<string, number>();
    let generation = 0;
    let ending = false;
    const post = (): number => {
      const g = ++generation;
      const callers = [...held.keys()].map((account) => ({ sid: `${account}/*`, access: "rw" as const }));
      link.notify("mount.callers", { generation: g, callers });
      return g;
    };
    // Whether generation `g` is in force within the wait (a late one is still taken when it comes: its waiters stay).
    const inForce = async (g: number): Promise<boolean> => {
      if (g <= appliedUpTo) return true;
      const done = new Promise<void>((r) => { applied.set(g, [...(applied.get(g) ?? []), r]); });
      let t: ReturnType<typeof setTimeout> | undefined;
      const ok = await Promise.race([done.then(() => true), link.closed.then(() => false), new Promise<boolean>((r) => { t = setTimeout(() => r(false), this.o.appliedMs ?? 10_000); })]);
      if (t !== undefined) clearTimeout(t);
      return ok;
    };
    const late = () => `the live folder for ${s.computer} didn't take the command's account in time`;
    const send = async (): Promise<void> => {
      if (!(await inForce(post()))) throw new Error(late());
    };
    const m: WindowsMount = {
      mountId, point: s.point, computer: s.computer,
      gone: Promise.race([link.closed, c.exit.then((code) => `the mount helper exited (${code ?? "signal"})`)]).then((why) => {
        passed("live folder helper: gone");
        this.#mounts.delete(m);
        blocking("live folder helper: link lost", () => link.lost(why));
        if (!ending) { blocking("live folder helper: kill", () => c.kill()); blocking("live folder helper: job close", () => job.close()); }
        return why;
      }),
      alive: () => c.running() && !ending,
      invalidate: () => { link.notify("mount.invalidate", { paths: [], all: true }); },
      lease: async (account) => {
        if (!ACCOUNT_SID_RE.test(account)) throw new Error("not a sandbox account's SID");
        held.set(account, (held.get(account) ?? 0) + 1);
        if (held.get(account) === 1) addedAt.set(account, post());
        const g = addedAt.get(account)!;
        let released = false;
        const letGo = async () => {
          if (released) return;
          released = true;
          const n = (held.get(account) ?? 1) - 1;
          if (n > 0) { held.set(account, n); return; }
          held.delete(account);
          addedAt.delete(account);
          if (ending || !c.running()) return;
          // A helper that doesn't take a lease off in time is ended (its folder with it): no account stays leased past its command.
          await send().catch((e: unknown) => {
            this.o.log?.(`mount: ${s.computer}: a lease wasn't let go in time (${e instanceof Error ? e.message : String(e)}); its helper is ended`);
            blocking("live folder helper: kill", () => c.kill());
          });
        };
        // Late: still held (taken off with the command, so a late answer never leaves it leased), and the caller told.
        if (!(await inForce(g))) throw new LeaseLate(late(), letGo);
        return letGo;
      },
      end: async (reason) => {
        passed("live folder helper: end asked");
        ending = true;
        this.#mounts.delete(m);
        blocking("live folder helper: end sent", () => link.end(reason, true));
        let t: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([c.exit, new Promise<void>((r) => { t = setTimeout(r, this.o.endMs ?? 5_000); })]);
        if (t !== undefined) clearTimeout(t);
        passed(c.running() ? "live folder helper: end, still running after the wait" : "live folder helper: end, exited");
        if (c.running()) { blocking("live folder helper: kill", () => c.kill()); await c.exit.catch(() => null); passed("live folder helper: end, killed and exited"); }
        blocking("live folder helper: link lost", () => link.lost(reason));
        // The job ends whatever is left of it; the helper removes its junction on its way out (and `clearLeftover` takes a
        // left one down before the next mount at the point).
        blocking("live folder helper: job close", () => job.close());
        passed("live folder helper: ended");
      },
    };
    this.#mounts.add(m);
    return m;
  }
}

/** The fence's lease hook (`WinFencedDeps.mountLease`): for a command of `caller`'s session, its account leased on
 *  every live folder that session uses, and its write grants (settled for its very command text) taken for it. Returns
 *  what lets it all go, or null where the session has no live folder. */
/** A lease the helper didn't confirm in time: the account stays held for the command (the helper takes it whenever its
 *  answer comes), and `letGo` takes it off with the command as a granted lease's would. */
export class LeaseLate extends Error {
  constructor(message: string, readonly letGo: () => Promise<void>) { super(message); }
}

/** What a bot is told when its command ran before the live folder of `computer` took its account. */
export function leaseLateLine(computer: string): string {
  return `home\\${computer} wasn't ready for that command (its live folder didn't take the command in time), so files there may have been refused: run it again.`;
}

export function windowsLeaser(o: {
  starter: WindowsStarter;
  /** The sessions using a live folder's point (the manager's `sessionsAt`). */
  sessionsAt: (point: string) => readonly string[];
  /** Takes the write grants settled for exactly `command` of `session`; their key, or undefined. */
  takeGrants?: (session: string, command: string) => string | undefined;
  /** Lets go of the grants under `key` (normally the driver's own end of the call does). */
  releaseGrants?: (key: string) => Promise<void>;
  /** Records which command holds `account` now (for a change's `as`), undefined to clear. */
  holds: (account: string, key: string | undefined) => void;
  /** Tells the session one line beside this command's result (the mount manager's notes). */
  tell?: (session: string, line: string) => void;
  log?: (line: string) => void;
}): (caller: Caller, account: string, command: string) => Promise<(() => Promise<void>) | null> {
  return async (caller, account, command) => {
    if (caller.kind !== "session") return null;
    const session = caller.sessionId;
    const mounts = o.starter.mounts().filter((m) => o.sessionsAt(m.point).includes(session));
    if (mounts.length === 0) return null;
    const key = o.takeGrants?.(session, command);
    if (key !== undefined) o.holds(account, key);
    const lets: (() => Promise<void>)[] = [];
    for (const m of mounts) {
      passed("live folder: lease asked");
      try { lets.push(await m.lease(account)); } catch (e) {
        if (e instanceof LeaseLate) lets.push(e.letGo);
        o.log?.(`mount: ${m.computer}: ${e instanceof Error ? e.message : String(e)}`);
        // The command still runs; the bot is told why its files in that folder may have been refused this time.
        o.tell?.(session, leaseLateLine(m.computer));
      }
    }
    passed("live folder: leases held");
    return async () => {
      await Promise.all(lets.map((f) => f().catch(() => { /* logged by the mount */ })));
      if (key !== undefined) { o.holds(account, undefined); await o.releaseGrants?.(key); }
    };
  };
}

/** The engine's one leaser (set by the daemon where Windows mounts are wired; none: every command as before). */
let leaser: ((caller: Caller, account: string, command: string) => Promise<(() => Promise<void>) | null>) | undefined;
export function setWindowsMountLeaser(f: typeof leaser): void {
  leaser = f;
}
/** The fence's default `mountLease` (`win-fenced.ts`): never throws; a lease that can't be had leaves the command as
 *  it is (its opens there refused, said by the helper). */
export async function windowsMountLease(caller: Caller, account: string, command: string): Promise<(() => Promise<void>) | null> {
  if (leaser === undefined) return null;
  try { return await leaser(caller, account, command); } catch { return null; }
}
