// The installers' smoke on a GitHub-hosted Windows runner (.github/workflows/installer-smoke.yml): both per-user NSIS installers run
// silently, each INSTALLED app started headless (`--moss-headless`: no window, no tray), the engine of the install answering on
// its endpoint with its version read over it (`moss-core status`, the CLI's own door), the app quit, the engine stopped; then the
// person's path on the default home: both apps start the engine through the OS, the installer runs again over the running install (an
// upgrade), and both apps are uninstalled in both orders. An uninstaller that exits nonzero, or leaves the app's files, shortcuts or
// uninstall key, a process from its folder, the host's task on the removed app (or, after both, any task or process of MOSS) FAILS
// the smoke; what is kept on purpose (the person's home and the apps' data) is listed as such. install-check.ts (the release's own
// step) already covers the silent install, the engine's `--version`, the fuses and the removal.
//
// The engine here is started by this script (`moss-core daemon run` on a throwaway MOSS_HOME): the app's own start of the engine
// goes through the OS login item, which serves the profile's default home only, and a smoke does not register one.
//
//   bun scripts/release/installer-smoke-win.ts [--dir <the build's folder>]
//
// Refuses to run anywhere but a GitHub-hosted runner: it installs and removes programs.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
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

/** Our processes as `name|executable path` lines (PowerShell's process list, names and paths only), counted by name and folder. */
export function processSummary(lines: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const [name, path] = l.replace(/\r/g, "").split("|");
    if (name === undefined || name.trim() === "" || !/moss/i.test(name)) continue;
    const dir = path === undefined || path.trim() === "" ? "(no path)" : path.trim().replace(/[\\/][^\\/]*$/, "");
    const key = `${name.trim()} (${dir})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => `${k} x${n}`).sort();
}

/** The `<Command>` of a task's XML (`schtasks /query /xml`, which may come as UTF-16), or undefined. */
export function taskCommand(xml: string): string | undefined {
  return /<Command>([^<]*)<\/Command>/i.exec(xml.replace(/\0/g, ""))?.[1]?.trim();
}

/** Whether `path` is `folder` or inside it (Windows: no case, either separator). */
export function isInside(path: string, folder: string): boolean {
  const n = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const f = n(folder);
  return f !== "" && (n(path) === f || n(path).startsWith(`${f}\\`));
}

/** Where each installer keeps a copy of itself and electron-updater its downloads; gone with the app. */
export const UPDATER_FOLDERS = ["@waifucavemoss-desktop-updater", "@waifucavemoss-moss-updater"] as const;

/** What uninstalling keeps on purpose: the person's home (%USERPROFILE%\.moss) and the apps' own data under %APPDATA% and %LOCALAPPDATA%
 *  (never the install folders under %LOCALAPPDATA%\Programs, nor the setup's own copy, kept for the next update in %LOCALAPPDATA%\<package>-updater). */
export function keptOnPurpose(path: string, env: { profile: string; appData: string; local: string }): boolean {
  if (isInside(path, `${env.profile}\\.moss`)) return true;
  if (isInside(path, `${env.local}\\Programs`)) return false;
  if (UPDATER_FOLDERS.some((f) => isInside(path, `${env.local}\\${f}`))) return false;
  return isInside(path, env.appData) || isInside(path, env.local);
}

function ourProcessLines(): string[] {
  const r = run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'moss' } | ForEach-Object { $_.Name + '|' + $_.ExecutablePath }"], {}, 60_000);
  return r.out.split("\n").filter((l) => l.trim() !== "");
}

function ourTasks(): string[] {
  return ours(csvNames(run(["schtasks", "/query", "/fo", "csv", "/nh"]).out));
}

function hostTaskCommand(): string | undefined {
  const r = run(["schtasks", "/query", "/tn", "\\MOSS\\moss-host", "/xml"]);
  return r.status === 0 ? taskCommand(r.out) : undefined;
}

function coreTaskCommand(): string | undefined {
  const r = run(["schtasks", "/query", "/tn", "\\MOSS\\moss-core", "/xml"]);
  return r.status === 0 ? taskCommand(r.out) : undefined;
}

/** Tasks, the commands they run, and our processes, printed as one step's facts. */
function snapshot(label: string): { tasks: string[]; procs: string[]; host: string | undefined } {
  const tasks = ourTasks();
  const lines = ourProcessLines();
  const host = hostTaskCommand();
  console.log(`installer-smoke: ${label}: tasks: ${tasks.join(", ") || "(none)"}; the engine's task runs: ${coreTaskCommand() ?? "(no task)"}; the host's task runs: ${host ?? "(no task)"}`);
  const procs = processSummary(lines);
  console.log(`installer-smoke: ${label}: processes: ${procs.length === 0 ? "(none)" : `\n    ${procs.join("\n    ")}`}`);
  return { tasks, procs: lines, host };
}

/** The uninstall registry keys (HKCU) whose DisplayName is exactly `<product> <version>`. */
function uninstallKeys(product: string, version: string): string[] {
  const r = run(["reg", "query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", `${product} ${version}`, "/d", "/e"]);
  return r.out.split("\n").map((l) => l.replace(/\r/g, "").trim()).filter((l) => l.startsWith("HKEY_"));
}

function shortcutsOf(product: string): string[] {
  const appData = process.env.APPDATA ?? "";
  const profile = process.env.USERPROFILE ?? "";
  return [join(appData, "Microsoft", "Windows", "Start Menu", "Programs", `${product}.lnk`), join(profile, "Desktop", `${product}.lnk`), join(process.env.PUBLIC ?? "", "Desktop", `${product}.lnk`)].filter((p) => existsSync(p));
}

/** What the installers' hooks wrote to the home's log (packaging/windows/*.nsh), and the apps' records under the home (which install
 *  the host's definition is chosen from: program, folder, release). */
function hookLog(step: string): void {
  const home = join(process.env.USERPROFILE ?? "", ".moss");
  console.log(`installer-smoke: ${step}: the hooks' log (installer-hooks.log), last lines:\n${tail(join(home, "logs", "installer-hooks.log"), 8)}`);
  for (const n of list(join(home, "apps"), /\.json$/)) {
    try {
      const r = JSON.parse(readFileSync(n, "utf8")) as { program?: string; bundlePath?: string; release?: string };
      console.log(`installer-smoke: ${step}: the app record ${n}: program ${r.program}, folder ${r.bundlePath}, release ${r.release}`);
    } catch { console.log(`installer-smoke: ${step}: the app record ${n} does not parse`); }
  }
}

