// The registry's load-time build of a TypeScript client entry (the registry contract's client entries; spec §5.5): a
// plugin whose `client.entry` is `.ts`, `.tsx`, `.jsx`, `.mts` or `.cts` gets its client built into one ES module here,
// and the app's view of it (`UiPluginView.clientBuild`) names that module. Until it lands the plugin's parts don't
// mount; a build that fails leaves the plugin `invalid` with the bundler's message.
//
// * When: only for a plugin that holds the user's OK for this very tree (`okHash` is its `treeHash`; a development
//   folder's yes is that), is on, and is running or waiting (the states whose UI shows). Never for a plugin found,
//   refused or invalid, never at scan time. Built when it turns so; a development folder, whose tree changes with each
//   edit, rebuilds each time its tree hash changes. A tree that moves on while a build runs: that build is killed and
//   its result dropped.
// * Again: a build that failed on the plugin's own files stays failed for that tree. One that was given up (its time was over,
//   it couldn't start, it stopped without an answer) says nothing about the plugin: it is made again at once, the plugin going
//   on meanwhile, and given up again, by itself after `againMs` and then at growing gaps. The engine's start tries every one.
// * The child: the plugin Bun (`pluginBun`) running MOSS's builder bundle, with MOSS's bunfig, `--no-env-file`,
//   `--no-macros`, an empty staging folder as its working folder, an environment of its own (no variable of the
//   daemon's), and on macOS the plugin fence: reads the plugin's real folder, the bundle, its Bun and the bunfig;
//   writes the staging folder only; no network, no other program, no native code but Bun's. Elsewhere there is no
//   fence: the child is still a separate, killable process with the limits below.
// * Bounds (`CLIENT_BUILD_LIMITS`): 60 s, 1.5 GiB resident (a watchdog reads the child's RSS every 500 ms and kills it
//   above that; macOS enforces no address-space limit on a child), 4,000 input files and 64 MiB of them, 16 MiB out;
//   one build at a time per plugin, two at a time in all. A tree is built once it has been quiet 1 s, a plugin starts
//   at most one build in 3 s, and a new tree goes to the back of the line, so one plugin's churn (a development folder
//   saved over and over) never holds the slots. A failure serves nothing: the plugin's builds folder goes. Its reason
//   holds text only from the plugin's own files (`failureReason`): an error in a file outside it, or one naming no
//   file, is a fixed sentence, whatever the bundler said.
// * Backlog: on Linux and Windows the child runs unfenced today; it goes under those platforms' plugin fences when they
//   ship.
// * The cache: `<home>/cache/plugin-builds/<id>/<tree hash>/index.js` (a child's id with `/` written `--`), renamed
//   into place whole. Plugins can't reach it (the plugin fence denies the MOSS home), and bots neither read nor write
//   it. It is never trusted across runs: the folder is emptied when the daemon starts, and a plugin's builds go when it
//   is removed or its tree changes. What was built is held here, with the module's SHA-256, which the app checks before
//   it serves the file, so a file changed on disk after the build is never served.
// * The OK covers it: the tree hash the user OK'd is the source's; the module is derived, keyed by that tree hash and
//   this builder's version (`CLIENT_BUILDER_VERSION`), and never changes what was OK'd.
import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { afterLastWords } from "../platform/program-answer";
import { fileURLToPath } from "node:url";
import { ffiLib, ffiPtr } from "../platform/ffi";
import type { Unsubscribe } from "../contracts/common";
import type { PluginRecord, PluginRegistry } from "../contracts/plugin-registry";
import { plainNote } from "../plugin-host/card-yes";
import { sha256Hex, writeRunFile } from "../plugin-host/run-file";
import { isCompiledBinary } from "../build-kind";
import { fencedCommand, pluginFenceAvailable, type PluginFenceInput } from "./plugin-fence";
import { readyToStart } from "./plugin-fence-thread";
import { ensurePluginRunFiles, pluginRunFilesReady, verifyPluginBun } from "./plugin-run";
import { BUILT_CLIENT_FILE, CLIENT_BUILD_LIMITS, type ClientBuildJob, type ClientBuildResult } from "./client-build-run";
import { blocking } from "../loop-watch";

