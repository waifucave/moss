// Shared set-up of lead L13's Linux keyring rows (parity.yml, "parity · linux"): a throwaway D-Bus session bus, with or without a Secret Service
// on it, a dummy gnome-keyring in it (never anyone's real one), and the engine started from source on a throwaway HOME and MOSS_HOME with an
// environment built here from nothing (no test marker, so the engine takes the very path a login's engine does). Everything lives in one folder
// this module made, and the processes it started are ended by pid. The rows run only on a GitHub-hosted Linux runner.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { endpointAnswers } from "../../../src/platform/transport";
import { USAGE_INERT_ENV } from "../../../src/usage/wiring";

/** The rows run only here: Linux on a GitHub-hosted runner (a throwaway bus and keyring of their own, never a person's). */
export const KEYRING_ROWS = process.platform === "linux" && process.env.GITHUB_ACTIONS === "true";

const CORE = join(import.meta.dir, "..", "..", "..");
const CLI_MAIN = join(CORE, "..", "cli", "src", "main.ts");
const REPO = join(CORE, "..", "..");
export const PASSWORD = "dummy-keyring-password-1";

const LOG = (line: string) => console.log(`[parity] keyring: ${line}`);

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitUntil(what: string, ms: number, cond: () => boolean | Promise<boolean>, every = 250): Promise<number> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(every);
  }
  return Date.now() - t0;
}

export interface Run { out: string; code: number | null; timedOut: boolean }

export class Session {
  readonly root: string;
  readonly home: string;
  readonly mossHome: string;
  readonly runtime: string;
  readonly bus: string;
  /** What a process on this bus sees. The engine's own environment is `engineEnv()`: never a display, never a test marker. */
  readonly base: Record<string, string>;
  #procs: Subprocess[] = [];
  /** The throwaway test keychain service of this session's chain engine (one per session, so a second start on the home has the same). */
  readonly testService = `com.waifucave.moss.core.test.parity-${Math.random().toString(16).slice(2, 10)}`;
  #keyring: Subprocess | null = null;

  private constructor(root: string) {
    this.root = root;
    this.home = join(root, "home");
    this.mossHome = join(root, "moss");
    this.runtime = join(root, "run");
    this.bus = join(root, "bus");
    for (const d of [this.home, this.mossHome, this.runtime, join(root, "data"), join(root, "config"), join(root, "cache")]) mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(this.runtime, 0o700);
    this.base = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: this.home,
      MOSS_HOME: this.mossHome,
      XDG_RUNTIME_DIR: this.runtime,
      XDG_DATA_HOME: join(root, "data"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_CACHE_HOME: join(root, "cache"),
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${this.bus}`,
      TMPDIR: root,
      LANG: "C.UTF-8",
    };
  }

  /** A session bus of its own. `keyring`: the stock session config, whose activation files start a Secret Service (gnome-keyring) when a
   *  client asks for one; `none`: a bus with no activation at all, so no Secret Service can ever appear on it; `nobus`: no session bus at
   *  all (no address in the environment, none in the runtime folder). `display`: a virtual display the bus's own children (the keyring's
   *  prompter) see, which the engine does not. */
  static async open(o: { secretService: "keyring" | "none" | "nobus" | "inherit"; display?: string }): Promise<Session> {
    if (!KEYRING_ROWS) throw new Error("the keyring rows run only on a GitHub-hosted Linux runner");
    const s = new Session(mkdtempSync(join(tmpdir(), "moss-keyring-row-")));
    if (o.secretService === "inherit") {
      // The private bus and unlocked keyring scripts/with-private-secret-service.sh gave this process (the acceptance chain's own wrapper):
      // its bus, runtime folder and the keyring's data folder; HOME and MOSS_HOME stay this session's.
      const bus = process.env.DBUS_SESSION_BUS_ADDRESS;
      if (bus === undefined || process.env.MOSS_PRIVATE_SECRET_SERVICE !== bus) throw new Error("not inside scripts/with-private-secret-service.sh");
      const base = s.base as Record<string, string>;
      base.DBUS_SESSION_BUS_ADDRESS = bus;
      for (const k of ["XDG_RUNTIME_DIR", "XDG_DATA_HOME"]) if (process.env[k] !== undefined) base[k] = process.env[k]!;
      LOG(`the wrapper's private bus and keyring`);
      return s;
    }
    if (o.secretService === "nobus") {
      delete (s.base as Record<string, string | undefined>).DBUS_SESSION_BUS_ADDRESS;
      LOG("no session bus");
      return s;
    }
    let config = "/usr/share/dbus-1/session.conf";
    if (o.secretService === "none") {
      config = join(s.root, "no-service.conf");
      writeFileSync(config, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=${s.bus}</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
    }
    const env = { ...s.base, ...(o.display !== undefined ? { DISPLAY: o.display } : {}) };
    const bus = Bun.spawn(["dbus-daemon", `--config-file=${config}`, `--address=unix:path=${s.bus}`, "--nofork", "--nopidfile"], { env, stdout: "ignore", stderr: "inherit" });
    s.#procs.push(bus);
    await waitUntil("the session bus", 10_000, () => existsSync(s.bus), 50);
    LOG(`bus up (${o.secretService}), config ${config}${o.display !== undefined ? `, its children see DISPLAY=${o.display}` : ", no display"}`);
    return s;
  }

  /** The environment the engine (and its helpers) run in: this session's, with no display and no marker of a test. */
  engineEnv(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.base, ...extra };
  }