/** An app's uninstaller run the way its own stub and electron-builder's upgrade run it: copied out of the install folder, `/S _?=<folder>`, waited for. */
function uninstall(key: AppKey, dirs: Record<AppKey, string>, version: string, scratch: string, step: string, failures: string[]): void {
  const product = APPS[key].product;
  const other: AppKey = key === "moss" ? "code" : "moss";
  const otherInstalled = existsSync(join(dirs[other], `${APPS[other].product}.exe`));
  const uninstaller = join(dirs[key], `Uninstall ${product}.exe`);
  must(`${product} has an uninstaller`, existsSync(uninstaller));
  const before = snapshot(`${step}, before ${product}'s uninstaller`);
  // Whether either app itself still runs as the uninstaller starts (it changes what the uninstaller faces).
  const appsUp = (["moss", "code"] as const).filter((k) => before.procs.some((l) => isInside(l.split("|")[1] ?? "", join(dirs[k], `${APPS[k].product}.exe`))));
  console.log(`installer-smoke: ${step}: as ${product}'s uninstaller starts, ${appsUp.length === 0 ? "neither app is running" : `${appsUp.map((k) => `${APPS[k].product}.exe`).join(" and ")} IS RUNNING${appsUp.includes("code") ? " (MOSS Code.exe is also the host's program, --moss-program=host)" : ""}`}`);
  const copyDir = join(scratch, `moss-smoke-un-${key}-${process.pid}-${Date.now()}`);
  mkdirSync(copyDir, { recursive: true });
  const copy = join(copyDir, "Un.exe");
  copyFileSync(uninstaller, copy);
  const t0 = Date.now();
  const r = run([copy, "/S", `_?=${dirs[key]}`], {}, 300_000);
  const secs = Math.round((Date.now() - t0) / 1000);
  // Hosts the engine started leave by themselves soon after it; a bounded wait before anything counts as left running.
  const leftIn = (): string[] => ourProcessLines().filter((l) => isInside(l.split("|")[1] ?? "", dirs[key]));
  for (let i = 0; i < 30 && leftIn().length > 0; i++) sleep(1000);
  const after = snapshot(`${step}, after ${product}'s uninstaller`);
  const files = existsSync(dirs[key]) ? walk(dirs[key], 1) : [];
  const folder = existsSync(dirs[key]);
  const shortcuts = shortcutsOf(product);
  const keys = uninstallKeys(product, version);
  console.log(`installer-smoke: ${step}: ${product}'s uninstaller exited ${r.status} after ${secs} s${r.out === "" ? "" : `: ${r.out.slice(0, 300)}`}; its folder ${folder ? `is STILL THERE (${files.length} item(s)${files.length > 0 ? `: ${files.slice(0, 8).join(", ")}` : ""})` : "is gone"}; shortcuts: ${shortcuts.join(", ") || "(none)"}; uninstall key: ${keys.join(", ") || "(none)"}`);
  hookLog(step);
  // Which mechanism stopped the engine's processes: the engine's own command (autostart stop or remove), or the uninstaller's fallback
  // that ends, after 20 s, what still runs from the home's engine folder. The fallback is a FINDING until the command does it alone.
  const ended = [...tail(join(process.env.USERPROFILE ?? "", ".moss", "logs", "installer-hooks.log"), 8).matchAll(/still running after 20 s, ended: (\d+)/g)].pop()?.[1];
  if (ended === undefined) console.log(`installer-smoke: ${step}: the engine's processes: no fallback line in the hooks' log (the command alone, or no hook ran)`);
  else if (ended === "0") console.log(`installer-smoke: ${step}: the engine's processes: stopped by autostart stop/remove (the fallback ended none)`);
  else console.log(`installer-smoke: FINDING: ${step}: the engine's processes: ${ended} ended by the uninstaller's fallback after 20 s, not by autostart stop/remove`);
  const fail = (what: string) => { failures.push(`${step}: ${what}`); console.log(`installer-smoke: FAILURE: ${step}: ${what}`); };
  if (r.status !== 0) fail(`${product}'s uninstaller exited ${r.status}`);
  if (folder) fail(`${product}'s install folder remains after its uninstaller (${dirs[key]})`);
  if (shortcuts.length > 0) fail(`${product}'s shortcuts remain: ${shortcuts.join(", ")}`);
  if (keys.length > 0) fail(`${product}'s uninstall key remains: ${keys.join(", ")}`);
  const inside = after.procs.filter((l) => isInside(l.split("|")[1] ?? "", dirs[key]));
  if (inside.length > 0) fail(`processes still run from ${product}'s folder: ${processSummary(inside).join(", ")}`);
  if (otherInstalled) {
    // The app that stays keeps login start: the engine's task, and the host's task now running ITS copy.
    if (!after.tasks.some((t) => /\\MOSS\\moss-core$/i.test(t))) fail(`the engine's task is gone though ${APPS[other].product} stays`);
    if (after.host === undefined) fail(`the host's task is gone though ${APPS[other].product} stays`);
    else if (!isInside(after.host, dirs[other])) fail(`the host's task runs ${after.host}, not ${APPS[other].product}'s copy (${dirs[other]})`);
    const core = coreTaskCommand();
    if (core !== undefined && isInside(core, dirs[key])) fail(`the engine's task runs ${core}, inside the removed ${product}'s folder`);
  } else {
    // The last app: nothing of MOSS runs and no task is left (the engine's helpers get a bounded wait to leave).
    for (let i = 0; i < 45 && (ourTasks().length > 0 || ourProcessLines().length > 0); i++) sleep(1000);
    const tasks = ourTasks();
    const procs = processSummary(ourProcessLines());
    console.log(`installer-smoke: ${step}: after the last app's uninstaller (and up to 45 s more): tasks: ${tasks.join(", ") || "(none)"}; processes: ${procs.join(", ") || "(none)"}`);
    if (tasks.length > 0) fail(`scheduled tasks remain after both uninstalls: ${tasks.join(", ")}`);
    if (procs.length > 0) fail(`processes still running after both uninstalls: ${procs.join(", ")}`);
  }
}

