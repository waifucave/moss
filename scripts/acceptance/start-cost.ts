// What MOSS's own programs use of the processor after a start with nobody doing anything: the engine (from source, as the acceptance runs start it) with
// the bundled plugins and MOSS Code's window, on a throwaway home. The first start on that home, then a second one, which is what a person has every day.
// It prints `[start] <row>=<value>`: seconds of processor by program at 30, 60 and 120 seconds, when they were used, and every program of Apple's
// developer tools that ran, with what started it. Runner only.
//
//   bun scripts/acceptance/start-cost.ts [--no-app]
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.error("start-cost: it starts a whole MOSS, so it runs on a GitHub-hosted runner only");
  process.exit(2);
}
const REPO = resolve(import.meta.dir, "..", ".."), DESKTOP = join(REPO, "apps", "desktop"), APP = !process.argv.includes("--no-app");
const root = mkdtempSync(join(realpathSync(tmpdir()), "sc-")), home = join(root, "home"), user = join(root, "user"), tmp = join(root, "tmp"), keychain = join(root, "k.keychain-db");
for (const d of [home, user, tmp]) mkdirSync(d, { recursive: true, mode: 0o700 });
const row = (name: string, value: string | number | boolean): void => console.log(`[start] ${name}=${value}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logOf = (name: string): string => { try { return readFileSync(join(root, `${name}.log`), "utf8"); } catch { return ""; } };
const children: ChildProcess[] = [];
function start(name: string, cmd: string, args: string[], env: Record<string, string>): ChildProcess {
  const fd = openSync(join(root, `${name}.log`), "a"), proc = spawn(cmd, args, { cwd: REPO, env, detached: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  children.push(proc);
  return proc;
}

interface Seen { name: string; parent: string; first: number; at: { t: number; seconds: number }[]; words: string }
/** Every process under `roots`, looked at several times a second for as long as asked: what each has used, and when. */
async function watch(roots: Record<string, string>, seconds: number, plugins: () => Map<string, string>): Promise<Map<string, Seen>> {
  const seen = new Map<string, Seen>(), began = Date.now();
  while (Date.now() - began < seconds * 1000) {
    const t = (Date.now() - began) / 1000;
    const all = spawnSync("ps", ["-axo", "pid=,ppid=,time=,command="], { encoding: "utf8", maxBuffer: 1 << 24 }).stdout.split("\n").flatMap((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)\s+(.*)$/.exec(l); return m === null ? [] : [m]; });
    const parent = new Map(all.map((m) => [m[1]!, m[2]!]));
    const ours = (pid: string): boolean => { for (let at: string | undefined = pid, n = 0; at !== undefined && n < 30; at = parent.get(at), n++) if (roots[at] !== undefined || seen.has(at)) return true; return false; };
    for (const m of all) {
      const pid = m[1]!;
      if (!ours(pid)) continue;
      const program = /^\/.*\/([^/]+)\.app\/Contents\/MacOS\//.exec(m[6]!)?.[1] ?? basename(m[6]!.split(" ")[0]!), script = /\s(?:[^\s]*\/)?([\w.-]+\.(?:ts|js|mjs))(?=\s|$)/.exec(m[6]!)?.[1], kind = /--type=([\w-]+)/.exec(m[6]!)?.[1];
      const used = Number(m[3] ?? 0) * 3600 + Number(m[4]) * 60 + Number(m[5]);
      let s = seen.get(pid);
      if (s === undefined) seen.set(pid, s = { name: "", parent: m[2]!, first: t, at: [], words: "" });
      s.name = roots[pid] ?? `${program}${script === undefined ? "" : ` ${script}`}${kind === undefined ? "" : ` ${kind}`}`;
      s.words = m[6]!;
      if (s.at.at(-1)?.seconds !== used) s.at.push({ t, seconds: used });
    }
    await sleep(150);
  }
  for (const [pid, id] of plugins()) { const s = seen.get(pid); if (s !== undefined) s.name = `plugin host ${id}`; }
  return seen;
}
const usedBy = (s: Seen, t: number): number => s.at.filter((x) => x.t <= t).at(-1)?.seconds ?? 0;

/** One start with nobody there, for `seconds`. */
async function one(name: string, seconds: number): Promise<void> {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: user, TMPDIR: tmp, LANG: "en_US.UTF-8", MOSS_HOME: home, MOSS_PROFILE: "dev", MOSS_KEYCHAIN_SERVICE: service, MOSS_TEST_KEYCHAIN: keychain };
  const from = logOf("engine").length;
  const engine = start("engine", process.execPath, [join(REPO, "scripts", "acceptance", "daemon.ts")], { ...env, ...USAGE_INERT_ENV, MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: user });
  const roots: Record<string, string> = { [String(engine.pid)]: "engine" };
  const plugins = (): Map<string, string> => new Map([...logOf("engine").slice(from).matchAll(/\[plugin-host\] (\S+) runs in process (\d+)/g)].map((m) => [m[2]!, m[1]!]));
  const watching = watch(roots, seconds, plugins);
  if (APP) {
    for (let i = 0; i < 400 && !existsSync(join(home, "run", "core.sock")); i++) await sleep(100);
    const front = join(root, "front"), appearance = join(root, "appearance"), stub = join(root, "core-stub");
    writeFileSync(front, "front"); writeFileSync(appearance, "light"); writeFileSync(stub, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const pkg = dirname(createRequire(join(DESKTOP, "package.json")).resolve("electron/package.json")), exe = join(pkg, "dist", readFileSync(join(pkg, "path.txt"), "utf8").trim());
    const app = start("app", exe, [DESKTOP, "--moss-headless", `--moss-capture=${join(root, "app.png")}`, "--use-mock-keychain"], { ...env, MOSS_DAEMON_BIN: stub, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: front, MOSS_TEST_APPEARANCE_FILE: appearance });
    roots[String(app.pid)] = "app";
  }
  const seen = [...(await watching).entries()];
  for (const t of [30, 60, 120].filter((x) => x <= seconds)) {
    const by = seen.map(([, s]) => ({ name: s.name, n: usedBy(s, t) })).filter((x) => x.n >= 0.05).sort((a, b) => b.n - a.n);
    row(`${name}_processor_seconds_by_${t}s`, `${by.reduce((n, x) => n + x.n, 0).toFixed(1)}: ${by.slice(0, 40).map((x) => `${x.name} ${x.n.toFixed(2)}`).join(", ")}`);
  }
  // When: seconds of processor in each five seconds, for those that used most.
  for (const [, s] of seen.filter(([, x]) => usedBy(x, seconds) >= 0.4).sort((a, b) => usedBy(b[1], seconds) - usedBy(a[1], seconds)).slice(0, 25)) {
    row(`${name}_when ${s.name}`, `from ${s.first.toFixed(1)} s: ${Array.from({ length: Math.ceil(seconds / 5) }, (_, i) => (usedBy(s, (i + 1) * 5) - usedBy(s, i * 5)).toFixed(1).replace(/^0\.0$/, "0")).join(" ")}`);
  }
  // Apple's developer tools, and what asked for them.
  const all = new Map(seen);
  for (const [, s] of seen) if (/(^|\/)(xcodebuild|xcrun|simctl|xcode-select|git|clang|swift)(\s|$)/.test(s.words.split(" ")[0]!)) row(`${name}_developer_tool`, `at ${s.first.toFixed(1)} s, ${s.at.at(-1)?.seconds ?? 0} s used: ${s.words.slice(0, 300)} | from: ${all.get(s.parent)?.words.slice(0, 200) ?? "?"}`);
  for (const proc of [...children].reverse()) { try { process.kill(-proc.pid!, "SIGTERM"); } catch { /* gone */ } }
  await sleep(8_000);
  for (const proc of children.splice(0)) { try { process.kill(-proc.pid!, "SIGKILL"); } catch { /* gone */ } }
}

const service = `com.waifucave.moss.core.test.start-${randomBytes(4).toString("hex")}`;
async function main(): Promise<void> {
  spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, keychain]);
  spawnSync("security", ["set-keychain-settings", keychain]);
  writeFileSync(join(home, "settings.json"), `${JSON.stringify({ schemaVersion: 1 })}\n`, { mode: 0o600 });
  const built = spawnSync(process.execPath, ["-e", `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
    const { readdirSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sources = ${JSON.stringify(join(REPO, "plugins"))};
    await buildDevBundledPlugins({ sources, ids: readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort(), mossHome: ${JSON.stringify(home)} });
  `], { cwd: REPO, env: { ...process.env, HOME: user, MOSS_HOME: home }, encoding: "utf8", timeout: 600_000 });
  if (built.status !== 0) throw new Error(`the bundled plugins didn't build: ${built.stderr.slice(-300)}`);
  row("cores", cpus().length);
  await one("first_start", 60);
  await one("next_start", 120);
}

let failed = false;
main().catch((e) => { failed = true; row("error", e instanceof Error ? e.message : String(e)); console.log(logOf("engine").split("\n").slice(-30).map((l) => l.slice(0, 300)).join("\n")); }).finally(async () => {
  for (const proc of children) { try { process.kill(-proc.pid!, "SIGKILL"); } catch { /* gone */ } }
  spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  console.log(`--- the engine's lines on its plugins\n${logOf("engine").split("\n").filter((l) => /plugin-host\]|\[parts\]|listed|plugin MCP/.test(l)).slice(0, 120).map((l) => l.slice(0, 260)).join("\n")}`);
  try { rmSync(root, { recursive: true, force: true }); } catch { /* the runner goes with it */ }
  process.exit(failed ? 1 : 0);
});
