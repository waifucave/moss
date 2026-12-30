// OpenSky's `js` tool by approval level, listed through MOSS: the REAL OpenSky server (the manifest's command, args and
// env, started as the engine starts it, in its data folder, with a fake helper on the socket) behind the real
// `PluginMcp` over a real registry in a temp home. Its `tools/list` gives `js` a text for `automatic` (the short ask-first
// list) and `*` (the full one), and `servers()` serves each session its own level's text; the plain description is the
// full text. One server process serves every session, so a session that starts later is given the whole guide in its tool
// list, and the first reply of a call follows that call's `moss/level`.
// It needs the runtime (scripts/fetch-runtime.ts, or `--from <checkout>`): without it every row prints "SKIPPED: runtime
// not fetched". CI fetches it (ci.yml's step before the workspace tests), so there a missing runtime is a failing row.
// Only this plugin's own server and a temp registry: no engine entry, no app, no real home or keychain.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";

import { PLUGIN_API_VERSION, interpolate } from "@waifucave/moss-plugin-sdk";
import { RUNTIME_DIR } from "../scripts/fetch-runtime";
import { Listeners } from "../../../../../packages/core/src/contracts/common";
import type { McpChannel } from "../../../../../packages/core/src/contracts/plugin-host";
import { FakeApprovalBroker } from "../../../../../packages/core/src/contracts/fakes/approval-broker";
import { FakeClock } from "../../../../../packages/core/src/contracts/fakes/clock";
import { MemorySecretStore } from "../../../../../packages/core/src/contracts/fakes/secret-store";
import { openPluginRegistry } from "../../../../../packages/core/src/registry/open";
import { PluginMcp } from "../../../../../packages/core/src/runtime-sdk/turn-loop/plugin-mcp";

setDefaultTimeout(60_000);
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
// The engine puts its plugin Bun first on the PATH, so the launcher's `bun` is it; here, the Bun running this test.
const PATH = [dirname(process.execPath), process.env.PATH ?? ""].join(":");
const BOT = { kind: "session", sessionId: "b_alpha", botId: "alpha" };
// Both levels go by what the person asked for. Each says it in a sentence of its own: below automatic for every step, at automatic for money, messages, deleting and accounts alone.
const ASK_ONLY_IF_COVERED = "If whoever asked would expect the step without another question, don't ask";
const ONLY_THE_WEIGHTY = "If their own request asked for the step, do it without another question; if it didn't, ask once.";
const SHORT_LINE = "go ahead without asking";

// A short folder: a Unix socket's path is at most 104 bytes on macOS.
const temp = present ? mkdtempSync(join(process.platform === "darwin" ? "/tmp" : (process.env.TMPDIR ?? "/tmp"), "oskl-")) : "";
const children: ChildProcessWithoutNullStreams[] = [];
const servers: Server[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  for (const s of servers) s.close();
  if (temp !== "") rmSync(temp, { recursive: true, force: true });
});

/** A helper that answers every request with an empty result. */
function fakeHelper(socket: string): Promise<void> {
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
        const req = JSON.parse(line) as { id: number };
        conn.write(`${JSON.stringify({ id: req.id, ok: true, result: {} })}\n`);
      }
    });
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(socket, () => resolve()));
}

/** The server started as the engine starts it (the manifest's own command, args and env), as a stdio MCP channel. */
function openRealServer(socket: string, dataDir: string): McpChannel {
  const fill = { plugin: root, data: dataDir, helper: { socket, data: join(temp, "helper-data"), name: "MOSS Screen" }, setting: () => undefined, secret: () => undefined };
  const args = (entry.args ?? []).map((a) => interpolate(a, fill));
  const env = Object.fromEntries(Object.entries(entry.env).map(([k, v]) => [k, interpolate(v, fill)]));
  const child = spawn(interpolate(entry.command, fill), args, {
    cwd: dataDir, env: { PATH, HOME: temp, TMPDIR: join(temp, "tmp"), ...env }, stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  child.stderr.resume();
  const out = new Listeners<Record<string, unknown>>();
  let closed = false;
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim() !== "") out.emit(JSON.parse(line) as Record<string, unknown>);
    }
  });
  child.on("exit", () => { closed = true; });
  return {
    send(m: Record<string, unknown>) { child.stdin.write(`${JSON.stringify(m)}\n`); },
    onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
    close() { closed = true; child.kill("SIGKILL"); },
    get closed() { return closed; },
  } as unknown as McpChannel;
}