/** An installed app started headless on the default home, until the engine answers through the OS (or 120 s), then quit as a person does. */
function startAndQuit(key: AppKey, dirs: Record<AppKey, string>, version: string, scratch: string, step: string): { running: boolean; version?: string; answeredOn?: string } {
  const product = APPS[key].product;
  const core = join(dirs[key], "resources", "daemon", engineFile("win"));
  const app = join(dirs[key], `${product}.exe`);
  const env = { MOSS_NO_AUTOLAUNCH: "1" }; // for `moss status` only: it must not start an engine itself
  const out = join(scratch, `moss-smoke-person-${key}-${process.pid}-${Date.now()}.out`);
  const proc = start(app, ["--moss-headless"], {}, out);
  let said: ReturnType<typeof parseStatus> = undefined;
  let answeredOn: string | undefined;
  let running = false;
  try {
    for (let i = 0; i < 120 && !running && !proc.exited(); i++) {
      sleep(1000);
      running = /"running":\s*true/.test(run([core, "autostart", "status", "--json"], env, 20_000).out);
    }
    if (running) {
      // The engine has only just answered: its first seconds may refuse a look. Tried for up to 30 s; a try that gave no status line
      // is printed (exit code and its last lines), so a status that never comes says why.
      const askedAt = Date.now();
      for (let t = 1; t <= 10 && said === undefined; t++) {
        const r = run([core, "status"], env, 20_000);
        said = r.status === 0 ? parseStatus(r.out) : undefined;
        if (said !== undefined) answeredOn = `on try ${t} of 10, after about ${Math.max(1, Math.round((Date.now() - askedAt) / 1000))} s`;
        if (said === undefined) { console.log(`installer-smoke: ${step}: \`moss-core status\` try ${t} gave no status line (exit ${r.status}): ${r.out.trim().split(/\r?\n/).slice(-4).join(" | ").slice(0, 400)}`); sleep(3000); }
      }
    }
    // The app writes its record under the home at its launch (the host's definition is chosen from those records).
    for (let i = 0; i < 20 && !existsSync(join(process.env.USERPROFILE ?? "", ".moss", "apps", `${key}.json`)); i++) sleep(1000);
    console.log(`installer-smoke: ${step}: ${product} is ${proc.exited() ? "NOT running" : "running"}; the engine ${running ? "answers on its endpoint" : "did not answer"}; moss-core status ${said === undefined ? "gave no status line" : `read version ${said.version}`}; its record under the home ${existsSync(join(process.env.USERPROFILE ?? "", ".moss", "apps", `${key}.json`)) ? "is there" : "is MISSING"}`);
    if (!running) console.log(`installer-smoke: ${step}: ${product}'s output:\n${tail(out, 30)}`);
  } finally {
    run([app, "--moss-headless", "--quit"], {}, 30_000);
    for (let i = 0; i < 20 && !proc.exited(); i++) sleep(1000);
    if (!proc.exited()) { console.log(`installer-smoke: FINDING: ${product} did not leave on --quit within 20 s; ended by this script`); endTree(proc.pid); }
    sleep(3000);
  }
  return { running, ...(said ? { version: said.version } : {}), ...(answeredOn ? { answeredOn } : {}) };
}

