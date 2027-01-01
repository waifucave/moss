// CI's install-and-remove of the built installers (the release wave, lane RP), on the runner that built them: the Linux packages have
// theirs in the packages job (dpkg and dnf); this does macOS (each dmg mounted read-only, its app copied out, checked and removed)
// and Windows (each per-user NSIS installer run silently, the engine run from the install, the apps removed one at a time). Both
// apps are installed together, and removing one must leave the other working (spec §3.1). Nothing here is signed, opened as an app
// or registered: a disposable runner is its only target, and a Mac or a Windows PC of a person is never one.
//
//   bun scripts/release/install-check.ts mac|win [--dir <the build's folder>] [--part <a part of win's rows>]
//
// Without --part every row runs, one after another (release.yml, and by hand). ci.yml runs the Windows rows side by side, a
// runner to a part (WIN_PARTS): a part of its own installs what it starts from, and those installs print no "ok" row.
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { check as askProgram } from "../craft/program-check";
import { engineFile } from "./lib";
import { launcherProblem } from "../../packages/core/src/fence/windows-launcher";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { oneCopyPipe } from "../../packages/core/src/update/one-copy";
import { installersOf, type AppKey } from "./artifacts";
import { hostedRunnerRefusal, parseStatus } from "./installer-smoke-win";
import { HOST_HELPER, HOST_TREE_DIR, hostExecutableName } from "./two-apps";
import { mountDmg, unmountDmg, type Runner } from "./disk-image";

const APPS: Readonly<Record<AppKey, { product: string; identifier: string }>> = {
  code: { product: "MOSS Code", identifier: "com.waifucave.moss.code" },
  moss: { product: "MOSS", identifier: "com.waifucave.moss" },
};

