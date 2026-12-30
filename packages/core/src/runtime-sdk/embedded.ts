import { embeddedHostPathProtection, validWalkStop, withWorkshopOpen, embeddedFileProtectionSupported, embeddedContextProtectionSupported, type EmbeddedHostPathProtection, type EmbeddedProtectionCapability } from "./embedded-path-protection";
import * as embeddedHostApi from "@waifucave/clover-agent-runtime/embedded-host";
import { isCompiledBinary } from "../build-kind";
import { threadThatLoads } from "../loaded-thread";
import { EMBEDDED_BEGINS, EMBEDDED_LOADED, EMBEDDED_SILENT_MS } from "./embedded-loaded";
import { hostStorageFloorDescriptor, registerHostStoragePolicyConsumer } from "./host-storage-fence";
// WS-23 (ruling R1): CHAT AND DISPATCH RUN THE MOSS RUNTIME EMBEDDED — one Bun Worker per session,
// inside `moss-core`. A-M1 (spec §3.3): CODE SESSIONS DO TOO. No session spawns the `winter` binary
// any more; it stays buildable as Winter's coding agent, which becomes an ACP agent (§9.3, lane K).
//
// WHY A WORKER AND NOT THE DAEMON'S MAIN THREAD. The runtime keeps its tool registry, MCP executors,
// advisor, child-engine factory and background-task table as module-level singletons — one per JS
// realm — and its Bash/Monitor tools spawn with `{...process.env}`. Two sessions in one realm would
// route each other's tool calls (session A's `mcp__moss__browser__browser` would travel B's wire).
// A Worker is still this process and this pid, but it is its own realm with its own `process.env`
// (the Worker's `env` option), and an uncaught throw in it reaches the daemon as an `error` event
// instead of killing it. What a Worker does NOT contain: an out-of-memory error or a native crash
// still takes the daemon down, and each live session costs ~70 MB of the daemon's memory.
//
// WHAT STAYS THE SAME. The Worker speaks the unchanged NDJSON frame stream through a
// `SpawnedRuntimeProcess` (`spawnEmbeddedWorker`, the SDK's host bridge), handed to `query()` as
// `Options.spawnClaudeCodeProcess` — the seam `create.ts`'s `spawnHookFor` was built around (P8b-1:
// "path (b) is a change to this one function's return value"). The projector, the approval bridge,
// `sdk_mcp_call` into the daemon's capability servers, hooks and messaging cannot tell the topologies
// apart. Every embedded session is still a `MossSession` incarnation, so credential eviction,
// idle reaping and resume work unchanged.
//
// CREDENTIALS. An embedded session still asks the daemon for every credential, exactly as a spawned
// child did: the wire carries only a locator (`authRef`), the Worker builds no Keychain store of its
// own, and `session-driver.ts`'s host-credential broker (`onCredentialResolve`, WS-25 §7) answers from
// the main thread against that session's allowlist. The Worker never reads the Keychain itself.
//
// PIDS. `pid` is `null` for an embedded session (WS-04 §1.1: hosts must not require one). Nothing on
// the daemon's MOSS-leg path reads a child pid (audited for WS-23: the router's pid reads are all on
// the official leg's supervisor; the daemon's own are its plugin supervisor and its own workflow
// runtime). The transcript lease is stamped with the pid, and every Worker shares the daemon's — which
// is why `exited` settles only once a Worker has CLOSED (after its engine returned), never earlier:
// `MossSession.open()` resumes only after the previous incarnation's iteration ends, and that
// ordering is the only thing keeping two engines off one transcript.
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createProcessGroupLedger, sweepProcessGroupLedger } from "./process-group-ledger";
import { SDK_VERSION, type SpawnedRuntimeProcess, type SpawnRuntimeOptions } from "@waifucave/clover-agent-sdk";
import { EMBEDDED_KILL_GRACE_MS, spawnEmbeddedWorker, type EmbeddedWorkerProcess, type EmbeddedWorkflowWorkerCommand, type SpawnEmbeddedWorkerOptions } from "@waifucave/clover-agent-runtime/embedded-host";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { WORKFLOW_WORKER_BRIDGE_FLAG } from "@waifucave/clover-agent-runtime/workflow-worker";
import { REQUIRED_WINTER_AGENT_SDK } from "./versions";
import { TurnWays } from "./model-plugins/turn-ways";
import { addressOfTurns, providerOfTurn } from "./model-plugins/websocket-switch";
import type { ConnectionSwitchedMessage, KeyReplacedMessage, TurnWayMessage } from "./turn-way-thread";
import type { RunnableSessionMode } from "../sessions/session-mode";

/** The modes that run embedded: every runnable mode (code since A-M1), Dispatch's child sessions included. */
export const EMBEDDED_MODES = ["chat", "dispatch", "code"] as const;

export function runsEmbedded(mode: RunnableSessionMode): boolean {
  return (EMBEDDED_MODES as readonly string[]).includes(mode);
}

/**
 * The Worker entry INSIDE the compiled binary: `packages/cli/src/embedded-worker.ts`, passed to
 * `compile:core` as a second entrypoint beside `src/main.ts`. Bun names an extra entrypoint by its
 * path relative to the entrypoints' common root, WITH its `.ts` extension, and resolves it against
 * the binary's own `$bunfs` root rather than the process cwd (measured on 1.3.14). This must stay a
 * PLAIN string: `new URL("./embedded-worker.ts", import.meta.url).href` hangs silently in a compiled
 * binary (WS-23 spike #1). `cli/test/compile-core.test.ts` pins the pairing with the script.
 */
