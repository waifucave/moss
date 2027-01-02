// A home folder is called as its person's account is: with a space, an umlaut, an apostrophe, a bracket, in Japanese, with an "&" and a "%".
// In each of them MOSS's plugins run, held as anywhere else: a `bun` a plugin starts takes MOSS's own config and its load guard, whoever
// starts it. (A person called Jo Smith had no plugin at all: Bun's options, which carry both, were taken for unable to hold a space.)
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, type WritableSocket } from "@waifucave/moss-protocol";
import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { startContained } from "../src/agents/process/launch";
import { spawnPlan } from "../src/agents/process/spawn-plan";
import { programStart } from "../src/agents/program-path";
import { runCapture } from "../src/agents/backend";
import { launcherText } from "../src/browser/own-browser";
import { linkPath, placeLink } from "../src/cli-path/link";
import { outsideApi } from "../src/plugin-host/api/outside";
import { PluginSpawns } from "../src/plugin-host/api/outside-spawns";
import { HookRunner } from "../src/plugins/hook-runner";
import { pluginFenceAvailable } from "../src/registry/plugin-fence";
import { bunOptions, ensurePluginRunFiles, guardedPluginEnv, pluginBunFlags } from "../src/registry/plugin-run";
import { StreamHub } from "../src/streams/hub";
import { onDarwin } from "./helpers/darwin-only"; // so the macOS job runs this file too (scripts/platform-tests.ts)

setDefaultTimeout(120_000);
const win = process.platform === "win32";
const NAMES = ["jo", "Jo Smith", "Zoë Müller", "山田 太郎", "Conor O'Brien", "Team [A] (1)", "R&D 100% x", "Class 100% x", "Up ^ down"];