/** Bumped when the builder's output for the same source would differ: every build is made again. */
export const CLIENT_BUILDER_VERSION = 1;

/** A client entry the registry builds at load. */
export const BUILT_AT_LOAD = /\.(?:tsx?|jsx|[mc]ts)$/i;

/** What the app is told about a built client: the folder, the module's name in it, and its SHA-256 (hex). */
export interface ClientBuildRecord { base: string; file: string; sha256: string }

/** The builder bundle's source entry, and its embedded file's name in a compiled core. */
export const CLIENT_BUILDER_ENTRY = fileURLToPath(new URL("./client-build-main.ts", import.meta.url));
export const CLIENT_BUILDER_BUNDLE_FILE = "moss-plugin-builder.bundle";
const EMBEDDED_BUILDER = /^moss-plugin-builder(?:-[a-z0-9]+)?\.bundle$/;

/** The builder bundle's text: a compiled core's embedded one, or built from source. A compiled core without it can't
 *  build clients (its sources aren't there). */
export async function builderBundleText(o: { compiled?: boolean } = {}): Promise<string> {
  const files = (typeof Bun !== "undefined" ? (Bun.embeddedFiles as unknown as readonly { name?: string; bytes(): Promise<Uint8Array> }[]) : []).filter((f) => EMBEDDED_BUILDER.test(f.name ?? ""));
  if (files.length > 1) throw new Error(`the core embeds ${files.length} ${CLIENT_BUILDER_BUNDLE_FILE} files, not one`);
  if (files.length === 1) return new TextDecoder("utf-8", { fatal: true }).decode(await files[0]!.bytes());
  if (o.compiled ?? isCompiledBinary()) throw new Error(`this core was built without ${CLIENT_BUILDER_BUNDLE_FILE}, so it can't build a plugin's client: rebuild it with compile:core`);
  const result = await Bun.build({ entrypoints: [CLIENT_BUILDER_ENTRY], target: "bun", format: "esm", splitting: false, minify: false, sourcemap: "none", throw: false, ...{ macros: false } });
  if (!result.success || result.outputs.length !== 1) throw new Error(`the client builder didn't build: ${result.logs.map(String).join("; ")}`);
  return result.outputs[0]!.text();
}

/** Runs one job; the default starts the child (`childRunner`). */
export type ClientBuildRunner = (job: ClientBuildJob, signal: AbortSignal) => Promise<ClientBuildResult>;

