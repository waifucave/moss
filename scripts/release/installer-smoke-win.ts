// The installers' smoke on a GitHub-hosted Windows runner (.github/workflows/installer-smoke.yml): both per-user NSIS installers run
// silently, each INSTALLED app started headless (`--moss-headless`: no window, no tray), the engine of the install answering on
// its endpoint with its version read over it (`moss-core status`, the CLI's own door), the app quit, the engine stopped, both
// apps uninstalled, and what is left behind PRINTED as facts (`leftover <what>: ...`). install-check.ts (the release's own step)
// already covers the silent install, the engine's `--version`, the fuses and the removal; this adds the start, the socket, the
// quit, the leftovers, and a throwaway MOSS_HOME.
//
// The engine here is started by this script (`moss-core daemon run` on a throwaway MOSS_HOME): the app's own start of the engine
// goes through the OS login item, which serves the profile's default home only, and a smoke does not register one.
//
//   bun scripts/release/installer-smoke-win.ts [--dir <the build's folder>]
//
// Refuses to run anywhere but a GitHub-hosted runner: it installs and removes programs.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installersOf, type AppKey } from "./artifacts";
import { engineFile } from "./lib";
import { windowsInstallDir } from "./install-check";

/** Why this must not run here, or undefined on a GitHub-hosted runner. */
export function hostedRunnerRefusal(env: Record<string, string | undefined>): string | undefined {
  if (env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted") return undefined;
  return "refusing to run: this installs and removes programs, and runs only on a GitHub-hosted runner (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted)";
}

/** What `moss status` prints, without its colours: `moss-core v<version> up <time> · <endpoint>`. */
export function parseStatus(out: string): { version: string; endpoint: string } | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the CLI's colour codes
  const plain = out.replace(/\u001b\[[0-9;]*m/g, "");
  const m = /moss-core v(\S+)(?: \(dev\))? up .+? · (.+)$/m.exec(plain);
  return m === null ? undefined : { version: m[1]!, endpoint: m[2]!.trim() };
}

/** The lines of `items` that name us (`moss`, any case), for a leftovers line. */
export function ours(items: readonly string[]): string[] {
  return items.filter((i) => /moss/i.test(i));
}

const APPS: Readonly<Record<AppKey, { product: string }>> = { code: { product: "MOSS Code" }, moss: { product: "MOSS" } };

function run(cmd: string[], env: Record<string, string> = {}, timeoutMs = 120_000): { status: number; out: string } {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function must(what: string, cond: boolean, detail = ""): void {
  if (!cond) throw new Error(`${what}${detail === "" ? "" : `: ${detail}`}`);
  console.log(`installer-smoke: ok: ${what}`);
}

function sleep(ms: number): void {
  Bun.sleepSync(ms);
}

/** A process this script started: its output goes to a file in the throwaway home. (Asked by pid: the script sleeps synchronously, so no exit event would be heard.) */
function start(exe: string, args: string[], env: Record<string, string>, outFile: string): { pid: number; exited: () => boolean } {
  const fd = openSync(outFile, "a");
  const child = spawn(exe, args, { env: { ...process.env, ...env }, stdio: ["ignore", fd, fd], windowsHide: true });
  child.once("error", () => {});
  closeSync(fd);
  const pid = child.pid ?? 0;
  return { pid, exited: () => { if (pid <= 0) return true; try { process.kill(pid, 0); return false; } catch { return true; } } };
}

/** The process and everything it started, ended (taskkill's tree kill). Only for a pid this script started. */
function endTree(pid: number): void {
  if (pid > 0) run(["taskkill", "/PID", String(pid), "/T", "/F"]);
}

function tail(file: string, n: number): string {
  try {
    return readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "").slice(-n).join("\n");
  } catch {
    return "(no file)";
  }
}

function list(dir: string, filter: RegExp = /moss/i): string[] {
  try {
    return readdirSync(dir).filter((n) => filter.test(n)).map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/** Every file or folder under `root` (to `depth`) whose name is ours. */
function walk(root: string, depth: number): string[] {
  const found: string[] = [];
  const visit = (dir: string, d: number): void => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      if (/moss/i.test(n)) found.push(p);
      if (d > 0) visit(p, d - 1);
    }
  };
  visit(root, depth);
  return found;
}

function csvNames(out: string): string[] {
  return out.split("\n").map((l) => l.replace(/\r/g, "").split('","')[0]!.replace(/^"/, "")).filter((l) => l !== "");
}

function leftover(what: string, items: readonly string[]): void {
  console.log(`installer-smoke: leftover ${what}: ${items.length === 0 ? "(none)" : items.length === 1 ? items[0] : `\n    ${items.join("\n    ")}`}`);
}

/** What the installs and the run left on this machine, printed as facts (a disposable runner; nothing here fails the smoke). */
function leftovers(local: string, home: string): void {
  const profile = process.env.USERPROFILE ?? "";
  const appData = process.env.APPDATA ?? "";
  const programData = process.env.ProgramData ?? "";
  const uninstallKeys = (hive: string): string[] => {
    const r = run(["reg", "query", `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, "/s", "/f", "MOSS"]);
    return r.out.split("\n").map((l) => l.replace(/\r/g, "")).filter((l) => l.startsWith("HKEY_") || /moss/i.test(l)).filter((l) => !/^End of search/i.test(l));
  };
  leftover("install folders (%LOCALAPPDATA%\\Programs)", list(join(local, "Programs")));
  leftover("install folders (Program Files)", [process.env.ProgramFiles ?? "", process.env["ProgramFiles(x86)"] ?? ""].filter((d) => d !== "").flatMap((d) => list(d)));
  leftover("files under the install folders", (["code", "moss"] as const).flatMap((k) => walk(windowsInstallDir(local, k), 1)).slice(0, 20));
  leftover("folders in %LOCALAPPDATA%", list(local));
  leftover("folders in %APPDATA%", list(appData));
  leftover("the user's MOSS home (%USERPROFILE%\\.moss)", existsSync(join(profile, ".moss")) ? [join(profile, ".moss")] : []);
  leftover("uninstall registry keys (HKCU)", uninstallKeys("HKCU"));
  leftover("uninstall registry keys (HKLM)", uninstallKeys("HKLM"));
  for (const key of ["HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"]) {
    leftover(`run entries (${key.slice(0, 4)})`, run(["reg", "query", key]).out.split("\n").map((l) => l.replace(/\r/g, "").trim()).filter((l) => /moss/i.test(l)));
  }
  leftover("registry keys named for MOSS (HKCU\\Software)", run(["reg", "query", "HKCU\\Software", "/f", "moss", "/k"]).out.split("\n").map((l) => l.replace(/\r/g, "").trim()).filter((l) => l.startsWith("HKEY_")));
  const shortcuts = [
    join(appData, "Microsoft", "Windows", "Start Menu", "Programs"), join(programData, "Microsoft", "Windows", "Start Menu", "Programs"),
    join(profile, "Desktop"), join(process.env.PUBLIC ?? "", "Desktop"),
  ].flatMap((d) => walk(d, 2));
  leftover("Start menu and desktop shortcuts", shortcuts);
  leftover("startup folder entries", walk(join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup"), 1));
  leftover("scheduled tasks", ours(csvNames(run(["schtasks", "/query", "/fo", "csv", "/nh"]).out)));
  leftover("processes still running", ours(csvNames(run(["tasklist", "/fo", "csv", "/nh"]).out)));
  leftover("the throwaway home's top level", list(home, /./));
}

/** The default home's logs, last lines of each: why an app's own start of the engine, or its pairing, did or did not work. */
function printLogs(label: string, home: string): void {
  const dir = join(home, "logs");
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".log")); } catch { /* none */ }
  if (names.length === 0) console.log(`installer-smoke: ${label}: no log files in ${dir}`);
  for (const n of names) console.log(`installer-smoke: ${label}: ${n}, last lines:\n${tail(join(dir, n), 25)}`);
}

/** MOSS started headless with no MOSS_HOME: the app puts the engine under the home, registers its login item and starts it through the OS. */
function personPath(mossDir: string, core: string, version: string, scratch: string): void {
  const profile = process.env.USERPROFILE ?? "";
  const home = join(profile, ".moss");
  const app = join(mossDir, "MOSS.exe");
  const env = { MOSS_NO_AUTOLAUNCH: "1" }; // for `moss status` only: it must not start an engine itself
  const appEnv: Record<string, string> = {};
  delete process.env.MOSS_HOME;
  const out = join(scratch, `moss-smoke-person-${process.pid}.out`);
  const proc = start(app, ["--moss-headless"], appEnv, out);
  try {
    let said: ReturnType<typeof parseStatus>;
    let lastAsk = "";
    let running = false;
    for (let i = 0; i < 120 && !running && !proc.exited(); i++) {
      sleep(1000);
      running = /"running":\s*true/.test(run([core, "autostart", "status", "--json"], env, 20_000).out);
    }
    if (running) {
      const r = run([core, "status"], env, 20_000);
      said = r.status === 0 ? parseStatus(r.out) : undefined;
      lastAsk = `exit ${r.status}: ${r.out.slice(0, 600)}`;
    }
    console.log(`installer-smoke: the person's path: the app is ${proc.exited() ? "NOT running" : "running"}; the engine ${running ? "answers on its endpoint (autostart status: running)" : "did not answer"}; moss-core status ${said === undefined ? "gave no status line" : `read version ${said.version} at ${said.endpoint}`}`);
    console.log(`installer-smoke: the app's output:\n${tail(out, 30)}`);
    printLogs("the default home", home);
    console.log(`installer-smoke: the login item after the app's start: ${ours(csvNames(run(["schtasks", "/query", "/fo", "csv", "/nh"]).out)).join(", ") || "(none)"}`);
    // The version the engine says it is, from its own log line, when the status command could not give it.
    const said2 = /moss-core (\S+) listening on/.exec(tail(join(home, "logs", "daemon.log"), 400))?.[1];
    console.log(`installer-smoke: the engine's own log says version ${said2 ?? "(no line)"}`);
    must("MOSS started headless on the default home had the engine up through the OS (a login item, the endpoint answering)", running);
    if (said === undefined) console.log("installer-smoke: FINDING: `moss-core status` over the endpoint gave no status line (see what it said above)");
    else must(`the version read over the endpoint is ${version}`, said.version === version, said.version);
  } finally {
    // Quit as a person would (`--quit`), then stop the engine through its own command, and end the app if it is still there.
    run([app, "--moss-headless", "--quit"], appEnv, 30_000);
    for (let i = 0; i < 20 && !proc.exited(); i++) sleep(1000);
    if (!proc.exited()) endTree(proc.pid);
    const stop = run([core, "daemon", "stop"], env, 60_000);
    console.log(`installer-smoke: daemon stop: ${stop.out.split("\n").slice(-2).join(" | ")}`);
    // The host task the engine started on demand (MOSS's own, from its install folder) is stopped through the OS, as the engine's stop does not name it.
    for (const task of ["\\MOSS\\moss-host", "\\MOSS\\moss-core"]) console.log(`installer-smoke: schtasks /End ${task}: ${run(["schtasks", "/End", "/TN", task]).out.split("\n")[0]}`);
    sleep(3000);
    console.log(`installer-smoke: processes of ours after the stop: ${ours(csvNames(run(["tasklist", "/fo", "csv", "/nh"]).out)).join(", ") || "(none)"}`);
    const after = run([core, "status"], env, 20_000);
    console.log(`installer-smoke: the engine after the stop: ${parseStatus(after.out) === undefined ? "not answering" : "STILL ANSWERING"}`);
  }
}

export function smokeWin(dist: string, version: string): void {
  const local = process.env.LOCALAPPDATA;
  if (local === undefined || local === "") throw new Error("no LOCALAPPDATA: a per-user install needs a user profile");
  const dirs = { code: windowsInstallDir(local, "code"), moss: windowsInstallDir(local, "moss") };
  const scratch = process.env.RUNNER_TEMP ?? process.env.TEMP ?? "";
  if (scratch === "") throw new Error("no RUNNER_TEMP");
  const home = join(scratch, `moss-smoke-home-${process.pid}`);
  mkdirSync(home, { recursive: true });
  // A default model named, as a person who has chosen one has: the engine's status answer carries it.
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: "codex-oauth/gpt-5.6-sol" } }));
  const env = { MOSS_HOME: home, MOSS_NO_AUTOLAUNCH: "1" };
  const keep: number[] = [];
  try {
    // 1. Both installers, silently (a silent install starts nothing).
    for (const key of ["code", "moss"] as const) {
      const exe = join(dist, installersOf(version, "win", key)[0]!);
      const r = run([exe, "/S"]);
      must(`${APPS[key].product}'s installer runs silently`, r.status === 0, r.out);
      const app = join(dirs[key], `${APPS[key].product}.exe`);
      for (let i = 0; i < 60 && !existsSync(app); i++) sleep(1000);
      must(`${APPS[key].product} is installed in ${dirs[key]}`, existsSync(app));
    }
    // 2a. The person's path: MOSS started headless on the DEFAULT home (%USERPROFILE%\\.moss, this runner's own and disposable) starts
    // the engine itself through the OS (a Task Scheduler task), as it does on a person's PC. A failure here is printed, not hidden.
    personPath(dirs.moss, join(dirs.code, "resources", "daemon", engineFile("win")), version, scratch);
    // 2b. The engine of the install, on the throwaway home, and its answer over its endpoint.
    const core = join(dirs.code, "resources", "daemon", engineFile("win"));
    const engine = start(core, ["daemon", "run"], env, join(home, "engine.out"));
    keep.push(engine.pid);
    let lastAsk = "";
    const asked = (): ReturnType<typeof parseStatus> => {
      const r = run([core, "status"], env, 20_000);
      lastAsk = `exit ${r.status}: ${r.out.slice(0, 600)}`;
      return r.status === 0 ? parseStatus(r.out) : undefined;
    };
    let said = asked();
    for (let i = 0; i < 90 && said === undefined && !engine.exited(); i++) { sleep(1000); said = asked(); }
    if (said === undefined) console.log(`installer-smoke: the last \`moss-core status\` said (${lastAsk})`);
    if (said === undefined) console.log(`installer-smoke: the engine's output:\n${tail(join(home, "engine.out"), 30)}`);
    must(`the installed engine answers on its endpoint (${said?.endpoint ?? "no answer"})`, said !== undefined);
    must(`the version read over the endpoint is ${version}`, said!.version === version, said!.version);
    // 3. Each installed app, started headless, alive with the engine up, then quit.
    for (const key of ["code", "moss"] as const) {
      const app = join(dirs[key], `${APPS[key].product}.exe`);
      const proc = start(app, ["--moss-headless"], env, join(home, `${key}.out`));
      keep.push(proc.pid);
      sleep(15_000);
      if (proc.exited()) console.log(`installer-smoke: ${APPS[key].product}'s output:\n${tail(join(home, `${key}.out`), 30)}`);
      must(`${APPS[key].product} started headless is still running after 15 s`, !proc.exited());
      const again = asked();
      must(`the engine still answers with ${APPS[key].product} up (version ${again?.version ?? "none"})`, again?.version === version);
      for (const log of ["app.log", "moss-app.log"]) {
        const file = join(home, "logs", log);
        if (existsSync(file)) console.log(`installer-smoke: ${APPS[key].product}'s ${log}, last lines:\n${tail(file, 12)}`);
      }
      // Quit as a person would from a second launch (`--quit`), else end it.
      run([app, "--moss-headless", "--quit"], env, 30_000);
      for (let i = 0; i < 20 && !proc.exited(); i++) sleep(1000);
      const graceful = proc.exited();
      if (!graceful) endTree(proc.pid);
      for (let i = 0; i < 10 && !proc.exited(); i++) sleep(500);
      must(`${APPS[key].product} quit (${graceful ? "by --quit" : "ended after --quit did not end it"})`, proc.exited());
    }
    // 4. The engine stopped, then both apps uninstalled (MOSS first: MOSS Code stays working), as install-check does.
    endTree(engine.pid);
    for (let i = 0; i < 10 && !engine.exited(); i++) sleep(500);
    must("the engine is stopped", engine.exited());
    for (const key of ["moss", "code"] as const) {
      const uninstaller = join(dirs[key], `Uninstall ${APPS[key].product}.exe`);
      must(`${APPS[key].product} has an uninstaller`, existsSync(uninstaller));
      // `_?=<dir>` makes the uninstaller synchronous (it otherwise copies itself aside and returns at once).
      const r = run([uninstaller, "/S", `_?=${dirs[key]}`]);
      if (r.status !== 0) console.log(`installer-smoke: the uninstaller exited ${r.status}; processes of ours then: ${ours(csvNames(run(["tasklist", "/fo", "csv", "/nh"]).out)).join(", ") || "(none)"}`);
      must(`${APPS[key].product} uninstalls silently (exit ${r.status})`, r.status === 0, r.out);
      must(`${APPS[key].product}'s app and engine are removed`, !existsSync(join(dirs[key], `${APPS[key].product}.exe`)) && !existsSync(join(dirs[key], "resources", "daemon", engineFile("win"))));
    }
    leftovers(local, home);
  } finally {
    for (const pid of keep) endTree(pid);
  }
}

if (import.meta.main) {
  const refusal = hostedRunnerRefusal(process.env);
  if (refusal !== undefined) {
    console.log(`installer-smoke: ${refusal}`);
    process.exit(2);
  }
  const argv = process.argv.slice(2);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const di = argv.indexOf("--dir");
  const dist = di >= 0 ? argv[di + 1]! : join(root, "apps", "desktop", "out", "dist");
  const version = (JSON.parse(readFileSync(join(root, "apps", "desktop", "package.json"), "utf8")) as { version: string }).version;
  try {
    smokeWin(dist, version);
  } catch (err) {
    console.log(`installer-smoke: FAILED: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