/** One app's installer, silently; true when it exited 0 and the app is in its folder. */
function install(key: AppKey, dist: string, dirs: Record<AppKey, string>, version: string): { status: number; out: string; secs: number } {
  const exe = join(dist, installersOf(version, "win", key)[0]!);
  const t0 = Date.now();
  const r = run([exe, "/S"], {}, 300_000);
  const app = join(dirs[key], `${APPS[key].product}.exe`);
  for (let i = 0; i < 60 && !existsSync(app); i++) sleep(1000);
  return { ...r, secs: Math.round((Date.now() - t0) / 1000) };
}

/** The person's path on the DEFAULT home (%USERPROFILE%\.moss, this runner's own and disposable): both apps started headless with no
 *  MOSS_HOME (each puts the engine under the home and starts it through the OS), quit; the installer run again over the install with the
 *  engine running (an upgrade); then both uninstalled as a person does, in one order, both installed again and uninstalled in the other. */
function personPath(dist: string, dirs: Record<AppKey, string>, local: string, version: string, scratch: string, throwawayHome: string): void {
  const profile = process.env.USERPROFILE ?? "";
  const home = join(profile, ".moss");
  const core = join(dirs.code, "resources", "daemon", engineFile("win"));
  const env = { MOSS_NO_AUTOLAUNCH: "1" };
  delete process.env.MOSS_HOME;
  const failures: string[] = [];
  const fail = (what: string) => { failures.push(what); console.log(`installer-smoke: FAILURE: ${what}`); };

  // 1. MOSS, then MOSS Code, each started headless on the default home and quit; the engine and the host are left running, as a person leaves them.
  const first = startAndQuit("moss", dirs, version, scratch, "the person's path");
  printLogs("the default home", home);
  const said2 = /moss-core (\S+) listening on/.exec(tail(join(home, "logs", "daemon.log"), 400))?.[1];
  console.log(`installer-smoke: the engine's own log says version ${said2 ?? "(no line)"}`);
  must("MOSS started headless on the default home had the engine up through the OS (a login item, the endpoint answering)", first.running);
  must(`\`moss-core status\` over the endpoint gives a status line on the fresh default home${first.answeredOn ? ` (${first.answeredOn})` : ""}`, first.version !== undefined);
  must(`the version read over the endpoint is ${version}`, first.version === version, first.version);
  const second = startAndQuit("code", dirs, version, scratch, "the person's path");
  must("MOSS Code started headless on the same home finds the engine answering", second.running);

  // 2. An upgrade: MOSS's installer run again over the install while the engine (and the host) run. electron-builder's installer runs
  // the old uninstaller with --updated; the engine is stopped first (`autostart stop`, login start kept), and the app starts it again.
  const beforeUpdate = snapshot("the upgrade, before MOSS's installer runs again");
  const engineBefore = beforeUpdate.procs.filter((l) => /^moss-core\.exe\|/i.test(l)).length;
  const up = install("moss", dist, dirs, version);
  const afterUpdate = snapshot("the upgrade, after MOSS's installer ran again");
  const answers = /"running":\s*true/.test(run([core, "autostart", "status", "--json"], env, 20_000).out);
  hookLog("the upgrade");
  console.log(`installer-smoke: the upgrade: MOSS's installer exited ${up.status} after ${up.secs} s${up.out === "" ? "" : `: ${up.out.slice(0, 300)}`}; moss-core processes before ${engineBefore}, after ${afterUpdate.procs.filter((l) => /^moss-core\.exe\|/i.test(l)).length}; the engine ${answers ? "still answers" : "is stopped"}`);
  if (up.status !== 0) fail(`the upgrade: MOSS's installer over a running install exited ${up.status}`);
  if (!existsSync(join(dirs.moss, "MOSS.exe"))) fail("the upgrade: MOSS.exe is missing after the installer ran again");
  const again = startAndQuit("moss", dirs, version, scratch, "the upgrade, MOSS started again");
  if (!again.running || again.version !== version) fail(`the upgrade: MOSS started after it did not bring the engine up at ${version} (running ${again.running}, version ${again.version ?? "none"})`);

  // 3. Order one: MOSS's uninstaller, then MOSS Code's.
  uninstall("moss", dirs, version, scratch, "order 1 (MOSS first)", failures);
  uninstall("code", dirs, version, scratch, "order 1 (MOSS Code second)", failures);

  // 4. Order two: both installed again, MOSS Code started (the host's task then runs MOSS Code's own executable), MOSS Code's uninstaller, then MOSS's.
  for (const key of ["code", "moss"] as const) {
    const r = install(key, dist, dirs, version);
    must(`${APPS[key].product} is installed again (exit ${r.status})`, r.status === 0 && existsSync(join(dirs[key], `${APPS[key].product}.exe`)), r.out);
  }
  const third = startAndQuit("code", dirs, version, scratch, "order 2");
  must("MOSS Code started headless on the default home had the engine up through the OS", third.running);
  uninstall("code", dirs, version, scratch, "order 2 (MOSS Code first)", failures);
  uninstall("moss", dirs, version, scratch, "order 2 (MOSS second)", failures);

  leftovers(local, throwawayHome);
  // What uninstalling keeps on purpose: the person's home and the apps' own data (never deleted by an uninstaller).
  const appData = process.env.APPDATA ?? "";
  const kept = [...(existsSync(home) ? [home] : []), ...list(appData), ...list(local).filter((p) => !isInside(p, join(local, "Programs")))]
    .filter((p) => keptOnPurpose(p, { profile, appData, local }));
  for (const k of kept) console.log(`installer-smoke: KEPT ON PURPOSE: ${k}`);
  for (const f of UPDATER_FOLDERS) if (existsSync(join(local, f))) fail(`${f} is left in %LOCALAPPDATA% after the uninstalls: the setup's own copy is in it`);
  if (!existsSync(home)) fail("the person's home (%USERPROFILE%\\.moss) is gone after the uninstalls: an uninstaller must never delete it");
  console.log(`installer-smoke: the person's path ended with ${failures.length} failure(s)`);
  if (failures.length > 0) throw new Error(`the person's path: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
}

export function smokeWin(dist: string, version: string): void {
  const local = process.env.LOCALAPPDATA;
  if (local === undefined || local === "") throw new Error("no LOCALAPPDATA: a per-user install needs a user profile");
  const dirs = { code: windowsInstallDir(local, "code"), moss: windowsInstallDir(local, "moss") };
  const scratch = process.env.RUNNER_TEMP ?? process.env.TEMP ?? "";
  if (scratch === "") throw new Error("no RUNNER_TEMP");
  const home = join(scratch, `moss-smoke-home-${process.pid}`);
  mkdirSync(home, { recursive: true });
  // A fresh home: no settings, no default model. `moss-core status` has to answer on it.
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
      // The screen helper and its notices, beside the engine (the engine looks for it there).
      const daemon = join(dirs[key], "resources", "daemon");
      const screen = join(daemon, "moss-screen.exe");
      const notices = join(daemon, "moss-screen-THIRD-PARTY-NOTICES.txt");
      must(`${APPS[key].product}: moss-screen.exe is installed beside the engine, with its notices`, existsSync(screen) && existsSync(notices));
      console.log(`installer-smoke: [screen] installed ${screen}: ${statSync(screen).size} bytes, notices ${statSync(notices).size} bytes`);
    }
    // (the person's path comes last: it is the uninstall)
    // 2a. The person's path: MOSS started headless on the DEFAULT home (%USERPROFILE%\\.moss, this runner's own and disposable) starts
    // the engine itself through the OS (a Task Scheduler task), as it does on a person's PC. A failure here is printed, not hidden.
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
    // 4. The throwaway engine stopped (by the pid this script started), then the person's path: the app starts the engine itself on the default
    // home, is quit, and both apps are uninstalled as a person does, with everything printed.
    endTree(engine.pid);
    for (let i = 0; i < 10 && !engine.exited(); i++) sleep(500);
    must("the throwaway engine is stopped", engine.exited());
    personPath(dist, dirs, local, version, scratch, home);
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
