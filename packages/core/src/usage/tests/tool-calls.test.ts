import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mossUsageDbPath, toolCallsDoctorLine, UsageLedger } from "../ledger";
import { sessionToolCount, ToolCalls } from "../tool-calls";
import { reportingContext } from "../../agents/moss-code/backend";
import { bridgeMossParts } from "../../agents/bridge/handlers";
import { isMossBridgeTool } from "../../agents/bridge/own-tools";

test("doctor reads only local tool totals across restarts, outside usage rows, summaries and watches", async () => {
  const home = mkdtempSync(join(tmpdir(), "tool-counts-"));
  const path = mossUsageDbPath(home);
  try {
    expect(toolCallsDoctorLine(home)).toContain("unavailable");
    expect(existsSync(path)).toBe(false);
    for (let i = 0; i < 2; i++) {
      const ledger = new UsageLedger({ path, computer: "Studio" });
      let heard = false;
      ledger.watch(() => { heard = true; });
      const calls = new ToolCalls(ledger.countTool, new Map([["Sessions", { type: "object", required: ["do"] }]]));
      calls.start("a", "mcp__moss_0123456789abcdef__Sessions", { query: "sample words" });
      calls.start("a", "Sessions");
      calls.start("b", "Read");
      calls.start("c", "Sessions", { do: "read" });
      calls.start("d", "Read private.txt");
      calls.end("b", true, "file not found");
      calls.end("c", true, "permission denied");
      calls.end("a", true, "rejected");
      calls.end("a", true, "Invalid arguments");
      if (!i) {
        await ledger.flushed();
        expect(toolCallsDoctorLine(home)).toContain("Sessions 2/1, Read 1/0");
      }
      ledger.close();
      expect(heard).toBe(false);
    }
    const ledger = new UsageLedger({ path, computer: "Studio" });
    expect(toolCallsDoctorLine(home)).toBe("Local tool calls (calls/invalid input): Sessions 4/2, Read 2/0");
    expect(ledger.rows({ since: 0 }).rows).toEqual([]);
    expect(ledger.totals().rows).toBe(0);
    ledger.close();
    const db = new Database(path, { readonly: true });
    expect(db.query("SELECT key, value FROM meta WHERE key != 'database' ORDER BY key").all()).toEqual([
      { key: "tool.calls.Read", value: "2" }, { key: "tool.calls.Sessions", value: "4" }, { key: "tool.invalid.Sessions", value: "2" },
    ]);
    db.close();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a private chat, a missing session and a failed diagnostic leave no trace", () => {
  const kept: string[] = [];
  const count = sessionToolCount(id => id === "gone" ? undefined : { private: id === "private" },
    () => ({ countTool: name => { kept.push(name); } }));
  count("private", "Read", "calls");
  count("gone", "Read", "invalid");
  count("ordinary", "Write", "calls");
  expect(kept).toEqual(["Write"]);
  expect(() => sessionToolCount(() => { throw new Error("closed"); }, () => undefined)("s", "Write", "calls")).not.toThrow();
});

test("coding frames keep names before ACP titles, and count only rejected input, once", async () => {
  const counted: string[] = [];
  const calls = new ToolCalls((name, field) => counted.push(`${name} ${field}`));
  const use = (id: string) => ({ type: "tool_use", id, name: "Bash", input: { command: "echo hello" } });
  const result = (id: string, content: string, flags = {}) => ({ type: "tool_result", tool_use_id: id, content, is_error: true, ...flags });
  const frames = [
    { type: "assistant", message: { content: ["a", "b", "c", "d"].map(use) } },
    { type: "user", message: { content: [
      result("b", "exit code 1"), result("a", 'Bash: "command" is required and must be a non-empty string'),
      result("c", "Invalid input", { denied: true }), result("d", "Invalid input", { is_error: false }),
    ] } },
  ];
  async function* messages() { yield* frames; yield* frames; }
  const seen: unknown[] = [];
  for await (const m of reportingContext(messages() as never, () => {}, undefined, undefined, calls) as AsyncIterable<unknown>) seen.push(m);
  expect(seen).toEqual([...frames, ...frames]);
  expect(counted).toEqual([...Array(4).fill("Bash calls"), "Bash invalid"]);
});

test("external agents' bridge calls report tool names and invalid arguments", async () => {
  const counted: string[] = [];
  const h = bridgeMossParts({ isLive: () => true } as never, {
    call: async () => ({ content: [{ type: "text", text: "Sessions takes do: list, read." }], isError: true }),
    glossary: async () => ({ results: [], loaded: [] }),
  } as never, (_, name, field) => counted.push(`${name} ${field}`));
  const conn = { caller: { kind: "session", sessionId: "s1" }, bridgeConnection: 1 } as never;
  await h.handlers["bridge.call"]!(conn, { tool: "Sessions", input: {}, callId: "one" });
  await h.handlers["glossary.query"]!(conn, { query: "example" });
  expect(counted).toEqual(["Sessions calls", "Sessions invalid", "Glossary calls"]);
});

test("MOSS's own tools are told by their names, a plugin's and a connector's never", async () => {
  const told: string[] = [];
  const calls = new ToolCalls(() => {}, undefined, (name, failed) => told.push(`${name} ${failed ? "failed" : "ok"}`), isMossBridgeTool);
  const names = ["mcp__moss_core__Sessions", "mcp__moss_core__Glossary", "mcp__moss_0123456789abcdef__SendMessage", "Read", "mcp__moss_0123456789abcdef__garden__water", "mcp__moss_0123456789abcdef__garden_plants_wa_12ab34", "mcp__garden__water"];
  names.forEach((name, n) => { calls.start(`c${n}`, name); calls.end(`c${n}`, n === 1, "done"); });
  expect(told).toEqual(["Sessions ok", "Glossary failed", "SendMessage ok", "Read ok", "other ok", "other ok", "other ok"]);

  const bridged: string[] = [];
  const count = Object.assign(() => {}, { result: (_: string, name: string) => { bridged.push(name); } });
  const h = bridgeMossParts({ isLive: () => true } as never, { call: async () => ({ content: [], isError: false }) } as never, count);
  const conn = { caller: { kind: "session", sessionId: "s1" }, bridgeConnection: 1 } as never;
  for (const tool of ["Sessions", "garden__water", "garden_plants_wa_12ab34"]) await h.handlers["bridge.call"]!(conn, { tool, input: {}, callId: tool });
  expect(bridged).toEqual(["Sessions", "other", "other"]);
});