/** The child: the plugin Bun running the builder bundle, fenced where there is a fence, killed past the bounds. */
export function childRunner(o: { mossHome: string; userHome?: string; bun?: string; timeoutMs?: number; maxRssBytes?: number; watchEveryMs?: number; fence?: boolean; log?: (line: string) => void }): ClientBuildRunner {
  let bundle: Promise<{ path: string; sha256: string }> | undefined;
  const runDir = join(o.mossHome, "run");
  const ready = () => (bundle ??= (async () => {
    const text = await builderBundleText();
    const dir = join(runDir, "plugin-builder");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, "builder.js");
    writeRunFile(path, text);
    return { path, sha256: sha256Hex(text) };
  })());
  return async (job, signal) => {
    const { path } = await ready();
    const stoppedEarly: ClientBuildResult = { ok: false, message: "the build was stopped: the plugin changed" };
    if (signal.aborted) return stoppedEarly;
    // With MOSS's own plugin Bun, its whole-file check is this job's `verifyPluginBun`, waited for before the child starts.
    const files = o.bun === undefined ? await pluginRunFilesReady(runDir, { mossHome: o.mossHome, verifyAtLaunch: true }) : ensurePluginRunFiles(runDir, { mossHome: o.mossHome });
    const bun = o.bun ?? (await verifyPluginBun(files));
    const cmd = [bun, `--config=${files.bunfig}`, "--no-env-file", "--no-macros", path];
    const fence: PluginFenceInput = {
      mossHome: o.mossHome, userHome: o.userHome ?? homedir(),
      // The bundle's own folder (it holds only the bundle; Bun reads the folder of what it runs).
      read: [job.root, dirname(path), files.bunfig, bun, dirname(bun)], write: [job.outDir], exec: "plugin", execs: [bun], fork: false, network: "none", noNativeCode: true,
    };
    // Its sandbox's profile is worked out off the engine's main thread; a build stopped meanwhile isn't started.
    let argv = cmd;
    if (o.fence !== false && pluginFenceAvailable()) {
      try {
        const { profile } = await readyToStart({ what: "plugin client build", who: "the builder", read: () => ({ fence }) });
        argv = fencedCommand(cmd, fence, process.platform, profile);
      } catch (e) {
        return { ok: false, message: `the build couldn't start: ${e instanceof Error ? e.message : String(e)}`, givenUp: true };
      }
      if (signal.aborted) return stoppedEarly;
    }
    const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: job.outDir, TMPDIR: job.outDir, LANG: "C.UTF-8", NODE_ENV: "production" };
    return await new Promise<ClientBuildResult>((resolve) => {
      const child = spawn(argv[0]!, argv.slice(1), { cwd: job.outDir, env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      let settled = false;
      const done = (r: ClientBuildResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(watch);
        signal.removeEventListener("abort", onAbort);
        if (child.exitCode === null) child.kill("SIGKILL");
        resolve(r);
      };
      const timeoutMs = o.timeoutMs ?? CLIENT_BUILD_LIMITS.timeoutMs;
      const timer = setTimeout(() => done({ ok: false, message: `the build took longer than ${Math.round(timeoutMs / 1000)} s and was stopped`, givenUp: true }), timeoutMs);
      const maxRss = o.maxRssBytes ?? CLIENT_BUILD_LIMITS.maxRssBytes;
      let unreadable = 0;
      const watch = setInterval(() => {
        if (child.pid === undefined) return;
        const kb = residentKb(child.pid);
        // A figure that can't be read is not "no limit": a build whose memory can't be seen for three looks in a row is stopped.
        if (!Number.isFinite(kb)) { if (child.exitCode === null && ++unreadable >= 3) done({ ok: false, message: "the build's memory use couldn't be read, so its memory limit couldn't be held, and it was stopped", givenUp: true }); return; }
        unreadable = 0;
        if (kb * 1024 > maxRss) done({ ok: false, message: `the build used more than ${Math.round(maxRss / 1024 / 1024)} MiB of memory and was stopped` });
      }, o.watchEveryMs ?? 500);
      const onAbort = () => done(stoppedEarly);
      signal.addEventListener("abort", onAbort);
      child.stdout.on("data", (b: Buffer) => {
        if (out.length < 64 * 1024) out += b.toString("utf8");
      });
      child.stderr.on("data", (b: Buffer) => {
        if (err.length < 8 * 1024) err += b.toString("utf8");
      });
      child.on("error", (e) => done({ ok: false, message: `the build couldn't start: ${e.message}`, givenUp: true }));
      afterLastWords(child, "a plugin's build", (code) => {
        const line = out.split("\n").find((l) => l.startsWith("{"));
        try {
          const r = line === undefined ? undefined : (JSON.parse(line) as ClientBuildResult);
          if (r !== undefined && typeof r.ok === "boolean") return done(r);
        } catch { /* below */ }
        if (err.trim() !== "") o.log?.(`plugins: the client builder said: ${plainNote(err).slice(0, 300)}`);
        done({ ok: false, message: `the build stopped (exit ${code ?? "by a signal"})`, givenUp: true });
      });
      // One that ends before it has read its job breaks the pipe: uncaught, that would end the engine. Its end says what happened.
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(job));
    });
  };
}

/** The folder of one plugin's builds (a child's id with `/` written `--`). */
export function pluginBuildsDir(mossHome: string, id: string): string {
  return join(clientBuildsRoot(mossHome), id.replace("/", "--"));
}
export function clientBuildsRoot(mossHome: string): string {
  return join(mossHome, "cache", "plugin-builds");
}

