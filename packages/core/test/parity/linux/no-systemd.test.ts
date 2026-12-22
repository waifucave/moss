// Lead L13's row for a Linux with no systemd (parity.yml, "parity · linux (no systemd)": a bare Ubuntu container, no systemctl, no user bus): login
// start is set up and the engine started through the same core calls `moss-core autostart enable|start|status` makes, and the real engine,
// run from source on a throwaway HOME and MOSS_HOME, answers on its socket, in a session of its own. The compiled binary's `supervise` is
// stood in for by a launcher that runs the engine's `daemon run` (from source, the running executable is bun, which `supervise` would start).
// The rows run only where the job sets MOSS_NO_SYSTEMD_ROWS=1: never on a runner or a computer that has a user service manager.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRunner, hasUserManager, liveLoginOsDeps } from "../../../src/platform/login/live";
import { loginDisable, loginEnable, loginStatus, NO_USER_MANAGER_NOTE } from "../../../src/platform/login/manager";
import { xdgAutostartPath, type LoginSpec } from "../../../src/platform/login/render";
import { detachedEngine, startDaemonThroughOs } from "../../../src/platform/login/start";
import { endpointAnswers } from "../../../src/platform/transport";

const ROWS = process.platform === "linux" && process.env.MOSS_NO_SYSTEMD_ROWS === "1";
const CLI_MAIN = join(import.meta.dir, "..", "..", "..", "..", "cli", "src", "main.ts");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`[parity] no systemd: ${line}`);

async function until(what: string, ms: number, cond: () => boolean | Promise<boolean>): Promise<number> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(250);
  }
  return Date.now() - t0;
}

describe.skipIf(!ROWS)("login start and the engine where there is no user service manager · linux", () => {
  let root: string;
  let spec: LoginSpec;
  let socket: string;
  let pid: number | undefined;
  const os = () => liveLoginOsDeps();

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "moss-nosystemd-row-"));
    const home = join(root, "home");
    mkdirSync(home);
    const launcher = join(root, "moss-core");
    writeFileSync(launcher, `#!/bin/sh\ncd '${join(CLI_MAIN, "..", "..")}' || exit 1\ncase "$1" in\n  supervise) shift; exec '${process.execPath}' '${CLI_MAIN}' daemon run "$@" ;;\n  *) exec '${process.execPath}' '${CLI_MAIN}' "$@" ;;\nesac\n`);
    chmodSync(launcher, 0o755);
    const app = join(root, "moss-app");
    writeFileSync(app, "#!/bin/sh\nexit 0\n");
    chmodSync(app, 0o755);
    spec = { os: "linux", bin: launcher, home: join(root, "moss"), logsDir: join(root, "moss", "logs"), profile: "dist", homedir: home, app: { bin: app } };
    socket = join(spec.home, "run", "core.sock");
    mkdirSync(spec.logsDir, { recursive: true });
  });

  afterAll(() => {
    if (pid !== undefined) {
      try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
    rmSync(root, { recursive: true, force: true });
  });

  test("this system has no systemctl and no user service manager to reach", async () => {
    expect(Bun.which("systemctl")).toBeNull();
    expect(await hasUserManager(bunRunner)).toBe(false);
  });

  test("enable does not fail: it writes the desktop's autostart entry, which starts the app itself, and says when the engine starts", async () => {
    const st = await loginEnable(spec, os());
    say(`enable: ${JSON.stringify(st)}`);
    expect(st.registered).toBe(true);
    expect(st.state).toBe("enabled");
    expect(st.note).toBe(NO_USER_MANAGER_NOTE);
    const entry = readFileSync(xdgAutostartPath(spec)!, "utf8");
    expect(entry).not.toContain("systemctl");
    expect(entry).toContain(`${spec.app!.bin}`);
  });

  test("status says login start is the app's opening, and names no unit state", async () => {
    const st = await loginStatus(spec, os());
    say(`status: ${st.state}; ${st.note}`);
    expect(st.note).toBe("starts when you open MOSS; this system has no user service manager");
    expect(st.state).toBe("enabled");
    expect(st.unitState).toBeUndefined();
  });

  test("start runs the engine itself, in a session of its own, and it answers on its socket", async () => {
    expect(await endpointAnswers(socket, 300)).toBe(false);
    const started = await startDaemonThroughOs(spec, bunRunner, (argv, env, log) => {
      pid = detachedEngine(argv, { ...env, HOME: spec.homedir!, XDG_CONFIG_HOME: join(root, "home", ".config"), XDG_DATA_HOME: join(root, "home", ".local", "share"), XDG_RUNTIME_DIR: join(root, "run"), TMPDIR: root }, log);
      return pid;
    });
    expect(started).toBe("started");
    expect(pid).toBeGreaterThan(1);
    try {
      const took = await until("the engine to answer on its socket", 90_000, () => endpointAnswers(socket, 500));
      say(`the engine answered ${took} ms after the start`);
    } catch (e) {
      const tail = (f: string) => { try { return readFileSync(f, "utf8").split("\n").slice(-30).join("\n"); } catch { return "(none)"; } };
      throw new Error(`${(e as Error).message}\n--- supervise.out.log ---\n${tail(join(spec.logsDir, "supervise.out.log"))}\n--- daemon.log ---\n${tail(join(spec.logsDir, "daemon.log"))}`);
    }
    // The engine is the leader of a session of its own (it outlives the caller), and its output goes to its own log.
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const sid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[3]);
    say(`the engine's pid ${pid}, its session ${sid}, this process's session ${Number(readFileSync("/proc/self/stat", "utf8").slice(readFileSync("/proc/self/stat", "utf8").lastIndexOf(")") + 2).split(" ")[3])}`);
    expect(sid).toBe(pid!);
    expect(existsSync(join(spec.logsDir, "supervise.out.log"))).toBe(true);
  }, 150_000);

  test("status still says the sentence while the engine runs, and the engine stops when asked", async () => {
    expect((await loginStatus(spec, os())).note).toBe(NO_USER_MANAGER_NOTE);
    process.kill(pid!, "SIGTERM");
    const took = await until("the engine to stop answering", 30_000, async () => !(await endpointAnswers(socket, 300)));
    say(`the engine stopped ${took} ms after SIGTERM`);
    expect(await endpointAnswers(socket, 300)).toBe(false);
  }, 60_000);

  test("disable takes the autostart entry away and leaves the engine startable", async () => {
    const st = await loginDisable(spec, os());
    expect(st.state).toBe("disabled");
    expect(existsSync(xdgAutostartPath(spec)!)).toBe(false);
    expect((await loginStatus(spec, os())).note).toBe(NO_USER_MANAGER_NOTE);
  });
});
