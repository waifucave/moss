// The Windows sandbox's first-run setup, from the installed app: what the person meets instead of a command.
//
// The installers are per-user and unelevated, so nothing an install does can write the protected copy
// (`%ProgramFiles%\MOSS Sandbox\<SID>\`) the sandbox runs from. Two pieces do it, in the product:
//   * `moss-core sandbox first-run --owner <SID> [--log <file>] [--force]`, run ELEVATED from the installed engine: it checks the launcher
//     beside it against the pin, copies the engine, the launcher (and the mount's WinFsp installer when one is beside it) to the person's
//     protected folder, then runs that copy's `sandbox setup` (`runFirstRun`, below);
//   * the engine's `FirstRunService`, behind `sandbox.state` and `sandbox.setup`: what the person's apps show (a guide step and a Settings
//     row) and the ONE Windows permission prompt (`Start-Process -Verb RunAs`), started only by the person's own press.
//
// The prompt is asked again only when something that must match has really changed (`firstRunKind`): the launcher in the protected copy is
// not the one this engine pins, or the install is from before local ports. A new engine alone asks nothing.
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { launcherProblemLater } from "./windows-launcher";
import { posix, win32 } from "node:path";
import type { ElevatedGate } from "./win-marks";
import { WINFSP_PIN } from "../mount/winfsp-pin";
import { heldWait, type HeldWait } from "../platform/rename-retry";
import { installMarkerPath, installerTargetSid, launcherProblem, minimalChildEnv, parseInstallMarker, psEncodedArgs, SANDBOX_EXIT, srtWinArch } from "./win-sandbox";

/** This code touches the real disk: the platform's own path rules (the tests run it on any system). */
const P = process.platform === "win32" ? win32 : posix;

/** The exit code Windows gives a prompt the person answered No (ERROR_CANCELLED). */
export const ELEVATION_DECLINED = 1223;

/** The files the protected copy always holds, and the one it holds when it is beside the source: the mount's WinFsp installer. */
export const FIRST_RUN_FILES = ["moss-core.exe", "srt-win.exe"] as const;
export const OPTIONAL_COPY = /^winfsp-[\w.-]+\.msi$/i;

/** A Windows security identifier, as the installed paths and the marker name it. */
export const SID_SHAPE = /^S-1-[0-9]+(?:-[0-9]+)+$/;

export type FirstRunKind = "ready" | "missing" | "needs-update" | "unavailable" | "unsupported";
export type FirstRunWhy = "launcher" | "ports";

export interface FirstRunFactsDeps {
  platform: NodeJS.Platform;
  ownerSid: string | null;
  programFiles: string;
  programData: string | null;
  /** The folder the engine runs from (the installed app's resources\daemon). */
  installDir: string;
  /** A launcher file's problem against the pin (`launcherProblem`): null when it is the pinned one. */
  problemOf(path: string): string | null;
  exists(path: string): boolean;
  readText(path: string): string | null;
  later?: {
    problemOf(path: string): Promise<string | null>;
    exists(path: string): Promise<boolean>;
    readText(path: string): Promise<string | null>;
  };
}

/** Where the person stands: nothing set up, set up, or set up from before something that must match changed. Reads a few files, nothing else. */
export function firstRunKind(d: FirstRunFactsDeps): { kind: FirstRunKind; why?: FirstRunWhy } {
  if (d.platform !== "win32") return { kind: "unsupported" };
  if (d.ownerSid === null || d.programData === null) return { kind: "unavailable" };
  // This install must carry a launcher the engine accepts, or there is nothing to set up from.
  if (d.problemOf(P.join(d.installDir, "srt-win.exe")) !== null) return { kind: "unavailable" };
  const copy = P.join(d.programFiles, "MOSS Sandbox", d.ownerSid);
  const marker = parseInstallMarker(d.readText(installMarkerPath(d.programData, d.ownerSid)));
  const hasMarker = marker !== null && marker.ownerSid === d.ownerSid && marker.members.length > 0;
  const copyLauncher = P.join(copy, "srt-win.exe");
  const copyHolds = d.exists(copyLauncher) && d.exists(P.join(copy, "moss-core.exe"));
  return copyVerdict(hasMarker, marker?.ports === true, hasMarker && copyHolds && d.problemOf(copyLauncher) === null);
}

function copyVerdict(hasMarker: boolean, ports: boolean, pinnedCopy: boolean): ReturnType<typeof firstRunKind> {
  // A copy without its marker is a setup that never finished.
  if (!hasMarker) return { kind: "missing" };
  if (!pinnedCopy) return { kind: "needs-update", why: "launcher" };
  if (!ports) return { kind: "needs-update", why: "ports" };
  return { kind: "ready" };
}