export const COMPILED_EMBEDDED_WORKER_ENTRY = "./embedded-worker.ts";

/**
 * The argv token that selects the RUNTIME's workflow worker (`workflowWorkerMain`) in `moss-core`.
 *
 * Distinct from `__workflow-worker` on purpose: `cli/src/main.ts` routes ANY argv containing that
 * token to the daemon's OWN workflow worker (a different program with a different bridge), so the
 * runtime's default command — `process.execPath __workflow-worker --bridge`, correct for a `winter`
 * binary — would launch the wrong worker from inside `moss-core`. The embedded session is told to
 * use this token instead (`runtimeWorkflowWorkerCommand`), and `main.ts` routes it positionally.
 */
export const RUNTIME_WORKFLOW_WORKER_ARG = "__runtime-workflow-worker";

/** True inside `bun build --compile`'s single-file binary — the SDK's own test, applied to this module — or a binary
 *  whose main lives where a compiled one's does on any system (`isCompiledBinary`: `/$bunfs/`, or `B:\~BUN\` on Windows). */
export function isCompiledDaemon(main: string = typeof Bun !== "undefined" && typeof Bun.main === "string" ? Bun.main : ""): boolean {
  if (import.meta.url.includes("$bunfs")) return true;
  return isCompiledBinary(main);
}

/** Where to construct an embedded session's Worker from: the compiled entry, or this package's own file in dev. */
export function embeddedWorkerEntry(compiled: boolean = isCompiledDaemon()): string {
  // In dev an ABSOLUTE path: `new Worker(specifier)` resolves a relative one against the cwd there.
  return compiled ? COMPILED_EMBEDDED_WORKER_ENTRY : fileURLToPath(new URL("./embedded-worker-entry.ts", import.meta.url));
}

/**
 * The workflow worker command an embedded session is handed (see `RUNTIME_WORKFLOW_WORKER_ARG`).
 * Compiled: this binary, routed by `main.ts`. Dev/test: `bun` on this package's own entry file,
 * which self-executes (the SDK's dev default names the runtime's `main.ts` by `import.meta.url`,
 * which does not exist in an installed, dist-only package).
 */
export function runtimeWorkflowWorkerCommand(compiled: boolean = isCompiledDaemon(), execPath: string = process.execPath): EmbeddedWorkflowWorkerCommand {
  if (compiled) return { file: execPath, args: [RUNTIME_WORKFLOW_WORKER_ARG, WORKFLOW_WORKER_BRIDGE_FLAG] };
  return { file: execPath, args: [fileURLToPath(new URL("./runtime-workflow-worker-entry.ts", import.meta.url)), RUNTIME_WORKFLOW_WORKER_ARG, WORKFLOW_WORKER_BRIDGE_FLAG] };
}

/**
 * The typed refusal for an embedded session. Carries its own `code` so `session-driver.ts` forwards it
 * as the JSON-RPC error's `data.code` rather than re-describing it as a missing binary — an embedded
 * session needs no binary, and "set MOSS_RUNTIME_EXECUTABLE" would be the wrong advice.
 */
export class EmbeddedRuntimeUnavailable extends Error {
  readonly code = "embedded_runtime_unavailable" as const;
  constructor(message: string) {
    super(message);
    this.name = "EmbeddedRuntimeUnavailable";
  }
}

export interface EmbeddedVersions {
  /** `@waifucave/clover-agent-runtime`'s own `RUNTIME_VERSION` — what the Worker will run. */
  runtime: string;
  /** The wrapper's `SDK_VERSION` — what speaks to it on the daemon's side of the frame stream. */
  sdk: string;
  /** This build's pin (`REQUIRED_WINTER_AGENT_SDK`). */
  required: string;
}

export const LINKED_EMBEDDED_VERSIONS: EmbeddedVersions = { runtime: RUNTIME_VERSION, sdk: SDK_VERSION, required: REQUIRED_WINTER_AGENT_SDK };

/**
 * THE VERSION LOCK. The runtime, the wrapper and the pin must be one version: a spawned child is a
 * separate artifact the ladder already refuses when mismatched (`resolvePlatformPackageWinter`), but an
 * embedded runtime is linked straight into this binary, so a mismatched pair would run silently on a
 * frame protocol nobody tested together. A mismatch refuses EVERY embedded session typed (and is
 * logged once at boot) — never a fall back to the spawned binary (no silent fallback, the hard rule).
 */
export function embeddedVersionCheck(versions: EmbeddedVersions = LINKED_EMBEDDED_VERSIONS): EmbeddedRuntimeUnavailable | undefined {
  if (versions.runtime === versions.sdk && versions.sdk === versions.required) return undefined;
  return new EmbeddedRuntimeUnavailable(
    `the embedded MOSS runtime is ${versions.runtime}, the agent SDK wrapper is ${versions.sdk} and this build is pinned to ${versions.required} — ` +
      "every session runs the runtime in-process and refuses a mixed set; reinstall so all three agree",
  );
}

/**
 * How long `stop()` gives the embedded Workers, AFTER `runtimeSdk.dispose()` has ended every tracked
 * session, before it `terminate()`s the stragglers and closes the stores. Arithmetic, as
 * `SHUTDOWN_QUERY_GRACE_MS` is: the three sequential budgets must fit `DaemonSupervisor.gracefulExitTimeout`
 * (5.0 s) — 300 (query grace) + 600 (this) + 250 (`EMBEDDED_TERMINATE_WAIT_MS`) + 3500 (the runtime-state
 * drain) = 4650 < 5000, asserted
 * in `embedded.test.ts`. An ordinary embedded session has already finished by the time this starts
 * (the abort is milliseconds); the budget exists for one that cannot answer.
 */
