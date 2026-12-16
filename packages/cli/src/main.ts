import { beginUpdatedBoot, bootWasGood, coreTargetOf, GOOD_BOOT_MS, healFromOld, oldBinary, SelfUpdater, superviseTarget, updateWatched } from "./self-update";
import { makeV1CliCall } from "./v1-call";
import { daemonBunVersion, ensurePluginBun, serverPluginBun } from "./plugin-bun-install";
import { ensureServerPlugins, PluginsLock, recoverServerPlugins, serverPluginsDir, stageServerPlugins } from "./plugins-install";
import { migrateEarlierLayout, parseServerArgs, profileNote, serverBinary, serverInstall, serverUninstall, SERVER_USAGE } from "./server-install";
import { basename, dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { existsSync, readFileSync, mkdirSync, realpathSync } from "node:fs";
import { resolveMossHome, isDefaultMossHome, OtherInstallHomeRefused, KeychainSecretStore, startDaemon, stopWithin, TOKEN_NAMES, loadSettings, CORE_VERSION, runWorkflowSubprocess, runAutomationWorker, AUTOMATION_WORKER_ARG, processSatisfiesRequirement, runRuntimeWorkflowWorker, RUNTIME_WORKFLOW_WORKER_ARG, runRuntimeStateProbe, runRuntimesProbe, keychainUnlocked, processStartSecondsViaSysctl, runEmbeddedProbe, runDevKeychainAdopt, DEV_KEYCHAIN_ADOPT_ARG, resolveMossProfile, splitTag, sdkLocalMcpServers, installMossProcessIdentity, hostExecutable, loginEnable, loginDisable, loginRemove, loginStatus, enableWouldChangeNothing, disableWouldChangeNothing, liveLoginOsDeps, superviseLoop, UPDATE_RESTART_EXIT_CODE, readInstallMarker, writeInstallMarker, removeInstallMarker, updatesItself, startDaemonThroughOs, windowsUserSid, windowsProfilePath, stopDaemonCleanly, stopThroughOs, mossCall, checkDaemonServer, processImage, spawnDisclaimed, bunRunner, resolveEndpoint, endpointPresent, endpointAnswers, tlsEnvRefusal, TLS_ENV_REFUSAL_EXIT, DIST_BUILD, rawEnvironment, homeRefusal, homeItemLinksWin, linkAdvice, type LoginSpec, type LoginStatus, type LoginOsDeps, type Runner, type DaemonRun, type DaemonStartResult, dyldRefusal, testBuildStartRefusal, testKeychainRefusal, loadBundledManifest, loadPrebuiltHostBundles, runEngineInstall, runEngineReset, ENGINE_INSTALL_USAGE, ENGINE_RESET_USAGE, ENGINE_BUILD, runErase, dropMossOsItems, openMossSecretStore, keychainService, tombstoneProblem, printAndOpenUrl, installUnhandledRejectionGuard } from "@waifucave/moss-core";
import type { CredentialRow, SecretStore, Settings } from "@waifucave/moss-core";
import { endHostTask, existsOutside, loginRefresh } from "@waifucave/moss-core";
import { METHODS, type ApprovalPolicy, type Task } from "@waifucave/moss-protocol";
import { POLICY_ORDER } from "./tui/policy-order";
import { policySwitchNotes } from "./tui/policy-switch-notes";
import { toolHeadFor } from "./tui/format";
import { MossClient } from "./client";
import { checkCodeSession, filterCodeSessions, sessionModeMarker, sessionRuntimeMarker } from "./session-mode";
import { applyEvent, isStalled, type WatchdogState } from "./watchdog";
import { declineElicitationHeadless, HeadlessElicitationGate, type HeadlessCardEvent } from "./elicitation";
import { streamAction } from "./stream-state";
import { updateSubagents, type CliSubagent } from "./subagent-state";
import { decodeKey, footerKeyAction } from "./keys";
import {
  DIM,
  RESET,
  SPINNER_FRAMES,
  NONTTY_TASK_LINE,
  NONTTY_SPAWN_LINE,
  NONTTY_FINISH_LINE,
  agentFinishLines,
  agentSpawnLine,
  renderAgentsFooter,
  renderModeBar,
  renderStatusLine,
  renderTaskBlock,
  physicalRows,
  trackLineStart,
  truncateStatusLine,
  turnSummaryLine,
  upsertTask,
  type FooterSelection,
} from "./task-block";
import {
  revokePluginTokenBestEffort,
  pluginTokenIdsFor,
  runPluginInstallRoute, runPluginUninstallRoute, runPluginSetEnabledRoute, runPluginUpdateRoute,
  runPluginListRoute, runPluginMarketplaceAddRoute, runPluginMarketplaceRemoveRoute,
  runPluginMarketplaceListRoute, runPluginMarketplaceUpdateRoute,
  renderPluginInstallOutcome, renderPluginUninstallOutcome, renderPluginSetEnabledOutcome,
  renderPluginUpdateOutcome, renderPluginListOutcome, renderPluginMarketplaceAddOutcome,
  renderPluginMarketplaceRemoveOutcome, renderPluginMarketplaceListOutcome, renderPluginMarketplaceUpdateOutcome,
  type PluginDoor,
} from "./plugin-cli";
import { PRINT_USAGE, checkPrintModelOffline, createPrintSession, parsePrintArgs, type PrintModel } from "./print-model";
import { parseModelArgs, validateEffort, validateModelTag, internalProviderNote, validateAdvisorSlug, renderModelListing, modelDisplayWithHint, type ModelListingRow } from "./model-cli";
import {
  runMcpAddRoute, runMcpAddJsonRoute, runMcpRemoveRoute, runMcpRenameRoute, runMcpGetRoute,
  renderMcpAddOutcome, renderMcpRemoveOutcome, renderMcpRenameOutcome, renderMcpGetOutcome,
  runMcpLoginRoute, runMcpLogoutRoute, runMcpSetSecretRoute, renderMcpAuthOutcome, mcpAuthNote, type McpAuthDeps,
  runMcpPermissionsRoute, renderMcpPermissionsOutcome,
} from "./mcp-cli";
import { formatElapsed, formatTokens } from "./task-display";
import { formatRoutineDetail } from "./routines-cli";
import { runAgentsCommand } from "./agents-cli";
import { mountAgents } from "./tui/agents-view";
import { MEMORY_USAGE, formatDeleted, formatFactDetail, parseMemoryArgs, runMemoryRoute } from "./memory-cli";
import { COWORK_CLI_USAGE, resolveCoworkArgs, runCoworkRoute, formatCoworkResult, coworkErrorMessage, parseCoworkSessionArgs, runCoworkSessionRoute, type CoworkCliRoute, type CoworkSessionCliRoute } from "./cowork-cli";
import { answerPrompt, formatOptionLines, freeTextHintLine, isFreeTextQuestion, isOtherChoice, otherMenuLine, parseQuestionAnswer, questionOptions } from "./questions";
import { parsePlanResponse } from "./plan-response";
import { ShellCardQueue, approvalPromptLine, approvalResolvedHow } from "./shell-cards";
import { legacyFilesDoctorLine, sdkHomeDoctorSection } from "./doctor-legacy-files";
import { makeEventBridge, type EventBridge } from "./tui/event-bridge";
import { COMPUTER_WAKE_CLIENT_NAME, endedWords, stoppedWords, waitingWords, type ArmedWakeFacts } from "./wake-words";
/** A build define (`compile:core`: false; `verify:fd-receiver`: true): the plugin-run probe route (#234). */
declare const MOSS_PLUGIN_RUN_PROBE: boolean | undefined;

const AQUA = "\x1b[38;2;53;214;232m";

/** WS-20: best-effort `splitTag` for DISPLAY only — the daemon-side producer of a `model`/`.id`
 *  string may not have migrated to the tag shape yet on an older/partially-migrated settings.json
 *  (L3.1 was schemas only), so this never throws: a non-tag-shaped value prints as-is rather than
 *  crashing a status/listing command. Never used on a WRITE path — `moss model <tag>` validates
 *  the tag shape itself (`validateModelTag`) and refuses outright rather than tolerating a bare id. */
function modelIdOf(m: string): string {
  try {
    return splitTag(m).modelId;
  } catch {
    return m;
  }
}
function providerIdOf(m: string): string | undefined {
  try {
    return splitTag(m).providerId;
  } catch {
    return undefined;
  }
}

/** A raw-mode control-key listener (2e-iii-b Task 6) that owns stdin ONLY while a turn is running
 *  on a TTY (esc-interrupt, shift+tab policy cycle, ↑/↓/Enter footer selection — see §0/§4/§7).
 *  It yields cleanly to any COOKED-mode line reader (readLine/askYesNo, and the y/N approval read)
 *  via a suspend/resume counter: those need line-buffered stdin, so while any of them holds it the
 *  raw handler detaches and cooked mode is restored, then re-attaches when they're done (if a turn
 *  is still running). `activeKeyListener` is the module-level handle those readers reach for — null
 *  outside a turn and on non-TTY, so their suspend/resume calls are safe no-ops there (this is what
 *  keeps the non-TTY `-p` path byte-unchanged). */
interface KeyListener {
  beginTurn(): void; // a turn started → we want the raw handler on
  endTurn(): void; // the turn ended → detach (the composer read owns cooked stdin next)
  suspend(): void; // a cooked-mode reader is taking stdin — detach + restore cooked mode
  resume(): void; // that reader finished — re-attach iff a turn is still running and nobody else holds it
  destroy(): void; // final teardown — detach, restore cooked mode, pause stdin
}
let activeKeyListener: KeyListener | null = null;
// Set synchronously (then reset on the next microtask) by the pending-approval stdin reader (the
// `process.stdin.on("data", …)` installed in run() when approvals are possible) for the exact "data"
// dispatch of a chunk it consumes as a y/N answer. A concurrently-active readLine() — the idle
// composer "› " read, or an ask_user answer read — shares that SAME "data" event, so without this it
// would ALSO submit the chunk as input: a background-agent approval answered while the composer sits
// idle both resolves the approval AND sends "y" as a chat message, starting a spurious turn (the
// live-gate scout bug). LOAD-BEARING INVARIANT: that approval reader is installed once at startup, so
// it is always EARLIER in stdin's listener array than any per-call readLine() onData; Node fires
// "data" listeners in registration order, so the approval reader sets this flag before readLine()
// checks it. Moving/reordering that registration (or making it per-turn) silently reintroduces the
// double-consume with NO test failure — keep it installed before the composer loop.
let approvalConsumedChunk = false;

/** True for exactly the span of the chat composer's `readLine("› ")` call (final-review Finding 1).
 *  readLine() writes its prompt text directly to stdout, bypassing `emit()`'s tracking, so the
 *  closure-local `atLineStart` a repaint would consult is stale-true for the whole wait — an event
 *  arriving mid-composer (bg_task_output from a still-running background task, task_updated from a
 *  co-attached window, …) would otherwise look "safe" to `repaintBlockIfSafe` and paint/erase the
 *  pinned block right under the live prompt, corrupting it. `repaintBlockIfSafe` below is the ONLY
 *  place this is checked — gating it is sufficient to keep the whole erase/repaint cycle inert
 *  during the composer (see the comment on that function), so events can still update state and
 *  emit() can still print transcript text (which just scrolls the prompt down, harmlessly) while
 *  this is true. Module-level (not a runTurnSession local) only because that's where the flag is
 *  read from; it's set/cleared from inside runTurnSession's chat loop, the sole writer. */
let composerActive = false;

function makeKeyListener(onChunk: (chunk: Buffer) => void): KeyListener {
  let attached = false; // raw "data" handler currently on stdin
  let wantActive = false; // a turn is running → we WANT the raw handler on
  let suspendDepth = 0; // cooked-mode readers currently holding stdin (counter, not bool: readLine + a queued approval can both hold it)
  let destroyed = false;
  const handler = (chunk: Buffer) => onChunk(chunk);
  // Reconcile the desired attach state after any input to the four levers above. The raw handler
  // is on iff a turn wants it, no cooked reader holds stdin, we're not torn down, and we're a TTY.
  function sync(): void {
    const shouldAttach = wantActive && suspendDepth === 0 && !destroyed && process.stdin.isTTY;
    if (shouldAttach && !attached) {
      process.stdin.setRawMode(true);
      process.stdin.on("data", handler);
      process.stdin.resume();
      attached = true;
    } else if (!shouldAttach && attached) {
      process.stdin.off("data", handler);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      attached = false;
    }
  }
  return {
    beginTurn() { wantActive = true; sync(); },
    endTurn() { wantActive = false; sync(); },
    suspend() { suspendDepth++; sync(); },
    resume() { if (suspendDepth > 0) suspendDepth--; sync(); },
    destroy() {
      destroyed = true; wantActive = false; sync();
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
    },
  };
}

async function readSecret(promptText: string): Promise<string> {
  process.stdout.write(promptText);
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.resume();
  let buf = "";
  try {
    for await (const chunk of stdin) {
      const s = chunk.toString("utf8");
      for (const ch of s) {
        if (ch === "\r" || ch === "\n") { process.stdout.write("\n"); return buf; }
        if (ch === "") { process.stdout.write("\n"); process.exit(130); } // Ctrl-C
        if (ch === "" || ch === "\b") { if (buf.length) { buf = buf.slice(0, -1); process.stdout.write("\b \b"); } continue; }
        buf += ch;
        process.stdout.write("*");
      }
    }
    return buf;
  } finally {
    if (stdin.isTTY) stdin.setRawMode(wasRaw ?? false);
    stdin.pause();
  }
}

// Single y/N question on stdin, reusing the same non-raw "read a chunk, check for a leading y"
// pattern the approval_requested prompt below uses. TTY-guarded by callers; resolves false on EOF.
async function askYesNo(promptText: string): Promise<boolean> {
  activeKeyListener?.suspend(); // yield raw stdin → cooked, so the whole "y\n" line arrives as one chunk
  process.stdout.write(promptText);
  const stdin = process.stdin;
  return new Promise((resolvePromise) => {
    const onData = (d: Buffer) => { cleanup(); resolvePromise(String(d).trim().toLowerCase() === "y"); };
    const onEnd = () => { cleanup(); resolvePromise(false); };
    function cleanup() { stdin.off("data", onData); stdin.off("end", onEnd); activeKeyListener?.resume(); }
    stdin.once("data", onData);
    stdin.once("end", onEnd);
    stdin.resume();
  });
}

// Reads one line of free-form text from stdin — same one-shot "data"/"end" pattern as askYesNo,
// but returns the raw trimmed text instead of parsing y/n. Used for ask_user question answers AND
// the chat composer. Suspends the raw control-key listener (Task 6) while it owns stdin so it gets
// a cooked, line-buffered read. TTY-guarded by callers. Returns the trimmed line, or `null` on EOF
// (ctrl+D / closed stdin) — the composer uses null to mean "exit", distinct from "" (empty line →
// re-prompt); the question-menu callers coalesce null to "" since EOF there is just an empty answer.
async function readLine(promptText: string): Promise<string | null> {
  activeKeyListener?.suspend();
  process.stdout.write(promptText);
  const stdin = process.stdin;
  return new Promise((resolvePromise) => {
    const done = (v: string | null) => { cleanup(); resolvePromise(v); };
    const onData = (d: Buffer) => {
      // A chunk the pending-approval reader consumed this same dispatch (its handler ran first and
      // set the flag) is a y/N answer, NOT input for this read — skip it and keep listening (hence
      // `.on`, not `.once`: a skipped chunk must re-arm) for the real next line. Every RESOLVE path
      // still funnels through done()→cleanup()→stdin.off, so the `.on` listener is removed exactly
      // once a real line lands — no leaked listener on the happy path (flag false → resolve once).
      if (approvalConsumedChunk) return;
      done(String(d).trim());
    };
    const onEnd = () => done(null);
    function cleanup() { stdin.off("data", onData); stdin.off("end", onEnd); activeKeyListener?.resume(); }
    stdin.on("data", onData);
    stdin.once("end", onEnd);
    stdin.resume();
  });
}

async function getToken(): Promise<string> {
  const t = await new KeychainSecretStore().get(TOKEN_NAMES.harness);
  if (!t) throw new Error("no harness token — is the daemon installed? run: moss daemon run");
  return t;
}

/** The daemon's endpoint: `<home>/run/core.sock`, or the home's named pipe on Windows. */
function socketPath(): string {
  return resolveEndpoint(join(resolveMossHome(), "run")).path;
}

const AUTOLAUNCH_POLL_MS = 200;
const AUTOLAUNCH_TIMEOUT_MS = 8000;
/** `autostart start` once the OS has taken the start: the engine's cold start (right after a login, or under an install) can take
 *  longer than the CLI's own 8 s, and an exit 1 there made the app ask again every few seconds. The app waits for this command for
 *  `START_COMMAND_TIMEOUT_MS` (app-release's engine-launch.ts), which is longer. */
const OS_STARTED_WAIT_MS = 30_000;

// Lifecycle Task 5, C-M1: the pure core behind "moss starts the daemon when it is down". The CLI
// starts the daemon through the OS (`startDaemonThroughOs`: launchctl, systemctl --user, schtasks), and
// on a desktop the daemon starts the app itself (the pair, spec §3.1). The OS, the clock and the env
// are seams, so the outcomes are unit-testable with no real process launches — connect() below wires
// the real ones. Dev is unaffected: a running dev daemon answers → "already-up"; with none and no
// login unit installed for this profile → "no-app", and the caller keeps getToken()'s dev hint.
export async function ensureDaemonReachable(deps: {
  endpointUp: () => boolean | Promise<boolean>;
  /** Start the daemon through the OS; "not-installed" when this profile has no daemon unit. */
  startThroughOs: () => Promise<DaemonStartResult>;
  sleepMs: (ms: number) => Promise<void>;
  now: () => number;
  noAutoLaunch: boolean; // MOSS_NO_AUTOLAUNCH — escape hatch for scripts/CI, always "no-app"
}): Promise<"already-up" | "launched" | "no-app"> {
  if (await deps.endpointUp()) return "already-up";
  if (deps.noAutoLaunch) return "no-app";
  if ((await deps.startThroughOs()) === "not-installed") return "no-app";
  const deadline = deps.now() + AUTOLAUNCH_TIMEOUT_MS;
  while (deps.now() < deadline) {
    // A real scheduler handoff before each check: the endpoint is created by a separate OS process
    // (the daemon the OS just started), not by anything on our own microtask chain. Without it a
    // poll cycle whose delay resolves synchronously (an instantly-resolving test stub) never lets a
    // pending macrotask (here, the daemon coming up) run.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (await deps.endpointUp()) return "launched";
    await deps.sleepMs(AUTOLAUNCH_POLL_MS);
  }
  if (await deps.endpointUp()) return "launched";
  throw new Error("MOSS isn't responding — start MOSS, or run: moss daemon run");
}

/**
 * WS-19 (fix round 4): the daemon door the credential verbs use WHEN ONE IS ALREADY LISTENING.
 *
 * Deliberately NOT `connect()` above: that one STARTS the daemon (and with it the app) when the endpoint is missing,
 * which is exactly wrong here — `moss login` has always worked with no daemon, and launching the
 * user's menu-bar app because they typed a credential command would be a surprise, not a service.
 * So this probes the socket file first and answers `undefined` for every failure: no socket, no
 * harness token yet, a stale socket whose daemon is gone. The caller then writes the store itself
 * and says so.
 */
async function openCredentialDaemonDoor(): Promise<CredentialRpcDoor | undefined> {
  if (!(await endpointPresent(socketPath()))) return undefined;
  try {
    const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness);
    if (!token) return undefined;
    return await MossClient.connect({ socketPath: socketPath(), token, clientName: "cli-credentials", onEvent: () => {} });
  } catch {
    // A stale socket file, a daemon mid-shutdown, a Keychain that will not answer — all the same
    // answer: there is no daemon to tell, so do it in-process.
    return undefined;
  }
}

/**
 * WS-21: the daemon door `moss plugin`'s write verbs use when one is already listening — same
 * no-auto-launch posture as `openCredentialDaemonDoor` just above (a plugin install/enable/etc.
 * must not launch the app as a side effect), but returns the FULL `MossClient` rather than
 * `CredentialRpcDoor`'s narrow `request`/`close` shape: `MossClient` already declares every
 * `PluginDoor` method (`client.ts`'s own `plugin*` methods), so it satisfies `plugin-cli.ts`'s
 * `PluginDoor` interface structurally, with no adapter shim.
 */
async function openPluginDaemonDoor(): Promise<MossClient | undefined> {
  if (!(await endpointPresent(socketPath()))) return undefined;
  try {
    const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness);
    if (!token) return undefined;
    return await MossClient.connect({ socketPath: socketPath(), token, clientName: "cli-plugin", onEvent: () => {} });
  } catch {
    return undefined;
  }
}

/** The v1 `cli` request for `moss code`, `moss task` and the like (v1-call.ts). */
function v1CliCall(clientName: string) {
  return makeV1CliCall(clientName, {
    socketPath, endpointAnswers, mossCall: (e, h, m, p, t) => mossCall(e, h, m, p, t),
    token: () => new KeychainSecretStore().get(TOKEN_NAMES.harness).then((t) => t ?? undefined, () => undefined),
  });
}

async function connect(name: string, onEvent: (e: any) => void = () => {}): Promise<MossClient> {
  await ensureDaemonReachable({
    endpointUp: () => endpointPresent(socketPath()),
    // The login unit serves the profile's default home; a CLI on any other home (a test's temp home)
    // never starts it.
    startThroughOs: async () => {
      if (typeof __MOSS_TEST_BUILD__ === "string") return "not-installed";
      const spec = currentLoginSpec();
      return isDefaultMossHome(spec.home, spec.profile) ? startDaemonThroughOs(spec, bunRunner) : "not-installed";
    },
    sleepMs: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
    noAutoLaunch: !!process.env.MOSS_NO_AUTOLAUNCH,
  });
  // "no-app" falls through here unchanged: getToken() throws its existing dev-hint error below,
  // byte-identical to before this task (the daemon's actually-down error path is untouched).
  return MossClient.connect({ socketPath: socketPath(), token: await getToken(), clientName: name, onEvent });
}

/** Phase 4b Task 2: connect + call `plugin.revokeToken` + close, for
 *  `revokePluginTokenBestEffort` (plugin-cli.ts) — a down daemon (no socket, no harness token
 *  yet, …) surfaces as a rejected promise, which the caller tolerates rather than treats as fatal. */
async function revokePluginTokenViaDaemon(pluginId: string): Promise<void> {
  const c = await connect(`cli-plugin-revoke-${pluginId}`);
  try {
    await c.pluginRevokeToken(pluginId);
  } finally {
    c.close();
  }
}

// Canned prompt for `moss init`: surveys the project and writes/updates a MOSS.md at its root.
export const INIT_PROMPT =
  "Survey this project to understand it: read the README, the package manifest (package.json/pyproject/Cargo.toml/etc.), and skim the directory structure and a few key source files. Then write a concise MOSS.md at the project root capturing: what this project is, how to build/test/run it, and the key conventions a new contributor should follow. If a MOSS.md already exists, read it and UPDATE it rather than clobbering. Keep it tight and factual.";

// T5 — the dim "how to resume" hint printed after the Ink TUI exits (every Ink chat exit, not just a
// resumed one — mirrors CC's own "you can resume this conversation" chrome). Pure + exported so
// mount.test.ts can assert the EXIT-SEQUENCE ORDERING (mouse-off → unmount → leave escape → this
// hint) through an injected sink, without spinning up a real Ink instance or importing this whole
// module's `import.meta.main`-gated CLI dispatch. Uses the same raw DIM/RESET escapes (task-block.ts)
// this file already writes with elsewhere, rather than a fresh Chalk instance, for one convention.
export function formatResumeHint(sessionId: string): string {
  return `${DIM}\nResume this session with:\n  moss resume ${sessionId}\n${RESET}`;
}

// Chat mode Slice B1 Task 4: the TTY question_asked handler's per-question headline. `header` is
// OPTIONAL since Slice B1 — chat's `AskQuestion` omits it for its simplified card (`header === nil`
// is the wire signal, see `packages/protocol/src/events.ts`'s `QuestionSchema`). A bare template
// literal (`${AQUA}${q.header}${RESET} — ${q.question}`) interpolates the literal string
// "undefined" for a header-less question, giving "undefined — Which tier?". header-present output
// is byte-identical to before this feature (only the header segment takes AQUA, same as always);
// header-less just colors the question itself, with no "— " prefix. Pure + exported (mirrors
// `formatResumeHint` above) so this is unit-testable without a TTY/readline round-trip.
export function formatQuestionHeadlineLine(header: string | undefined, question: string): string {
  return header ? `${AQUA}${header}${RESET} — ${question}` : `${AQUA}${question}${RESET}`;
}

// Branch review (chat-mode Slice B1, FIX 1 — defense in depth): a stored API key containing a
// non-printable or non-ASCII character can make Bun's real `fetch` throw with the header's VALUE
// embedded verbatim in its own error text (confirmed live against both Exa's `x-api-key` and
// Brave's `X-Subscription-Token` headers) — that text would otherwise become model-visible tool
// output AND land in the session JSONL. `readSecret`'s `.trim()` does NOT strip Unicode category
// Cf codepoints like U+200B (zero-width space) — the single most common artifact of copying a
// token off a web page — so this checks every character explicitly rather than trusting trim.
// Pure + exported (mirrors `formatQuestionHeadlineLine` above) so it's unit-testable without a
// stdin/readSecret round-trip. Returns an explanatory message (not just "invalid") or null when
// the key is clean printable ASCII (0x20-0x7e).
export function invisibleKeyCharWarning(key: string): string | null {
  for (const ch of key) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x20 || cp > 0x7e) {
      return "that key contains a non-printable or non-ASCII character — often a stray invisible character (like a zero-width space) picked up when copying from a web page. Copy it again and re-paste.";
    }
  }
  return null;
}

// Turn-watching runner (2e-iii-b Task 6 — refactored from the former `runHeadlessAgent`). Wires
// the client, the pinned-block/event machinery, the raw control-key listener, and the stall
// watchdog ONCE, then either runs a SINGLE turn and exits (chat:false — `-p`, `resume id text`,
// `init`; byte-identical to before on the non-TTY path, incl. exit codes + the bg grace-kill) or
// LOOPS (chat:true — bare `moss`, `resume <id>` with no text): after each turn it erases the block
// and shows the `› ` composer, sends the next line, and watches again. ctrl+C / ctrl+D (EOF) tears
// down cleanly (timers cleared, terminal restored, client closed).
async function runTurnSession(opts: { promptOverride?: string; forceAuto?: boolean; existingSessionId?: string; chat: boolean; printModel?: PrintModel }): Promise<void> {
  const { promptOverride, forceAuto = false, existingSessionId, chat, printModel } = opts;

  // Ink TUI cutover (Phase 3a Task 6): the new Ink renderer owns the interactive chat TTY unless the
  // MOSS_LEGACY_CLI escape hatch is set. Everything else — one-shot `-p`, piped/non-TTY, the escape
  // hatch — keeps the byte-identical legacy path below. Decided here (not just at the connect point)
  // because the legacy-only resize handler further down would otherwise paint the pinned block over
  // Ink's surface; `inkMode` gates it off. `bridge` is the connect-time `onEvent` sink that <App>
  // subscribes to (buffers attach-replay until the App mounts). Both are inert on the legacy path.
  const inkMode = chat && !!process.stdout.isTTY && process.env.MOSS_LEGACY_CLI !== "1";
  const bridge: EventBridge | null = inkMode ? makeEventBridge() : null;

  // -p teardown: mirrors Claude Code's headless grace-kill. Any bg tasks still running when the
  // turn completes get a grace period (MOSS_BG_PRINT_WAIT_MS, default 5000ms; 0 = poll until none
  // are running rather than racing a fixed timer) before we force-kill whatever remains. One-shot
  // (chat:false) only — chat mode leaves bg tasks running across turns and tears down via
  // teardownAndExit instead. Uses the enclosing closures (c/sessionId/wdTimer/spinnerTimer).
  async function endHeadlessTurn(exitCode: number): Promise<void> {
    if (exiting) return;
    exiting = true;
    if (wdTimer) clearInterval(wdTimer); // normal completion — stop watching for a stall that didn't happen
    clearInterval(spinnerTimer); // stop the status-line spinner/elapsed tick — the turn is over
    const running = (await c.bgList(sessionId)).filter((t) => t.status === "running");
    if (running.length) {
      const waitMs = Number(process.env.MOSS_BG_PRINT_WAIT_MS ?? 5000);
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      } else {
        while ((await c.bgList(sessionId)).some((t) => t.status === "running")) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      await c.bgKillAll(sessionId);
    }
    eraseBlockIfPinned(); // clear the pinned chrome (status/tasks/footer/mode bar) before exit — the transcript above stays
    keyListener.destroy(); // restore cooked mode / pause stdin (no-op on non-TTY, so byte-unchanged there)
    c.close();
    process.exit(exitCode);
  }

  // One-shot needs a prompt up front (argv[3] for `-p`, else the promptOverride); chat starts from
  // the composer, so it never reads argv[3] (in `resume <id>` chat, argv[3] is the SESSION id).
  const oneShotPrompt = promptOverride ?? process.argv[3];
  if (!chat && !oneShotPrompt) {
    console.error(PRINT_USAGE);
    process.exit(1);
  }
  const auto = forceAuto || process.argv.includes("--auto");
  const plan = process.argv.includes("--plan"); // plan mode: agent must present a plan before editing; ignored if --auto also set
  let policy: ApprovalPolicy = auto ? "auto" : plan ? "plan" : "ask"; // seeds the mode bar; shift+tab cycles it live
  let policyInFlight = false; // in-flight guard — one setPolicy RPC at a time (repeat shift+tab ignored until it settles)
  // The shell's cards, one at a time (`shell-cards.ts`): only the card being answered shows its prompt, and
  // questions/plans read stdin only when it is their turn -- a typed answer always goes to the card on screen.
  const cards = new ShellCardQueue({
    emit: (text) => emit(text),
    respond: (callId, approved) => c.request(METHODS.approvalRespond, { sessionId, callId, approved }),
    suspendKeys: () => activeKeyListener?.suspend(),
    resumeKeys: () => activeKeyListener?.resume(),
    onError: (err) => emit(`${DIM}(the answer could not be sent: ${err instanceof Error ? err.message : String(err)})${RESET}\n`),
    dim: (text) => `${DIM}${text}${RESET}`,
  });
  let sessionId = ""; // set below, before send() — turn_completed can only fire after that
  // T5 resume replay: set ONLY on the Ink `moss resume <id>` route (see the `existingSessionId`
  // branch below) — the seq `<App>`'s replay is expected to reach before it clears its "Resuming
  // conversation…" line. Left `undefined` on every other route (fresh session, legacy/
  // MOSS_LEGACY_CLI chat resume, non-TTY, resumeOneShot) — mountTui/`<App>` treat that exactly like
  // today (no resuming line, ever).
  let resumeTargetSeq: number | undefined;
  // TUI renderer T5 (status chrome): the resume route's per-session model/effort overrides + the
  // row's activity, off the SAME `listSessions()` read the mode gate below already performs (no new
  // wire read). Undefined on every other route — the chrome then shows the global settings values,
  // which IS the daemon's resolution for an override-less session (engine.ts `meta.model || base`).
  let sessionModelOverride: string | undefined;
  let sessionEffortOverride: string | undefined;
  let initialActivity: import("@waifucave/moss-protocol").SessionActivity | undefined;
  const wd: WatchdogState = { turnRunning: false, toolsInFlight: 0, approvalsPending: 0, lastEventAt: Date.now() };
  let wdTimer: ReturnType<typeof setInterval> | undefined; // one session-long stall poll; cleared on teardown
  let exiting = false; // guard to ensure a single exit path wins (stall watchdog vs endHeadlessTurn vs ctrl+C)
  let streaming = false; // an assistant line is mid-stream on stdout (deltas printed, no newline yet)
  let resolveTurn: (() => void) | null = null; // chat: the main turn_completed resolves this to advance the loop

  // Pinned block (CC parity): TTY-only. `tasks` mirrors the session's current task list (upsert on
  // task_updated). `atLineStart` tracks whether the last byte written to stdout was a newline (the
  // ONLY safe moment to erase+redraw — never mid a streamed delta or bg-task-output chunk, both of
  // which can end without one). `pinnedLineLengths` (Task 6, replacing the old plain `pinnedLines`
  // counter) stores each currently-painted block line's VISIBLE length, so the erase step can
  // compute how many PHYSICAL rows the block occupies at the CURRENT terminal width — correct even
  // after a resize re-wraps already-drawn lines (§8). Non-TTY (piped/-p) is untouched:
  // eraseBlockIfPinned/repaintBlockIfSafe are no-ops there (isTTY gate), so `emit()` degenerates to
  // a plain write and the non-TTY branches keep their exact one-line-per-update output.
  let tasks: Task[] = [];
  let subagents: CliSubagent[] = []; // live child threads of the current turn (2e-ii)
  // Agent SDK 0.0.40: a round's read-only calls run concurrently and their results arrive in COMPLETION
  // order, so a `↳` line names its own call (by callId) instead of relying on sitting under it.
  const toolNameByCallId = new Map<string, string>();
  const selection: FooterSelection = { selectedThreadId: "main", focusIndex: null }; // Task 6 thread selector (footer)
  let atLineStart = true;
  let pinnedLineLengths: number[] = [];

  // Live turn status (Task 4): drives the "⠋ Working… (14s · ↑ 1.2k ↓ 842 tokens)" line printed
  // above the task rows while a turn is running — Claude Code parity. turnRunning/turnStartMs
  // reset on turn_started; streamedChars is a rough token-count proxy while a turn is in flight
  // (the provider's real outputTokens is only known once turn_completed reports it); spinnerIdx is
  // advanced independently by the tick timer below.
  let turnRunning = false;
  let turnStartMs = 0;
  let streamedChars = 0;
  let lastInTokens = 0;
  let lastOutTokens = 0;
  let spinnerIdx = 0;

  const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, ""); // visible length = ANSI-stripped length

  function eraseBlockIfPinned(): void {
    if (pinnedLineLengths.length > 0) {
      // §8: count the PHYSICAL rows the painted block occupies at the CURRENT width (a resize may
      // have re-wrapped it since it was drawn) from each line's stored visible length — not the
      // logical line count, which would cursor-up too few rows and strand wrapped fragments.
      const rows = physicalRows(pinnedLineLengths, process.stdout.columns);
      process.stdout.write(`\x1b[${rows}A\x1b[0J`);
      pinnedLineLengths = [];
    }
  }
  function repaintBlockIfSafe(): void {
    // composerActive gate (Finding 1): the `› ` composer owns the screen for the span of its
    // readLine() call — never paint/erase the pinned block during it (see the module-level doc
    // comment). eraseBlockIfPinned() is left ungated deliberately: `pinnedLineLengths` is already
    // empty by the time composerActive goes true (the chat loop erases before showing the prompt),
    // and since repaint never runs while this flag is set, it stays empty — so eraseBlockIfPinned
    // is a no-op for the whole span anyway, with no separate gate needed there.
    if (composerActive || !process.stdout.isTTY || !atLineStart) return;
    // Width passed per-repaint (not cached): terminal resizes between repaints pick up the new
    // width; truncation keeps 1 logical line == 1 physical row so the erase count stays exact.
    const columns = process.stdout.columns;
    const lines: string[] = [];
    if (turnRunning) {
      const activeForm = tasks.find((t) => t.status === "in_progress")?.activeForm ?? "Working";
      const statusLine = renderStatusLine({
        activeForm,
        elapsedMs: Date.now() - turnStartMs,
        inTokens: lastInTokens,
        outTokens: turnRunning ? Math.ceil(streamedChars / 4) : lastOutTokens,
        spinnerFrame: SPINNER_FRAMES[spinnerIdx % SPINNER_FRAMES.length]!,
      });
      lines.push(truncateStatusLine(statusLine, columns));
    }
    // Task 6 composition (design §1): [status line][task tree][agents footer][mode bar]. The 2e-ii
    // subagent block is gone (absorbed into the footer). The footer renders itself only while a
    // turn runs OR a subagent is alive; the mode bar always renders in interactive TTY (this whole
    // function is isTTY-gated). Each renderer already truncates every row to one physical line at
    // this width and colors its own spans — no outer wrap here.
    lines.push(...renderTaskBlock(tasks, columns));
    lines.push(...renderAgentsFooter(subagents, selection, turnRunning, Date.now(), columns));
    lines.push(renderModeBar(policy, columns));
    if (lines.length === 0) return;
    for (const l of lines) process.stdout.write(`${l}\n`);
    // Store each line's VISIBLE (ANSI-stripped) length so eraseBlockIfPinned's physical-row math is
    // width-exact regardless of how the terminal is later resized.
    pinnedLineLengths = lines.map((l) => stripAnsi(l).length);
  }
  function refreshBlock(): void { eraseBlockIfPinned(); repaintBlockIfSafe(); }
  // Spinner/elapsed tick: advances the animation frame and, only while a turn is actually running
  // on a TTY, asks for a repaint. refreshBlock() itself only ever erases+redraws at a safe stream
  // boundary (atLineStart) via repaintBlockIfSafe, so a tick landing mid-delta is a harmless no-op
  // — this timer never needs to know about streaming state. unref() so a live process never keeps
  // running just because this timer is still armed; cleared explicitly wherever the CLI tears down
  // (see endHeadlessTurn and the stall-watchdog exit path below).
  const spinnerTimer = setInterval(() => {
    spinnerIdx = (spinnerIdx + 1) % SPINNER_FRAMES.length;
    if (turnRunning && process.stdout.isTTY) refreshBlock();
  }, 120);
  spinnerTimer.unref?.();
  // Every stdout write in this event loop funnels through here so the block is always erased
  // before new content lands and (if we're at a safe fresh-line boundary afterwards) redrawn
  // below it — this is what keeps it "pinned" without ever tearing a partial line.
  function emit(text: string): void {
    eraseBlockIfPinned();
    process.stdout.write(text);
    atLineStart = trackLineStart(atLineStart, text);
    repaintBlockIfSafe();
  }

  // --- interactive controls (Task 6) ---

  // shift+tab cycles plan→dont-ask→ask→accept-edits→auto→bypass→plan (restrictiveness order, SP-
  // policies Task 13) via the session.setPolicy RPC; the mode bar updates only on success (repaint).
  // An in-flight guard drops repeat presses until the RPC settles; a failure prints a dim one-line
  // notice and leaves the bar unchanged. Cycle order is the shared POLICY_ORDER (./tui/policy-order,
  // a zero-dep module — importing it here does NOT pull in app.tsx's Ink graph), so app.tsx's footer
  // cycler and this raw cycler can never drift.
  async function cyclePolicy(): Promise<void> {
    if (policyInFlight) return;
    policyInFlight = true;
    const order = POLICY_ORDER;
    const next = order[(order.indexOf(policy) + 1) % order.length]!;
    try {
      const result = await c.setPolicy(sessionId, next);
      policy = next;
      refreshBlock();
      // A bypass crossing says when it lands, and a turn still bypassing says so (lane B).
      for (const line of policySwitchNotes(next, result)) emit(`${DIM}${line}${RESET}\n`);
    } catch {
      emit(`${DIM}couldn't switch to ${next} mode${RESET}\n`);
    } finally {
      policyInFlight = false;
    }
  }

  // The footer's row order — main first, then LIVE subagents in first-seen order — kept in exact
  // lockstep with renderAgentsFooter's filtered rows (both drop "done" rows) so footerKeyAction's
  // index math and the enter→select thread-id resolution line up with what's actually on screen.
  const currentRowThreadIds = (): string[] =>
    ["main", ...subagents.filter((s) => s.status !== "done").map((s) => s.threadId)];

  // Apply a thread switch (enter in footer focus): select the thread, CLEAR focus (caller-must-
  // remember invariant), print the dim context line via emit(), repaint.
  function switchThread(threadId: string): void {
    selection.selectedThreadId = threadId;
    selection.focusIndex = null;
    if (threadId === "main") emit(`${DIM}→ viewing main${RESET}\n`);
    else {
      const item = subagents.find((s) => s.threadId === threadId);
      emit(`${DIM}→ viewing ${item?.agentType ?? ""}: ${item?.label ?? ""}${RESET}\n`);
    }
    refreshBlock();
  }

  // Dispatch one decoded control key through the pure footerKeyAction decision table, then apply
  // the resulting KeyAction against the live FooterSelection / policy / session (the effectful half
  // keys.ts deliberately leaves to the caller).
  function onKey(key: ReturnType<typeof decodeKey>): void {
    const rowThreadIds = currentRowThreadIds();
    const action = footerKeyAction(key, selection, rowThreadIds);
    switch (action.kind) {
      case "focusFooter": {
        // Seed focus on the currently-selected row; −1 (selection isn't a live row) → 0 (main).
        const idx = rowThreadIds.indexOf(selection.selectedThreadId);
        selection.focusIndex = idx === -1 ? 0 : idx;
        refreshBlock();
        break;
      }
      case "moveFocus":
        selection.focusIndex = action.index;
        refreshBlock();
        break;
      case "exitFocus":
        selection.focusIndex = null;
        refreshBlock();
        break;
      case "select":
        switchThread(action.threadId);
        break;
      case "interrupt":
        c.interrupt(sessionId).catch(() => { /* nothing to interrupt, or the daemon went away: the turn ends on its own */ }); // wires the mode bar's "esc to interrupt" for real
        break;
      case "cyclePolicy":
        void cyclePolicy();
        break;
      case "none":
        break;
    }
  }

  // The raw control-key listener (owns stdin only while a turn runs — see makeKeyListener). ctrl+C
  // is handled here because raw mode swallows the terminal's SIGINT: chat → clean exit 0, one-shot
  // → 130 (the conventional interrupted-process code).
  const keyListener = makeKeyListener((chunk) => {
    const s = typeof chunk === "string" ? chunk : chunk.toString();
    if (s === "\x03") { void teardownAndExit(chat ? 0 : 130); return; }
    onKey(decodeKey(chunk));
  });
  activeKeyListener = keyListener;

  // Clean shutdown for ctrl+C / ctrl+D (EOF) and any other non-turn-completion exit: stop the
  // timers, wipe the pinned chrome, restore the terminal, close the socket. `exiting` makes the
  // first caller win over a racing watchdog/turn-completion.
  async function teardownAndExit(code: number): Promise<void> {
    if (exiting) return;
    exiting = true;
    clearInterval(spinnerTimer);
    if (wdTimer) clearInterval(wdTimer);
    eraseBlockIfPinned();
    keyListener.destroy();
    c.close();
    process.exit(code);
  }

  // Resize (design §8, hard requirement): erase-then-repaint immediately so aggressive mid-turn
  // resizing leaves no stranded fragments. eraseBlockIfPinned reads the CURRENT columns against the
  // stored visible lengths (a width shrink that re-wrapped the block is cleared exactly); the
  // repaint re-truncates to the new width. Finding 1 consolidation: this used to gate on
  // `turnRunning` itself (between turns the composer owns the screen, so a resize there must NOT
  // paint chrome under it) — that's now subsumed by repaintBlockIfSafe's own composerActive gate,
  // so refreshBlock() alone is enough here: mid-turn it repaints as before, and during the composer
  // it's a no-op via that same gate (no separate turnRunning check needed).
  if (process.stdout.isTTY && !inkMode) {
    process.stdout.on("resize", () => { if (process.stdout.isTTY) refreshBlock(); });
  }

  // WS-27: which link cards this plain shell may decline (see `HeadlessElicitationGate`).
  const elicitationGate = new HeadlessElicitationGate();
  // ComputerV2 wake triggers: this session's armed triggers, and the endings the next wake message reports.
  const wakeFacts = new Map<string, ArmedWakeFacts>();
  const wakeNews: string[] = [];
  const declineCard = (card: HeadlessCardEvent): void => {
    if (card.elicitationId === undefined) return;
    declineElicitationHeadless({ elicitationId: card.elicitationId, serverName: card.serverName ?? "an MCP server", host: card.host ?? "" }, sessionId, {
      emitLine: (line) => emit(`${DIM}${line}${RESET}\n`),
      request: (m, p) => c.request(m, p),
    });
  };
  const c = await connect(chat ? "cli-chat" : "cli-p", inkMode ? (e) => bridge!.push(e) : (e) => {
    const sa = streamAction(streaming, e as { type: string; threadId?: string }, selection.selectedThreadId);
    streaming = sa.streaming;
    // ↓ out-tokens proxy stays keyed to the MAIN thread (the status line describes the main turn),
    // NOT to write_delta — a selected SUBAGENT's deltas stream to the transcript but must not grow
    // the main turn's estimate; and the main turn keeps counting even while a subagent is selected.
    if (e.type === "assistant_delta" && (e as { threadId?: string }).threadId === "main") {
      streamedChars += (e as { delta: string }).delta.length;
    }
    if (sa.action === "write_delta") {
      emit(`${AQUA}${(e as { delta: string }).delta}${RESET}`);
    } else if (sa.action === "close_line") emit("\n");
    applyEvent(wd, e, Date.now());
    // WS-27: this plain shell never opens links — it declines a card at once, naming the server and
    // the link's host (the url is not on the wire here, and is never printed), but ONLY a card raised
    // during a turn this shell started (`HeadlessElicitationGate`), never one another client may be
    // answering.
    for (const card of elicitationGate.observe(e as HeadlessCardEvent)) declineCard(card);
    const nextSubagents = updateSubagents(subagents, e as { type: string; threadId?: string });
    if (nextSubagents !== subagents) {
      subagents = nextSubagents;
      // Child turn_started/turn_completed hit no emit() branch below (their branches are
      // main-guarded), so repaint here; delta-driven token growth rides the 120ms spinner tick.
      if ((e.type === "turn_started" || e.type === "turn_completed") && process.stdout.isTTY) refreshBlock();
    }
    if (e.type === "turn_started" && e.threadId === "main") {
      // Task-4 review fix: MAIN-thread only. runThread() emits turn_started/turn_completed for
      // every spawned subagent CHILD thread too (broadcast to all harnesses with a non-"main"
      // threadId — same reason stream-state.ts guards deltas on "main"). Without this guard a
      // child's turn_started reset the parent's clock/token estimate and a child's turn_completed
      // flipped turnRunning off mid-parent-turn — the status line flickered/vanished while the
      // real turn was still running.
      // While a turn runs, a main turn_started is a message folded INTO it (agent SDK 0.0.44): the
      // turn's clock and its streamed-size estimate carry on.
      if (!turnRunning) { turnStartMs = Date.now(); streamedChars = 0; }
      turnRunning = true;
      refreshBlock(); // show the status line immediately rather than waiting up to 120ms for the first tick
    } else if ((e.type === "wake_armed" || e.type === "wake_ended") && e.sessionId === sessionId && e.threadId === "main") {
      // ComputerV2 wake triggers: MOSS waits for the user (and stops waiting) — a note each, from the pair.
      if (e.type === "wake_armed") {
        // The pair reaches an attached client twice (its session's fan-out and the global broadcast): said once.
        if (!wakeFacts.has(e.wakeId)) {
          const facts = { condition: e.condition, targetLabel: e.targetLabel, ...(e.elementLabel === undefined ? {} : { elementLabel: e.elementLabel }) };
          wakeFacts.set(e.wakeId, facts);
          emit(`${DIM}⏳ waiting for ${waitingWords(facts)}${RESET}\n`);
        }
      } else {
        const facts = wakeFacts.get(e.wakeId);
        wakeFacts.delete(e.wakeId);
        // `woken` says whether a wake message carries this ending — never the reason (a silent expiry is not news).
        if (facts !== undefined && e.woken === true) wakeNews.push(endedWords(facts, e.reason));
        else if (facts !== undefined) emit(`${DIM}⏹ stopped waiting for ${waitingWords(facts)} (${stoppedWords(e.reason)})${RESET}\n`);
      }
    } else if (e.type === "user_message" && e.clientName === COMPUTER_WAKE_CLIENT_NAME && e.sessionId === sessionId && e.threadId === "main") {
      // The daemon's wake: never shown as the user's words (its text is the model's) — what happened, as a note.
      emit(`${DIM}↻ ${wakeNews.length === 0 ? "a wake trigger ended — MOSS continues" : `MOSS continued: ${wakeNews.splice(0).join("; ")}`}${RESET}\n`);
    } else if (e.type === "assistant_message") {
      if (sa.action === "close_then_print_full") { emit("\n"); emit(`${AQUA}${e.text}${RESET}\n`); }
      else if (sa.action === "print_full") emit(`${AQUA}${e.text}${RESET}\n`);
      else emit("\n");
    }
    else if (e.type === "tool_call") {
      toolNameByCallId.set(e.callId, e.name);
      // ComputerV2 (2026-10-08): its label (title, or apps + verbs from the code) — never the raw script.
      const head = toolHeadFor(e.name, e.argsJson);
      emit(`${DIM}⚙ ${head.name} ${head.name === e.name ? e.argsJson.slice(0, 120) : head.head}${RESET}\n`);
    }
    else if (e.type === "tool_result") {
      const name = toolNameByCallId.get(e.callId);
      toolNameByCallId.delete(e.callId);
      emit(`${DIM}  ↳ ${name !== undefined ? `${name}: ` : ""}${e.isError ? "ERROR: " : ""}${e.output.split("\n")[0]?.slice(0, 120) ?? ""}${RESET}\n`);
    }
    else if (e.type === "approval_requested") {
      // Printed when it is this card's turn (the raw key listener yields stdin to the y/N reader then).
      cards.raiseApproval(e.callId, approvalPromptLine(e, (t) => `${DIM}${t}${RESET}`));
    } else if (e.type === "approval_resolved") {
      // Finding 2: the approval may have been resolved WITHOUT this stdin reader ever seeing a
      // "y\n" — another attached window answered it, or the server-side broker timed it out. If
      // it's still sitting in our local `pending` queue, unwind it exactly as the cooked reader
      // below does for a normal answer: drop it (wherever it is in the queue — not necessarily the
      // head, so a stale entry ahead of a still-live one can't misdirect the next keystroke) and,
      // once that drains `pending` back to empty, resume the raw key listener. Without this, a
      // resolved-elsewhere approval leaves `pending` and the suspended raw listener stuck for the
      // rest of the turn, and the next typed line gets consumed answering the stale entry instead
      // of whatever it was actually meant for.
      cards.resolved(e.callId, approvalResolvedHow(e));
    } else if (e.type === "directory_added") emit(`${DIM}+ dir ${e.path}${e.persisted ? " (remembered)" : ""}${RESET}\n`);
    else if (e.type === "bg_task_started") emit(`${DIM}▶ bg ${e.taskId} started: ${e.command.slice(0, 80)}${RESET}\n`);
    else if (e.type === "bg_task_output") emit(`${DIM}${e.chunk}${RESET}`);
    else if (e.type === "bg_task_exited") emit(`${DIM}■ bg ${e.taskId} exited (${e.killed ? "killed" : "exit " + e.exitCode})${RESET}\n`);
    else if (e.type === "question_asked") {
      // No TTY → skip rendering entirely (do NOT block reading stdin); the QuestionBroker
      // times out server-side and the engine proceeds with its "best judgment" fallback.
      if (process.stdin.isTTY) {
        // Its prompts and read loop start only when the card before it is done (never two stdin readers).
        cards.raiseInteractive(e.callId, async (resolvedElsewhere) => {
          const answers: Record<string, string> = {};
          const notes: Record<string, string> = {}; // Task 3 (CC parity): optional per-question free-text note
          for (const q of e.questions) {
            emit(`\n${formatQuestionHeadlineLine(q.header, q.question)}\n`);
            // Task 3: each option's numbered line, plus (when present) its `preview` rendered as
            // extra indented "┆"-rail lines right under it — formatOptionLines is pure/TTY-only
            // (questions.ts); every returned line still goes through emit() so the pinned block's
            // erase/reprint bookkeeping (which every emit() call re-derives) stays correct.
            const options = questionOptions(q);
            if (isFreeTextQuestion(q)) {
              // A free-text question (no options): no menu — its hint, then the answer. A blank answer
              // is no answer: asked again (the Mac's disabled send), until EOF.
              const hint = freeTextHintLine(q);
              if (hint) emit(hint);
              let typed = "";
              while (typed === "") {
                emit(answerPrompt(q));
                const line = await readLine("");
                if (resolvedElsewhere.aborted) return;
                if (line === null) break;
                typed = line.trim();
              }
              answers[q.question] = typed;
            } else {
              options.forEach((o: { label: string; description?: string; preview?: string }, i: number) => {
                for (const line of formatOptionLines(i + 1, o)) emit(line);
              });
              emit(otherMenuLine(q));
              // The prompt text is written via emit() (so the block's erase/reprint bookkeeping
              // stays accurate) and readLine() itself is given "" — it still does its own raw,
              // un-tracked stdout write for whatever text it's passed, which would desync
              // atLineStart if we let it print the real prompt.
              emit(answerPrompt(q));
              const input = (await readLine("")) ?? ""; // readLine now returns null on EOF; "" here (empty answer)
              if (resolvedElsewhere.aborted) return; // answered in another window meanwhile: stop asking, send nothing
              if (isOtherChoice(input, options.length)) {
                // M1: choosing "Other" BY ITS MENU NUMBER isn't itself an answer — that digit is a
                // selection, not free text. Re-prompt for the real answer so the model never sees
                // the literal number as if the user had typed it as their response.
                emit("your answer: ");
                answers[q.question] = ((await readLine("")) ?? "").trim();
                if (resolvedElsewhere.aborted) return;
              } else {
                answers[q.question] = parseQuestionAnswer(input, options.map((o: { label: string }) => o.label), q.multiSelect);
              }
            }
            // Task 3 (CC parity): a single optional free-text note per question, separate from the
            // answer itself (e.g. "why I picked this"). Blank input means "skip" — nothing is
            // collected, so a no-note run sends the exact same `{ sessionId, callId, answers }`
            // payload as before this feature (notes omitted below, not sent as `{}`).
            emit("note (enter to skip): ");
            const note = ((await readLine("")) ?? "").trim();
            if (resolvedElsewhere.aborted) return;
            if (note !== "") notes[q.question] = note;
          }
          await c.askUserRespond({
            sessionId, callId: e.callId, answers,
            ...(Object.keys(notes).length > 0 ? { notes } : {}),
          });
        });
      }
    } else if (e.type === "plan_presented") {
      // No TTY → skip rendering entirely (do NOT block reading stdin); the server-side timeout
      // resolves the plan and the engine proceeds, same guard as question_asked above.
      if (process.stdin.isTTY) {
        cards.raiseInteractive(e.callId, async (resolvedElsewhere) => {
          emit(`\n${AQUA}Plan${RESET}\n${e.plan}\n\n`);
          emit(`  1) approve — I'll approve each edit\n  2) approve + auto-accept edits\n  3) reject (type: 3 <reason>)\n`);
          emit("choose (number or text): ");
          const input = (await readLine("")) ?? "";
          if (resolvedElsewhere.aborted) return; // answered in another window meanwhile
          const r = parsePlanResponse(input);
          await c.planRespond({ sessionId, callId: e.callId, ...r });
        });
      }
    } else if (e.type === "question_resolved") {
      cards.resolved(e.callId); // answered elsewhere while waiting its turn: it never prompts here
    } else if (e.type === "plan_resolved") {
      cards.resolved(e.callId);
      emit(`${DIM}${e.approved ? `plan approved${e.autoAccept ? " (auto-accept edits)" : ""}` : "plan rejected"}${RESET}\n`);
    } else if (e.type === "task_updated") {
      tasks = upsertTask(tasks, e.task);
      // TTY: the per-line print is replaced by the pinned block (upserted above); non-TTY
      // (headless consumers parse this) keeps the exact original one-line-per-update output.
      if (process.stdout.isTTY) refreshBlock();
      else emit(NONTTY_TASK_LINE(e.task.status, e.task.subject));
    } else if (e.type === "worktree_entered") {
      emit(`${DIM}⛿ entered worktree ${e.name} (branch ${e.branch})${RESET}\n`);
    } else if (e.type === "worktree_exited") {
      emit(`${DIM}⟲ left worktree ${e.name}${e.removed ? " (removed)" : ""}${RESET}\n`);
    } else if (e.type === "thread_started") {
      // Task 5 (2e-iii-b): TTY gets the CC-style "Agent(label) agentType" line (subagents was
      // just updated above, so the freshly-pushed CliSubagent's label is already there); non-TTY
      // keeps the exact original literal (headless consumers parse this).
      const label = subagents.find((s) => s.threadId === e.threadId)?.label ?? "";
      emit(process.stdout.isTTY
        ? `${agentSpawnLine(label, e.agentType)}\n`
        : NONTTY_SPAWN_LINE(e.agentType));
    } else if (e.type === "thread_completed") {
      // Task 5: read finish stats from `subagents` BEFORE they're pruned — updateSubagents (run
      // earlier in this handler) only flips this entry to "done" here; the prune to [] happens
      // later, on the MAIN thread's own turn_completed — so the item is still present... for a
      // SYNC child. A run_in_background child (4h-ii-a) finishes AFTER the main turn already
      // pruned the list, so `item` is undefined and the label/stats are gone — fall back to the
      // threadId so the finish line stays identifiable (`Agent "th_…" finished`) instead of
      // `Agent ""`. Proper per-thread stats for bg agents are a Phase-3 TUI concern (its state
      // model won't prune on main turn_completed).
      const item = subagents.find((s) => s.threadId === e.threadId);
      emit(process.stdout.isTTY
        ? `${agentFinishLines(item?.label ?? e.threadId, item?.activeMs ?? 0, item?.toolCalls ?? 0).join("\n")}\n`
        : NONTTY_FINISH_LINE(e.stopReason));
      // §4 snap-back: if the just-finished subagent was the one being viewed, selection returns to
      // main (and a live focus highlight follows to the main row). The dim context line goes through
      // emit() so the block bookkeeping stays correct.
      if (selection.selectedThreadId === e.threadId) {
        selection.selectedThreadId = "main";
        if (selection.focusIndex !== null) selection.focusIndex = 0;
        emit(`${DIM}→ viewing main${RESET}\n`);
      }
    } else if (e.type === "hook_notice" && e.threadId === "main") {
      // WS-23: one dim line -- why a prompt was blocked or a hook stopped the turn.
      emit(`${DIM}hook: ${String(e.text).split("\n").filter((l: string) => l.length > 0).join(" — ")}${RESET}\n`);
    } else if (e.type === "continuity_warning" && e.threadId === "main") {
      // WS-23 review r1 I-3: one dim line -- what a model switch lost, or a summary before one.
      emit(`${DIM}note: ${String(e.text).split("\n").filter((l: string) => l.length > 0).join(" — ")}${RESET}\n`);
    } else if (e.type === "agent_error") {
      console.error(`agent error: ${e.message}`);
    } else if (e.type === "turn_completed" && e.threadId === "main") {
      // Task-4 review fix (MAIN-thread only — see turn_started above). This ALSO fixes a
      // pre-existing latent bug the review surfaced: a subagent CHILD's turn_completed always
      // fires BEFORE the main thread's own (children are awaited inside the main tool loop), so an
      // unguarded endHeadlessTurn() would c.close()/exit the CLI the instant the FIRST subagent
      // finished — while the main turn was still running. The threadId guard closes both.
      if (process.stdout.isTTY) {
        // Task 5: printed BEFORE the bookkeeping below so it lands above the final block teardown.
        // Non-TTY prints nothing extra here (unchanged).
        const activeForm = tasks.filter((t) => t.status === "in_progress").at(-1)?.activeForm ?? "Worked";
        emit(`${turnSummaryLine(activeForm, Date.now() - turnStartMs, e.inputTokens, e.outputTokens)}\n`);
      }
      turnRunning = false;
      lastInTokens = e.inputTokens;
      lastOutTokens = e.outputTokens;
      refreshBlock(); // safety net: status line gone (turn over), task rows reflect final state (and disappear if all done)
      if (chat) {
        // Chat: don't exit — disarm the key listener (the composer read owns cooked stdin next) and
        // hand control back to the loop, which erases the block and shows the `› ` composer.
        keyListener.endTurn();
        resolveTurn?.();
        resolveTurn = null;
      } else {
        void endHeadlessTurn(e.stopReason === "end_turn" ? 0 : 1);
      }
    }
  });

  const cwd = process.cwd();
  if (existingSessionId) {
    sessionId = existingSessionId;
    // Plan-immunity Task 2: this is the CLI's one attach/resume choke point (both the `resume <id>`
    // chat route and the resumeOneShot route flow through here) — CLIENT-side mode gate, same
    // reasoning as `case "send"`/`case "watch"` (product-surface rule, not a security boundary;
    // session-mode.ts's file doc). The not-found message stays byte-identical to before.
    const { sessions } = (await c.listSessions()) as {
      sessions: Array<{
        sessionId: string; scope: string; lastSeq: number; mode?: string;
        // T5 status chrome: the row's per-session model/effort overrides + derived activity
        // (SessionSummary fields the daemon already serves — methods.ts SessionListResult).
        model?: string; effort?: string; activity?: import("@waifucave/moss-protocol").SessionActivity;
      }>;
    };
    const check = checkCodeSession(sessions, existingSessionId);
    if (!check.ok) { console.error(check.message); c.close(); process.exit(1); }
    const info = check.row;
    sessionModelOverride = info.model;
    sessionEffortOverride = info.effort;
    initialActivity = info.activity;
    console.log(`${DIM}↻ resuming ${existingSessionId} — ${info.scope}, ${info.lastSeq} events${RESET}`);
    // Attach from the tip (info.lastSeq) on every route EXCEPT the Ink resume route: attaching from
    // 0 there replays the whole session so `<App>` can render the full transcript back (T5), with a
    // "Resuming conversation…" line shown until the replay catches up to `resumeTargetSeq` (the seq
    // this very attach() call returns — the daemon's current tip, regardless of the fromSeq it was
    // asked to replay from). Every other route (legacy/MOSS_LEGACY_CLI chat resume, non-TTY,
    // resumeOneShot) keeps attaching from the tip — attaching from 0 there would replay every
    // historical turn_completed event on this session, tripping endHeadlessTurn immediately
    // (unchanged concern from before this task; inkMode is false on all of those routes anyway).
    const attachFromSeq = inkMode ? 0 : info.lastSeq;
    const attachedLastSeq = await c.attach(sessionId, attachFromSeq);
    if (inkMode) resumeTargetSeq = attachedLastSeq;
  } else {
    // `-p --model <tag>`: the tag is checked against the daemon's `sync.config` list BEFORE the session exists
    // (print-model.ts), so a refusal creates nothing. Every other route has no `printModel` and is the plain create.
    const createdOrRefused = await createPrintSession(c, {
      cwd,
      approvalPolicy: auto ? "auto" : plan ? "plan" : "ask",
      ...(printModel !== undefined ? { model: printModel } : {}),
    });
    if (!createdOrRefused.ok) { console.error(createdOrRefused.message); c.close(); process.exit(1); }
    const created = createdOrRefused;
    sessionId = created.sessionId;
    if (!created.trusted) {
      const wantTrust = process.argv.includes("--trust")
        || (process.stdout.isTTY && !process.argv.includes("--no-trust") && (await askYesNo(`Do you trust the files in ${cwd}? MOSS may grant directory access declared there. [y/N] `)));
      if (wantTrust) { await c.trustDir(cwd); console.log(`${DIM}trusted ${cwd}${RESET}`); }
    }
    await c.attach(sessionId);
  }

  // Ink cutover (Phase 3a Task 6): with the session bootstrapped (created/attached/trusted/resumed
  // and the policy seeded) — the SAME setup the legacy path uses — hand the interactive TTY to the
  // Ink renderer and skip ALL the legacy-only machinery below (the y/N approval reader, the stall
  // watchdog, the raw key-listener turn loop). The bridge was wired as this client's onEvent sink at
  // connect, so it already holds any attach-replay backlog; <App> flushes it on subscribe. The Ink
  // module graph is loaded here (dynamic import) so the non-TTY/-p/legacy branches never touch it.
  // waitUntilExit resolves when Ink unmounts (its default Ctrl+C exit); we then tear down the
  // dangling legacy timers/listener and exit cleanly, exactly as the legacy chat teardown does.
  if (inkMode) {
    const { mountTui } = await import("./tui/mount");
    // Welcome-banner data. Version: the unified @waifucave/moss-core CORE_VERSION (also correct for a
    // compiled binary, which has no adjacent package.json to read). Model: the resolved provider
    // model the daemon will use, read from settings.json (same source as `moss model`), best-effort
    // with an inert fallback so missing settings never blocks the interactive session.
    const version = CORE_VERSION;
    let model = "";
    let effort: string | undefined;
    try {
      const s = loadSettings(join(resolveMossHome(), "settings.json"));
      model = (s.provider?.model ?? "");
      effort = s.provider?.reasoningEffort; // T5 status chrome: the global effort half
    } catch { /* keep fallback */ }
    await mountTui({
      client: c, bridge: bridge!, sessionId, cwd, initialPolicy: policy, version, model,
      // T5 status chrome: global effort + the resume route's per-session overrides/activity seed
      // (all undefined on the fresh-session route — see their declarations above).
      effort, sessionModelOverride, sessionEffortOverride, initialActivity,
      ...(resumeTargetSeq !== undefined ? { resumeTargetSeq } : {}),
    }).waitUntilExit();
    // T5: printed AFTER waitUntilExit resolves — mountTui's own teardown has already written the
    // LEAVE escape by then (mount.ts's HARD CONSTRAINT 3 ordering), so this lands in the NORMAL
    // buffer, never the alt screen.
    process.stdout.write(formatResumeHint(sessionId));
    clearInterval(spinnerTimer);
    keyListener.destroy();
    c.close();
    process.exit(0);
  }

  // Persistent y/N approval reader. Installed unconditionally: chat because shift+tab can cycle
  // the policy INTO "ask" mid-session, and one-shot because approvals are possible under EVERY
  // policy since the Workflow launch gate cards even in auto (gate.ts's pre-auto-allow "ask" —
  // the historic `!auto` condition made a `-p --auto` Workflow launch unanswerable: the card
  // rendered, piped "y" lines were discarded, and the broker timed out at 300s into a denial).
  // When no approval is pending it early-returns — so during a running turn it coexists
  // harmlessly with the raw key listener (a keystroke just no-ops here), and during the composer
  // read it ignores the typed message. When an approval IS pending the raw key listener is
  // suspended (below), so this cooked handler reads the whole "y\n" line; on the last pending
  // approval it hands stdin back to the key listener.
  {
    process.stdin.on("data", (d) => {
      if (!cards.awaitingApproval) return;
      // Claim this chunk for the approval BEFORE any concurrently-armed readLine() onData (which is
      // later in the listener array) runs for the same "data" event, so it skips instead of also
      // submitting the answer as input. Reset on the next microtask — after both synchronous "data"
      // handlers for this chunk have run, and before the user's real next line can arrive.
      approvalConsumedChunk = true;
      queueMicrotask(() => { approvalConsumedChunk = false; });
      // SP-approvals T7: this legacy non-TUI reader stays plain y/N — it never renders or parses
      // `approval_requested.options` (that's the Ink TUI's pending-cards.tsx ApprovalCard only), so
      // a "y" here always means allow-once (no optionId), same as before this feature existed.
      // The card on screen takes the line (it hands stdin back to the key listener, then shows the next card).
      void cards.answerApproval(String(d));
    });
  }

  // Stall watchdog: one session-long poll. If the turn is running with nothing in flight (no tool
  // executing, no approval awaiting a human) and no event has landed for thresholdMs, assume the
  // turn is wedged and abort. Between turns (chat) wd.turnRunning is false, so it never false-fires.
  const thresholdMs = Number(process.env.MOSS_TURN_STALL_MS ?? 180000);
  wdTimer = setInterval(() => {
    if (isStalled(wd, Date.now(), thresholdMs)) {
      if (exiting) return;
      exiting = true;
      clearInterval(wdTimer);
      clearInterval(spinnerTimer);
      eraseBlockIfPinned();
      keyListener.destroy();
      console.error(`\n[stalled: no progress for ${Math.round((Date.now() - wd.lastEventAt) / 1000)}s — aborting]`);
      c.interrupt(sessionId).catch(() => {}).finally(() => process.exit(2));
    }
  }, 5000);
  wdTimer.unref?.(); // don't let the poll tick keep the process alive after normal completion

  // Sends one prompt and waits for the MAIN turn_completed. In chat the handler resolves this so
  // the loop continues; in one-shot the handler calls endHeadlessTurn → process.exit, so this
  // await never returns (the process is gone). The key listener is armed for the turn's duration.
  async function runOneTurn(text: string): Promise<void> {
    keyListener.beginTurn();
    const done = new Promise<void>((resolve) => { resolveTurn = resolve; });
    elicitationGate.beginSend();
    let seq: number;
    try { seq = await c.send(sessionId, text); } catch (err) { elicitationGate.sent(Number.MAX_SAFE_INTEGER); throw err; }
    for (const card of elicitationGate.sent(seq)) declineCard(card);
    await done;
  }

  if (chat) {
    // ctrl+C during the COOKED composer read raises SIGINT (raw mode is off there) → clean exit;
    // during a turn raw mode swallows SIGINT and the \x03 key handler covers it.
    process.on("SIGINT", () => { void teardownAndExit(0); });
    for (;;) {
      eraseBlockIfPinned(); // drop any lingering chrome before the composer
      atLineStart = true;
      composerActive = true; // Finding 1: block painting/erasing suspended for the span of this read
      const line = await readLine("› ");
      composerActive = false; // the composer resolved (line submitted or EOF) — the gate lifts immediately
      if (line === null) { await teardownAndExit(0); return; } // ctrl+D / EOF → exit
      if (line === "") continue; // empty line → re-prompt (no send)
      await runOneTurn(line);
    }
  }

  await runOneTurn(oneShotPrompt!); // one-shot: never returns — exits via the turn_completed branch above
  await new Promise(() => {}); // safety net if runOneTurn ever resolves unexpectedly
}

// Final-review Findings 3+4: pure arg-routing decision, factored out of the `import.meta.main`
// block below so it's cheaply unit-testable without any process/stdin/socket machinery. `argv` is
// the USER-supplied args (i.e. `process.argv.slice(2)` — argv[0] is the first real arg, not the
// binary/script path); `isTTY` is `process.stdin.isTTY && process.stdout.isTTY` from the caller.
//
//  - bare (`argv` empty) or a single bare `--auto`/`--plan` flag → "chat" (no sessionId): a fresh
//    session, policy seeded by whichever flag is present — runTurnSession reads `--auto`/`--plan`
//    back out of `process.argv` itself, so this route carries no policy field of its own.
//  - `resume <id>` with nothing after it, or with EXACTLY one of `--auto`/`--plan` and nothing
//    else, → "chat" WITH that sessionId (Finding 3: previously "--auto" was sent as literal prompt
//    text). A flag followed by more text (`resume <id> --auto and then some`) is NOT this case —
//    that's real prompt text starting with a flag-shaped word, unchanged below.
//  - `resume <id> <anything else>` → "resumeOneShot" (existing continue-headless behavior).
//  - everything else (subcommands, `-p`, `resume` with no id, …) → "fallthrough": defer to the
//    switch statement's existing handling, untouched.
//
// Finding 4: the two "chat" outcomes reachable with NO existing session (bare / --auto / --plan)
// require `isTTY` — a script piping into bare `moss` must keep seeing the original usage output,
// not silently open a chat loop it can't drive. (`resume <id>` chat entry is pre-existing,
// unflagged behavior and isn't gated here — see the fix report.)
export type CliRoute =
  | { kind: "chat"; existingSessionId?: string }
  | { kind: "resumeOneShot"; sessionId: string; text: string }
  | { kind: "version" }
  | { kind: "fallthrough" };

const isPolicyFlag = (s: string | undefined): boolean => s === "--auto" || s === "--plan";

export function routeCliInvocation(argv: string[], isTTY: boolean): CliRoute {
  const [cmd, sub, ...rest] = argv;
  if (cmd === undefined || isPolicyFlag(cmd)) {
    return isTTY ? { kind: "chat" } : { kind: "fallthrough" };
  }
  // App→CLI handoff Task 2: a real version flag. LEADING position only — as a later argv word
  // (`resume <id> -v`) it's someone else's argument, unchanged. Deliberately NOT gated on isTTY:
  // scripts are exactly who asks for --version. The matching `switch (cmdKey)` case prints/exits.
  if (cmd === "--version" || cmd === "-v") return { kind: "version" };
  if (cmd === "resume" && sub !== undefined) {
    const text = rest.join(" ");
    if (text === "" || isPolicyFlag(text)) return { kind: "chat", existingSessionId: sub };
    return { kind: "resumeOneShot", sessionId: sub, text };
  }
  return { kind: "fallthrough" };
}

// Plan-immunity Task 2, fix round 1 (whole-branch review, Important): the first pass gated
// send/watch/resume but left EIGHT more session-targeted verbs reaching chat/dispatch sessions
// with no check at all — proven live against a real daemon (`moss steer <chatId> "..."` injected
// a real user_message into a chat session's JSONL; `moss steer <dispatchId> "..."` started a real
// dispatch turn from the terminal; `moss bg peek <chatId> <task>` read chat output into the
// terminal). Each verb's logic is pulled out of its `case` block into its own small function here —
// client + params in, a plain discriminated result out, no console.log/process.exit inside — so the
// gate is directly unit-testable with a fake `MossClient` (`test/cli-verb-gates.test.ts`, same
// recorded-calls double as tui/commands.test.ts's own `makeClient`) instead of only reachable by
// hand through a real CLI invocation. Every `case` block below stays a thin, obviously-correct
// wrapper: resolve argv, call the route function, print/exit on the result exactly as before this
// fix — the console output strings are byte-identical to what each case block printed previously.
export async function runAddDirRoute(c: MossClient, sessionId: string, path: string, persist: boolean): Promise<{ ok: true; roots: string[] } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  return { ok: true, roots: await c.addDir(sessionId, path, persist) };
}

export async function runCdRoute(c: MossClient, sessionId: string, cwd: string): Promise<{ ok: true; cwd: string } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  return { ok: true, cwd: await c.setCwd(sessionId, cwd) };
}

export async function runSteerRoute(c: MossClient, sessionId: string, text: string): Promise<{ ok: true; injected: boolean } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  const r = await c.steer(sessionId, text);
  return { ok: true, injected: r.injected };
}

export async function runInterruptRoute(c: MossClient, sessionId: string): Promise<{ ok: true; wasRunning: boolean } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  const r = await c.interrupt(sessionId);
  return { ok: true, wasRunning: r.wasRunning };
}

export async function runCompactRoute(c: MossClient, sessionId: string): Promise<{ ok: true; compacted: boolean; uptoSeq: number; summaryChars: number; requested?: boolean } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  const r = await c.compact(sessionId);
  return { ok: true, ...r };
}

export async function runBgListRoute(c: MossClient, sessionId: string): Promise<{ ok: true; tasks: Array<{ taskId: string; command: string; status: string; exitCode: number | null; startedAt: number }> } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  return { ok: true, tasks: await c.bgList(sessionId) };
}

export async function runBgPeekRoute(c: MossClient, sessionId: string, taskId: string): Promise<{ ok: true; chunk: string; status: string; exitCode: number | null } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  const r = await c.bgPeek(sessionId, taskId);
  return { ok: true, ...r };
}

export async function runBgKillRoute(c: MossClient, sessionId: string, taskId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
  const check = checkCodeSession(sessions, sessionId);
  if (!check.ok) return { ok: false, message: check.message };
  await c.bgKill(sessionId, taskId);
  return { ok: true };
}

/**
 * WS-19 (W19-11) — `moss credentials`'s decision, extracted from its `case` block exactly the way
 * the eight session verbs above were: store + args in, a plain discriminated result out, nothing
 * printed and nothing exited. That is what makes it testable on a `FileSecretStore` in a temp dir —
 * the `case` block's real `KeychainSecretStore` can never be used from a test (`keychainService()`
 * resolves the REAL `com.waifucave.moss.core` service when no home is passed, and these tests must never
 * touch it).
 *
 * `readKey` is injected for the same reason: the real one is `readSecret`'s masked raw-mode TTY
 * prompt, and it is the ONLY way this command accepts a value — never a flag, never a stdin pipe,
 * never an env var, because a key on a command line lands in shell history and `ps` output.
 *
 * It is NOT called until the verb and the provider id are known to be well-formed, so a typo in the
 * provider id never leaves the user staring at a masked prompt for a key that was going to be
 * refused anyway.
 */
/**
 * WS-19 (fix round 4) — THE CLI's CREDENTIAL DOORS GO THROUGH THE DAEMON WHEN ONE IS LISTENING.
 *
 * Every credential verb here used to write the Keychain IN-PROCESS. That is still the right
 * fallback — `moss login` has always worked with no daemon, and a credential door whose first
 * move is to reach the daemon is useless in exactly the state a user reaches for it — but it left
 * the daemon ignorant of the change. A live child's `Options.provider.authRef` is fixed at spawn, so
 * a key added from the terminal did not reach a session already running until the 900 s idle reap:
 * the same journey the whole-branch review's MAJOR 1 caught on the RPC door, surviving on this one.
 * And the CLI printed "no daemon restart needed" while it was true only in the weakest sense.
 *
 * So: if the socket answers, the verb becomes the daemon's OWN `credential.set`/`credential.remove`
 * — which stores the value AND replaces every live child on that provider — and otherwise it writes
 * the store directly and SAYS SO, because "the key is stored, live sessions pick it up on their next
 * turn" is a different promise from "it is in effect now" and the user is owed the difference.
 *
 * THE VALUE'S PATH IS UNCHANGED IN KIND: a masked TTY prompt, then either a `SecretStore` write or
 * one frame over the local Unix socket (0600, same machine, same user). It is never logged on either
 * path, and it is never a flag, a pipe or an env var.
 *
 * THE TOOL ROWS: `web-search` (the legacy Brave key) is read by NOTHING since the 2026-09-18 web-tools
 * ruling retired `web_search` — the row survives only so a stored key can be REMOVED, and
 * `credential.set` refuses it typed. **`exa` is the live one** and it is no longer read per call either
 * (2026-09-18, agent SDK 0.0.17): a MOSS child's `Options.web.search.authRef` names it,
 * and whether it exists decides chat's and dispatch's tool surface — so it goes through the daemon
 * exactly like a provider key, and `evictSessionsForCredential` replaces every MOSS-leg child for
 * it. Both still fall back to an in-process write with no daemon, so `moss login --exa-key` keeps
 * working on a machine whose daemon is down; the printed note says which happened.
 */
export interface CredentialRpcDoor {
  request(method: string, params?: unknown): Promise<any>;
  close(): void;
}

export type CredentialWriteResult =
  | { ok: true; via: "daemon" | "in-process"; removed?: boolean }
  | { ok: false; message: string; code?: string; door?: string };

/** The typed refusal an RPC rejection carries, when it carries one (`client.ts` attaches the
 *  envelope's `data`). A transport failure has none — that is the fall-back-to-local case. */
function typedRefusalOf(err: unknown): { message: string; code?: string; door?: string } | undefined {
  const rpc = (err as { rpc?: { message?: string; data?: { code?: string; door?: string } } } | null)?.rpc;
  if (rpc?.data?.code === undefined) return undefined;
  return { message: rpc.message ?? "the credential was refused", code: rpc.data.code, ...(rpc.data.door === undefined ? {} : { door: rpc.data.door }) };
}

export async function writeCredentialThroughDaemonOrLocally(
  op: { kind: "set"; providerId: string; apiKey: string } | { kind: "remove"; providerId: string },
  secrets: SecretStore,
  openDaemon?: () => Promise<CredentialRpcDoor | undefined>,
): Promise<CredentialWriteResult> {
  const { METHODS } = await import("@waifucave/moss-protocol");
  const door = openDaemon === undefined ? undefined : await openDaemon();
  if (door !== undefined) {
    try {
      if (op.kind === "set") {
        await door.request(METHODS.credentialSet, { providerId: op.providerId, apiKey: op.apiKey });
        return { ok: true, via: "daemon" };
      }
      const res = await door.request(METHODS.credentialRemove, { providerId: op.providerId });
      return { ok: true, via: "daemon", removed: res?.removed === true };
    } catch (err) {
      // A TYPED refusal is the daemon's answer and stands — retrying it locally would store a value
      // the daemon just refused. Anything else (a dropped socket, a timeout) is a transport problem,
      // and the in-process path below is exactly what it degrades to.
      const refusal = typedRefusalOf(err);
      if (refusal !== undefined) return { ok: false, ...refusal };
    } finally {
      try { door.close(); } catch { /* already closed */ }
    }
  }
  const { setCredential, removeCredential } = await import("@waifucave/moss-core");
  if (op.kind === "set") {
    const refusal = await setCredential(secrets, op.providerId, op.apiKey);
    return refusal === undefined
      ? { ok: true, via: "in-process" }
      : { ok: false, message: refusal.message, code: refusal.code, ...(refusal.door === undefined ? {} : { door: refusal.door }) };
  }
  const outcome = await removeCredential(secrets, op.providerId);
  return "code" in outcome
    ? { ok: false, message: outcome.message, code: outcome.code, ...(outcome.door === undefined ? {} : { door: outcome.door }) }
    : { ok: true, via: "in-process", removed: outcome.removed };
}

/**
 * B-1 (2026-09-19): tell a LIVE daemon that the Keychain moved under it.
 *
 * `moss login` (the ChatGPT/Codex OAuth flow) and bare `moss logout` write
 * `codex-oauth:default` IN-PROCESS — deliberately, and they always have: a login door whose first move
 * is to reach the daemon is useless in exactly the state a user reaches for it. They cannot go through
 * `credential.set`/`credential.remove` either, since that door takes an API-KEY string and this material
 * is an OAuth record.
 *
 * So a running daemon has no way to learn about them. Since the daemon's own background jobs (titles,
 * the bash safety reviewer, the dreamer, the session cleaner) resolve their provider from a CACHED
 * credential-presence snapshot, that meant: sign in with ChatGPT, and those jobs stay inert until a
 * restart; sign out, and they keep trying a credential that is gone. This closes it by calling
 * `credential.list`, whose handler reconciles the daemon's view (an EXISTING method on purpose — a new
 * one would engage CLAUDE.md's whole RPC checklist for a call that returns nothing new).
 *
 * Best-effort by construction: no daemon, no token, a stale socket, a refusal — all answer `false`, and
 * the caller says "stored only" exactly as it did before. The daemon-side router ALSO self-heals from the
 * symptom (a refused internal call asks for a rate-limited re-probe), so this is the fast path, not the
 * only one.
 */
export async function notifyDaemonOfOutOfBandCredentialChange(
  openDaemon: () => Promise<CredentialRpcDoor | undefined>,
): Promise<boolean> {
  const door = await openDaemon();
  if (door === undefined) return false;
  try {
    const { METHODS } = await import("@waifucave/moss-protocol");
    await door.request(METHODS.credentialList, {});
    return true;
  } catch {
    return false;
  } finally {
    try { door.close(); } catch { /* already closed */ }
  }
}

/** What a credential verb prints about WHERE the change landed — the difference between "it is in
 *  effect now" and "it is stored, and the next turn will pick it up". */
export function credentialEffectNote(via: "daemon" | "in-process"): string {
  return via === "daemon"
    ? "in effect now — any session already running on it was re-armed"
    : "the daemon isn't running, so it's stored only; sessions pick it up on their next turn";
}

export type CredentialsRouteResult =
  | { ok: true; kind: "list"; rows: CredentialRow[] }
  | { ok: true; kind: "set"; providerId: string; via: "daemon" | "in-process" }
  | { ok: true; kind: "remove"; providerId: string; removed: boolean; via: "daemon" | "in-process" }
  | { ok: false; message: string; code?: string; door?: string };

export async function runCredentialsRoute(
  secrets: SecretStore,
  home: string,
  verb: string | undefined,
  providerId: string | undefined,
  readKey: () => Promise<string>,
  openDaemon?: () => Promise<CredentialRpcDoor | undefined>,
): Promise<CredentialsRouteResult> {
  const { credentialRows, CredentialStoreUnavailable } = await import("@waifucave/moss-core");
  switch (verb ?? "list") {
    case "list":
      // READ-ONLY, so it stays in-process on purpose: it needs no daemon, it changes nothing, and
      // `moss credentials` must answer on a machine whose daemon is down.
      try {
        return { ok: true, kind: "list", rows: await credentialRows(secrets, home) };
      } catch (err) {
        // Review Minor 4: a store that would not answer ANY probe is a typed refusal, never a list
        // of absent rows — printing "none stored" for a locked Keychain invites the user to
        // re-enter keys they already have.
        if (err instanceof CredentialStoreUnavailable) return { ok: false, message: err.message, code: err.code };
        throw err;
      }
    case "set": {
      if (!providerId) return { ok: false, message: "usage: moss credentials set <providerId>" };
      const written = await writeCredentialThroughDaemonOrLocally({ kind: "set", providerId, apiKey: await readKey() }, secrets, openDaemon);
      return written.ok ? { ok: true, kind: "set", providerId, via: written.via } : written;
    }
    case "remove": {
      if (!providerId) return { ok: false, message: "usage: moss credentials remove <providerId>" };
      const written = await writeCredentialThroughDaemonOrLocally({ kind: "remove", providerId }, secrets, openDaemon);
      return written.ok ? { ok: true, kind: "remove", providerId, removed: written.removed === true, via: written.via } : written;
    }
    default:
      return { ok: false, message: "usage: moss credentials [list] | credentials set <providerId> | credentials remove <providerId>" };
  }
}

/** WS-19 (W19-11): `moss logout --openai`, extracted for the same reason. Clears BOTH the material
 *  record and the legacy raw record — the same pair the bare Codex sign-out clears for its own
 *  provider — so a rotated-away key is never left live under the old name. */
export async function runLogoutOpenAiRoute(
  secrets: SecretStore,
  legacyName: string,
  openDaemon?: () => Promise<CredentialRpcDoor | undefined>,
): Promise<{ ok: true; removed: boolean; via: "daemon" | "in-process" } | { ok: false; message: string }> {
  const written = await writeCredentialThroughDaemonOrLocally({ kind: "remove", providerId: "openai" }, secrets, openDaemon);
  if (!written.ok) return { ok: false, message: written.message };
  // The LEGACY raw record is this door's own business either way — the daemon's `credential.remove`
  // knows only about the material slot, and a stale `openai-api-key` left behind would still be read
  // by `readOpenAiApiKey`'s fallback.
  const legacyRemoved = await secrets.delete(legacyName);
  return { ok: true, removed: written.removed === true || legacyRemoved, via: written.via };
}

// Guarded so `main.ts` can be imported (e.g. by tests, for INIT_PROMPT/runTurnSession) without
// executing the CLI — import.meta.main is true only when this file is the entry point.

// --- Login start and supervision (lane C, C-M1; spec §3.1) ---------------------------------------
function currentDaemonPlatform(): "darwin" | "linux" | "win32" {
  return process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
}

/** This computer's login spec for the running binary and the current home and profile. `app` is the
 *  app's executable (macOS: its bundle), which the installer passes with `--app`. */
function currentLoginSpec(app?: string): LoginSpec {
  const home = resolveMossHome();
  return {
    os: currentDaemonPlatform(), bin: process.execPath, home, logsDir: join(home, "logs"), profile: resolveMossProfile(),
    ...(app ? { app: { bin: resolve(app) } } : {}),
  };
}

const AUTOSTART_USAGE = "usage: moss autostart enable|disable [--stop]|stop|remove|refresh [--leaving <install folder>]|start|status [--json] [--app <path to the app>]";

/** Whether a process's executable is the daemon's binary (`bin`, or this CLI's own when they're one binary). */
function isDaemonImage(image: string | null, bin: string): boolean {
  if (image === null) return false;
  const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
  return [bin, process.execPath].some((b) => real(b) === real(image));
}

/** Stop the running daemon for an uninstaller (`disable --stop`, `remove`): the pair's quit first
 *  (`pair.quit` as the CLI, so the daemon tells the app and exits 0, and `supervise` ends), else
 *  SIGTERM to the lock holder on macOS and Linux (the same clean stop), then the OS's own stop if it
 *  is still there after 10 s. */
async function stopRunningDaemon(spec: LoginSpec): Promise<string> {
  const lockFile = join(spec.home, "run", spec.os === "win32" ? "core.pid" : "core.lock");
  let pid = -1;
  try { pid = Number(JSON.parse(readFileSync(lockFile, "utf8")).pid); } catch { /* no holder recorded */ }
  const alive = () => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
  const r = await stopDaemonCleanly({
    answers: () => endpointAnswers(socketPath()),
    stillRunning: alive,
    async requestQuit() {
      try {
        const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness);
        if (token) { await mossCall(socketPath(), { role: "cli", token, clientName: "moss-autostart" }, "pair.quit", { handOver: false }); return true; }
      } catch { /* an older daemon, or a token it won't take: fall back */ }
      if (spec.os === "win32" || !(pid > 0)) return false;
      // Only a process running the daemon's binary is signalled (review M5): a pid in the lock file may have
      // been reused since.
      if (!isDaemonImage(processImage(pid), spec.bin)) return false;
      try { process.kill(pid, "SIGTERM"); return true; } catch { return false; }
    },
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  });
  if (r !== "timed-out") return r;
  await stopThroughOs(spec, bunRunner);
  // Windows: a daemon the app started isn't the task's, so `schtasks /End` can't reach it; it is ended by its
  // pid, and only while that pid is still the daemon's binary (review M5).
  if (spec.os === "win32" && alive() && isDaemonImage(processImage(pid), spec.bin)) { try { process.kill(pid); } catch { /* gone */ } }
  // Done only when its endpoint is gone and the lock holder with it (an upgrade replaces the files next).
  for (let i = 0; i < 75; i++) {
    if (!alive() && !(await endpointAnswers(socketPath()))) return "stopped through the OS";
    await Bun.sleep(200);
  }
  return "still running";
}

/** `moss autostart enable|disable|stop|remove|start|status [--json] [--app <path>]`: login start on this OS. The
 *  definitions run `moss-core supervise` on the running binary (`process.execPath`); lane M's
 *  installer invokes the installed binary, and passes the app's path with `--app` so the daemon can
 *  start the app (spec §3.1). `disable` turns off only the login trigger: the running pair keeps
 *  running and either side can still start the other. `remove` is for an uninstaller. */
/** `moss account|session|bot delete` (delete-cli.ts): typed DELETE in the person's terminal, then the engine's method. */
async function runPersonDelete(argv: readonly string[]): Promise<number> {
  const { runDelete } = await import("./delete-cli");
  if (!(await endpointAnswers(socketPath()))) { console.error("MOSS isn't running on this computer: start it, then try again"); return 1; }
  const c = await connect("cli-delete");
  const lines = (async function* () { for await (const l of console) yield l; })();
  try {
    return await runDelete(argv, {
      request: (method, params) => c.request(method, params),
      interactive: process.stdin.isTTY === true,
      readLine: async () => { const n = await lines.next(); return n.done ? null : String(n.value); },
      out: (l) => console.log(l), err: (l) => console.error(l),
    });
  } finally {
    c.close();
  }
}

/** `moss autostart refresh [--leaving <install folder>]`: an uninstaller that leaves the other app (packaging/windows/*.nsh) writes the
 *  definitions again from what is installed now, login start on or off as it was, and nothing in <install folder> a candidate for the
 *  host (its files are still on disk while the uninstaller runs); with nothing registered, nothing is written. */
async function runAutostartRefresh(rest: readonly string[]): Promise<void> {
  const leavingAt = rest.indexOf("--leaving");
  const leaving = leavingAt >= 0 ? rest[leavingAt + 1] : undefined;
  if (leavingAt >= 0 && !leaving) { console.error(AUTOSTART_USAGE); process.exitCode = 1; return; }
  const base = currentLoginSpec();
  if (!isDefaultMossHome(base.home, base.profile)) {
    console.error(`autostart serves the ${base.profile} profile's default home; MOSS_HOME is ${base.home}`);
    process.exitCode = 1;
    return;
  }
  // The definitions must run a real `moss-core` binary; under `bun src/main.ts` the executable is bun.
  if (/[\\/]bun(\.exe)?$/.test(process.execPath)) {
    console.error("autostart refresh needs the compiled moss-core binary");
    process.exitCode = 1;
    return;
  }
  const winUser = base.os === "win32" ? await windowsUserSid(bunRunner) : undefined;
  const withUser: LoginSpec = winUser ? { ...base, winUser } : base;
  const hostBin = hostExecutable(withUser.home, withUser.os, leaving ? existsOutside(leaving, withUser.os) : undefined);
  const spec: LoginSpec = hostBin ? { ...withUser, host: { bin: hostBin.bin } } : withUser;
  mkdirSync(spec.logsDir, { recursive: true });
  const st = await loginRefresh(spec, liveLoginOsDeps());
  console.log(st.state === "not-installed" ? `autostart: nothing registered (${spec.profile}); unchanged` : `autostart refreshed (${spec.profile}, ${st.state}); the host: ${spec.host?.bin ?? "none"}`);
}

/** Linux's `autostart status`: the unit's state as systemd says it, whether the engine answers on its socket, and the two together. */
export function linuxEngineFacts(unitState: string | undefined, answering: boolean): { unitState?: string; unitActive?: boolean; answering?: boolean; starting?: boolean } {
  if (unitState === undefined) return {};
  const unitActive = unitState === "active" || unitState === "activating" || unitState === "reloading";
  return { unitState, unitActive, answering, starting: unitActive && !answering };
}

export function linuxEngineLine(unitState: string, answering: boolean): string {
  const f = linuxEngineFacts(unitState, answering);
  return `engine: ${f.starting ? `starting (the unit is ${unitState}, the engine does not answer yet)` : answering ? `answering (the unit is ${unitState})` : `not running (the unit is ${unitState})`}`;
}

/** The lines `autostart status [--json]` prints for a login status. `running` is whether the engine answers on its socket. Linux adds what the
 *  service manager says of the unit and the two together: a unit can be active while the engine under it is still starting (or waiting on
 *  something), which `running` alone does not tell. With no user service manager (`st.note`) it says when the engine starts instead. */
export function autostartStatusOutput(st: LoginStatus, o: { json: boolean; answering: boolean; unchanged?: boolean }): string[] {
  const installed = st.state !== "not-installed";
  if (o.json) {
    return [JSON.stringify({ state: st.state, registered: installed, loginStart: st.state === "enabled", running: o.answering, label: st.label, ...(st.unitPath ? { unit: st.unitPath } : {}), ...(o.unchanged !== undefined ? { unchanged: o.unchanged } : {}), ...linuxEngineFacts(st.unitState, o.answering), ...(st.note !== undefined ? { note: st.note } : {}) })];
  }
  const lines = [`autostart: ${st.state}${st.unitPath ? ` (${st.unitPath})` : ""}${installed ? " [registered]" : ""}`];
  if (st.unitState !== undefined) lines.push(linuxEngineLine(st.unitState, o.answering));
  if (st.note !== undefined) lines.push(`login start: ${st.note}`);
  return lines;
}

async function runAutostartCommand(sub: string | undefined, rest: readonly string[] = []): Promise<void> {
  // A test-marked build (scripts/test-build.ts) never registers a login item or starts anything through the OS.
  if (typeof __MOSS_TEST_BUILD__ === "string") { console.error(TEST_BUILD_NO_OS_START); process.exitCode = 1; return; }
  // `start` is `moss daemon start` under the name the app calls (E-M1): through the OS, never as
  // the caller's child.
  if (sub === "start") { await runDaemonStart(); return; }
  if (sub === "refresh") { await runAutostartRefresh(rest); return; }
  const appAt = rest.indexOf("--app");
  const app = appAt >= 0 ? rest[appAt + 1] : undefined;
  if (appAt >= 0 && !app) { console.error(AUTOSTART_USAGE); process.exitCode = 1; return; }
  const base = currentLoginSpec(app);
  // Windows: the task and its logon trigger name this user by SID.
  const winUser = base.os === "win32" ? await windowsUserSid(bunRunner) : undefined;
  const withUser: LoginSpec = winUser ? { ...base, winUser } : base;
  // Windows and Linux: the host's on-demand task or unit runs the host executable the apps' records name (host-exe.ts's one rule);
  // written again by every enable and disable, so an upgrade or another install moves it.
  // `status` reads it too, to say whether an `enable` from this binary would change anything (`unchanged`, below).
  const hostBin = (sub === "enable" || sub === "disable" || sub === "status") && isDefaultMossHome(withUser.home, withUser.profile) ? hostExecutable(withUser.home, withUser.os) : undefined;
  const spec: LoginSpec = hostBin ? { ...withUser, host: { bin: hostBin.bin } } : withUser;
  // One login unit per profile, serving the profile's default home: a unit for another home would
  // take over the profile's label.
  if (sub !== "status" && sub !== undefined && !isDefaultMossHome(spec.home, spec.profile)) {
    console.error(`autostart serves the ${spec.profile} profile's default home; MOSS_HOME is ${spec.home}`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(spec.logsDir, { recursive: true });
  const os = liveLoginOsDeps();
  switch (sub ?? "status") {
    case "enable": {
      // The unit must run a real `moss-core` binary; under `bun src/main.ts` the executable is bun.
      if (/[\\/]bun(\.exe)?$/.test(process.execPath)) {
        console.error("autostart enable needs the compiled moss-core binary; in dev, run the daemon with: moss daemon run");
        process.exitCode = 1;
        return;
      }
      const st = await loginEnable(spec, os);
      console.log(st.registered ? `autostart enabled (${st.label})` : `autostart: wrote the unit but the OS did not register it (${st.label})`);
      if (st.note !== undefined) console.log(`login start: ${st.note}`);
      if (!st.registered) process.exitCode = 1;
      break;
    }
    case "disable": {
      // Login start off. The running pair keeps running unless `--stop` (an uninstaller, which needs the
      // daemon's files free); `remove` stops it too and takes everything away.
      const stopped = rest.includes("--stop") ? await stopRunningDaemon(spec) : null;
      await loginDisable(spec, os);
      console.log(stopped === null
        ? `autostart disabled (${spec.profile}); MOSS can still be started, and keeps running`
        : `autostart disabled (${spec.profile}); the daemon: ${stopped}`);
      break;
    }
    case "stop": {
      // An upgrade (lane M, #174): the running pair stopped cleanly, the login entry kept as it is, so the new
      // version starts at the next login or `autostart start`. Succeeds when nothing is running.
      const stopped = await stopRunningDaemon(spec);
      // Windows: a host the engine started through its task ends with it (an uninstall or an upgrade replaces the files it runs from).
      await endHostTask(spec, bunRunner);
      console.log(`the daemon: ${stopped}; autostart unchanged (${spec.profile})`);
      if (stopped === "still running") process.exitCode = 1;
      break;
    }
    case "remove": {
      const stopped = await stopRunningDaemon(spec);
      await loginRemove(spec, os);
      console.log(`autostart removed (${spec.profile}); the daemon: ${stopped}`);
      break;
    }
    case "status": {
      // "registered": the daemon's definition is installed, so it can be started (`autostart start`),
      // whether or not login start is on. An app enables only when it isn't: "disabled" is the user's
      // choice and stays.
      const st = await loginStatus(spec, os);
      const installed = st.state !== "not-installed";
      // `unchanged`: an `enable` run now from this binary would write nothing new (macOS and Linux; Windows can't say), so an
      // app that finds the item registered and unchanged doesn't run it at every start.
      const unchanged = installed && isDefaultMossHome(spec.home, spec.profile) ? enableWouldChangeNothing(spec) : undefined;
      for (const line of autostartStatusOutput(st, { json: rest.includes("--json"), answering: await endpointAnswers(socketPath()), ...(unchanged !== undefined ? { unchanged } : {}) })) console.log(line);
      break;
    }
    default:
      console.error(AUTOSTART_USAGE);
      process.exitCode = 1;
  }
}

/** After asking the OS to start the engine: wait for it to answer, up to `OS_STARTED_WAIT_MS` when the OS took the start. A start the OS
 *  refused (`failed`) is said at once after one look (an engine someone else's start brought up meanwhile): waiting it out only
 *  delayed the caller's own next ask, which the app makes on its own schedule. */
export async function waitForOsStart(d: { result: "started" | "failed"; answers: () => Promise<boolean>; sleep: (ms: number) => Promise<unknown>; now: () => number }): Promise<"answered" | "refused" | "timeout"> {
  if (d.result === "failed") return (await d.answers()) ? "answered" : "refused";
  const deadline = d.now() + OS_STARTED_WAIT_MS;
  while (d.now() < deadline) {
    if (await d.answers()) return "answered";
    await d.sleep(AUTOLAUNCH_POLL_MS);
  }
  return "timeout";
}

const ENGINE_PREPARE_USAGE = "usage: moss-core engine prepare --app <the app's bundle path> [--build <id>] [--start]";

/**
 * `moss-core engine prepare --app <bundle> [--build <id>] [--start]`: what an app did with three or four runs of this binary at every
 * start (`engine install`, `autostart status`, `autostart enable`, `autostart start`, each loading the whole engine), in one run:
 *   1. `engine install`'s placement (the same command, the same checks and lock);
 *   2. the login item, registered again from the home's copy only when it is registered and an enable would change it (`unchanged`);
 *      the dev profile's item is left alone, as before;
 *   3. with `--start` and no engine answering: the item registered when none is installed (never one the person turned off), the
 *      engine started through the OS and waited for (`waitForOsStart`).
 * It prints one JSON line: `engine install`'s fields, plus `registered`, `unchanged`, `reregistered` and `start` (`running`,
 * `answered`, `refused`, `timeout` or `no-login-unit`) where they apply. A test-marked build, a home other than the profile's own or a
 * run under plain Bun touches no login item and starts nothing (as `autostart` refuses there): it prints the placement alone.
 */
/** How long one OS command (`launchctl`, `systemctl --user`, `schtasks`) or a run of the home's copy may take inside `engine prepare`:
 *  one that hangs is killed there, so prepare always ends and the app's start never waits on it for good. */
export const PREPARE_OS_COMMAND_MS = 10_000;
const PREPARE_ENABLE_FROM_MS = 30_000;

/** `bunRunner` with a bound: the command is killed (SIGKILL) after `ms` and reported as failed. */
export function boundedRunner(ms: number): Runner {
  return async (argv) => {
    try {
      const proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: ms, killSignal: "SIGKILL" });
      // Read while it runs (a long answer must not fill the pipe), but never wait on the pipe once it was killed: a process it left
      // behind could hold the pipe open for as long as it likes.
      const texts = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const code = await proc.exited;
      if (proc.signalCode !== null) { texts.catch(() => undefined); return { ok: false, out: `killed after ${ms} ms` }; }
      const [out, err] = await texts;
      return { ok: code === 0, out: out + err };
    } catch (e) {
      return { ok: false, out: (e as Error).message };
    }
  };
}

async function runEnginePrepare(argv: readonly string[]): Promise<number> {
  const run = boundedRunner(PREPARE_OS_COMMAND_MS);
  // The app that asked sends SIGTERM when it quits: the placement (under its lock) finishes, and nothing is started.
  let leaving = false;
  process.on("SIGTERM", () => { leaving = true; });
  return await enginePrepare(argv, {
    own: { release: CORE_VERSION, ...(ENGINE_BUILD !== undefined ? { build: ENGINE_BUILD } : {}) },
    enableFrom: async (binary) => {
      const env: Record<string, string | undefined> = { ...process.env };
      const p = Bun.spawn([binary, "autostart", "enable"], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: PREPARE_ENABLE_FROM_MS, killSignal: "SIGKILL" });
      return (await p.exited) === 0 && p.signalCode === null;
    },
    disableFrom: async (binary) => {
      const env: Record<string, string | undefined> = { ...process.env };
      const p = Bun.spawn([binary, "autostart", "disable"], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: PREPARE_ENABLE_FROM_MS, killSignal: "SIGKILL" });
      return (await p.exited) === 0 && p.signalCode === null;
    },
    gone: () => leaving,
    install: (args, out) => runEngineInstall(args, { home: resolveMossHome(), out, err: (l) => console.error(l) }),
    spec: async (homeCopy) => {
      if (typeof __MOSS_TEST_BUILD__ === "string" || /[\\/]bun(\.exe)?$/.test(process.execPath)) return undefined;
      const base: LoginSpec = { ...currentLoginSpec(), bin: homeCopy ?? process.execPath };
      if (!isDefaultMossHome(base.home, base.profile)) return undefined;
      const winUser = base.os === "win32" ? await windowsUserSid(run) : undefined;
      const withUser: LoginSpec = winUser ? { ...base, winUser } : base;
      const hostBin = hostExecutable(withUser.home, withUser.os);
      const spec: LoginSpec = hostBin ? { ...withUser, host: { bin: hostBin.bin } } : withUser;
      mkdirSync(spec.logsDir, { recursive: true });
      return spec;
    },
    os: liveLoginOsDeps(run),
    startThroughOs: (spec) => startDaemonThroughOs(spec, run),
    answers: () => endpointAnswers(socketPath()),
    sleep: (ms) => Bun.sleep(ms),
    now: Date.now,
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}

/** `engine prepare`'s steps over their seams (the tests drive them with a temp home and a fake OS). */
export async function enginePrepare(argv: readonly string[], d: {
  install(argv: readonly string[], out: (line: string) => void): Promise<number>;
  /** The login item's spec naming `homeCopy` (or this binary), or undefined where no login item is touched. */
  spec(homeCopy: string | undefined): Promise<LoginSpec | undefined>;
  os: LoginOsDeps;
  startThroughOs(spec: LoginSpec): Promise<DaemonStartResult>;
  answers(): Promise<boolean>;
  sleep(ms: number): Promise<unknown>;
  now(): number;
  out(line: string): void;
  err(line: string): void;
  /** This binary's own release and build: the login definition is written here only for a home copy of the very same. */
  own: { release: string; build?: string };
  /** `<binary> autostart enable`, run FROM the home's copy (a newer one than this binary writes its own, newer, definition). */
  enableFrom(binary: string): Promise<boolean>;
  /** `<binary> autostart disable`, run from the home's copy likewise: its definitions written again, login start left off. */
  disableFrom(binary: string): Promise<boolean>;
  /** The app that asked is leaving (it sent SIGTERM): nothing is started for it. */
  gone(): boolean;
}): Promise<number> {
  const start = argv.includes("--start");
  const placedLines: string[] = [];
  const code = await d.install(argv.filter((a) => a !== "--start"), (l) => placedLines.push(l));
  if (code !== 0) {
    if (code === 2) d.err(ENGINE_PREPARE_USAGE);
    return code;
  }
  let placed: Record<string, unknown> = {};
  try { placed = JSON.parse(placedLines.at(-1) ?? "{}") as Record<string, unknown>; } catch { /* said as it is */ }
  const out: Record<string, unknown> = { ...placed };
  const say = (): number => { d.out(JSON.stringify(out)); return 0; };
  // The login item names the home's copy when there is a usable one (what `autostart` run FROM that copy wrote), else this binary.
  const homeCopy = typeof placed.binary === "string" && placed.unsafe !== true && existsSync(placed.binary) ? placed.binary : undefined;
  const spec = await d.spec(homeCopy);
  if (spec === undefined) return say();
  const state = (await loginStatus(spec, d.os)).state;
  let registered = state !== "not-installed";
  // The definition is this binary's to write only when the home holds this very copy; a newer one (another app placed it) writes
  // its own, through `autostart enable` run from it, so an older app never writes an older definition over a newer one.
  const sameCopy = homeCopy === undefined || (placed.release === d.own.release && (placed.build === undefined || d.own.build === undefined || placed.build === d.own.build));
  const enable = async (): Promise<boolean> => (sameCopy ? (await loginEnable(spec, d.os)).registered : await d.enableFrom(homeCopy!));
  // Registered again only while login start is on: an item the person turned off (`autostart disable`: macOS's parked item, Linux's
  // disabled unit, Windows' task with its logon trigger off) stays off on every OS.
  if (homeCopy !== undefined && spec.profile !== "dev" && state === "enabled") {
    const unchanged = sameCopy ? enableWouldChangeNothing(spec) : undefined;
    if (unchanged !== undefined) out.unchanged = unchanged;
    if (unchanged !== true) out.reregistered = await enable();
  }
  // Turned off by the person: its definitions are still kept current (an older engine's item named another binary and an older
  // ProcessType), written again with login start left off (`autostart disable`'s own step), only when that changes them.
  // (macOS and Linux, whose definitions are files; Windows' tasks are left as they are.)
  if (homeCopy !== undefined && spec.profile !== "dev" && state === "disabled" && spec.os !== "win32") {
    if (!sameCopy) out.refreshedOff = await d.disableFrom(homeCopy);
    else if (disableWouldChangeNothing(spec) === false) { await loginDisable(spec, d.os); out.refreshedOff = true; }
  }
  if (start && d.gone()) out.start = "left";
  else if (start) {
    if (await d.answers()) out.start = "running";
    else {
      // Registered only when none is installed: an item the person turned off stays off.
      if (spec.profile !== "dev" && !registered) registered = await enable();
      const r = await d.startThroughOs(spec);
      out.start = r === "not-installed" ? "no-login-unit" : await waitForOsStart({ result: r, answers: d.answers, sleep: d.sleep, now: d.now });
    }
  }
  out.registered = registered;
  return say();
}

/** `moss daemon start`: start the daemon through the OS (never as this process's child) and wait
 *  until it answers. The app's side runs this when no daemon answers (spec §3.1). */
async function runDaemonStart(): Promise<void> {
  if (typeof __MOSS_TEST_BUILD__ === "string") { console.error(TEST_BUILD_NO_OS_START); process.exitCode = 1; return; }
  const path = socketPath();
  if (await endpointAnswers(path)) { console.log("moss-core is already running"); return; }
  const spec = currentLoginSpec();
  if (!isDefaultMossHome(spec.home, spec.profile)) {
    console.error(`the login unit serves the ${spec.profile} profile's default home; for MOSS_HOME ${spec.home} run: moss daemon run`);
    process.exitCode = 1;
    return;
  }
  const r = await startDaemonThroughOs(spec, bunRunner);
  if (r === "not-installed") {
    console.error("moss-core has no login unit for this profile; run: moss autostart enable (or, in dev: moss daemon run)");
    process.exitCode = 1;
    return;
  }
  const outcome = await waitForOsStart({ result: r, answers: () => endpointAnswers(path), sleep: (ms) => Bun.sleep(ms), now: Date.now });
  if (outcome === "answered") { console.log("moss-core started"); return; }
  console.error(outcome === "refused" ? "the OS refused to start moss-core" : "moss-core did not answer in time");
  process.exitCode = 1;
}

/** `moss-core sandbox setup|remove|status`: Windows Bash under the fence (lane C, C-M2 part 2).
 *  `setup` is idempotent, `remove` exits 0 when nothing is left, `status` never elevates. Exits 0
 *  on done, 2 when not elevated, 3 on a launcher hash mismatch (both fail closed). */
async function runSandboxCommand(sub: string | undefined, rest: readonly string[] = []): Promise<void> {
  const {
    SANDBOX_EXIT,
    srtWinPath,
    srtWinArch,
    launcherProblem,
    setupArgs,
    removeArgs,
    statusArgs,
    userStatusArgs,
    installedPool,
    parseSrtStatus,
    filtersAsExpected,
    filtersUnreadFromHere,
    statusText,
    setupExitMessage,
    NET_SESSION_PROBE,
    currentUserSid,
    protectedCopyPath,
    isProtectedCopy,
    installerTargetSid,
    warmUpArgs,
    profileQueryArgs,
    sandboxProfileImagePath: parseProfileImagePath,
    startupFolders,
    mkdirArgs,
    removeDirArgs,
    claimDirArgs,
    icaclsDenyArgs,
    icaclsRemoveDenyArgs,
    setDescriptionArgs,
    getDescriptionArgs,
    descriptionMatches,
    profileLaunchCheck,
    isTemporaryProfile,
    knownFolderArgs,
    installMarkerPath,
    formatInstallMarker,
    parseSandboxInstallMarker: parseInstallMarker,
    markerAllowsSetup,
    markerAllowsRemove,
    minimalChildEnv,
    deleteProfileArgs,
    registerResetTaskArgs,
    endResetTask,
    TASKLIST_ARGS,
    accountPids,
    endAccountUntilGone,
    netUserState,
    SRT_SESSIONS_RUNNING_EXIT,
    retryWhileBusy,
    PROFILE_IN_USE_EXIT,
    remakeProfileArgs,
    poolStateDir,
    poolStateFiles,
    isFreshGeneration,
    poolDirAclArgs,
    poolFileAclArgs,
    createWindowsLockStore,
    WINFSP_BLOCK, winfspCliStep, ensureWinFsp, winfspSetupLine, winfspStatus,
    dcomEditArgs, settleDcomEdit, dcomStatePath, dcomProbeArgs, dcomQueryArgs, dcomProblem, parseRegValue, regBinary, registerReapTaskArgs, reapTaskName, reapFile, reapedFile, reapConfirmed, psEncodedArgs, DCOM_SPECS, DCOM_OLE_KEY, DCOM_POLICY_KEY,
  } = await import("@waifucave/moss-core");
  /** A profile generation: what the reset writes each time it remakes a principal's profile (`isFreshGeneration`). */
  const newGeneration = async () => (await import("node:crypto")).randomBytes(16).toString("hex");
  const usage = "usage: moss-core sandbox setup [--force]|first-run --owner <SID>|remove|forget|reset|reap|status [--json]";
  if (process.platform !== "win32") {
    console.error("sandbox setup runs on Windows only");
    process.exitCode = 1;
    return;
  }
  const fromProtected = await isProtectedCopy();
  // The installer target: our own protected-copy path names the user we serve (should-fix). The live
  // token and the environment may name the elevating administrator instead — never use them for identity.
  const targetSid = installerTargetSid();
  const arch = srtWinArch();
  const childEnv = minimalChildEnv();
  /** Lane WS8: the most a child of `remove` or `status` may take, the code it then answers, and the most `remove` takes
   *  before it stops between accounts (each step is idempotent: running it again goes on from there). */
  const SANDBOX_STEP_TIMEOUT_MS = 120_000;
  const SANDBOX_CHILD_TIMED_OUT = 124;
  const SANDBOX_REMOVE_DEADLINE_MS = 10 * 60_000;
  // `timeoutMs` (lane WS8; `remove` and `status`, run 45450396166: one PowerShell child of `status` never returned and
  // `remove`'s second round still ran after 7 minutes): past it the child and everything it started are ended
  // (`taskkill /T /F`), and the call answers `SANDBOX_CHILD_TIMED_OUT` saying so, so neither ever waits for ever.
  const run = async (argv: readonly string[], timeoutMs?: number): Promise<{ code: number; out: string }> => {
    try {
      const proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: childEnv });
      let timedOut = false;
      const timer = timeoutMs === undefined ? null : setTimeout(() => {
        timedOut = true;
        try { Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { stdout: "ignore", stderr: "ignore", windowsHide: true, env: childEnv }); } catch { /* gone */ }
        try { proc.kill(); } catch { /* gone */ }
      }, timeoutMs);
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const code = await proc.exited;
      if (timer !== null) clearTimeout(timer);
      if (timedOut) return { code: SANDBOX_CHILD_TIMED_OUT, out: `${out}${err}\n(${(argv[0] ?? "").split(/[\\/]/).pop()} didn't finish in ${timeoutMs! / 1000} s and was ended)` };
      return { code, out: out + err };
    } catch (e) {
      return { code: 1, out: (e as Error).message };
    }
  };
  /** A child of `remove` or `status`, ended past `SANDBOX_STEP_TIMEOUT_MS`. */
  const runT = (argv: readonly string[]) => run(argv, SANDBOX_STEP_TIMEOUT_MS);
  // A known folder without environment variables (should-fix).
  const knownFolder = async (kind: "System" | "CommonStartup" | "CommonApplicationData"): Promise<string | null> => {
    const r = await runT([...knownFolderArgs(kind)]);
    const v = r.out.trim();
    return r.code === 0 && v !== "" ? v : null;
  };
  // A pool member's live SID, from `srt-win user status --user`.
  const memberSid = async (launcherPath: string, principal: string): Promise<{ exists: boolean; sid: string | null }> => {
    const r = await runT([...userStatusArgs(launcherPath, principal)]);
    if (r.code !== 0) return { exists: false, sid: null };
    try {
      const u = (JSON.parse(r.out) as { user?: { exists?: unknown; user?: { exists?: unknown; sid?: unknown }; sid?: unknown } }).user;
      const inner = u?.user && typeof u.user === "object" ? (u.user as { exists?: unknown; sid?: unknown }) : undefined;
      const exists = (inner?.exists ?? u?.exists) === true;
      const sid = typeof inner?.sid === "string" ? inner.sid : (typeof u?.sid === "string" ? u.sid : null);
      return { exists, sid };
    } catch {
      return { exists: false, sid: null };
    }
  };
  // A principal's profile root by SID, or null when it cannot be resolved.
  const memberProfile = async (principalSid: string): Promise<string | null> => {
    const reg = await runT([...profileQueryArgs(principalSid)]);
    if (reg.code !== 0) return null;
    return parseProfileImagePath(reg.out);
  };
  switch (sub ?? "status") {
    case "setup": {
      const elevated = (await run([...NET_SESSION_PROBE])).code === 0;
      if (!elevated) {
        console.error("sandbox setup needs elevation; run it as administrator");
        process.exitCode = SANDBOX_EXIT.NOT_ELEVATED;
        return;
      }
      // setup and remove run from the installer's protected copy (Addendum 8): the per-user install
      // folder is user-writable, so running from there could launch a swapped binary (TOCTOU).
      if (!fromProtected || targetSid === null) {
        console.error("sandbox setup runs from the protected copy %ProgramFiles%\\MOSS Sandbox\\<your SID>\\moss-core.exe (`moss-core sandbox first-run`, which the app's setup button runs, puts it there)");
        process.exitCode = 1;
        return;
      }
      const ownerSid = targetSid;
      const pool = installedPool(ownerSid);
      const launcher = srtWinPath();
      // Where setup's time goes, one line per phase (seconds since the last).
      const setupStarted = Date.now();
      let phaseAt = setupStarted;
      const phase = (name: string): void => { const now = Date.now(); console.log(`sandbox setup: phase ${name}: ${((now - phaseAt) / 1000).toFixed(1)} s`); phaseAt = now; };
      const problem = launcherProblem(launcher, arch);
      if (problem !== null) {
        console.error(`sandbox setup refused: ${problem}`);
        process.exitCode = SANDBOX_EXIT.HASH_MISMATCH;
        return;
      }
      const programData = await knownFolder("CommonApplicationData");
      if (programData === null) {
        console.error("sandbox setup: could not resolve ProgramData");
        process.exitCode = 1;
        return;
      }
      // A group policy COM value overrides the local one and is never edited: refuse at once, before any account is made.
      for (const spec of DCOM_SPECS) {
        const pol = await run([...dcomQueryArgs(DCOM_POLICY_KEY, spec.name)]);
        if (pol.code === 0 && parseRegValue(pol.out, spec.name) !== null) {
          console.error(`sandbox setup refused: a group policy value ${spec.name} is in force and overrides the COM block MOSS needs; MOSS does not edit a policy value. Ask whoever manages this computer's policy to remove it.`);
          process.exitCode = 1;
          return;
        }
      }
      phase("group policy check");
      // Cross-owner force is refused: another user's install is theirs to remove (ruling 3).
      const { readFile, writeFile, mkdir } = await import("node:fs/promises");
      const { dirname, join } = await import("node:path");
      // Claim the markers home for admins (should-fix, like lane M's protected copy): a folder
      // owned by a non-admin fails setup closed instead of inheriting a squatted DACL.
      const markersRoot = join(programData, "MOSS Sandbox");
      for (const dir of [markersRoot, join(markersRoot, "markers")]) {
        const claim = await run([...claimDirArgs(dir)]);
        if (claim.code !== 0) {
          const lines = claim.out.split(/\r?\n/).filter((l) => /refusing state dir|Access is denied|denied/i.test(l));
          const why = (lines.length > 0 ? lines.join(" ") : claim.out.trim()).slice(0, 500);
          console.error(`sandbox setup refused: cannot secure ${dir}${why ? `\n${why}` : ""}`);
          process.exitCode = 1;
          return;
        }
      }
      phase("secure the markers folder");
      const markerFile = installMarkerPath(programData, ownerSid);
      const existing = await readFile(markerFile, "utf8").then((t) => parseInstallMarker(t), () => null);
      const gate = markerAllowsSetup(existing, ownerSid);
      if (!gate.ok) {
        console.error(`sandbox setup refused: ${gate.reason}`);
        process.exitCode = 1;
        return;
      }
      const force = rest.includes("--force");
      const systemDir = await knownFolder("System");
      if (systemDir === null) {
        console.error("sandbox setup: could not resolve the System folder");
        process.exitCode = 1;
        return;
      }
      const systemRoot = dirname(systemDir);
      // Profile paths come from ProfileList, never from the environment (should-fix): the elevated
      // token and its env may name the elevating administrator instead of the installer target.
      const ownerReg = await run([...profileQueryArgs(ownerSid)]);
      const realUserProfile = ownerReg.code === 0 ? parseProfileImagePath(ownerReg.out) : null;
      const commonStartup = await knownFolder("CommonStartup");
      if (realUserProfile === null || commonStartup === null) {
        console.error("sandbox setup: could not resolve the user or common Startup folder");
        process.exitCode = 1;
        return;
      }
      // One install per pool member: each principal gets its own account, WFP filters (per-slot
      // sublayer), warm-up logon, resolved profile and locked-down Startup folders.
      const members: { principal: string; principalSid: string; sublayer: string; network?: boolean }[] = [];
      let failed = false;
      for (const slot of pool) {
        const { principal, sublayer } = slot;
        const fail = (msg: string) => { console.error(`sandbox setup: ${principal}: ${msg}`); process.exitCode = 1; failed = true; };
        // The escape account gets the network but the cloud metadata address (srt-win patch 0003, `escapeMember`); no command runs as it now (an approved escape runs as the person).
        // A command that ended seconds ago still has its stamps on the account until its reset (20-30 s): srt-win answers busy (22/24)
        // and setup waits for it (up to five minutes: a reset is slow on a busy machine).
        const { result: { code, out } } = await retryWhileBusy(
          () => run([...setupArgs(launcher, sublayer, principal, ownerSid, { networkOpen: slot.network === true, allowLoopback: slot.network !== true }), ...(force ? ["--force"] : [])]),
          { say: (line) => console.error(`sandbox setup: ${principal}: ${line}`) });
        const message = setupExitMessage(code);
        if (message !== null) { fail(`${message}${out.trim() ? `\n${out.trim().slice(0, 2000)}` : ""}`); break; }
        // Finish the profile work in the same call (brief item 5): stamp the owner SID, warm up
        // (first logon creates the profile), resolve by SID, lock down Startup.
        const stamp = await run([...setDescriptionArgs(principal, ownerSid)]);
        if (stamp.code !== 0) { fail(`stamping the owner SID failed (exit ${stamp.code})${stamp.out.trim() ? `\n${stamp.out.trim().slice(0, 2000)}` : ""}`); break; }
        // A profile left from before (a setup run again over commands' profiles) goes first, so the warm-up's logon
        // makes a fresh one: the pool starts with every principal remade and unused (its generation, below).
        const before = await memberSid(launcher, principal);
        if (before.sid !== null) {
          // A command of an earlier run on this account may still be ending, or its reset be taking the profile down: the delete is asked again
          // for up to two minutes (said once) before the account is given up on.
          let gone = await run([...deleteProfileArgs(before.sid)]);
          if (gone.code !== 0) {
            console.error(`sandbox setup: ${principal}: its old profile is in use; waiting for it (up to two minutes)`);
            for (const until = Date.now() + 120_000; gone.code !== 0 && Date.now() < until; ) { await new Promise((r) => setTimeout(r, 3_000)); gone = await run([...deleteProfileArgs(before.sid)]); }
          }
          if (gone.code !== 0) { fail(`its old profile couldn't be deleted (exit ${gone.code}); a command may be running as it`); break; }
        }
        const warm = await run([...warmUpArgs({ launcher, systemRoot, user: principal, allowLoopback: slot.network !== true })]);
        if (warm.code !== 0) { fail(`the first logon failed (exit ${warm.code})${warm.out.trim() ? `\n${warm.out.trim().slice(0, 2000)}` : ""}`); break; }
        const { sid: principalSid } = await memberSid(launcher, principal);
        if (principalSid === null) { fail("the principal's SID isn't reported; set up again"); break; }
        const profileRoot = await memberProfile(principalSid);
        const check = profileLaunchCheck(profileRoot === null ? null : { sid: principalSid, path: profileRoot });
        if (!check.ok) { fail(`${check.reason}; set up again`); break; }
        const allStartups = startupFolders({ profileRoot: profileRoot!, realUserProfile, commonStartup });
        const startups = realUserProfile !== profileRoot ? allStartups : [allStartups[0]!, allStartups[2]!];
        for (const path of startups) {
          const made = await run([...mkdirArgs(path)]);
          if (made.code !== 0) { fail(`creating ${path} failed (exit ${made.code})${made.out.trim() ? `\n${made.out.trim().slice(0, 2000)}` : ""}`); break; }
        }
        if (failed) break;
        for (const path of startups) {
          const deny = await run([...icaclsDenyArgs(path, principalSid)]);
          if (deny.code !== 0) { fail(`denying ${path} failed (exit ${deny.code})${deny.out.trim() ? `\n${deny.out.trim().slice(0, 2000)}` : ""}`); break; }
        }
        if (failed) break;
        members.push({ principal, principalSid, sublayer, ...(slot.network === true ? { network: true } : {}) });
        phase(`account ${principal}`);
      }
      if (failed) return;
      // The pool's state (`poolStateDir`): administrators' folder, the owner may only read it and read or write the
      // files made here (no file of its own, no link). Each principal starts remade and unused: its profile is the
      // warm-up's, fresh, under a new generation.
      const poolRoot = join(markersRoot, "pool");
      const poolDir = poolStateDir(programData, ownerSid);
      for (const [dir, claim] of [[poolRoot, claimDirArgs(poolRoot)], [poolDir, claimDirArgs(poolDir)], [poolDir, poolDirAclArgs(poolDir, ownerSid)]] as const) {
        const r = await run([...claim]);
        if (r.code !== 0) { console.error(`sandbox setup: cannot secure ${dir} (exit ${r.code})${r.out.trim() ? `\n${r.out.trim().slice(0, 500)}` : ""}`); process.exitCode = 1; return; }
      }
      phase("pool state folder");
      // `<principal>.reap`: the cutoff a command's end writes before it starts the reap task (processes of the account older than it are
      // ended by SYSTEM), the owner's to write like `.used`.
      for (const m of members) {
        const rf = reapFile(poolDir, m.principal);
        try { await writeFile(rf, "", { flag: "a" }); } catch (e) { console.error(`sandbox setup: ${rf} can't be written (${(e as Error).message})`); process.exitCode = 1; return; }
        const r = await run([...poolFileAclArgs(rf, ownerSid, true)]);
        if (r.code !== 0) { console.error(`sandbox setup: ${rf} can't be opened to its owner (exit ${r.code})`); process.exitCode = 1; return; }
        // `<principal>.reaped`: the word the SYSTEM task writes when no process of the account remains. Made HERE with the owner's read: the
        // folder's own list is not inherited, so a file the task made fresh would be unreadable to the daemon (run 46584212304: every reap
        // timed out at 20 s). The task overwrites it in place, which keeps this list.
        const df = reapedFile(poolDir, m.principal);
        try { await writeFile(df, "", { flag: "a" }); } catch (e) { console.error(`sandbox setup: ${df} can't be written (${(e as Error).message})`); process.exitCode = 1; return; }
        const r2 = await run([...poolFileAclArgs(df, ownerSid, false)]);
        if (r2.code !== 0) { console.error(`sandbox setup: ${df} can't be opened to its owner (exit ${r2.code})`); process.exitCode = 1; return; }
      }
      phase("reap and word files");
      for (const m of members) {
        const files = poolStateFiles(poolDir, m.principal);
        try {
          await writeFile(files.lock, "", { flag: "a" });
          await writeFile(files.used, "");
          await writeFile(files.gen, await newGeneration());
        } catch (e) { console.error(`sandbox setup: ${m.principal}'s pool state can't be written (${(e as Error).message})`); process.exitCode = 1; return; }
        for (const [file, write] of [[files.lock, true], [files.used, true], [files.gen, false]] as const) {
          const r = await run([...poolFileAclArgs(file, ownerSid, write)]);
          if (r.code !== 0) { console.error(`sandbox setup: ${file} can't be opened to its owner (exit ${r.code})`); process.exitCode = 1; return; }
        }
      }
      phase("lock, used and generation files");
      // Record this install for the next setup/remove (ruling 3): owner plus every pool member. `ports`: this setup gave the pool its local ports (loopback open).
      await mkdir(dirname(markerFile), { recursive: true });
      await writeFile(markerFile, formatInstallMarker({ version: 2, ownerSid, members, ports: true }), "utf8");
      // The markers folder is administrators' alone (claimed above); the owner's daemon reads its own marker, never
      // writes it: read for the owner on this one file (lane WS: a standard user's daemon was refused for want of it).
      const readable = await run(["icacls", markerFile, "/grant", `*${ownerSid}:R`]);
      if (readable.code !== 0) {
        console.error(`sandbox setup: the install marker can't be made readable to its owner (exit ${readable.code})`);
        process.exitCode = 1;
        return;
      }
      // The per-session reset (spec §9.1): a SYSTEM task the owner may start, which deletes each free principal's
      // profile and hive after its command (`sandbox reset`, below). The daemon starts it unelevated.
      const task = await run([...registerResetTaskArgs({ exe: process.execPath, ownerSid })]);
      if (task.code !== 0) {
        console.error(`sandbox setup: registering the reset task failed (exit ${task.code})${task.out.trim() ? `\n${task.out.trim().slice(0, 2000)}` : ""}`);
        process.exitCode = 1;
        return;
      }
      phase("marker, reset task");
      // The COM block's edit is a PowerShell of its own (~12 s to start): begun now, beside the reap task's registration (another ~14 s), and
      // awaited below, so the two cold starts overlap. The probe after it needs the block in place, and the reap round needs the task.
      const statePath = dcomStatePath(poolDir);
      const prior = await readFile(statePath, "utf8").then((t) => JSON.parse(t) as import("@waifucave/moss-core").DcomState, () => null);
      const addedPending = run([...dcomEditArgs("add", prior)]);
      // The edit is a child that writes HKLM whenever it gets there: whatever setup does next, it is awaited, and the moment it has succeeded its
      // record (dcom.json) is written, so a setup that stops early never leaves our deny in the machine's value without a record `remove` can use.
      let edited: ReturnType<typeof settleDcomEdit> | null = null;
      const settleEdit = () => (edited ??= settleDcomEdit(addedPending, async (state) => {
        try {
          await writeFile(statePath, JSON.stringify(state), "utf8");
          await run(["icacls", statePath, "/grant", `*${ownerSid}:R`]);
        } catch (e) { console.error(`sandbox setup: the COM block's record can't be written (${(e as Error).message}); run remove, then set up again`); process.exitCode = 1; }
      }));
      const reapTask = await run([...registerReapTaskArgs({ exe: process.execPath, ownerSid })]);
      if (reapTask.code !== 0) {
        await settleEdit();
        console.error(`sandbox setup: registering the reap task failed (exit ${reapTask.code})${reapTask.out.trim() ? `\n${reapTask.out.trim().slice(0, 2000)}` : ""}`);
        process.exitCode = 1;
        return;
      }
      // One reap round, asked for and answered, before setup reports success: a reap that can never confirm (the task missing or disabled, its
      // word file unreadable) would cost 20 s a command and then leave every account out of the pool.
      {
        const fsSync = await import("node:fs");
        const t0 = Date.now();
        const answered = await reapConfirmed({
          ownerSid, leasesDir: poolDir,
          exec: async (argv) => ({ code: (await run(argv)).code }),
          readFile: (f) => { try { return fsSync.readFileSync(f, "utf8"); } catch { return null; } },
          writeFile: (f, t) => { try { fsSync.writeFileSync(f, t); return true; } catch { return false; } },
        }, members[0]!.principal, 90_000);
        if (!answered) { await settleEdit(); console.error("sandbox setup: the reap task did not answer its first request; Bash stays off until it does (is the \"MOSS Sandbox Reap\" task disabled?)"); process.exitCode = 1; return; }
        console.log(`sandbox setup: the reap task answered its first request in ${Date.now() - t0} ms`);
      }
      phase("reap task registration and its first answer");
      // The COM block (`win-dcom.ts`): a DENY for the sandbox group, first, in the machine's launch and access restrictions, so a sandbox
      // account can't start or call a COM server outside its job. Then the probe: a pool account tries to start one and must be refused.
      const { added, edit } = await settleEdit();
      if (added.code !== 0 || !edit.ok || edit.state === undefined) {
        console.error(`sandbox setup: the COM block couldn't be put in place (${edit.reason ?? `exit ${added.code}`}); Bash stays off until it is${added.code !== 0 && !edit.reason ? `\n${added.out.trim().slice(0, 1500)}` : ""}`);
        process.exitCode = 1;
        return;
      }
      phase("COM block edit");
      const probeUser = members.find((m) => m.network !== true)!.principal;
      const probe = await run([...dcomProbeArgs({ launcher, systemRoot, user: probeUser, allowLoopback: true })]);
      const probed: import("@waifucave/moss-core").DcomState["probe"] = /\bREFUSED\b/.test(probe.out) ? "refused" : /\bACTIVATED\b/.test(probe.out) ? "activated" : "not-run";
      phase("COM probe");
      const dcomState = { ...edit.state, probe: probed };
      await writeFile(statePath, JSON.stringify(dcomState), "utf8");
      const stateReadable = await run(["icacls", statePath, "/grant", `*${ownerSid}:R`]);
      if (stateReadable.code !== 0) { console.error(`sandbox setup: the COM block's record can't be made readable to its owner (exit ${stateReadable.code})`); process.exitCode = 1; return; }
      console.log(`sandbox setup: COM block in place; the attempt to start a COM server as the pool account ${probeUser} (whose token carries the sandbox group the deny names): ${probed}`);
      console.log(`sandbox setup: total ${((Date.now() - setupStarted) / 1000).toFixed(1)} s`);
      if (probed !== "refused") {
        console.error(`sandbox setup: the COM block did not stop a pool account from starting a COM server (${probed}; ${probe.out.trim().slice(0, 600)}); Bash stays off until it does`);
        process.exitCode = 1;
        return;
      }
      // WinFsp's block (win-winfsp.ts): off until the Windows mount is wired.
      if (WINFSP_BLOCK) { const w = await winfspCliStep("add", { run, poolDir: poolStateDir(programData, ownerSid), ownerSid, systemRoot }); console.log(`sandbox setup: ${w.message}`); }
      // WinFsp is no longer installed here: it is added when the person picks the by-folder mode (Settings), through one Windows prompt
      // (mount/winfsp-setup.ts `installWinFspWithPrompt`); a WinFsp that is already installed is left as it is.
      console.log("Bash is set up under MOSS's fence");
      return;
    }
    // WinFsp installed on purpose (an administrator's, and CI's): the pinned installer beside this moss-core, quietly; one already there is
    // left as it is. The product asks for it itself when the person picks the by-folder mode (one Windows prompt), never at `setup`.
    case "install-winfsp": {
      console.log(`sandbox install-winfsp: ${winfspSetupLine(await ensureWinFsp({ run, logPath: join(tmpdir(), "winfsp-install.log") }))}`);
      return;
    }
    // The elevated step of the app's setup button (fence/win-first-run.ts): the protected copy, then its `setup`.
    case "first-run": process.exitCode = await (await import("./sandbox-first-run")).runSandboxFirstRun(rest); return;
    case "remove": {
      const elevated = (await runT([...NET_SESSION_PROBE])).code === 0;
      if (!elevated) {
        console.error("sandbox remove needs elevation; run it as administrator");
        process.exitCode = SANDBOX_EXIT.NOT_ELEVATED;
        return;
      }
      if (!fromProtected || targetSid === null) {
        console.error("sandbox remove runs from the protected copy %ProgramFiles%\\MOSS Sandbox\\<your SID>\\moss-core.exe (`moss-core sandbox first-run`, which the app's setup button runs, puts it there)");
        process.exitCode = 1;
        return;
      }
      const ownerSid = targetSid;
      const pool = installedPool(ownerSid);
      const launcher = srtWinPath();
      // Remove uninstalls each pool member's principal and WFP filters. Deleting the protected-copy
      // folder itself belongs to the installer, which removes it after `remove` exits 0 (Addendum 8).
      const problem = launcherProblem(launcher, arch);
      if (problem !== null) {
        // Refuse only if something is actually installed: probe every pool member.
        let anyPresent = false;
        for (const slot of pool) {
          if ((await runT(["net", "user", slot.principal])).code === 0) { anyPresent = true; break; }
        }
        if (!anyPresent) {
          console.log("Bash's fence is removed");
          return;
        }
        console.error(`sandbox remove refused: a principal exists but ${problem}`);
        process.exitCode = SANDBOX_EXIT.HASH_MISMATCH;
        return;
      }
      {
        // Ownership first (Addendum 9 + ruling 3): the marker must belong to this user, and each live
        // principal's description must name this user. A hash collision can never remove another
        // user's principal.
        const programData = await knownFolder("CommonApplicationData");
        if (programData === null) {
          console.error("sandbox remove: could not resolve ProgramData");
          process.exitCode = 1;
          return;
        }
        const { readFile, unlink } = await import("node:fs/promises");
        const markerFile = installMarkerPath(programData, ownerSid);
        const marker = await readFile(markerFile, "utf8").then((t) => parseInstallMarker(t), () => null);
        const gate = markerAllowsRemove(marker, ownerSid);
        if (!gate.ok) {
          console.error(`sandbox remove refused: ${gate.reason}`);
          process.exitCode = 1;
          return;
        }
        const ownerReg = await runT([...profileQueryArgs(ownerSid)]);
        const realUserProfile = ownerReg.code === 0 ? parseProfileImagePath(ownerReg.out) : null;
        const commonStartup = await knownFolder("CommonStartup");
        let failed = false;
        const fail = (msg: string) => { console.error(`sandbox remove: ${msg}`); process.exitCode = 1; failed = true; };
        // The background rebuild first (the WS4 race: an account whose profile the reset task was remaking kept its
        // profile folder and ProfileList entry). Its task is unregistered before anything is removed, so no new run
        // starts; a run already going is waited for member by member under the lock the reset takes (`<p>.lock`),
        // and the reset remakes no account that is gone (`sandbox reset`); what a late rebuild still left is swept
        // after the loop.
        // Ended first, then unregistered (lane WS8): a remake already running is stopped, not waited out under the
        // accounts' locks below.
        const removeStarted = Date.now();
        const task = await endResetTask(runT, ownerSid);
        if (task.code !== 0) {
          console.error(`sandbox remove: the reset task couldn't be ended and unregistered${task.out.trim() ? `\n${task.out.trim().slice(0, 2000)}` : ""}`);
          process.exitCode = 1;
          return;
        }
        // WinFsp's block (win-winfsp.ts; off until the Windows mount is wired): put back while the group and its record still exist.
        if (WINFSP_BLOCK) {
          const w = await winfspCliStep("remove", { run, poolDir: poolStateDir(programData, ownerSid), ownerSid, systemRoot: process.env.SystemRoot ?? "C:\\Windows" });
          if (!w.ok) { console.error(`sandbox remove: ${w.message}; nothing else was removed`); process.exitCode = 1; return; }
          console.error(`sandbox remove: ${w.message}`);
        }
        // The COM block (setup's, win-dcom.ts): exactly our entry comes out of the machine's launch restriction, the value put back as it was
        // before setup (or deleted when there was none), while the pool's record of it (dcom.json) still exists; then the reap task. A block
        // that can't be taken out stops the remove here: nothing else is removed, run it again.
        {
          const { readFile: readState } = await import("node:fs/promises");
          const comState = await readState(dcomStatePath(poolStateDir(programData, ownerSid)), "utf8").then((t) => JSON.parse(t) as import("@waifucave/moss-core").DcomState, () => null);
          const out = await runT([...dcomEditArgs("remove", comState)]);
          let ok = false;
          let why = `exit ${out.code}`;
          try {
            const j = JSON.parse(out.out.trim().split(/\r?\n/).filter((l) => l.startsWith("{")).pop() ?? "{}") as { ok?: boolean; reason?: string };
            ok = out.code === 0 && j.ok === true;
            if (j.reason !== undefined) why = j.reason;
          } catch { /* not JSON: refused below */ }
          if (!ok) {
            console.error(`sandbox remove: the COM block couldn't be taken out of the machine's launch restriction (${why}); nothing else was removed, run it again`);
            process.exitCode = 1;
            return;
          }
          console.error("sandbox remove: the COM block is out of the machine's launch restriction");
          const reap = await endResetTask(runT, ownerSid, reapTaskName(ownerSid));
          if (reap.code !== 0) { console.error(`sandbox remove: the reap task couldn't be ended and unregistered${reap.out.trim() ? `\n${reap.out.trim().slice(0, 1000)}` : ""}`); process.exitCode = 1; return; }
        }
        // The install marker next (the WS4 reviewer's item 3): a running daemon reads it at every command, so from here
        // on it leases no account (it refuses every command, "set up Bash"), and no account is leased after it is
        // deleted. Its contents stay in memory for the loop below.
        try { await unlink(markerFile); } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error(`sandbox remove: the install marker couldn't be deleted (${(e as Error).message}); nothing removed`);
            process.exitCode = 1;
            return;
          }
        }
        const poolDir = poolStateDir(programData, ownerSid);
        let locks: ReturnType<typeof createWindowsLockStore> | null = null;
        try { locks = createWindowsLockStore(poolDir, { poolState: true }); } catch { /* no pool state (removed already): no rebuild to wait for */ }
        /** An account in use (the WS4 reviewer's item 1) is never removed under its holder: every process running as it
         *  is ended first (`endAccountProcessesArgs`: a command's processes, so its broker returns and the daemon lets
         *  the lease go), then its lock (`<p>.lock`, which the daemon holds for a command's whole run and the reset for
         *  a remake) is waited for, up to 3 minutes. Still held then: `held` (the account is left as it is, and remove
         *  fails, saying to stop MOSS first). No pool state (removed already): `free`, nothing can hold it. */
        /** Every process of the account ended, and none left (the WS5 reviewer's should-fix 1): `endAccountProcessesArgs`
         *  exits 4 when one still runs after `Stop-Process` (one outside the launcher's kill-on-close job, or one started
         *  between its scan and its kill), so it is run again, up to three times a second apart; any other failure
         *  counts as not ended too. False: a process of the account still lives, and the account is not removed. */
        const endAccount = (principal: string): Promise<boolean> =>
          endAccountUntilGone(runT, principal, { sleep: (ms) => Bun.sleep(ms), say: (l) => console.error(`sandbox remove: ${l}`) });
        /** Under the account's lock nothing starts as it (the daemon and the reset both take that lock first, and the marker
         *  is gone), so the processes ended and checked HERE, right before the uninstall, stay ended: a process that still
         *  lives refuses the member as a lock held for 3 minutes does. */
        const memberLock = async (principal: string): Promise<{ release(): void } | "free" | "held"> => {
          await endAccount(principal);
          let g: { release(): void } | null = null;
          if (locks !== null) {
            for (let i = 0; i < 360 && g === null; i++) {
              g = locks.tryLock(poolStateFiles(poolDir, principal).lock);
              if (g === null) await Bun.sleep(500);
            }
            if (g === null) return "held";
          }
          if (!(await endAccount(principal))) { g?.release(); return "held"; }
          return g ?? "free";
        };
        // srt-win refuses to uninstall ANY member while a sandbox session of this machine is live (exit 22, "Nothing was
        // changed": a daemon's command holds grants), so every pool account's commands are ended before the first
        // member is removed, not only that member's (`endAll`).
        // One look at the process list for every account, one kill (lane WS8: native `tasklist` and `taskkill`, where a
        // PowerShell per account per try had made this the slow part).
        const endAll = async () => {
          const list = await runT(TASKLIST_ARGS);
          if (list.code !== 0) { console.error(`sandbox remove: the process list couldn't be read (exit ${list.code}); each account is checked on its own below`); return; }
          const pids = pool.flatMap((slot) => accountPids(list.out, slot.principal));
          if (pids.length > 0) await runT(["taskkill", "/F", ...pids.flatMap((p) => ["/PID", String(p)])]);
          for (const slot of pool) console.error(`sandbox remove: ${slot.principal}: ended ${accountPids(list.out, slot.principal).length}`);
        };
        await endAll();
        const sids: string[] = [];
        for (const slot of pool) {
          const { principal, sublayer } = slot;
          // A bound on the whole (lane WS8): past it remove stops where it is and says so, rather than keep a person
          // waiting; what is left is removed by running it again (each step below is idempotent).
          if (Date.now() - removeStarted > SANDBOX_REMOVE_DEADLINE_MS) { fail(`it has taken more than ${SANDBOX_REMOVE_DEADLINE_MS / 60_000} minutes and stopped before ${principal}; run it again (or restart Windows first)`); break; }
          const memberStarted = Date.now();
          // Each step's time (lane WS9: the first round's time moved from 36 to 213 s between runs; this says where it goes).
          const steps: string[] = [];
          let stepAt = Date.now();
          const step = (name: string) => { const now = Date.now(); steps.push(`${name} ${((now - stepAt) / 1000).toFixed(1)}`); stepAt = now; };
          const { exists: principalExists, sid: liveSid } = await memberSid(launcher, principal);
          const principalSid = liveSid ?? marker?.members.find((m) => m.principal === principal)?.principalSid ?? null;
          if (principalExists) {
            const desc = await runT([...getDescriptionArgs(principal)]);
            if (!(desc.code === 0 && descriptionMatches(desc.out, ownerSid))) {
              fail(`${principal} belongs to another user`); break;
            }
          }
          if (principalSid !== null) sids.push(principalSid);
          step("look");
          // Held while this member is removed: a reset remaking it finishes first, and none starts on it meanwhile.
          // An account that is gone runs nothing and is remade by no reset: nothing to end or wait for.
          const held = principalExists ? await memberLock(principal) : "free";
          step("lock");
          if (held === "held") { fail(`${principal} is still in use (a command of MOSS's or the profile reset after 3 minutes, or a process of the account that couldn't be ended); stop MOSS (or restart Windows) and run remove again`); break; }
          const guard = held === "free" ? null : held;
          try {
          // The profile for the reset below, resolved before the uninstall.
          const profileRoot = principalSid !== null ? await memberProfile(principalSid) : null;
          step("profile path");
          // Full remove (principal + filters) for this member.
          // A session still ending (its daemon revokes its grants only when its broker has returned) makes srt-win
          // refuse with exit 22 and change nothing: every account's commands are ended again and the uninstall tried
          // again, for up to a minute.
          // The wait stays inside this member's lock: let go, a reset still running from before the task was
          // unregistered could take the account and start a process as it, which would have to be ended again; the
          // marker is gone, so no daemon can lease it either way. Before each try this account is checked once more.
          let { code, out } = await runT([...removeArgs(launcher, sublayer, principal)]);
          let retries = 0;
          for (let i = 0; code === SRT_SESSIONS_RUNNING_EXIT && i < 12; i++) {
            retries++;
            await endAll();
            await Bun.sleep(5_000);
            if (!(await endAccount(principal))) break;
            ({ code, out } = await runT([...removeArgs(launcher, sublayer, principal)]));
          }
          step(retries === 0 ? "srt-win uninstall" : `srt-win uninstall (${retries} retries)`);
          if (code !== 0) {
            // Ended at its bound (lane WS8, the reviewer's nit): srt-win may have taken part of the account (its filters, or
            // the principal) and not the rest; running remove again finishes it (each step skips what is gone).
            const cut = code === SANDBOX_CHILD_TIMED_OUT ? "\nsrt-win was ended at its time limit, so this account's removal may be half done; run `moss-core sandbox remove` again to finish it." : "";
            fail(`${principal}: remove failed (exit ${code})${out.trim() ? `\n${out.trim().slice(0, 2000)}` : ""}${cut}`); break;
          }
          // Undo what setup did outside srt-win (best effort: the uninstall already took the account).
          // A temporary profile is shared and keyless: never delete it or its (absent) key.
          if (profileRoot !== null && principalSid !== null && !isTemporaryProfile(profileRoot)) {
            // The profile as Windows deletes one (hive, ProfileList key and folder; its junctions never followed).
            const gone = await runT([...deleteProfileArgs(principalSid)]);
            step(gone.code === 0 ? "profile delete" : "profile delete (failed)");
            if (gone.code !== 0) {
              await runT(["reg", "unload", `HKU\\${principalSid}`]);
              await runT(["reg", "delete", `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${principalSid}`, "/f"]);
              await runT([...removeDirArgs(profileRoot)]);
              step("profile by hand");
            }
            if (realUserProfile !== null && commonStartup !== null) {
              const startups = startupFolders({ profileRoot, realUserProfile, commonStartup });
              for (const path of startups) await runT([...icaclsRemoveDenyArgs(path, principalSid)]);
              step("startup folders");
            }
          }
          } finally { guard?.release(); }
          console.error(`sandbox remove: ${principal}: removed in ${((Date.now() - memberStarted) / 1000).toFixed(1)} s (${steps.join(", ")} s)`);
        }
        if (failed) return;
        // The sweep: a profile a rebuild made for a member after its account went (its ProfileList entry and folder,
        // never a temporary profile) is deleted, so remove leaves nothing of a sandbox account behind.
        for (const sid of sids) {
          const root = await memberProfile(sid);
          const listed = (await runT(["reg", "query", `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${sid}`])).code === 0;
          if (root === null && !listed) continue;
          if (root !== null && isTemporaryProfile(root)) continue;
          const gone = await runT([...deleteProfileArgs(sid)]);
          if (gone.code !== 0) {
            await runT(["reg", "unload", `HKU\\${sid}`]);
            await runT(["reg", "delete", `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${sid}`, "/f"]);
            if (root !== null) await runT([...removeDirArgs(root)]);
          }
          console.error(`sandbox remove: swept a profile left for ${sid} by a late rebuild`);
        }
        await unlink(markerFile).catch(() => {});
        // The pool's state goes with it (its folder is administrators', made by setup).
        await (await import("node:fs/promises")).rm(poolStateDir(programData, ownerSid), { recursive: true, force: true }).catch(() => {});
        console.error(`sandbox remove: done in ${((Date.now() - removeStarted) / 1000).toFixed(1)} s`);
        console.log("Bash's fence is removed");
        return;
      }
    }
    case "forget": {
      // As the user, unelevated (the uninstaller runs it before `remove`): drop the grants srt-win keeps for this user,
      // the session write roots (`acl forget --all`) and the profile read grant (`profile forget`). `remove` run by an
      // administrator for a standard user forgets only the administrator's own, so without this they stay behind.
      const launcher = srtWinPath(fromProtected ? undefined : await protectedCopyPath());
      const problem = launcherProblem(launcher, arch);
      if (problem !== null) { console.log("nothing to forget: the launcher isn't installed"); return; }
      let failed = false;
      for (const argv of [[launcher, "acl", "forget", "--all"], [launcher, "profile", "forget"]]) {
        const r = await run(argv);
        if (r.code !== 0) { failed = true; console.error(`sandbox forget: ${argv.slice(1).join(" ")} exited ${r.code}${r.out.trim() ? `\n${r.out.trim().slice(0, 1000)}` : ""}`); }
      }
      process.exitCode = failed ? SANDBOX_EXIT.FAILED : SANDBOX_EXIT.OK;
      if (!failed) console.log("the sandbox's grants for this user are forgotten");
      return;
    }
    case "reset": {
      // The per-session reset (spec §9.1: nothing a command writes carries over): run by the reset task as SYSTEM, from
      // the protected copy, which the daemon starts when a command ends (and again while it finds no principal fresh).
      // Exit 0 when every principal it could take is remade, 1 when one couldn't be (the daemon then never takes it).
      // What it did is also kept in `%ProgramData%\\MOSS Sandbox\\reset-<owner SID>.log`: the task has no console.
      const said: string[] = [];
      const say = (line: string) => { said.push(line); console.error(line); };
      const keepLog = async () => {
        const pd = await knownFolder("CommonApplicationData");
        if (pd === null || targetSid === null) return;
        const { appendFile, mkdir } = await import("node:fs/promises");
        const { join } = await import("node:path");
        await mkdir(join(pd, "MOSS Sandbox"), { recursive: true }).catch(() => {});
        await appendFile(join(pd, "MOSS Sandbox", `reset-${targetSid}.log`), `${new Date().toISOString()} exit ${process.exitCode ?? 0}: ${said.join(" | ")}\n`).catch(() => {});
      };
      const elevated = (await run([...NET_SESSION_PROBE])).code === 0;
      if (!elevated) {
        say("sandbox reset needs elevation: the reset task runs it as SYSTEM");
        process.exitCode = SANDBOX_EXIT.NOT_ELEVATED;
        await keepLog(); return;
      }
      if (!fromProtected || targetSid === null) {
        say("sandbox reset runs from the protected copy %ProgramFiles%\\MOSS Sandbox\\<your SID>\\moss-core.exe");
        process.exitCode = 1;
        await keepLog(); return;
      }
      const programData = await knownFolder("CommonApplicationData");
      const ownerReg = await run([...profileQueryArgs(targetSid)]);
      const ownerProfile = ownerReg.code === 0 ? parseProfileImagePath(ownerReg.out) : null;
      if (programData === null || ownerProfile === null) {
        say("sandbox reset: could not resolve ProgramData or the owner's profile");
        process.exitCode = 1;
        await keepLog(); return;
      }
      const { readFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const marker = await readFile(installMarkerPath(programData, targetSid), "utf8").then((t) => parseInstallMarker(t), () => null);
      if (marker === null || marker.ownerSid !== targetSid) {
        say("nothing to reset: Bash isn't set up for this user");
        await keepLog(); return;
      }
      // Each principal no command holds (its `.lock` in the pool's state, an OS lock the daemon takes for a command's
      // whole run) whose profile was used since it was last remade (`isFreshGeneration` false) gets its profile and
      // hive deleted and a fresh one made from the default profile (`remakeProfileArgs`), then a new generation: the
      // daemon takes it again only then. SYSTEM opens only the pool's own files, in administrators' folder (the owner
      // reads and writes those files, never makes one or a link). A profile Windows still has loaded is left for the
      // next pass. Passes repeat while one remade something (a command that ended during a pass is caught), at most 10.
      let failed = 0;
      const poolDir = poolStateDir(programData, targetSid);
      let store: ReturnType<typeof createWindowsLockStore>;
      try { store = createWindowsLockStore(poolDir, { poolState: true }); } catch (e) {
        say(`sandbox reset: the pool's state can't be locked (${(e as Error).message}); run \`moss-core sandbox setup\` again`);
        process.exitCode = 1;
        await keepLog(); return;
      }
      const { writeFile } = await import("node:fs/promises");
      const read = async (p: string) => readFile(p, "utf8").catch(() => null);
      for (let pass = 0; pass < 10; pass++) {
        let remade = 0;
        for (const m of marker.members) {
          if (m.principalSid === null) continue;
          const files = poolStateFiles(poolDir, m.principal);
          const guard = store.tryLock(files.lock);
          if (guard === null) { say(`${m.principal}: in use, left for the next pass`); continue; }
          try {
            if (isFreshGeneration(await read(files.gen), await read(files.used))) continue;
            // An account that is gone (`sandbox remove` took it, under this same lock) is never given a profile again.
            const acct = await run(["net", "user", m.principal]);
            const state = netUserState(acct.code, acct.out);
            if (state === "gone") { say(`${m.principal}: no such account, left`); continue; }
            if (state === "unknown") { say(`${m.principal}: the account couldn't be checked (net user exit ${acct.code}), left for the next pass`); continue; }
            // No process of this account remains before its profile is remade and a new generation written (a COM server a command started
            // outside its job would otherwise carry into the next session): ended here, and checked.
            if (!(await endAccountUntilGone(run, m.principal, { say }))) { failed++; say(`${m.principal}: a process of it still runs, the account is not handed over`); continue; }
            const r = await run([...remakeProfileArgs(m.principalSid, m.principal)]);
            if (r.code === PROFILE_IN_USE_EXIT) { say(`${m.principal}: its profile is still loaded, left for the next pass`); continue; }
            if (r.code !== 0) { failed++; say(`${m.principal}: its profile couldn't be remade (exit ${r.code})${r.out.trim() ? `\n${r.out.trim().slice(0, 1000)}` : ""}`); continue; }
            await writeFile(files.gen, await newGeneration());
            remade++;
            say(`${m.principal}: reset`);
          } finally { guard.release(); }
        }
        if (remade === 0) break;
      }
      process.exitCode = failed === 0 ? SANDBOX_EXIT.OK : SANDBOX_EXIT.FAILED;
      await keepLog(); return;
    }
    case "reap": {
      // The SYSTEM task, ON DEMAND ONLY (`registerReapTaskArgs`: no trigger, nothing runs it while no engine does): the engine asks for it at its start,
      // before its first command, for every account (`reapAllConfirmed`), and setup asks once. The engine does NOT ask at a command's end (the account's reset ends
      // its processes then); a build that binds an account across commands must wire `reapConfirmed` at a bound command's end, before `restoreStanding`. It ends what a
      // command left running outside its job (a COM server started through the COM service). An account NO command holds (its `.lock` is
      // free, and held by this task while it works, so none starts meanwhile) loses every process; an account kept bound between commands
      // (its lock held) loses only those created before the cutoff its last command wrote (`<principal>.reap`, epoch ms). Containment is the
      // COM block's job; this is the clean-up.
      const started = Date.now();
      const startupMs = Math.round(process.uptime() * 1000); // what the task's own start cost before this line (the 157 MB binary, bun's init)
      const said: string[] = [];
      const say = (line: string) => { said.push(line); console.error(line); };
      const elevated = (await run([...NET_SESSION_PROBE])).code === 0;
      if (!elevated || !fromProtected || targetSid === null) { say("sandbox reap runs elevated from the protected copy"); process.exitCode = 1; return; }
      const programData = await knownFolder("CommonApplicationData");
      if (programData === null) { say("sandbox reap: ProgramData can't be resolved"); process.exitCode = 1; return; }
      const { readFile } = await import("node:fs/promises");
      const marker = await readFile(installMarkerPath(programData, targetSid), "utf8").then((t) => parseInstallMarker(t), () => null);
      if (marker === null || marker.ownerSid !== targetSid) { say("nothing to reap: Bash isn't set up for this user"); return; }
      const poolDir = poolStateDir(programData, targetSid);
      let store: ReturnType<typeof createWindowsLockStore>;
      try { store = createWindowsLockStore(poolDir, { poolState: true }); } catch (e) { say(`sandbox reap: the pool's state can't be locked (${(e as Error).message})`); process.exitCode = 1; return; }
      let ended = 0;
      const { writeFile } = await import("node:fs/promises");
      // ONE process list for all the accounts (the runner measured 3 to 10 s a request when each account listed on its own); a second
      // list is read only for an account something was ended in.
      const listedAt = Date.now();
      const first = await run([...TASKLIST_ARGS]);
      const listMs = Date.now() - listedAt;
      if (first.code !== 0) { say(`the process list couldn't be read (exit ${first.code})`); process.exitCode = 1; return; }
      for (const m of marker.members) {
        const files = poolStateFiles(poolDir, m.principal);
        const cutoff = (await readFile(reapFile(poolDir, m.principal), "utf8").catch(() => "")).trim();
        const confirmed = (await readFile(reapedFile(poolDir, m.principal), "utf8").catch(() => "")).trim();
        const pending = cutoff !== "" && cutoff !== confirmed; // a command's end is waiting for this account's word
        // An account no command holds loses every process; one a command holds (the lock) only when its command's end asked (the daemon waits
        // for the answer, so no newer command of it runs meanwhile).
        const guard = store.tryLock(files.lock);
        try {
          // The shared list serves the idle sweep; an account whose command's end is WAITING gets its own list, taken after its cutoff was read
          // (a process made after the shared list was taken must not be missed before the word is written).
          const before = pending ? await run([...TASKLIST_ARGS]) : first;
          if (before.code !== 0) { say(`${m.principal}: the process list couldn't be read (exit ${before.code})`); continue; }
          const pids = accountPids(before.out, m.principal);
          if ((guard !== null || pending) && pids.length > 0) {
            await run(["taskkill", "/F", ...pids.flatMap((p) => ["/PID", String(p)])]);
            ended += pids.length;
            say(`${m.principal}: ended ${pids.length} process(es) ${guard !== null ? "of an idle account" : "left after a command"}`);
          }
          if (pending) {
            const after = pids.length === 0 ? before : await run([...TASKLIST_ARGS]);
            if (after.code === 0 && accountPids(after.out, m.principal).length === 0) await writeFile(reapedFile(poolDir, m.principal), cutoff);
            else say(`${m.principal}: a process of it still runs after the kill`);
          }
        } finally { guard?.release(); }
      }
      say(`sandbox reap: ${ended} ended in ${Date.now() - started} ms`);
      // One line per run, kept for the runner's look at where the time goes (the task's own start, the first process list, the whole): trimmed at 64 KB.
      try {
        const { appendFile, stat: statF, rm: rmF } = await import("node:fs/promises");
        const logFile = join(programData, "MOSS Sandbox", `reap-${targetSid}.log`);
        if (((await statF(logFile).catch(() => null))?.size ?? 0) > 65_536) await rmF(logFile, { force: true });
        await appendFile(logFile, `${new Date().toISOString()} startup ${startupMs} ms, first list ${listMs} ms, whole ${Date.now() - started} ms, ended ${ended}\n`);
      } catch { /* a log that can't be written is not a failed reap */ }
      return;
    }
    case "status": {
      // Each child of status at most 30 s (lane WS8): a look, never a wait.
      const runS = (argv: readonly string[]) => run(argv, 30_000);
      // status works from either location; the launcher is the protected copy's when we run from there,
      // else the copy the installer recorded for this user (missing copy reads as missing launcher).
      const protectedPath = fromProtected ? process.execPath : await protectedCopyPath();
      const launcher = srtWinPath(fromProtected ? undefined : protectedPath);
      const problem = launcherProblem(launcher, arch);
      if (problem !== null) {
        if (rest.includes("--json")) console.log(JSON.stringify({ ready: false, reason: "launcher-missing-or-unpinned", liveFolders: { available: winfspStatus().available } }));
        else console.log(`Bash isn't set up under MOSS's fence: the launcher is missing or unpinned\n${winfspStatus().line}`);
        process.exitCode = SANDBOX_EXIT.HASH_MISMATCH;
        return;
      }
      const ownerSid = targetSid ?? currentUserSid();
      if (ownerSid === null) {
        console.error("sandbox status: could not read the current user SID");
        process.exitCode = 1;
        return;
      }
      // What needs administrator rights to look at (the network filters, the reap task) is never reported as missing from an account without them:
      // it is named as not checked, and the rest is reported from what can be read.
      const elevatedHere = (await runS([...NET_SESSION_PROBE])).code === 0;
      const unchecked: string[] = [];
      // Every pool member reports: per-principal user status plus its slot's WFP filters.
      const pool = installedPool(ownerSid);
      const members: { principal: string; ready: boolean; reason: string | null }[] = [];
      let firstUser: unknown = null;
      for (const slot of pool) {
        const ust = await runS([...userStatusArgs(launcher, slot.principal)]);
        if (ust.code !== 0) {
          members.push({ principal: slot.principal, ready: false, reason: `user status failed (exit ${ust.code})` });
          continue;
        }
        let user: unknown = null;
        let wfp: unknown = null;
        try {
          user = JSON.parse(ust.out);
        } catch { /* not ready below */ }
        const st = await runS([...statusArgs(launcher, slot.sublayer)]);
        if (st.code === 0) {
          try {
            wfp = (JSON.parse(st.out) as { wfp?: unknown }).wfp ?? null;
          } catch { /* not ready below */ }
        }
        if (members.length === 0) firstUser = user;
        let merged = JSON.stringify({ user, wfp });
        let base = parseSrtStatus(merged, { launcher, arch, loopback: slot.network === true ? "closed" : "open" });
        if (base.reason === "the network filters aren't installed" && filtersUnreadFromHere({ elevated: elevatedHere, installed: false })) {
          if (!unchecked.includes("the network filters")) unchecked.push("the network filters");
          merged = JSON.stringify({ user, wfp: filtersAsExpected(slot.network !== true) });
          base = parseSrtStatus(merged, { launcher, arch, loopback: slot.network === true ? "closed" : "open" });
        }
        // The owner-SID check (Addendum 9): the principal's description must name this user.
        let owned: boolean | null = null;
        if (base.user?.exists === true) {
          const desc = await runS([...getDescriptionArgs(slot.principal)]);
          owned = desc.code === 0 && descriptionMatches(desc.out, ownerSid);
        }
        // The profile check (brief item 7): resolved by SID; a temporary one fails closed. None is ready (the reset
        // deletes it after each command; the next logon makes a fresh one).
        const principalSid = base.user?.sid ?? null;
        let profile: { sid: string; path: string } | null = null;
        if (principalSid !== null) {
          const root = await memberProfile(principalSid);
          if (root !== null) profile = { sid: principalSid, path: root };
        }
        let verdict = base;
        if (base.ready) {
          if (owned === false) {
            verdict = { ...base, ready: false, reason: `${slot.principal} belongs to another user; set it up again`, exit: SANDBOX_EXIT.FAILED };
          } else {
            verdict = parseSrtStatus(merged, { launcher, arch, profile, profileChecked: true, loopback: slot.network === true ? "closed" : "open" });
          }
        }
        members.push({ principal: slot.principal, ready: verdict.ready, reason: verdict.reason });
      }
      // The COM block (win-dcom.ts) is part of "set up": the launch list carries the sandbox group's deny first, no policy value overrides it,
      // and setup's activation probe was refused. Read the way the engine reads it at every start.
      let comReason: string | null = null;
      try {
        const programDataS = await knownFolder("CommonApplicationData");
        let comState: import("@waifucave/moss-core").DcomState | null = null;
        if (programDataS !== null) {
          const { readFile: rf } = await import("node:fs/promises");
          comState = await rf(dcomStatePath(poolStateDir(programDataS, ownerSid)), "utf8").then((t) => JSON.parse(t) as import("@waifucave/moss-core").DcomState, () => null);
        }
        const policy: (string | null)[] = [];
        const local: (Uint8Array | null)[] = [];
        for (const spec of DCOM_SPECS) {
          const pol = await runS([...dcomQueryArgs(DCOM_POLICY_KEY, spec.name)]);
          policy.push(pol.code === 0 && parseRegValue(pol.out, spec.name) !== null ? parseRegValue(pol.out, spec.name)!.data : null);
          const loc = await runS([...dcomQueryArgs(DCOM_OLE_KEY, spec.name)]);
          local.push(loc.code === 0 ? regBinary(parseRegValue(loc.out, spec.name)) : null);
        }
        comReason = dcomProblem(comState, { policy, local });
      } catch (e) { comReason = `the COM block couldn't be checked (${e instanceof Error ? e.message : String(e)})`; }
      // The reap task (win-dcom.ts) must exist and be enabled, and the word file of the first account readable to the caller.
      let reapReason: string | null = null;
      try {
        const st = await runS([...psEncodedArgs(`(Get-ScheduledTask -TaskName "${reapTaskName(ownerSid)}" -ErrorAction Stop).State`)]);
        const state = st.out.trim().split(/\r?\n/).pop() ?? "";
        if (st.code !== 0 || state === "") { if (elevatedHere) reapReason = "the reap task is missing; run `moss-core sandbox setup` again"; else unchecked.push("the reap task"); }
        else if (/disabled/i.test(state)) reapReason = "the reap task is disabled; run `moss-core sandbox setup` again";
        else if (pool.length > 0) {
          const programDataR = await knownFolder("CommonApplicationData");
          if (programDataR !== null) {
            const fsR = await import("node:fs");
            try { fsR.readFileSync(reapedFile(poolStateDir(programDataR, ownerSid), pool[0]!.principal), "utf8"); } catch { reapReason = "the reap task's answer file can't be read; run `moss-core sandbox setup` again"; }
          }
        }
      } catch (e) { reapReason = `the reap task couldn't be checked (${e instanceof Error ? e.message : String(e)})`; }
      const ready = members.length === pool.length && members.every((m) => m.ready) && comReason === null && reapReason === null;
      const reason = ready ? null : (members.find((m) => !m.ready)?.reason ?? comReason ?? reapReason ?? "a pool member isn't set up");
      process.exitCode = ready ? SANDBOX_EXIT.OK : SANDBOX_EXIT.FAILED;
      // Rule 8d's layer 1: an item of this home no bot may read that is a link (never followed, so not protected). Said, never a refusal.
      let itemLinks: string[] = [];
      try { itemLinks = homeItemLinksWin(resolveMossHome()); } catch { /* the home can't be read: nothing to say here */ }
      const liveFolders = winfspStatus();
      if (rest.includes("--json")) {
        console.log(JSON.stringify({ ready, reason, unchecked, user: firstUser, members, itemLinks, liveFolders: { available: liveFolders.available } }));
        return;
      }
      console.log(statusText({ ready, reason, unchecked }));
      console.log(liveFolders.line);
      for (const l of itemLinks) console.log(linkAdvice(l));
      return;
    }
    default:
      console.error(usage);
      process.exitCode = 1;
  }
}

/** `moss-core supervise`: start the daemon and restart it after a crash; a clean stop ends the loop. */
async function runSupervise(): Promise<void> {
  // The logon task's fallback (a server on Windows) may have started this as `<bin>.old.exe`: each start of the daemon
  // takes `<bin>` once that is back (self-update.ts's healFromOld), so `bin` is asked again at every start.
  const binNow = () => superviseTarget(process.execPath);
  let alive = true;
  let stopChild: (() => void) | null = null;
  let wake: (() => void) | null = null;
  let childExited: Promise<unknown> | null = null;
  // On Windows a kill is TerminateProcess, with no handler: the pair's quit first, so the daemon tells the app
  // and removes its token (review M2), and the kill only if it hasn't gone within 5 s. Elsewhere the kill is a
  // SIGTERM, which the daemon's handler turns into the same clean stop.
  const stopAll = () => {
    alive = false;
    void (async () => {
      if (process.platform === "win32" && childExited) {
        try {
          const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness);
          if (token) {
            await mossCall(socketPath(), { role: "cli", token, clientName: "moss-supervise" }, "pair.quit", { handOver: false });
            if (await Promise.race([childExited.then(() => true), Bun.sleep(5_000).then(() => false)])) { wake?.(); return; }
          }
        } catch { /* no token, or no answer: the kill below */ }
      }
      stopChild?.();
      wake?.();
    })();
  };
  process.on("SIGTERM", stopAll);
  process.on("SIGINT", stopAll);
  console.error(`[supervise] ${new Date().toISOString()} start-time: supervise starts the engine ${Math.round(performance.now())} ms after its runtime started`);
  const result = await superviseLoop({
    spawnDaemon(): DaemonRun {
      // macOS: the daemon starts with responsibility disclaimed, so it is its own responsible process and a
      // double fork of anything it starts still names it (the caller check, review B1).
      const disclaimed = process.platform === "darwin" ? spawnDisclaimed([binNow(), "daemon", "run"]) : null;
      if (disclaimed) {
        childExited = disclaimed.exited;
        const stopIt = () => { try { process.kill(disclaimed.pid, "SIGTERM"); } catch { /* already gone */ } };
        stopChild = stopIt;
        return { exited: disclaimed.exited, stop: stopIt };
      }
      const child = Bun.spawn([binNow(), "daemon", "run"], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      childExited = child.exited;
      const kill = () => { try { child.kill(); } catch { /* already gone */ } };
      stopChild = kill;
      return { exited: child.exited, stop: kill };
    },
    async wait(ms: number): Promise<boolean> {
      if (!alive) return false;
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { wake = null; resolve(); }, ms);
        wake = () => { clearTimeout(t); wake = null; resolve(); };
      });
      return alive;
    },
    shouldContinue: () => alive,
  });
  console.error(`[supervise] loop ended: ${result.ended} (starts=${result.starts}, crashes=${result.crashes})`);
}

/** The SHA-256 of the bundled-plugins manifest text this binary carries (its embedded Blob), or undefined for none. */
async function ownManifestSha256(): Promise<string | undefined> {
  const { text } = await loadBundledManifest();
  return text === undefined ? undefined : new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

/** The test-marked build's label (scripts/test-build.ts): `false` in every real build, a string only in a test one. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;
/** What a test-marked build says to `autostart` and `daemon start`. */
const TEST_BUILD_NO_OS_START = "moss-core: a test-marked build never registers a login item or starts through the OS: run `moss-core daemon run` on a temp home";

if (import.meta.main) {
  // Lane M's door audit: a release build takes no TLS trust from its environment (verification off, extra CAs, read from
  // the raw environment too, so a duplicate entry can't hide one) and, on macOS, no keychains from a HOME that isn't the
  // account's, before anything else runs — every subcommand, every self-spawned worker. build-kind.ts and
  // startup-guard.ts say why.
  {
    const raw = DIST_BUILD ? rawEnvironment() ?? [] : [];
    // A test-marked build (scripts/test-build.ts, compile-time only) takes a test's keychain file and temp home where a
    // release refuses them, and refuses to start without them; a real build compiles this branch out.
    // `hook-shim` (an exact positional match; `-p hook-shim`, `--version` and `daemon run` are still audited whole) skips the TLS-environment
    // check and the home check ONLY: it opens no TLS connection and reads no key or keychain (core's test/hook-shim-exemption.test.ts pins
    // that), so those two guard nothing in it, while a company CA in Claude Code's settings `env`, or a project's `.claude/settings.json`
    // setting such a variable or HOME, would otherwise switch off every plugin deny hook silently (exit 78 is no block: it fails open).
    // The dyld check stays.
    const hookShimStart = process.argv[2] === "hook-shim";
    // A test-marked build's own Linux fence stages (`fence/linux-fence-args.ts`: the sandbox shim and the bus relay, started by the engine with a
    // command's environment, which carries no test keychain) open no keychain and read no home of the engine's: its start check, which
    // refuses a process without the test's keychain file, is the engine's own and was already passed. Without this every fenced command of a
    // test-marked engine (a peer's command, `cd home/<Computer>/…`) was refused as "did not report that it started".
    const fenceStageStart = process.argv[2] === "__linux-sandbox-shim" || process.argv[2] === "__linux-bus-relay";
    const keychain = typeof __MOSS_TEST_BUILD__ === "string" ? (fenceStageStart ? undefined : testBuildStartRefusal(process.env, raw)) : (hookShimStart ? undefined : homeRefusal()) ?? testKeychainRefusal(process.env, raw);
    const refusal = (hookShimStart ? undefined : tlsEnvRefusal(process.env, undefined, raw)) ?? keychain ?? dyldRefusal(raw);
    if (refusal !== undefined) {
      process.stderr.write(`${refusal}\n`);
      process.exit(TLS_ENV_REFUSAL_EXIT);
    }
  }
  // verify:sealed-core's probe: one request carrying a dummy key in `Authorization` and `x-api-key` to the URL given,
  // then `fetch-probe: <status>` or `fetch-probe: failed (<code>)`; with `--worker`, made from a Worker, as an embedded
  // session's are. The gate checks the key never shows in this process's output, whatever environment it ran with
  // (BUN_CONFIG_VERBOSE_FETCH printed request headers, keys included), and which certificate authorities a request
  // trusts (the OS store, `--use-system-ca`; never a self-signed certificate). It never prints the key itself, and it
  // fetches only loopback or the one Apple URL, with a 32-hex nonce key (fetch-probe.ts), else exits 2.
  if (process.argv[2] === "__fetch-probe") {
    const [url, key] = [process.argv[3] ?? "", process.argv[4] ?? ""];
    const { fetchProbeRefusal } = await import("./fetch-probe");
    const refused = fetchProbeRefusal(url, key);
    if (refused !== undefined) {
      process.stderr.write(`fetch-probe: refused (${refused})\n`);
      process.exit(2);
    }
    // Self-contained (it is also sent to the Worker as source): fetch only.
    const probe = async (u: string, k: string): Promise<string> => {
      try {
        // Never follows a redirect: a 3xx comes back as its status, so the key goes to no second host.
        const r = await fetch(u, { redirect: "manual", headers: { authorization: `Bearer ${k}`, "x-api-key": k } });
        return `fetch-probe: ${r.status}`;
      } catch (err) {
        const e = err as { code?: string; name?: string };
        return `fetch-probe: failed (${e.code ?? e.name ?? "error"})`;
      }
    };
    let line: string;
    if (process.argv.includes("--worker")) {
      const worker = new Worker(URL.createObjectURL(new Blob([`const probe = ${probe.toString()};\nonmessage = async (e) => postMessage(await probe(e.data.url, e.data.key));`])));
      line = await new Promise<string>((resolve) => {
        worker.onmessage = (e) => resolve(String(e.data));
        worker.onerror = (e) => resolve(`fetch-probe: failed (worker: ${e.message})`);
        worker.postMessage({ url, key });
      });
      worker.terminate();
    } else {
      line = await probe(url, key);
    }
    process.stdout.write(`${line}\n`);
    process.exit(0);
  }
  // WS-23: the RUNTIME's workflow worker (COMPILED path) — an embedded chat/dispatch session's Workflow
  // tool spawns `<moss-core> __runtime-workflow-worker --bridge` under the seatbelt
  // (`runtime-sdk/embedded.ts`'s `runtimeWorkflowWorkerCommand`). POSITIONAL, like the probes below
  // (review F-11), and checked FIRST: it is a different program from the daemon's own
  // `__workflow-worker` below, with a different bridge.
  if (process.argv[2] === RUNTIME_WORKFLOW_WORKER_ARG) {
    await runRuntimeWorkflowWorker();
  }
  // K-M1: the agents' MCP bridge, which an ACP agent starts as `<moss-core> bridge` (`bridgeCommand()`). POSITIONAL,
  // like the workers here, and checked before anything else: it speaks MCP on stdio and exits when the agent closes it.
  if (process.argv[2] === "bridge") {
    const { bridgeMain } = await import("./bridge-entry");
    await bridgeMain();
  }
  // The Linux fence's own programs in the COMPILED binary (`fence/linux-fence-args.ts`): the engine starts `<moss-core> __linux-sandbox-shim
  // <bwrap> ...` and `<moss-core> __linux-bus-relay <in> <out> <command...>` (from source it names their .ts files). Each runs and exits.
  // POSITIONAL, like the workers here. What they do is run bubblewrap (or the relay) as the user who started them, which any local
  // program can do without them. A first argument that names no command exits 2 below, never 0.
  if (process.argv[2] === "__linux-sandbox-shim") {
    await import("../../core/src/fence/linux-sandbox-shim"); // runs the shim and exits with its status
    await new Promise(() => {});
  }
  if (process.argv[2] === "__linux-bus-relay") {
    await import("../../core/src/fence/linux-bus-relay");
    await new Promise(() => {});
  }
  // Claude Code's hooks: it starts `<moss-core> hook-shim --timeout <ms> -- <command> [args...]` (`hookShimCommand()`); without this a
  // compiled binary printed its help and the hook "passed".
  if (process.argv[2] === "hook-shim") {
    const { hookShimMain } = await import("../../core/src/agents/claude-code/hook-shim");
    process.exit(await hookShimMain(process.argv.slice(3)));
  }
  // K-M3b: MOSS's coding agent for an outside ACP client (Zed and others), which starts `<moss-core> code-agent`
  // as its agent server: a relay of ACP lines between its stdio and the daemon's endpoint. POSITIONAL, like `bridge`.
  if (process.argv[2] === "code-agent") {
    const { codeAgentMain } = await import("../../core/src/agents/code-agent/relay");
    await codeAgentMain(socketPath());
  }
  // Workflow worker subprocess (COMPILED path): the daemon self-spawns `<moss-core> __workflow-worker`
  // already wrapped in sandbox-exec; THIS process is the sandboxed worker. Route straight to the entry
  // and never fall through to daemon-connect / TUI. (In dev/test the runtime spawns the entry .ts
  // directly, so this branch is only exercised by the compiled binary.)
  if (process.argv.includes("__workflow-worker")) {
    runWorkflowSubprocess();
    await new Promise(() => {});   // entry drives itself to process.exit(); block everything below
  }
  // ComputerV2 (2026-10-08): the per-session AUTOMATION worker (COMPILED path) — the daemon self-spawns
  // `<moss-core> __automation-worker` inside the workflow seatbelt; THIS process is the sandboxed worker,
  // and it refuses (exit 77) before reading input outside a sandbox that denies it the Keychain. POSITIONAL,
  // like the probes below, so `moss -p "__automation-worker"` stays a prompt.
  if (process.argv[2] === AUTOMATION_WORKER_ARG) {
    runAutomationWorker();
    await new Promise(() => {});   // the worker exits when the daemon closes its stdin
  }

  // Compiled-artifact probe (P8b-18): proves runtime-state.db is created/migrated INSIDE the
  // compiled binary with an injected FileSecretStore — never the Keychain, never a real home.
  // Reached only by scripts/verify-runtime-state-compiled.ts. MOSS_HOME must be set to a temp dir
  // by the caller; the probe refuses without it. Static, and importing from the `@waifucave/moss-core`
  // barrel exactly like `runWorkflowSubprocess` above — that is the import shape that survives
  // `bun build --compile` (a dynamic import keyed on a string does not resolve in $bunfs).
  //
  // POSITIONAL, not `argv.includes` (review F-11): `includes` matches the token anywhere, so
  // `moss -p "__runtime-state-probe"` would boot the probe instead of running the prompt. `argv[2]`
  // is the first user argument in BOTH the dev (`bun main.ts …`) and compiled ($bunfs) shapes —
  // the same index the CLI's own `process.argv.slice(2)` routing assumes below. The pre-existing
  // `__workflow-worker` branch above keeps its `includes` shape; it is not this batch's to change.
  // 0.120.1: the compiled-binary `bun:ffi` probe, run by release.ts on the SIGNED moss-core. `bun:ffi`'s
  // `dlopen` builds its call trampolines at run time in memory that is not MAP_JIT, which the hardened
  // runtime kills (SIGKILL, "Code Signature Invalid") unless the binary carries
  // `allow-unsigned-executable-memory` — 0.120.0 shipped without it and the daemon crash-looped at its
  // first Keychain call (the app-token access lists, `auth/keychain-ffi.ts`). This loads all three
  // libraries and asks only whether the default keychain is unlocked: no item is read, nothing prompts.
  // WS-27: also the credential migration lock's libSystem `sysctl` ffi (its own start time) — the release
  // gate must run every ffi the daemon boots through.
  if (process.argv[2] === "__keychain-ffi-probe") {
    // ComputerV2 (2026-10-08): the helper's SecCode check (Security.framework + libSystem `dlsym`) — run on this
    // process's own pid so a hardened-runtime kill of that ffi stops the release here, not at a user's first
    // ComputerV2 call. Its answer is not the point (nothing prompts, nothing is read).
    processSatisfiesRequirement(process.pid, "anchor apple generic");
    const unlocked = keychainUnlocked(null);
    const started = processStartSecondsViaSysctl(process.pid);
    if (started === undefined) {
      process.stdout.write("keychain-ffi: FAILED (sysctl kern.proc.pid gave no start time)\n");
      process.exit(1);
    }
    process.stdout.write(`keychain-ffi: ok (default keychain ${unlocked ? "unlocked" : "locked"}; process start ${started})\n`);
    process.exit(0);
  }
  // WS-27: the NEW creator's side of the one-time dev Keychain transition (`auth/dev-keychain-transition.ts`),
  // driven over stdio by `scripts/dev-daemon.ts --transition` running under `bun`. Refuses anything but the
  // dev profile on its default home; never prints a value.
  if (process.argv[2] === DEV_KEYCHAIN_ADOPT_ARG) {
    await runDevKeychainAdopt();
  }
  if (process.argv[2] === "__runtime-state-probe") {
    const result = await runRuntimeStateProbe({ home: process.env.MOSS_HOME });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  // Winter Phase 8d: the compiled-binary runtimes probe (`scripts/verify-runtimes-compiled.ts`) —
  // same argv[2] shape and the same reasons as `__runtime-state-probe` above. Resolves both runtime
  // ladders from THIS binary's execPath (the bundle rung is `<dirname(execPath)>/runtimes/…`).
  //
  // Whole-branch review Nit 3: `home` used to be `process.env.MOSS_HOME ?? ""` — an unset
  // MOSS_HOME probed a RELATIVE empty-string home (inert: no rung under it ever resolves, but a
  // silently wrong answer rather than the CLI's own normal default). `resolveMossHome()` is the
  // same "env var or else `~/.moss`" fallback every OTHER command here already uses, and it is
  // PURE (`process.env.MOSS_HOME ?? join(homedir(), ".moss")`, `moss-dir.ts`) — no directory
  // creation, no side effect (that's `bootstrapMossDir`'s separate job) — so calling it here does
  // NOT touch the user's real home in a test: `scripts/verify-runtimes-compiled.ts` sets
  // `MOSS_HOME` to a temp dir before spawning this route, so `resolveMossHome()` returns that
  // temp dir, never `~/.moss`, exactly as `__runtime-state-probe`'s own neighboring route already
  // relies on for the identical reason.
  if (process.argv[2] === "__runtimes-probe") {
    const result = await runRuntimesProbe({ execPath: process.execPath, home: resolveMossHome(), env: process.env });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  // WS-23: the compiled-binary EMBEDDED probe (`scripts/verify-embedded-compiled.ts`) — one chat turn
  // through a real daemon on a temp MOSS_HOME with a FileSecretStore, the session in a Bun Worker
  // built from the second compile entrypoint. Same argv[2] shape and the same MOSS_HOME rule as
  // `__runtime-state-probe` (it refuses without one; it never touches a real home or the Keychain).
  // M1: bun:ffi in the compiled binary on every OS (./ffi-probe.ts), and the bridge's peer-pid check through it;
  // `build:daemon --smoke` runs both.
  if (process.argv[2] === "__ffi-probe") {
    const { runFfiProbe, runPeerPidProbe, runNsOwnerProbe, runNsParkProbe } = await import("./ffi-probe");
    const r = runFfiProbe();
    const peer = r.ok ? await runPeerPidProbe() : { ok: false, line: "peer-pid: not run" };
    const owner = r.ok ? runNsOwnerProbe() : { ok: false, line: "ns-owner: not run" };
    const park = r.ok ? runNsParkProbe() : { ok: false, line: "ns-park: not run" };
    process.stdout.write(`${r.line}\n${peer.line}\n${owner.line}\n${park.line}\n`);
    process.exit(r.ok && peer.ok && owner.ok && park.ok ? 0 : 1);
  }
  // #234's checks 4 and 5: a plugin host started inside the compiled core runs on `moss-plugin-bun`, guarded
  // (`scripts/verify-fd-receiver-compiled.ts`, step 3d). argv[3]: an empty scratch folder; touches nothing else. Only in a
  // build with `--define MOSS_PLUGIN_RUN_PROBE=true` (the gate's): `compile:core` defines it false, so no release
  // build has the route, and from source it is undefined.
  if (typeof MOSS_PLUGIN_RUN_PROBE !== "undefined" && MOSS_PLUGIN_RUN_PROBE === true && process.argv[2] === "__plugin-run-probe") {
    const { runPluginRunProbe } = await import("./plugin-run-probe");
    const result = runPluginRunProbe(process.argv[3]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  // Lane M: a plugin-host process started from the bundles this core embeds, answering `pluginHost.ping` (the same
  // gate's define; never in a release build).
  if (typeof MOSS_PLUGIN_RUN_PROBE !== "undefined" && MOSS_PLUGIN_RUN_PROBE === true && process.argv[2] === "__plugin-host-probe") {
    const { runPluginHostProbe } = await import("./plugin-run-probe");
    const result = await runPluginHostProbe(process.argv[3]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  // Lane M: what a core signed `--options runtime,restrict` still does, while the gate reads its environment from
  // outside (scripts/verify-fd-receiver-compiled.ts, step 4). The same gate's define; never in a release build.
  if (typeof MOSS_PLUGIN_RUN_PROBE !== "undefined" && MOSS_PLUGIN_RUN_PROBE === true && process.argv[2] === "__restrict-probe") {
    const { runRestrictProbe } = await import("./restrict-probe");
    await runRestrictProbe();
  }
  // Lane M: the plugin host's bundles this binary carries (scripts/build-daemon.ts checks they are the ones it built).
  if (process.argv[2] === "__host-bundles") {
    try {
      const b = await loadPrebuiltHostBundles();
      const line = (t: string) => `${Buffer.byteLength(t)} bytes, sha256 ${new Bun.CryptoHasher("sha256").update(t).digest("hex")}`;
      process.stdout.write(`host-bundles: ${b === undefined ? "none" : `host ${line(b.host)}; worker ${line(b.worker)}`}\n`);
      process.exit(0);
    } catch (err) {
      process.stdout.write(`host-bundles: refused (${(err as Error).message})\n`);
      process.exit(1);
    }
  }
  // M-M2: the update feed's signature, against the key this binary carries (./verify-feed.ts).
  if (process.argv[2] === "__verify-feed") {
    const { runVerifyFeed } = await import("./verify-feed");
    const r = runVerifyFeed(process.argv[3]);
    process.stdout.write(`${r.line}\n`);
    process.exit(r.code);
  }
  // #259: the bundled-plugins manifest this binary carries (scripts/build-daemon.ts checks it is the one it embedded).
  if (process.argv[2] === "__bundled-manifest") {
    try {
      const { manifest, text } = await loadBundledManifest();
      const sha = text === undefined ? "none" : new Bun.CryptoHasher("sha256").update(text).digest("hex");
      process.stdout.write(`bundled-manifest: ${Object.keys(manifest.files).length} files, sha256 ${sha}\n`);
      process.exit(0);
    } catch (err) {
      process.stdout.write(`bundled-manifest: refused (${(err as Error).message})\n`);
      process.exit(1);
    }
  }
  // Lane M: a compiled Worker entry resolves in this binary, on every OS (scripts/build-daemon.ts runs it).
  if (process.argv[2] === "__worker-entry-probe") {
    const { runWorkerEntryProbe, PROBED_WORKER_ENTRIES, PROBED_WORKER_ENTRY } = await import("./worker-entry-probe");
    const wanted = process.argv[3]; // one of the named entries, else the fd receiver's
    const result = await runWorkerEntryProbe(wanted !== undefined && PROBED_WORKER_ENTRIES.includes(wanted) ? wanted : PROBED_WORKER_ENTRY);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  if (process.argv[2] === "__fd-receiver-probe") {
    const { runChannelReceiverProbe } = await import("./fd-receiver-probe");
    const result = await runChannelReceiverProbe();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  if (process.argv[2] === "__host-code-adapter-probe") {
    const { runHostCodeAdapterProbe } = await import("./fd-receiver-probe");
    const result = await runHostCodeAdapterProbe();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  if (process.argv[2] === "__host-env-lazy-probe") {
    const { runHostEnvLazyProbe } = await import("./fd-receiver-probe");
    const result = await runHostEnvLazyProbe();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  if (process.argv[2] === "__embedded-probe") {
    const result = await runEmbeddedProbe({ home: process.env.MOSS_HOME });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  // C0 (review S1): every provider call this process makes presents as MOSS — `User-Agent`, the Codex
  // `originator` and the contact URL (core installs it when it loads; this makes the CLI's start explicit).
  installMossProcessIdentity();
  // Every command runs on a MOSS home, and `resolveMossHome()` refuses another install's by real path
  // (`other-installs.ts`). Asked once here, so a command that would write there without a daemon (`mcp`, `plugin`,
  // `output-style`, `workflow`, settings) stops with one line rather than a stack trace.
  try {
    resolveMossHome();
  } catch (err) {
    if (!(err instanceof OtherInstallHomeRefused)) throw err;
    console.error(`moss: ${err.message} — set MOSS_HOME to a MOSS home`);
    process.exit(1);
  }
  const argv = process.argv.slice(2);
  const isTTY = !!(process.stdin.isTTY && process.stdout.isTTY);
  const route = routeCliInvocation(argv, isTTY);

  if (argv[0] === "-p") {
    // `--model <tag>` is parsed and checked BEFORE anything connects: `connect()` launches the app when the
    // daemon is down, and a bad flag must not do that. Without it the prompt is still `argv[3]`, exactly as before.
    const printArgs = parsePrintArgs(argv.slice(1));
    if (printArgs.kind === "usageError") { console.error(printArgs.message); process.exit(1); }
    // No prompt (or an empty one) is the same usage error runTurnSession gives. It is checked here as well because
    // `--model <tag>` may now sit where the prompt used to be, so runTurnSession's own `argv[3]` fallback must never run.
    if (!printArgs.prompt) { console.error(PRINT_USAGE); process.exit(1); }
    let printModel: PrintModel | undefined;
    if (printArgs.model !== undefined) {
      let settings: Settings | undefined;
      try { settings = loadSettings(join(resolveMossHome(), "settings.json")); } catch { /* no settings yet: the catalog alone decides */ }
      const checked = checkPrintModelOffline(printArgs.model, settings);
      if (!checked.ok) { console.error(checked.message); process.exit(1); }
      printModel = checked.model;
    }
    // one-shot; never resolves normally — exits via process.exit()
    await runTurnSession({ chat: false, promptOverride: printArgs.prompt, ...(printModel !== undefined ? { printModel } : {}) });
  }
  if (route.kind === "chat" && route.existingSessionId === undefined) {
    // bare `moss`, or `moss --auto`/`--plan` (Finding 3) → persistent chat mode on a fresh
    // session (loops until ctrl+C/ctrl+D); Finding 4 — routeCliInvocation already gated this on
    // isTTY, so a non-TTY bare/--auto/--plan invocation falls through to the switch below instead.
    await runTurnSession({ chat: true });
  }

  const [cmd, sub] = argv;

  // Two-word subcommands use "cmd sub"; single-word commands match on cmd alone.
  const cmdKey = cmd === "daemon" ? `daemon ${sub ?? ""}`.trim() : (cmd ?? "");

  switch (cmdKey) {
  case "--version":
  case "-v": {
    // Handoff Task 2: thin dispatcher for routeCliInvocation's {kind:"version"} (the pure, tested
    // decision — both spellings land here because cmdKey is just argv[0] for non-daemon commands).
    console.log(typeof __MOSS_TEST_BUILD__ === "string" ? `moss ${CORE_VERSION} test build (${__MOSS_TEST_BUILD__}: a test-marked build, never for release)` : `moss ${CORE_VERSION}`);
    process.exit(0);
  }
  case "engine": {
    // `moss-core engine install --app <bundle>`: an app puts its own engine under the home before it starts anything (RL).
    // `moss-core engine reset`: the person's way out when the home's engine is newer than the app can update to (RL).
    if (sub === "reset") process.exit(await runEngineReset({ home: resolveMossHome(), out: (l) => console.log(l), err: (l) => console.error(l) }));
    // `moss-core engine prepare --app <bundle> [--build <id>] [--start]`: install, the login item and the start in ONE run (below).
    if (sub === "prepare") process.exit(await runEnginePrepare(process.argv.slice(4)));
    if (sub !== "install") { console.error(`${ENGINE_INSTALL_USAGE}\n${ENGINE_PREPARE_USAGE}\n${ENGINE_RESET_USAGE}`); process.exit(2); }
    process.exit(await runEngineInstall(process.argv.slice(4), { home: resolveMossHome(), out: (l) => console.log(l), err: (l) => console.error(l) }));
    break;
  }
  case "erase": {
    // `moss-core erase` (the deletion lane): the person erases everything MOSS keeps on this computer, in their own
    // terminal, with MOSS quit; it asks them to type ERASE. The login item goes first (`autostart remove`).
    const home = resolveMossHome();
    const service = keychainService(resolveMossProfile(), home);
    const lines = (async function* () { for await (const l of console) yield l; })();
    process.exit(await runErase({
      home, interactive: process.stdin.isTTY === true,
      readLine: async () => { const n = await lines.next(); return n.done ? null : String(n.value); },
      out: (l) => console.log(l), err: (l) => console.error(l),
      openSecrets: () => openMossSecretStore({ home, service, interactive: true }),
      dropOsItems: dropMossOsItems(service),
      removeLoginItem: async () => { await runAutostartCommand("remove", []); },
    }));
    break;
  }
  case "quarantine": {
    // `moss-core quarantine list|restore <id>|empty --days <n> [--dry-run]`: the PERSON's commands over what the engine put away from their home. A terminal only: no RPC, no tool, never offered
    // to a session or a bot. Nothing is ever emptied on its own, on a timer or at a start.
    const { quarantineDoctorLines, restorePutAway, emptyPutAways, livePutAways, quoted, QUARANTINE_USAGE } = await import("@waifucave/moss-core");
    const home = resolveMossHome();
    const rest = process.argv.slice(4);
    if (sub !== "list" && process.stdin.isTTY !== true) { console.error("moss-core quarantine restore and empty are for you to run in your own terminal."); process.exit(2); }
    if (sub === "list") { for (const l of quarantineDoctorLines(home)) console.log(l); process.exit(0); }
    if (sub === "restore" && rest.length === 1) {
      const e = livePutAways(home).find((x) => x.id === rest[0]);
      if (e === undefined) { console.error(restorePutAway(home, rest[0]!).line); process.exit(1); }
      const name = basename(e.original);
      console.log(`${quoted(e.original)}\n  made by ${quoted(e.by)}\n  ${e.place}\n  put away ${e.at}`);
      process.stdout.write(`Type the name ${quoted(name)} to put it back (anything else cancels): `);
      const typed = await (async () => { for await (const l of console) return String(l).trim(); return ""; })();
      const r = restorePutAway(home, e.id, typed); (r.ok ? console.log : console.error)(r.line); process.exit(r.ok ? 0 : 1);
    }
    if (sub === "empty") {
      const i = rest.indexOf("--days"); const days = i === -1 ? NaN : Number(rest[i + 1]);
      if (!Number.isFinite(days) || days < 0) { console.error(QUARANTINE_USAGE); process.exit(2); }
      const r = emptyPutAways(home, days, new Date(), rest.includes("--dry-run"));
      for (const l of r.lines) console.log(l);
      console.log(`${r.removed.length} ${rest.includes("--dry-run") ? "would be removed" : "removed"}, ${r.kept.length} kept`);
      process.exit(0);
    }
    console.error(QUARANTINE_USAGE); process.exit(2);
    break;
  }
  case "autostart": {
    // `moss-core autostart enable|disable|stop|remove|refresh|start|status` — login start on this OS (spec §3.1).
    // Lane M's install hooks run `enable` and `disable`, the app runs `status --json` and `start`;
    // `enable` writes the launchd agent, systemd user unit or Task Scheduler task that runs
    // `moss-core supervise`, and with `--app` the app's own unit, task or XDG entry. The exit code
    // is the command's (the app and the installers read it).
    await runAutostartCommand(sub, process.argv.slice(4));
    process.exit(process.exitCode ?? 0);
    break;
  }
  case "server": {
    // M-M2: the daemon alone, with no app (a server), started by the OS and updating itself (server-install.ts).
    let parsed: ReturnType<typeof parseServerArgs>;
    try {
      parsed = parseServerArgs(process.argv.slice(3));
    } catch {
      console.error(SERVER_USAGE);
      process.exit(2);
    }
    if (/[\\/]bun(\.exe)?$/.test(process.execPath)) {
      console.error("server install needs the compiled moss-core binary (a release's moss-core-<version>-<target>)");
      process.exit(1);
    }
    const base = currentLoginSpec();
    if (!isDefaultMossHome(base.home, base.profile)) {
      console.error(`a server install serves the ${base.profile} profile's default home; MOSS_HOME is ${base.home}`);
      process.exit(1);
    }
    const winUser = base.os === "win32" ? await windowsUserSid(bunRunner) : undefined;
    // Windows: the logon task names its folder under %USERPROFILE% as the account sees it at logon, which this
    // process's own USERPROFILE may not be (a profile moved, a session with another environment): the registry says.
    let profile: string | undefined;
    if (base.os === "win32") {
      profile = winUser === undefined ? undefined : await windowsProfilePath(winUser, bunRunner);
      if (profile === undefined) {
        console.error("server install: this account's profile folder could not be read from the registry (ProfileList), so its logon task can't be written");
        process.exit(1);
      }
      const note = profileNote(profile);
      if (note !== undefined) console.log(note);
    }
    mkdirSync(base.logsDir, { recursive: true });
    const deps = {
      spec: { ...base, ...(winUser ? { winUser } : {}), ...(profile !== undefined ? { homedir: profile } : {}) },
      os: liveLoginOsDeps(), run: bunRunner, loginEnable, loginRemove, stopDaemon: stopRunningDaemon,
      readMarker: (home: string) => readInstallMarker(home), writeMarker: writeInstallMarker, removeMarker: removeInstallMarker,
      user: process.env.USER ?? process.env.LOGNAME, log: (line: string) => console.log(line),
      pluginBun: (path: string, channel: "latest" | "beta") => {
        const target = coreTargetOf(process.platform, process.arch);
        if (target === undefined) return Promise.resolve({ kind: "refused" as const, why: `no release for ${process.platform}-${process.arch}` });
        return ensurePluginBun({ path, bunVersion: daemonBunVersion(), target, channel, log: (line) => console.log(line) });
      },
      plugins: async (dir: string, channel: "latest" | "beta") => {
        const target = coreTargetOf(process.platform, process.arch);
        if (target === undefined) return { kind: "refused" as const, why: `no release for ${process.platform}-${process.arch}` };
        return ensureServerPlugins({ dir, home: base.home, version: CORE_VERSION, manifestSha256: await ownManifestSha256(), target, channel, committed: () => false, log: (line) => console.log(line) });
      },
    };
    process.exit(parsed.action === "install" ? await serverInstall(deps, parsed.channel) : await serverUninstall(deps));
    break;
  }
  case "supervise": {
    // The restart loop the login unit runs: starts the daemon and restarts it after a crash; a
    // clean stop (a Quit) ends the loop so the crash-only OS unit does not bring it back.
    // First: with no MOSS app installed any more, the login item is retired and this exits 0 (login-start-check.ts).
    await (await import("./login-start-check")).loginStartCheckOrExit();
    await runSupervise();
    process.exit(0);
    break;
  }
  case "sandbox": {
    // `moss-core sandbox setup|remove|status`: Windows Bash under the fence (lane C, C-M2 part 2).
    // The per-user NSIS installers run nothing elevated: the app's setup button (Settings, and the guide's Windows step) asks Windows for one
    // permission prompt and runs `first-run`, which writes the protected copy and runs its `setup` (fence/win-first-run.ts). Exit codes: 0 done, 2 not elevated, 3 launcher hash mismatch.
    // Linux has no setup (its sandbox is bubblewrap, a package dependency): `status` runs one command through the fence and says
    // whether it ran or why not (lane MQ, mq-15; packages/cli/src/linux-sandbox-check.ts).
    // macOS has no setup either (its sandbox is Seatbelt): `status` says whether this Mac can have other computers' live
    // folders (the mount switch, and the helper beside this engine), in Linux's field, and which helper.
    if (process.platform === "darwin" && (sub === undefined || sub === "status")) {
      const { liveFoldersStatusLine, macosHelperPath, thisComputerMountSupport } = await import("@waifucave/moss-core");
      const helper = macosHelperPath();
      console.log(liveFoldersStatusLine(thisComputerMountSupport("macos", { macos: () => helper })));
      if (helper !== undefined) console.log(`sandbox: mountHelper: ${helper}`);
      process.exit(0);
    }
    if (process.platform === "linux") {
      const { runLinuxSandboxStatus, SANDBOX_STATUS_USAGE } = await import("./linux-sandbox-check");
      if (sub !== undefined && sub !== "status") { console.error(SANDBOX_STATUS_USAGE); process.exit(2); }
      process.exit(await runLinuxSandboxStatus(process.argv.slice(sub === undefined ? 3 : 4)));
    }
    await runSandboxCommand(sub, process.argv.slice(4));
    process.exit(process.exitCode ?? 0);
    break;
  }
  case "daemon run": {
    // First, before anything this process does can reject a promise nobody handles: the engine logs it, counts it, and goes on.
    installUnhandledRejectionGuard();
    // LANE C — M-M2's boot-count hook (self-update.ts), first, before anything else the daemon does (the log file
    // included), so a crash anywhere in the start counts: after a server's daemon swapped in its update, this counts
    // each start of the new version, and the third (two crashes) puts the old binary back and restarts into it.
    // A server (`<home>/install.json` says server) first leaves the earlier layout if it still runs from there
    // (server-install.ts's one migration step), then knows its binary as `<home>/bin/daemon/moss-core`.
    const bootHome = resolveMossHome();
    const bootOs = currentDaemonPlatform();
    const bootTarget = coreTargetOf(process.platform, process.arch);
    const bootMarker = readInstallMarker(bootHome, process.execPath);
    const isServer = updatesItself(bootMarker) && bootTarget !== undefined;
    if (isServer) {
      const migrated = await migrateEarlierLayout({
        home: bootHome, os: bootOs, execPath: process.execPath, log: (line) => console.error(line),
        reRegister: async (bin) => {
          const base = currentLoginSpec();
          const winUser = base.os === "win32" ? await windowsUserSid(bunRunner) : undefined;
          const profile = winUser === undefined ? undefined : await windowsProfilePath(winUser, bunRunner);
          if (profile === undefined) return false;
          return (await loginEnable({ ...base, bin, fallbackBin: oldBinary(bin), winUser: winUser!, homedir: profile }, liveLoginOsDeps())).registered;
        },
      });
      if (migrated.kind === "restart") process.exit(UPDATE_RESTART_EXIT_CODE);
      if (migrated.kind === "failed") console.error(`server: leaving the earlier layout failed, so this daemon doesn't update itself: ${migrated.why}`);
    }
    const sameFile = (a: string, b: string) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
    // Started as the rollback copy because the binary is missing (Windows: a cut between a swap's two renames, which
    // the logon task's fallback answered): the binary is put back first, then a restart starts it.
    if (isServer) {
      const healed = healFromOld(bootHome, serverBinary(bootHome, bootOs), process.execPath);
      if (healed.kind === "failed") console.error(`update: putting the binary back failed: ${healed.why}`);
      if (healed.kind === "finished the swap" || healed.kind === "restored") {
        console.error(`update: ${serverBinary(bootHome, bootOs)} was missing: ${healed.kind === "restored" ? "restored from this copy" : "the interrupted swap is finished"}; restarting into it`);
        process.exit(UPDATE_RESTART_EXIT_CODE);
      }
    }
    const serverBin = isServer && sameFile(process.execPath, serverBinary(bootHome, bootOs)) ? serverBinary(bootHome, bootOs) : undefined;
    if (beginUpdatedBoot(bootHome, serverBin ?? process.execPath, (line) => console.error(line)) === "rolled-back") process.exit(UPDATE_RESTART_EXIT_CODE);
    // The bundled plugins' local recovery, before anything reads the folder: a folder that isn't this core's
    // manifest's tree takes `.new` or `.old` back when either is (plugins-install.ts), with no download.
    const ownSha = serverBin === undefined ? undefined : await ownManifestSha256();
    if (serverBin !== undefined) recoverServerPlugins({ dir: serverPluginsDir(bootHome), manifestSha256: ownSha, watching: updateWatched(bootHome), log: (line) => console.error(line) });
    // Whole-branch review: register the shutdown handlers HERE, not (only) in daemon.ts. daemon.ts's
    // SIGTERM/SIGINT handlers live under `if (import.meta.main)`, which is FALSE for the compiled
    // binary and this CLI entry (main.ts is `import.meta.main`, daemon.ts is not) — so without this
    // block a SIGTERM'd daemon died leaving a STALE socket file, sending the app's DaemonSupervisor
    // into `.connectOnly` on the next launch (engine permanently down). `daemon.stop()` releases the
    // lock, which unlinks the socket — the clean-quit path. (SIGKILL/crash still leave a stale
    // socket, which is why the supervisor's socketExists is also now a liveness probe, not a
    // presence check.)
    // Phase 9c Migration B: the boot hook inside `startDaemon` throws a typed `MigrationRefused`
    // (code `home_half_migrated`) BEFORE creating anything on disk when the home is mid-migration —
    // print the operator-facing message and exit cleanly rather than an uncaught-exception stack
    // trace; the daemon never auto-resumes on its own (`moss migrate --resume`/`--rollback` is
    // the door).
    // 2026-09-17: tee this process's stdout/stderr into <home>/logs/daemon.log (rotating) BEFORE the
    // daemon boots, so the boot lines themselves are captured — the release app wires our stdio to
    // /dev/null, and the file is the only diagnostic that survives that.
    const { installDaemonLogFile } = await import("@waifucave/moss-core");
    // Another install's home was refused before any command ran (above), before the log file or anything else
    // touches the home; `installDaemonLogFile` and `startDaemon` refuse it again on their own.
    const daemonLog = installDaemonLogFile(resolveMossHome());
    console.error(`daemon log: ${daemonLog.path}`);
    // Where the start's seconds go (the apps' `start-time:` lines are their half): this process's age at its first log line.
    console.error(`start-time: the engine's log opened ${Math.round(performance.now())} ms after its runtime started`);
    let daemon: Awaited<ReturnType<typeof startDaemon>>;
    try {
      // The one-time copy of an old install's home is staged: stop, and start again at once (the supervisor and the app
      // start a daemon that exits with UPDATE_RESTART_EXIT_CODE again), so the next start swaps it in.
      // A cloud computer's own first start (spec §9.2, the image's systemd unit): `--cloud-join-dir /etc/moss` holds its name
      // and the ticket to join its main computer with. The device is named from that file before anything else.
      const joinAt = process.argv.indexOf("--cloud-join-dir");
      const cloudJoinDir = joinAt >= 0 ? process.argv[joinAt + 1] : undefined;
      if (joinAt >= 0 && (cloudJoinDir === undefined || cloudJoinDir.startsWith("--"))) throw new Error("--cloud-join-dir needs a folder");
      const { readCloudJoinFiles } = await import("@waifucave/moss-core");
      const cloudJoin = cloudJoinDir === undefined ? undefined : readCloudJoinFiles(cloudJoinDir);
      daemon = await startDaemon({
        ...(cloudJoinDir !== undefined && cloudJoin !== null && cloudJoin !== undefined
          ? { cloudJoin: { dir: cloudJoinDir }, links: { self: { name: cloudJoin.name, kind: "cloud" as const, os: "linux" as const } } }
          : {}),
        requestRestart: () => {
          console.error("old home: restarting to swap the copy in");
          void (async () => { try { await stopWithin(daemon, undefined, { keepApp: true }); bootWasGood(bootHome, serverBin ?? process.execPath); } finally { process.exit(UPDATE_RESTART_EXIT_CODE); } })();
        },
      });
    } catch (err) {
      // Migration B's `MigrationRefused` and (WS-21) Migration C's `MigrationCRefused`: a message and exit 1.
      const { bootRefusalExitCode, migrationRefusalMessage } = await import("./daemon-boot-refusal");
      const refusal = migrationRefusalMessage(err);
      if (refusal !== undefined) {
        console.error(refusal);
        // WS-27: 75 for a held credential migration lock (the app backs off and retries), else 1.
        process.exit(bootRefusalExitCode(err));
      }
      throw err;
    }
    console.error(`start-time: the engine was up ${Math.round(performance.now())} ms after its runtime started`);
    // AWAITED (P8a Task 12): `stop()` is synchronous up to the runtime-state drain, and the tail it
    // hands back is what releases the lock (→ unlinks the socket). `process.exit(0)` on the same
    // line would kill the process mid-drain and leave the stale socket this handler exists to avoid.
    // M-M2: a start that ran GOOD_BOOT_MS, or stopped cleanly, is a good one (self-update.ts's `bootWasGood`).
    const home = bootHome;
    const goodBoot = setTimeout(() => bootWasGood(home, serverBin ?? process.execPath), GOOD_BOOT_MS);
    goodBoot.unref?.();
    // Bounded (`stopWithin`): a daemon going away never holds its lock and its process for long.
    // A test build only (compiled out of a real one): the acceptance's capped-stop step cuts the bound short, so the
    // process ends while the stop's tail still runs.
    const budget = typeof __MOSS_TEST_BUILD__ === "string" ? Number(process.env.MOSS_TEST_STOP_BUDGET_MS) : Number.NaN;
    const shutdown = async () => { await stopWithin(daemon, Number.isFinite(budget) && budget > 0 ? budget : undefined); bootWasGood(home, serverBin ?? process.execPath); await daemon.afterStop(); process.exit(0); };
    // A newer app brought its engine in (RL, `release.bring`): stop as for a signal and exit so `moss-core supervise` starts the installed copy.
    void daemon.releaseRestart.then(async () => { clearTimeout(goodBoot); await stopWithin(daemon, undefined, { keepApp: true }); process.exit(UPDATE_RESTART_EXIT_CODE); });
    // A server install (`<home>/install.json` says server, and this is its binary) updates itself.
    const target = bootTarget;
    const marker = bootMarker;
    if (serverBin !== undefined && target !== undefined) {
      // One lock for everything that touches `<home>/bin/plugins` (plugins-install.ts).
      const pluginsLock = new PluginsLock();
      const self = new SelfUpdater({
        home, bin: serverBin, version: CORE_VERSION, target, channel: marker?.channel ?? "latest",
        gate: daemon.updateGate, restartCode: UPDATE_RESTART_EXIT_CODE,
        drain: async () => { clearTimeout(goodBoot); await daemon.stop(); },
        exit: (code) => process.exit(code),
        log: (line) => console.error(line),
        // The bundled plugins update with the daemon: each version's tarball, against the new binary's manifest.
        plugins: {
          dir: serverPluginsDir(home),
          lock: pluginsLock,
          stage: (version, manifestSha256) => stageServerPlugins({ dir: serverPluginsDir(home), version, manifestSha256, target, channel: marker?.channel ?? "latest", log: (line) => console.error(line) }),
        },
      });
      daemon.setSelfUpdate(self);
      // Plain Bun for plugins follows the daemon's Bun: after a self-update that moved Bun (or a rollback), the
      // matching one is fetched (or put back from `.old`) at this start (plugin-bun-install.ts).
      void ensurePluginBun({ path: serverPluginBun(home, process.platform), bunVersion: daemonBunVersion(), target, channel: marker?.channel ?? "latest", log: (line) => console.error(line) })
        .then((r) => { if (r.kind === "refused") console.error(`update: plain Bun for plugins: ${r.why}`); });
      // So do the bundled plugins: a folder that isn't this core's manifest's tree and that no local copy could
      // replace (above) is fetched again, in the plugins lock, never swapped once the gate committed a restart. The
      // registry reads bundled plugins at its start, so a folder fetched now is taken by a restart at the next idle
      // moment. The self-update starts only once this settled.
      void pluginsLock.run(() => ensureServerPlugins({
        dir: serverPluginsDir(home), home, version: CORE_VERSION, manifestSha256: ownSha, target, channel: marker?.channel ?? "latest",
        committed: () => daemon.updateGate.committed, log: (line) => console.error(line),
      }))
        .then((r) => {
          if (r.kind === "refused") console.error(`update: the bundled plugins: ${r.why}`);
          if (r.kind === "installed") self.restartWhenIdle("the bundled plugins were fetched again, and the registry reads them at its start");
        }, (err: unknown) => console.error(`update: the bundled plugins: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => self.start());
    }
    // C-M1: the pair stopping on purpose (a Quit, the app leaving for good) ends the daemon with exit 0,
    // so its crash-only login unit leaves it down. A signal stops at once; `stop()` sends the app
    // `app.quit` first, with no wait of the daemon's own.
    void daemon.pairStopped.then(async () => {
      // A test build only (compiled out of a real one): the acceptance's reopen step holds the stopping daemon, its
      // listener already closed, until the run writes this file (once the reopened app has dialled), at most 30 s.
      if (typeof __MOSS_TEST_BUILD__ === "string") {
        const hold = process.env.MOSS_TEST_STOP_HOLD_FILE;
        const until = Date.now() + 30_000;
        if (hold !== undefined && hold !== "") while (Date.now() < until && !existsSync(hold)) await Bun.sleep(100);
      }
      await shutdown();
    });
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    break; // keeps running; the open listening socket keeps the event loop alive
  }
  case "ping": {
    const c = await connect("cli-ping");
    const profileTag = resolveMossProfile() === "dev" ? " (dev)" : "";
    console.log(`${AQUA}◍ moss-core is up${profileTag}${RESET} ${DIM}(${socketPath()})${RESET}`);
    c.close();
    break;
  }
  case "sessions": {
    // Plan-immunity Task 2 (mode×surface matrix): this is a plain INVENTORY, not a picker — it
    // stays a truthful listing of every session that exists, chat/dispatch included, just
    // visibly MARKED as not-for-here via `sessionModeMarker` rather than hidden (contrast the
    // TUI's `/sessions`, and `resume`'s no-id picker below, which HIDE non-code rows — see
    // session-mode.ts's file doc for why the two surfaces differ).
    const c = await connect("cli-sessions");
    const { sessions } = (await c.listSessions()) as any;
    for (const s of sessions) console.log(`${AQUA}${s.sessionId}${RESET} ${DIM}${s.scope} · ${s.lastSeq} events${process.stdout.isTTY && s.title ? ` — ${s.title}` : ""}${RESET}${sessionModeMarker(s.mode)}${sessionRuntimeMarker(s.runtimeKind)}`);
    c.close();
    break;
  }
  case "agents": {
    // session-activity-hygiene T9. Thin on purpose — everything provable lives in agents-cli.ts
    // (main.ts's dispatch can't be driven by a unit test; see main.test.ts's header). Note this
    // route NEVER attaches: `connect`'s onEvent is the roster's only event source, and it works
    // without an attachment because `session_activity` fans out globally (this task's core half).
    await runAgentsCommand({
      connect: (name, onEvent) => connect(name, onEvent),
      isTTY: !!process.stdout.isTTY,
      log: (line) => console.log(line),
      mount: mountAgents,
    });
    break;
  }
  case "code": {
    // `agent.start` is a v1 method: the v1 `cli` role's socket, not the v0 harness client `connect()` (v0 answers METHOD_NOT_FOUND).
    const { runCodeCommand } = await import("./code-cli");
    const call = v1CliCall("moss-code");
    process.exit(await runCodeCommand(argv.slice(1), { call, log: (l) => console.log(l), error: (l) => console.error(l) }));
  }
  case "task": {
    // `moss task`: other apps delegate work to a bot or a coding agent (task/core.ts); the same module backs `moss mcp serve`.
    const { runTaskCommand } = await import("./task/cli");
    const call = v1CliCall("moss-task");
    process.exit(await runTaskCommand(argv.slice(1), {
      call, log: (l) => console.log(l), error: (l) => console.error(l),
      readStdin: async () => await Bun.stdin.text(),
    }));
  }
  case "app": {
    // `moss-core app screenshot` / `app frames` (app-cli.ts): what this computer's app draws, the app's own capture of
    // its windows. The running daemon only (never one this command starts), as the user's own CLI.
    const { runApp, parseAppArgs, parseNavArgs } = await import("./app-cli");
    const nav = argv[1] === "open" || argv[1] === "where";
    const parsed = nav ? parseNavArgs(argv.slice(1)) : parseAppArgs(argv.slice(1));
    if (typeof parsed === "string") { console.error(parsed); process.exit(2); }
    if (!(await endpointAnswers(socketPath()))) { console.error("MOSS isn't running on this computer: start it, then try again"); process.exit(1); }
    const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness).catch(() => undefined);
    if (!token) { console.error("this terminal can't reach MOSS: its token isn't readable"); process.exit(1); }
    process.exit(await runApp(argv.slice(1), {
      request: (method, params) => mossCall(socketPath(), { role: "cli", token, clientName: "moss-app" }, method, params, 30_000),
      log: (l) => console.log(l),
      error: (l) => console.error(l),
    }));
  }
  case "status": {
    const c = await connect("cli-status");
    const s = await c.daemonStatus();
    // WS-20: `s.provider.id` is already a bare providerId once the daemon side lands the tag
    // change (`providerIdOf` is a no-op fallback for the pre-migration shape); `(s.provider?.model ?? "")`
    // may already be split by the daemon or may still be a full tag — `modelIdOf` handles both.
    const provider = s.provider ? `${providerIdOf(s.provider.id) ?? s.provider.id} (${modelIdOf((s.provider?.model ?? ""))})` : "(none configured)";
    const profileTag = resolveMossProfile() === "dev" ? " (dev)" : "";
    console.log(`${AQUA}moss-core v${s.version}${profileTag}${RESET} ${DIM}up ${formatElapsed(s.uptimeMs)} · ${s.socketPath}${RESET}`);
    console.log(`${DIM}provider: ${provider} · sessions: ${s.sessionsCount} · plugins: ${s.pluginsCount}${RESET}`);
    if (s.unhandledErrors !== undefined) console.log(`${DIM}Unhandled errors since start: ${s.unhandledErrors}${RESET}`);
    c.close();
    break;
  }
  case "doctor": {
    // WS-16 §15's diagnostics/repair. IN-PROCESS against MOSS_HOME, deliberately NOT an RPC: a
    // doctor whose first move is to reach the daemon is useless in exactly the state it exists for.
    // `runtime-state.db` is WAL, so the read-only half runs happily beside a live daemon; every
    // repair refuses while the lock is held, on the same probe `lock.ts` uses.
    const {
      diagnoseRuntimeState, repairRuntimeState, isDaemonLockHeld, DAEMON_RUNNING_REFUSAL, diagnoseRuntimes, loadSettings,
      diagnoseMigration, formatMigrationDoctorLines,
    } = await import("@waifucave/moss-core");
    const home = resolveMossHome();
    const args = process.argv.slice(3);
    const flag = (name: string): string | undefined => {
      const i = args.indexOf(name);
      return i === -1 ? undefined : args[i + 1];
    };
    // Winter Phase 8d (Lane 1 fills `diagnoseRuntimes`; this print needs no change once it does —
    // brief's own note). READ-ONLY, same posture as `diagnoseRuntimeState` above: a missing/invalid
    // settings.json must never crash `doctor` — that IS a thing worth diagnosing, not a reason to
    // refuse diagnosing anything else, so it degrades to `settings: undefined` (the honest "this
    // daemon's settings are unreadable" input `diagnoseRuntimes` already accepts) rather than
    // throwing `loadSettings`'s own ENOENT/parse error out of this command entirely.
    const printRuntimesSection = async (): Promise<void> => {
      let settings: Settings | undefined;
      try { settings = loadSettings(join(home, "settings.json")); } catch { settings = undefined; }
      // Fix round 1 (Minor): `doctor` must NEVER crash — `diagnoseRuntimes` is Lane 1's own code
      // (a stub today), and a bug or an unanticipated throw in it must degrade to one honest line
      // rather than take down every OTHER section this command prints (the findings loop above
      // already ran and printed by the time this executes). Mirrors this function's own settings
      // guard just above — a diagnostic that can crash the diagnostic tool defeats its own purpose.
      // C-M2: the secret store's status, and a warning when its key sits unsealed (never a silent default).
      try {
        const { openMossSecretStore, secretStoreWarning, keychainService, resolveMossProfile: profileOf } = await import("@waifucave/moss-core");
        const st = (await openMossSecretStore({ home, service: keychainService(profileOf(), home) })).status();
        console.log(`${AQUA}secrets${RESET} ${DIM}${st.backend}${"keySource" in st && st.keySource ? ` (${st.keySource}${"tpm" in st && st.tpm ? ", TPM" : ""})` : ""}${RESET}`);
        const warning = secretStoreWarning(st);
        if (warning) console.log(`  \x1b[33mwarning:\x1b[0m ${warning}`);
      } catch (err) { console.log(`${AQUA}secrets${RESET} ${DIM}unavailable (${err instanceof Error ? err.message : "unknown error"})${RESET}`); }
      console.log(`${AQUA}runtimes${RESET}`);
      let report: Awaited<ReturnType<typeof diagnoseRuntimes>>;
      try {
        report = await diagnoseRuntimes({ execPath: process.execPath, home, env: process.env, settings });
      } catch (err) {
        console.log(`  ${DIM}unavailable (${err instanceof Error ? err.message : "unknown error"})${RESET}`);
        return;
      }
      // WS-23: the `winter` executable only — the official `claude` ladder is gone with the leg. A-M1: sessions run
      // embedded in moss-core, so that executable is reported as the coding agent no session runs.
      console.log(`  ${AQUA}sessions:${RESET} ${DIM}embedded in moss-core (one worker per session)${RESET}`);
      if (report.moss.resolved) {
        console.log(`  ${AQUA}coding agent:${RESET} ${report.moss.resolved.path} ${DIM}(${report.moss.resolved.source}; no session runs it)${RESET}`);
      } else {
        console.log(`  ${AQUA}coding agent:${RESET} ${DIM}${report.moss.error ?? "unresolved"} (no session runs it)${RESET}`);
      }
      if (report.bundle?.versions) {
        const v = report.bundle.versions;
        console.log(`  ${AQUA}bundle:${RESET} ${DIM}winterAgentSdk=${v.winterAgentSdk} winterRuntimeSdk=${v.winterRuntimeSdk} winterSource=${v.winterSource ?? "checkout-build"}${RESET}`);
      }
      if (report.bundle?.antVersions) {
        console.log(`  ${AQUA}ant:${RESET} ${DIM}tag=${report.bundle.antVersions.tag}${RESET}`);
      }
      if (report.bundle?.error) {
        console.log(`  ${AQUA}bundle:${RESET} ${DIM}${report.bundle.error}${RESET}`);
      }
    };
    // Phase 9c Migration B (Task M Step 10): read-only, same "never crash the diagnostic tool"
    // posture as `printRuntimesSection` above — a Keychain read failure degrades to one honest
    // line rather than aborting the whole command.
    const printMigrationSection = async (): Promise<void> => {
      try {
        // C0 (review S2): this home's own Migration B record only. No legacy home is looked at and no legacy
        // Keychain item is probed: only an explicit `moss migrate --from` reads a legacy home.
        const report = await diagnoseMigration({ home });
        for (const line of formatMigrationDoctorLines(report)) console.log(`${AQUA}${line}${RESET}`);
      } catch (err) {
        console.log(`${AQUA}migration:${RESET} ${DIM}unavailable (${err instanceof Error ? err.message : "unknown error"})${RESET}`);
      }
      // A3: legacy top-level files an earlier migration copied that nothing reads — the same one line
      // the daemon logs at boot. Named, never touched.
      const legacyLine = legacyFilesDoctorLine(home);
      if (legacyLine !== undefined) console.log(`${AQUA}${legacyLine}${RESET}`);
      // The deletion lane: a damaged record of what was deleted here (sync is refused until it is fixed).
      const deletedProblem = (() => { try { return tombstoneProblem(home); } catch { return undefined; } })();
      if (deletedProblem !== undefined) console.log(`${AQUA}${deletedProblem}${RESET}`);
      // WS-21 (spec §8): the shared runtime home — Migration C, the settings split, quarantined roots,
      // untranslated rules, leftover approved-rules entries, the last run-folder sweep.
      for (const line of sdkHomeDoctorSection(home)) console.log(`${AQUA}${line}${RESET}`);
      // The fence's look at the shell start files and `~/.ssh/config` is capped: when a cap was hit, which file and how many names were not looked for.
      try {
        const { runLaterNotes } = await import("@waifucave/moss-core");
        const { userInfo } = await import("node:os");
        const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
        if (os === "linux") {
          const { probeSandboxMode } = await import("@waifucave/moss-core");
          const m = probeSandboxMode();
          console.log(`${AQUA}fence:${RESET} sandbox mode: ${m.mode === "names" ? "names (nothing is made in your home; the supervisor holds every protected name; a command's own Unix sockets work inside its own scratch and temp folders and nowhere else)" : "placeholders (the older mode: empty folders and files are made first; every Unix socket a command tries to make is refused, so a browser cannot start in the sandbox)"}: ${m.why}`);
        }
        { const { quarantineDoctorLines } = await import("@waifucave/moss-core"); for (const l of quarantineDoctorLines(home)) console.log(`${AQUA}fence:${RESET} ${l}`); }
        for (const note of runLaterNotes(os, userInfo().homedir)) console.log(`${AQUA}fence:${RESET} ${note}: what was found stays held, the rest is not looked for`);
      } catch { /* the diagnostic never fails on this */ }
    };
    // Winter Phase 10a (O7, P10a-2): IN-PROCESS like the two sections above — a plain filesystem
    // presence check (`anthropicConsoleProfileExists`'s own daemon-side equivalent, without
    // spawning the daemon or the SDK at all), so this stays true to "works when the daemon does
    // not". Never crashes the diagnostic tool on a read error, same posture as its siblings.
    const printAnthropicConsoleSection = async (): Promise<void> => {
      try {
        const { anthropicConfigDirFor, ANTHROPIC_PROFILE_NAME } = await import("@waifucave/moss-core");
        const dir = anthropicConfigDirFor(home);
        const present = existsSync(join(dir, "credentials", `${ANTHROPIC_PROFILE_NAME}.json`));
        console.log(`${AQUA}anthropic console profile:${RESET} ${present ? "present" : "absent"} ${DIM}(config dir ${dir})${RESET}`);
        try {
          const { daemonLogPathFor } = await import("@waifucave/moss-core");
          const { statSync: st } = await import("node:fs");
          const logPath = daemonLogPathFor(resolveMossHome());
          let size = "absent";
          try { size = `${Math.round(st(logPath).size / 1024)} KB`; } catch { /* not written yet */ }
          console.log(`${AQUA}daemon log:${RESET} ${logPath} ${DIM}(${size})${RESET}`);
        } catch { /* doctor never crashes on a diagnostic */ }
      } catch (err) {
        console.log(`${AQUA}anthropic console profile:${RESET} ${DIM}unavailable (${err instanceof Error ? err.message : "unknown error"})${RESET}`);
      }
    };
    // WS-19 (W19-11): ONE line — how many provider slots hold material, and which. A COUNT AND
    // NAMES ONLY; never a value, never a fragment, never a length. In-process against MOSS_HOME
    // like every other section here, and equally unable to crash the diagnostic tool.
    const printCredentialsSection = async (): Promise<void> => {
      try {
        const { KeychainSecretStore, credentialRows } = await import("@waifucave/moss-core");
        const rows = await credentialRows(new KeychainSecretStore(), home);
        const present = rows.filter((r) => r.present);
        const names = present.map((r) => r.providerId).join(", ");
        console.log(`${AQUA}credentials:${RESET} ${present.length} provider(s) with material${present.length === 0 ? "" : ` ${DIM}(${names})${RESET}`}`);
      } catch (err) {
        console.log(`${AQUA}credentials:${RESET} ${DIM}unavailable (${err instanceof Error ? err.message : "unknown error"})${RESET}`);
      }
    };
    // The engine's own count of promises rejected with nothing to handle them, when an engine is already answering (the doctor
    // never starts one, and every other section here works without one): a line only then, so a stopped engine adds nothing.
    const printUnhandledSection = async (): Promise<void> => {
      try {
        const door = await openPluginDaemonDoor();
        if (!door) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const s = await Promise.race([door.daemonStatus(), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 3000); })]);
          if (s?.unhandledErrors !== undefined) console.log(`${AQUA}Unhandled errors since start:${RESET} ${s.unhandledErrors}`);
        } finally {
          if (timer) clearTimeout(timer);
          door.close();
        }
      } catch { /* doctor never crashes on a diagnostic */ }
    };
    // `--repair` with nothing after it must reach the usage branch, not silently run a diagnosis.
    const repair = args.includes("--repair") ? (flag("--repair") ?? "") : undefined;
    if (repair === undefined) {
      const findings = await diagnoseRuntimeState(home);
      if (findings.length === 0) {
        console.log(`${AQUA}no findings${RESET} ${DIM}(${home})${RESET}`);
      } else {
        for (const f of findings) {
          const where = f.winterSessionId ? ` ${f.winterSessionId}` : "";
          const fix = f.repairable.length ? ` ${DIM}[--repair ${f.repairable.join(" | ")}]${RESET}` : "";
          console.log(`${AQUA}${f.kind}${RESET}${where} — ${f.detail}${fix}`);
        }
      }
      await printRuntimesSection();
      await printMigrationSection();
      await printAnthropicConsoleSection();
      // How this machine's sandbox binds an allowed folder inside a denied one (agent runtime 0.0.97).
      try {
        const { sandboxBindModeLine } = await import("@waifucave/moss-core");
        console.log(`${AQUA}sandbox allow binding:${RESET} ${sandboxBindModeLine()}`);
      } catch { /* doctor never crashes on a diagnostic */ }
      await printCredentialsSection();
      await printUnhandledSection();
      break;
    }
    const session = flag("--session");
    const backend = flag("--backend");
    const backup = flag("--backup");
    const keep = flag("--keep");
    const op =
      repair === "rebuild-index" ? ({ kind: "rebuild-index" } as const)
      : repair === "quarantine-tail" && session ? ({ kind: "quarantine-tail", winterSessionId: session } as const)
      : repair === "relink-backend" && session && backend ? ({ kind: "relink-backend", winterSessionId: session, backendSessionId: backend } as const)
      : repair === "detach-backend" && session ? ({ kind: "detach-backend", winterSessionId: session } as const)
      : repair === "restore-backup" && backup ? ({ kind: "restore-backup", backupPath: backup } as const)
      // WS-23 (fix round 1): unblock a legacy session's adoption; `--keep` only for a collision.
      : repair === "adopt-legacy-session" && session && (keep === undefined || keep === "recorded" || keep === "canonical")
        ? ({ kind: "adopt-legacy-session", winterSessionId: session, ...(keep === undefined ? {} : { keep: keep as "recorded" | "canonical" }) } as const)
      : undefined;
    if (!op) {
      console.error(
        "usage: moss doctor | moss doctor --repair rebuild-index" +
          " | --repair quarantine-tail --session <id> | --repair relink-backend --session <id> --backend <uuid>" +
          " | --repair detach-backend --session <id> | --repair restore-backup --backup <path>" +
          " | --repair adopt-legacy-session --session <id> [--keep recorded|canonical]",
      );
      process.exit(1);
    }
    // The op is validated BEFORE the lock is probed (review r1, minor 8): a malformed invocation
    // should say so, not blame a running daemon for it.
    if (isDaemonLockHeld(home)) {
      console.error(DAEMON_RUNNING_REFUSAL);
      process.exit(1);
    }
    const result = await repairRuntimeState(home, op);
    console.log(result.detail);
    if (!result.applied) process.exit(1);
    break;
  }
  case "quota": {
    const c = await connect("cli-quota");
    const q = await c.quotaState();
    const state = q.kind === "ok" ? "ok" : `limited (resumes ${new Date(q.resumeAt ?? 0).toLocaleString()})`;
    console.log(`${AQUA}quota: ${state}${RESET} ${DIM}${formatTokens(q.inputTokens)} in / ${formatTokens(q.outputTokens)} out${RESET}`);
    c.close();
    break;
  }
  case "send": {
    // usage: moss send <sessionId|new> <text...>
    const args = process.argv.slice(3);
    const target = args[0];
    const text = args.slice(1).join(" ");
    if (!target || !text) { console.error("usage: moss send <sessionId|new> <text…>"); process.exit(1); }
    const c = await connect("cli-send");
    let sessionId: string;
    if (target === "new") {
      // `createSession` here passes no `mode` — the daemon defaults that to code (absent = code,
      // the R-slice convention), so `send new` always creates a code session. No gate needed.
      sessionId = (await c.createSession("global")).sessionId;
    } else {
      // Plan-immunity Task 2: CLIENT-side mode gate (product-surface rule among same-user local
      // clients, NOT a security boundary — the daemon-side gate is reserved for the remote role;
      // see session-mode.ts's file doc). `attach`/`send` don't otherwise learn `mode`, so look the
      // target up via session.list first.
      const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
      const check = checkCodeSession(sessions, target);
      if (!check.ok) { console.error(check.message); c.close(); process.exit(1); }
      sessionId = target;
    }
    await c.attach(sessionId);
    await c.send(sessionId, text);
    console.log(`${AQUA}sent to ${sessionId}${RESET}`);
    c.close();
    break;
  }
  case "add-dir": {
    const sessionId = process.argv[3];
    const path = process.argv[4];
    if (!sessionId || !path) { console.error("usage: moss add-dir <sessionId> <path> [--persist]"); process.exit(1); }
    const c = await connect("cli-add-dir");
    const result = await runAddDirRoute(c, sessionId, path, process.argv.includes("--persist"));
    if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
    console.log(`${AQUA}+ dir ${path} → ${result.roots.length} roots${RESET}`);
    c.close();
    break;
  }
  case "trust": {
    const arg = process.argv[3];
    if (arg === "--list") {
      // Protocol has no daemon.trustList method (kept minimal) — read ~/.moss/trust.json directly.
      const trustPath = join(resolveMossHome(), "trust.json");
      let dirs: string[] = [];
      if (existsSync(trustPath)) {
        try {
          const raw = JSON.parse(readFileSync(trustPath, "utf8"));
          dirs = Array.isArray(raw?.trustedDirs) ? raw.trustedDirs.map(String) : [];
        } catch { /* corrupt/unreadable file — treat as empty */ }
      }
      if (dirs.length === 0) console.log("(none)");
      else for (const d of dirs) console.log(d);
    } else if (arg === "list") {
      // Phase 2f Task 6: same listing, but over the daemon's trust.list RPC (Task 3) instead of
      // reading the file directly — requires the daemon to be running, unlike --list above.
      const c = await connect("cli-trust-list");
      const dirs = await c.trustList();
      c.close();
      if (dirs.length === 0) console.log("(none)");
      else for (const d of dirs) console.log(d);
    } else if (arg === "remove") {
      const path = process.argv[4];
      if (!path) { console.error("usage: moss trust remove <path>"); process.exit(1); }
      const c = await connect("cli-trust-remove");
      const removed = await c.trustRemove(resolve(path));
      console.log(removed ? `${AQUA}untrusted ${resolve(path)}${RESET}` : `${DIM}already untrusted: ${resolve(path)}${RESET}`);
      c.close();
    } else if (arg) {
      const c = await connect("cli-trust");
      await c.trustDir(resolve(arg));
      console.log(`${AQUA}trusted ${resolve(arg)}${RESET}`);
      c.close();
    } else {
      console.error("usage: moss trust <dir> | moss trust --list | moss trust list | moss trust remove <path>");
      process.exit(1);
    }
    break;
  }
  case "cd": {
    const sessionId = process.argv[3];
    const cwd = process.argv[4];
    if (!sessionId || !cwd) { console.error("usage: moss cd <sessionId> <path>"); process.exit(1); }
    const c = await connect("cli-cd");
    const result = await runCdRoute(c, sessionId, cwd);
    if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
    console.log(`${AQUA}cwd → ${result.cwd}${RESET}`);
    c.close();
    break;
  }
  case "steer": {
    const sessionId = process.argv[3];
    const text = process.argv.slice(4).join(" ");
    if (!sessionId || !text) { console.error("usage: moss steer <sessionId> <text…>"); process.exit(1); }
    const c = await connect("cli-steer");
    const result = await runSteerRoute(c, sessionId, text);
    if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
    console.log(`${AQUA}steered${RESET} ${result.injected ? "(injected)" : "(queued for next turn)"}`);
    c.close();
    break;
  }
  case "interrupt": {
    const sessionId = process.argv[3];
    if (!sessionId) { console.error("usage: moss interrupt <sessionId>"); process.exit(1); }
    const c = await connect("cli-interrupt");
    const result = await runInterruptRoute(c, sessionId);
    if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
    console.log(`${AQUA}interrupted${RESET} ${result.wasRunning ? "(was running)" : "(nothing running)"}`);
    c.close();
    break;
  }
  case "compact": {
    const sid = process.argv[3];
    if (!sid) { console.error("usage: moss compact <sessionId>"); process.exit(1); }
    const c = await connect("cli-compact");
    const result = await runCompactRoute(c, sid);
    if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
    console.log(result.requested
      ? `${AQUA}compaction requested${RESET} — it runs as the session's next turn`
      : result.compacted ? `${AQUA}compacted${RESET} (through seq ${result.uptoSeq}, ${result.summaryChars} char summary)` : "nothing to compact yet");
    c.close();
    process.exit(0);
  }
  case "skills": {
    const c = await connect("cli-skills");
    const rows = await c.listSkills(process.cwd());
    if (!rows.length) console.log("no skills installed");
    for (const s of rows) {
      console.log(`${AQUA}${s.name}${RESET}  ${DIM}(${s.source})${RESET}  — ${s.description}`);
      // Lane B (2026-09-22): a skill no session can load says so, in the daemon's own words.
      if (s.loadsInSessions === false) console.log(`  ${DIM}not in sessions: ${s.sessionNote ?? "a session can't load this skill"}${RESET}`);
    }
    c.close();
    process.exit(0);
  }
  case "mcp": {
    const sub = process.argv[3];
    const rest = process.argv.slice(4);

    // Bare `moss mcp` / `moss mcp list` — the live-status listing, over a real daemon
    // connection (autolaunch is fine here, same as every other read verb — `connect()`), PLUS the
    // LOCAL-scope entries (WS-21 spec §4.4): those are never a live in-daemon connection — folded
    // into a run folder's `.moss.json` at spawn time by the router (§3.4.5), not started/tracked
    // by `mcp.list`'s own `McpManager` — so this reads `sdk/.moss.json`'s `projects[cwd]` directly,
    // no daemon required, and shows the scope of every server either way ("list shows the scope of
    // each server", this task's own brief).
    if (sub === undefined || sub === "list") {
      const c = await connect("cli-mcp");
      const servers = await c.listMcp(process.cwd());
      const local = sdkLocalMcpServers(resolveMossHome(), process.cwd());
      if (!servers.length && Object.keys(local).length === 0) console.log("no MCP servers configured");
      for (const [name, entry] of Object.entries(local)) {
        console.log(`${AQUA}${name}${RESET}  ${DIM}(local, ${entry.type})${RESET}`);
      }
      for (const s of servers) {
        // WS-25: the auth column (`mcp.list`'s `auth`/`oauthIssuerOrigin`) for an http/sse server.
        const auth = mcpAuthNote(s);
        console.log(`${AQUA}${s.name}${RESET}  ${DIM}(${s.source}, ${s.status}${auth !== "" ? `, ${auth}` : ""})${RESET}  ${s.toolNames.map((t) => `mcp__${s.name}__${t}`).join(", ")}`);
      }
      c.close();
      process.exit(0);
    }

    // `add`/`add-json`/`remove`/`get` (CLI parity with `claude mcp add`/`add-json`/`remove`/`get`,
    // `mcp-cli.ts`'s own header) — USER-scope writes go through the daemon's `mcp.add`/`mcp.remove`
    // RPC when it's live; project scope (`<cwd>/.mcp.json`) is always a direct file read/write,
    // daemon or not (that file isn't daemon state). Deliberately `openCredentialDaemonDoor()`, never
    // `connect()`: these are write verbs, and `connect()` auto-launches the dist app on a dead
    // socket — exactly the "surprise, not a service" `openCredentialDaemonDoor`'s own doc warns
    // against for `moss login`/`credentials`.
    if (sub === "add" || sub === "add-json" || sub === "remove" || sub === "rename" || sub === "get") {
      const mossHome = resolveMossHome();
      const door = await openCredentialDaemonDoor();
      // `openCredentialDaemonDoor` is typed narrowly (`CredentialRpcDoor`: `request`/`close` only —
      // it exists for the credential verbs above), so its typed `mcpAdd`/`mcpRemove`/`mcpGet`
      // convenience methods (`client.ts`) aren't visible through it here. Adapted onto `mcp-cli.ts`'s
      // own `McpDoor` shape via the SAME generic `.request()` every verb on this connection uses —
      // no behavior difference from calling the typed methods directly, just a narrower door type.
      // Each names `scope: "user"`: `mcp.add`/`remove`/`get` default a missing scope to "local" since WS-21.
      const mcpDoor = door ? {
        mcpAdd: (name: string, entry: unknown) => door.request(METHODS.mcpAdd, { name, entry, scope: "user" }),
        // WS-27 (review 6): remove and rename go through the daemon for EVERY scope, as `permissions` does.
        mcpRemove: (name: string, scope: "user" | "local" | "project" = "user", cwd?: string) => door.request(METHODS.mcpRemove, { name, scope, ...(cwd !== undefined ? { cwd } : {}) }),
        mcpRename: (name: string, newName: string, scope: "user" | "local" | "project" = "user", cwd?: string) => door.request(METHODS.mcpRename, { name, newName, scope, ...(cwd !== undefined ? { cwd } : {}) }),
        mcpGet: (name: string) => door.request(METHODS.mcpGet, { name, scope: "user" }),
      } : undefined;
      const deps = { cwd: process.cwd(), mossHome, door: mcpDoor };
      if (sub === "add") {
        const outcome = await runMcpAddRoute(rest, deps);
        console.log(renderMcpAddOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      if (sub === "add-json") {
        const outcome = await runMcpAddJsonRoute(rest, deps);
        console.log(renderMcpAddOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      if (sub === "remove") {
        const outcome = await runMcpRemoveRoute(rest, deps);
        console.log(renderMcpRemoveOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      if (sub === "rename") {
        // WS-27: within one scope, carrying the connector permissions and `mcp.disabled` (`mcp-cli.ts`).
        const outcome = await runMcpRenameRoute(rest, deps);
        if (outcome.ok) console.log(renderMcpRenameOutcome(outcome));
        else console.error(renderMcpRenameOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      // sub === "get" — "not found" is a typed, non-throwing result (`found: false`), but still
      // exits 1 (mirrors claude's own `mcpGetHandler`, which `cliError`s on a missing name).
      const outcome = await runMcpGetRoute(rest, deps);
      console.log(renderMcpGetOutcome(outcome));
      door?.close();
      if (!outcome.ok) process.exit(1);
      process.exit(outcome.found ? 0 : 1);
    }

    // WS-25 (MCP OAuth): `login` / `logout [--forget-client]` / `set-secret` — through the daemon when it is
    // live (never `connect()`'s auto-launch: a sign-in must not launch the app as a side effect), else
    // the same doors in-process (`mcp-cli.ts`'s WS-25 section says why both, and why a secret comes in
    // only at the masked prompt).
    if (sub === "login" || sub === "logout" || sub === "set-secret") {
      const mossHome = resolveMossHome();
      const door = await openCredentialDaemonDoor();
      const { McpOAuthDoors, daemonMcpOAuthStore, keychainService, TrustStore, cliCommandName } = await import("@waifucave/moss-core");
      const deps: McpAuthDeps = {
        cwd: process.cwd(),
        ...(door !== undefined ? { door } : {}),
        local: () => new McpOAuthDoors({
          home: mossHome,
          store: () => daemonMcpOAuthStore(keychainService(resolveMossProfile(), mossHome)),
          trust: new TrustStore(join(mossHome, "trust.json")),
        }),
        openBrowser: (url) => { void printAndOpenUrl(url, { print: () => {} }); /* the URL is printed too */ },
        confirm: (question) => (process.stdin.isTTY ? askYesNo(question) : Promise.resolve(false)),
        readSecret: (prompt) => readSecret(prompt),
        stdinIsTTY: process.stdin.isTTY === true,
        // `set-secret --from-clipboard`: the macOS pasteboard through its own tools, spawned HERE by absolute
        // path — the secret never passes through an argument, the environment or the caller's shell.
        clipboard: {
          read: async () => {
            const proc = Bun.spawn(["/usr/bin/pbpaste"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
            const text = await new Response(proc.stdout).text();
            if ((await proc.exited) !== 0) throw new Error("pbpaste failed");
            return text;
          },
          clear: async () => {
            const proc = Bun.spawn(["/usr/bin/pbcopy"], { stdin: new Blob([""]), stdout: "ignore", stderr: "ignore" });
            if ((await proc.exited) !== 0) throw new Error("pbcopy failed");
          },
        },
        platform: process.platform,
        print: (line) => console.log(line),
        poke: () => notifyDaemonOfOutOfBandCredentialChange(openCredentialDaemonDoor),
        commandName: cliCommandName(),
      };
      const outcome = sub === "login" ? await runMcpLoginRoute(rest, deps) : sub === "logout" ? await runMcpLogoutRoute(rest, deps) : await runMcpSetSecretRoute(rest, deps);
      if (outcome.ok) console.log(renderMcpAuthOutcome(outcome));
      else console.error(renderMcpAuthOutcome(outcome));
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    // WS-26: `permissions` — the connector permissions (`mcp-cli.ts`'s section says how). Non-interactive,
    // through the daemon when it is live (never `connect()`'s auto-launch), else settings.json directly.
    if (sub === "permissions") {
      const { cliCommandName } = await import("@waifucave/moss-core");
      const door = await openCredentialDaemonDoor();
      const outcome = await runMcpPermissionsRoute(rest, { cwd: process.cwd(), mossHome: resolveMossHome(), ...(door !== undefined ? { door } : {}) });
      if (outcome.ok) console.log(renderMcpPermissionsOutcome(outcome, cliCommandName()));
      else console.error(renderMcpPermissionsOutcome(outcome, cliCommandName()));
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    // `serve`: MOSS as an MCP server on stdio for other apps (mcp-serve/). stdout carries MCP messages and nothing else.
    // The engine is reached per request over the v1 socket, and only when it is already running.
    if (sub === "serve") {
      const { createMcpServer, mcpServeUsage } = await import("./mcp-serve");
      const base = basename(process.execPath).replace(/\.exe$/i, "");
      const command = /^moss(-core)?$/.test(base) ? process.execPath : "moss";
      if (rest.includes("--help") || rest.includes("-h") || rest.includes("help")) { console.log(mcpServeUsage(command)); process.exit(0); }
      if (rest.length > 0) { console.error(`moss mcp serve takes no arguments (${rest[0]!.slice(0, 40)})\n${mcpServeUsage(command)}`); process.exit(1); }
      const server = createMcpServer({
        call: v1CliCall("moss-mcp"), version: CORE_VERSION,
        log: (l) => console.error(l),
        ...(process.env["MOSS_COMPUTER"] ? { computer: process.env["MOSS_COMPUTER"] } : {}),
      }, (l) => { process.stdout.write(`${l}\n`); });
      const stop = () => { server.abortAll(); process.exit(0); };
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
      process.stdin.on("data", (c) => server.feed(c));
      await new Promise<void>((resolve) => process.stdin.on("end", () => resolve()));
      server.close();
      await Promise.race([server.idle(), Bun.sleep(5000)]);
      process.exit(0);
    }

    // Skipped, deliberately (see the report): `add-from-claude-desktop` (an Ink dialog over Claude Desktop's OWN config format — not
    // trivially mappable), `reset-project-choices` (MOSS has no per-project approve/reject ledger
    // for `.mcp.json` servers — `moss trust`'s directory-level TrustStore is the only gate).
    console.error("usage: moss mcp [list] | get <name> | login <name> [--yes] [--confirm-issuer-change] | logout <name> [--forget-client] | set-secret <name> [--from-clipboard [--issuer <issuer>]] | add [-s local|user|project] [-t stdio|sse|http] [-e KEY=value...] [-H \"Name: value\"...] [--version-negotiation legacy|auto|<revision>] <name> <commandOrUrl> [-- args...] | add-json [-s local|user|project] <name> <json> | remove <name> [-s local|user|project] | rename <old> <new> [-s local|user|project] | permissions <server> [<tool> | '*'] [allow|ask|deny|default] | serve [--help]");
    process.exit(1);
  }
  case "device": {
    // `moss device` (device-cli.ts, lane XC): pairing a computer from the user's own terminal (a computer with only the
    // engine has no app to pair in), the device list, and removing one. The running daemon, as the CLI: never one this
    // command starts.
    const dcli = await import("./device-cli");
    const emit = (run: { code: number; output: string }): never => {
      (run.code === 0 ? console.log : console.error)(run.output);
      process.exit(run.code);
    };
    const args = process.argv.slice(3);
    if (args.length === 0 || !["pair", "list", "revoke", "main", "folders", "key"].includes(args[0]!)) emit({ code: 2, output: dcli.DEVICE_USAGE });
    if (!(await endpointAnswers(socketPath()))) emit({ code: 1, output: "MOSS isn't running on this computer: start it, then try again" });
    const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness).catch(() => undefined);
    if (!token) emit({ code: 1, output: "this terminal can't reach MOSS: its token isn't readable" });
    const conn = await dcli.openDeviceConn(socketPath(), token!);
    // The person's own typing, in this terminal only (its input and its output a terminal): with none there is nothing to
    // ask, and a pairing is refused.
    const ask = process.stdin.isTTY && process.stdout.isTTY ? async (question: string): Promise<string | undefined> => {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { return await rl.question(question); } finally { rl.close(); }
    } : undefined;
    emit(await dcli.runDevice(args, conn, { print: (line) => console.log(line), ...(ask === undefined ? {} : { ask }) }));
  }
  case "plugin": {
    // `moss plugin` is MOSS's plugin registry (spec §5.6, moss-plugin-cli.ts): list, info, install, wrap, enable,
    // disable, remove, update, pin, unpin, restart, index, dev, logs, new, validate.
    // `moss plugin claude …` is WS-21's Claude-plugin manager (spec §5.2), which mirrors `claude plugin` —
    // install/uninstall/enable/disable/update/list/marketplace{add,remove,list,update}, over Contract B. It goes through
    // the daemon when it's live (a real socket + a harness token — `openPluginDaemonDoor`, never `connect()`'s
    // auto-launch: a plugin write must not launch the app as a side effect, exactly the `openCredentialDaemonDoor`
    // precedent), and the SDK adapter directly otherwise.
    const claude = process.argv[3] === "claude";
    const base = claude ? 4 : 3;
    const sub = process.argv[base];
    const home = resolveMossHome();
    const rest = process.argv.slice(base + 1);

    if (!claude) {
      const pcli = await import("./moss-plugin-cli");
      const emit = (run: { code: number; output: string }): never => {
        (run.code === 0 ? console.log : console.error)(run.output);
        process.exit(run.code);
      };
      if (sub === "validate") {
        const { runPluginValidate } = await import("./plugin-validate-cli");
        const run = await runPluginValidate(rest);
        (run.code === 2 ? console.error : console.log)(run.output);
        process.exit(run.code);
      }
      if (sub === "new") emit(pcli.runPluginNew(rest));
      const CHANGES = ["install", "wrap", "enable", "disable", "remove", "update", "pin", "unpin", "restart", "index", "info"];
      if (sub === "list" || sub === "dev" || sub === "logs" || (sub !== undefined && CHANGES.includes(sub))) {
        // The running daemon, as the CLI: never one this command starts.
        if (!(await endpointAnswers(socketPath()))) emit({ code: 1, output: "MOSS isn't running on this computer: start it, then try again" });
        const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness).catch(() => undefined);
        if (!token) emit({ code: 1, output: "this terminal can't reach MOSS: its token isn't readable" });
        const call = (method: string, params: unknown) => mossCall(socketPath(), { role: "cli", token: token!, clientName: "moss-plugin" }, method, params, 15_000);
        if (CHANGES.includes(sub!)) {
          // A y/N question in the user's own terminal; with no terminal to ask in, it's a no (`--yes` answers it).
          const confirm = async (question: string): Promise<boolean> => {
            if (!process.stdin.isTTY) return false;
            const { createInterface } = await import("node:readline/promises");
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            try {
              return /^y(es)?$/i.test((await rl.question(question)).trim());
            } finally {
              rl.close();
            }
          };
          // An install or an update downloads: up to 30 minutes for a large one.
          const slow = (method: string, params: unknown) => mossCall(socketPath(), { role: "cli", token: token!, clientName: "moss-plugin" }, method, params, method === "plugin.install" || method === "plugin.update" ? 30 * 60_000 : 30_000);
          emit(await pcli.runPluginCommand(sub!, rest, slow, { cwd: process.cwd(), confirm }));
        }
        emit(sub === "list" ? await pcli.runPluginList(rest, call) : sub === "dev" ? await pcli.runPluginDev(rest, call) : await pcli.runPluginLogs(rest, call));
      }
      const hint = sub === undefined ? undefined : pcli.movedVerbHint(sub);
      emit({ code: 2, output: hint ?? pcli.PLUGIN_USAGE });
    }

    // `-s`/`--scope <user|project|local>`, may appear anywhere — same convention as mcp-cli.ts's
    // own flag parsing.
    function extractScope(args: string[]): { positionals: string[]; scopeRaw?: string } {
      const positionals: string[] = [];
      let scopeRaw: string | undefined;
      for (let i = 0; i < args.length; i++) {
        const tok = args[i]!;
        if (tok === "-s" || tok === "--scope") { scopeRaw = args[++i]; continue; }
        positionals.push(tok);
      }
      return { positionals, scopeRaw };
    }

    if (sub === "marketplace") {
      const mktSub = process.argv[base + 1];
      const mktRest = process.argv.slice(base + 2);
      const door = await openPluginDaemonDoor();
      const deps = { cwd: process.cwd(), mossHome: home, door };
      if (mktSub === "add") {
        const source = mktRest[0];
        if (!source) { console.error("usage: moss plugin claude marketplace add <source>"); process.exit(1); }
        const outcome = await runPluginMarketplaceAddRoute(deps, source);
        console.log(renderPluginMarketplaceAddOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      if (mktSub === "remove") {
        const name = mktRest[0];
        if (!name) { console.error("usage: moss plugin claude marketplace remove <name>"); process.exit(1); }
        const outcome = await runPluginMarketplaceRemoveRoute(deps, name);
        console.log(renderPluginMarketplaceRemoveOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      if (mktSub === "list" || mktSub === undefined) {
        const outcome = await runPluginMarketplaceListRoute(deps);
        console.log(renderPluginMarketplaceListOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      if (mktSub === "update") {
        const outcome = await runPluginMarketplaceUpdateRoute(deps, mktRest[0]);
        console.log(renderPluginMarketplaceUpdateOutcome(outcome));
        door?.close();
        process.exit(outcome.ok ? 0 : 1);
      }
      console.error("usage: moss plugin claude marketplace add <source> | remove <name> | list | update [name]");
      door?.close();
      process.exit(1);
    }

    if (sub === "list") {
      const door = await openPluginDaemonDoor();
      const outcome = await runPluginListRoute({ cwd: process.cwd(), mossHome: home, door }, process.cwd());
      console.log(renderPluginListOutcome(outcome));
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    if (sub === "install") {
      const { positionals, scopeRaw } = extractScope(rest);
      const specOrPath = positionals[0];
      if (!specOrPath) { console.error("usage: moss plugin claude install <plugin>[@<marketplace>] [--scope user|project|local]"); process.exit(1); }
      const door = await openPluginDaemonDoor();
      const outcome = await runPluginInstallRoute({ cwd: process.cwd(), mossHome: home, door }, specOrPath, scopeRaw, process.cwd());
      console.log(renderPluginInstallOutcome(outcome));
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    if (sub === "uninstall" || sub === "remove") {
      const { positionals, scopeRaw } = extractScope(rest);
      const spec = positionals[0];
      if (!spec) { console.error(`usage: moss plugin claude ${sub} <plugin>[@<marketplace>] [--scope user|project|local]`); process.exit(1); }
      const door = await openPluginDaemonDoor();
      const outcome = await runPluginUninstallRoute({ cwd: process.cwd(), mossHome: home, door }, spec, scopeRaw, process.cwd());
      console.log(renderPluginUninstallOutcome(outcome));
      // Phase 4b Task 2 (kept): best-effort revoke of the plugin's daemon-side token — a Tier-2
      // platform plugin's own, harmless no-op for a Tier-1/legacy one (the daemon just deletes a
      // row that never existed). A down daemon is tolerated, never blocks the uninstall.
      if (outcome.ok) {
        for (const id of pluginTokenIdsFor(outcome.spec)) {
          const revoked = await revokePluginTokenBestEffort((i) => revokePluginTokenViaDaemon(i), id);
          if (!revoked.ok) { console.log(`${DIM}${revoked.note}${RESET}`); break; }
        }
      }
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    if (sub === "enable" || sub === "disable") {
      const { positionals, scopeRaw } = extractScope(rest);
      const spec = positionals[0];
      if (!spec) { console.error(`usage: moss plugin claude ${sub} <plugin>[@<marketplace>] [--scope user|project|local]`); process.exit(1); }
      const door = await openPluginDaemonDoor();
      const outcome = await runPluginSetEnabledRoute({ cwd: process.cwd(), mossHome: home, door }, spec, scopeRaw, sub === "enable", process.cwd());
      console.log(renderPluginSetEnabledOutcome(outcome));
      if (sub === "disable" && outcome.ok) {
        for (const id of pluginTokenIdsFor(outcome.spec)) {
          const revoked = await revokePluginTokenBestEffort((i) => revokePluginTokenViaDaemon(i), id);
          if (!revoked.ok) { console.log(`${DIM}${revoked.note}${RESET}`); break; }
        }
      }
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    if (sub === "update") {
      const spec = rest[0];
      if (!spec) { console.error("usage: moss plugin claude update <plugin>[@<marketplace>]"); process.exit(1); }
      const door = await openPluginDaemonDoor();
      const outcome = await runPluginUpdateRoute({ cwd: process.cwd(), mossHome: home, door }, spec);
      console.log(renderPluginUpdateOutcome(outcome));
      door?.close();
      process.exit(outcome.ok ? 0 : 1);
    }

    if (sub === "restart") {
      const name = process.argv[4];
      if (!name) { console.error("usage: moss plugin claude restart <plugin>[@<marketplace>]"); process.exit(1); }
      const c = await connect(`cli-plugin-restart-${name}`);
      try {
        await c.restartPlugin(name);
      } catch (err) {
        console.error((err as Error).message);
        c.close();
        process.exit(1);
      }
      console.log(`${AQUA}${name} restart requested${RESET}`);
      c.close();
      process.exit(0);
    }

    console.error("usage: moss plugin claude list | install <plugin>[@<marketplace>] [-s user|project|local] | uninstall <plugin>[@<marketplace>] [-s ...] | enable <plugin>[@<marketplace>] [-s ...] | disable <plugin>[@<marketplace>] [-s ...] | update <plugin>[@<marketplace>] | marketplace add|remove|list|update | restart <name>");
    process.exit(1);
  }
  case "bg": {
    const bgSub = process.argv[3];
    const bgSessionId = process.argv[4];
    const bgTaskId = process.argv[5];
    if (!bgSessionId || (bgSub !== "list" && !bgTaskId)) {
      console.error("usage: moss bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>");
      process.exit(1);
    }
    const c = await connect("cli-bg");
    if (bgSub === "list") {
      const result = await runBgListRoute(c, bgSessionId);
      if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
      for (const t of result.tasks) console.log(`${AQUA}${t.taskId}${RESET} ${DIM}${t.status} · ${t.command.slice(0, 80)}${RESET}`);
      if (result.tasks.length === 0) console.log(`${DIM}(no bg tasks)${RESET}`);
    } else if (bgSub === "peek") {
      const result = await runBgPeekRoute(c, bgSessionId, bgTaskId!);
      if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
      console.log(`${AQUA}${result.status}${RESET} ${DIM}exit=${result.exitCode ?? "-"}${RESET}`);
      if (result.chunk) process.stdout.write(result.chunk);
    } else if (bgSub === "kill") {
      const result = await runBgKillRoute(c, bgSessionId, bgTaskId!);
      if (!result.ok) { console.error(result.message); c.close(); process.exit(1); }
      console.log(`${AQUA}killed ${bgTaskId}${RESET}`);
    } else {
      console.error("usage: moss bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>");
      c.close();
      process.exit(1);
    }
    c.close();
    break;
  }
  case "routines": {
    // usage: moss routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt…>
    //        | routines delete <id> | routines enable <id> | routines disable <id>
    // Argument validation happens BEFORE connecting (mirrors `bg`'s fail-fast usage check just
    // above) — a bad invocation never opens a daemon socket at all.
    const routinesUsage = 'usage: moss routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt…> | routines delete <id> | routines enable <id> | routines disable <id>';
    const createUsage = 'usage: moss routines create "<spec>" [--policy auto|plan] -- <prompt…>';
    const routinesSub = process.argv[3];

    if (routinesSub === "create") {
      const spec = process.argv[4];
      const tail = process.argv.slice(5);
      const dashIdx = tail.indexOf("--");
      if (!spec || dashIdx === -1) { console.error(createUsage); process.exit(1); }
      const flags = tail.slice(0, dashIdx);
      const prompt = tail.slice(dashIdx + 1).join(" ").trim();
      let policy: "auto" | "plan" | undefined;
      const policyIdx = flags.indexOf("--policy");
      if (policyIdx !== -1) {
        const val = flags[policyIdx + 1];
        if (val !== "auto" && val !== "plan") { console.error(createUsage); process.exit(1); }
        policy = val;
      }
      if (!prompt) { console.error(createUsage); process.exit(1); }
      const c = await connect("cli-routines");
      try {
        const { routine } = await c.routinesCreate({ spec, prompt, ...(policy ? { policy } : {}) });
        console.log(`${AQUA}created ${routine.id}${RESET} ${DIM}${formatRoutineDetail(routine)}${RESET}`);
      } catch (err) {
        console.error((err as Error).message);
        c.close();
        process.exit(1);
      }
      c.close();
      break;
    }

    if (routinesSub === "delete") {
      const id = process.argv[4];
      if (!id) { console.error("usage: moss routines delete <id>"); process.exit(1); }
      const c = await connect("cli-routines");
      const { removed } = await c.routinesDelete(id);
      if (!removed) {
        console.error(`no routine found with id ${id}`);
        c.close();
        process.exit(1);
      }
      console.log(`${AQUA}deleted ${id}${RESET}`);
      c.close();
      break;
    }

    if (routinesSub === "enable" || routinesSub === "disable") {
      const id = process.argv[4];
      if (!id) { console.error(`usage: moss routines ${routinesSub} <id>`); process.exit(1); }
      const c = await connect("cli-routines");
      try {
        const { routine } = await c.routinesUpdate({ id, patch: { enabled: routinesSub === "enable" } });
        console.log(`${AQUA}${routinesSub}d ${routine.id}${RESET} ${DIM}${formatRoutineDetail(routine)}${RESET}`);
      } catch (err) {
        console.error((err as Error).message);
        c.close();
        process.exit(1);
      }
      c.close();
      break;
    }

    if (routinesSub === undefined || routinesSub === "list") {
      const c = await connect("cli-routines");
      const { routines } = await c.routinesList();
      if (routines.length === 0) console.log(`${DIM}(no routines)${RESET}`);
      for (const r of routines) console.log(`${AQUA}${r.id}${RESET} ${DIM}${formatRoutineDetail(r)}${RESET}`);
      c.close();
      break;
    }

    console.error(routinesUsage);
    process.exit(1);
  }
  case "account":
  case "session": {
    // The deletion lane: `moss account delete`, `moss session delete <id>` (delete-cli.ts), the person's own terminal.
    process.exit(await runPersonDelete(argv));
    break;
  }
  case "bot": {
    if (process.argv[3] === "delete") process.exit(await runPersonDelete(argv));
    // usage: moss bot avatar <bot> <folder|zip|file>: the user's own model, copied into the user's folder. What a model
    // may be is the installed renderers' (`bot.avatarFormats`), said after the usage line when the daemon answers.
    const botUsage = "usage: moss bot avatar <bot id> <a folder, a .zip or a model file of a format an installed renderer draws>";
    const botId = process.argv[4];
    const from = process.argv[5];
    if (process.argv[3] !== "avatar" || !botId || !from) {
      console.error(botUsage);
      // What the installed renderers take, when a daemon answers (never started for a usage line).
      const c = (await endpointPresent(socketPath()))
        ? await getToken().then((token) => MossClient.connect({ socketPath: socketPath(), token, clientName: "cli-bot", onEvent: () => {} })).catch(() => undefined)
        : undefined;
      const r = await c?.request("bot.avatarFormats", {}).catch(() => undefined) as { formats: { name: string; accepts: string[]; files: string[]; entries: string[] }[] } | undefined;
      c?.close();
      for (const f of r?.formats ?? []) {
        const ways = [...(f.accepts.some((a) => a !== "file") ? [`a ${f.accepts.filter((a) => a !== "file").join(" or ")} holding a ${f.entries.join(" or ")}`] : []), ...(f.files.length > 0 ? [`a ${f.files.join(" or ")} file`] : [])];
        console.error(`  ${f.name}: ${ways.join(", or ")}`);
      }
      process.exit(1);
    }
    const c = await connect("cli-bot");
    try {
      const r = await c.request("bot.importAvatar", { id: botId, path: resolve(from) }) as { format: string; name?: string; files: number; bytes: number };
      console.log(`${AQUA}${botId} now draws your ${r.name ?? r.format} model${RESET} ${DIM}(${r.files} files, ${(r.bytes / 1048576).toFixed(1)} MiB, copied into your MOSS folder)${RESET}`);
    } catch (err) {
      console.error((err as Error).message);
      c.close();
      process.exit(1);
    }
    c.close();
    break;
  }
  case "memory": {
    // usage: moss memory [list] [--project] | show <name> [--project] | rm <name> [--project]
    // Argument validation (parseMemoryArgs) happens BEFORE connecting — mirrors `routines`' own
    // fail-fast usage check just above: a bad invocation never opens a daemon socket.
    const route = parseMemoryArgs(process.argv.slice(3), process.cwd());
    if (route.kind === "usage") { console.error(MEMORY_USAGE); process.exit(1); }

    const c = await connect("cli-memory");
    try {
      const result = await runMemoryRoute(c, route);
      if (result.kind === "list") {
        if (result.facts.length === 0) console.log(`${DIM}(no memory facts)${RESET}`);
        for (const f of result.facts) console.log(`${AQUA}${f.name}${RESET} ${DIM}${formatFactDetail(f)}${RESET}`);
      } else if (result.kind === "show") {
        console.log(`${AQUA}${result.fact.name}${RESET} ${DIM}${formatFactDetail(result.fact)}${RESET}`);
        console.log(result.fact.body);
      } else {
        console.log(`${AQUA}${formatDeleted(result.name, result.scope)}${RESET}`);
      }
    } catch (err) {
      console.error((err as Error).message);
      c.close();
      process.exit(1);
    }
    c.close();
    break;
  }
  case "workspace":
  case "project": {
    if (cmdKey === "workspace" && process.argv[3] === "session") {
      // Session door D4b: a Cowork conversation through session.create/session.list on the local harness connection.
      let sessionRoute: CoworkSessionCliRoute;
      try { sessionRoute = parseCoworkSessionArgs(process.argv.slice(3)); }
      catch (error) { console.error(coworkErrorMessage(error)); console.error(COWORK_CLI_USAGE); process.exit(1); }
      let client: MossClient | undefined;
      try {
        client = await connect(`cli-${cmdKey}`);
        for (const line of await runCoworkSessionRoute(client, sessionRoute)) console.log(line);
      } catch (error) { console.error(coworkErrorMessage(error)); process.exitCode = 1; }
      finally { client?.close(); }
      break;
    }
    let route: CoworkCliRoute | { help: true };
    try { route = await resolveCoworkArgs(cmdKey, process.argv.slice(3)); }
    catch (error) { console.error(coworkErrorMessage(error)); console.error(COWORK_CLI_USAGE); process.exit(1); }
    if ("help" in route) { console.log(COWORK_CLI_USAGE); break; }
    // Use the existing local harness connection. Input resolution/help never opens a socket, and no
    // picker, grant resolution, provisioning or execution fallback is performed by the CLI.
    let client: MossClient | undefined;
    try {
      client = await connect(`cli-${cmdKey}`);
      const result = await runCoworkRoute(client, route);
      for (const line of formatCoworkResult(route, result)) console.log(line);
    } catch (error) { console.error(coworkErrorMessage(error)); process.exitCode = 1; }
    finally { client?.close(); }
    break;
  }
  case "watch": {
    const sessionId = process.argv[3];
    if (!sessionId) { console.error("usage: moss watch <sessionId>"); process.exit(1); }
    const c = await connect("cli-watch", (e) => {
      // A ComputerV2 wake message's text is the MODEL's (its own note among it): never printed — a note instead.
      if (e.type === "user_message" && e.clientName === COMPUTER_WAKE_CLIENT_NAME) console.log(`${DIM}↻ [${e.clientName}] a wake trigger ended — MOSS continues${RESET}`);
      else if (e.type === "user_message") console.log(`${AQUA}❯${RESET} [${e.clientName}] ${e.text}`);
      else console.log(`${DIM}· ${e.type}${"clientName" in e ? ` (${e.clientName})` : ""}${RESET}`);
    });
    // Plan-immunity Task 2: CLIENT-side mode gate, same reasoning as `case "send"` above (product-
    // surface rule, not a security boundary — session-mode.ts's file doc).
    const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; mode?: string }> };
    const check = checkCodeSession(sessions, sessionId);
    if (!check.ok) { console.error(check.message); c.close(); process.exit(1); }
    await c.attach(sessionId, 0);
    console.log(`${DIM}watching ${sessionId} — ctrl-c to stop${RESET}`);
    await new Promise(() => {}); // run until interrupted
    break; // unreachable, but keeps the switch uniform
  }
  // C-M1: the old LaunchAgent installer is retired; these spellings forward to `moss autostart`.
  case "daemon install": {
    await runAutostartCommand("enable");
    break;
  }
  case "daemon uninstall": {
    await runAutostartCommand("disable");
    break;
  }
  case "daemon status": {
    await runAutostartCommand("status");
    break;
  }
  case "daemon start": {
    await runDaemonStart();
    break;
  }
  case "daemon stop": {
    // An upgrade's first step (lane M): `autostart stop` under the daemon's own name. The running daemon stops
    // cleanly (pair.quit, else SIGTERM to its binary, else the OS's stop) and this waits until its endpoint is
    // gone; login start is left as it is. Exit 0 when it stopped or none was running, 1 when it is still running.
    await runAutostartCommand("stop");
    break;
  }
  case "daemon check-server": {
    // Before a client sends its token: is this home's endpoint served by this user's daemon (and,
    // with --image, by that binary)? The app runs it before its hello (E-M1's review). Exit 0 when ok.
    const rest = process.argv.slice(4);
    const at = rest.indexOf("--image");
    const image = at >= 0 ? rest[at + 1] : undefined;
    if (!image) { console.error("usage: moss-core daemon check-server --image <the daemon's binary> [--json]"); process.exitCode = 2; break; }
    const r = await checkDaemonServer(socketPath(), { image });
    console.log(rest.includes("--json") ? JSON.stringify(r) : r.ok ? "ok" : `not ok: ${r.reason}`);
    process.exitCode = r.ok ? 0 : 1;
    break;
  }
  case "login": {
    const { KeychainSecretStore, CodexAuthStore, runLoginFlow, CODEX, writeOpenAiApiKey, EXA_API_KEY_SECRET, OPENAI_API_KEY_SECRET: OPENAI_API_KEY_SECRET_LOGIN, profileDisplayName } = await import("@waifucave/moss-core");
    console.log(`${AQUA}${profileDisplayName()} login${RESET}`);
    const secrets = new KeychainSecretStore();
    // Winter Phase 10a (O7, P10a-6): the Anthropic Console login door. Per the design amendment
    // (M2, the code-paste protocol) this is NOT an RPC — the daemon may not even be running, and
    // the interaction is inherently interactive (the SDK's own login streams progress lines this
    // process prints, and blocks on a pasted code this process's own stdin supplies via
    // `handle.submitCode`). "Attached to the terminal" here means this JS-level relay, never a raw
    // OS-level stdio inheritance of a spawned child — the actual spawn/redaction is the SDK's,
    // reached through the SAME `createConsoleProfileBroker` thin adapter the daemon uses (never a
    // second core-side spawn).
    if (process.argv.includes("--anthropic-console")) {
      const { createConsoleProfileBroker, resolveAntExecutable } = await import("@waifucave/moss-core");
      const home = resolveMossHome();
      let settings: Settings | undefined;
      try { settings = loadSettings(join(home, "settings.json")); } catch { settings = undefined; }
      // Fix wave 3 (M-A): the `claude` executable requirement is GONE — the single login door is
      // `ant auth login --profile moss`, which never touches `claude` at all (measured: `claude
      // auth login --console` does not even write the profile file). `createConsoleProfileBroker`'s
      // own `login()` refuses typed (`ant_executable_unavailable`, after the version-gate check) if
      // `ant` itself is unresolved — no separate, earlier CLI-side check is needed or wanted.
      const broker = createConsoleProfileBroker({
        home,
        antExecutable: () => resolveAntExecutable({ setting: settings?.runtimes?.antExecutable, env: process.env, execPath: process.execPath })?.path,
        secrets,
      });
      console.log(`${AQUA}signing in to Anthropic Console${RESET} — a browser window will open; paste the code it shows below, then press enter.`);
      let handle: Awaited<ReturnType<typeof broker.login>>;
      try {
        handle = await broker.login((line) => console.log(line));
      } catch (err) {
        console.error(`could not start the console login: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
      // Fix wave (N4): read the pasted code WITHOUT ECHO — the SAME `readSecret` helper every
      // other key-entry door in this file already uses (--anthropic-key et al.), instead of
      // `createInterface({terminal:false})`, which left the pasted one-time code visible in the
      // clear on the screen for however long it stays valid. `readSecret` masks each character
      // with "*", matching the UX of every other secret entry in this CLI.
      //
      // A FLOATING promise (never awaited before `await handle.done` below) — same shape as the
      // `rl.on("line", ...)` listener it replaces: a real login only completes once the code is
      // submitted, so this read and `handle.done` must run CONCURRENTLY, and Node's event loop
      // drives both independently of which one this function happens to be "at" in source order.
      // `submitted` guards the same double-fire class the old comment named (a stray extra
      // resolution can never call `submitCode` twice — the SDK's own child has already
      // consumed/closed on the first submission by then). A login that ends BEFORE any code is
      // ever pasted (an early SDK-side failure) calls `process.exit(1)` below immediately, so a
      // still-pending `readSecret()` never gets the chance to hang the CLI waiting on stdin.
      let submitted = false;
      void (async () => {
        const code = (await readSecret("Paste code here: ")).trim();
        if (submitted) return;
        submitted = true;
        void handle.submitCode(code);
      })();
      const result: Awaited<typeof handle.done> = await handle.done;
      if (result.ok) {
        console.log(`${AQUA}signed in${RESET} — profile "${result.profile}"`);
        const refreshed = await broker.refreshBearer().catch((err) => ({ ok: false as const, reason: err instanceof Error ? err.name : "unknown" }));
        if (!refreshed.ok) {
          // Fix wave (F2): this login ran in a SEPARATE, short-lived process from any daemon
          // (this door's own header, above) — a daemon watches the profile file and reacts on its
          // own (see ConsoleProfileBroker.startWatcher), but only if one is actually running.
          console.error(`warning: could not refresh the native-provider bearer token yet (${refreshed.reason}) — a running daemon will notice this profile and retry automatically; otherwise this refreshes the next time a daemon with this profile starts`);
        }
        // WS-23 live-gate fix: the bearer is the `console` provider's credential now, and MOSS's own
        // jobs may run on it — this write never went through the daemon, so its internal-jobs view is
        // told the same way `moss login` (ChatGPT) tells it (`notifyDaemonOfOutOfBandCredentialChange`).
        await notifyDaemonOfOutOfBandCredentialChange(openCredentialDaemonDoor);
      } else {
        console.error(`sign-in failed: ${result.reason}`);
        process.exit(1);
      }
      break;
    }
    // P8c-10: the Anthropic API key — same shape as --api-key below (prefix check, the
    // invisible-char guard, Keychain-only), keyed under the anthropic row's own name.
    if (process.argv.includes("--anthropic-key")) {
      const key = (await readSecret("Paste your Anthropic API key: ")).trim();
      if (!key.startsWith("sk-ant-")) { console.error("that does not look like an Anthropic API key"); process.exit(1); }
      const invisibleWarning = invisibleKeyCharWarning(key);
      if (invisibleWarning) { console.error(invisibleWarning); process.exit(1); }
      // WS-19 (fix round 4): the SAME slot `credential.set anthropic` writes, so it takes the same
      // door — through the daemon when one is listening, so a session already running on an
      // `anthropic/*` model is re-armed rather than left holding a stale (or absent) key.
      const wrote = await writeCredentialThroughDaemonOrLocally({ kind: "set", providerId: "anthropic", apiKey: key }, secrets, openCredentialDaemonDoor);
      if (!wrote.ok) { console.error(wrote.message); process.exit(1); }
      console.log(`${AQUA}Anthropic API key stored in Keychain${RESET} — anthropic/* models are ready to use; ${credentialEffectNote(wrote.via)}`);
      break;
    }
    if (process.argv.includes("--api-key")) {
      const key = (await readSecret("Paste your OpenAI API key: ")).trim();
      if (!key.startsWith("sk-")) { console.error("that does not look like an API key"); process.exit(1); }
      // Fold-in (chat-mode Slice B1 final re-review, same class as FIX 1 above, worse sink): this
      // is the ONE key-entry path that predates invisibleKeyCharWarning and therefore lacked it —
      // --web-search-key and --exa-key below already reject before ever reaching a fetch header.
      // This is prevention at the input boundary only: OpenAICompatibleProvider's OWN error-handling
      // sink for an invalid header (confirmed live: `Header '14' has invalid value: 'Bearer
      // ...'`) is untouched here and remains a follow-up — that message flows through
      // engine.ts into an `agent_error` SessionEvent PERSISTED to the session JSONL, and can become
      // a parent-model-visible tool_result via a dispatched child's errorMessage. Catching a bad key
      // at `moss login` time is strictly better than fixing it after the fact, but does not make
      // the provider sink itself safe against a key that reaches it some other way.
      const invisibleWarning = invisibleKeyCharWarning(key);
      if (invisibleWarning) { console.error(invisibleWarning); process.exit(1); }
      // WS-19 (fix round 4): `openai:default` is the slot `credential.set openai` writes, so this
      // goes through the daemon when one is listening. The legacy raw record is blanked here either
      // way — `writeOpenAiApiKey`'s own rotation rule, which the RPC knows nothing about.
      const wroteOpenAi = await writeCredentialThroughDaemonOrLocally({ kind: "set", providerId: "openai", apiKey: key }, secrets, openCredentialDaemonDoor);
      if (!wroteOpenAi.ok) { console.error(wroteOpenAi.message); process.exit(1); }
      if (wroteOpenAi.via === "daemon") await secrets.set(OPENAI_API_KEY_SECRET_LOGIN, "");
      else await writeOpenAiApiKey(secrets, key);   // in-process: the one call that does both halves
      console.log(`${AQUA}API key stored in Keychain${RESET} — set provider type in ~/.moss/settings.json (openai-compatible); ${credentialEffectNote(wroteOpenAi.via)}`);
      break;
    }
    // DEPRECATED (2026-09-18, the web-tools ruling): the Brave-backed `web_search` retired, so there is
    // nothing left to store a Brave key FOR. The flag stays and says so rather than being removed —
    // an unknown flag would fall through to this command's usage text, which tells a user nothing about
    // why the thing they did last month stopped working. It never prompts (a masked prompt for a value
    // that would be dead on arrival is worse than a refusal), never writes, and never exits non-zero:
    // one line, and it names the door out for a key already stored.
    if (process.argv.includes("--web-search-key")) {
      console.log(
        `${AQUA}--web-search-key is retired${RESET} — MOSS's Brave-backed web_search is gone; the ` +
        `runtime's own WebSearch and the Exa-backed Search have replaced it. Nothing needs a Brave key ` +
        `any more.\n  A key you stored earlier can be removed with: moss credentials remove web-search\n` +
        `  Search's own key (Exa) is set with: moss login --exa-key`,
      );
      break;
    }
    // B1-T5: Search's Exa API key — the one web-tool key MOSS still uses (`Search`, Exa ANSWER mode),
    // and the same item a MOSS child resolves for its own `WebSearch` through
    // `Options.web.search.authRef`.
    if (process.argv.includes("--exa-key")) {
      const key = (await readSecret("Paste your Exa API key: ")).trim();
      if (!key) { console.error("that does not look like an API key"); process.exit(1); }
      // Branch review FIX 1 (defense in depth): reject before it ever reaches a fetch header.
      const invisibleWarning = invisibleKeyCharWarning(key);
      if (invisibleWarning) { console.error(invisibleWarning); process.exit(1); }
      // 2026-09-18 (agent SDK 0.0.17): THIS KEY IS NOW BAKED INTO A SPAWN, so it takes the same door
      // the provider keys take — through the daemon when one is listening. It used to be written
      // in-process on purpose, because the daemon's own Search/ReadPage read it per call and no live
      // child's `Options` mentioned it. Both halves of that changed: the child's
      // `Options.web.search.authRef` NAMES it, and whether it exists decides chat's and dispatch's
      // tool surface (`Search` when a key can work, `WebSearch` when it cannot). An in-process write
      // would leave every live session on the old answer until the idle reap.
      const wroteExa = await writeCredentialThroughDaemonOrLocally({ kind: "set", providerId: "exa", apiKey: key }, secrets, openCredentialDaemonDoor);
      if (!wroteExa.ok) { console.error(wroteExa.message); process.exit(1); }
      console.log(`${AQUA}Exa API key stored in Keychain${RESET} — Search is ready to use in Chat; ${credentialEffectNote(wroteExa.via)}`);
      break;
    }
    const tokens = await runLoginFlow({
      clientId: CODEX.clientId,
      authorizeUrl: CODEX.authorizeUrl,
      tokenUrl: CODEX.tokenUrl,
      callbackPort: CODEX.callbackPort,
      scope: CODEX.scope,
      openBrowser: async (url) => { await printAndOpenUrl(url); },
    });
    await new CodexAuthStore(secrets).save(tokens);
    // B-1: this write never went through the daemon (see `notifyDaemonOfOutOfBandCredentialChange`),
    // so a running daemon's internal-jobs view has to be told or titles/the reviewer/the dreamer/the
    // cleaner stay inert until a restart.
    const toldDaemon = await notifyDaemonOfOutOfBandCredentialChange(openCredentialDaemonDoor);
    console.log(`${AQUA}◍ signed in with ChatGPT${RESET} ${DIM}(account ${tokens.accountId ?? "unknown"})${RESET} — ${credentialEffectNote(toldDaemon ? "daemon" : "in-process")}`);
    break;
  }
  // -----------------------------------------------------------------------------------------
  // WS-19 (W19-11) — `moss credentials [list] | set <providerId> | remove <providerId>`.
  //
  // IN-PROCESS, like `login`/`logout`/`doctor` and for the same reason: the daemon may not be
  // running, and a credential door whose first move is to reach the daemon is useless in exactly
  // the state a user reaches for it. It calls the SAME library functions the daemon's own
  // `credential.*` RPC handlers call (`@waifucave/moss-core`'s `credentialRows`/
  // `setCredential`/`removeCredential`) — never a second implementation, so a rule added on one
  // door is on all three.
  //
  // THE VALUE IS ONLY EVER READ FROM A MASKED TTY PROMPT (`readSecret`). Never a flag value, never
  // a stdin pipe, never an env var — a key on a command line lands in the shell history and in
  // `ps` output, and the existing `login --api-key` doors have always refused to accept one that
  // way. `credentials set` keeps that rule exactly.
  // -----------------------------------------------------------------------------------------
  case "credentials": {
    const secrets = new KeychainSecretStore();
    const providerId = process.argv[4];
    const r = await runCredentialsRoute(
      secrets, resolveMossHome(), sub, providerId,
      // The masked raw-mode prompt — the ONLY door a value comes in through.
      async () => (await readSecret(`Paste the API key for ${providerId}: `)).trim(),
      openCredentialDaemonDoor,
    );
    if (!r.ok) {
      console.error(r.message);
      // The typed reason and, when the row has a different way in, the door that DOES work.
      if (r.code) console.error(`${DIM}(${r.code}${r.door ? `, door: ${r.door}` : ""})${RESET}`);
      process.exit(1);
    }
    if (r.kind === "list") {
      // The long tail of untouched catalog rows is SUMMARISED, not printed: ~150 lines of "absent"
      // is not a report, it is noise. What a user needs is what they have and what to type next.
      const present = r.rows.filter((row) => row.present);
      const width = Math.max(0, ...present.map((row) => row.providerId.length));
      console.log(`${AQUA}credentials${RESET} ${DIM}(${present.length} of ${r.rows.length} slots hold material)${RESET}`);
      for (const row of present) {
        console.log(`  ${row.providerId.padEnd(width)} ${AQUA}present${RESET} ${DIM}${row.kind ?? "?"} via ${row.door}${row.risk === "review-required" ? " [review-required]" : ""}${RESET}`);
      }
      if (present.length === 0) console.log(`  ${DIM}none stored${RESET}`);
      console.log(`${DIM}  ${r.rows.length - present.length} more slot(s) are empty — \`moss credentials set <providerId>\` for any catalog provider.${RESET}`);
      break;
    }
    if (r.kind === "set") {
      console.log(`${AQUA}stored in Keychain${RESET} ${DIM}(${r.providerId})${RESET} — ${credentialEffectNote(r.via)}`);
      break;
    }
    if (!r.removed) { console.log(`${DIM}nothing was stored for ${r.providerId}${RESET}`); break; }
    console.log(`${AQUA}removed${RESET} ${DIM}(${r.providerId})${RESET} — ${credentialEffectNote(r.via)}`);
    break;
  }
  case "logout": {
    const { KeychainSecretStore, CODEX_SECRET_NAMES, CREDENTIAL_MATERIAL_NAMES, clearCredentialMaterial, ANTHROPIC_CREDENTIAL_SECRET_NAME, OPENAI_API_KEY_SECRET } = await import("@waifucave/moss-core");
    const secrets = new KeychainSecretStore();
    // Winter Phase 10a (O7, P10a-6; fix wave 3 M-A corrected the door): `--anthropic-console` runs
    // the SDK's own `ant auth logout --profile moss` (via the SAME broker adapter the daemon and
    // `moss login --anthropic-console` use) and then clears the bearer material — distinct from
    // `--anthropic` below, which only ever clears an api-key material and never touches the console
    // profile. The `claude` binary's own `auth logout` is never used for this door.
    if (process.argv.includes("--anthropic-console")) {
      const { createConsoleProfileBroker, resolveAntExecutable } = await import("@waifucave/moss-core");
      const home = resolveMossHome();
      let settings: Settings | undefined;
      try { settings = loadSettings(join(home, "settings.json")); } catch { settings = undefined; }
      // Fix wave 3 (M-A): same ladder as the login door above, `claude` requirement dropped —
      // `createConsoleProfileBroker`'s own `logout()` refuses typed if `ant` is unresolved.
      const broker = createConsoleProfileBroker({
        home,
        antExecutable: () => resolveAntExecutable({ setting: settings?.runtimes?.antExecutable, env: process.env, execPath: process.execPath })?.path,
        secrets,
      });
      try {
        await broker.logout();
        // WS-23 live-gate fix: the logout direction of the same poke as the login door above.
        await notifyDaemonOfOutOfBandCredentialChange(openCredentialDaemonDoor);
        console.log("anthropic console profile signed out");
      } catch (err) {
        console.error(`sign-out failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
      break;
    }
    // P8c-10: `--anthropic` clears ONLY the Anthropic API key — Codex sign-out (the bare command,
    // unchanged) must not touch it, and this flag must not touch Codex's.
    if (process.argv.includes("--anthropic")) {
      // WS-19 (fix round 4): the same slot `credential.remove anthropic` clears, so the same door —
      // a live child whose provider is anthropic must be replaced.
      const cleared = await writeCredentialThroughDaemonOrLocally({ kind: "remove", providerId: "anthropic" }, secrets, openCredentialDaemonDoor);
      if (!cleared.ok) { console.error(cleared.message); process.exit(1); }
      console.log(`anthropic API key cleared — ${credentialEffectNote(cleared.via)}`);
      break;
    }
    // WS-19 (W19-11): `--openai` — the flag that was missing. `moss login --api-key` has stored
    // an OpenAI key since Phase 1 and there was no way to clear it short of `moss credentials
    // remove openai` (which this file also now offers) or editing the Keychain by hand. Clears the
    // material record AND the legacy raw record, the same pair the bare Codex sign-out below clears
    // for its own provider.
    if (process.argv.includes("--openai")) {
      const r = await runLogoutOpenAiRoute(secrets, OPENAI_API_KEY_SECRET, openCredentialDaemonDoor);
      if (!r.ok) { console.error(r.message); process.exit(1); }
      console.log(r.removed ? `openai API key cleared — ${credentialEffectNote(r.via)}` : "no openai API key was stored");
      break;
    }
    // Phase 1a simplification: SecretStore gains delete() in 1b — empty value de-authorizes everywhere today.
    // WS-19 (W19-2) delivered that delete; these five legacy raw records are now removed outright
    // rather than blanked, and a blank left by an older build still reads as absent everywhere.
    for (const name of Object.values(CODEX_SECRET_NAMES)) {
      await secrets.delete(name);
    }
    // Hotfix (credential material, P8b): the material record is what the spawned MOSS child
    // actually reads — blanking only the legacy five would leave a signed-out install still
    // holding a live codex-oauth:default record the child happily authenticates with.
    await clearCredentialMaterial(secrets, CREDENTIAL_MATERIAL_NAMES.codexOauth);
    // B-1, the logout direction — without this a running daemon keeps believing codex is signed in and
    // every internal job fails as `credential-rejected` rather than going quietly inert.
    const toldDaemonOnLogout = await notifyDaemonOfOutOfBandCredentialChange(openCredentialDaemonDoor);
    console.log(`signed out — ${credentialEffectNote(toldDaemonOnLogout ? "daemon" : "in-process")}`);
    break;
  }
  case "provider": {
    const { loadSettings, resolveMossHome } = await import("@waifucave/moss-core");
    const s = loadSettings(join(resolveMossHome(), "settings.json"));
    // WS-20: no `.type` read — the provider is the tag's own providerId; a not-yet-migrated
    // settings.json (a bare model, pre-L3.3) prints the raw value rather than reaching for the
    // field this command is retiring.
    const providerId = providerIdOf((s.provider?.model ?? "")) ?? "(unqualified)";
    console.log(`${AQUA}${providerId}${RESET} ${DIM}model ${modelIdOf((s.provider?.model ?? ""))}${RESET}`);
    break;
  }
  case "model": {
    // Direct settings.json read/write (no daemon RPC needed) — mirrors `provider` above and
    // `plugin enable/disable`'s direct-write pattern. The whole point of this command (spec:
    // "changing models must NOT require a daemon restart") is that a running daemon picks the
    // new value up on its NEXT turn via providers/manager.ts's live model resolver — no restart,
    // no RPC round-trip needed here at all.
    const { loadSettings, saveSettings, resolveMossHome, setProviderModel, setReasoningEffort, setAdvisorModel, parseModelTag } = await import("@waifucave/moss-core");
    const settingsPath = join(resolveMossHome(), "settings.json");
    const settings = loadSettings(settingsPath);
    const action = parseModelArgs(process.argv.slice(3));

    if (action.kind === "usageError") {
      console.error(action.message);
      process.exit(1);
    }

    if (action.kind === "show") {
      const effortSuffix = settings.provider?.reasoningEffort ? `  ${DIM}effort: ${settings.provider?.reasoningEffort}${RESET}` : "";
      // Review fix (Nit 1): the modelId, the provider trailing as a hint — never the raw tag.
      console.log(`${AQUA}${modelDisplayWithHint((settings.provider?.model ?? ""))}${RESET}${effortSuffix}`);
      // WS-20: the full grouped-by-provider catalogue needs the daemon's `sync.config` (the live
      // model list — this command has no static per-provider allowlist to fall back on anymore,
      // see model-cli.ts's `validateModelTag`). Try the socket; on any failure (no daemon, no
      // token, a stale socket) fall back to the stored tag alone — the historical no-daemon
      // posture this command has always had.
      try {
        const { METHODS, SyncConfigModel } = await import("@waifucave/moss-protocol");
        const door = await openCredentialDaemonDoor();
        if (door) {
          // Review nit: try/finally — a `request` throw (a dead-mid-call daemon, a malformed
          // reply) must not skip `door.close()` and leak the connection; the outer catch below
          // still absorbs the throw itself.
          try {
            const raw = await door.request(METHODS.syncConfig, {});
            // Narrowed to just `models[]` (not the whole `SyncConfigResult`) — an older daemon
            // missing the WS-20 fields on that array parse-fails into the catch below rather than
            // this command exploding on a shape it doesn't otherwise depend on.
            const parsed = SyncConfigModel.array().safeParse((raw as { models?: unknown } | undefined)?.models);
            if (parsed.success && parsed.data.length > 0) {
              console.log(renderModelListing(parsed.data as ModelListingRow[], (settings.provider?.model ?? "")));
            }
          } finally {
            door.close();
          }
        }
      } catch { /* no live daemon (or an older one) — the bare current tag printed above is the whole answer */ }
      // Winter Phase 8d (P8d-8, Task 4.3): the D30 advisor line — "auto" is the honest label for
      // an unset override (the router applies its own per-family default, never a slug this CLI
      // invents), mirroring `moss model --advisor auto`'s own clearing spelling.
      console.log(`${DIM}advisor: ${settings.runtimes?.advisorModel ? modelDisplayWithHint(settings.runtimes.advisorModel) : "auto"}${RESET}`);
      process.exit(0);
    }

    // Winter Phase 8d (P8d-8, Task 4.3): the advisor override is its OWN standalone write —
    // never combined with a model/effort change in the same invocation (`parseModelArgs`'s own
    // doc), so it short-circuits before the model/effort branches below ever run.
    if (action.kind === "setAdvisor" || action.kind === "clearAdvisor") {
      if (action.kind === "setAdvisor") {
        const err = validateAdvisorSlug(action.slug);
        if (err) { console.error(err); process.exit(1); }
      }
      const modelArg = action.kind === "setAdvisor" ? action.slug : null;
      // Review fix (Nit 4): when the daemon is live, the write goes through `settings.
      // setAdvisorModel` (the SAME door.request pattern `moss model` (show) uses for
      // sync.config) so the tag is validated against the pinned catalog before it lands on disk —
      // never a bare `saveSettings` racing the daemon's own settings-watcher. Falls back to the
      // direct file write ONLY when there is no live daemon to ask, same no-daemon posture this
      // command has always had — and says so on stderr, since the daemon usually owns this write.
      const door = await openCredentialDaemonDoor();
      if (door) {
        // `process.exit()` terminates immediately — it never lets a pending `finally` run — so
        // `door.close()` must happen BEFORE either exit call, not rely on one after it.
        let stored: string | null = null;
        let daemonError: string | undefined;
        try {
          const { METHODS } = await import("@waifucave/moss-protocol");
          const raw = await door.request(METHODS.settingsSetAdvisorModel, { model: modelArg });
          stored = (raw as { model?: string | null } | undefined)?.model ?? null;
        } catch (err) {
          daemonError = (err as Error).message;
        } finally {
          door.close();
        }
        if (daemonError !== undefined) {
          console.error(`the daemon refused the advisor setting: ${daemonError}`);
          process.exit(1);
        }
        console.log(`${AQUA}updated${RESET} ${DIM}(advisor ${stored ? modelDisplayWithHint(stored) : "auto"}) — takes effect next turn, no daemon restart needed${RESET}`);
        process.exit(0);
      }
      console.error("no daemon connection — writing settings.json directly");
      const next = setAdvisorModel(settings, modelArg ?? undefined);
      saveSettings(settingsPath, next);
      console.log(`${AQUA}updated${RESET} ${DIM}(advisor ${next.runtimes?.advisorModel ? modelDisplayWithHint(next.runtimes.advisorModel) : "auto"}) — takes effect next turn, no daemon restart needed${RESET}`);
      process.exit(0);
    }

    let next = settings;
    if (action.kind === "setModel" || action.kind === "setModelAndEffort") {
      // Design correction (after item 4): `moss model <tag>` writes the GLOBAL
      // (settings.provider?.model ?? ""), but that no longer REFUSES a non-internal-provider tag — any
      // catalog provider may be the default model (a user whose default is Claude must be able to
      // boot). Only the shape/catalog checks (`validateModelTag`) still gate the write; a
      // non-internal provider gets an informational stderr note instead, since the daemon's
      // internal Provider (titles/review/dreaming/research) simply goes inert for one, rather than
      // the write refusing.
      const err = validateModelTag(action.slug, settings);
      if (err) { console.error(err); process.exit(1); }
      const note = internalProviderNote(action.slug);
      if (note) console.error(note);
      // `validateModelTag` just proved this is a real tag (and, unlike `parseModelTag` alone, also
      // refused the sentinel/test-double escapes) — `parseModelTag` here only brands it.
      next = setProviderModel(next, parseModelTag(action.slug));
    }
    if (action.kind === "setEffort" || action.kind === "setModelAndEffort") {
      const err = next.provider === undefined ? "there is no default model yet: pick one first (moss model <provider>/<model>)" : validateEffort(action.effort, next.provider.model);
      if (err) { console.error(err); process.exit(1); }
      next = setReasoningEffort(next, action.effort as NonNullable<NonNullable<Settings["provider"]>["reasoningEffort"]>);
    }
    saveSettings(settingsPath, next);
    const changed = [
      action.kind === "setModel" || action.kind === "setModelAndEffort" ? `model ${modelDisplayWithHint((next.provider?.model ?? ""))}` : null,
      action.kind === "setEffort" || action.kind === "setModelAndEffort" ? `effort ${next.provider?.reasoningEffort}` : null,
    ].filter(Boolean).join(", ");
    console.log(`${AQUA}updated${RESET} ${DIM}(${changed}) — takes effect next turn, no daemon restart needed${RESET}`);
    process.exit(0);
    break; // unreachable (every branch exits) — guards against silent fallthrough if exit behavior ever changes
  }
  case "output-style": {
    // Direct settings.json read/write (no daemon RPC needed) — mirrors `case "model"` above: an
    // output-style switch must not require a daemon restart (the daemon re-resolves
    // settings.outputStyle, live, on the session's next turn — same live-getter precedent as the
    // provider model).
    const { parseOutputStyleArgs } = await import("./output-style-cli");
    const { resolveMossHome, setOutputStyle, OutputStyleStore, TrustStore, sdkOutputStyle, updateSdkSettings } = await import("@waifucave/moss-core");
    const action = parseOutputStyleArgs(process.argv.slice(3));
    const home = resolveMossHome();

    if (action.action === "help") {
      console.log("Usage: moss output-style [name]\n  (no arg)  list available styles\n  <name>    set the active output style");
      break;
    }

    // WS-21: `outputStyle` lives in `sdk/settings.json` (claude `Settings`) — read and written there
    // (`sdkOutputStyle`/`updateSdkSettings`; the write refuses to clobber an unparseable file).
    const store = new OutputStyleStore({ mossHome: home, trust: new TrustStore(join(home, "trust.json")) });
    const cwd = process.cwd();
    const current = sdkOutputStyle(home) ?? "default";

    if (action.action === "list") {
      for (const s of store.list(cwd)) {
        console.log(`${s.name === current ? "*" : " "} ${s.name.padEnd(14)} ${s.description}`);
      }
      break;
    }

    // set
    if (!store.resolve(action.name, cwd)) {
      console.error(`Unknown output style: ${action.name}`);
      console.error(`Available: ${store.list(cwd).map((s) => s.name).join(", ")}`);
      process.exitCode = 1;
      break;
    }
    updateSdkSettings(home, (s) => setOutputStyle(s, action.name));
    console.log(`Output style set to: ${action.name}`);
    break;
  }
  case "workflow": {
    // CC-parity phase 3 (Workflows), Track C Task C3. `list`/`save` are file-direct (WorkflowStore,
    // C1) — mirrors `case "output-style"` just above: reading/writing `.moss/workflows/*.js`
    // never needs the daemon up, exactly like an output-style switch never needing a restart.
    // `run` is the one exception: workflows actually EXECUTE in the daemon (WorkflowRuntime,
    // core/src/workflows/runtime.ts, C2), so it goes through MossClient/connect() like every
    // other daemon-RPC case (`memory`, `routines`, …) instead of touching files directly.
    const { parseWorkflowArgs } = await import("./workflow-cli");
    const action = parseWorkflowArgs(process.argv.slice(3));

    if (action.action === "help") {
      console.log("Usage: moss workflow [list] | run <name> [json-args] | save <name> [file]\n  (no arg)     list saved workflows (+ running runs, if a daemon is already up)\n  run <name>   run a saved workflow; json-args (a JSON string) seeds its `args` binding\n  save <name>  save a workflow script from <file> (or stdin, if omitted) to ~/.moss/workflows/<name>.js");
      break;
    }

    const { WorkflowStore, TrustStore, userWorkflowsDir } = await import("@waifucave/moss-core");
    const home = resolveMossHome();
    const store = new WorkflowStore({ mossHome: home, trust: new TrustStore(join(home, "trust.json")) });
    const cwd = process.cwd();

    if (action.action === "list") {
      const saved = store.list(cwd);
      if (saved.length === 0) console.log(`${DIM}(no saved workflows)${RESET}`);
      for (const w of saved) console.log(`${AQUA}${w.name}${RESET} ${DIM}(${w.source}) — ${w.description}${RESET}`);

      // Best-effort daemon augmentation, ONLY if a daemon is ALREADY up (a direct existsSync
      // check — never connect()'s own autolaunch: unlike `run`, a plain `list` must not have the
      // side effect of spawning the app). workflow.list is session-scoped server-side
      // (WorkflowRegistry.list(sessionId) filters strictly to that session's own runs), so this
      // creates a session the same way `run` does below; wrapped in try/catch because the
      // file-direct saved list above already answered the primary ask — a down/flaked daemon must
      // never turn a successful `list` into a failed one.
      if (await endpointPresent(socketPath())) {
        try {
          const c = await connect("cli-workflow-list");
          try {
            const { sessionId } = await c.createSession("global", { cwd });
            const { running } = await c.workflowList(sessionId, cwd);
            if (running.length > 0) {
              console.log(`${DIM}running:${RESET}`);
              for (const r of running) console.log(`${AQUA}${r.runId}${RESET} ${DIM}${r.name ?? "(inline script)"} · ${r.status}${RESET}`);
            }
          } finally {
            c.close();
          }
        } catch {
          // daemon flaked between the exists-check and connect()/hello — best-effort, never fatal.
        }
      }
      break;
    }

    if (action.action === "save") {
      try {
        const source = action.file !== undefined ? readFileSync(action.file, "utf8") : await Bun.stdin.text();
        store.save(action.name, source);
      } catch (err) {
        console.error((err as Error).message);
        process.exit(1);
      }
      console.log(`${AQUA}saved${RESET} ${DIM}${action.name} → ${join(userWorkflowsDir(home), `${action.name}.js`)}${RESET}`);
      break;
    }

    // run — the only verb that needs the daemon: workflows execute there, never locally.
    let args: unknown;
    if (action.args !== undefined) {
      try {
        args = JSON.parse(action.args);
      } catch {
        console.error(`invalid JSON args: ${action.args}`);
        process.exit(1);
      }
    }
    const c = await connect("cli-workflow-run");
    try {
      const { sessionId } = await c.createSession("global", { cwd });
      const { runId } = await c.workflowRun({ sessionId, name: action.name, args });
      console.log(`${AQUA}${runId}${RESET} ${DIM}running${RESET}`);
    } catch (err) {
      // Unknown workflow name (or any other RPC failure, e.g. no WorkflowRuntime configured) comes
      // back as a rejected request (client.ts's request() rejects with the server's RpcFailure
      // message) — same "caller's try/catch prints .message and exits 1" idiom as `case "memory"`.
      console.error((err as Error).message);
      c.close();
      process.exit(1);
    }
    c.close();
    break;
  }
  case "init": {
    await runTurnSession({ promptOverride: INIT_PROMPT, forceAuto: true, chat: false }); // force auto: writes MOSS.md without approval prompts
    break;
  }
  case "resume": {
    const sid = process.argv[3];
    if (!sid) {
      // picker: list resumable sessions. Plan-immunity Task 2: this is a PICKER (same shape as the
      // TUI's `/sessions` — its own inline comment is the same phrase), not the plain `moss
      // sessions` inventory, so it HIDES non-code rows (`filterCodeSessions`) rather than marking
      // them — showing a row here that `resume <id>` would immediately refuse below is the
      // shown-but-broken shape this slice keeps closing. See session-mode.ts's file doc.
      const c = await connect("cli-resume");
      const { sessions } = (await c.listSessions()) as { sessions: Array<{ sessionId: string; scope: string; lastSeq: number; title?: string; mode?: string }> };
      const rows = filterCodeSessions(sessions);
      if (!rows.length) console.log("no sessions yet");
      for (const r of rows) console.log(`${r.sessionId}  ${DIM}${r.scope}  ${r.lastSeq} events${process.stdout.isTTY && r.title ? ` — ${r.title}` : ""}${RESET}`);
      c.close(); process.exit(0);
    }
    // `route` was computed from this same `argv` up front (routeCliInvocation), so — sid being
    // truthy here means `sub !== undefined` held there too — it's necessarily "chat" or
    // "resumeOneShot", never "fallthrough". Finding 4 hygiene: previously this was two consecutive
    // unconditional `if`s with no `else`/`return` between them, so the chat call (below) fell
    // through into the one-shot call with empty prompt text right after — harmless only because
    // runTurnSession(chat:true) never returns in normal operation (teardownAndExit always
    // process.exit()s), not a guarantee. (A bare top-level `return` isn't legal here — this file's
    // dispatch runs at module top level, not inside a function — so the fix is this if/else rather
    // than a literal `return`.)
    if (route.kind === "chat") {
      // No message, or exactly `--auto`/`--plan` (Finding 3 — previously sent as literal prompt
      // text) → resume INTO chat mode on this session (§0). runTurnSession does its own existence
      // check + "↻ resuming …" line; policy seeds from that flag (default ask) via the same
      // process.argv read runTurnSession already does for the bare-chat path.
      await runTurnSession({ existingSessionId: sid, chat: true });
    } else if (route.kind === "resumeOneShot") {
      await runTurnSession({ promptOverride: route.text, forceAuto: true, existingSessionId: sid, chat: false }); // continue the existing session (auto, one-shot)
    }
    break;
  }
  case "provider-smoke": {
    const { loadSettings, resolveMossHome, createProvider, KeychainSecretStore } = await import("@waifucave/moss-core");
    const s = loadSettings(join(resolveMossHome(), "settings.json"));
    const active = await createProvider(s, new KeychainSecretStore());
    // Design correction (Lane 3, round 4): `createProvider` now answers `null` rather than
    // refusing, whenever `provider.model` names a provider outside the daemon's internal set
    // (codex-oauth/openai) — the same "inert, not a refusal" shape `internalProviderNote`
    // (model-cli.ts) warns about for `moss model <tag>` itself.
    if (!active) {
      let note: string | undefined;
      try { note = internalProviderNote((s.provider?.model ?? "")); } catch { /* not tag-shaped — fall through to the generic message */ }
      console.error(`no internal provider is built for the current provider.model — ${note ?? "the configured provider is not one of the daemon's internal providers (codex-oauth, openai)"}`);
      process.exit(1);
    }
    const promptIdx = process.argv.indexOf("--prompt");
    const prompt = promptIdx > 0 ? process.argv[promptIdx + 1]! : "Reply with exactly: moss provider smoke OK";
    console.log(`${DIM}provider=${active.provider.id} model=${active.model}${RESET}`);
    let text = "";
    for await (const e of active.provider.streamTurn({
      model: active.model,
      input: [{ type: "message", role: "user", content: prompt }],
    })) {
      if (e.type === "text_delta") { text += e.delta; process.stdout.write(e.delta); }
      else if (e.type === "error") { console.error(`\n${e.code}: ${e.message}`); process.exit(1); }
      else if (e.type === "usage") console.log(`\n${DIM}usage: ${e.inputTokens} in / ${e.outputTokens} out${RESET}`);
    }
    process.exit(text.length > 0 ? 0 : 1);
  }
  case "migrate": {
    // WS-16 §18 Migration B — the same real machinery the daemon's own boot hook runs (never a
    // second copy of it). `runMigrateCommand` is provable outside this argv switch (main.test.ts's
    // own header); this case is a thin wrapper over real deps.
    const { KeychainSecretStore: To, LegacyKeychainSecretStore, resolveMossHome: home, resolveMossProfile: profileOf, isDaemonLockHeld } = await import("@waifucave/moss-core");
    const { runMigrateCommand } = await import("./commands/migrate");
    const profile = profileOf();
    const code = await runMigrateCommand({
      home: home(),
      profile,
      argv: process.argv.slice(3),
      secretsTo: new To(),
      legacySecrets: new LegacyKeychainSecretStore(profile),
      isDaemonLockHeld,
      log: (l) => console.log(l),
      error: (l) => console.error(l),
      confirm: (p) => askYesNo(p),
    });
    process.exit(code);
  }
  case "migrate-project": {
    const { runMigrateProjectCommand } = await import("./commands/migrate-project");
    const { resolveMossHome: mossHomeOf } = await import("@waifucave/moss-core");
    const code = await runMigrateProjectCommand({
      argv: process.argv.slice(3),
      cwd: process.cwd(),
      home: mossHomeOf(), // WS-21: the approved-rules record read for this project

      log: (l) => console.log(l),
      error: (l) => console.error(l),
      confirm: (p) => askYesNo(p),
    });
    process.exit(code);
  }
  default:
    // Bare `moss` on a non-TTY (and `help`, `--auto`, `--plan`) prints the usage and succeeds; any other first word is not a command: the usage goes to
    // stderr and the exit is 2, so a script (or a program that started this binary by a path that is not a command) never reads help as success.
    const unknown = cmdKey !== "" && cmdKey !== "help" && cmdKey !== "--help" && cmdKey !== "-h" && cmdKey !== "--auto" && cmdKey !== "--plan";
    if (unknown) console.error(`moss: unknown command "${cmdKey}"`);
    (unknown ? console.error : console.log)(`moss ${CORE_VERSION} — commands:
  daemon run | daemon start | daemon stop | daemon check-server --image <path> [--json] | autostart enable|disable [--stop]|stop|remove|refresh [--leaving <folder>]|start|status [--json] [--app <path>] (daemon install|uninstall|status are aliases) | supervise
  ping | sessions | status | quota | send <sessionId|new> <text> | watch <sessionId> | add-dir <sessionId> <path> [--persist] | cd <sessionId> <path>
  steer <sessionId> <text> | interrupt <sessionId> | compact <sessionId>
  doctor [--repair <op> [--session <id>] [--backend <uuid>] [--backup <path>]]   runtime-state diagnostics and repair (runs without a daemon)
  agents                                          live roster of background/active sessions (stop, background, archive, resume)
  code [folder] --backend <id> [--model <m>] [--effort <e>] [--computer <Name>] [-p <prompt>]   start a coding session in a folder
  task start --bot <name|id> "<text>" | start --agent <backend> --folder <path> "<prompt>"   hand a task to a bot or a coding agent
  task status|result|cancel <id> | wait <id> [--timeout <s>]   (--json on each; exit 0 done, 1 failed, 2 timed out; a card waits for you in MOSS)
  resume [id] [msg]   list sessions, or continue an existing one
  trust <dir> [--list] | trust list | trust remove <path>
  skills                                          list discovered skills for this directory
  mcp                                              list configured MCP servers and their tools
  device pair [--join] | list | revoke <name>   pair this computer from its terminal (you type the four words), list or remove devices
  device main [set <name>]                     which computer is the main one; make one the main (this one at once, another on its card)
  device key reset <moss|code|host>   let an app here whose answer key was lost register a new one
  plugin validate [<folder>] [--json] [--upgrade]   a plugin folder's class, contributions, hosts and OK text; non-zero on an error
  plugin list | install <git-url> [name] | enable <name> | disable <name> | remove <name> | restart <name>
  bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>
  bot avatar <bot> <folder|zip|model file>                             use your own avatar model (copied into your MOSS folder)
  routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt>
    | routines delete <id> | routines enable <id> | routines disable <id>       manage scheduled routines
  memory [list] [--project] | show <name> [--project] | rm <name> [--project]  manage saved memory facts
  login [--api-key] [--anthropic-key] [--anthropic-console] [--exa-key]
  logout [--anthropic] [--anthropic-console] [--openai]           (bare: signs out of ChatGPT/Codex)
  credentials [list] | credentials set <providerId> | credentials remove <providerId>   every provider's API key (masked prompt)
  provider | provider-smoke [--prompt <text>]
  init                                            generate/update MOSS.md by surveying the project
  migrate [--from <legacyHome>] [--status|--resume|--rollback] [--yes]        Migration B: copy a legacy home into this one
  migrate --cowork-schema --rollback [--home <dir>] [--yes]  roll back unused Cowork tables to v7; keep the SDK layout
  migrate-project [dir] [--yes]                   convert one project's legacy instructions file / project dir to MOSS.md/.moss
  -p "<prompt>" [--auto|--plan] [--trust|--no-trust] [--model <providerId>/<modelId>]   headless agent turn (asks for tool approval unless --auto/--plan; --model picks this one session's model; \`moss model\` lists them)`);
    if (unknown) process.exit(2);
  }
}
