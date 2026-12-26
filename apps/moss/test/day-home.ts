// Only the real-day scene of pictures.yml. The same source daemon, in-memory network, scripted provider,
// temporary stores and trusted input as acceptance. No installed app, persistent login or public provider.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MOSS_PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { devBundledBuildSource } from "../../../scripts/dev-plugin-stage";
import { sessionLogPath } from "../../../packages/core/src/sessions/ids";
import { Cdp } from "../../../scripts/acceptance/cdp";
import { hello, type MossClient } from "../../../scripts/acceptance/client";
import { startFakeAnthropic } from "../../../scripts/acceptance/fake-anthropic";
import { MossWindow } from "../../../scripts/acceptance/moss-step";
import { settingsWithFake } from "../../../scripts/acceptance/state";
import { coreEndpoint, killTree } from "../../../scripts/acceptance/win";

export async function until<T>(what: string, ms: number, probe: () => T | undefined | Promise<T | undefined>, every = 150): Promise<T> {
  const end = Date.now() + ms;
  do {
    const hit = await probe();
    if (hit !== undefined) return hit;
    await Bun.sleep(every);
  } while (Date.now() < end);
  throw new Error("Did not see " + what);
}

function alive(p: ChildProcess): boolean { return p.exitCode === null && p.signalCode === null; }
async function end(p: ChildProcess | undefined, crash = false): Promise<void> {
  if (!p?.pid || !alive(p)) return;
  if (process.platform === "win32") killTree(p.pid);
  else p.kill(crash ? "SIGKILL" : "SIGTERM");
  await until("child exit", 20_000, () => !alive(p) || undefined);
}

