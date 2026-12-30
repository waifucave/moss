// The app's side of installing and starting the daemon (spec §3.1 "The app can install, start and update the
// daemon"; "Each starts the other through the OS"). Lane C's daemon binary owns the login items (what the launchd
// plist, the `systemd --user` unit and the Task Scheduler task say; each runs `moss-core supervise`) and starting
// itself through the OS, so the app never names a launchd label, a unit or a task. It runs lane C's command:
//
//   moss-core autostart status    "autostart: <state> (<unit>) [registered]", or with `--json` (proposed to C)
//                                   { "registered": boolean, "running"?: boolean }
//   moss-core autostart enable    registers the login item for this home (idempotent)
//   moss-core autostart start     starts the daemon through the OS now — `launchctl kickstart`,
//                                   `systemctl --user start`, `schtasks /Run` — never as the app's child
//
// (Whether the endpoint is this user's daemon is no longer a command: lane C's `protocol.prove`, on the connection
// itself before the hello, says so on every OS; pair.ts.)
//
// each with `MOSS_HOME` and `MOSS_PROFILE` set, exit code 0 on success. A fake binary stands in for it in the
// tests until C-M1 lands.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface LoginResult {
  ok: boolean;
  code: number | null;
  /** The command's output, cut short: for the log, never shown with a secret (the command prints none). */
  out: string;
}

/** How long the app waits for `autostart start`: the command itself waits up to 30 s for the engine to answer once the OS
 *  has taken the start (a cold start right after a login, or under an install, is slow). */
export const START_COMMAND_TIMEOUT_MS = 40_000;

/** What the file log says about a failed start, as one of a few FIXED phrases picked from what `autostart start` printed (never
 *  its text, which could carry a path): the next sighting tells a refusal from a slow engine. */
export function startFailureWord(out: string): "the OS refused" | "no answer in time" | "no login unit" | "other" {
  if (out.includes("the OS refused to start")) return "the OS refused";
  if (out.includes("did not answer in time")) return "no answer in time";
  if (out.includes("has no login unit")) return "no login unit";
  return "other";
}

/** `ok`, or `failed, <exit code>, <fixed phrase>`: the tail of the pair's and the release's "asked the OS" lines. */
export function startOutcome(r: LoginResult): string {
  return r.ok ? "ok" : `failed, ${r.code}, ${startFailureWord(r.out)}`;
}

/** `autostart status`'s answer: whether the login item is installed, whether an engine answers, and whether an `enable` run now from
 *  the binary asked would write nothing new (`unchanged`; an older engine, or Windows, doesn't say). */
export interface AutostartStatus { registered: boolean; running?: boolean; unchanged?: boolean; /** Login start is on (false: the person turned it off). */ loginStart?: boolean }

export interface DaemonLauncher {
  /** Is the login item registered? `undefined` when the binary can't say. */
  status(): Promise<AutostartStatus | undefined>;
  enable(): Promise<LoginResult>;
  start(): Promise<LoginResult>;
}

export interface LauncherConfig {
  binary: string;
  home: string;
  profile: "dist" | "dev";
  timeoutMs?: number;
  /** Extra environment for the command (the tests' fake binary reads its script from here). */
  env?: Record<string, string>;
}

function run(cfg: LauncherConfig, args: string[], timeoutMs?: number): Promise<LoginResult> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...cfg.env, MOSS_HOME: cfg.home, MOSS_PROFILE: cfg.profile };
    delete env.ELECTRON_RUN_AS_NODE;
    execFile(cfg.binary, args, { env, timeout: cfg.timeoutMs ?? timeoutMs ?? 15_000, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? ((err as unknown as { code: number }).code) : null;
      resolve({ ok: err === null, code, out: `${stdout ?? ""}${stderr ?? ""}`.trim().slice(0, 2000) });
    });
  });
}

