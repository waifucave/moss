// What MOSS's own programs use of the processor after a start with nobody doing anything: the engine (from source, as the acceptance runs start it) with
// the bundled plugins and MOSS Code's window, on a throwaway home. The first start on that home, then a second one, which is what a person has every day.
// It prints `[start] <row>=<value>`: seconds of processor by program at 30, 60 and 120 seconds, when they were used, and every program of Apple's
// developer tools that ran, with what started it. Runner only. The next start is held to (`LIMIT_SECONDS`, and exactly to the rest):
//   * no plugin is started but those that say they run by themselves, which share MOSS's own process of plugins;
//   * nothing of Apple's developer tools runs, and no xcodebuild when a session is begun either: MOSS's git, and the agent runtime's (`gitProgram`), is the
//     real one, not Apple's stand-in that asks for it.
//
//   bun scripts/acceptance/start-cost.ts [--no-app] [--profile]         --profile: a third start as well, and where the engine and the app spend it
//   bun scripts/acceptance/start-cost.ts --engine <Resources/daemon>     the test-marked engine as the release lays it out (stage-packaged-mac.ts), alone:
//                                                                       compiled, as a person has it, but with no plugin (their Bun runs only with
//                                                                       the team's signature, which a runner's build hasn't); only printed
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";
import { hello } from "./client";
import { startFakeAnthropic } from "./fake-anthropic";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.error("start-cost: it starts a whole MOSS, so it runs on a GitHub-hosted runner only");
  process.exit(2);
}
const REPO = resolve(import.meta.dir, "..", ".."), DESKTOP = join(REPO, "apps", "desktop");
const staged = process.argv.indexOf("--engine"), ENGINE = staged < 0 ? undefined : join(resolve(process.argv[staged + 1] ?? ""), "moss-core"), APP = ENGINE === undefined && !process.argv.includes("--no-app");
if (ENGINE !== undefined && !/test build/i.test(spawnSync(ENGINE, ["--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), MOSS_HOME: join(tmpdir(), "none"), MOSS_TEST_KEYCHAIN: join(tmpdir(), "none.keychain-db") } }).stdout)) throw new Error(`${ENGINE} is no test build`);
const root = mkdtempSync(join(realpathSync(tmpdir()), "sc-")), home = join(root, "home"), user = join(root, "user"), tmp = join(root, "tmp"), keychain = join(root, "k.keychain-db");
for (const d of [home, user, tmp]) mkdirSync(d, { recursive: true, mode: 0o700 });
/** Seconds of processor of MOSS's own programs in the first 30 s of a next start, the engine from source. Measured on macos-26 (3 cores): 29 and 33 while every
 *  plugin was started to be asked for its tools, 16.5 since none is. */
const LIMIT_SECONDS = 24;
let failed = 0;
const check = (name: string, ok: boolean, detail: string): void => { row(name, `${ok} (${detail})`); if (!ok) failed++; };
const row = (name: string, value: string | number | boolean): void => console.log(`[start] ${name}=${value}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logOf = (name: string): string => { try { return readFileSync(join(root, `${name}.log`), "utf8"); } catch { return ""; } };
/** The engine's lines with their times, as a person's engine keeps them. */
const timed = (): string[] => ["daemon.log.1", "daemon.log"].flatMap((f) => { try { return readFileSync(join(home, "logs", f), "utf8").split("\n"); } catch { return []; } });
const children: ChildProcess[] = [];
function start(name: string, cmd: string, args: string[], env: Record<string, string>): ChildProcess {
  const fd = openSync(join(root, `${name}.log`), "a"), proc = spawn(cmd, args, { cwd: REPO, env, detached: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  children.push(proc);
  return proc;
}

interface Proc { pid: string; parent: string; group: string; seconds: number; words: string }
const processes = (): Proc[] => spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,time=,command="], { encoding: "utf8", maxBuffer: 1 << 24 }).stdout.split("\n").flatMap((l) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)\s+(.*)$/.exec(l);
  return m === null ? [] : [{ pid: m[1]!, parent: m[2]!, group: m[3]!, seconds: Number(m[4] ?? 0) * 3600 + Number(m[5]) * 60 + Number(m[6]), words: m[7]! }];
});
/** A program's name: the app's, or the file's, with the script it runs and the kind of a window's process. Nothing else of its words. */
const nameOf = (words: string): string => {
  const program = /^\/.*\/([^/]+)\.app\/Contents\/MacOS\//.exec(words)?.[1] ?? basename(words.split(" ")[0]!), script = /\s(?:[^\s]*\/)?([\w.-]+\.(?:ts|js|mjs))(?=\s|$)/.exec(words)?.[1], kind = /--type=([\w-]+)/.exec(words)?.[1];
  return [program, script, kind].filter((x) => x !== undefined).join(" ");
};
const DEVELOPER_TOOLS = /^(xcodebuild|xcrun|simctl|xcode-select|git|clang|swift|python3)$/;

interface Seen { name: string; parent: string; first: number; from: number; at: { t: number; seconds: number }[]; words: string; /** Its words when it was first seen: Apple's stand-ins become the program they stand in for. */ began: string }
/** Every process of `roots`, looked at several times a second for as long as asked: what each has used since this began, and when. One that was gone
 *  between two looks isn't in it; what the whole computer was busy with is, beside it. */
async function watch(roots: Record<string, string>, seconds: number, every: number): Promise<{ seen: Map<string, Seen>; busy: number }> {
  const seen = new Map<string, Seen>(), groups = new Set<string>(), began = Date.now();
  const busyNow = (): number => cpus().reduce((n, c) => n + c.times.user + c.times.nice + c.times.sys + c.times.irq, 0) / 1000;
  const busy = busyNow();
  for (let first = true; Date.now() - began < seconds * 1000; first = false) {
    const t = (Date.now() - began) / 1000, all = processes(), parent = new Map(all.map((p) => [p.pid, p.parent]));
    const ours = (p: Proc): boolean => {
      for (let at: string | undefined = p.pid, n = 0; at !== undefined && n < 30; at = parent.get(at), n++) if (roots[at] !== undefined || seen.has(at)) return true;
      return groups.has(p.group); // one whose parent has gone
    };
    for (const p of all) {
      if (!ours(p)) continue;
      groups.add(p.group);
      let s = seen.get(p.pid);
      if (s === undefined) seen.set(p.pid, s = { name: "", parent: p.parent, first: t, from: first ? p.seconds : 0, at: [], words: "", began: p.words });
      // (A process that starts another is that one's double for a moment.)
      s.name = roots[p.pid] ?? nameOf(p.words);
      s.words = p.words;
      if (s.at.at(-1)?.seconds !== p.seconds) s.at.push({ t, seconds: p.seconds });
    }
    await sleep(every);
  }
  for (const m of timed().join("\n").matchAll(/\[plugin-host\] (\S+) runs in process (\d+)/g)) { const s = seen.get(m[2]!); if (s !== undefined) s.name = `plugins ${m[1]!}`; }
  return { seen, busy: busyNow() - busy };
}
const toolOf = (s: Seen): string => basename(s.words.split(" ")[0]!).replace(/[()]/g, "");
const isDeveloperTool = (s: Seen): boolean => DEVELOPER_TOOLS.test(toolOf(s));
const usedBy = (s: Seen, t: number): number => Math.max(0, (s.at.filter((x) => x.t <= t).at(-1)?.seconds ?? s.from) - s.from);

function say(name: string, { seen, busy }: Awaited<ReturnType<typeof watch>>, seconds: number, times: number[]): void {
  for (const t of times) {
    const by = [...seen.values()].map((s) => ({ name: s.name, n: usedBy(s, t) })).filter((x) => x.n >= 0.05).sort((a, b) => b.n - a.n);
    row(`${name}_processor_seconds_by_${t}s`, `${by.reduce((n, x) => n + x.n, 0).toFixed(1)}: ${by.slice(0, 40).map((x) => `${x.name} ${x.n.toFixed(2)}`).join(", ")}`);
  }
  row(`${name}_whole_computer_busy_seconds`, `${busy.toFixed(1)} of ${(seconds * cpus().length).toFixed(0)}`);
  // When: seconds of processor in each five seconds, for those that used most.
  for (const s of [...seen.values()].filter((x) => usedBy(x, seconds) >= 0.4).sort((a, b) => usedBy(b, seconds) - usedBy(a, seconds)).slice(0, 25)) {
    row(`${name}_when ${s.name}`, `from ${s.first.toFixed(1)} s: ${Array.from({ length: Math.ceil(seconds / 5) }, (_, i) => (usedBy(s, (i + 1) * 5) - usedBy(s, i * 5)).toFixed(1).replace(/^0\.0$/, "0")).join(" ")}`);
  }
  // Apple's developer tools: their own words, and who asked, by name.
  for (const s of seen.values()) if (isDeveloperTool(s)) {
    const chain: string[] = [];
    for (let at = seen.get(s.parent); at !== undefined && chain.length < 8; at = seen.get(at.parent)) chain.push(at.name);
    row(`${name}_developer_tool`, `at ${s.first.toFixed(1)} s for ${((s.at.at(-1)?.t ?? s.first) - s.first).toFixed(1)} s, ${usedBy(s, seconds)} s used: ${s.words.slice(0, 260)}${s.began === s.words ? "" : ` (first ${s.began.split(" ")[0]})`} | asked by ${chain.join(" < ") || "one that had gone"}`);
  }
}

/** One start with nobody there; then, if asked, a coding session begun by the person in a folder with a repository. */
async function one(name: string, seconds: number, session: boolean, profile = false): Promise<void> {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: user, TMPDIR: tmp, LANG: "en_US.UTF-8", MOSS_HOME: home, MOSS_PROFILE: "dev", MOSS_KEYCHAIN_SERVICE: service, MOSS_TEST_KEYCHAIN: keychain };
  const { MOSS_PROFILE: _dev, ...release } = env;
  const engine = ENGINE !== undefined ? start("engine", ENGINE, ["daemon", "run"], { ...release, ...USAGE_INERT_ENV })
    : start("engine", process.execPath, [...(profile ? ["--cpu-prof", `--cpu-prof-dir=${join(root, "prof")}`] : []), join(REPO, "scripts", "acceptance", "daemon.ts")], { ...env, ...USAGE_INERT_ENV, MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: user, MOSS_ACCEPTANCE_COMPUTER_NAME: "Alpha" });
  const roots: Record<string, string> = { [String(engine.pid)]: "engine" }, began = Date.now();
  const watching = watch(roots, seconds, 150), ports: [number, number] | undefined = profile ? [freePort(), freePort()] : undefined;
  let ended: (() => Promise<void>) | undefined;
  if (APP) {
    for (let i = 0; i < 400 && !existsSync(join(home, "run", "core.sock")); i++) await sleep(100);
    const front = join(root, "front"), appearance = join(root, "appearance"), stub = join(root, "core-stub");
    writeFileSync(front, "front"); writeFileSync(appearance, "light"); writeFileSync(stub, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const pkg = dirname(createRequire(join(DESKTOP, "package.json")).resolve("electron/package.json")), exe = join(pkg, "dist", readFileSync(join(pkg, "path.txt"), "utf8").trim());
    const app = start("app", exe, [DESKTOP, "--moss-headless", `--moss-capture=${join(root, "app.png")}`, "--use-mock-keychain", ...(ports === undefined ? [] : [`--inspect-brk=127.0.0.1:${ports[0]}`, `--remote-debugging-port=${ports[1]}`])], { ...env, MOSS_DAEMON_BIN: stub, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: front, MOSS_TEST_APPEARANCE_FILE: appearance });
    roots[String(app.pid)] = "app";
    if (ports !== undefined) ended = await profileApp(...ports);
  }
  const watched = await watching;
  await ended?.();
  const of = [...watched.seen.values()];
  say(name, watched, seconds, [30, 60, 120].filter((x) => x <= seconds));
  const running = timed().flatMap((l) => { const m = /^(\S+) .*\[plugin-host\] (\S+) is running$/.exec(l), at = m === null ? NaN : (Date.parse(m[1]!) - began) / 1000; return at >= 0 ? [`${m![2]!} at ${at.toFixed(1)} s`] : []; });
  row(`${name}_plugins_running`, running.join(", ") || "none");
  if (name === "next_start" && ENGINE === undefined) {
    const used = of.reduce((n, s) => n + usedBy(s, 30), 0), programs = of.filter((s) => /\/plugins\/opensky\//.test(s.words)).map(() => "OpenSky's program"),
      plugins = [...new Set([...of.filter((s) => s.name.startsWith("plugins ")).map((s) => s.name.slice(8)), ...programs])], tools = of.filter(isDeveloperTool);
    check("a_next_start_stays_small", used <= LIMIT_SECONDS, `${used.toFixed(1)} s of processor in 30 s, at most ${LIMIT_SECONDS}`);
    check("a_next_start_starts_no_plugin_to_ask_it", plugins.every((p) => p === "moss"), `started: ${plugins.join(", ") || "none"}`);
    check("a_next_start_runs_no_trigger_without_a_routine", !running.some((x) => /^moss\/trigger-/.test(x)), "no routine is here");
    check("a_next_start_runs_no_developer_tool", tools.length === 0, `${tools.length} ran`);
  }
  if (session) {
    const { client } = await hello(join(home, "run", "core.sock"), "app", readFileSync(join(home, "run", "app.token"), "utf8").trim(), "moss-start-cost", MOSS_PROTOCOL_VERSION);
    const auth = (await client.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: "moss/model-anthropic" })).auth;
    await client.request("plugin.auth.signIn", { id: "moss/model-anthropic", index: auth.find((a) => a.method === "api-key")!.index, key: dummyKey });
    const work = join(user, "work", "app"), git = (...args: string[]) => spawnSync("git", args, { cwd: work, env: { PATH: process.env.PATH ?? "", HOME: user } });
    mkdirSync(work, { recursive: true });
    git("init", "-q", "-b", "main"); git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
    const looking = watch(roots, 40, 40);
    await sleep(1_000);
    const computer = (await client.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
    await client.request("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work/app`, model: "anthropic/claude-opus-5-5", prompt: "Hello" }, 60_000).catch((e: unknown) => row("session_error", e instanceof Error ? e.message : String(e)));
    const looked = await looking, builds = [...looked.seen.values()].filter((s) => toolOf(s) === "xcodebuild");
    say("session_begun", looked, 40, [20, 40]);
    check("a_session_begins_with_no_xcodebuild", builds.length === 0, `${builds.length} ran`);
    client.close();
  }
  for (const proc of [...children].reverse()) { try { process.kill(-proc.pid!, "SIGTERM"); } catch { /* gone */ } }
  await sleep(8_000);
  for (const proc of children.splice(0)) { try { process.kill(-proc.pid!, "SIGKILL"); } catch { /* gone */ } }
}

interface Profile { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]; samples: number[]; timeDeltas: number[] }
/** Where a thread was during the start: milliseconds by function, itself alone and with all it called. */
function sayProfile(what: string, p: Profile, lines: [number, number]): void {
  const node = new Map(p.nodes.map((n) => [n.id, n])), parent = new Map(p.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id] as const)));
  const name = (id: number): string => { const c = node.get(id)!.callFrame; return `${c.functionName || "(anonymous)"} ${c.url.split("/").slice(-3).join("/")}:${c.lineNumber + 1}`; };
  const idle = new Set(p.nodes.filter((n) => n.callFrame.functionName === "(idle)").map((n) => n.id));
  const self = new Map<string, number>(), within = new Map<string, number>();
  let all = 0, looks = 0;
  p.samples.forEach((id, i) => {
    if (idle.has(id)) return;
    // (A gap between two looks is time the thread slept, or was held by the system: it counts as one look.)
    const ms = Math.min(p.timeDeltas[i] ?? 0, 2_000) / 1000;
    all += ms;
    looks++;
    self.set(name(id), (self.get(name(id)) ?? 0) + ms);
    const path = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) path.add(name(at));
    for (const n of path) within.set(n, (within.get(n) ?? 0) + ms);
  });
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms  ${k}`).join("\n");
  console.log(`--- profile ${what}: ${all.toFixed(0)} ms in ${looks} looks\n--- by itself\n${top(self, lines[0])}\n--- with what it called\n${top(within, lines[1])}`);
}
function sayEngineProfile(): void {
  const dir = join(root, "prof"), files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".cpuprofile")) : [];
  row("engine_profiles", files.length);
  for (const f of files) sayProfile("engine", JSON.parse(readFileSync(join(dir, f), "utf8")) as Profile, [60, 130]);
}

/** One DevTools connection: its calls, and its events. */
async function devtools(address: string, heard: (method: string, params: any, session?: string) => void = () => {}) {
  const ws = new WebSocket(address), waiting = new Map<number, (r: any) => void>();
  let next = 1;
  await new Promise<void>((ok, bad) => { ws.onopen = () => ok(); ws.onerror = () => bad(new Error("the app's DevTools didn't answer")); });
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id !== undefined) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); } else heard(m.method, m.params, m.sessionId); };
  return (method: string, params: unknown = {}, sessionId?: string): Promise<any> => new Promise((ok) => { const id = next++; waiting.set(id, ok); ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })); });
}
const answered = async (url: string): Promise<any> => { for (let i = 0; i < 1_000; i++) { try { return await (await fetch(url)).json(); } catch { await sleep(20); } } throw new Error(`nothing answers at ${url}`); };
const freePort = (): number => { const l = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }), { port } = l; l.stop(true); return port; };
/** The app's main process, which waits for this at its first line, and each of its pages from the moment it is made. The answer stops and prints them. */
async function profileApp(main: number, pages: number): Promise<() => Promise<void>> {
  const PROFILE = async (call: (m: string, p?: unknown) => Promise<unknown>) => { await call("Profiler.enable"); await call("Profiler.setSamplingInterval", { interval: 500 }); await call("Profiler.start"); await call("Runtime.runIfWaitingForDebugger"); };
  const inMain = await devtools((await answered(`http://127.0.0.1:${main}/json/list`))[0].webSocketDebuggerUrl);
  await PROFILE((m, p) => inMain(m, p));
  const seen = new Map<string, string>(), ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  const browser = await devtools((await answered(`http://127.0.0.1:${pages}/json/version`)).webSocketDebuggerUrl, (method, p) => {
    if (method !== "Target.attachedToTarget") return;
    seen.set(p.sessionId, `${p.targetInfo.type} ${String(p.targetInfo.url).split(/[?#]/)[0]!.split("/").slice(-3).join("/")}`);
    // (A frame in a process of its own is told of by the page that holds it.)
    void browser("Target.setAutoAttach", ATTACH, p.sessionId).then(() => PROFILE((m, q) => browser(m, q, p.sessionId)));
  });
  await browser("Target.setAutoAttach", ATTACH);
  return async () => {
    const stopped = (call: Promise<any>): Promise<Profile | undefined> => Promise.race([call.then((r) => r?.profile as Profile | undefined), sleep(10_000).then(() => undefined)]);
    const own = await stopped(inMain("Profiler.stop"));
    row("app_main_profile", own !== undefined);
    if (own !== undefined) sayProfile("app main", own, [60, 130]);
    // (One that has gone meanwhile has none to give.)
    const pages = await Promise.all([...seen].map(async ([session, what]) => ({ what, p: await stopped(browser("Profiler.stop", {}, session)) })));
    row("app_page_profiles", `${pages.filter((x) => x.p !== undefined).length} of ${pages.length}`);
    for (const { what, p } of pages) if (p !== undefined) sayProfile(`page ${what}`, p, [30, 70]);
  };
}

