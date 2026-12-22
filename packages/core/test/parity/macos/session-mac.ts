// The macOS loop rows' set-up (parity.yml, "parity · macos (loop)"): the acceptance run's engine from source (scripts/acceptance/daemon.ts, as
// scripts/acceptance/run.ts starts it) on a throwaway HOME and MOSS_HOME, with a throwaway keychain FILE and keychain service of this row's own
// (the engine honours MOSS_KEYCHAIN_SERVICE with MOSS_TEST_KEYCHAIN; never the app's service, never the login keychain, never the search list).
// One short folder under /tmp holds everything (a Unix socket path takes 104 bytes), and what this module started is ended by pid. The rows run
// only on a GitHub-hosted macOS runner.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { TEST_KEYCHAIN_PASSWORD } from "../../../src/auth/login-keychain";
import { USAGE_INERT_ENV } from "../../../src/usage/wiring";
import { sleep } from "../linux/session";

export const MAC_ROWS = process.platform === "darwin" && process.env.GITHUB_ACTIONS === "true" && process.env.MOSS_LOOP_ROWS === "mac";

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..");

export class MacSession {
  readonly root: string;
  readonly home: string;
  readonly mossHome: string;
  readonly keychain: string;
  /** The throwaway keychain service of this row's engine (one per session, so a second start on the home has the same). */
  readonly service = `com.waifucave.moss.core.test.parity-${Math.random().toString(16).slice(2, 10)}`;
  outFile = "";
  #procs: Subprocess[] = [];
  #count = 0;

  private constructor(root: string) {
    this.root = root;
    this.home = join(root, "h");
    this.mossHome = join(root, "m");
    this.keychain = join(root, "kc", "loop.keychain-db");
    for (const d of [this.home, this.mossHome, join(root, "kc"), join(root, "tmp"), join(root, "world")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  }

  static open(): MacSession {
    if (!MAC_ROWS) throw new Error("the macOS loop rows run only on a GitHub-hosted macOS runner");
    const s = new MacSession(mkdtempSync("/tmp/mlp-"));
    const made = Bun.spawnSync(["security", "create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, s.keychain], { stdout: "pipe", stderr: "pipe" });
    if (made.exitCode !== 0) throw new Error(`security create-keychain failed: ${made.stderr.toString().trim().slice(0, 200)}`);
    // No auto-lock. `security create-keychain` adds the file to the user's keychain search list; `dispose` removes it again with `delete-keychain`.
    Bun.spawnSync(["security", "set-keychain-settings", s.keychain], { stdout: "ignore", stderr: "ignore" });
    console.log(`[parity] macos loop: a throwaway keychain file and service ${s.service} in ${s.root}`);
    return s;
  }

  get socket(): string { return join(this.mossHome, "run", "core.sock"); }

  /** The engine as the acceptance run starts it: its markers, the dev profile, a throwaway keychain; its output goes to a file in the folder. */
  startChainEngine(): Subprocess {
    const out = join(this.root, `engine-${this.#count++}.out`);
    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: this.home,
      TMPDIR: join(this.root, "tmp"),
      LANG: "en_US.UTF-8",
      MOSS_HOME: this.mossHome,
      MOSS_PROFILE: "dev",
      MOSS_KEYCHAIN_SERVICE: this.service,
      MOSS_TEST_KEYCHAIN: this.keychain,
      ...USAGE_INERT_ENV,
      MOSS_ACCEPTANCE_RUN_PID: String(process.pid),
      MOSS_ACCEPTANCE_USER_HOME: this.home,
      MOSS_ACCEPTANCE_PLUGIN_WORLD: join(this.root, "world"),
      MOSS_ACCEPT_DIAGNOSE: "1",
    };
    const p = Bun.spawn([process.execPath, join(REPO, "scripts", "acceptance", "daemon.ts")], { env, cwd: REPO, stdin: "ignore", stdout: Bun.file(out), stderr: Bun.file(out) });
    this.#procs.push(p);
    this.outFile = out;
    return p;
  }

  /** The dev bundled plugins built once (`buildBundledTemplate`), copied into this session's home as the acceptance run builds them there. */
  seedBundled(template: string): void {
    mkdirSync(join(this.mossHome, "run"), { recursive: true, mode: 0o700 });
    const r = Bun.spawnSync(["cp", "-R", join(template, "run", "dev-bundled"), join(this.mossHome, "run", "dev-bundled")], { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`the bundled plugins weren't copied: ${r.stderr.toString().slice(0, 300)}`);
  }

  tail(path: string, lines = 40): string {
    try { return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n"); } catch { return "(none)"; }
  }

  async stopEngine(engine: Subprocess): Promise<void> {
    try { engine.kill("SIGTERM"); } catch { /* gone */ }
    if (await Promise.race([engine.exited.then(() => true), sleep(15_000).then(() => false)])) return;
    try { engine.kill("SIGKILL"); } catch { /* gone */ }
    await Promise.race([engine.exited, sleep(5_000)]);
  }

  /** Ends everything this session started, by pid; deletes its keychain file and its folder (by the full path this module made). */
  async dispose(): Promise<void> {
    for (const p of [...this.#procs].reverse()) { try { p.kill("SIGTERM"); } catch { /* gone */ } }
    await Promise.race([Promise.all(this.#procs.map((p) => p.exited)), sleep(8_000)]);
    for (const p of this.#procs) { try { p.kill("SIGKILL"); } catch { /* gone */ } }
    this.#procs = [];
    if (existsSync(this.keychain)) Bun.spawnSync(["security", "delete-keychain", this.keychain], { stdout: "ignore", stderr: "ignore" });
    rmSync(this.root, { recursive: true, force: true });
  }
}