/** The tree hash as a folder name (`sha256:<hex>` → `<hex>`), and the builder's version with it. */
const hashDir = (treeHash: string) => `${treeHash.replace(/^sha256:/, "").replace(/[^a-zA-Z0-9]/g, "")}-v${CLIENT_BUILDER_VERSION}`;

export interface ClientBuildsOptions {
  mossHome: string;
  registry: Pick<PluginRegistry, "list" | "get" | "watch"> & {
    setBuildFailure(id: string, treeHash: string, reason: string | null): void;
    /** A tree that changed while the plugin's state didn't (a development folder's edit): `watch` doesn't name it. */
    watchTrees?(fn: (changed: { id: string }) => void): Unsubscribe;
  };
  run?: ClientBuildRunner;
  /** Builds at a time, in all. */
  concurrency?: number;
  /** A tree is built once it has been quiet this long (a development folder saved several times builds its last). */
  quietMs?: number;
  /** At most one build start per plugin in this long, so one plugin's churn can't hold the slots. */
  minGapMs?: number;
  /** How long after a build was given up twice it is tried again; then twice as long each time, an hour at most. */
  againMs?: number;
  log?: (line: string) => void;
  userHome?: string;
}

/** Whether a plugin's client is built at load now: an OK for this very tree, on, running or waiting, a TS entry. */
export function wantsClientBuild(r: PluginRecord): boolean {
  const entry = (r.manifest as { client?: { entry?: unknown } } | undefined)?.client?.entry;
  return typeof entry === "string" && BUILT_AT_LOAD.test(entry) && r.enabled && (r.state === "running" || r.state === "waiting")
    && r.treeHash !== undefined && r.okHash === r.treeHash;
}

interface Job { treeHash: string; abort: AbortController }

export class ClientBuilds {
  readonly #o: ClientBuildsOptions;
  readonly #run: ClientBuildRunner;
  readonly #built = new Map<string, { treeHash: string; record: ClientBuildRecord }>();
  readonly #jobs = new Map<string, Job>();
  readonly #queue: { id: string; treeHash: string; wantedAt: number }[] = [];
  readonly #lastStart = new Map<string, number>();
  /** The builds given up, by plugin: how often in a row for this tree, and the next try once it has been said. */
  readonly #givenUp = new Map<string, { treeHash: string; times: number; again?: ReturnType<typeof setTimeout> }>();
  #wake: ReturnType<typeof setTimeout> | undefined;
  readonly #listeners = new Set<(id: string) => void>();
  #running = 0;
  #closed = false;
  readonly #stop: Unsubscribe;