  /** A virtual display, for the keyring's prompter to try to draw on. Null when there is no Xvfb here. */
  static async xvfb(num: number): Promise<{ display: string; stop: () => void } | null> {
    if (Bun.which("Xvfb") === null) return null;
    const p = Bun.spawn(["Xvfb", `:${num}`, "-nolisten", "tcp", "-screen", "0", "640x480x24"], { stdout: "ignore", stderr: "ignore" });
    await waitUntil("the virtual display", 10_000, () => existsSync(`/tmp/.X11-unix/X${num}`), 100).catch(() => undefined);
    return { display: `:${num}`, stop: () => { try { p.kill(); } catch { /* gone */ } } };
  }

  /** A gnome-keyring of our own on the bus, started the way a login starts one. `unlocked`: its login keyring made (or opened) with the dummy
   *  password and open. `locked`: running with that keyring closed (made first when there is none, then the daemon is started again without
   *  the password). Held as a child, so it is ended by pid. */
  async keyring(mode: "unlocked" | "locked", display?: string): Promise<void> {
    await this.stopKeyring();
    const env = { ...this.base, ...(display !== undefined ? { DISPLAY: display } : {}) };
    const start = async (withPassword: boolean): Promise<Subprocess> => {
      const args = ["gnome-keyring-daemon", "--foreground", ...(withPassword ? ["--unlock"] : ["--start"]), "--components=secrets"];
      const p = Bun.spawn(args, { env, stdin: withPassword ? new Blob([PASSWORD]) : "ignore", stdout: "ignore", stderr: "inherit" });
      this.#procs.push(p);
      await waitUntil("the keyring's name on the bus", 15_000, async () => (await this.busctl(["list"])).out.includes("org.freedesktop.secrets"), 250).catch(() => undefined);
      return p;
    };
    if (mode === "locked" && !existsSync(join(this.base.XDG_DATA_HOME!, "keyrings", "login.keyring"))) {
      const first = await start(true);
      await sleep(500);
      try { first.kill(); } catch { /* gone */ }
      await first.exited;
    }
    this.#keyring = await start(mode === "unlocked");
    LOG(`a dummy keyring is running, ${mode}`);
  }

  async stopKeyring(): Promise<void> {
    const k = this.#keyring;
    this.#keyring = null;
    if (k === null) return;
    try { k.kill(); } catch { /* gone */ }
    await Promise.race([k.exited, sleep(5_000)]);
    await sleep(500);
  }

  /** The person signs in at the desktop: the login password is handed to the RUNNING keyring, which opens in place (as PAM does at a login).
   *  Each way is tried until the keyring says it is open; what each said is printed. Returns whether it opened in place. */
  async unlockInPlace(): Promise<boolean> {
    const control = join(this.runtime, "keyring");
    LOG(`the keyring's control folder: ${Bun.spawnSync(["sh", "-c", `ls -la '${control}' 2>&1 | tr '\\n' ' '`]).stdout.toString().slice(0, 300)}`);
    for (const args of [["--unlock", "--components=secrets"], ["--login", "--components=secrets"]]) {
      const r = await this.run(["gnome-keyring-daemon", ...args], { ...this.base, GNOME_KEYRING_CONTROL: control }, 15_000, undefined, PASSWORD);
      const state = await this.keyringLocked();
      LOG(`gnome-keyring-daemon ${args.join(" ")}: exit ${r.code}${r.timedOut ? " (ended after 15 s)" : ""}; says "${r.out.trim().slice(0, 200)}"; Locked = ${state}`);
      if (state.includes("false")) return true;
    }
    LOG(`keyring daemons now: ${Bun.spawnSync(["sh", "-c", "pgrep -l gnome-keyring | tr '\\n' ' '"]).stdout.toString().trim()}`);
    return false;
  }

