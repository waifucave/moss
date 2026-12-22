// Windows parity: a plugin's stdio MCP server started as a `.cmd` (npx is `npx.cmd`) answers `initialize`. The server is
// a tiny MCP stdio server run by the test's Bun behind a stub `.cmd` that is found by its bare name on the server's PATH.
// Windows only (the parity job runs it on windows-latest).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpChannel } from "../../../src/contracts/plugin-host";
import { StdioMcpLauncher } from "../../../src/computers/stdio-mcp";

const win = process.platform === "win32";
const temps: string[] = [];
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SERVER = `
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cmd-stub", version: "1" } } }) + "\\n");
  }
});
`;

function request(ch: McpChannel, id: number, method: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const off = ch.onMessage((m) => { if (m.id === id) { off(); clearTimeout(t); resolve(m); } });
    const t = setTimeout(() => { off(); reject(new Error("no answer")); }, 20_000);
    ch.send({ jsonrpc: "2.0", id, method, params: {} });
  });
}

test.skipIf(!win)("a plugin's stdio MCP server started as a .cmd (npx-style) answers initialize", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "parity-stdio-cmd-")));
  temps.push(dir);
  writeFileSync(join(dir, "server.js"), SERVER);
  // npx-style: a bare name that is only a `.cmd` on PATH, called with arguments like `npx --yes some-package`.
  writeFileSync(join(dir, "npxlike.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0server.js"\r\n`);
  const launcher = new StdioMcpLauncher({
    prepare: async () => ({
      config: { command: "npxlike", args: ["--yes", "some-package"], env: { PATH: `${dir};${process.env.Path ?? process.env.PATH ?? ""}` } },
      cwd: join(dir, "data"),
      release: () => {},
    }),
    stopGraceMs: 500,
  });
  try {
    const ch = await launcher.openMcp("acme/tools", "npx");
    const answer = await request(ch, 1, "initialize");
    console.log(`[parity] stdio .cmd: initialize -> ${JSON.stringify(answer.result)}`);
    expect(answer.result).toMatchObject({ protocolVersion: "2025-06-18" });
  } finally {
    await launcher.close();
  }
}, 60_000);