/** The read-only status RPC uses fresh files, including both launcher pins.
 * Resolve them off the event loop, then apply the same verdict as setup. */
export async function firstRunKindLater(d: FirstRunFactsDeps): Promise<ReturnType<typeof firstRunKind>> {
  if (!d.later || d.platform !== "win32" || d.ownerSid === null || d.programData === null) return firstRunKind(d);
  const installed = P.join(d.installDir, "srt-win.exe");
  const copy = P.join(d.programFiles, "MOSS Sandbox", d.ownerSid);
  const launcher = P.join(copy, "srt-win.exe");
  const engine = P.join(copy, "moss-core.exe");
  const [problem, marker, haveLauncher, haveEngine] = await Promise.all([
    d.later.problemOf(installed), d.later.readText(installMarkerPath(d.programData, d.ownerSid)),
    d.later.exists(launcher), d.later.exists(engine),
  ]);
  if (problem !== null) return { kind: "unavailable" };
  const parsed = parseInstallMarker(marker);
  const hasMarker = parsed !== null && parsed.ownerSid === d.ownerSid && parsed.members.length > 0;
  const pinnedCopy = hasMarker && haveLauncher && haveEngine && await d.later.problemOf(launcher) === null;
  return copyVerdict(hasMarker, parsed?.ports === true, pinnedCopy);
}

/** The sentences, in plain words (the apps draw them as they are). */
export const FIRST_RUN_SAY = {
  missing: "Bots can't run commands on this environment yet. MOSS keeps their commands in a protected area, and setting that up needs your permission once. Windows will ask.",
  launcher: "MOSS was updated, and the part that keeps a bot's commands in their protected area changed. It has to be set up again, so Windows asks for your permission once more.",
  ports: "This update lets a bot's commands reach programs running on this environment. That needs the protected area set up again, so Windows asks for your permission once more.",
  ready: "Bots can run commands on this environment.",
  unavailable: "This copy of MOSS can't set up the protected area for a bot's commands.",
  declined: "You said no, so bots can't run commands on this environment. Everything else works. The button is here whenever you want it.",
  failed: "The setup didn't finish, so bots still can't run commands on this environment. You can press the button to try again.",
  busy: "A bot's command is running. Try again when it has finished.",
  repairFailed: "The repair didn't finish. Bots can still run commands as before. Press the button again when no bot's command is running.",
  working: "Setting up. Windows may be asking for your permission now; this takes a few minutes.",
  workingAgain: "Setting up again. Windows may be asking for your permission now; this takes a few minutes. While it works, bots' commands wait and then go on by themselves.",
} as const;

/** The person's line while a bot's command waits for the setup to end; it goes when they are let go. */
export const REPAIR_WAITING_KIND = "sandbox-repair-waiting";
export const REPAIR_WAITING_TEXT = "A bot's command is waiting for the Repair to finish. It goes on by itself.";

/** What a bot's command, and the person, are told when it isn't set up: the button, not a command. */
export const SETUP_BUTTON_SENTENCE = "Open MOSS's Settings and press the setup button under Bash for bots; Windows asks for your permission once.";

export interface FirstRunPlan { file: string; args: string[] }

/** What the elevated step runs: the installed engine, with the person's SID (an administrator's prompt runs as the administrator, so the
 *  person's own SID is passed, never read from the elevated token). */
export function firstRunPlan(o: { execPath: string; ownerSid: string; logFile?: string; force?: boolean; wait?: string }): FirstRunPlan {
  return {
    file: o.execPath,
    args: ["sandbox", "first-run", "--owner", o.ownerSid, ...(o.logFile !== undefined ? ["--log", o.logFile] : []), ...(o.force === true ? ["--force"] : []), ...(o.wait !== undefined ? ["--wait", o.wait] : [])],
  };
}

const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const argQuote = (a: string): string => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

