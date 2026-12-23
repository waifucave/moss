// OpenSky computer use end to end on a real Mac (spec §5.2), the first live row. It is not a `*.test.ts` file (no suite
// picks it up), and it refuses to run unless a built helper app is named. It runs THIS plugin as it ships: its real
// `moss.json`, its launcher `bin/opensky`, OpenSky's runtime in `runtime/` (scripts/fetch-runtime.ts) and a built
// `MOSS Screen.app` with OpenSky's part in it (scripts/bundled-binaries.ts), through MOSS's real helper supervisor (`PluginHelpers`,
// which starts the app through Launch Services), the real plugin fence and `StdioMcpLauncher`:
//
//   cd packages/core && MOSS_TEST_OPENSKY_HELPER_APP=<MOSS Screen.app> \
//     bun test <this file, absolute path> --timeout 600000
//
// It draws nothing unless `MOSS_TEST_OPENSKY_SCREEN=1` (the Calculator row, which reads and presses another app's
// window). The manifest says `availability: not-yet`; this proof starts the plugin as if it were turned on.
//
// Rows, each one plain evidence line `[opensky live evidence] (n) ...` that says what works or what is refused:
//   (0) the helper's Accessibility and Screen Recording grants read true (`ping` with `prompt: false`); when either is
//       false the proof stops there and no other row runs: nothing here ever raises a macOS privacy prompt
//   (1) PluginHelpers started the helper (its pid, its executable inside the copied app)
//   (2) the stdio server was started under the plugin fence (sandbox-exec)
//   (3) MCP `initialize`, and `tools/list` shows exactly `js` and `js_reset`
//   (4) a pure-JS `js` call returns its value
//   (5) `js_reset` drops a name kept before it
//   (6) SCREEN ONLY: through `js` and OpenSky's own `cua` API, Calculator's window is read (accessibility tree and a
//       picture), 7 + 5 = is pressed, and the display reads 12
//   (7) the plugin is turned off: the helper gets SIGTERM and exits
// `MOSS_TEST_OPENSKY_HOME_BASE` names the folder the short temp home is made in (default `/tmp`: a socket's path has
// 104 bytes on macOS, and the home's has no space and no `node_modules` above it).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
// The engine's own code, loaded by a computed path: this plugin's type check never follows it into packages/core.
const CORE = join(import.meta.dir, "..", "..", "..", "..", "..", "packages", "core", "src");
const core = async (file: string) => (await import(join(CORE, file))) as Record<string, any>;
const { processImage } = await core("platform/caller-probe.ts");
const { pluginStdioPrepare, StdioMcpLauncher } = await core("computers/stdio-mcp.ts");
const { pluginDataFolder } = await core("plugin-host/paths.ts");
const { helperPaths, PluginHelpers, realHelperWorld } = await core("registry/plugin-helper.ts");
const { pluginFenceAvailable } = await core("registry/plugin-fence.ts");
const { ensurePluginRunFiles, isTestKeychainService } = await core("registry/plugin-run.ts");
const { PluginSecretFiles } = await core("registry/secret-files.ts");

interface McpChannel {
  send(message: Record<string, unknown>): void;
  onMessage(fn: (message: Record<string, unknown>) => void): () => void;
  close(): void;
}
type PluginRecord = Record<string, unknown>;
type RegistryChange = Record<string, unknown>;

const APP = process.env["MOSS_TEST_OPENSKY_HELPER_APP"];
const SCREEN = process.env["MOSS_TEST_OPENSKY_SCREEN"] === "1";
const BASE = process.env["MOSS_TEST_OPENSKY_HOME_BASE"] ?? "/tmp";
if (process.platform !== "darwin" || APP === undefined || APP === "") throw new Error("this proof starts a real app through Launch Services: it runs on a Mac only (MOSS_TEST_OPENSKY_HELPER_APP names a built MOSS Screen.app)");
if (!pluginFenceAvailable()) throw new Error("this proof needs the plugin fence (sandbox-exec)");
if (!isTestKeychainService(process.env["MOSS_KEYCHAIN_SERVICE"])) throw new Error("this proof runs under core's test preload (a throwaway Keychain service, and the test's own Bun as the plugin Bun): run it with `bun test` from packages/core");
setDefaultTimeout(540_000);

const PLUGIN = join(import.meta.dir, "..");
const PLUGIN_ID = "moss/opensky";
const SERVER = "opensky";
const evidence = (line: string) => console.log(`[opensky live evidence] ${line}`);

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