/**
 * `run` for a command that is told two different things: the app's quit (`signal`) sends SIGTERM, which `engine prepare` takes as "finish
 * the placement, start nothing"; the app's own timeout sends SIGKILL, which no command can take or ignore, so a prepare stuck in an OS
 * command is always cut there (and the app then takes the older steps). Never throws.
 */
export function runStoppable(cfg: Pick<LauncherConfig, "binary" | "home" | "profile" | "env">, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<LoginResult> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...cfg.env, MOSS_HOME: cfg.home, MOSS_PROFILE: cfg.profile };
    delete env.ELECTRON_RUN_AS_NODE;
    let done = false;
    const finish = (r: LoginResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", quit);
      resolve(r);
    };
    const child = execFile(cfg.binary, args, { env, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? ((err as unknown as { code: number }).code) : null;
      finish({ ok: err === null, code, out: `${stdout ?? ""}${stderr ?? ""}`.trim().slice(0, 2000) });
    });
    // Cut at once: the answer is given now, not when the pipes close (a process the command left behind could hold them open).
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ ok: false, code: null, out: `killed after ${timeoutMs} ms` });
    }, timeoutMs);
    const quit = (): void => { child.kill("SIGTERM"); };
    signal?.addEventListener("abort", quit, { once: true });
  });
}

/** `autostart status`'s answer: JSON when the command gives it, else lane C's line ("… [registered]"). */
export function parseAutostartStatus(out: string): AutostartStatus | undefined {
  const json = out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).pop();
  if (json !== undefined) {
    try {
      const parsed = JSON.parse(json) as { registered?: unknown; running?: unknown; unchanged?: unknown; loginStart?: unknown };
      if (typeof parsed.registered === "boolean") return { registered: parsed.registered, ...(typeof parsed.running === "boolean" ? { running: parsed.running } : {}), ...(typeof parsed.unchanged === "boolean" ? { unchanged: parsed.unchanged } : {}), ...(typeof parsed.loginStart === "boolean" ? { loginStart: parsed.loginStart } : {}) };
    } catch {
      /* the text form */
    }
  }
  const line = out.split("\n").find((l) => l.startsWith("autostart:"));
  return line === undefined ? undefined : { registered: line.includes("[registered]") };
}

export function cliLauncher(cfg: LauncherConfig): DaemonLauncher {
  return {
    async status() {
      const r = await run(cfg, ["autostart", "status", "--json"]);
      return r.ok ? parseAutostartStatus(r.out) : undefined;
    },
    enable: () => run(cfg, ["autostart", "enable"]),
    start: () => run(cfg, ["autostart", "start"], START_COMMAND_TIMEOUT_MS),
  };
}

export const DAEMON_BINARY_NAME = process.platform === "win32" ? "moss-core.exe" : "moss-core";

/** Where the daemon binary is, in this order: `MOSS_DAEMON_BIN` (the dev scripts and the tests), the packaged
 *  app's resources (`<resources>/daemon/moss-core`, lane M packages it there), or none (the unpackaged dev app,
 *  whose daemon `bun run dev:daemon` runs). On Linux an AppImage's copy is first copied out (below). */
export function locateDaemonBinary(input: { env: NodeJS.ProcessEnv; packaged: boolean; resourcesPath?: string; platform?: NodeJS.Platform; userHome?: string; placement?: boolean }): string | undefined {
  const fromEnv = input.env.MOSS_DAEMON_BIN;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  if (!input.packaged || input.resourcesPath === undefined) return undefined;
  const bundled = join(input.resourcesPath, "daemon", DAEMON_BINARY_NAME);
  if (!existsSync(bundled)) return undefined;
  // prepare/install finds plugins and the local model relative to its own executable.
  // Only the fallback launcher needs the persistent copy outside the mount.
  if (!input.placement && (input.platform ?? process.platform) === "linux" && input.env.APPIMAGE !== undefined) {
    return copyOutOfAppImage(bundled, input.env, input.userHome ?? homedir());
  }
  return bundled;
}