/** The PowerShell that asks Windows for the one prompt and answers the elevated step's exit code (`ELEVATION_DECLINED` when the person said no). */
export function elevatedStartArgs(plan: FirstRunPlan): readonly string[] {
  return psEncodedArgs([
    "try {",
    `  $p = Start-Process -FilePath ${psQuote(plan.file)} -ArgumentList ${psQuote(plan.args.map(argQuote).join(" "))} -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
    "  exit $p.ExitCode",
    "} catch {",
    `  if ($_.Exception.NativeErrorCode -eq ${ELEVATION_DECLINED}) { exit ${ELEVATION_DECLINED} }`,
    "  Write-Output $_.Exception.Message; exit 1",
    "}",
  ].join("\n"));
}

// ------------------------------------------------------------------------------------------------------------------------------------
// The engine's side: what `sandbox.state` answers and `sandbox.setup` starts
// ------------------------------------------------------------------------------------------------------------------------------------

export interface FirstRunView {
  /** Windows only; any other system shows nothing. */
  supported: boolean;
  kind: FirstRunKind;
  /** The sentence for where the person stands now (the guide's step and the Settings row show it as it is). */
  say: string;
  /** The button's words, when there is one to press. */
  button?: string;
  /** An elevated run is going now. */
  working: boolean;
  /** How the last run ended since the engine started, so a No stays said until the next press. */
  last?: { result: "done" | "declined" | "failed"; say: string };
}

export interface FirstRunServiceDeps extends FirstRunFactsDeps {
  /** The installed engine's own path (what the elevated step runs). */
  execPath: string;
  logFile?: string;
  /** Asks Windows for the prompt and runs the plan elevated; answers the exit code. */
  startElevated(plan: FirstRunPlan): Promise<number>;
  /** Before an elevated run that sets up AGAIN (Repair, an update): the engine lets go of the write grants it keeps for the folders its bots' commands
   *  used (srt-win's install refuses to run again while any are kept). The next command grants again what it needs. "running": a bot's command of
   *  this engine is running, so nothing is started and the person is told so in one sentence. */
  beforeElevated?(): Promise<"done" | "running" | "refused">;
  /** Bots' commands that come from now to `release` wait instead of ending the setup. Held from the moment the elevated step has started (never
   *  while Windows' prompt stands unanswered) to its end, however it ends. */
  holdCommands?(): { release(): void };
  /** Before the prompt: false when a bot's command that runs now is still running after a while, so nothing is asked of the person. */
  commandsEnd?(): Promise<boolean>;
  /** How the elevated step says it has started and hears that it may go on; undefined: there is no way to, and the commands are held from before the prompt. */
  gate?(): ElevatedGate | undefined;
  log(line: string): void;
}

export class FirstRunService {
  #working = false;
  #again = false;
  #last: FirstRunView["last"];
  constructor(private readonly d: FirstRunServiceDeps) {}

  state(): FirstRunView {
    return this.view(firstRunKind(this.d));
  }

  async stateLater(): Promise<FirstRunView> {
    return this.view(await firstRunKindLater(this.d));
  }

  private view(f: ReturnType<typeof firstRunKind>): FirstRunView {
    if (f.kind === "unsupported") return { supported: false, kind: "unsupported", say: "", working: false };
    // A run that finished means the state is read afresh: done is then simply "ready".
    const say = this.#working ? (this.#again ? FIRST_RUN_SAY.workingAgain : FIRST_RUN_SAY.working)
      : f.kind === "ready" ? FIRST_RUN_SAY.ready
        : f.kind === "unavailable" ? FIRST_RUN_SAY.unavailable
          : f.kind === "missing" ? FIRST_RUN_SAY.missing : FIRST_RUN_SAY[f.why ?? "launcher"];
    const button = f.kind === "unavailable" || this.#working ? undefined : f.kind === "ready" ? "Repair" : f.kind === "needs-update" ? "Set up again" : "Set up";
    return {
      supported: true, kind: f.kind, say, working: this.#working,
      ...(button !== undefined ? { button } : {}),
      // A repair that ended badly is said even on a sandbox that is still ready; a finished one is just "ready".
      ...(this.#last !== undefined && (f.kind !== "ready" || this.#last.result === "failed") && !this.#working ? { last: this.#last } : {}),
    };
  }

  /** The person pressed the button: start the elevated step, answer at once (the setup takes minutes; the apps read `state()` while `working`). */
  start(): FirstRunView {
    const f = firstRunKind(this.d);
    if (this.#working || f.kind === "unsupported" || f.kind === "unavailable" || this.d.ownerSid === null) return this.state();
    this.#working = true;
    this.#again = f.kind !== "missing";
    this.#last = undefined;
    this.d.log(`[sandbox] first-run setup asked for (${f.kind})`);
    void this.#run(f.kind, this.d.ownerSid).catch(() => ({ result: "failed" as const, say: FIRST_RUN_SAY.failed })).then((last) => { this.#working = false; this.#last = last; });
    return this.state();
  }

  async #run(kind: FirstRunKind, ownerSid: string): Promise<NonNullable<FirstRunView["last"]>> {
    const again = kind !== "missing";
    const notStarted = (before: string): NonNullable<FirstRunView["last"]> => {
      this.d.log(before === "running" ? "[sandbox] first-run setup not started: a bot's command is running" : "[sandbox] first-run setup not started: the kept grants couldn't be let go");
      return { result: "failed", say: before === "running" ? FIRST_RUN_SAY.busy : FIRST_RUN_SAY.failed };
    };
    if (again && this.d.commandsEnd !== undefined && !(await this.d.commandsEnd())) return notStarted("running");
    const gate = again ? this.d.gate?.() : undefined;
    const hold: { now?: { release(): void } | undefined } = {};
    let before = "done";
    // A let-go that did not happen is never followed by the setup: it would end "didn't finish", and a bot's command may be running.
    const letGo = async (): Promise<boolean> => {
      hold.now = this.d.holdCommands?.();
      try { before = await (this.d.beforeElevated?.() ?? "done"); } catch { before = "refused"; }
      return before === "done";
    };
    try {
      if (again && gate === undefined && !(await letGo())) return notStarted(before);
      let ended = false;
      const step = this.d.startElevated(firstRunPlan({
        execPath: this.d.execPath, ownerSid, force: again,
        ...(this.d.logFile !== undefined ? { logFile: this.d.logFile } : {}), ...(gate !== undefined ? { wait: gate.token } : {}),
      })).then((c) => c, () => 1).finally(() => { ended = true; });
      if (gate !== undefined) {
        while (!ended && !gate.here()) await Bun.sleep(100);
        if (!ended) gate.answer(await letGo());
        else this.d.log("[sandbox] the elevated step ended before it was seen here");
      }
      const code = await step;
      if (before !== "done") return notStarted(before);
      const now = firstRunKind(this.d);
      this.d.log(`[sandbox] first-run setup ended: exit ${code}, now ${now.kind}`);
      if (code === 0 && now.kind === "ready") return { result: "done", say: FIRST_RUN_SAY.ready };
      if (code === ELEVATION_DECLINED) return { result: "declined", say: FIRST_RUN_SAY.declined };
      return { result: "failed", say: kind === "ready" && now.kind === "ready" ? FIRST_RUN_SAY.repairFailed : FIRST_RUN_SAY.failed };
    } finally {
      hold.now?.release();
      gate?.end();
    }
  }
}

/** The real machine's facts. */
export function realFirstRunFacts(o: { ownerSid: string | null; execPath?: string; arch?: ReturnType<typeof srtWinArch> }): FirstRunFactsDeps {
  const execPath = o.execPath ?? process.execPath;
  const arch = o.arch ?? srtWinArch();
  return {
    platform: process.platform,
    ownerSid: o.ownerSid,
    programFiles: process.env.ProgramFiles ?? "C:\\Program Files",
    programData: process.env.ProgramData ?? null,
    installDir: P.dirname(execPath),
    later: {
      problemOf: p => launcherProblemLater(p, arch),
      exists: p => access(p).then(() => true, () => false),
      readText: p => readFile(p, "utf8").catch(() => null),
    },
    problemOf: (p) => launcherProblem(p, arch),
    exists: (p) => existsSync(p),
    readText: (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } },
  };
}

/** Asks Windows for the prompt for real: PowerShell's `Start-Process -Verb RunAs`, waited for. The exit code is the elevated step's. */
export async function startElevatedForReal(plan: FirstRunPlan): Promise<number> {
  const proc = Bun.spawn([...elevatedStartArgs(plan)], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, env: minimalChildEnv() });
  return proc.exited;
}

// ------------------------------------------------------------------------------------------------------------------------------------
// The elevated step: `moss-core sandbox first-run`
// ------------------------------------------------------------------------------------------------------------------------------------

export interface RunFirstRunDeps {
  elevated(): Promise<boolean>;
  selfPath: string;
  programFiles: string;
  /** A launcher file's problem against the pin. */
  problemOf(path: string): string | null;
  /** Whether the launcher already keeps notes in this person's app data. Asked before the launcher is put where a running engine finds it: from
   *  then on the engine's own use makes them, and setup couldn't tell whose they are (`LauncherRecord.stores`). */
  hasLauncherNotes?(ownerSid: string): Promise<boolean>;
  /** `--wait`: says this step has started, and answers whether the engine that asked for it said go. */
  waitForGo?(ownerSid: string, token: string): Promise<boolean>;
  /** Runs the copy's `sandbox setup` with these flags, answering its exit code; its output goes to `say`. */
  runSetup(copyEngine: string, flags: readonly string[], say: (line: string) => void): Promise<number>;
  say(line: string): void;
}

/** `sandbox setup`'s flag from `first-run`: the person had no launcher notes before the launcher came. */
export const NO_NOTES_YET = "--no-notes-yet";

const sha = (p: string): string => createHash("sha256").update(readFileSync(p)).digest("hex");

/** Puts `src` at `dst` unless `dst` already holds the same bytes. A running copy can't be written over but can be renamed away: the new file
 *  is written beside it, the old one moved aside, the new one moved in. A file another program holds (a virus scanner) is waited for, bounded. */
export function copyIfDifferent(src: string, dst: string, held: HeldWait = heldWait()): "same" | "copied" {
  if (existsSync(dst) && sha(dst) === sha(src)) return "same";
  const fresh = `${dst}.new`;
  const old = `${dst}.old`;
  held(fresh, () => copyFileSync(src, fresh));
  held(old, () => rmSync(old, { force: true }));
  if (existsSync(dst)) held(dst, () => renameSync(dst, old));
  held(fresh, () => renameSync(fresh, dst));
  held(old, () => rmSync(old, { force: true }));
  return "copied";
}

/** `sandbox first-run --owner <SID> [--log <file>] [--force]`: answers the exit code (`SANDBOX_EXIT`: 2 not elevated, 3 the launcher isn't the pinned one). */
export async function runFirstRun(args: readonly string[], d: RunFirstRunDeps): Promise<number> {
  const valueOf = (flag: string): string | undefined => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const logFile = valueOf("--log");
  const say = (line: string): void => {
    d.say(line);
    if (logFile !== undefined) { try { appendFileSync(logFile, `${line}\n`); } catch { /* the log is a courtesy */ } }
  };
  const owner = valueOf("--owner");
  if (owner === undefined || !SID_SHAPE.test(owner)) { say("sandbox first-run: --owner <the person's SID> is needed"); return 1; }
  if (!(await d.elevated())) { say("sandbox first-run needs elevation"); return SANDBOX_EXIT.NOT_ELEVATED; }
  const token = valueOf("--wait");
  if (token !== undefined && (await d.waitForGo?.(owner, token)) !== true) { say("sandbox first-run: not started, the app didn't say go"); return 1; }
  const from = P.dirname(d.selfPath);
  const launcher = P.join(from, "srt-win.exe");
  const problem = d.problemOf(launcher);
  if (problem !== null) { say(`sandbox first-run refused: ${problem}`); return SANDBOX_EXIT.HASH_MISMATCH; }
  const dir = P.join(d.programFiles, "MOSS Sandbox", owner);
  const noNotesYet = !existsSync(P.join(dir, "srt-win.exe")) && (await d.hasLauncherNotes?.(owner)) === false;
  // Only the pinned installer (an older one left beside the engine is not carried on).
  const extras = readdirSync(from).filter((f) => f === WINFSP_PIN.file);
  try {
    mkdirSync(dir, { recursive: true });
    const held = heldWait();
    for (const f of [...FIRST_RUN_FILES, ...extras]) {
      const how = copyIfDifferent(f === "moss-core.exe" ? d.selfPath : P.join(from, f), P.join(dir, f), held);
      say(`sandbox first-run: ${f} ${how === "same" ? "is already there" : "copied"}`);
    }
  } catch (e) {
    say(`sandbox first-run: the protected folder can't be written (${(e as Error).message})`);
    return 1;
  }
  const copied = d.problemOf(P.join(dir, "srt-win.exe"));
  if (copied !== null) { say(`sandbox first-run refused: the copied launcher: ${copied}`); return SANDBOX_EXIT.HASH_MISMATCH; }
  const engine = P.join(dir, "moss-core.exe");
  if (installerTargetSid(engine) !== owner) { say("sandbox first-run: the protected copy's path doesn't name the person"); return 1; }
  const code = await d.runSetup(engine, [...(args.includes("--force") ? ["--force"] : []), ...(noNotesYet ? [NO_NOTES_YET] : [])], say);
  say(code === 0 ? "sandbox first-run: done" : `sandbox first-run: setup exited ${code}`);
  return code;
}

// ------------------------------------------------------------------------------------------------------------------------------------
// The engine's doors
// ------------------------------------------------------------------------------------------------------------------------------------

declare const __MOSS_TEST_BUILD__: string | false | undefined;

/** The prompt's start in a test build may stand in for the person's answer (`MOSS_FIRST_RUN_PROMPT=declined`: the exit code Windows gives a No);
 *  a release build (`__MOSS_TEST_BUILD__` false) never reads it. */
export function promptStart(env: NodeJS.ProcessEnv = process.env): (plan: FirstRunPlan) => Promise<number> {
  const stand = typeof __MOSS_TEST_BUILD__ === "string" && env.MOSS_FIRST_RUN_PROMPT === "declined";
  return stand ? async () => ELEVATION_DECLINED : startElevatedForReal;
}