async function world() {
  const home = mkdtempSync(join(temp, "home-"));
  const files: Record<string, unknown> = {
    // The server's own entry is the manifest's; the registry only needs a plugin that names a stdio server.
    "opensky/moss.json": { manifest: 1, id: "opensky", name: "opensky", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, contributes: { mcpServers: { opensky: { type: "stdio", command: "bin/opensky" } } } },
    "opensky/bin/opensky": "#!/bin/sh\n",
  };
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(home, "plugins", path)), { recursive: true });
    writeFileSync(join(home, "plugins", path), typeof value === "string" ? value : JSON.stringify(value));
  }
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets: new MemorySecretStore(), settleMs: 50 });
  for (let i = 0; i < 250 && opened.registry.get("opensky") === undefined; i++) await Bun.sleep(20);
  const { card } = await opened.registry.installed("opensky", "app");
  if (card !== undefined) {
    const shown = broker.cards().find((c) => c.id === card)!;
    await broker.answer(card, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
  }
  for (let i = 0; i < 250 && opened.registry.get("opensky")?.state === "found"; i++) await Bun.sleep(20);
  const socket = join(temp, `h${home.length}${Date.now() % 100000}.sock`);
  const dataDir = join(home, "data");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(temp, "tmp"), { recursive: true });
  await fakeHelper(socket);
  let opens = 0;
  const stdio = { async openMcp(): Promise<McpChannel> { opens++; return openRealServer(socket, dataDir); } };
  const mcp = new PluginMcp({ registry: opened.registry, host: {} as never, stdio: stdio as never, self: () => "Studio", computers: () => ["Studio"] });
  await mcp.refresh();
  return { mcp, opens: () => opens, close: () => { mcp.close(); opened.close(); } };
}

type Level = "ask" | "automatic";
const jsAt = (w: Awaited<ReturnType<typeof world>>, level: Level) => {
  const server = w.mcp.servers("bot", undefined, "alpha", { level }).find((s) => s.plugin === "opensky");
  return { tool: server?.tools.find((t) => t.name === "js"), names: server?.tools.map((t) => t.name) };
};

describe("OpenSky's js tool by approval level, through MOSS", () => {
  row("a session at ask is given the full ask-first list and one at automatic the short one", async () => {
    const w = await world();
    try {
      const ask = jsAt(w, "ask");
      expect(ask.names).toEqual(["js", "js_reset"]);
      const full = ask.tool!.description!;
      expect(full).toContain(ASK_ONLY_IF_COVERED);
      expect(full).not.toContain(SHORT_LINE);
      expect(full).not.toContain(ONLY_THE_WEIGHTY);
      expect(full).toContain("getting around a security block or safety barrier");
      const short = jsAt(w, "automatic").tool!.description!;
      expect(short).toContain(SHORT_LINE);
      expect(short).toContain(ONLY_THE_WEIGHTY);
      expect(short).not.toContain(ASK_ONLY_IF_COVERED);
      expect(short).toContain("getting around a security block or safety barrier");
      for (const text of [full, short]) expect(text.length).toBeLessThanOrEqual(8192);
      console.log(`[opensky evidence] js description: ask ${full.length} characters, automatic ${short.length} characters`);
    } finally { w.close(); }
  });

  row("two sessions on the one shared server get their own level's text, each with the whole guide", async () => {
    const w = await world();
    try {
      const first = jsAt(w, "automatic").tool!.description!;
      const second = jsAt(w, "ask").tool!.description!;
      expect(first).not.toBe(second);
      for (const text of [first, second]) {
        expect(text).toContain("app.click(target)");
        expect(text).toContain("### Steps that need the user");
      }
      // A session with no level known is given the full text.
      const none = w.mcp.servers("bot", undefined, "alpha").find((s) => s.plugin === "opensky")!.tools.find((t) => t.name === "js")!.description;
      expect(none).toBe(second);
      // One process served both, and its tools were listed once.
      expect(w.opens()).toBe(1);
    } finally { w.close(); }
  });

  row("the first reply follows the level of the call, and the call reaches the server as the session's level", async () => {
    const w = await world();
    try {
      const run = (sessionLevel?: Level) => w.mcp.call({ server: w.mcp.servers("bot").find((s) => s.plugin === "opensky")!.server, tool: "js", input: { code: "nodeRepl.write('ran')" }, as: BOT, session: "b_alpha", ...(sessionLevel === undefined ? {} : { sessionLevel }) } as never);
      const first = await run("automatic");
      const text = (r: { content: unknown[] }) => (r.content as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
      expect(text(first)).toContain(SHORT_LINE);
      expect(text(first)).not.toContain(ASK_ONLY_IF_COVERED);
      expect(text(first).endsWith("ran")).toBe(true);
      // Its next reply has the guide again only when the level is another: the other level's own.
      expect(text(await run("automatic"))).toBe("ran");
      const asks = text(await run("ask"));
      expect(asks).toContain(ASK_ONLY_IF_COVERED);
      expect(asks.endsWith("ran")).toBe(true);
      expect(text(await run("ask"))).toBe("ran");
    } finally { w.close(); }
  });
});