/** The reset card asks the person to quit first. An AppImage mount disappears
 * at quit, so give both apps the same persistent command. A full disk can
 * prevent the copy itself. Keep the notice in that case, without a dead path. */
export function engineResetCommand(binary: string | undefined, env: NodeJS.ProcessEnv, platform = process.platform): string | undefined {
  if (!binary) return undefined;
  try {
    const path = platform === "linux" && env.APPIMAGE ? copyOutOfAppImage(binary, env, homedir()) : binary;
    return `"${path}" engine reset`;
  } catch { return undefined; }
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The files that sit beside `moss-core` in a Linux bundle (core's `engineSidecars("linux")`, which a test holds this list to: this package
 *  imports the protocol and the update feed, never the core). `engine install` run from the copied engine finds them beside it. */
export const LINUX_ENGINE_SIDECARS = ["moss-plugin-bun", "moss-link", "moss-screen"] as const;

function copyIfDifferent(from: string, to: string): void {
  const same = existsSync(to) && statSync(to).size === statSync(from).size && sha256(to) === sha256(from);
  if (same) return;
  mkdirSync(dirname(to), { recursive: true });
  const temp = `${to}.new-${process.pid}`;
  copyFileSync(from, temp);
  chmodSync(temp, 0o755);
  renameSync(temp, to);
}

/** The screen helper's desktop entry (`com.waifucave.moss.screen.desktop`, hidden): the Wayland desktop portal names the program that asks to
 *  share the screen from it, and the helper's app id is com.waifucave.moss.screen (native/screen/linux). The deb and the rpm install the
 *  same entry from their scripts (packaging/linux/after-install.sh); an AppImage has none, so the copy-out writes it, `Exec` the copied helper. */
export function screenDesktopEntry(helper: string): string {
  const exec = /[\s"`$\\]/.test(helper) ? `"${helper.replace(/(["`$\\])/g, "\\$1")}"` : helper;
  return `[Desktop Entry]\nType=Application\nName=MOSS Screen\nExec=${exec.replaceAll("%", "%%")}\nNoDisplay=true\n`;
}

/** On Linux the app copies the daemon out of the AppImage (§3.1), since the AppImage's mount goes away when the app
 *  quits and the login unit must point at a file that stays: `$XDG_DATA_HOME/moss/bin/moss-core`, replaced
 *  atomically when the AppImage carries a different one. The files beside it (`LINUX_ENGINE_SIDECARS`) come with it: `engine
 *  install` runs from the copy and takes them from beside it. A sidecar the AppImage doesn't carry is skipped here (the install
 *  then names it). */
export function copyOutOfAppImage(bundled: string, env: NodeJS.ProcessEnv, userHome: string, refresh = refreshDesktopDatabase): string {
  const dataHome = env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== "" ? env.XDG_DATA_HOME : join(userHome, ".local", "share");
  const dir = join(dataHome, env.MOSS_PROFILE === "dev" ? "moss-dev" : "moss", "bin");
  const target = join(dir, DAEMON_BINARY_NAME);
  for (const f of LINUX_ENGINE_SIDECARS) {
    const from = join(dirname(bundled), f);
    if (existsSync(from)) copyIfDifferent(from, join(dir, f));
  }
  copyIfDifferent(bundled, target);
  // The screen helper's desktop entry, beside the others the person's desktop reads (`$XDG_DATA_HOME/applications`): only where the helper
  // was copied, and not for the dev profile (its copy is no installed app's). The entry is a nicety for the portal's dialog: never a failure here.
  if (env.MOSS_PROFILE !== "dev" && existsSync(join(dir, "moss-screen"))) {
    try {
      const entry = join(dataHome, "applications", "com.waifucave.moss.screen.desktop");
      const text = screenDesktopEntry(join(dir, "moss-screen"));
      if (!existsSync(entry) || readFileSync(entry, "utf8") !== text) {
        mkdirSync(dirname(entry), { recursive: true });
        const temp = `${entry}.new-${process.pid}`;
        writeFileSync(temp, text, { mode: 0o644 });
        renameSync(temp, entry);
        refresh(dirname(entry));
      }
    } catch { /* the entry only names the helper in the portal's dialog */ }
  }
  return target;
}

function refreshDesktopDatabase(directory: string): void {
  execFile("update-desktop-database", [directory], { timeout: 5000 }, () => { /* optional desktop utility */ });
}

/** What `moss-core engine install` printed: the binary every start goes through, whichever app's copy won the lock. */
export function parseEngineInstall(out: string): { installed: boolean; binary: string; release: string; build?: string; unsafe?: true } | undefined {
  const line = out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).pop();
  if (line === undefined) return undefined;
  try {
    const p = JSON.parse(line) as { installed?: unknown; binary?: unknown; release?: unknown; build?: unknown; unsafe?: unknown };
    if (typeof p.installed !== "boolean" || typeof p.binary !== "string" || p.binary === "" || typeof p.release !== "string") return undefined;
    return { installed: p.installed, binary: p.binary, release: p.release, ...(typeof p.build === "string" ? { build: p.build } : {}), ...(p.unsafe === true ? { unsafe: true as const } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * Puts this app's own engine (and its bundled tree) under the home, under the install lock, and says which binary to start
 * the engine from: `<home>/bin/daemon/moss-core`, the NEWEST installed copy, whichever of two apps starting at once won
 * (spec §3.1 "Where the copies are found"). The login item the app then registers (`autostart enable`) names that copy, never
 * this app's own resources. Undefined when it couldn't (the app then starts its own bundled engine, as a single app did).
 */
export async function installEngineCopy(cfg: LauncherConfig & { bundlePath: string; build?: string }): Promise<{ installed: boolean; binary: string; release: string } | undefined> {
  // 45 s, not the 15 of a login command: on Windows the install waits for a file a virus scanner holds (a few times 6 s at most,
  // packages/core/src/platform/rename-retry.ts), and an install cut between two of its renames would leave half a set.
  const r = await run(cfg, ["engine", "install", "--app", cfg.bundlePath, ...(cfg.build !== undefined ? ["--build", cfg.build] : [])], 45_000);
  const placed = r.ok ? parseEngineInstall(r.out) : undefined;
  // An engine already running from an app's own copy defers the install (nothing is placed under it): no home copy yet, none to start from.
  // A copy the engine's own check says doesn't meet its code requirement (macOS) is never started: the app keeps its bundled engine.
  return placed !== undefined && placed.unsafe !== true && existsSync(placed.binary) ? placed : undefined;
}

export interface AdoptDeps {
  /** `moss-core engine install` (default: `installEngineCopy`). */
  install(): Promise<{ installed: boolean; binary: string; release: string } | undefined>;
  /** A launcher that runs the login commands from `binary` (default: `cliLauncher`). */
  launcherFor(binary: string): DaemonLauncher;
  log(line: string): void;
}

/**
 * The login item points at the engine installed under the home, never into an app's bundle (spec §3.1: removing one app must not
 * break the login start of the other). After `engine install` has placed, or found, the home's engine, a login item that is
 * ALREADY registered is registered again from that copy (`autostart enable`, idempotent, run from `<home>/bin/daemon/moss-core`);
 * one that isn't registered is left to the pair, which asks for it (through the same copy) when no engine answers. The dev
 * profile's own item is left alone. Never throws; returns the installed engine's binary, or undefined when none was placed.
 */
export async function adoptHomeEngine(profile: "dist" | "dev", d: AdoptDeps): Promise<{ binary: string; release: string; reregistered: boolean; status?: AutostartStatus } | undefined> {
  const placed = await d.install();
  if (placed === undefined) return undefined;
  if (profile === "dev") return { binary: placed.binary, release: placed.release, reregistered: false };
  let reregistered = false;
  let status: AutostartStatus | undefined;
  try {
    const l = d.launcherFor(placed.binary);
    status = await l.status();
    // Registered again only when that would change it: an item that already names the home's copy, word for word, is left as it is
    // (`unchanged`; an engine too old to say is registered again, as before).
    // An item the person turned off (`loginStart: false`) stays off on every OS.
    if (status?.registered === true && status.unchanged !== true && status.loginStart !== false) {
      const r = await l.enable();
      reregistered = r.ok;
      if (!r.ok) d.log(`release: the login item was not re-registered from the home's engine (exit ${r.code})`);
    }
  } catch (err) {
    d.log(`release: the login item was not re-registered from the home's engine: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { binary: placed.binary, release: placed.release, reregistered, ...(status !== undefined ? { status } : {}) };
}

/**
 * Starts the engine through the OS for a release switch whose new engine hasn't answered (RL, S2): the same two steps an ordinary
 * launch takes when no engine answers (`Pair.start`, pair.ts): register the login item only when none is INSTALLED, then ask the OS
 * to start the engine (`autostart start`) for this session. `status().registered` is `autostart status --json`'s "installed", so an
 * item the person turned off (`autostart disable`: the parked plist on macOS, a disabled unit, a task with its logon trigger off)
 * counts as registered and stays off; only a missing item (never registered, or `autostart remove`d), or a status the binary
 * couldn't give, is registered, exactly as a launch does. The dev profile's own item is never registered here. Never throws; true
 * when the OS took the start.
 */
export async function startEngineThroughOs(profile: "dist" | "dev", l: DaemonLauncher, log: (line: string) => void): Promise<boolean> {
  try {
    if (profile !== "dev" && (await l.status())?.registered !== true) {
      const r = await l.enable();
      log(`release: the engine has no login item; registered it so the new engine starts under supervise (${r.ok ? "ok" : `failed, ${r.code}`})`);
    }
    const r = await l.start();
    log(`release: asked the OS to start the new engine (${startOutcome(r)})`);
    return r.ok;
  } catch (err) {
    log(`release: starting the new engine failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * A launcher for an app that dials before its engine is placed under the home: the first dial goes out at once (an engine that
 * already runs answers it, and the app never waited on `engine install` for nothing), while every login command waits for the
 * placement (`adopted`) and then runs from the binary `binary()` names then (the home's copy once placed, else the app's own). So
 * the OS is never asked to start an engine before the home's copy is in place, exactly as when the dial came after the install.
 */
/** A value the app keeps until it is used once: `take()` hands it out and forgets it; `put()` keeps a new one, `clear()` drops it. The
 *  app's own state (not one launcher's), so a launcher made afresh for each start still hands out what the placement read only once. */
export class TakeOnce<T> {
  private value: T | undefined;
  put(v: T | undefined): void { this.value = v; }
  take(): T | undefined { const v = this.value; this.value = undefined; return v; }
  clear(): void { this.value = undefined; }
}

/** Whether a connection state means an engine answered (on this release, or ahead of or behind it): from then on, what the launch's
 *  placement read and did is stale, and a later start asks the OS afresh. */
export function engineAnswered(kind: string): boolean {
  return kind === "connected" || kind === "ahead" || kind === "behind";
}

export function afterAdopt(adopted: Promise<unknown>, binary: () => DaemonLauncher, known: () => AutostartStatus | undefined = () => undefined, started: () => LoginResult | undefined = () => undefined, skipEnable: () => boolean = () => false): DaemonLauncher {
  const settled = adopted.then(() => undefined, () => undefined);
  // The status the placement just read (`adoptHomeEngine`'s), taken once instead of asking the binary again; later asks are fresh.
  let used = false;
  // The start `engine prepare` already asked for, and its outcome: the first start answers with it; a later one asks the OS again.
  let startUsed = false;
  return {
    status: async () => {
      await settled;
      const k = used ? undefined : known();
      used = true;
      return k ?? binary().status();
    },
    // The dev profile with no login item: `engine prepare` already found none and registers none there, so no `autostart enable` is run
    // only to come to the same (the dev profile's item is never registered by an app).
    enable: async () => { await settled; return skipEnable() ? { ok: false, code: null, out: "the dev profile registers no login item" } : binary().enable(); },
    start: async () => {
      await settled;
      const k = startUsed ? undefined : started();
      startUsed = true;
      return k ?? binary().start();
    },
  };
}

/** What `moss-core engine prepare` did, in the app's terms: the home's copy to start from (none: the app's own), the login item's
 *  status as it read it, whether it registered it again, and its start's outcome as `autostart start` would have said it. */
export interface PreparedEngine {
  placed?: { binary: string; release: string };
  status?: AutostartStatus;
  reregistered: boolean;
  start?: LoginResult;
}

/** Whether a prepared start found no login unit (the dev profile's own case: the app registers none). */
export function preparedNoLoginUnit(p: PreparedEngine | undefined): boolean {
  return p?.start?.out === "moss-core has no login unit for this profile";
}

/** `engine prepare`'s line, or undefined when it isn't one (then the app takes the older steps, `adoptHomeEngine`). */
export function parseEnginePrepare(out: string, exists: (path: string) => boolean = existsSync): PreparedEngine | undefined {
  const line = out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).pop();
  if (line === undefined) return undefined;
  let p: Record<string, unknown>;
  try { p = JSON.parse(line) as Record<string, unknown>; } catch { return undefined; }
  if (typeof p.installed !== "boolean" || typeof p.binary !== "string" || typeof p.release !== "string") return undefined;
  const usable = p.binary !== "" && p.unsafe !== true && exists(p.binary);
  const words: Record<string, LoginResult> = {
    running: { ok: true, code: 0, out: "moss-core is already running" },
    answered: { ok: true, code: 0, out: "moss-core started" },
    refused: { ok: false, code: 1, out: "the OS refused to start moss-core" },
    timeout: { ok: false, code: 1, out: "moss-core did not answer in time" },
    "no-login-unit": { ok: false, code: 1, out: "moss-core has no login unit for this profile" },
  };
  const start = typeof p.start === "string" ? words[p.start] : undefined;
  return {
    ...(usable ? { placed: { binary: p.binary, release: p.release } } : {}),
    ...(typeof p.registered === "boolean" ? { status: { registered: p.registered, ...(typeof p.unchanged === "boolean" ? { unchanged: p.unchanged } : {}) } } : {}),
    reregistered: p.reregistered === true,
    ...(start !== undefined ? { start } : {}),
  };
}

/** How long the app waits for `engine prepare`: a placement after an install, then `autostart start`'s own wait. */
export const PREPARE_COMMAND_TIMEOUT_MS = START_COMMAND_TIMEOUT_MS + 30_000;

/** `moss-core engine prepare --app <bundle> [--build <id>] --start`, run with the app's own engine: one run instead of three or four.
 *  Undefined when it gave no answer the app can read (the app then takes the older steps). */
export async function prepareHomeEngine(cfg: LauncherConfig & { bundlePath: string; build?: string; signal?: AbortSignal }): Promise<PreparedEngine | undefined> {
  // A quit while it runs (`signal`) sends it SIGTERM: it finishes its placement and starts nothing (`gone`, like the pair's kick).
  if (cfg.signal?.aborted === true) return undefined;
  const r = await runStoppable(cfg, ["engine", "prepare", "--app", cfg.bundlePath, ...(cfg.build !== undefined ? ["--build", cfg.build] : []), "--start"], cfg.timeoutMs ?? PREPARE_COMMAND_TIMEOUT_MS, cfg.signal);
  return r.ok ? parseEnginePrepare(r.out) : undefined;
}
