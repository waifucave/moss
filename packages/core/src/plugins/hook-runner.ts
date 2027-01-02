import { hookReadsStdinAsScript } from "@waifucave/moss-plugin-sdk";
import { noteSpawned } from "../auth/moss-caller";
import { outputOf } from "../platform/program-answer";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mossSharedRoots, pluginRunFilesReady, guardedPluginEnv, type PluginRunGuard } from "../registry/plugin-run";
import { fencedSpawn, pluginFenceAvailable, toolFence, type ProjectAccess } from "../registry/plugin-fence";
import { readyToStart, StartsInOrder } from "../registry/plugin-fence-thread";
import { windowsHookShell, type RunShell } from "../fence/spawn";
import { blocking } from "../loop-watch";
/**
 * HookRunner — pure process mechanics for ONE plugin hook invocation (Phase 4f design §Protocol,
 * plan Task 1). Spawns `sh -c <command>` (on Windows Git for Windows' bash, as the Bash tool's, never `sh` from the PATH) with the event JSON on stdin, races the exit against a
 * timeout, caps stdout/stderr, and maps the exit-code protocol (0=ok / 2=blocked+stderr-reason /
 * anything else=error) to a `HookResult`. This class NEVER throws — every path (spawn failure,
 * timeout, non-zero exit, stream-read failure) resolves a `HookResult`; callers (HookRegistry /
 * the engine facade, Tasks 2-3) can await it unconditionally.
 *
 * Deliberately has NO opinion on: which hooks run for an event, sequencing/short-circuiting
 * across multiple hooks, fail-open policy, or where results get injected (system-reminder vs.
 * blocked tool_result) — that's HookRegistry + the engine facade (Task 2/3).
 */

/** One hook, resolved to something directly spawnable — plugin id (for env/logging), the shell
 *  command from moss-plugin.json, the plugin's directory (cwd), and an optional per-hook
 *  timeout override (falls back to `DEFAULT_TIMEOUT_MS` below). */
export interface HookSpec {
  pluginId: string;
  command: string;
  cwd: string;
  timeoutMs?: number;
}

/** The JSON object written to the child's stdin. `event`/`sessionId`/`pluginId`/`ts` are common to
 *  every hook event; per-event extra fields (toolName, argsJson, stdout, ...) ride along via the
 *  index signature — callers building a payload for a specific event add those directly. */
export type HookEventPayload = {
  event: string;
  sessionId: string;
  pluginId: string;
  ts: number;
} & Record<string, unknown>;

export interface HookResult {
  status: "ok" | "blocked" | "error" | "timeout";
  reason?: string;
  stdout: string;
}

/** F2 (design doc): fail-open default — a hook that neither errors nor is given a manifest
 *  `timeoutMs` gets 10s before it's killed and treated as "timeout" (fail-open at the call site,
 *  not here — this class just reports the outcome). */
const DEFAULT_TIMEOUT_MS = 10_000;
/** What `HookRunner.run` keeps of a hook's stdout and stderr (the caps it hands `readCapped`); exported for the tests that pin them. */
export const STDOUT_CAP = 8192;
export const STDERR_CAP = 1024;

/**
 * Bounded, deadline-guarded stream collector (4f whole-branch C1). Replaces
 * `new Response(stream).text().slice(0, cap)` on the normal-exit path, which had two failure modes:
 *   (a) UNBOUNDED HANG — `.text()` reads to EOF, but a hook that backgrounds a process inheriting
 *       our stdout/stderr (`sleep 5 & …`, a daemon, …) keeps the pipe's write end open after `sh`
 *       exits, so EOF never arrives and the read blocks for the grandchild's whole lifetime. `sh`
 *       has already exited and the grandchild is reparented to launchd (we hold no pid), so killing
 *       is not an option — the fix is to STOP READING, not to kill.
 *   (b) UNBOUNDED MEMORY — `.text()` materializes the entire stream as one string before slicing;
 *       an unbounded producer (`yes … & …`) grows RSS without limit → daemon OOM.
 * This helper (1) accumulates at most `cap` bytes (decoded incrementally, TextDecoder streaming),
 * then cancels the reader and returns; (2) races the whole read against `deadlineMs` — on deadline
 * it cancels the reader and returns whatever was captured (partial-ok); (3) CATCHES every rejection
 * path internally (cancel / abandoned read / stream error). It NEVER throws and ALWAYS resolves a
 * string — an unhandled rejection here would reintroduce the daemon-crash class fixed in 04696ad.
 * `reader.cancel()` closes our read end, which is also what lets an orphaned flooding grandchild die
 * (it gets SIGPIPE on its next write). NB it cannot bound a *bounded* producer's peak RSS: Bun
 * eagerly drains+buffers a finite child's full stdout into memory before `proc.exited` resolves, so
 * that spike predates collection; this helper bounds the collected string (no second full-size copy)
 * and is the only thing that saves an UNBOUNDED producer or a grandchild-held pipe.
 */
