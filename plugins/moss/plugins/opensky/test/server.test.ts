// The stdio server as the engine starts it: the manifest's command, args and env with `${plugin}`, `${data}` and
// `${helperSocket}` filled (the SDK's `interpolate`, as the engine's `resolvedPluginStdioMcpServer` does), in its data
// folder, with a fake helper listening on the socket that answers OpenSky's line protocol (one JSON request per line,
// `{ id, cmd, ... }`, answered `{ id, ok, result }`). It needs the runtime (scripts/fetch-runtime.ts, or `--from
// <checkout>`): without it every row prints "SKIPPED: runtime not fetched". CI fetches it (ci.yml's step before the
// workspace tests), so there a missing runtime is a failing row, not a skip.
import { afterAll, describe, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";

import { interpolate } from "@waifucave/moss-plugin-sdk";
import { RUNTIME_DIR } from "../scripts/fetch-runtime";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
const entry = manifest.contributes.mcpServers.opensky as { command: string; args?: string[]; env: Record<string, string> };
const present = existsSync(join(RUNTIME_DIR, "src", "cli.mjs"));
const onCi = process.env.GITHUB_ACTIONS === "true";
if (!present && !onCi) console.log("SKIPPED: runtime not fetched (run scripts/fetch-runtime.ts, or with --from <an OpenSky checkout>)");
if (!present && onCi) {
  test("OpenSky's runtime was fetched before the workspace tests (ci.yml's step)", () => {
    expect(existsSync(join(RUNTIME_DIR, "src", "cli.mjs"))).toBe(true);
  });
}
const row = present ? test : test.skip;

row("the pinned runtime imports only what ships with it: files of its own and what the runtime has built in", () => {
  const scan = new Bun.Transpiler({ loader: "js", ...({ macro: false } as object) });
  const others: string[] = [];
  for (const file of new Bun.Glob("src/**/*.mjs").scanSync({ cwd: RUNTIME_DIR })) {
    const text = readFileSync(join(RUNTIME_DIR, file), "utf8").replace(/^#!.*/, "");
    for (const i of scan.scanImports(text)) if (!i.path.startsWith(".") && !isBuiltin(i.path)) others.push(`${file}: ${i.path}`);
  }
  // The plugin's build refuses any other package, for a release and for a development copy.
  expect(others).toEqual([]);
});
// The engine puts its plugin Bun first on the PATH, so the launcher's `bun` is it; here, the Bun running this test.
const PATH = [dirname(process.execPath), process.env.PATH ?? ""].join(":");
const fillBase = (data: string) => ({ plugin: root, data, setting: () => undefined, secret: () => undefined });

// A short folder: a Unix socket's path is at most 104 bytes on macOS.
const temp = present ? mkdtempSync(join(process.platform === "darwin" ? "/tmp" : (process.env.TMPDIR ?? "/tmp"), "osky-")) : "";
const children: ChildProcessWithoutNullStreams[] = [];
const servers: Server[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  for (const s of servers) s.close();
  if (temp !== "") rmSync(temp, { recursive: true, force: true });
});

/** A helper that answers every request; `list_apps` with one app, `ping` with the grants it is given. It records the
 *  commands it was sent, and for each ping whether it asked macOS to show its prompts. */
function fakeHelper(socket: string, grants = { accessibility: true, screenRecording: true }): Promise<string[] & { prompts: boolean[] }> {
  const seen = Object.assign([] as string[], { prompts: [] as boolean[] });
  const server = createServer((conn) => {
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim() === "") continue;
        const req = JSON.parse(line) as { id: number; cmd: string; prompt?: boolean };
        seen.push(req.cmd);
        if (req.cmd === "ping") seen.prompts.push(req.prompt === true);
        const result = req.cmd === "list_apps"
          ? { apps: [{ id: "com.apple.TextEdit", displayName: "TextEdit", path: "/System/Applications/TextEdit.app", isRunning: true, useCount: 3 }] }
          : req.cmd === "ping" ? { platform: "macos", ...grants } : {};
        conn.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
      }
    });
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(socket, () => resolve(seen)));
}

