#!/usr/bin/env bun
// Scratch probe: the source daemon and the desktop app on a temp home, the app headless and OFFSCREEN
// (`--moss-capture` makes its windows offscreen: every layer really loads, nothing is drawn on a screen), driven over
// the Chrome DevTools protocol (the dev app takes `--remote-debugging-port` only behind MOSS_DEV_DEBUG=1). Prints every
// console message and uncaught error of every frame, and runs the UI actions given as `--do`.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, closeSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { startFakeAnthropic } from "./fake-anthropic";
import { Cdp } from "./cdp";
import { folderLink, pairForDraft } from "./draft-peer";
import { MossClient, hello } from "./client";
import { seedNotice } from "./notices-seed";
import { resolveEndpoint } from "../../packages/core/src/platform/transport";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";

/** A window a person could see (apps/desktop/scripts/glass-probe.ts photographs one): only on a GitHub-hosted runner, never on someone's screen. */
const REAL_WINDOW = process.env.PROBE_REAL_WINDOW === "1";
if (REAL_WINDOW && (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted")) {
  console.error("probe: PROBE_REAL_WINDOW opens a window on the screen: a GitHub-hosted runner only");
  process.exit(2);
}
const REPO = resolve(import.meta.dir, "..", "..");
const DESKTOP = join(REPO, "apps", "desktop");
const root = mkdtempSync(join(tmpdir(), "clv-ui-"));
const userHome = join(root, "user");
/** PROBE_HOME_IN_USER=1: MOSS's home lies in the person's, as on a real computer (files sent with a message need it). */
const home = process.env.PROBE_HOME_IN_USER === "1" ? join(userHome, ".moss-probe") : join(root, "home");
const logs = process.env.PROBE_LOGS ?? join(root, "logs");
const keychain = join(root, "kc", "probe.keychain-db");
const stubBin = join(root, "bin", "moss-core-stub");
for (const d of [home, userHome, logs, dirname(keychain), dirname(stubBin), join(root, "tmp"), ...(process.platform === "win32" ? [join(userHome, "AppData", "Roaming"), join(userHome, "AppData", "Local")] : [])]) mkdirSync(d, { recursive: true, mode: 0o700 });
const service = `com.waifucave.moss.core.test.probe-${randomBytes(4).toString("hex")}`;
const dummyKey = `sk-ant-probe-dummy-${randomBytes(12).toString("hex")}`;
writeFileSync(stubBin, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
// The Mac's login shell puts the runner's programs first again via path_helper. The walk's disposable home
// selects its own stand-ins on that PATH as well, so the engine still sees the same local PR fixture.
if (process.platform === "darwin" && process.env.PROBE_PATH_FIRST) {
  const first = process.env.PROBE_PATH_FIRST.replaceAll("'", "'\\''");
  writeFileSync(join(userHome, ".zshrc"), `export PATH='${first}':"$PATH"\n`);
}
const env = (): Record<string, string> => ({
  // PROBE_PATH_FIRST: a folder of stand-in programs (the walk's `gh`) the engine finds before the runner's own.
  PATH: [process.env.PROBE_PATH_FIRST, process.env.PATH ?? "/usr/bin:/bin"].filter(Boolean).join(delimiter), HOME: userHome, TMPDIR: join(root, "tmp"), LANG: "en_US.UTF-8",
  MOSS_HOME: home, MOSS_PROFILE: "dev", MOSS_KEYCHAIN_SERVICE: service, MOSS_TEST_KEYCHAIN: keychain, ...systemEnv(),
});
/** What a child needs of the system (as the acceptance run gives it, run.ts): Linux's display and the private key store's bus; Windows' system folders, with
 *  the person's own ones inside the run's folder. */
function systemEnv(): Record<string, string> {
  const of = (names: string[]) => Object.fromEntries(names.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]])));
  if (process.platform === "linux") return of(["SHELL", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "MOSS_PRIVATE_SECRET_SERVICE", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "MOSS_ACCEPT_TIME_SCALE"]);
  if (process.platform !== "win32") return {};
  return {
    ...of(["SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "ComSpec", "PATHEXT", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "COMPUTERNAME", "USERNAME", "MOSS_ACCEPT_TIME_SCALE"]),
    USERPROFILE: userHome, HOMEDRIVE: userHome.slice(0, 2), HOMEPATH: userHome.slice(2), APPDATA: join(userHome, "AppData", "Roaming"), LOCALAPPDATA: join(userHome, "AppData", "Local"), TEMP: join(root, "tmp"), TMP: join(root, "tmp"),
  };
}
/** Ends a child this run started and what it started: its group, on Windows its tree. */
function end(p: ChildProcess, signal: "SIGTERM" | "SIGKILL"): void {
  if (p.pid === undefined) return;
  if (process.platform === "win32") { spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore" }); return; }
  try { process.kill(-p.pid, signal); } catch { /* gone */ }
}
const children: ChildProcess[] = [];
const launched = { daemon: 0, app: 0 };
const sampleCpu = () => cpus().reduce((s, { times: t }) => ({ idle: s.idle + t.idle, total: s.total + t.idle + t.user + t.sys + t.irq + t.nice }), { idle: 0, total: 0 });
let beforeWindow: ReturnType<typeof sampleCpu> | undefined;
/** (On Windows the engine has a console without a window, as `moss-win-launch.exe` gives an installed one. With none, Windows makes one for each git it starts, 0.2 s
 *  each, and every time measured here would be longer than a person's.) */
function start(name: string, cmd: string, args: string[], e: Record<string, string>): ChildProcess {
  const fd = openSync(join(logs, `${name}.log`), "a");
  const withConsole = process.platform === "win32" && name === "daemon";
  if (name === "app" && process.env.WALK_PART === "start-times") beforeWindow = sampleCpu();
  if (name === "daemon" || name === "app") launched[name] = Date.now();
  const p = spawn(cmd, args, { cwd: REPO, env: e, detached: !withConsole, windowsHide: withConsole, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  children.push(p);
  return p;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function cleanup(): Promise<void> {
  for (const p of children.reverse()) { end(p, "SIGTERM"); }
  await sleep(1500);
  for (const p of children) { end(p, "SIGKILL"); }
  if (process.platform === "darwin") spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  if (!process.env.PROBE_KEEP) { try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* a file still held (Windows): the runner goes with it */ } }
}
process.on("SIGINT", () => void cleanup().then(() => process.exit(130)));

async function main(): Promise<void> {
  if (process.platform === "darwin") {
    spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, keychain]);
    spawnSync("security", ["set-keychain-settings", keychain]);
  }
  // A notice from the start, for the pictures that show its bell.
  if (process.env.PROBE_NOTICE === "1") seedNotice(home);
  const fake = startFakeAnthropic({ key: dummyKey, writePath: join(userHome, ".acceptance", "w.txt"), writeContent: "x\n" });
  writeFileSync(join(home, "settings.json"), `${JSON.stringify({ schemaVersion: 1, providers: { anthropic: { baseUrl: fake.url } } })}\n`, { mode: 0o600 });
  function buildPlugins(place: string, environment: Record<string, string>) {
    const built = spawnSync(process.execPath, ["-e", `
      const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
      const { readdirSync, existsSync } = await import("node:fs");
      const { join } = await import("node:path");
      const sources = ${JSON.stringify(join(REPO, "plugins"))};
      const ids = readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
      await buildDevBundledPlugins({ sources, ids, mossHome: ${JSON.stringify(place)} });
    `], { cwd: REPO, env: environment, encoding: "utf8", timeout: 600_000 });
    if (built.status !== 0) throw new Error(`bundled build failed: ${built.stderr.slice(-300)}`);
  }
  buildPlugins(home, env());
  const paired = process.env.WALK_PART === "folders";
  const link = paired ? await folderLink(REPO, "Alpha") : {};
  const daemonScript = join(REPO, "scripts", "acceptance", "daemon.ts");
  const startEngine = () => start("daemon", process.execPath, [daemonScript], { ...env(), ...USAGE_INERT_ENV, ...link, MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: userHome });
  let daemon = startEngine();
  for (let i = 0; i < 240 && !existsSync(join(home, "run", "app.token")); i++) await sleep(500);
  if (paired) {
    const user = join(root, "beta"), place = join(user, ".moss-probe");
    for (const dir of [place, join(user, "pressroom"), join(user, "AppData", "Roaming"), join(user, "AppData", "Local")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const peer = { ...env(), HOME: user, MOSS_HOME: place, MOSS_KEYCHAIN_SERVICE: service + ".beta",
      ...(process.platform !== "win32" ? {} : { USERPROFILE: user, HOMEDRIVE: user.slice(0, 2), HOMEPATH: user.slice(2), APPDATA: join(user, "AppData", "Roaming"), LOCALAPPDATA: join(user, "AppData", "Local") }) };
    buildPlugins(place, peer);
    start("beta", process.execPath, [daemonScript], { ...peer, ...USAGE_INERT_ENV, ...await folderLink(REPO, "Beta"), MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: user });
    await pairForDraft(home, place, logs);
  }
  const req = createRequire(join(DESKTOP, "package.json"));
  const pkgDir = dirname(req.resolve("electron/package.json"));
  const exe = join(pkgDir, "dist", readFileSync(join(pkgDir, "path.txt"), "utf8").trim());
  // One start of the app with its own debugging port, and the client on it. PROBE_APP_ENV may name the run's folder as @ROOT@; PROBE_APP_ARGS adds switches.
  let app: ChildProcess;
  const startWindow = async (bots = false): Promise<{ cdp: Cdp; proc: ChildProcess }> => {
    const port = 9300 + Math.floor(Math.random() * 500);
    const data = join(root, bots ? "moss-user-data" : "user-data");
    const proc = start(bots ? "moss" : "app", exe, [bots ? join(REPO, "apps", "moss") : DESKTOP, ...(REAL_WINDOW ? [`--user-data-dir=${data}`] : ["--moss-headless", ...(process.env.PROBE_NO_CAPTURE === "1" ? [] : [`--moss-capture=${join(root, "cap.png")}`])]), "--use-mock-keychain", ...(process.env.PROBE_APP_ARGS ?? "").split(" ").filter((a) => a !== ""), `--remote-debugging-port=${port}`], {
      ...(bots ? { MOSS_USER_DATA: data } : {}),
      ...env(), MOSS_DAEMON_BIN: stubBin, MOSS_DEV_DEBUG: "1", ...(JSON.parse((process.env.PROBE_APP_ENV ?? "{}").replaceAll("@ROOT@", root.replaceAll("\\", "/"))) as Record<string, string>),
    });
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      try { return { cdp: await Cdp.connect(port), proc }; } catch { /* not yet */ }
    }
    throw new Error("no devtools endpoint");
  };
  const startApp = async (): Promise<Cdp> => {
    const window = await startWindow();
    app = window.proc;
    return window.cdp;
  };
  let cdp = await startApp();
  const connect = async () => (await hello(resolveEndpoint(join(home, "run")).path, "app", readFileSync(join(home, "run", "app.token"), "utf8").trim(), "moss-ui-probe", MOSS_PROTOCOL_VERSION)).client;
  const rpc = await connect();
  const over = async (p: ChildProcess, ms: number) => { for (let t = 0; t < ms && p.exitCode === null && p.signalCode === null; t += 200) await sleep(200); return p.exitCode !== null || p.signalCode !== null; };
  /** What a script that walks a whole day needs beside the window: the engine gone and back, the app quit and opened again. */
  const again = {
    launched,
    busyPercent() {
      if (!beforeWindow) return undefined;
      const end = sampleCpu();
      return Math.round(100 * (1 - (end.idle - beforeWindow.idle) / (end.total - beforeWindow.total)));
    },
    startWindow,
    appPid: () => app.pid!,
    enginePid: () => daemon.pid!,
    async stopEngine(): Promise<void> { end(daemon, "SIGTERM"); if (!(await over(daemon, 20_000))) { end(daemon, "SIGKILL"); await over(daemon, 5_000); } },
    /** The engine gone at once, as after a crash (asked to stop, it asks the app to quit with it). */
    async crashEngine(): Promise<void> { end(daemon, "SIGKILL"); await over(daemon, 5_000); },
    /** The engine on the same home, and a client on it. */
    async startEngine(): Promise<MossClient> {
      daemon = startEngine();
      for (let i = 0; ; i++) { await sleep(500); try { return await connect(); } catch (e) { if (i > 240) throw e; } }
    },
    /** Ends the app as `quit` asks it to (a file the app watches, a signal), and says whether it went by itself. */
    async closeApp(quit: (p: ChildProcess) => void): Promise<boolean> { quit(app); const went = await over(app, 20_000); if (!went) { end(app, "SIGKILL"); } cdp.close(); return went; },
    /** The app opened again. The engine stops with the app that quits; the app would start it anew, here the harness does (the app's own engine is a stub). */
    async openApp(): Promise<{ cdp: Cdp; rpc: MossClient }> {
      const gone = await over(daemon, 10_000);
      const engine = gone ? again.startEngine() : connect();
      cdp = await startApp();
      return { cdp, rpc: await engine };
    },
  };
  const script = process.argv[2]!;
  const mod = await import(resolve(script)) as { run(ctx: { cdp: Cdp; rpc: MossClient; home: string; fake: typeof fake; root: string; logs: string; dummyKey: string; daemon: ChildProcess; again: typeof again }): Promise<void> };
  try { await mod.run({ cdp, rpc, home, fake, root, logs, dummyKey, daemon, again }); } finally { cdp.close(); }
}
main().catch((e) => { console.error(`probe: ${e instanceof Error ? e.stack : e}`); process.exitCode = 1; }).finally(() => void cleanup().then(() => process.exit(process.exitCode ?? 0)));
void readdirSync;