  async busctl(args: string[]): Promise<Run> {
    return this.run(["busctl", "--user", ...args], this.engineEnv(), 8_000);
  }

  /** Whether the dummy keyring says it is locked, read as the headless check reads it. */
  async keyringLocked(): Promise<string> {
    const r = await this.busctl(["get-property", "org.freedesktop.secrets", "/org/freedesktop/secrets/collection/login", "org.freedesktop.Secret.Collection", "Locked"]);
    return r.out.trim().split("\n")[0] ?? "";
  }

  /** A command to the end (or `ms`, when it is killed): its output, and whether it was killed. */
  async run(argv: string[], env: Record<string, string>, ms: number, cwd = CORE, stdin?: string): Promise<Run> {
    const p = Bun.spawn(argv, { env, cwd, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { p.kill("SIGKILL"); } catch { /* gone */ } }, ms);
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    await p.exited;
    clearTimeout(timer);
    return { out: out + err, code: p.exitCode, timedOut };
  }

  /** A helper script of this folder, run to the end or `ms`. */
  helper(script: string, args: string[], ms: number): Promise<Run> {
    return this.run([process.execPath, join(import.meta.dir, script), ...args], this.engineEnv(), ms);
  }

  get daemonLog(): string { return join(this.mossHome, "logs", "daemon.log"); }
  get socket(): string { return join(this.mossHome, "run", "core.sock"); }
  logText(): string { try { return readFileSync(this.daemonLog, "utf8"); } catch { return ""; } }
  notices(): string { try { return readFileSync(join(this.mossHome, "notices.json"), "utf8"); } catch { return ""; } }