/** INTERNAL: exported only so the tests can measure the cap on a stream of their own; nothing else calls it. */
export async function readCapped(stream: ReadableStream<Uint8Array> | null, cap: number, deadlineMs: number): Promise<string> {
  if (!stream) return "";
  // (Its program has ended: once nothing more comes, a pipe something else holds isn't waited for to the deadline.)
  const chunks = outputOf({ exited: Promise.resolve() }, stream, "a hook");
  let out = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  // The read loop is its own task so the deadline can win the race WITHOUT awaiting a stuck read().
  // Its body try/catches, so it resolves (never rejects) even on a stream error mid-read.
  const readLoop = (async () => {
    const decoder = new TextDecoder(); // UTF-8; {stream:true} keeps multibyte sequences intact across chunks
    try {
      for await (const value of chunks) {
        out += decoder.decode(value, { stream: true });
        if (out.length >= cap) break;
      }
    } catch {
      /* stream errored mid-read — keep whatever we already decoded */
    }
  })();

  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, deadlineMs); });
  try {
    await Promise.race([readLoop, deadline]);
  } catch {
    /* defensive — readLoop already swallows, but never let this throw */
  }
  if (timer !== undefined) clearTimeout(timer); // don't keep the event loop alive on the fast path

  // At the cap and at the end `outputOf` has let our read end go. At the deadline a read may still be stuck: it lets go itself within
  // its own bound (`MOST_LOOKS`), and is never awaited here.
  readLoop.catch(() => {});
  return out.slice(0, cap);
}

/** The argv a hook's command runs as: `sh -c` here, and on Windows the shell MOSS's own hooks use (`windowsHookShell`: Git for Windows' bash from its two fixed
 *  places, never found through the PATH; the Windows command prompt when there is none, which `fellBack` says). */
export function hookCommandFor(
  command: string,
  platform: NodeJS.Platform = process.platform,
  windows: () => { shell: RunShell; argv: (command: string) => string[] } = windowsHookShell,
): { cmd: string[]; fellBack: boolean } {
  if (platform !== "win32") return { cmd: ["sh", "-c", command], fellBack: false };
  const w = windows();
  return { cmd: w.argv(command), fellBack: w.shell === "cmd" };
}

export class HookRunner {
  private guard: PluginRunGuard | undefined;
  private readonly projectFor: ((pluginId: string, sessionId: string) => ProjectAccess | undefined) | undefined;
  /** A session's hooks start in the order of their events, though each waits for its own sandbox's profile. */
  private readonly order = new StartsInOrder();

  /** `guard`: MOSS's run files for plugin processes (the daemon's, in its run folder). Without it the runner writes
   *  its own into a fresh private temp folder on first use: a hook never runs unguarded (#234, F2).
   *  `projectFor`: the session's project folders for a hook of a plugin, and whether the plugin holds `project.write`
   *  (the controller's ruling after #345): readable always, writable with it, under the fence.
   *  `on`: whether the hook is still one of its event's, asked right before it starts; one whose plugin was turned off meanwhile isn't started. */
  constructor(guard?: PluginRunGuard, o: { on?: (spec: HookSpec, event: string) => boolean; projectFor?: (pluginId: string, sessionId: string) => ProjectAccess | undefined; noBash?: (sessionId: string) => void; shellFor?: (command: string) => { cmd: string[]; fellBack: boolean } } = {}) {
    this.guard = guard;
    this.projectFor = o.projectFor;
    this.on = o.on;
    this.noBash = o.noBash;
    this.shellFor = o.shellFor ?? ((command) => hookCommandFor(command));
  }

  private readonly on: ((spec: HookSpec, event: string) => boolean) | undefined;

