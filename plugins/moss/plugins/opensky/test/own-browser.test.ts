// The person's own browser from their press to an agent's list, with the REAL OpenSky: the engine puts the file the browser starts in
// place (in a made-up home), a stand-in for the browser starts it as Chrome does, and speaks as the extension does. No real browser,
// home or extension is touched. It needs the runtime (scripts/fetch-runtime.ts), as server.test.ts says.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNTIME_DIR } from "../scripts/fetch-runtime";
import { ACCESS_META, ACCESS_VERSION } from "../../../../../packages/core/src/approvals/app-access";
import { EXTENSION_ORIGINS, HOST_NAME, OwnBrowser, connectionSaid, fileOwnBrowserStore, manifestText } from "../../../../../packages/core/src/browser/own-browser";
import { Listeners } from "../../../../../packages/core/src/contracts/common";
import type { McpChannel } from "../../../../../packages/core/src/contracts/plugin-host";
import { PluginMcp } from "../../../../../packages/core/src/runtime-sdk/turn-loop/plugin-mcp";

setDefaultTimeout(60_000);
const present = existsSync(join(RUNTIME_DIR, "src", "cli.mjs"));
const row = present && process.platform !== "win32" ? test : test.skip;
const children: ChildProcess[] = [];
const temp = mkdtempSync(join(tmpdir(), "own-"));
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(temp, { recursive: true, force: true });
});
const until = async (what: () => boolean, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (what()) return; await Bun.sleep(25); } throw new Error("it did not come"); };

function openServer(socket: string): McpChannel {
  const child = spawn(process.execPath, [join(RUNTIME_DIR, "src", "cli.mjs"), "repl", "--host", "moss", "--backend", "memory"], {
    cwd: temp, env: { PATH: process.env.PATH ?? "", HOME: temp, TMPDIR: temp, OPENSKY_HOST: "moss", OPENSKY_BROWSER_SOCKET: socket }, stdio: ["pipe", "pipe", "ignore"],
  });
  children.push(child);
  const out = new Listeners<Record<string, unknown>>();
  let closed = false, buf = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (d: string) => {
    buf += d;
    for (let i: number; (i = buf.indexOf("\n")) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim() !== "") out.emit(JSON.parse(line) as Record<string, unknown>); }
  });
  child.on("exit", () => { closed = true; });
  return { send(m: Record<string, unknown>) { child.stdin!.write(`${JSON.stringify(m)}\n`); }, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; child.kill("SIGKILL"); }, get closed() { return closed; } } as unknown as McpChannel;
}

/** Starts the host as Chrome does and answers as the extension. */
async function browserStarts(launcher: string): Promise<ChildProcess> {
  const frames = await import(join(RUNTIME_DIR, "src", "browser", "native-frame.mjs")) as { createFrameParser(o: { onMessage(m: Record<string, any>): void }): (chunk: Buffer) => void; encodeFrame(m: unknown): Buffer };
  const host = spawn(launcher, [EXTENSION_ORIGINS[0]!], { cwd: temp, env: { HOME: temp, PATH: "/nowhere", BUN_OPTIONS: "--smol", OPENSKY_BROWSER_SOCKET: "/elsewhere" }, stdio: ["pipe", "pipe", "ignore"] });
  children.push(host);
  host.stdout!.on("data", frames.createFrameParser({ onMessage(m) {
    if (m.method === "host.status" && m.params.daemon === "connected") host.stdin!.write(frames.encodeFrame({ jsonrpc: "2.0", id: "h", method: "hello", params: { protocol: 1, extensionVersion: "1.3.0", browser: "chrome", instanceId: "i", features: [] } }));
  } }));
  return host;
}