const dummyKey = `sk-ant-probe-dummy-${randomBytes(12).toString("hex")}`;
const service = `com.waifucave.moss.core.test.start-${randomBytes(4).toString("hex")}`;
async function main(): Promise<void> {
  const fake = startFakeAnthropic({ key: dummyKey, writePath: join(root, "w.txt"), writeContent: "x\n" });
  spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, keychain]);
  spawnSync("security", ["set-keychain-settings", keychain]);
  writeFileSync(join(home, "settings.json"), `${JSON.stringify({ schemaVersion: 1, providers: { anthropic: { baseUrl: fake.url } } })}\n`, { mode: 0o600 });
  const built = ENGINE !== undefined ? { status: 0, stderr: "" } : spawnSync(process.execPath, ["-e", `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
    const { readdirSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sources = ${JSON.stringify(join(REPO, "plugins"))};
    await buildDevBundledPlugins({ sources, ids: readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort(), mossHome: ${JSON.stringify(home)} });
  `], { cwd: REPO, env: { ...process.env, HOME: user, MOSS_HOME: home }, encoding: "utf8", timeout: 600_000 });
  if (built.status !== 0) throw new Error(`the bundled plugins didn't build: ${built.stderr.slice(-300)}`);
  row("cores", cpus().length);
  // Without its runtime OpenSky's program ends at once, at every start, and its tools are never listed: not what a person has.
  if (ENGINE === undefined) check("opensky_is_here", existsSync(join(REPO, "plugins/moss/plugins/opensky/runtime/src/cli.mjs")), "scripts/fetch-runtime.ts of the opensky plugin");
  row("git_of_the_path", spawnSync("which", ["-a", "git"], { encoding: "utf8" }).stdout.trim().split("\n").join(", "));
  await one("first_start", 45, false);
  await one("next_start", 60, ENGINE === undefined);
  if (process.argv.includes("--profile")) { await one("profiled_start", 30, false, true); sayEngineProfile(); }
  fake.close();
}

main().catch((e) => { failed++; row("error", e instanceof Error ? e.message : String(e)); console.log(logOf("engine").split("\n").slice(-30).map((l) => l.slice(0, 300)).join("\n")); }).finally(async () => {
  for (const proc of children) { try { process.kill(-proc.pid!, "SIGKILL"); } catch { /* gone */ } }
  spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  console.log(`--- the engine's lines on its plugins\n${timed().filter((l) => /plugin-host\]|\[parts\]|listed|plugin MCP|model-plugins\]|start's named steps/.test(l)).slice(0, 160).map((l) => l.slice(0, 260)).join("\n")}`);
  try { rmSync(root, { recursive: true, force: true }); } catch { /* the runner goes with it */ }
  row("result", failed === 0 ? "pass" : "fail");
  process.exit(failed === 0 ? 0 : 1);
});