export const EMBEDDED_SHUTDOWN_BUDGET_MS = 600;

/** After the budget, how long `shutdown()` waits for the terminated stragglers to close — part of the
 *  same arithmetic (WS-23 review M-2): 300 + 600 + 250 + 3500 = 4650 < 5000. */
export const EMBEDDED_TERMINATE_WAIT_MS = 250;

/** The daemon's registry of live embedded sessions — one per daemon, owned by `daemon.ts`. */
export interface EmbeddedSessionHost {
  /**
   * `workerProcess()`: one session in one new Worker, as a `SpawnedRuntimeProcess` for `query()`.
   * `kill()` aborts (process groups first, then the turn, then the engine unwinds) and ends stdin;
   * `terminate()` follows after a grace; `exited` settles when the Worker closes; `pid` is `null`.
   */
  spawn(options: SpawnRuntimeOptions, perCommand?: EmbeddedPerCommand): SpawnedRuntimeProcess;
  /** True only for a versioned SDK contract covering both file tools and context readers. */
  supportsProtectedPaths?(): boolean;
  /** Trusted host control: acknowledge subsequent file checks; false means context remains uncovered. */
  refreshProtectedPaths?(): Promise<boolean>;
  /** The person replaced or removed a provider's key: every session's thread lets go of the connections it opened to that
   *  provider with the old one, the idle ones now and a busy one after its answer. */
  keyReplaced(provider: string): void;
  /** The person switched a provider's connection off or on: it counts from each session's next step. */
  connectionSwitched(provider: string, off: boolean): void;
  /** The backend session ids (the runtime config's `sessionId`) that have a live Worker, oldest first. */
  live(): string[];
  /**
   * End every live Worker: `kill()` all, wait up to `budgetMs`, `terminate()` whatever is left, wait
   * for those to close. After it starts, `spawn` refuses. Idempotent; never rejects.
   */
  shutdown(budgetMs?: number): Promise<void>;
}

/** What `onLifecycle` observes: a Worker's engine was released (`start` sent), or the Worker closed. */
export interface EmbeddedLifecycleEvent {
  backendSessionId: string;
  event: "start" | "exited";
  /** Which Worker, in spawn order — so a test can pair each `start` with its own `exited`. */
  worker: number;
}

export interface EmbeddedSessionHostDeps {
  /** Trusted daemon home. Optional only for standalone transport fixtures. */
  home?: string;
  /** Trusted integration seam. Production detects the installed namespace capability. `null` stands for an SDK WITHOUT the capability (an older one), so the floor's
   *  refusal stays testable now that the installed SDK has it; production never passes it. */
  hostPathProtectionCapability?: EmbeddedProtectionCapability | null;
  /** Synthetic reviewed-contract seam. Production uses the independently accepted Core version. */
  acceptedContextCoverageVersion?: number;
  log?: (line: string) => void;
  /** Observer for tests (WS-23 review I-2): every engine start and every Worker close, in order. */
  onLifecycle?: (event: EmbeddedLifecycleEvent) => void;
  /** Test seam: a session's thread as `make` makes it, and how long it may take to load (`EMBEDDED_SILENT_MS`). */
  thread?: { make(real: () => Worker): Worker; silentMs: number; beginsMs?: number; endsMs?: number };
  /** Test seams; production derives both from `isCompiledDaemon()`. */
  workerEntry?: string;
  workflowWorkerCommand?: () => EmbeddedWorkflowWorkerCommand;
  killGraceMs?: number;
  /**
   * Test seam over `EMBEDDED_TERMINATE_WAIT_MS`: how long `shutdown()` waits for a `terminate()`d straggler to
   * close. Production keeps the constant (the supervisor's 5 s arithmetic above); an e2e that must see the
   * Worker's last write land before the stores close on a starved machine widens it, because past this wait
   * `stop()` goes on to close `runtime-state.db` and the straggler's iteration tail would find it closed.
   */
  terminateWaitMs?: number;
  /** Test seam over the SDK's `spawnEmbeddedWorker` (WS-24: a Worker whose orphans a test controls). */
  spawnWorker?: (options: SpawnEmbeddedWorkerOptions) => EmbeddedWorkerProcess;
  /** Test seam over `killProcessGroup` (WS-24). */
  killProcessGroup?: (pgid: number) => boolean;
  /**
   * A-M1 review S2: test seam over the process-group ledger's leader start-time reader (`ps -o lstart=`). The
   * ledger (`process-group-ledger.ts`) is kept only when `home` is set.
   */
  processStartedAt?: (pid: number) => string | null;
  /** Test seam over how often the ledger follows the live Workers' groups. Default `LEDGER_REFRESH_MS`. */
  ledgerRefreshMs?: number;
  /** Tests: the waits before each new try of a Worker's path-policy update (default `PROTECTED_PATH_RETRY_MS`). */
  protectedPathRetryMs?: readonly number[];
  /** The plugins bots built, every bot's (`provenance {by: "bot", bot}` in the registry's records), read at each Worker's
   *  start: a session whose own sandbox names one as a write root gets it opened in its host protection
   *  (`withWorkshopOpen`). Default none. */
  workshopFolders?: () => readonly string[];
  /** The engine's live mount points (lane XC), and nothing else: each Worker's host protection names them as walk stops, and the agent runtime
   *  holds NOTHING in a write root at or under one (the other computer's holder judges what is served there). So a stop is policy: only a
   *  folder the engine itself made and holds live (`LiveMounts.points()`), never a name from a listing or a folder anyone else can fill. A
   *  change is pushed to every live Worker (`refreshProtectedPaths`, called on `LiveMounts`' change). Default none. */
  walkStops?: (roots: readonly string[]) => readonly string[];
}