row("their press connects it, an agent finds it, taking it back ends it, and a restart of OpenSky brings it back", async () => {
  // A socket's path has little room.
  const data = mkdtempSync("/tmp/own-"), socket = join(data, "browser.sock");
  const mossHome = join(temp, ".moss");
  const support = process.platform === "darwin" ? join(temp, "Library", "Application Support", "Google", "Chrome") : join(temp, ".config", "google-chrome");
  mkdirSync(support, { recursive: true });
  const pages: string[][] = [], changes: boolean[] = [];
  const own = new OwnBrowser({
    stage: "published", platform: process.platform, home: temp, mossHome, store: fileOwnBrowserStore(mossHome), registry: { has: () => false, set: () => false, remove: () => {} }, open: (argv) => void pages.push(argv), connected: (yes) => void changes.push(yes),
    program: async () => ({ bun: process.execPath, script: join(RUNTIME_DIR, "src", "browser", "native-host.mjs"), socket }),
  });
  const entry = { point: "mcpServers", pluginId: "moss/opensky", ref: "mcpServers/opensky", entryId: "opensky", value: { type: "stdio", name: "opensky", command: "x", tools: { "*": "preload" } }, state: "active" };
  const registry = { entries: (p: string) => (p === "mcpServers" ? [entry] : []), get: (id: string) => ({ id, source: "bundled", folder: temp, enabled: true, state: "running" }), list: () => [], points: () => [], watch: () => () => {} };
  let channel: McpChannel | undefined;
  const mcp = new PluginMcp({
    registry: registry as never, host: {} as never, stdio: { openMcp: async () => (channel = openServer(socket)) } as never, self: () => "Studio", computers: () => ["Studio"],
    appAccess: { meta: ACCESS_META, version: ACCESS_VERSION, takes: { blocked: true, busy: true, connect: true }, notice: (said, ask) => { const c = connectionSaid(said); if (c !== undefined) own.heard(c, ask); }, answer: async () => "cancel" },
  });
  const browsers = async () => {
    const r = await mcp.call({ server: mcp.servers("bot")[0]!.server, tool: "js", input: { code: "nodeRepl.write('has: ' + (await cua.browsers.list()).map((b) => b.id).join())" }, as: { kind: "session", sessionId: "b", sessionKind: "bot", bot: "alpha" } as never, session: "b" });
    return /has: (.*)/.exec(r.content.map((c) => (c as { text?: string }).text ?? "").join("\n"))?.[1];
  };
  try {
    await mcp.refresh();
    expect(await browsers()).toBe("builtin");
    expect(existsSync(socket)).toBe(false);

    await own.connect("com.google.Chrome");
    expect(pages).toHaveLength(1);
    const manifest = join(support, "NativeMessagingHosts", `${HOST_NAME}.json`);
    expect(readFileSync(manifest, "utf8")).toBe(manifestText(own.launcher));
    const host = await browserStarts((JSON.parse(readFileSync(manifest, "utf8")) as { path: string }).path);
    await until(() => changes.length === 1);
    expect(await own.state()).toMatchObject({ on: true, connected: true });
    expect(await browsers()).toBe("extension,builtin");

    // OpenSky starts again: the door opens again by itself, and the browser finds it.
    channel!.close();
    expect(await browsers()).toBeDefined();
    await until(() => own.connected);
    expect(await browsers()).toBe("extension,builtin");

    await own.disconnect();
    expect([await browsers(), existsSync(manifest), existsSync(own.launcher), existsSync(socket)]).toEqual(["builtin", false, false, false]);
    host.kill();
  } finally {
    mcp.close();
    rmSync(data, { recursive: true, force: true });
  }
});

row("the engine and OpenSky mean the same host, extensions and browsers", async () => {
  const theirs = await import(join(RUNTIME_DIR, "src", "browser", "host-manifest.mjs")) as { HOST_NAME: string; allowedOrigins(dev: boolean): string[]; MAC_BROWSER_DIRS: string[]; LINUX_BROWSER_DIRS: string[]; WINDOWS_BROWSER_KEYS: string[] };
  const { BROWSERS } = await import("../../../../../packages/core/src/browser/own-browser");
  expect([theirs.HOST_NAME, theirs.allowedOrigins(false)]).toEqual([HOST_NAME, EXTENSION_ORIGINS]);
  for (const b of BROWSERS) expect([b.key, theirs.MAC_BROWSER_DIRS.includes(b.mac!.dir), theirs.LINUX_BROWSER_DIRS.includes(b.linux!.dir), theirs.WINDOWS_BROWSER_KEYS.includes(b.windows!.key)]).toEqual([b.key, true, true, true]);
});