let nextId = 1;
function request(ch: McpChannel, method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000, label = method): Promise<Record<string, unknown>> {
  const id = nextId++;
  let off: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = new Promise<Record<string, unknown>>((resolve) => {
    off = ch.onMessage((m) => {
      if (m.id !== id) return;
      resolve(m);
    });
    ch.send({ jsonrpc: "2.0", id, method, params });
  });
  // A server that stopped answering fails the row with a plain message instead of hanging past the test's timeout (the
  // `finally` below then still stops the server and the helper).
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the server did not answer ${label} within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
  });
  return Promise.race([answered, late]).finally(() => {
    off?.();
    if (timer !== undefined) clearTimeout(timer);
  });
}

interface Called {
  text: string;
  images: number;
  isError: boolean;
  error: string | undefined;
}
async function callTool(ch: McpChannel, name: string, args: Record<string, unknown>, waitMs = 60_000): Promise<Called> {
  const r = await request(ch, "tools/call", { name, arguments: args }, waitMs, `tools/call ${name}`);
  const result = r.result as { content?: { type: string; text?: string }[]; isError?: boolean } | undefined;
  const content = result?.content ?? [];
  return {
    text: content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"),
    images: content.filter((c) => c.type === "image").length,
    isError: result?.isError === true || r.error !== undefined,
    error: r.error === undefined ? undefined : JSON.stringify(r.error),
  };
}
const js = (ch: McpChannel, code: string, timeoutMs = 60_000) => callTool(ch, "js", { code, timeout_ms: timeoutMs }, timeoutMs + 10_000);
const clip = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n)}...(${s.length} chars)` : s);

/** Source lines of the copied runtime that could ask macOS for a privacy prompt: a `prompt: true`, a `prompt = true`
 *  default, and every use of the word `permissions`. */
function promptScan(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mjs|js)$/.test(name)) {
        readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (/prompt\s*[:=]\s*true|permissions/.test(line)) found.push(`${p.slice(dir.length + 1)}:${i + 1} ${line.trim()}`);
        });
      }
    }
  };
  walk(dir);
  return found;
}

/** Whether this login session's screen is locked (a read of the session's own state; it prints nothing else). */
function screenLocked(): boolean {
  try {
    return /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(execFileSync("/usr/sbin/ioreg", ["-n", "Root", "-d1"], { encoding: "utf8", timeout: 10_000 }));
  } catch {
    return false;
  }
}

/** Calculator's pid by its bundle id, or undefined when it is not running. */
function calculatorPid(): number | undefined {
  try {
    const out = execFileSync("/usr/bin/lsappinfo", ["info", "-only", "pid", "-app", "com.apple.calculator"], { encoding: "utf8", timeout: 10_000 });
    const m = /"pid"\s*=\s*(\d+)/.exec(out);
    return m === null ? undefined : Number(m[1]);
  } catch {
    return undefined;
  }
}

/** The Calculator row's script: one `js` call, every step recorded in `out`, printed as one `ROW6 {json}` line. Buttons
 *  are found by name in the element list (never by position) and clicked by element number, as the runtime's own guide
 *  says a background app is driven. */
const CALCULATOR_JS = `
const tokensOf = (rest) => rest.replace(/[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g, "").toLowerCase().split(/[\\s,:]+/).filter(Boolean);
const buttonFor = (text, names) => {
  for (const line of text.split("\\n")) {
    const m = line.match(/^\\s*(\\d+) button\\b(.*)$/);
    if (m && tokensOf(m[2]).some((t) => names.includes(t))) return Number(m[1]);
  }
  return null;
};
const displayOf = (text) => text.split("\\n").map((line) => line.match(/^\\s*\\d+ text\\b(.*)$/)).filter(Boolean).map((m) => m[1].replace(/[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g, "").trim());
const out = { steps: [] };
let st = "";
// (the runtime keeps a name declared at the start of a line, so the body of this block is indented)
try {
  const listed = (await cua.listApps()).find((a) => a.id === "com.apple.calculator");
  out.runningBefore = listed ? listed.isRunning : "unlisted";
  const calc = await cua.getApp("Calculator");
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const hasWindow = (text) => /^\\s*\\d+ standard window\\b/m.test(text);
  let first = null;
  let attempts = 0;
  let lastError = "";
  while (attempts < 10 && !(first && hasWindow(first.state))) {
    if (attempts > 0) await pause(1000);
    attempts += 1;
    try { first = await calc.getAXStateAndScreenshot({ disableDiffing: true, emit: false }); }
    catch (error) { lastError = String(error && error.message ? error.message : error); }
  }
  out.readAttempts = attempts;
  out.firstReadError = lastError;
  if (first === null || !hasWindow(first.state)) throw new Error("Calculator's window was not in the element list after " + attempts + " reads (one per second): " + lastError);
  st = first.state;
  out.shotBytes = first.screenshot ? first.screenshot.length : 0;
  out.treeChars = st.length;
  out.buttons = (st.match(/^\\s*\\d+ button\\b/gm) || []).length;
  out.displayBefore = displayOf(st);
  const press = async (label, names) => {
    const index = buttonFor(st, names);
    if (index === null) { out.steps.push(label + ": no such button in the list"); return false; }
    try { await calc.click(index); }
    catch (error) {
      out.steps.push(label + ": click refused (" + String(error && error.message ? error.message : error) + "), reading the window again");
      await pause(1000);
      st = await calc.getAXState({ disableDiffing: true, emit: false });
      const again = buttonFor(st, names);
      if (again === null) return false;
      await calc.click(again);
    }
    st = await calc.getAXState({ disableDiffing: true, emit: false });
    out.steps.push(label + ": clicked element " + index);
    return true;
  };
  await press("clear", ["clear", "all-clear", "ac"]);
  await press("7", ["7", "seven"]);
  await press("+", ["+", "add", "plus"]);
  await press("5", ["5", "five"]);
  await press("=", ["=", "equals"]);
  out.displayAfter = displayOf(st);
  out.twelve = out.displayAfter.some((d) => tokensOf(d).includes("12"));
} catch (error) {
  out.error = String(error && error.message ? error.message : error);
}
if (!out.twelve) out.tree = st.slice(0, 2500);
nodeRepl.write("ROW6 " + JSON.stringify(out));
`;

describe("OpenSky on a real Mac", () => {
  test("its helper, its fenced stdio server and its tools, from the plugin as it ships", async () => {
    // A short home: `<home>/run/plugin-helpers/<key>/h.sock` is well under 104 bytes.
    mkdirSync(BASE, { recursive: true });
    const home = realpathSync(mkdtempSync(join(BASE, "mh-")));
    const userHome = realpathSync(mkdtempSync(join(BASE, "mu-")));
    temps.push(home, userHome);
    const root = join(home, "plugins", "moss", "plugins", "opensky");
    mkdirSync(root, { recursive: true });
    for (const item of ["moss.json", "bin", "runtime"]) {
      if (!existsSync(join(PLUGIN, item))) throw new Error(`${join(PLUGIN, item)} is missing: fetch the runtime first (scripts/fetch-runtime.ts)`);
      cpSync(join(PLUGIN, item), join(root, item), { recursive: true });
    }
    const app = join(home, "MOSS Screen.app");
    const copied = spawnSync("/usr/bin/ditto", [APP!, app]);
    const signed = spawnSync("/usr/bin/codesign", ["--verify", app]);
    const launcherMode = statSync(join(root, "bin", "opensky")).mode & 0o111;
    evidence(`copied into a short home; the app's signature verifies: ${copied.status === 0 && signed.status === 0}; bin/opensky is executable: ${launcherMode === 0o111}`);
    expect(copied.status).toBe(0);
    expect(signed.status).toBe(0);
    expect(launcherMode).toBe(0o111);
    const scan = promptScan(join(root, "runtime", "src"));
    evidence(`the runtime's source lines that could ask macOS for a privacy prompt (prompt: true, a prompt = true default, or the word permissions): ${JSON.stringify(scan)}`);

    // The record and the entry come from the real moss.json, placeholders intact: the engine fills `${plugin}` and
    // `${helperSocket}` (pluginStdioPrepare, resolvedPluginStdioMcpServer).
    const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8")) as { contributes: { mcpServers: Record<string, Record<string, unknown>> } };
    let record = { id: PLUGIN_ID, parent: "moss", source: "bundled", folder: root, enabled: true, state: "running", treeHash: "tree-1", manifest } as unknown as PluginRecord;
    const fns = new Set<(c: RegistryChange) => void>();
    const entries = Object.entries(manifest.contributes.mcpServers).map(([name, value]) => ({ point: "mcpServers", pluginId: PLUGIN_ID, ref: `mcpServers/${name}`, entryId: name, state: "active" as const, value: { ...value, name } }));
    const registry = {
      get: (id: string) => (id === PLUGIN_ID ? record : undefined),
      entries: () => entries,
      watch: (fn: (c: RegistryChange) => void) => { fns.add(fn); return () => fns.delete(fn); },
    };
    const lines: string[] = [];
    const stderr: string[] = [];
    const helpers = new PluginHelpers({ home, registry, app: { path: () => app, allowed: async () => true, watch: () => () => {} }, log: (l: string) => { lines.push(l); evidence(`engine log: ${l}`); } });
    const guard = { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: { userHome }, helper: (id: string) => helpers.access(id) };
    const prepare = pluginStdioPrepare({
      registry: registry as never, guard, secretFiles: new PluginSecretFiles(home), dataDir: (id: string) => pluginDataFolder(home, id),
      settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }),
    });
    const launcher = new StdioMcpLauncher({ prepare, stopGraceMs: 1_500, log: (l: string) => evidence(`engine log: ${l}`), stderr: (_id: string, _server: string, line: string) => { stderr.push(line); if (stderr.length > 40) stderr.shift(); } });
    const paths = helperPaths(home, PLUGIN_ID);
    const appReal = realpathSync(app);
    const inApp = (pid: number | undefined) => pid !== undefined && (processImage(pid) ?? "").startsWith(join(appReal, "Contents", "MacOS"));
    // Whatever stops this process (the proof's time cap) stops the helper too.
    const onSignal = () => {
      helpers.close();
      void launcher.close().finally(() => process.exit(143));
      setTimeout(() => process.exit(143), 4_000).unref();
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
    const failures: string[] = [];
    const row = async (n: string, fn: () => Promise<string>) => {
      try {
        evidence(`(${n}) ${await fn()}`);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        evidence(`(${n}) FAILED: ${why}`);
        failures.push(`(${n}) ${why}`);
      }
    };
    let calcStartedHere: number | undefined;
    try {
      // ---- (0) the grants gate, before any server runs and before anything could capture the screen. The helper
      // is started by the supervisor under a lease of this proof's own (held until the server has taken its own, since
      // the last lease given back stops the helper); `ping` asks with `prompt: false` and never launches anything.
      const gateLease = helpers.access(PLUGIN_ID)!.acquire();
      const { SocketClient } = (await import(join(root, "runtime", "src", "backends", "driver-client.mjs"))) as { SocketClient: new (o: { socketPath: string }) => { request(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<{ accessibility?: boolean; screenRecording?: boolean }>; close(): Promise<void> } };
      const t0 = Date.now();
      for (let i = 0; i < 1_800 && !existsSync(paths.socket); i++) await Bun.sleep(50);
      evidence(`helper socket ${paths.socket} (${Buffer.byteLength(paths.socket)} bytes) exists: ${existsSync(paths.socket)}, after ${Date.now() - t0} ms`);
      if (!existsSync(paths.socket)) {
        evidence("(0) FAILED: no helper listened on its socket within 90 s; no other row runs");
        throw new Error("(0) no helper listened on its socket within 90 s");
      }
      const gate = new SocketClient({ socketPath: paths.socket });
      let grants: { accessibility?: boolean; screenRecording?: boolean };
      try {
        grants = await gate.request("ping", { prompt: false }, 30_000);
      } finally {
        await gate.close();
      }
      const line = `grants of the helper (ping, prompt: false): accessibility=${grants.accessibility === true} screenRecording=${grants.screenRecording === true}`;
      if (grants.accessibility !== true || grants.screenRecording !== true) {
        evidence(`(0) FAILED: ${line}; no other row runs`);
        throw new Error(`(0) ${line}; no other row ran`);
      }
      evidence(`(0) ${line}`);

      // ---- the server: its first start takes the helper's lease and waits for the helper (bounded).
      const opened = Date.now();
      let openedMs = 0;
      const ch: McpChannel | undefined = await launcher.openMcp(PLUGIN_ID, SERVER).then(
        (c: McpChannel) => {
          openedMs = Date.now() - opened;
          evidence(`the stdio server was opened after ${openedMs} ms`);
          return c;
        },
        (err: unknown) => {
          evidence(`the stdio server did not open: ${err instanceof Error ? err.message : String(err)}; its stderr: ${JSON.stringify(stderr.slice(-8))}`);
          failures.push("the stdio server did not open");
          return undefined;
        },
      );
      gateLease.release();
      let pid = helpers.pidOf(PLUGIN_ID);
      for (let i = 0; i < 300 && pid === undefined && ch !== undefined; i++) {
        await Bun.sleep(50);
        pid = helpers.pidOf(PLUGIN_ID);
      }

      // ---- (1) the supervisor started the helper.
      await row("1", async () => {
        const named = existsSync(paths.pidFile);
        const found = realHelperWorld.instances(appReal);
        const said = lines.filter((l) => l.includes("helper MOSS Screen.app")).map((l) => l.replace(home, "<home>"));
        if (pid === undefined) throw new Error(`PluginHelpers has no helper pid; the helper wrote its pid file (${paths.pidFile.replace(home, "<home>")}): ${named}; running instances of the copied app by path: ${found.length}; engine lines: ${JSON.stringify(said)}`);
        const image = processImage(pid);
        expect(inApp(pid)).toBe(true);
        const line = `PluginHelpers started the helper: pid ${pid}, its executable ${image}, inside the copied app: ${inApp(pid)}; the helper wrote its pid file (helper.pid beside its socket, §5.2): ${named}; the server opened after ${openedMs} ms; engine lines: ${JSON.stringify(said)}`;
        // The start contract: the helper writes its own pid. Without it the supervisor takes the first start as failed
        // after its whole wait and finds the helper by its path on the restart.
        if (!named) throw new Error(`${line}. The helper never wrote helper.pid, so the first start waited for it in vain and the pid was found by path on the restart`);
        return line;
      });

      // ---- (2) the fence.
      await row("2", async () => {
        const prepared = await prepare(PLUGIN_ID, SERVER);
        const fenced = JSON.stringify(prepared.config).includes("/usr/bin/sandbox-exec");
        prepared.release?.();
        const running = launcher.running().find((r: { server: string }) => r.server === SERVER);
        if (!fenced) throw new Error("the server's start preparation is not under sandbox-exec");
        return `stdio server pid ${running?.pid}, started under the plugin fence (sandbox-exec): ${fenced}`;
      });

      if (ch === undefined) {
        evidence("(3) not run: the stdio server did not open; (4) (5) (6) not run for the same reason");
      } else {
        // ---- (3) initialize, tools/list.
        await row("3", async () => {
          const init = await request(ch, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "opensky-live-proof", version: "1" } });
          ch.send({ jsonrpc: "2.0", method: "notifications/initialized" });
          const info = (init.result as { serverInfo?: { name?: string; version?: string } } | undefined)?.serverInfo;
          const listed = await request(ch, "tools/list");
          const names = ((listed.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map((t) => t.name).sort();
          if (JSON.stringify(names) !== JSON.stringify(["js", "js_reset"])) throw new Error(`tools/list is ${JSON.stringify(names)}, not [js, js_reset]; server stderr: ${JSON.stringify(stderr.slice(-8))}`);
          return `initialize answered by ${info?.name} ${info?.version}; tools/list shows exactly ${JSON.stringify(names)}`;
        });

        // ---- (4) a pure-JS call.
        await row("4", async () => {
          const r = await js(ch, 'nodeRepl.write("opensky-live " + (6 * 7));');
          if (r.isError || !r.text.includes("opensky-live 42")) throw new Error(`the js call returned ${clip(r.text)} (isError ${r.isError}${r.error === undefined ? "" : `, ${r.error}`}); server stderr: ${JSON.stringify(stderr.slice(-8))}`);
          return `a pure-JS js call returned its value: "opensky-live 42" (the reply also carried the guide: ${r.text.includes("OpenSky on this Mac")})`;
        });

        // ---- (5) js_reset.
        await row("5", async () => {
          const set = await js(ch, 'const liveKept = 41 + 1;\nnodeRepl.write("kept=" + liveKept);');
          const kept = await js(ch, 'nodeRepl.write("later call: " + typeof liveKept);');
          const reset = await callTool(ch, "js_reset", {});
          const after = await js(ch, 'nodeRepl.write("after reset: " + typeof liveKept);');
          const ok = set.text.includes("kept=42") && kept.text.includes("later call: number") && !reset.isError && after.text.includes("after reset: undefined");
          if (!ok) throw new Error(`set ${clip(set.text, 120)} | later ${clip(kept.text, 120)} | reset ${clip(reset.text, 120)} | after ${clip(after.text, 120)}`);
          return 'a name kept before js_reset ("later call: number") is gone after it ("after reset: undefined"); js_reset answered "' + reset.text + '"';
        });

        // ---- (6) Calculator, screen only.
        if (!SCREEN) {
          evidence("(6) not run: MOSS_TEST_OPENSKY_SCREEN is not 1");
        } else {
          const before = calculatorPid();
          await row("6", async () => {
            // A locked session gives no app a key window: nothing here is opened then.
            if (screenLocked()) throw new Error("the screen is locked: no app gets a key window, so the screen row can't run");
            let r: Called;
            try {
              r = await js(ch, CALCULATOR_JS, 120_000);
            } finally {
              calcStartedHere = before === undefined ? calculatorPid() : undefined;
            }
            const m = /ROW6 (\{.*\})/.exec(r.text);
            if (r.isError || m === null) throw new Error(`the js call was refused or failed: ${clip(r.text, 900)}${r.error === undefined ? "" : ` ${r.error}`}; server stderr: ${JSON.stringify(stderr.slice(-8))}`);
            const out = JSON.parse(m[1]!) as { runningBefore: unknown; shotBytes?: number; treeChars?: number; buttons?: number; displayBefore?: string[]; displayAfter?: string[]; steps: string[]; twelve?: boolean; tree?: string; error?: string; readAttempts?: number };
            const said = `Calculator was already running (harness, by pid): ${before !== undefined}, (OpenSky's own list): ${JSON.stringify(out.runningBefore)}; its window read after ${out.readAttempts} read(s): ${out.treeChars} chars of accessibility tree with ${out.buttons} buttons and a picture of ${out.shotBytes} bytes; steps ${JSON.stringify(out.steps)}; display before ${JSON.stringify(out.displayBefore)}, after ${JSON.stringify(out.displayAfter)}`;
            if (out.error !== undefined) throw new Error(`a step failed with "${out.error}": ${said}; tree: ${JSON.stringify(out.tree ?? "")}`);
            if (out.twelve !== true || (out.shotBytes ?? 0) < 1_000) throw new Error(`7 + 5 = did not read back as 12: ${said}; tree: ${JSON.stringify(out.tree ?? "")}`);
            return `7 + 5 = pressed through OpenSky's cua API, the display reads 12: ${said}`;
          });
        }
      }

      // ---- (7) the plugin is turned off: the helper gets SIGTERM and exits.
      await row("7", async () => {
        // No `?.` and no `?? []` on the supervisor's world: a renamed `instances` throws here, never reads as "gone".
        const watched: number | undefined = pid ?? realHelperWorld.instances(appReal)[0];
        if (watched === undefined) throw new Error("no helper process to watch");
        record = { ...record, enabled: false } as PluginRecord;
        for (const fn of fns) fn({ type: "plugin", id: PLUGIN_ID, state: "off" });
        // The exit, by the helper's own pid: `kill(pid, 0)` throws ESRCH once it is gone.
        let gone = false;
        for (let i = 0; i < 200 && !gone; i++) {
          try {
            process.kill(watched, 0);
            await Bun.sleep(50);
          } catch (err) {
            gone = (err as { code?: string }).code === "ESRCH";
            if (!gone) throw err;
          }
        }
        const left = realHelperWorld.instances(appReal).length;
        const said = lines.filter((l: string) => l.includes("stopped") && l.includes("its plugin is off")).map((l: string) => l.replace(home, "<home>"));
        if (!gone || left > 0) throw new Error(`after its plugin was turned off, helper pid ${watched} is gone (kill(pid, 0) gave ESRCH): ${gone}; instances of the copied app left: ${left}`);
        return `after its plugin was turned off, the helper (pid ${watched}) exited (kill(pid, 0) gave ESRCH) and no instance of the copied app is left; engine lines: ${JSON.stringify(said)}`;
      });
    } finally {
      // Calculator is quit only when row 6 started it, by its exact pid, and only while that pid is still Calculator.
      if (calcStartedHere !== undefined && calculatorPid() === calcStartedHere) {
        try {
          process.kill(calcStartedHere, "SIGTERM");
          evidence(`Calculator was started by row 6 (pid ${calcStartedHere}) and was quit by that pid`);
        } catch {
          /* gone already */
        }
      }
      process.removeListener("SIGTERM", onSignal);
      process.removeListener("SIGINT", onSignal);
      await launcher.close();
      helpers.close();
      evidence(`engine lines: ${JSON.stringify(lines.map((l) => l.replace(home, "<home>")))}`);
    }
    expect(failures).toEqual([]);
  });
});
