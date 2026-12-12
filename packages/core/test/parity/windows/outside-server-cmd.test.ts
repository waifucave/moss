// Windows parity: a plugin's own server (`host.outside.servers`) whose program is an npm `.cmd` shim found by its bare name on PATH
// starts through the engine's supervisor (`cmd.exe`, as `spawnPlan` makes it) and answers on loopback with its token.
// Real processes, a temp MOSS home, a throwaway PATH folder; Windows only (the parity job runs it on windows-latest).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginRecord } from "../../../src/contracts/plugin-registry";
import { PluginServers } from "../../../src/plugin-host/api/outside-servers";

const win = process.platform === "win32";
const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ECHO = `
import { readFileSync } from "node:fs";
const [port, tokenFile] = process.argv.slice(2);
const token = readFileSync(tokenFile, "utf8");
Bun.serve({ hostname: "127.0.0.1", port: Number(port), fetch(req) { return req.headers.get("x-token") === token ? new Response("hello") : new Response("no", { status: 401 }); } });
console.log("echo listening on " + port);
`;

test.skipIf(!win)("a plugin server whose program is an npm `.cmd` on PATH starts and answers on loopback", async () => {
  const bin = temp("parity-server-bin-");
  const home = temp("parity-server-home-");
  const userHome = temp("parity-server-user-");
  writeFileSync(join(bin, "echo.js"), ECHO);
  // The shape npm writes for a bin: `%dp0%` is the shim's own folder; the program runs with the arguments it was given.
  writeFileSync(join(bin, "parity-npm-server.cmd"), `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"${process.execPath}" "%dp0%\\echo.js" %*\r\n`);
  const folder = temp("parity-server-plugin-");
  mkdirSync(join(home, "plugin-data"), { recursive: true });
  const record = { id: "parity-plugin", folder, enabled: true, state: "running", treeHash: "tree-1", granted: [], manifest: { manifest: 1, id: "parity-plugin", name: "parity", host: { entry: "host/index.js", process: "own", outside: { servers: [{ name: "web", program: "parity-npm-server" }] } } } } as unknown as PluginRecord;
  const servers = new PluginServers({
    home, userHome, registry: { get: (id) => (id === record.id ? record : undefined), watch: () => () => {} },
    path: () => bin, readyMs: 30_000, stopGraceMs: 500,
  });
  let pid: number | undefined;
  let answered = false;
  let port = -1;
  try {
    const answer = await servers.serve({ pluginId: record.id, record }, "parity-npm-server", ["${port}", "${tokenFile}"], { readyLine: "echo listening", name: "web" });
    pid = servers.pidOf(record.id, "web");
    port = Number(new URL(answer.url).port);
    const ok = await fetch(answer.url, { headers: { "x-token": answer.token } });
    answered = ok.status === 200 && (await ok.text()) === "hello";
  } finally {
    console.log(`[parity] windows .cmd server: answered=${answered} port=${port}`);
    servers.close();
    // The shim's `cmd.exe` is what the supervisor ends; the program under it goes with the tree.
    if (pid !== undefined) Bun.spawnSync([join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
  }
  expect(answered).toBe(true);
}, 120_000);