  /** The engine from source, `daemon run`, on this session. Its output goes to a file in the folder. */
  startEngine(extraEnv: Record<string, string> = {}): Subprocess {
    const out = join(this.root, `engine-${this.#procs.length}.out`);
    const p = Bun.spawn([process.execPath, CLI_MAIN, "daemon", "run"], { env: this.engineEnv(extraEnv), cwd: join(CORE, "..", "cli"), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    this.#copies.set(p, copyOutput(p, out));
    this.#procs.push(p);
    this.outFile = out;
    return p;
  }
  outFile = "";
  /** Each engine's output copy (`copyOutput`), awaited when it stops so its last lines are in its file. */
  readonly #copies = new Map<Subprocess, Promise<void>>();
  async #copied(p: Subprocess): Promise<void> { await Promise.race([this.#copies.get(p) ?? Promise.resolve(), sleep(5_000)]); }

  /** The engine from source as the acceptance run starts it (scripts/acceptance/daemon.ts: `startDaemon` with the run's `app` caller seam,
   *  links on an in-memory wire, no network), with the run's markers: a throwaway test keychain service and file, the dev profile, and,
   *  when this session has a bus, that bus named as the private one (`MOSS_PRIVATE_SECRET_SERVICE`), so the engine's named secrets go to
   *  the Secret Service on it as they did in the acceptance chain. The dev bundled plugins must be in the home first (`seedBundled`). */
  startChainEngine(extraEnv: Record<string, string> = {}): Subprocess {
    const out = join(this.root, `engine-${this.#procs.length}.out`);
    mkdirSync(join(this.root, "kc"), { recursive: true, mode: 0o700 });
    mkdirSync(join(this.root, "plugin-world"), { recursive: true, mode: 0o700 });
    const bus = this.base.DBUS_SESSION_BUS_ADDRESS;
    const env = this.engineEnv({
      MOSS_PROFILE: "dev",
      MOSS_KEYCHAIN_SERVICE: this.testService,
      MOSS_TEST_KEYCHAIN: join(this.root, "kc", "parity.keychain-db"),
      ...USAGE_INERT_ENV,
      SHELL: "/bin/bash",
      MOSS_ACCEPTANCE_RUN_PID: String(process.pid),
      MOSS_ACCEPTANCE_USER_HOME: this.home,
      MOSS_ACCEPTANCE_PLUGIN_WORLD: join(this.root, "plugin-world"),
      MOSS_ACCEPT_DIAGNOSE: "1",
      ...(bus !== undefined ? { MOSS_PRIVATE_SECRET_SERVICE: bus } : {}),
      ...extraEnv,
    });
    const p = Bun.spawn([process.execPath, join(REPO, "scripts", "acceptance", "daemon.ts")], { env, cwd: REPO, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    this.#copies.set(p, copyOutput(p, out));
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

  /** Seconds until the engine answers on its socket (the connect succeeds), or throws with what it said. */
  async answers(engine: Subprocess, ms: number): Promise<number> {
    try {
      return await waitUntil(`the engine to answer on ${this.socket}`, ms, async () => {
        if (engine.exitCode !== null) throw new Error(`the engine ended (exit ${engine.exitCode})`);
        return endpointAnswers(this.socket, 500);
      }, 250);
    } catch (e) {
      throw new Error(`${(e as Error).message}\n--- the engine's output (tail) ---\n${this.tail(this.outFile)}\n--- daemon.log (tail) ---\n${this.tail(this.daemonLog)}`);
    }
  }

  tail(path: string, lines = 40): string {
    try { return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n"); } catch { return "(none)"; }
  }

  async stopEngine(engine: Subprocess): Promise<void> {
    try { engine.kill("SIGTERM"); } catch { /* gone */ }
    if (!(await Promise.race([engine.exited.then(() => true), sleep(15_000).then(() => false)]))) {
      try { engine.kill("SIGKILL"); } catch { /* gone */ }
      await Promise.race([engine.exited, sleep(5_000)]);
    }
    await this.#copied(engine);
  }

  /** Ends everything this session started, by pid, and removes its folder. */
  async dispose(): Promise<void> {
    for (const p of [...this.#procs].reverse()) {
      try { p.kill("SIGTERM"); } catch { /* gone */ }
    }
    await Promise.race([Promise.all(this.#procs.map((p) => p.exited)), sleep(8_000)]);
    for (const p of this.#procs) { try { p.kill("SIGKILL"); } catch { /* gone */ } }
    await Promise.all(this.#procs.map((p) => this.#copied(p)));
    this.#procs = [];
    // The folder this module made, by its full path (a keyring's files are read-only until made writable).
    Bun.spawnSync(["chmod", "-R", "u+w", this.root]);
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** The engine's stdout and stderr reach this process through pipes, and this process copies them to `out`. The engine
 *  writes to a pipe as it does under a service manager (systemd's journal), never to a file on the disk its secret store
 *  flushes to: on ext4 a write(2) to such a file waits on the journal commit an fsync started, so the row would time the
 *  harness's capture, not the engine. The copy's writes run off this process's JS thread too (the hellos are timed here),
 *  and the pipes are read as fast as they fill, so the engine never waits on a full pipe. Resolves once both pipes ended
 *  and every chunk is in the file. */
function copyOutput(p: Subprocess<"ignore", "pipe", "pipe">, out: string): Promise<void> {
  writeFileSync(out, "");
  return (async () => {
    const h = await open(out, "a");
    let written: Promise<unknown> = Promise.resolve();
    const copy = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      try { for await (const chunk of stream) written = written.then(() => h.write(chunk)).catch(() => undefined); } catch { /* the engine went: its output ends here */ }
    };
    try { await Promise.all([copy(p.stdout), copy(p.stderr)]); await written; } finally { await h.close().catch(() => undefined); }
  })();
}

/** The byte the secrets file's header records its key's source by (2 the keyring, 4 the key file, 6 a key file chosen over a locked keyring), or null. */
export function headerByte(mossHome: string): number | null {
  const f = join(mossHome, "secrets.enc");
  if (!existsSync(f)) return null;
  return readFileSync(f).subarray(1, 2)[0] ?? null;
}

/** The dev bundled plugins built once from this checkout's `plugins/` into a home of their own (as scripts/acceptance/run.ts builds them
 *  for a source run, `buildDevBundledPlugins`), for `seedBundled` to copy into each session's home. Returns that home. */
export function buildBundledTemplate(): string {
  const home = mkdtempSync(join(tmpdir(), "moss-bundled-template-"));
  const sources = join(REPO, "plugins");
  const r = Bun.spawnSync([process.execPath, "-e", `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(CORE, "src", "registry", "bundled-stage.ts"))});
    const { readdirSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sources = ${JSON.stringify(sources)};
    const ids = readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
    const built = await buildDevBundledPlugins({ sources, ids, mossHome: ${JSON.stringify(home)} });
    console.log("built " + built.built.join(",") + " in " + built.ms + " ms");
  `], { cwd: REPO, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, MOSS_HOME: home, TMPDIR: home, LANG: "C.UTF-8" }, stdout: "pipe", stderr: "pipe", timeout: 600_000 });
  const said = `${r.stdout.toString()}${r.stderr.toString()}`.trim();
  if (r.exitCode !== 0) throw new Error(`building the dev bundled plugins failed: ${said.split("\n").slice(-5).join(" | ").slice(0, 600)}`);
  LOG(`the dev bundled plugins: ${said.split("\n").pop()}`);
  return home;
}