/** npm's own `.cmd` for a program that is a script (cmd-shim 8), byte for byte. */
const npmShim = (entry: string): string => [
  "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${entry}" %*`, "",
].join("\r\n");

const made: string[] = [];
let engine: { process: Bun.Subprocess<"ignore", "pipe", "inherit">; stop: string } | undefined;
afterEach(async () => {
  if (engine !== undefined) writeFileSync(engine.stop, "");
  await engine?.process.exited;
  engine = undefined;
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});
function person(name: string): { user: string; home: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hn-")));
  made.push(base);
  const user = join(base, name), home = join(user, ".moss");
  mkdirSync(home, { recursive: true });
  return { user, home };
}

test("the options Bun is given: a path with a space is one option, any other is as it was", () => {
  expect(bunOptions(["--config=/Users/jo/x.toml", "--no-macros"])).toBe("--config=/Users/jo/x.toml --no-macros");
  expect(bunOptions(["--config=/Users/Jo Smith/x.toml", "--no-macros"])).toBe('"--config=/Users/Jo Smith/x.toml" "--no-macros"');
  expect(bunOptions(["--preload=C:\\Users\\Jo Smith\\g.mjs"])).toBe('"--preload=C:\\\\Users\\\\Jo Smith\\\\g.mjs"');
});

describe.each(NAMES)("a person called %s", (name) => {
  test("a plugin's own bun, and one that starts: MOSS's config instead of the plugin's, and only the plugin's own files", () => {
    const { user, home } = person(name);
    const files = ensurePluginRunFiles(join(home, "run"), { mossHome: home });
    const plugin = join(home, "plugins", "tarot");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(user, "other.ts"), "console.log(\"another folder's file\");\n");
    writeFileSync(join(plugin, "own.ts"), "globalThis.pluginConfig = true;\n");
    writeFileSync(join(plugin, "bunfig.toml"), "preload = [\"./own.ts\"]\n");
    writeFileSync(join(plugin, "say.ts"), [
      "const config = globalThis.pluginConfig === true;",
      `const other = await import(${JSON.stringify(join(user, "other.ts"))}).then(() => "loaded", () => "refused");`,
      "console.log(JSON.stringify({ config, other, flags: process.execArgv, args: process.argv.slice(2) }));", "",
    ].join("\n"));
    writeFileSync(join(plugin, "start.ts"), "const r = Bun.spawnSync([process.execPath, \"say.ts\", \"two words\"], { cwd: import.meta.dir, env: process.env });\nprocess.stdout.write(r.stdout); process.stderr.write(r.stderr);\n");
    const said = (entry: string, env: Record<string, string | undefined>) => {
      const r = Bun.spawnSync([process.execPath, entry, ...(entry === "say.ts" ? ["two words"] : [])], { cwd: plugin, env, stdout: "pipe", stderr: "pipe" });
      const line = r.stdout.toString().trim().split("\n").at(-1) ?? "";
      return line.startsWith("{") ? (JSON.parse(line) as unknown) : `${line} ${r.stderr.toString().slice(0, 400)}`;
    };
    const plain = { ...process.env, NODE_ENV: undefined, NODE_OPTIONS: undefined, BUN_OPTIONS: "" };
    // Bun by itself takes the plugin's config and any file: what the two rows below tell apart.
    expect(said("say.ts", plain)).toEqual({ config: true, other: "loaded", flags: [], args: ["two words"] });
    const env = guardedPluginEnv(plain, { pluginRoot: plugin, files, shared: [] });
    expect(said("say.ts", env)).toEqual({ config: false, other: "refused", flags: pluginBunFlags(files), args: ["two words"] });
    expect(said("start.ts", env)).toEqual({ config: false, other: "refused", flags: pluginBunFlags(files), args: ["two words"] });
  });

  test("a plugin's hook runs its script, held to the plugin's own files", async () => {
    const { user, home } = person(name);
    const files = ensurePluginRunFiles(join(home, "run"), { mossHome: home });
    const plugin = join(home, "plugins", "tarot");
    mkdirSync(join(plugin, "hooks"), { recursive: true });
    writeFileSync(join(user, "other.ts"), "");
    writeFileSync(join(plugin, "hooks", "check.ts"), `const other = await import(${JSON.stringify(join(user, "other.ts"))}).then(() => "loaded", () => "refused");\nconsole.log("the hook ran, another file " + other);\n`);
    // On a Mac it runs in the plugin sandbox, whose rules name these paths.
    expect(pluginFenceAvailable()).toBe(onDarwin);
    const runner = new HookRunner({ files, shared: [], fence: { userHome: user } });
    const r = await runner.run({ pluginId: "tarot", command: "bun hooks/check.ts", cwd: plugin }, { event: "e", sessionId: "s", pluginId: "tarot", ts: 0 });
    expect([r.status, r.stdout.trim(), r.reason]).toEqual(["ok", "the hook ran, another file refused", undefined]);
  });

  test("the program a browser starts for OpenSky's extension, and the moss command; on Windows an agent of npm's too", async () => {
    const { user, home } = person(name);
    const script = join(home, "sky folder", "host.mjs"), launcher = join(home, "bin", win ? "moss-browser-host.cmd" : "moss-browser-host"), socket = join(home, "run", "browser.sock");
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(join(home, "bin", "daemon"), { recursive: true });
    writeFileSync(script, "console.log(JSON.stringify([process.env.OPENSKY_BROWSER_SOCKET, process.argv.slice(2)]));\n");
    writeFileSync(launcher, launcherText({ bun: process.execPath, script, socket }, process.platform), { mode: 0o755 });
    // As Chromium starts a native messaging host that is a .cmd (launch_context_win.cc: `/d /s /c "<line>"`): an "&" in the path is the path's.
    const run = (file: string, args: string[]) => (win ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${file}" ${args.map((a) => `"${a}"`).join(" ")}"`], { windowsHide: true, windowsVerbatimArguments: true }) : spawnSync(file, args));
    const r = run(launcher, ["chrome-extension://abc/"]);
    expect([r.stdout.toString().trim(), r.stderr.toString()]).toEqual([JSON.stringify([socket, ["chrome-extension://abc/"]]), ""]);
    if (!win) return; // a symbolic link elsewhere
    const engine = join(home, "bin", "daemon", "moss-core.exe");
    writeFileSync(engine, readFileSync(process.execPath));
    expect(placeLink(home, engine, "windows")).toBe(true);
    expect(run(linkPath(home, "windows"), ["--version"]).stdout.toString().trim()).toBe(Bun.version);
    // A coding agent among the person's npm programs: npm's own .cmd, on the node.exe beside it, then on the one on the PATH. A single "%" is only
    // the path's, so cmd.exe runs the .cmd there; with an "&" or a "^" what the .cmd runs is started without it. Nothing else runs either way: the
    // .cmd names its folder without quotes, and what stands after an "&" would be a program `D` of the working folder.
    const npm = join(user, "AppData", "Roaming", "npm"), entry = join(npm, "node_modules", "agent", "cli.js"), nodejs = join(user, "nodejs"), work = join(user, "work");
    for (const d of [dirname(entry), nodejs, work]) mkdirSync(d, { recursive: true });
    writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)));\n");
    writeFileSync(join(npm, "agent.cmd"), npmShim("node_modules\\agent\\cli.js"));
    writeFileSync(join(work, "D.cmd"), "@echo ran> ran.txt\r\n");
    linkSync(engine, join(npm, "node.exe"));
    linkSync(engine, join(nodejs, "node.exe"));
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH")), PATH: `${nodejs};${dirname(process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe")}` };
    for (const where of ["beside", "on the PATH"]) {
      if (where === "on the PATH") rmSync(join(npm, "node.exe"));
      const [start, ...before] = await programStart(join(npm, "agent.cmd"), env);
      const plan = spawnPlan(start, [...before, "acp", "two words"]);
      expect([where, plan.verbatim]).toEqual([where, !/[&^]/.test(name)]);
      const r = spawnSync(plan.file, plan.args, { cwd: work, env, windowsHide: true, windowsVerbatimArguments: plan.verbatim, encoding: "utf8" });
      expect([where, r.stdout.trim(), r.stderr, existsSync(join(work, "ran.txt"))]).toEqual([where, JSON.stringify(["acp", "two words"]), "", false]);
      expect((await runCapture(join(npm, "agent.cmd"), ["--version"], env, 20_000)).trim()).toBe('["--version"]');
      const agent = await startContained({ command: join(npm, "agent.cmd"), args: ["acp"], cwd: work, env });
      let said = "";
      agent.onData((c) => { said += Buffer.from(c).toString(); });
      expect([(await agent.exited).code, said.trim(), existsSync(join(work, "ran.txt"))]).toEqual([0, '["acp"]', false]);
    }
    // A plugin's spawn of it: run in the person's folder.
    writeFileSync(entry, "require('node:fs').writeFileSync('started.json', JSON.stringify(process.argv.slice(2)));\n");
    linkSync(engine, join(npm, "node.exe"));
    const record = { id: "p", enabled: true, state: "running", treeHash: "t", manifest: {} } as never;
    const spawns = new PluginSpawns({
      hub: new StreamHub(), userHome: work, registry: { get: () => record, watch: () => () => {} }, declared: () => [{ name: "agent", program: "agent" }] as never,
      resolve: () => ({ at: join(npm, "agent.cmd") }), stopGraceMs: 100,
    });
    try {
      await spawns.spawn({ pluginId: "p", process: {} as never, record }, "agent", ["acp", "two words"], {}).catch((e: Error) => { throw new Error(`the spawn: ${e.message}`); });
      for (const until = Date.now() + 10_000; !existsSync(join(work, "started.json")) && Date.now() < until;) await Bun.sleep(20);
      await Bun.sleep(50);
      expect([JSON.parse(readFileSync(join(work, "started.json"), "utf8")), existsSync(join(work, "ran.txt"))]).toEqual([["acp", "two words"], false]);
    } finally {
      spawns.close();
    }
    writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)));\n");
    // A plugin's own call for a program of the person's: the same start, and where there is none its answer says that it is the place.
    writeFileSync(join(npm, "other.cmd"), "@echo other\r\n");
    const api = outsideApi({ userHome: user, mossHome: home, path: () => env.PATH.concat(`;${npm}`) });
    const ctx = { pluginId: "p", record: { manifest: { host: { outside: { programs: ["agent", "other"] } } } } } as never;
    const outside = (program: string, args: string[] = []) => (api["outside.run"]!(ctx, [program, args]) as Promise<{ stdout: string }>).then((x) => x.stdout.trim(), (e: Error) => e.message);
    expect(await outside("agent", ["acp"])).toBe('["acp"]');
    expect(await outside("other")).toStartWith(/[&^]/.test(name) ? "outside.run can't start other from where it is: a .cmd's path holds" : "other");
  });
});

/** A connection to the engine: requests by id. */
async function rpc(path: string) {
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  const decoder = new LineDecoder();
  let next = 1;
  const over = () => { for (const [id, answer] of pending) { pending.delete(id); answer({ error: { message: "the connection closed" } }); } };
  const socket = await Bun.connect({ unix: await engineEndpoint(path), socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
        if (typeof m["id"] === "number") { pending.get(m["id"])?.(m); pending.delete(m["id"]); }
      }
    },
    close: over, error: over,
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    request(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = next++;
      const answer = new Promise<Record<string, unknown>>((r) => pending.set(id, r));
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return answer;
    },
    close() { socket.end(); },
  };
}

test.each(NAMES)("an engine whose home is %s's: a plugin starts in it and answers", async (name) => {
  const { user, home } = person(name);
  const folder = join(home, "plugins", "tarot");
  mkdirSync(join(folder, "host"), { recursive: true });
  writeFileSync(join(folder, "moss.json"), JSON.stringify({ manifest: 1, id: "tarot", name: "Tarot", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js" }, capabilities: [] }));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(folder, "host", "index.js"), "export const ui = { draw: async (args) => `the ${args.card}` };\n");
  const stop = join(user, "stop");
  const started = Bun.spawn([process.execPath, "--preload", join(import.meta.dir, "preload.ts"), join(import.meta.dir, "helpers", "home-engine.ts"), home, user, stop], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "pipe", stderr: "inherit", windowsHide: true });
  engine = { process: started, stop };
  let said = "", at = "";
  for await (const chunk of started.stdout) {
    said += Buffer.from(chunk).toString();
    const line = /^listening (".*")$/m.exec(said);
    if (line !== null) { at = JSON.parse(line[1]!) as string; break; }
  }
  expect([at === "", said.slice(at === "" ? -2_000 : said.length)]).toEqual([false, ""]);
  const app = await rpc(at);
  const hello = await app.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "test-app", features: ["app.quit"] });
  expect(hello["error"]).toBeUndefined();
  const pluginNow = async () => ((await app.request("plugin.get", { id: "tarot" }))["result"] as { plugin: { state: string } } | undefined)?.plugin;
  const until = async (what: () => Promise<boolean>) => { const t0 = Date.now(); while (!(await what()) && Date.now() - t0 < 60_000) await Bun.sleep(20); };
  await until(async () => (await pluginNow()) !== undefined);
  expect((await app.request("plugin.setEnabled", { id: "tarot", enabled: true }))["error"]).toBeUndefined();
  await until(async () => ["running", "error", "crashed", "failed"].includes((await pluginNow())?.state ?? ""));
  expect(await pluginNow()).toMatchObject({ state: "running" });
  const drawn = await app.request("plugin.layer.api", { pluginId: "tarot", call: "host.call", args: ["draw", { card: "sun" }] });
  expect([drawn["error"], (drawn["result"] as { result?: unknown } | undefined)?.result]).toEqual([undefined, "the sun"]);
  expect(existsSync(join(home, "run", "plugin-host", "plugin-run"))).toBe(true);
  app.close();
});