  constructor(o: ClientBuildsOptions) {
    this.#o = o;
    this.#run = o.run ?? childRunner({ mossHome: o.mossHome, ...(o.userHome !== undefined ? { userHome: o.userHome } : {}), ...(o.log !== undefined ? { log: o.log } : {}) });
    // Never trusted across runs: what an earlier run left goes.
    rmSync(clientBuildsRoot(o.mossHome), { recursive: true, force: true });
    const stopWatch = o.registry.watch(() => this.#sync());
    const stopTrees = o.registry.watchTrees?.(() => this.#sync());
    this.#stop = () => {
      stopWatch();
      stopTrees?.();
    };
    this.#sync();
  }

  /** The built client of this plugin's tree, once it has landed. */
  get(id: string, treeHash: string): ClientBuildRecord | undefined {
    const b = this.#built.get(id);
    return b !== undefined && b.treeHash === treeHash ? b.record : undefined;
  }

  /** Hears each plugin whose build landed (its view changes). */
  watch(fn: (id: string) => void): Unsubscribe {
    this.#listeners.add(fn);
    return () => void this.#listeners.delete(fn);
  }

  /** Every build in flight and queued, for a test's wait. */
  async settled(): Promise<void> {
    while (this.#running > 0 || this.#queue.length > 0) await new Promise((r) => setTimeout(r, 20));
  }

  close(): void {
    this.#closed = true;
    if (this.#wake !== undefined) clearTimeout(this.#wake);
    this.#stop();
    for (const j of this.#jobs.values()) j.abort.abort();
    for (const g of this.#givenUp.values()) clearTimeout(g.again);
    this.#queue.length = 0;
  }

  #sync(): void {
    if (this.#closed) return;
    const want = new Map<string, string>();
    for (const r of this.#o.registry.list()) if (wantsClientBuild(r)) want.set(r.id, r.treeHash!);
    // What no longer wants this build: its job stopped, its result and its folder gone.
    for (const [id, job] of this.#jobs) if (want.get(id) !== job.treeHash) job.abort.abort();
    for (let i = this.#queue.length - 1; i >= 0; i--) if (want.get(this.#queue[i]!.id) !== this.#queue[i]!.treeHash) this.#queue.splice(i, 1);
    for (const [id, b] of this.#built) {
      if (want.get(id) === b.treeHash) continue;
      this.#built.delete(id);
      rmSync(b.record.base, { recursive: true, force: true });
    }
    for (const [id, treeHash] of want) {
      if (this.#built.get(id)?.treeHash === treeHash || this.#jobs.get(id)?.treeHash === treeHash || this.#queue.some((q) => q.id === id && q.treeHash === treeHash)) continue;
      // A new tree goes to the back: the other plugins' builds come first.
      this.#queue.push({ id, treeHash, wantedAt: Date.now() });
    }
    this.#next();
  }

  /** Starts what may start: the first in line whose tree has been quiet `quietMs`, whose plugin has no build running
   *  and started none in `minGapMs`; wakes again when the next one may. */
  #next(): void {
    if (this.#wake !== undefined) {
      clearTimeout(this.#wake);
      this.#wake = undefined;
    }
    const max = this.#o.concurrency ?? 2;
    const quiet = this.#o.quietMs ?? 1_000;
    const gap = this.#o.minGapMs ?? 3_000;
    const readyAt = (q: { id: string; wantedAt: number }) => Math.max(q.wantedAt + quiet, (this.#lastStart.get(q.id) ?? -Infinity) + gap);
    while (!this.#closed && this.#running < max) {
      const now = Date.now();
      const i = this.#queue.findIndex((q) => !this.#jobs.has(q.id) && readyAt(q) <= now);
      if (i < 0) break;
      const { id, treeHash } = this.#queue.splice(i, 1)[0]!;
      this.#lastStart.set(id, now);
      void this.#build(id, treeHash);
    }
    if (this.#closed || this.#running >= max) return;
    const waiting = this.#queue.filter((q) => !this.#jobs.has(q.id)).map(readyAt);
    if (waiting.length > 0) this.#wake = setTimeout(() => this.#next(), Math.max(0, Math.min(...waiting) - Date.now()) + 5);
  }

  async #build(id: string, treeHash: string): Promise<void> {
    const r = this.#o.registry.get(id);
    if (r === undefined || !wantsClientBuild(r) || r.treeHash !== treeHash) return;
    const entry = (r.manifest as { client: { entry: string } }).client.entry;
    const abort = new AbortController();
    this.#jobs.set(id, { treeHash, abort });
    this.#running++;
    const dir = pluginBuildsDir(this.#o.mossHome, id);
    const staging = join(dir, `.staging-${crypto.randomUUID()}`);
    let result: ClientBuildResult;
    try {
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      const running = this.#run({ root: r.folder, entry, outDir: staging, home: this.#o.userHome ?? homedir(), user: userInfo().username }, abort.signal);
      // The gap to the next counts from here, where the build has really started: on a busy computer the folder made above can take a while.
      this.#lastStart.set(id, Date.now());
      result = await running;
    } catch (e) {
      result = { ok: false, message: `the build couldn't run: ${e instanceof Error ? e.message : String(e)}`, givenUp: true };
    } finally {
      this.#running--;
      this.#jobs.delete(id);
    }
    try {
      // The tree moved on, or the plugin went: nothing of this build is kept or said.
      const now = this.#o.registry.get(id);
      if (abort.signal.aborted || this.#closed || now === undefined || now.treeHash !== treeHash || !wantsClientBuild(now)) return;
      if (!result.ok) {
        this.#o.log?.(`plugins: ${id}'s client didn't build: ${plainNote(result.message).slice(0, 300)}`);
        // Nothing of this plugin's is kept: its builds' folder goes with the staging one.
        this.#built.delete(id);
        rmSync(dir, { recursive: true, force: true });
        const last = this.#givenUp.get(id);
        clearTimeout(last?.again);
        this.#givenUp.delete(id);
        if (result.givenUp === true) {
          const g: { treeHash: string; times: number; again?: ReturnType<typeof setTimeout> } = { treeHash, times: last?.treeHash === treeHash ? last.times + 1 : 1 };
          this.#givenUp.set(id, g);
          if (g.times === 1) return void this.#queue.push({ id, treeHash, wantedAt: Date.now() });
          g.again = setTimeout(() => this.#o.registry.setBuildFailure(id, treeHash, null), Math.min((this.#o.againMs ?? 5 * 60_000) * 2 ** (g.times - 2), 60 * 60_000));
          (g.again as { unref?: () => void }).unref?.();
        }
        this.#o.registry.setBuildFailure(id, treeHash, `its client didn't build: ${plainNote(result.message)}`);
        return;
      }
      this.#givenUp.delete(id);
      const final = join(dir, hashDir(treeHash));
      rmSync(final, { recursive: true, force: true });
      renameSync(staging, final);
      const before = this.#built.get(id);
      if (before !== undefined && before.record.base !== final) rmSync(before.record.base, { recursive: true, force: true });
      this.#built.set(id, { treeHash, record: { base: final, file: BUILT_CLIENT_FILE, sha256: result.sha256 } });
      this.#o.log?.(`plugins: ${id}'s client built (${result.bytes} bytes)`);
      for (const fn of this.#listeners) fn(id);
    } finally {
      rmSync(staging, { recursive: true, force: true });
      this.#next();
    }
  }
}

/** The resident memory of `pid` in KiB, or NaN when it can't be read. Windows has no `/bin/ps` (spawning it threw out of the interval and
 *  ended the daemon, measured on a runner), and a `tasklist` spawn would block the daemon's loop twice a second and print in the OEM code
 *  page: the working set comes from the OS itself (`K32GetProcessMemoryInfo`), with no child and no text to parse. */
function residentKb(pid: number): number {
  try {
    if (process.platform === "win32") {
      const lib = ffiLib("client-builds-k32", "kernel32.dll", {
        OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
        CloseHandle: { args: ["u64"], returns: "i32" },
        K32GetProcessMemoryInfo: { args: ["u64", "ptr", "u32"], returns: "i32" },
      });
      if (lib === null) return Number.NaN;
      // Some Windows versions want PROCESS_VM_READ beside the limited query right for K32GetProcessMemoryInfo: both where the process allows
      // them, the limited right alone where it doesn't.
      let h = BigInt(lib.OpenProcess!(0x1010 /* PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ */, 0, pid) as number | bigint);
      if (h === 0n) h = BigInt(lib.OpenProcess!(0x1000, 0, pid) as number | bigint);
      if (h === 0n) return Number.NaN;
      try {
        const counters = Buffer.alloc(72); // PROCESS_MEMORY_COUNTERS on 64-bit Windows: WorkingSetSize at 16
        counters.writeUInt32LE(72, 0);
        if ((lib.K32GetProcessMemoryInfo!(h, ffiPtr(counters), 72) as number) === 0) return Number.NaN;
        return Number(counters.readBigUInt64LE(16) / 1024n);
      } finally { lib.CloseHandle!(h); }
    }
    const ps = blocking("process memory (child process)", () => Bun.spawnSync(["/bin/ps", "-o", "rss=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" }));
    return Number(new TextDecoder().decode(ps.stdout).trim());
  } catch { return Number.NaN; }
}