export function dayHome(app: string, electron: string, pictures: string) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("Run real-day on a hosted pictures runner.");
  // Match source acceptance on Windows. The user's Temp folder can have a short-name alias.
  const runnerTemp = process.platform === "win32" ? process.env.RUNNER_TEMP : undefined;
  const root = mkdtempSync(join(process.platform === "darwin" ? "/tmp" : runnerTemp || tmpdir(), "day-"));
  const user = join(root, "user"), home = join(user, ".moss"), temp = join(root, "tmp");
  for (const dir of [home, user, temp, pictures]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = "sk-ant-acceptance-dummy-" + randomUUID();
  const fake = startFakeAnthropic({ key, writePath: join(user, ".notes", "plan.txt"), writeContent: "Friday" });
  writeFileSync(join(home, "settings.json"), settingsWithFake(undefined, fake.url));
  const env: NodeJS.ProcessEnv = {
    HOME: user, USERPROFILE: user, MOSS_HOME: home, MOSS_PROFILE: "dev", LANG: "en_US.UTF-8",
    TMPDIR: temp, TMP: temp, TEMP: temp, MOSS_LOGIN_SHELL_PATH: "off",
    // The embedded runtime accepts at most 64 characters, including the throwaway service prefix.
    MOSS_KEYCHAIN_SERVICE: "com.waifucave.moss.core.test.day-" + randomBytes(8).toString("hex"), MOSS_TEST_KEYCHAIN: join(root, "test.keychain-db"),
    MOSS_USAGE_SOURCES: "off", MOSS_USAGE_BACKGROUND: "off", MOSS_USAGE_CATCH_UP: "off",
    MOSS_OWN_WORK: "on", MOSS_BOT_SOURCE: "records", MOSS_ACCEPTANCE_PLUGIN_WORLD: join(root, "plugin-world"),
    MOSS_ACCEPTANCE_USER_HOME: user, MOSS_ACCEPTANCE_RUN_PID: String(process.pid),
    MOSS_TEST_SECRETS_FILE_IN: root,
    MOSS_ACCEPTANCE_SECRETS_DIR: home + "/secret-files",
    MOSS_USER_DATA: join(root, "app"), MOSS_TEST_ANSWER_KEY: join(root, "answer"), MOSS_TEST_DEBUG: "1", MOSS_TEST_FRONT: "1",
  };
  for (const k of ["PATH", "SHELL", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "COMPUTERNAME", "USERNAME", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "ProgramData"]) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  if (process.platform === "win32") Object.assign(env, { HOMEDRIVE: user.slice(0, 2), HOMEPATH: user.slice(2), APPDATA: join(user, "AppData", "Roaming"), LOCALAPPDATA: join(user, "AppData", "Local") });
  const repo = join(app, "../..");
  let daemon: ChildProcess | undefined, window: ChildProcess | undefined, client: MossClient | undefined, cdp: Cdp | undefined;
  let sealed = "";
  const launch = (exe: string, args: string[]) => {
    const child = spawn(exe, args, { cwd: repo, env, detached: process.platform === "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => {
      if (exe === electron) sealed += chunk.toString().split("\n").filter(l => l.includes("sealed: ")).join("\n") + "\n";
    });
    // Only fixed startup diagnostics. Never print the engine's inputs, answers or environment.
    child.stderr!.on("data", (chunk: Buffer) => {
      for (const part of ["Cannot find module", "error: Cannot resolve", "refusing to start", "daemon: listening", "pair: connected", "the press was already used", "no press seen"]) {
        if (chunk.includes(part)) console.log("day · " + part);
      }
    });
    return child;
  };
  return {
    key, fake, user,
    diagnose(bot?: { id: string; mainSession: string }) {
      const log = join(home, "logs", "daemon.log");
      const lines = existsSync(log) ? readFileSync(log, "utf8").slice(-60_000) : "";
      const hints = ["no credential", "no provider", "not signed in", "unavailable", "unknown model", "cannot find", "refused", "ECONNREFUSED", "401", "ENOENT", "EACCES", "not found", "failed to start", "keychain is locked", "not running", "not ready"].filter(word => lines.toLowerCase().includes(word.toLowerCase()));
      console.log("Day · provider outcomes", fake.requests.slice(-5).map(r => r.answered).join(",") || "none", "engine flags", hints.join(",") || "none");
      if (!bot) return;
      const path = sessionLogPath(home, bot.id, bot.mainSession);
      if (!existsSync(path)) return;
      const ends = readFileSync(path, "utf8").split("\n").flatMap(line => {
        try {
          const r = JSON.parse(line);
          return r.type === "turn_ended" && r.end?.reason === "failed" ? [String(r.end.text)] : [];
        } catch { return []; }
      });
      // Classify locally. A thrown message can quote a prompt or credential.
      const last = ends.at(-1)?.toLowerCase() ?? "";
      const terms = ["runtime could not start", "no provider", "credential", "keychain", "unavailable", "unknown", "undefined", "model", "plugin", "missing", "no such file", "enoent", "eacces", "permission", "must be", "not a function", "not found", "invalid", "refused", "not installed", "timeout", "access", "agent", "workspace", "not allowed", "aborted", "cannot find", "network", "connection", "api key"];
      console.log("Day · turn flags", terms.filter(t => last.includes(t)).join(",") || "none");
    },
    get client() { if (!client) throw new Error("No engine"); return client; },
    async build() {
      const built = spawnSync(process.execPath, ["-e", devBundledBuildSource({ root: repo, mossHome: home, staged: {} })], { cwd: repo, env, stdio: "inherit" });
      if (built.status !== 0) throw new Error("Cannot stage the runner’s bundled plugins");
    },
    async offline() {
      client?.close();
      client = undefined;
      // A clean shutdown asks the app to quit too. Here the app must see a lost connection.
      await end(daemon, true);
    },
    async boot() {
      daemon = launch(process.execPath, [join(repo, "scripts/acceptance/daemon.ts")]);
      const file = join(home, "run", "app.token");
      client = await until("the source engine on the temporary home", 120_000, async () => {
        if (!alive(daemon!)) throw new Error("Source engine exited " + daemon!.exitCode);
        if (!existsSync(file)) return;
        return (await hello(coreEndpoint(home), "app", readFileSync(file, "utf8").trim(), "moss-day", MOSS_PROTOCOL_VERSION, { surface: "moss" }).catch(() => undefined))?.client;
      }, 500);
    },
    async open() {
      cdp?.close();
      await end(window);
      const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
      const port = listener.port;
      listener.stop(true);
      // As in the acceptance jobs, Linux uses the runner's virtual display and software renderer.
      const gl = process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [];
      if (process.platform === "linux") Object.assign(env, { CI: "true", MOSS_TEST_VISIBLE_ON_XVFB: "1" });
      window = launch(electron, [app, ...gl, "--mute-audio", "--moss-headless", "--use-mock-keychain", "--remote-debugging-port=" + port]);
      cdp = await until("the app", 90_000, async () => {
        if (!alive(window!)) throw new Error("App exited " + window!.exitCode);
        return Cdp.connect(port).catch(() => undefined);
      }, 400);
      const w = new MossWindow({ until, logs: pictures, fail(m): never { throw new Error(m); }, why: String, readLog: () => sealed }, cdp, "");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1512, height: 949, deviceScaleFactor: 2, mobile: false }, await w.main());
      return w;
    },
    async close() {
      cdp?.close();
      client?.close();
      fake.close();
      try { await end(window); } finally { await end(daemon); }
      rmSync(root, { force: true, recursive: true });
    },
  };
}