function run(cmd: string[], env: Record<string, string> = {}): { status: number; out: string } {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

/** fuse-check.ts over the given binaries: one line each, a "no" fails the install check. */
function fuses(label: string, targets: string[]): void {
  const r = run([process.execPath, join(import.meta.dir, "fuse-check.ts"), label, ...targets]);
  console.log(r.out);
  must(`${label}: the fuses are off in every packaged binary`, r.status === 0, r.out);
}

/** A bot's OfficeOpen on the installed engine, with no panel (installed-office-check.ts, a process of its own: the stand-in model answers there). */
function officeOpens(label: string, core: string): void {
  const r = run([process.execPath, join(import.meta.dir, "installed-office-check.ts"), label, core]);
  console.log(r.out);
  must(`${label}: the installed program opens a document for a bot`, r.status === 0);
}

/** `run` as a disk-image runner: whether the command worked and, if not, its exit code and first line (as name-scan.ts's `shWhy` says it). */
const diskImageRunner: Runner = (cmd) => {
  const r = run(cmd);
  const first = r.out.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  return { ok: r.status === 0, why: r.status === 0 ? "" : `${cmd[0]} exit ${r.status}${first !== "" ? `: ${first.slice(0, 200)}` : ""}` };
};

function must(what: string, cond: boolean, detail = ""): void {
  if (!cond) throw new Error(`${what}${detail === "" ? "" : `: ${detail}`}`);
  console.log(`install-check: ok: ${what}`);
}

/** The engine run from an installed app answers `--version` as the release's (in a home of its own). */
function engineSays(core: string, version: string): void {
  const home = mkdtempSync(join(tmpdir(), "moss-install-check-home-"));
  try {
    const r = run([core, "--version"], { MOSS_HOME: home });
    must(`${core} --version`, r.status === 0 && r.out === `moss ${version}`, r.out);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Whether an engine of this release answers `status` for `home` within `seconds`. An engine started here has the environment of
 *  a person's own: a release build refuses to start under a test's keychain variables, which is why only a disposable runner may. */
async function engineUp(core: string, home: string, version: string, seconds: number): Promise<boolean> {
  for (const until = Date.now() + seconds * 1000; ; await Bun.sleep(3_000)) {
    const r = spawnSync(core, ["status"], { encoding: "utf8", timeout: 15_000, windowsHide: true, env: { ...process.env, MOSS_HOME: home, MOSS_NO_AUTOLAUNCH: "1" } });
    if (r.status === 0 && parseStatus(r.stdout)?.version === version) return true;
    if (Date.now() >= until) return false;
  }
}

const tailOf = (file: string, lines = 40): string => `${file}:\n${existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).slice(-lines).join("\n") : "(none)"}`;

/** A plugin the engine of `home` turned away: what a file it cannot take (one with two names, say) would leave in its log. */
function refusesNothing(what: string, home: string): void {
  const file = join(home, "logs", "daemon.log");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.includes("bundled plugin refused")) : [];
  must(`${what} takes every bundled plugin`, existsSync(file) && lines.length === 0, existsSync(file) ? lines.slice(0, 5).join("\n") : `no ${file}`);
}

/** Use the installed executable as the bot's script worker, with the same launcher and bridge as a packaged session. */
function checkWindowsScriptWorker(engine: string, product: string): void {
  const home = mkdtempSync(join(tmpdir(), "moss-installed-worker-"));
  try {
    const env = { ...process.env, MOSS_HOME: home };
    const bare = spawnSync(engine, ["__runtime-workflow-worker", "--bridge"], { encoding: "utf8", windowsHide: true, env });
    must(`${product}'s script worker refuses a bare start`, bare.status === 77 && bare.stdout === "", bare.stderr);
    const worker = spawnSync(process.execPath, ["test", "test/fence/win-driver.e2e.test.ts"], {
      cwd: join(import.meta.dir, "..", "..", "packages", "core"), encoding: "utf8", windowsHide: true,
      env: { ...env, MOSS_WIN_RUNTIME_E2E: "1", MOSS_TEST_INSTALLED_CORE: engine },
    });
    const out = `${worker.stdout ?? ""}\n${worker.stderr ?? ""}`;
    must(`${product}'s installed script worker reads both files inside the AppContainer`, worker.status === 0 && out.includes(`Installed script worker read both files from ${engine}`), out);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export function checkMac(dist: string, version: string): void {
  const work = mkdtempSync(join(tmpdir(), "moss-install-check-mac-"));
  try {
    for (const [key, app] of Object.entries(APPS) as Array<[AppKey, (typeof APPS)[AppKey]]>) {
      const dmg = join(dist, installersOf(version, "mac", key).find((n) => n.endsWith(".dmg"))!);
      const mount = join(work, `mount-${key}`);
      mkdirSync(mount);
      // Read-only, not browsable, never opened: mounted and detached in this step.
      const attached = mountDmg(dmg, mount, diskImageRunner);
      must(`${dmg} mounts read-only`, attached.ok, attached.tries > 1 ? `${attached.why}; ${attached.tries} tries` : attached.why);
      console.log(`install-check: ${app.product}'s dmg mounted read-only and not browsable with ${attached.tool === "diskutil" ? "diskutil image attach" : "hdiutil attach (diskutil image did not mount it here)"}`);
      try {
        const bundle = join(mount, `${app.product}.app`);
        must(`${app.product}.app is in its dmg`, existsSync(join(bundle, "Contents", "Info.plist")));
        // "Installed": copied out of the dmg to a folder of this run's own (never /Applications), checked there, and removed.
        const installed = join(work, `Applications-${key}`);
        mkdirSync(installed);
        must(`${app.product}.app copies out of the dmg`, run(["ditto", bundle, join(installed, `${app.product}.app`)]).status === 0);
        const copy = join(installed, `${app.product}.app`);
        const id = run(["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", join(copy, "Contents", "Info.plist")]).out;
        must(`${app.product}.app is ${app.identifier}`, id === app.identifier, id);
        must(`${app.product}.app carries the engine, the bundled tree and the host helper`, [`Contents/Resources/daemon/${engineFile("mac")}`, "Contents/Resources/plugins/moss/moss.json", `Contents/Frameworks/${HOST_HELPER}/Contents/Info.plist`].every((f) => existsSync(join(copy, f))));
        engineSays(join(copy, "Contents", "Resources", "daemon", engineFile("mac")), version);
        // The voice plugin's own program for a Mac (moss/system-voice): in the app, startable, and it knows which languages macOS writes down.
        const voice = run([join(copy, "Contents/Resources/plugins/moss/plugins/system-voice/bin/moss-voice"), "ready"]);
        must(`${app.product}.app carries this Mac's voice, and it starts`, voice.status === 0 && /"languages":\["/.test(voice.out), voice.out.slice(0, 200));
        // The fuses in the packaged binary (the Electron Framework inside the app, and in the host helper the app carries): not started from here.
        fuses(`mac-fuses`, [copy, join(copy, "Contents", "Frameworks", HOST_HELPER)]);
        // An unsigned build's engine runs no plugin (it asks for MOSS's team on the plugin Bun), so the installed program is asked itself, for what bots ask of it.
        if (key === "moss") {
          askProgram("wordcraft", join(copy, "Contents", "Resources", "plugins", "office", "editors", "wordcraft-cli", "wordcraft-cli"), (l) => console.log(`install-check: dmg: ${l}`));
          console.log("install-check: ok: dmg: the installed program opens, edits and prints a document");
        }
        rmSync(installed, { recursive: true, force: true });
        must(`${app.product}.app is removed`, !existsSync(copy));
      } finally {
        const gone = unmountDmg(mount, diskImageRunner);
        if (!gone.ok) console.error(`install-check: ${app.product}'s dmg stays mounted: ${gone.why}`);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The folder electron-builder's per-user NSIS installer makes: the app's package name without the slash. */
export function windowsInstallFolder(key: AppKey): string {
  const dir = key === "code" ? "desktop" : "moss";
  const name = (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", dir, "package.json"), "utf8")) as { name: string }).name;
  return name.replace("/", "");
}

/** A per-user NSIS install lives under %LOCALAPPDATA%\Programs\<package name>. */
export function windowsInstallDir(localAppData: string, key: AppKey): string {
  return join(localAppData, "Programs", windowsInstallFolder(key));
}

/** For a failed install: what is in the per-user Programs folder and the usual machine-wide ones. */
function whereIs(local: string, product: string): string {
  const roots = [join(local, "Programs"), process.env.ProgramFiles ?? "", process.env["ProgramFiles(x86)"] ?? "", local].filter((r) => r !== "");
  return roots.map((r) => `${r}: ${existsSync(r) ? readdirSync(r).filter((n) => /moss/i.test(n) || r === join(local, "Programs")).join(", ") || "(none)" : "(missing)"}`).join("; ") + ` [${product}]`;
}

/** What an app's folder holds: one digest over every file's path and bytes, and how many of its files have a second name. */
function holds(dir: string): { digest: string; second: number; bytes: number; whole: number } {
  const all = createHash("sha256");
  let second = 0, bytes = 0, whole = 0;
  for (const rel of (readdirSync(dir, { recursive: true }) as string[]).sort()) {
    // What an ended step left beside a file has its own row (`leftOver`).
    if (rel.endsWith(".moss-one")) continue;
    const st = lstatSync(join(dir, rel));
    if (!st.isFile()) continue;
    whole += st.size;
    if (st.nlink > 1) {
      second++;
      bytes += st.size;
    }
    all.update(`${rel}\0${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}\0`);
  }
  return { digest: all.digest("hex"), second, bytes, whole };
}

const secondNames = (dir: string): number => (readdirSync(dir, { recursive: true }) as string[]).filter((rel) => {
  const st = lstatSync(join(dir, rel), { throwIfNoEntry: false });
  return st?.isFile() === true && st.nlink > 1;
}).length;

const leftOver = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).filter((rel) => rel.endsWith(".moss-one"));

const powershell = (script: string): string => run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script]).out;

/** The one-copy steps that run now, each with its priority and its window (0: none). */
function stepsRunning(): Array<{ pid: number; priority: string; window: string }> {
  const out = powershell("Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-core.exe' -and $_.CommandLine -like '* engine one-copy --other *' } | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p) { '{0} {1} {2}' -f $p.Id, $p.PriorityClass, [int64]$p.MainWindowHandle } }");
  return out.split(/\r?\n/).flatMap((l) => {
    const m = /^(\d+) (\S+) (-?\d+)$/.exec(l.trim());
    return m === null ? [] : [{ pid: Number(m[1]), priority: m[2]!, window: m[3]! }];
  });
}

/** The line each step that ended has added to the home's log. */
function stepLines(): string[] {
  const log = join(homedir(), ".moss", "logs", "installer-hooks.log");
  return existsSync(log) ? readFileSync(log, "utf8").split(/\r?\n/).filter((l) => l.includes("moss-core engine one-copy:")) : [];
}

/** Waits for the step a setup started: it has added its line (there were `before`) and no step runs. */
function stepEnds(before: number): void {
  for (const until = Date.now() + 15 * 60_000; stepLines().length <= before || stepsRunning().length > 0; Bun.sleepSync(3_000)) {
    if (Date.now() > until) must("the setup's one-copy step ends and says so", false, `${stepsRunning().length} running, ${stepLines().length - before} new lines`);
  }
}

/** Fewer second names than this is not "kept once": the shared files of 16 KiB and more are over a thousand. */
const ONE_COPY_MOST = 1000;

/** Windows' rows in the order a whole run takes them: both apps installed and looked at, the one copy's three sets, both removed. */
export const WIN_SECTIONS = ["installed", "one-copy-over", "one-copy-step", "one-copy-alone", "removed"] as const;
export type WinSection = (typeof WIN_SECTIONS)[number];
type OneCopySection = Extract<WinSection, `one-copy-${string}`>;

/** What one runner takes (`--part`). Every section is in exactly one part. */
export const WIN_PARTS = {
  rest: ["installed", "removed"],
  /** A setup run over an installed app, with the other's engine running or other bytes in a shared file. */
  "one-copy-over": ["one-copy-over"],
  /** The setup's step while it still runs: another setup, a removal, its end halfway, a held name, a started app. */
  "one-copy-step": ["one-copy-step"],
  /** One app alone, another drive, and the engine an app puts under the home. */
  "one-copy-alone": ["one-copy-alone"],
} as const satisfies Record<string, readonly WinSection[]>;
export type WinPart = keyof typeof WIN_PARTS;

export const winSections = (part?: WinPart): readonly WinSection[] => (part === undefined ? WIN_SECTIONS : WIN_PARTS[part]);

/** As `must`, for what a part sets up for itself: it fails as loudly and is no row of the check. */
function need(what: string, cond: boolean, detail = ""): void {
  if (!cond) throw new Error(`set up: ${what}${detail === "" ? "" : `: ${detail}`}`);
}

/**
 * What both apps carry is kept once (`engine one-copy`, which a setup starts and does not wait for). The sections don't build
 * on each other: each starts with both installed, MOSS after MOSS Code, and MOSS's step ended, and leaves both installed.
 * A setup run over an installed app is what a repair and an update both do.
 */
async function checkOneCopy(dist: string, version: string, dirs: Record<AppKey, string>, sections: readonly OneCopySection[], stepsReady: boolean): Promise<void> {
  const setup = (key: AppKey) => join(dist, installersOf(version, "win", key)[0]!);
  const engine = (key: AppKey) => join(dirs[key], "resources", "daemon", engineFile("win"));
  /** The setup alone, to its end: its step may still run. The seconds it took. */
  const setUp = (key: AppKey, to?: string, say: typeof must = must): number => {
    const from = performance.now();
    const r = run([setup(key), "/S", ...(to === undefined ? [] : [`/D=${to}`])]);
    say(`${APPS[key].product}'s installer runs silently`, r.status === 0, r.out);
    const exe = join(to ?? dirs[key], `${APPS[key].product}.exe`);
    for (let i = 0; i < 60 && !existsSync(exe); i++) Bun.sleepSync(1000);
    say(`${APPS[key].product} is installed in ${to ?? dirs[key]}`, existsSync(exe));
    return (performance.now() - from) / 1000;
  };
  const install = (key: AppKey, to?: string, say: typeof must = must) => {
    const before = stepLines().length;
    setUp(key, to, say);
    if (existsSync(engine(key === "code" ? "moss" : "code"))) stepEnds(before);
  };
  const remove = (key: AppKey, at = dirs[key]) => {
    const r = run([join(at, `Uninstall ${APPS[key].product}.exe`), "/S", `_?=${at}`]);
    must(`${APPS[key].product} uninstalls silently`, r.status === 0, r.out);
    must(`${APPS[key].product}'s program and engine are gone`, !existsSync(join(at, `${APPS[key].product}.exe`)) && !existsSync(join(at, "resources", "daemon", engineFile("win"))));
    rmSync(at, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  };
  const once = (what: string, key: AppKey) => {
    const { second, bytes, whole } = holds(dirs[key]);
    const mb = (n: number) => `${(n / 1e6).toFixed(0)} MB`;
    console.log(`install-check: one copy, ${what}: ${second} files of ${APPS[key].product} have a second name (${mb(bytes)} of its ${mb(whole)})`);
    must(`${what}: what both apps carry is kept once`, second > ONE_COPY_MOST, `${second} files with a second name`);
  };
  /** Runs `step` while `key`'s engine runs from its app folder; the engine still answers after it. */
  const beside = async (key: AppKey, step: () => void) => {
    const home = mkdtempSync(join(tmpdir(), "moss-one-copy-"));
    const said = join(home, "run.out"), out = openSync(said, "a");
    const running = Bun.spawn([engine(key), "daemon", "run"], { cwd: home, env: { ...process.env, ...USAGE_INERT_ENV, MOSS_HOME: home, MOSS_NO_AUTOLAUNCH: "1" }, stdout: out, stderr: out });
    try {
      must(`${APPS[key].product}'s engine runs and answers`, await engineUp(engine(key), home, version, 90), tailOf(said));
      step();
      const up = await engineUp(engine(key), home, version, 30);
      must(`${APPS[key].product}'s engine still runs and answers after the other's install`, running.exitCode === null && up, tailOf(said));
      refusesNothing(`${APPS[key].product}'s engine, running from files with two names,`, home);
    } finally {
      running.kill();
      await running.exited;
      closeSync(out);
      await Bun.sleep(3_000);
      rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  };

  const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

  const over = async () => {
    once("MOSS installed after MOSS Code", "moss");
    const code = holds(dirs.code).digest;
    await beside("code", () => install("moss"));
    once("MOSS installed again over itself", "moss");
    must("MOSS Code's files are as they were", holds(dirs.code).digest === code);
    const moss = holds(dirs.moss).digest;
    await beside("moss", () => install("code"));
    once("MOSS Code installed again over itself", "code");
    must("MOSS's files are as they were", holds(dirs.moss).digest === moss);
    // A setup run over the same version writes the same bytes, so a write INTO a second name would not show above. Other bytes
    // are put into shared files first (every name of such a file holds them), and the setup over one app must leave them in the
    // other: one Electron file and one plugin program the archive brings, one of the background host's (MOSS Code's own file of
    // that name), and one the setup extracts on its own where the build has any.
    const own = (key: AppKey) => {
      const plain = (readdirSync(dirs[key], { recursive: true }) as string[]).find((rel) => /\.(avi|mov|m4v|mp4|m4p|qt|mkv|webm|vmdk)$/i.test(rel) && lstatSync(join(dirs[key], rel)).nlink > 1);
      console.log(`install-check: one copy: ${APPS[key].product}'s file the setup extracts on its own: ${plain ?? "none in this build"}`);
      return ["icudtl.dat", "resources/plugins/moss/bin/deno/deno.exe", key === "moss" ? "resources/host/resources.pak" : "resources.pak", ...(plain === undefined ? [] : [plain])];
    };
    for (const [key, other] of [["moss", "code"], ["code", "moss"]] as const) {
    const files = own(key).map((rel) => ({ rel, path: join(dirs[key], rel), was: sha(join(dirs[key], rel)) }));
    for (const f of files) {
      must(`${f.rel} of ${APPS[key].product} is a second name`, lstatSync(f.path).nlink > 1);
      const fd = openSync(f.path, "r+");
      writeSync(fd, "changed by the one-copy row", 0);
      closeSync(fd);
    }
    const changed = holds(dirs[other]).digest;
    install(key);
    for (const f of files) must(`set up over, ${APPS[key].product} has the installer's own ${f.rel} again`, sha(f.path) === f.was);
    must(`and ${APPS[other].product} keeps what it had, the changed bytes included`, holds(dirs[other]).digest === changed);
    install(other);
    once(`${APPS[other].product} set up again after that`, other);
    }
    install("moss");
    once("MOSS set up again after that", "moss");
  };

  const gone = (pid: number) => !stepsRunning().some((s) => s.pid === pid);
  /** What MOSS's setup takes beside an installed MOSS Code, its step not waited for: `step`'s first, which `alone` compares with. */
  let setUpBeside: number | undefined;

  const step = async () => {
    // The setup does not wait for the step, so the step runs beside whatever the person does next.
    const whole = { moss: holds(dirs.moss).digest, code: holds(dirs.code).digest };
    const full = secondNames(dirs.moss);
    /** A setup of MOSS whose step still runs when it has ended. */
    const startStep = () => {
      const before = stepLines().length, seconds = setUp("moss"), running = stepsRunning();
      must("the setup has ended and its step still runs, one of them", running.length === 1, JSON.stringify(running));
      return { before, seconds, ...running[0]! };
    };
    const first = startStep();
    setUpBeside = first.seconds;
    must("the step is below normal priority and shows no window", first.priority === "BelowNormal" && first.window === "0", `${first.priority}, window ${first.window}`);
    setUp("moss");
    must("a setup of the same app, run while the step runs, ends it and ends whole", gone(first.pid));
    stepEnds(first.before);
    once("MOSS set up again while its step ran", "moss");
    const second = startStep();
    setUp("code");
    must("a setup of the other app ends it too", gone(second.pid));
    stepEnds(second.before);
    once("MOSS Code set up while MOSS's step ran", "code");
    must("both apps are whole", holds(dirs.moss).digest === whole.moss && holds(dirs.code).digest === whole.code);
    for (const removed of ["code", "moss"] as const) {
    const step = startStep(), kept = removed === "code" ? "moss" : "code";
    remove(removed);
    must(`${APPS[removed].product} removed while the step ran: the step is gone and ${APPS[kept].product} is whole`, gone(step.pid) && holds(dirs[kept]).digest === whole[kept]);
    install(removed);
    }

    // Ended halfway, as a shut-down ends it.
    const halfway = startStep();
    for (const until = Date.now() + 5 * 60_000; secondNames(dirs.moss) === 0 && Date.now() < until; ) Bun.sleepSync(500);
    run(["taskkill", "/F", "/PID", String(halfway.pid)]);
    for (let i = 0; i < 20 && !gone(halfway.pid); i++) Bun.sleepSync(500);
    const linked = secondNames(dirs.moss);
    must("the step was ended halfway", linked > 0 && linked < full, `${linked} of ${full}`);
    must("both apps are whole", holds(dirs.moss).digest === whole.moss && holds(dirs.code).digest === whole.code);
    for (const key of ["moss", "code"] as const) writeFileSync(join(dirs[key], "resources", "left-by-an-ended-step.moss-one"), "left");
    install("moss");
    once("MOSS set up after a step was ended halfway", "moss");
    must("nothing an ended step left stays", leftOver(dirs.moss).length + leftOver(dirs.code).length === 0, [...leftOver(dirs.moss), ...leftOver(dirs.code)].join(", "));

    // One step at a time: while the name is held, as a running step holds it, the next one waits.
    const held = createServer();
    await new Promise<void>((done, bad) => void held.once("error", bad).listen(oneCopyPipe(), () => done()));
    const waiting = startStep();
    await Bun.sleep(30_000);
    must("while another step holds the name, this one waits", !gone(waiting.pid) && secondNames(dirs.moss) === 0, `${secondNames(dirs.moss)} second names`);
    // Held here, a file is opened by another program that lets nobody rename over it: the step leaves it a copy.
    const inUse = join(dirs.moss, "icudtl.dat");
    const holder = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `$f = [IO.File]::Open('${inUse}', 'Open', 'Read', 'Read'); 'held'; Start-Sleep -Seconds 900`], { stdout: "pipe" });
    try {
    must("another program holds a shared file open", new TextDecoder().decode((await holder.stdout.getReader().read()).value).includes("held"));
    held.close();
    stepEnds(waiting.before);
    const line = stepLines().at(-1)!;
    must("a file in use stays a copy, and that is no error", /"kept":[1-9]\d*,/.test(line) && lstatSync(inUse).nlink === 1, line);
    } finally {
    holder.kill();
    await holder.exited;
    }
    once("MOSS set up while another step ran and held a file", "moss");

    // The app started while the step runs, as the setup's own "run now" does. On this runner's own home: only there does an app
    // start its engine.
    const used = startStep();
    const home = join(homedir(), ".moss");
    must("the home has no engine yet", !existsSync(join(home, "bin")));
    const said = join(tmpdir(), "moss-one-copy-app.out"), appOut = openSync(said, "w"), exe = join(dirs.moss, `${APPS.moss.product}.exe`);
    // Without a window, as the other installed rows start it: a windowed start also looks for a newer release, and would set it up.
    const app = Bun.spawn([exe, "--moss-headless"], { env: { ...process.env, ...USAGE_INERT_ENV }, stdout: appOut, stderr: appOut });
    const core = join(home, "bin", "daemon", engineFile("win"));
    try {
    stepEnds(used.before);
    // A first start copies the engine and its tree under the home before it starts it: minutes on a slow disk.
    const from = performance.now(), up = await engineUp(core, home, version, 600);
    console.log(`install-check: one copy: the engine MOSS put under the home answered ${((performance.now() - from) / 1000).toFixed(0)} s after the step ended: ${up}`);
    if (!up) for (const file of [said, join(home, "logs", "moss-app.log"), join(home, "logs", "daemon.log")]) console.log(tailOf(file, 80));
    must("MOSS started while the step ran is up", app.exitCode === null, `exit ${app.exitCode}`);
    must("and the engine it put under the home answers", up);
    // Linked from the app's folder while the step was working on it: the home's files, and both apps', are still one.
    const one = ["", "code"].map((other) => join(other === "" ? dirs.moss : dirs.code, "resources", "plugins", "moss", "bin", "deno", "deno.exe")).concat(join(home, "bin", "plugins", "moss", "bin", "deno", "deno.exe")).map((file) => lstatSync(file, { bigint: true }).ino);
    must("MOSS, MOSS Code and the home have one deno", new Set(one).size === 1, one.join(", "));
    const shared = secondNames(join(home, "bin"));
    console.log(`install-check: one copy, the home's engine placed while the step ran: ${shared} files have a second name`);
    must("the engine it put under its home takes next to no room", shared > ONE_COPY_MOST, `${shared}`);
    const line = stepLines().at(-1)!, kept = Number(/"kept":(\d+),/.exec(line)?.[1] ?? Number.NaN), second = secondNames(dirs.moss);
    must("the step beside it ended without an error", /"linked":\d+,"bytes":\d+,"kept":\d+/.test(line), line);
    console.log(`install-check: one copy, with MOSS started beside it: ${line.slice(line.indexOf("{"))}; ${second} of ${full} files have a second name, ${kept} were in use and stay copies`);
    must("every shared file has a second name or was in use", second + kept >= full, `${second} + ${kept} of ${full}`);
    refusesNothing("the engine MOSS started", home);
    } finally {
    spawnSync(exe, ["--quit"], { timeout: 60_000 });
    if (existsSync(core)) run([core, "autostart", "remove"]);
    run(["taskkill", "/T", "/F", "/PID", String(app.pid)]);
    powershell(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${join(home, "bin")}', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
    await app.exited;
    closeSync(appOut);
    await Bun.sleep(3_000);
    // The logs stay: the rows below read the steps' lines.
    for (const name of ["bin", "apps"]) rmSync(join(home, name), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
    install("moss");
    for (const line of stepLines()) console.log(`install-check: one copy, a setup's step: ${line.slice(line.indexOf("{"))}`);
  };

  const apart = async () => {
    // A run of this section alone times that setup itself.
    if (setUpBeside === undefined) {
      const before = stepLines().length;
      setUpBeside = setUp("moss", undefined, need);
      stepEnds(before);
    }
    const kept = holds(dirs.code).digest;
    remove("moss");
    must("MOSS removed: MOSS Code's files are as they were", holds(dirs.code).digest === kept);
    remove("code");
    install("moss");
    must("MOSS alone has no file with a second name", holds(dirs.moss).second === 0, `${holds(dirs.moss).second}`);
    const lone = setUp("moss");
    console.log(`install-check: one copy: MOSS's setup over itself took ${setUpBeside.toFixed(0)} s with MOSS Code installed, ${lone.toFixed(0)} s alone`);
    must("the setup does not wait for the step", setUpBeside < lone + 25, `${setUpBeside.toFixed(0)} s against ${lone.toFixed(0)} s`);
    const alone = holds(dirs.moss).digest;
    install("code");
    once("MOSS Code installed after MOSS", "code");
    must("MOSS's files are as they were", holds(dirs.moss).digest === alone);
    remove("code");
    must("MOSS Code removed: MOSS's files are as they were", holds(dirs.moss).digest === alone);
    remove("moss");
    install("code");
    must("MOSS Code alone has no file with a second name", holds(dirs.code).second === 0, `${holds(dirs.code).second}`);
    // Another drive: links can't be made there, so MOSS stays whole, and its install says nothing of it.
    if (existsSync("D:\\")) {
      const elsewhere = "D:\\moss-one-copy";
      const before = holds(dirs.code).digest;
      install("moss", elsewhere);
      const there = holds(elsewhere).second;
      must("on another drive MOSS installs with every file its own", there === 0 && holds(dirs.code).second === 0, `${there} with a second name`);
      must("and MOSS Code is as it was", holds(dirs.code).digest === before);
      engineSays(join(elsewhere, "resources", "daemon", engineFile("win")), version);
      remove("moss", elsewhere);
    } else console.log("install-check: one copy: this computer has no drive D:, so the other-drive row did not run");
    install("moss");
    once("MOSS installed after MOSS Code once more", "moss");

    // The engine an app puts under the home. On the app's disk its files are second names of the app's: they take no room, the
    // app is updated or removed while that engine runs, and the home's copy stays whole.
    const place = (home: string) => {
      const r = run([engine("moss"), "engine", "install", "--app", dirs.moss], { ...USAGE_INERT_ENV, MOSS_HOME: home });
      must("the app puts its engine under the home", r.status === 0 && r.out.includes('"installed":true'), r.out);
      const { second, bytes, whole } = holds(join(home, "bin"));
      console.log(`install-check: one copy, the home's engine: ${second} files have a second name (${(bytes / 1e6).toFixed(0)} MB of ${(whole / 1e6).toFixed(0)} MB)`);
      return second;
    };
    const tempHome = mkdtempSync(join(tmpdir(), "moss-home-"));
    must("on the app's disk the home's engine is kept as second names of the app's files", place(tempHome) > ONE_COPY_MOST);
    const placed = join(tempHome, "bin", "daemon", engineFile("win"));
    const heard = join(tempHome, "run.out"), out = openSync(heard, "a");
    const running = Bun.spawn([placed, "daemon", "run"], { cwd: tempHome, env: { ...process.env, ...USAGE_INERT_ENV, MOSS_HOME: tempHome, MOSS_NO_AUTOLAUNCH: "1" }, stdout: out, stderr: out });
    const stays = async () => (await engineUp(placed, tempHome, version, 30)) && running.exitCode === null;
    try {
    must("the home's engine runs and answers", await engineUp(placed, tempHome, version, 90), tailOf(heard));
    // Other bytes into a shared file through the home's name (the app's file holds them too): a setup that wrote into it would
    // change the home's, one that replaces it leaves them.
    const inApp = join(dirs.moss, "resources", "plugins", "moss", "bin", "deno", "deno.exe"), inHome = join(tempHome, "bin", "plugins", "moss", "bin", "deno", "deno.exe");
    const was = sha(inApp);
    must("the app's and the home's deno are one file", lstatSync(inApp).ino === lstatSync(inHome).ino && sha(inHome) === was);
    const fd = openSync(inHome, "r+");
    writeSync(fd, "changed by the one-copy row", 0);
    closeSync(fd);
    const before = holds(join(tempHome, "bin", "plugins")).digest;
    install("moss");
    must("set up over, the app has the installer's own file again", sha(inApp) === was);
    must("the app is installed over while the home's engine runs, and that engine stays", await stays(), tailOf(heard));
    must("and the home keeps what it had, the changed bytes included", holds(join(tempHome, "bin", "plugins")).digest === before);
    remove("moss");
    must("the app is removed while the home's engine runs, and that engine stays", await stays(), tailOf(heard));
    must("and its plugins are still whole", holds(join(tempHome, "bin", "plugins")).digest === before);
    // The changed bytes are the row's own and in the plugin program alone: every plugin the engine takes by its list is as placed.
    refusesNothing("the home's engine, running from files with two names,", tempHome);
    engineSays(placed, version);
    } finally {
    running.kill();
    await running.exited;
    closeSync(out);
    await Bun.sleep(3_000);
    rmSync(tempHome, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
    install("moss");
    if (existsSync("D:\\")) {
    const elsewhere = "D:\\moss-home-one-copy";
    must("a home on another drive gets its own copy of every file", place(elsewhere) === 0);
    engineSays(join(elsewhere, "bin", "daemon", engineFile("win")), version);
    rmSync(elsewhere, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } else console.log("install-check: one copy: this computer has no drive D:, so the home-on-another-drive row did not run");
  };

  const runs = { "one-copy-over": over, "one-copy-step": step, "one-copy-alone": apart } satisfies Record<OneCopySection, () => Promise<void>>;
  // A run that did not install both itself does it here.
  if (!stepsReady) for (const key of ["code", "moss"] as const) install(key, undefined, need);
  for (const section of sections) await runs[section]();
}

export async function checkWin(dist: string, version: string, part?: WinPart): Promise<void> {
  const sections = winSections(part);
  // Engines and apps are started here as a person's own, on the machine's own home and credential store.
  const refusal = hostedRunnerRefusal(process.env);
  if (refusal !== undefined) throw new Error(refusal);
  const local = process.env.LOCALAPPDATA;
  if (local === undefined || local === "") throw new Error("no LOCALAPPDATA: a per-user install needs a user profile");
  const dirs = { code: windowsInstallDir(local, "code"), moss: windowsInstallDir(local, "moss") };
  // The installers and their one-copy steps write what they did into the home's hook log, where the home is: made here.
  mkdirSync(join(homedir(), ".moss"), { recursive: true });
  const oneCopy = sections.filter((s): s is OneCopySection => s.startsWith("one-copy-"));
  if (sections.includes("installed")) await checkInstalled(dist, version, local, dirs);
  if (oneCopy.length > 0) await checkOneCopy(dist, version, dirs, oneCopy, sections.includes("installed"));
  if (sections.includes("removed")) checkRemoved(version, dirs);
}

/** Both apps installed, MOSS after MOSS Code, and what is installed looked at; they stay installed. */
async function checkInstalled(dist: string, version: string, local: string, dirs: Record<AppKey, string>): Promise<void> {
  const stepsBefore = stepLines().length;
  for (const [key, app] of Object.entries(APPS) as Array<[AppKey, (typeof APPS)[AppKey]]>) {
    const exe = join(dist, installersOf(version, "win", key)[0]!);
    // /S: silent (and a silent install doesn't start the app); it returns when the install is done.
    const r = run([exe, "/S"]);
    must(`${app.product}'s installer runs silently`, r.status === 0, r.out);
    // The installer may hand off to a second process: wait for the app, and say where things are if it never shows up.
    const exePath = join(dirs[key], `${app.product}.exe`);
    for (let i = 0; i < 60 && !existsSync(exePath); i++) Bun.sleepSync(1000);
    must(`${app.product} is installed in ${dirs[key]}`, existsSync(exePath), whereIs(local, app.product));
    must(`${app.product} carries the engine and the bundled tree`, existsSync(join(dirs[key], "resources", "daemon", engineFile("win"))) && existsSync(join(dirs[key], "resources", "plugins", "moss", "moss.json")));
    // MOSS's setup, with MOSS Code there, has started its step: the checks below come after it.
    if (key === "moss") stepEnds(stepsBefore);
    const engine = join(dirs[key], "resources", "daemon", engineFile("win"));
    engineSays(engine, version);
    checkWindowsScriptWorker(engine, app.product);
    // The sandbox's launcher, beside the engine, with the digest the engine's launches check: what the first-run setup copies to the protected folder.
    const launcher = join(dirs[key], "resources", "daemon", "srt-win.exe");
    must(`${app.product} carries the sandbox's launcher (resources/daemon/srt-win.exe) with the pinned digest`, launcherProblem(launcher, "x64") === null, launcherProblem(launcher, "x64") ?? "");
  }
  officeOpens("NSIS", join(dirs.moss, "resources", "daemon", engineFile("win")));
  // The fuses of the installed binaries (RunAsNode, NodeOptions and the inspector off), and by behaviour: `ELECTRON_RUN_AS_NODE=1 <exe> -e …`,
  // `NODE_OPTIONS=--require …` and `--inspect=0` do nothing, for both apps and the host MOSS carries (scripts/release/fuse-check.ts).
  fuses("win-fuses", [join(dirs.code, `${APPS.code.product}.exe`), join(dirs.moss, `${APPS.moss.product}.exe`), join(dirs.moss, "resources", HOST_TREE_DIR, hostExecutableName("win"))]);
  // MOSS carries the host: MOSS Code's app, as moss-host.exe in its own folder (a MOSS-only install has a host to start).
  const host = join(dirs.moss, "resources", HOST_TREE_DIR, hostExecutableName("win"));
  must("MOSS carries the host (resources/host/moss-host.exe)", existsSync(host) && statSync(host).size > 0);
  must("and it runs MOSS Code's own code", readFileSync(join(dirs.moss, "resources", HOST_TREE_DIR, "resources", "app.asar")).equals(readFileSync(join(dirs.code, "resources", "app.asar"))));
  // Compare with the independently installed Code, including each locale. Missing files
  // and a copy from the wrong version both fail before either host is started below.
  for (const folder of ["", "locales"]) {
    const files = readdirSync(join(dirs.code, folder)).filter(name => /\.(dll|pak|bin|dat|json|html|txt)$/i.test(name));
    const wrong = files.filter(name => {
      const copy = join(dirname(host), folder, name);
      return !existsSync(copy) || !readFileSync(copy).equals(readFileSync(join(dirs.code, folder, name)));
    });
    must(`the host carries MOSS Code's ${files.length} ${folder || "Electron files"} byte for byte`, files.length > 0 && !wrong.length, wrong.join(", "));
  }
  // The host as the task starts it (`MOSS Code.exe --moss-program=host`, and the one MOSS carries): the process that comes up has the installed
  // file's identity by the engine's own code (QueryFullProcessImageNameW + the final-path rule), so a stub, a re-launch or a path spelling that
  // breaks the match shows up here and not on a person's PC (scripts/release/host-identity-check.ts; fails on "no").
  const hostRun = run([process.execPath, join(import.meta.dir, "host-identity-check.ts"), "win-host", join(dirs.code, `${APPS.code.product}.exe`), host]);
  console.log(hostRun.out.trim());
  must("the installed hosts' processes have the installed files' identity", hostRun.status === 0, hostRun.out);
}

function checkRemoved(version: string, dirs: Record<AppKey, string>): void {
  // Removing one app leaves the other working: MOSS first (MOSS Code stays), then MOSS Code. `_?=<dir>` makes the uninstaller
  // synchronous (it otherwise copies itself aside and returns at once); it leaves its own exe and folder behind.
  for (const key of ["moss", "code"] as const) {
    const app = APPS[key];
    const uninstaller = join(dirs[key], `Uninstall ${app.product}.exe`);
    must(`${app.product} has an uninstaller`, existsSync(uninstaller));
    const r = run([uninstaller, "/S", `_?=${dirs[key]}`]);
    must(`${app.product} uninstalls silently`, r.status === 0, r.out);
    must(`${app.product}'s engine and app are removed`, !existsSync(join(dirs[key], "resources", "daemon", engineFile("win"))) && !existsSync(join(dirs[key], `${app.product}.exe`)));
    if (key === "moss") engineSays(join(dirs.code, "resources", "daemon", engineFile("win")), version);
  }
  must("both apps are gone", !existsSync(join(dirs.moss, "resources")) && !existsSync(join(dirs.code, "resources")));
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const di = argv.indexOf("--dir");
  const pi = argv.indexOf("--part");
  const part = pi >= 0 ? (argv[pi + 1] ?? "") : undefined;
  const dist = di >= 0 ? argv[di + 1]! : join(root, "apps", "desktop", "out", "dist");
  const version = (JSON.parse(readFileSync(join(root, "apps", "desktop", "package.json"), "utf8")) as { version: string }).version;
  try {
    if (argv[0] === "mac" && part === undefined) checkMac(dist, version);
    else if (argv[0] === "win" && (part === undefined || Object.hasOwn(WIN_PARTS, part))) await checkWin(dist, version, part as WinPart | undefined);
    else { console.log(`usage: bun scripts/release/install-check.ts mac|win [--dir <folder>] [--part ${Object.keys(WIN_PARTS).join("|")}, win only]`); process.exitCode = 2; }
  } catch (err) {
    // stdout, and an exit code set rather than process.exit: Bun on Windows can drop stderr at an immediate exit.
    console.log(`install-check: FAILED: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