/** The server started as the engine starts it, and a request/answer over its stdio (newline-delimited JSON-RPC). */
function startServer(socket: string, dataDir: string, plugin = root) {
  const fill = { plugin, data: dataDir, helper: { socket, data: join(temp, "helper-data"), name: "MOSS Screen" }, setting: () => undefined, secret: () => undefined };
  const args = (entry.args ?? []).map((a) => interpolate(a, fill));
  const env = Object.fromEntries(Object.entries(entry.env).map(([k, v]) => [k, interpolate(v, fill)]));
  const child = spawn(interpolate(entry.command, fill), args, {
    cwd: dataDir,
    env: { PATH, HOME: temp, TMPDIR: join(temp, "tmp"), ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  let out = "";
  let err = "";
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => (err += d));
  child.stdout.on("data", (d) => {
    out += d;
    let i: number;
    while ((i = out.indexOf("\n")) >= 0) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      if (line.trim() === "") continue;
      const m = JSON.parse(line) as { id?: number };
      if (typeof m.id === "number") waiting.get(m.id)?.(m);
    }
  });
  let next = 1;
  const call = (method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method} in ${timeoutMs} ms; stderr: ${err}`)), timeoutMs);
    waiting.set(id, (m) => {
      clearTimeout(timer);
      resolve(m);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  return { child, call, stderr: () => err };
}

describe("the OpenSky stdio server, started as the engine starts it", () => {
  row("answers initialize as opensky and lists exactly js and js_reset", async () => {
    const socket = join(temp, "h.sock");
    const dataDir = join(temp, "data");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(temp, "tmp"), { recursive: true });
    const seen = await fakeHelper(socket);
    const s = startServer(socket, dataDir);

    const init = await s.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "moss-test", version: "0" } }) as { result: { serverInfo: { name: string; version: string }; instructions?: string } };
    expect(init.result.serverInfo.name).toBe("opensky");
    console.log(`[opensky evidence] initialize: ${JSON.stringify(init.result.serverInfo)}`);

    const list = await s.call("tools/list") as { result: { tools: { name: string; annotations?: Record<string, unknown> }[] } };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toEqual(["js", "js_reset"]);
    console.log(`[opensky evidence] tools/list: ${JSON.stringify(names)} (the router sees ${names.map((n) => `mcp__opensky__${n}`).join(", ")})`);

    // A js call reaches the helper over the socket the manifest names, and only there.
    const js = await s.call("tools/call", { name: "js", arguments: { code: "nodeRepl.write(JSON.stringify((await cua.listApps()).map((a) => a.displayName)))" } }, 30_000) as { result: { content: { type: string; text?: string }[]; isError?: boolean } };
    const text = js.result.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    expect(js.result.isError === true ? text : "").toBe("");
    expect(text).toContain("[\"TextEdit\"]");
    expect(seen).toContain("list_apps");
    console.log(`[opensky evidence] js listApps over the fake helper socket: helper saw ${JSON.stringify([...new Set(seen)])}`);
  }, 60_000);

  row("listing its tools never reaches the helper; a missing grant is answered in words at the first call: MOSS asks the person, macOS is never made to, and no act is sent", async () => {
    const socket = join(temp, "g.sock");
    const dataDir = join(temp, "data-grants");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(temp, "tmp"), { recursive: true });
    const seen = await fakeHelper(socket, { accessibility: true, screenRecording: false });
    const s = startServer(socket, dataDir);
    await s.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "moss-test", version: "0" } });
    await s.call("tools/list");
    expect([...seen]).toEqual([]);
    const code = "nodeRepl.write(JSON.stringify((await cua.listApps()).map((a) => a.displayName)))";
    const words: string[] = [];
    for (let i = 0; i < 2; i++) {
      const js = await s.call("tools/call", { name: "js", arguments: { code } }, 30_000) as { result: { content: { type: string; text?: string }[]; isError?: boolean } };
      words.push(js.result.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"));
      expect(js.result.isError).toBe(true);
    }
    for (const w of words) {
      // The name is the one macOS lists, which the engine gives (`${helperName}`), and the window that asks is MOSS's own.
      expect(w).toContain("MOSS Screen does not have Screen Recording yet. MOSS asks the person for it in a window of its own");
      expect(w).not.toContain("Accessibility");
    }
    // Every request only looked; no act reached the helper. What only cleans up at the end of a call needs no permission and always goes.
    expect(seen.prompts.length).toBeGreaterThanOrEqual(2);
    expect(seen.prompts.filter((p) => p)).toEqual([]);
    expect(seen.filter((c) => c !== "ping" && c !== "release_keys")).toEqual([]);
  }, 60_000);

  row("as shipped (browser files in the runtime), MOSS mode starts and a js call answers; without them it still starts and only the browser attach fails", async () => {
    // The plugin as the release ships it: its launcher and the runtime the build file keeps, browser files in.
    const plugin = join(temp, "shipped");
    cpSync(join(root, "bin"), join(plugin, "bin"), { recursive: true });
    cpSync(RUNTIME_DIR, join(plugin, "runtime"), { recursive: true });
    expect(existsSync(join(plugin, "runtime", "src", "browser", "runtime.mjs"))).toBe(true);
    const socket = join(temp, "b.sock");
    const dataDir = join(temp, "data-shipped");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(temp, "tmp"), { recursive: true });
    await fakeHelper(socket);
    const start = async (dir: string, sock: string) => {
      mkdirSync(dir, { recursive: true });
      const s = startServer(sock, dir, plugin);
      const init = await s.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "moss-test", version: "0" } }) as { result: { serverInfo: { name: string } } };
      expect(init.result.serverInfo.name).toBe("opensky");
      return s;
    };
    const jsCall = async (s: ReturnType<typeof startServer>, code: string) => {
      const r = await s.call("tools/call", { name: "js", arguments: { code } }, 30_000) as { result: { content: { type: string; text?: string }[]; isError?: boolean } };
      return { isError: r.result.isError === true, text: r.result.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n") };
    };
    const s = await start(dataDir, socket);
    const js = await jsCall(s, "nodeRepl.write(String(1 + 1))");
    expect([js.isError, js.text.includes("2")]).toEqual([false, true]);
    s.child.kill("SIGKILL");
    // The browser attach is imported lazily, on first use: a runtime shipped without it still serves native apps.
    rmSync(join(plugin, "runtime", "src", "browser"), { recursive: true, force: true });
    const bare = await start(join(temp, "data-bare"), join(temp, "b2.sock"));
    const still = await jsCall(bare, "nodeRepl.write(String(1 + 1))");
    expect([still.isError, still.text.includes("2")]).toEqual([false, true]);
    const browser = await jsCall(bare, "const b = await cua.browsers.get(\"extension\"); await b.tabs.new(\"https://example.com/\")");
    expect(browser.isError).toBe(true);
  }, 60_000);

  row("without the helper's socket it refuses to start (exit 2)", async () => {
    const env = { ...entry.env };
    delete (env as Record<string, string>).OPENSKY_HELPER_SOCKET;
    const child = spawn(interpolate(entry.command, fillBase(temp)), [], {
      cwd: temp, env: { PATH, HOME: temp, ...env }, stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(child);
    // Its exit code only: OpenSky's wording is its own, and nothing here matches it.
    const code = await new Promise<number | null>((resolve) => child.on("exit", (c) => resolve(c)));
    expect(code).toBe(2);
  }, 30_000);
});

describe("the launcher without a runtime", () => {
  test("says the runtime isn't installed, in one line, and exits 1", async () => {
    const t = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "osky-bare-"));
    try {
      mkdirSync(join(t, "bin"));
      cpSync(join(root, "bin", "opensky"), join(t, "bin", "opensky"));
      const child = spawn(join(t, "bin", "opensky"), [], { cwd: t, env: { PATH }, stdio: ["pipe", "pipe", "pipe"] });
      let err = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (d) => (err += d));
      const code = await new Promise<number | null>((resolve) => child.on("exit", (c) => resolve(c)));
      expect([code, err]).toEqual([1, "OpenSky's runtime is not installed in this build\n"]);
    } finally {
      rmSync(t, { recursive: true, force: true });
    }
  }, 30_000);
});
