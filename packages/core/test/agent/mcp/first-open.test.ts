// The person's own MCP servers are looked at as the engine starts. One whose program macOS still has to ask the person about isn't started for that;
// one they add or turn on is. A stand-in connection and a stand-in for macOS's mark: no server runs.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpManager } from "../../../src/agent/mcp/manager";
import { TrustStore } from "../../../src/agent/trust";

test("a server macOS still has to ask about isn't started with the engine; it is when the person turns it on, and with the engine once approved", async () => {
  const started: string[] = [], log: string[] = [];
  let asks = true;
  const mgr = new McpManager({
    trust: new TrustStore(join(realpathSync(mkdtempSync(join(tmpdir(), "mcp-first-"))), "trust.json")), log: (m) => log.push(m),
    firstOpen: { asks: async (p) => asks && p === "/opt/tools/notes-server" },
    connect: (async (o: { name: string }) => { started.push(o.name); return { listTools: async () => [], close: async () => {} }; }) as never,
  });
  const notes = { command: "/opt/tools/notes-server" }, other = { command: "/opt/tools/other" };
  await mgr.startAll({ notes, other });
  expect(started).toEqual(["other"]);
  expect(log).toEqual(["mcp: server 'notes' not started: macOS still asks about notes-server before its first start, so MOSS doesn't start it by itself"]);
  await mgr.startOneUserServer("notes", notes);
  expect(started).toEqual(["other", "notes"]);
  asks = false;
  await mgr.startAll({ notes });
  expect(started).toEqual(["other", "notes", "notes"]);
  expect(mgr.list().every((r) => r.status === "connected")).toBe(true);
});