  /** Told, once per session, that a hook ran in the Windows command prompt because Git for Windows' bash isn't on this PC. */
  private readonly noBash: ((sessionId: string) => void) | undefined;
  private readonly saidNoBash = new Set<string>();
  private readonly shellFor: (command: string) => { cmd: string[]; fellBack: boolean };

  /** The run files of its own, where none were given: being made (hooks that ask meanwhile share them). */
  private making: Promise<PluginRunGuard> | undefined;
  private makeGuard(): Promise<PluginRunGuard> {
    return (this.making ??= (async () => {
      try {
        const home = mkdtempSync(join(tmpdir(), "moss-hooks-"));
        return (this.guard = { files: await pluginRunFilesReady(join(home, "run"), { mossHome: home }) });
      } finally {
        this.making = undefined;
      }
    })());
  }

  async run(spec: HookSpec, payload: HookEventPayload): Promise<HookResult> {
    const startTime = Date.now(); // for the stream-read deadline below (remaining timeout budget)
    let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
    let place: ReturnType<StartsInOrder["take"]> | undefined;
    // Its stdin is the event's payload (prompts, tool results): a command that would read it as a script never runs
    // (`hookReadsStdinAsScript`, the manifest rule for MOSS's own hooks).
    const reads = hookReadsStdinAsScript(spec.command);
    if (reads !== undefined) return { status: "error", stdout: "", reason: `${reads}; a hook's stdin is its input, never a script` };
    try {
      // Under the fence (2f): its plugin's tree, its data and temp folders, the package managers' folders.
      const guard = this.guard ?? (await this.makeGuard());
      const held = guard.fence !== false && pluginFenceAvailable();
      const reach = () => {
        // A wrapper the user brought, with the grant on its install record, reaches any host (no proxy); others, its proxy.
        const open = guard.openNetwork?.(spec.pluginId) === true;
        const proxy = open ? undefined : guard.proxyFor?.(spec.pluginId);
        if (!held || guard.fence === false) return { proxy };
        const project = this.projectFor?.(spec.pluginId, payload.sessionId);
        const fenced = toolFence({ files: guard.files, shared: guard.shared ?? mossSharedRoots(), pluginRoot: spec.cwd, pluginId: spec.pluginId, ...(guard.fence?.userHome ? { userHome: guard.fence.userHome } : {}), name: `hook-${spec.pluginId}`, ...(project !== undefined ? { project } : {}), ...(proxy !== undefined ? { proxyPort: proxy.port } : {}), ...(open ? { openNetwork: true } : {}), ...(guard.picked ? { picked: guard.picked(spec.pluginId) } : {}) });
        return { proxy, fenced, fence: fenced.fence };
      };
      // The sandbox's profile is worked out off the engine's main thread, and what it is worked out from read once more right before the start.
      place = held ? this.order.take(payload.sessionId) : undefined;
      await place?.turn;
      const { ready: { proxy, fenced }, profile } = await readyToStart<ReturnType<typeof reach>>({ what: "plugin hook", who: spec.pluginId, read: reach, also: (r) => r.proxy?.env });
      if (place !== undefined && this.on?.(spec, payload.event) === false) return { status: "ok", stdout: "" };
      // A `bun` the hook's command starts runs with MOSS's config and load guard, held to the plugin's folder.
      // The hook's `bun` is the plugin Bun (#234's check 5, K1): its folder comes first on the PATH.
      const hookEnv = guardedPluginEnv(
        {
          ...process.env, MOSS_SESSION_ID: payload.sessionId, MOSS_PLUGIN_ID: spec.pluginId, MOSS_HOOK_EVENT: payload.event,
          ...(fenced !== undefined ? { ...fenced.env, ...(proxy?.env ?? {}) } : {}),
          PATH: [guard.files.bin, process.env.PATH].filter((p) => p !== undefined && p !== "").join(delimiter),
        },
        { pluginRoot: spec.cwd, ...guard },
      );
      // Fenced, through the spawn trampoline: its own TCC-responsible process (the controller's ruling after #345).
      const how = this.shellFor(spec.command);
      if (how.fellBack && !this.saidNoBash.has(payload.sessionId)) {
        this.saidNoBash.add(payload.sessionId);
        try { this.noBash?.(payload.sessionId); } catch { /* telling the person never fails a hook */ }
      }
      const spawned = fencedSpawn({ cmd: how.cmd, env: hookEnv, fence: fenced?.fence, files: guard.files, cwd: spec.cwd, ...(profile !== undefined ? { profile } : {}) });
      proc = blocking("plugin hook: its process started", () => Bun.spawn(spawned.cmd, {
        ...(spawned.cwd !== undefined ? { cwd: spawned.cwd } : {}),
        env: spawned.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      }));
      noteSpawned(proc.pid, proc.exited); // C-M1: never the user (the caller check)
    } catch (err) {
      // Spawn itself threw (e.g. `cwd` doesn't exist, `sh` missing) — never propagate, report it
      // the same shape as any other hook failure.
      return { status: "error", stdout: "", reason: err instanceof Error ? err.message : String(err) };
    } finally {
      place?.started();
    }

    // Fire-and-forget: write/end the stdin payload as a CONCURRENT task, not one the timeout race
    // below awaits. Bun's FileSink write()/end() are typed `number | Promise<number>` — a bare
    // `.catch()` can't chain on the sync-number fast path, so this async IIFE (whose `await`
    // normalizes both) is what reliably contains a rejection. If this write were awaited here
    // (pre-C3-fix), a non-draining-but-alive hook + a payload above the pipe-buffer threshold
    // (~512-600KB) would block it forever — BEFORE the race/timer below is ever constructed — so
    // the timeout would never fire and run() would hang unboundedly. Not awaiting it means the
    // race is always armed immediately, regardless of whether the write drains. A write blocked on
    // a hung hook gets unblocked when the timeout path SIGKILLs the child below: the pipe breaks,
    // the write rejects (EPIPE), and that rejection is caught right here — never an unhandled
    // rejection (C1 stays closed). A normal, well-behaved child still receives the full payload +
    // EOF, since write+end complete long before any realistic timeout fires.
    void (async () => {
      try {
        await proc.stdin.write(JSON.stringify(payload));
        await proc.stdin.end();
      } catch {
        // Child gone early (exit before reading stdin) or pipe closed by our own SIGKILL on
        // timeout — either way irrelevant to the outcome decided below; swallow it.
      }
    })();

    const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      proc.exited.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);
    // Fast path (process exited before the timer fired): clear it so it can't fire later and keep
    // the process/event-loop alive for no reason.
    if (timer !== undefined) clearTimeout(timer);