/** How often, while any Worker is live, the process-group ledger follows the Workers' reports (A-M1 review S2). */
export const LEDGER_REFRESH_MS = 1000;
/** The waits before each new try of a Worker's path-policy update; after the last, its session is ended. */
export const PROTECTED_PATH_RETRY_MS: readonly number[] = [100, 300, 900];

// --- WS-24: process groups a Worker leaves behind ------------------------------------------------------
//
// An embedded session's Bash/Monitor commands, stdio MCP servers, command hooks and workflow worker each
// run as their own process group (`setsid`), started from the session's Worker. The Worker's own
// teardown kills them -- but a Worker that is `terminate()`d while it spins (the kill grace ran out, or
// `shutdown()`'s budget did) or that crashes never runs that teardown, and the groups keep running with
// no parent that will ever reap them: `setsid` detached them from this process on purpose. The SDK
// (0.0.28+) mirrors each group's birth and end over the Worker channel, and `EmbeddedWorkerProcess`
// reports what is still live as `processGroups()` -- readable after `exited` settles, which is when the
// daemon SIGKILLs them (`-pgid`, the whole group). A healthy close leaves nothing listed (every removal is
// posted before the Worker's exit message), so this reaps exactly what a dead Worker orphaned.
//
// LIVE at this build's pin (0.0.28): `embeddedVersionCheck` refuses every embedded session on any other
// wrapper/runtime version, so production never actually runs the fallback below. The check stays
// FEATURE-DETECTED anyway (`processGroups` read off the object, never assumed) because the shape
// predates the pin -- 0.0.27's host bridge had no `processGroups()` and posted no such message; there,
// nothing is reported and nothing is reaped -- the pre-WS-24 behaviour, never an error.
//
// What cannot be reaped: a SIGKILLed child of a terminated Worker stays a zombie of this process (the
// Worker loop that would have waited on it is gone) -- it runs nothing and holds only its process-table
// slot. And the residual of any pid-based kill: a group that ended in the instant between its last
// message and this kill leaves an id the OS could hand to a NEW group leader; pids are not reused while
// any member of a group lives, so only that window remains.

/** The process groups `proc` reported live when its Worker closed -- `[]` on an SDK that predates the mirror. */
export function orphanedProcessGroupsOf(proc: SpawnedRuntimeProcess): number[] {
  const read = (proc as { processGroups?: unknown }).processGroups;
  if (typeof read !== "function") return [];
  let groups: unknown;
  try {
    groups = (read as () => unknown).call(proc);
  } catch {
    return [];
  }
  if (!Array.isArray(groups)) return [];
  // Never 0/1/negative (kill(2) would read them as "my group" or "every process"), never this
  // process's own id (as a group, that is the daemon itself).
  return groups.filter((g): g is number => Number.isInteger(g) && g > 1 && g !== process.pid);
}