    if (timedOut) {
      try {
        // SIGKILL, not the default SIGTERM: a hook can trivially install `trap '' TERM` (or simply
        // ignore it) and a SIGTERM would then never actually stop it, leaving `await proc.exited`
        // below blocked forever and defeating the timeout entirely. SIGKILL cannot be trapped or
        // ignored. A timed-out hook gets no grace period — going straight to SIGKILL (rather than
        // TERM-then-KILL escalation) keeps this simple, which is the right tradeoff for v1.
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      // Don't resolve "timeout" until the process is actually dead — await its real exit rather
      // than trusting that kill() is synchronous/instantaneous.
      await proc.exited;
      return { status: "timeout", stdout: "" };
    }

    // Normal-exit collection (C1). `proc` has already exited (the race resolved with timedOut=false)
    // and proc.exitCode is set — so classification below is UNCHANGED. But the stdout/stderr streams
    // can still block to EOF if the hook backgrounded a process inheriting them (see readCapped's
    // doc). Deadline = the hook's OWN remaining timeout budget (floored at 500ms), so a normal fast
    // hook — whose streams are already closed — completes instantly, while a grandchild-held or
    // unbounded stream is abandoned after at most that budget with whatever was captured (partial-ok).
    // stdout+stderr are read CONCURRENTLY so a blocked pair costs one deadline, not two. A lost or
    // partial stderr on the blocked path just leaves `reason` undefined → "no reason given" downstream
    // (acceptable). readCapped never throws, so no try/catch is needed here.
    const readDeadline = Math.max(500, timeoutMs - (Date.now() - startTime));
    const [stdout, stderr] = await Promise.all([
      readCapped(proc.stdout, STDOUT_CAP, readDeadline),
      readCapped(proc.stderr, STDERR_CAP, readDeadline),
    ]);

    const exitCode = proc.exitCode;
    if (exitCode === 0) return { status: "ok", stdout };
    if (exitCode === 2) return { status: "blocked", stdout, reason: stderr.trim() || undefined };
    return { status: "error", stdout, reason: stderr.trim() || `exited with code ${exitCode}` };
  }
}