/** SIGKILL the whole group `pgid`. `false` when it is already gone (or was never ours to signal). */
export function killProcessGroup(pgid: number): boolean {
  try {
    process.kill(-pgid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/**
 * The backend session a spawn argv's config runs, for the registry and the log — never anything else
 * from it. A RESUMED incarnation names it as `resume` (the daemon sets `Options.resume` and no
 * `sessionId`, so the wrapper mints a throwaway `sessionId` beside it — `mode-options.ts`); a fresh
 * one as `sessionId`.
 */
/** The session's own write roots (its sandbox's `filesystem.allowWrite`), from the config the SDK hands its Worker: the
 *  daemon's own query options, never the model's. None when it has no sandbox. */
function writeRootsOf(args: readonly string[]): string[] {
  const idx = args.indexOf("--config-json");
  try {
    const config = JSON.parse(args[idx + 1] ?? "") as { sandbox?: { filesystem?: { allowWrite?: unknown } } };
    const roots = config.sandbox?.filesystem?.allowWrite;
    return Array.isArray(roots) ? roots.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
}

/** Whether the engine gave the session no sandbox (`fence/open-level.ts`): its own word (`sandboxFromHost`), never a settings file's. */
function openOf(args: readonly string[]): boolean {
  try {
    const config = JSON.parse(args[args.indexOf("--config-json") + 1] ?? "") as { sandbox?: { enabled?: unknown }; sandboxFromHost?: unknown };
    return config.sandboxFromHost === true && config.sandbox?.enabled === false;
  } catch { return false; }
}

function sessionIdOf(args: readonly string[]): string {
  const idx = args.indexOf("--config-json");
  try {
    const config = JSON.parse(args[idx + 1] ?? "") as { sessionId?: unknown; resume?: unknown };
    if (typeof config.resume === "string") return config.resume;
    return typeof config.sessionId === "string" ? config.sessionId : "unknown";
  } catch {
    return "unknown";
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export function installedEmbeddedProtectionCapability(): EmbeddedProtectionCapability | undefined {
  const api = embeddedHostApi as unknown as Record<string, unknown>;
  if (api.HOST_CODE_PROTECTION_CONTRACT_VERSION !== 1 || api.HOST_CODE_PROTECTION_CAPABILITY !== "host-code-path-protection-v1") return undefined;
  const coverage = api.HOST_CODE_PROTECTION_COVERAGE as EmbeddedProtectionCapability["coverage"] | undefined;
  if (!coverage || !Array.isArray(coverage.fileTools)) return undefined;
  return { contractVersion: 1, capability: "host-code-path-protection-v1", coverage };
}
type ProtectedWorker = EmbeddedWorkerProcess & { updateHostCodeProtection?(policy: EmbeddedHostPathProtection): Promise<number> };
type ProtectedWorkerOptions = SpawnEmbeddedWorkerOptions & { hostCodeProtection?: EmbeddedHostPathProtection };

/** A session's per-command sandbox (agent runtime 0.0.99's `sandboxFor` across the embedded Worker): the whole settings
 *  for one shell spawn, asked of the host before it, and the hook that runs once its spawn is over. */
export type EmbeddedPerCommand = Pick<SpawnEmbeddedWorkerOptions, "sandboxFor" | "sandboxForEnded" | "sandboxForTimeoutMs">;


/** With the engine's own `MOSS_TMPDIR`, where it is set: the runtime keeps the session's temp folder under it. The engine names that folder as well
 *  (`runtimeSessionTemp`: a root of the session's sandbox, and what goes when the session is deleted), so both have to read the same. */
function withEngineTemp(options: SpawnRuntimeOptions): SpawnRuntimeOptions {
  const temp = process.env.MOSS_TMPDIR;
  if (!temp && process.platform !== "win32") return options;
  const env = { ...options.env };
  if (temp) env.MOSS_TMPDIR = temp;
  if (process.platform === "win32") {
    // The SDK stages both kinds of script from this Worker. Its os.tmpdir() reads
    // TEMP/TMP, not TMPDIR or MOSS_TMPDIR. The launcher finds the system compiler
    // and the Windows profile here, and gives the AppContainer its own private paths.
    const dir = tmpdir();
    env.TEMP = dir;
    env.TMP = dir;
    const system = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    if (system) env.SystemRoot = system;
    if (process.env.LOCALAPPDATA) env.LOCALAPPDATA = process.env.LOCALAPPDATA;
  }
  return { ...options, env };
}

export function createEmbeddedSessionHost(deps: EmbeddedSessionHostDeps = {}): EmbeddedSessionHost {
  const log = deps.log ?? ((): void => {});
  const capability = deps.hostPathProtectionCapability === null ? undefined : (deps.hostPathProtectionCapability ?? installedEmbeddedProtectionCapability());
  const fileProtection = embeddedFileProtectionSupported(capability);
  const contextProtection = embeddedContextProtectionSupported(capability, deps.acceptedContextCoverageVersion);
  // One revision counter for every policy handed out; each session's last policy by its content, so a Worker's update is
  // the same revision for the same paths and a higher one for any change (a bot's workshop opened or closed).
  let policyRevision = 0;
  let stopsDropped = false;
  const policyKeys = new Map<string, { key: string; revision: number }>();
  const currentPolicy = (sessionId = "", roots: readonly string[] = [], open = false): EmbeddedHostPathProtection | undefined => {
    if (!deps.home || !fileProtection) return undefined;
    let workshop: readonly string[] = [];
    try { workshop = deps.workshopFolders?.() ?? []; } catch { workshop = []; } // the records can't be read: none opened
    // A session with no sandbox: its file tools reach what its commands reach.
    const base: EmbeddedHostPathProtection = open ? { revision: 0, denyReadPaths: [], denyWritePaths: [] } : withWorkshopOpen(embeddedHostPathProtection(deps.home, 0), deps.home, roots, workshop);
    let stops: string[] = [];
    // The runtime refuses the WHOLE policy (every deny with it, and a session's start) over one stop it can't take: each is checked, and one it
    // can't take is left out (fewer stops is the safe direction: the runtime then holds its write roots as usual). The stops are the engine's
    // live mount points only (`daemon.ts`), never a name a bot can make.
    try {
      const named = [...new Set(deps.walkStops?.(roots) ?? [])];
      const taken = named.filter(validWalkStop);
      if (taken.length < named.length && !stopsDropped) { stopsDropped = true; log(`walk stops: ${named.length - taken.length} of ${named.length} left out (a spelling the agent runtime refuses)`); }
      stops = taken.sort();
    } catch { stops = []; } // none named: the runtime holds its write roots as usual
    const paths = stops.length === 0 ? base : { ...base, walkStops: Object.freeze(stops) };
    const key = JSON.stringify([paths.denyReadPaths, paths.denyWritePaths, stops]);
    const last = policyKeys.get(sessionId);
    let revision = last?.revision ?? 0;
    if (last?.key !== key) {
      if (policyRevision === Number.MAX_SAFE_INTEGER) throw new EmbeddedRuntimeUnavailable("host path-policy revision exhausted");
      revision = ++policyRevision;
      policyKeys.set(sessionId, { key, revision });
    }
    return Object.freeze({ ...paths, revision });
  };
  /** Each live Worker's own write roots (its session's sandbox, from the config the SDK hands it). */
  const rootsOf = new Map<EmbeddedWorkerProcess, readonly string[]>();
  const opens = new WeakSet<EmbeddedWorkerProcess>();
  const live = new Map<EmbeddedWorkerProcess, string>();
  // A-M1 review S2: first, what a dead daemon's sessions left running is killed (verified leaders only), and
  // from here on the live Workers' groups are written down under `<home>/run/` for the next boot to do the same.
  const killGroup = deps.killProcessGroup ?? killProcessGroup;
  const ledger = deps.home === undefined ? undefined : (() => {
    const ledgerDeps = { home: deps.home!, killGroup, log, ...(deps.processStartedAt === undefined ? {} : { startedAt: deps.processStartedAt }) };
    sweepProcessGroupLedger(ledgerDeps);
    return createProcessGroupLedger(ledgerDeps);
  })();
  let ledgerTimer: ReturnType<typeof setInterval> | undefined;
  const followLedger = (): void => {
    if (ledger === undefined) return;
    ledger.update([...live.keys()].flatMap((proc) => orphanedProcessGroupsOf(proc)));
    if (live.size === 0 && ledgerTimer !== undefined) { clearInterval(ledgerTimer); ledgerTimer = undefined; }
    else if (live.size > 0 && ledgerTimer === undefined) {
      ledgerTimer = setInterval(followLedger, deps.ledgerRefreshMs ?? LEDGER_REFRESH_MS);
      (ledgerTimer as { unref?: () => void }).unref?.();
    }
  };
  // WS-23 review I-2: the NEWEST Worker per backend session. Every Worker shares this process's pid,
  // so the transcript lease (pid-stamped, same-pid re-entrant) cannot keep two incarnations of one
  // session apart; this map is what does. The wrapper can end an iteration WITHOUT the Worker having
  // ended (a `ProtocolDecodeError` on an oversized frame throws out of `query()` while the engine is
  // still finishing its turn), after which `MossSession.open()` resumes at once.
  const newest = new Map<string, EmbeddedWorkerProcess>();
  let spawned = 0;
  let shuttingDown: Promise<void> | undefined;
  /** Sends each live Worker its current policy. A Worker that does not take it (its acknowledgment late, refused or mismatched) is asked again a
   *  few times with a short back-off, each time with the policy as it is THEN; one that still does not is ENDED (`kill()`, the session resumes on its
   *  next turn with the policy as it is): a Worker never goes on under a policy the engine no longer intends. Each Worker takes an update whole or
   *  keeps its old one whole. The call rejects when any Worker had to be ended. */
  const refreshProtectedPaths = async (): Promise<boolean> => {
    if (!currentPolicy()) return false;
    const backoff = deps.protectedPathRetryMs ?? PROTECTED_PATH_RETRY_MS;
    const failed: unknown[] = [];
    await Promise.all([...live.keys()].map(async proc => {
      const update = (proc as ProtectedWorker).updateHostCodeProtection;
      if (typeof update !== "function") throw new EmbeddedRuntimeUnavailable("embedded host path-policy channel unavailable");
      for (let attempt = 0; ; attempt++) {
        if (!live.has(proc)) return; // it ended meanwhile
        try {
          const policy = currentPolicy(live.get(proc), rootsOf.get(proc), opens.has(proc))!;
          const applied = await update.call(proc, policy);
          if (applied !== policy.revision) throw new EmbeddedRuntimeUnavailable("embedded host path-policy acknowledgment mismatched");
          return;
        } catch (err) {
          const wait = backoff[attempt];
          if (wait === undefined) {
            log(`a Worker didn't take its path policy after ${attempt + 1} tries (${err instanceof Error ? err.message : String(err)}): its session is ended rather than left on an old one`);
            proc.kill();
            failed.push(err);
            return;
          }
          await sleep(wait);
        }
      }
    }));
    // The Workers that took it are updated and the one that did not is ended; the refresh still says it failed (never "installed").
    if (failed.length > 0) throw failed[0];
    return contextProtection;
  };
  const unregisterStoragePolicyConsumer = deps.home ? registerHostStoragePolicyConsumer(async () => {
    if (!Object.values(hostStorageFloorDescriptor(deps.home!)).some(paths => paths.length)) return;
    const procs = [...live.keys()];
    if (await refreshProtectedPaths()) return; // complete accepted coverage: no abort/reincarnation
    // Partial/older SDK context readers remain uncovered. The live file-policy acknowledgment
    // never substitutes for their actual closure; no storage is provisioned before this settles.
    for (const proc of procs) proc.kill();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(procs.map(proc => proc.exited)),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new EmbeddedRuntimeUnavailable("embedded storage policy transition remains pending; existing Workers have not closed")), 1000); }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  }) : () => {};

  const assertUnprotectedSpawn = (options: SpawnRuntimeOptions): void => {
    // Core must enforce this itself: the installed older SDK may silently ignore new flags.
    // Full embedded containment remains an explicit unavailable topology, without binary fallback.
    if ((options as { requireHostFloor?: boolean }).requireHostFloor || options.command === "/usr/bin/sandbox-exec" ||
      (deps.home && Object.values(hostStorageFloorDescriptor(deps.home)).some(paths => paths.length) && !contextProtection)) {
      throw new EmbeddedRuntimeUnavailable("protected Cowork storage requires complete embedded file/context policy coverage; this embedded host is unavailable");
    }
  };
  const ways = new TurnWays(log);
  /** Each live session's thread. */
  const threads = new Map<EmbeddedWorkerProcess, Worker>();
  /** The addresses switched off since the engine started: a session that opens before its catalog says so is told as well. */
  const switchedOff = new Set<string>();
  const tellSwitch = (w: Worker, url: string, off: boolean): void => w.postMessage({ kind: "moss-connection-switched", url, off } satisfies ConnectionSwitchedMessage);
  /** A turn a session's thread sent itself: one of a provider that takes the WebSocket, at its own address, and no other. */
  const turnWay = (sessionId: string, m: TurnWayMessage): void => {
    const p = typeof m.url === "string" ? providerOfTurn(m.url) : undefined;
    if (p === undefined) return;
    ways.note(p.id, typeof m.conversation === "string" ? m.conversation : sessionId, (p.off || switchedOff.has(m.url)) && m.way?.over === "http" ? { over: "http", reason: "off" } : m.way);
  };
  const workerProcess = (options: SpawnRuntimeOptions, perCommand?: EmbeddedPerCommand): EmbeddedWorkerProcess => {
    assertUnprotectedSpawn(options);
    const sessionId = sessionIdOf(options.args);
    const worker = ++spawned;
    const prior = newest.get(sessionId);
    // A live predecessor is KILLED (aborted: its engine unwinds and returns) and the new Worker's
    // engine is HELD until that predecessor has closed — never two engines on one transcript.
    const predecessorExited = prior !== undefined && prior.state !== "closed" ? prior.exited : undefined;
    if (predecessorExited !== undefined) {
      log(`embedded session ${sessionId}: a new incarnation arrived while the previous Worker was still running — ending it before the new one starts`);
      prior!.kill();
    }
    const workflowWorkerCommand = (deps.workflowWorkerCommand ?? runtimeWorkflowWorkerCommand)();
    assertUnprotectedSpawn(options); // recheck after host preparation, at the actual SDK use point
    const roots = writeRootsOf(options.args);
    const open = openOf(options.args);
    const policy = currentPolicy(sessionId, roots, open);
    const needsBootstrapAck = !!policy && contextProtection && !!deps.home && Object.values(hostStorageFloorDescriptor(deps.home)).some(paths => paths.length);
    let releaseBootstrap!: () => void;
    const bootstrap = needsBootstrapAck ? new Promise<void>(resolve => { releaseBootstrap = resolve; }) : undefined;
    const startAfter = bootstrap ? Promise.all([bootstrap, predecessorExited ?? Promise.resolve()]) : predecessorExited;
    const began = performance.now();
    let loadedAt = began;
    // Only the current worker's receipts count. They never enter the runtime's stdout or the session history.
    let setting = "none", tick = false, aborted = false, prompted = false;
    let observed: Worker | undefined;
    let own: EmbeddedWorkerProcess | undefined;
    const observe = (w: Worker) => {
      observed = w;
      if (own !== undefined) threads.set(own, w);
      for (const url of switchedOff) tellSwitch(w, url, true);
      setting = "none";
      tick = aborted = prompted = false;
      const receive = ({ data }: MessageEvent) => {
        if (observed !== w || data?.kind !== "moss-opening") return;
        switch (data.step) {
          case "set_model": case "set_effort": case "set_permission_mode": setting = data.step; tick = false; break;
          case "tick": tick = true; break;
          case "abort": aborted = true; break;
          case "prompt": prompted = true; w.removeEventListener("message", receive); break;
        }
      };
      w.addEventListener("message", receive);
      w.addEventListener("message", ({ data }: MessageEvent) => { if ((data as { kind?: unknown } | null)?.kind === "moss-turn-way") turnWay(sessionId, data as TurnWayMessage); });
      return w;
    };
    const prepared: ProtectedWorkerOptions = {
      workerEntry: deps.workerEntry ?? embeddedWorkerEntry(),
      spawn: withEngineTemp(options),
      workflowWorkerCommand,
      killGraceMs: deps.killGraceMs ?? EMBEDDED_KILL_GRACE_MS,
      // (Another entry says nothing when it has loaded.)
      ...(deps.workerEntry !== undefined ? {} : { createWorker: (entry: string, env: Record<string, string>) => threadThatLoads(() => { const real = () => new Worker(entry, { env } as WorkerOptions); return observe(deps.thread?.make(real) ?? real()); }, {
        loaded: (m) => {
          if ((m as { kind?: unknown }).kind !== EMBEDDED_LOADED.kind) return false;
          loadedAt = performance.now();
          return true;
        }, silentMs: deps.thread?.silentMs ?? EMBEDDED_SILENT_MS,
        begins: { ...EMBEDDED_BEGINS, heard(m) {
          if (!EMBEDDED_BEGINS.heard(m)) return false;
          const now = performance.now();
          if (now - began > 500) log(`embedded session ${sessionId}: worker load ${Math.round(loadedAt - began)} ms, handshake ${Math.round(now - loadedAt)} ms`);
          return true;
        }, ...(deps.thread?.beginsMs === undefined ? {} : { silentMs: deps.thread.beginsMs }) }, ...(deps.thread?.endsMs === undefined ? {} : { endsMs: deps.thread.endsMs }), said: (line) => log(`embedded session ${sessionId}: ${line}`),
      }) }),
      ...(startAfter !== undefined ? { startAfter } : {}),
      ...(policy ? { hostCodeProtection: policy } : {}),
      // The session's per-command sandbox (lane XC's mounts; agent runtime 0.0.99 across the Worker): its callback, and
      // its end hook, run here in the host.
      ...(perCommand?.sandboxFor !== undefined ? { sandboxFor: perCommand.sandboxFor } : {}),
      ...(perCommand?.sandboxForEnded !== undefined ? { sandboxForEnded: perCommand.sandboxForEnded } : {}),
      ...(perCommand?.sandboxForTimeoutMs !== undefined ? { sandboxForTimeoutMs: perCommand.sandboxForTimeoutMs } : {}),
    };
    const proc = (deps.spawnWorker ?? spawnEmbeddedWorker)(prepared);
    own = proc;
    if (observed !== undefined) threads.set(proc, observed);
    live.set(proc, sessionId);
    rootsOf.set(proc, roots);
    if (open) opens.add(proc);
    followLedger(); // S2: starts following this Worker's groups
    newest.set(sessionId, proc);
    const onLifecycle = deps.onLifecycle;
    if (onLifecycle !== undefined) {
      // Registered AFTER spawnEmbeddedWorker's own continuation, so `start` is reported once it is sent.
      if (startAfter === undefined) onLifecycle({ backendSessionId: sessionId, event: "start", worker });
      else void startAfter.then(() => { if (live.has(proc)) onLifecycle({ backendSessionId: sessionId, event: "start", worker }); });
    }
    void proc.exited.then((exit) => {
      // WS-24: FIRST, before the registry lets go of it -- whatever the Worker left running is killed
      // the moment we know the Worker is gone (see "process groups a Worker leaves behind" above).
      const orphans = orphanedProcessGroupsOf(proc);
      if (orphans.length > 0) {
        const killed = orphans.filter((pgid) => killGroup(pgid)).length;
        log(`embedded session ${sessionId}: its Worker closed with ${orphans.length} process group(s) still running — killed ${killed}`);
      }
      live.delete(proc);
      threads.delete(proc);
      own = undefined;
      rootsOf.delete(proc);
      followLedger(); // S2: the reaped groups leave the ledger (and it is removed once no Worker lives)
      if (newest.get(sessionId) === proc) newest.delete(sessionId);
      onLifecycle?.({ backendSessionId: sessionId, event: "exited", worker });
      // One line for an abnormal end only — an ordinary session ends 0 on every idle reap. The code
      // and signal are all this says: the Worker's stderr reaches the wrapper's `stderr` option, never
      // this log (it can carry a provider's error text).
      if (exit.code !== 0) {
        const opening = !observed || prompted ? "" : `; worker ${worker} before first prompt: last setting received ${setting}, loop advanced ${tick}, abort received ${aborted}`;
        log(`embedded session ${sessionId} ended (code ${exit.code ?? "none"}${exit.signal !== null ? `, ${exit.signal}` : ""})${opening}`);
      }
    });
    if (needsBootstrapAck) {
      const update = (proc as ProtectedWorker).updateHostCodeProtection;
      if (typeof update !== "function") {
        proc.kill(); proc.terminate();
        throw new EmbeddedRuntimeUnavailable("embedded host path-policy bootstrap channel unavailable");
      }
      void Promise.resolve().then(() => update.call(proc, policy!)).then(revision => {
        if (revision !== policy!.revision) throw new Error("mismatched host path-policy bootstrap acknowledgment");
        releaseBootstrap();
      }).catch(() => {
        // Never reject startAfter: the SDK resumes after a rejected predecessor. Keep this
        // bootstrap unresolved and close the inert Worker, so no uncovered engine can start.
        log("embedded host path-policy bootstrap refused"); proc.kill(); proc.terminate();
      });
    }
    return proc;
  };

  return {
    supportsProtectedPaths: () => contextProtection,
    refreshProtectedPaths,
    spawn(options: SpawnRuntimeOptions, perCommand?: EmbeddedPerCommand): SpawnedRuntimeProcess {
      if (shuttingDown !== undefined) {
        // `create.ts`'s `trackQuery` already aborts a session started during shutdown; this is the
        // belt for the spawn itself, which would otherwise start a Worker nobody will ever end.
        throw new EmbeddedRuntimeUnavailable("the daemon is shutting down; no embedded session can start");
      }
      return workerProcess(options, perCommand);
    },
    keyReplaced(provider): void {
      const url = addressOfTurns(provider);
      if (url !== undefined) for (const w of threads.values()) w.postMessage({ kind: "moss-key-replaced", url } satisfies KeyReplacedMessage);
    },
    connectionSwitched(provider, off): void {
      const url = addressOfTurns(provider);
      if (url === undefined || switchedOff.has(url) === off) return;
      if (off) switchedOff.add(url);
      else switchedOff.delete(url);
      for (const w of threads.values()) tellSwitch(w, url, off);
    },
    live(): string[] {
      return [...live.values()];
    },
    shutdown(budgetMs: number = EMBEDDED_SHUTDOWN_BUDGET_MS): Promise<void> {
      if (shuttingDown !== undefined) return shuttingDown;
      unregisterStoragePolicyConsumer();
      shuttingDown = (async () => {
        const procs = [...live.keys()];
        if (procs.length === 0) return;
        for (const p of procs) p.kill();
        const all = Promise.all(procs.map((p) => p.exited));
        const finished = await Promise.race([all.then(() => true), sleep(budgetMs).then(() => false)]);
        if (finished) return;
        const stragglers = procs.filter((p) => p.state !== "closed");
        log(`${stragglers.length} embedded session(s) did not end within ${budgetMs} ms of shutdown — terminating`);
        for (const p of stragglers) p.terminate();
        // `terminate()` closes a Worker in milliseconds (measured ~50 ms even mid-spin); bounded anyway.
        await Promise.race([all, sleep(deps.terminateWaitMs ?? EMBEDDED_TERMINATE_WAIT_MS)]);
      })().catch(() => {});
      return shuttingDown;
    },
  };
}
