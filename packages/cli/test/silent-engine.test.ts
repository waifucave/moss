import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mossCall } from "@waifucave/moss-core";
import { encodeLine, LineDecoder, METHODS } from "@waifucave/moss-protocol";
import { MossClient } from "../src/client";

// An engine that takes the connection and never answers: it is stopped, or busy for longer than the command waits.
let path = "";
let open = 0;
let server: { stop(force?: boolean): void };
beforeAll(() => {
  path = process.platform === "win32" ? `\\\\.\\pipe\\moss-silent-${process.pid}` : join(mkdtempSync(join(tmpdir(), "moss-silent-")), "core.sock");
  server = Bun.listen({ unix: path, socket: { open() { open++; }, close() { open--; }, data() {} } });
});
afterAll(() => server.stop(true));

test("a one-shot call says that MOSS didn't answer, not that it hung up", async () => {
  await expect(mossCall(path, { role: "cli", token: "t", clientName: "test" }, "models.list", {}, 200)).rejects.toThrow("MOSS did not answer in time");
});

test("a connection whose hello isn't answered says so and lets go of the socket, so the command ends", async () => {
  await expect(MossClient.connect({ socketPath: path, token: "t", clientName: "test", timeoutMs: 200, onEvent: () => {} })).rejects.toThrow("MOSS did not answer in time");
  const until = Date.now() + 2_000;
  while (open > 0 && Date.now() < until) await Bun.sleep(10);
  expect(open).toBe(0);
});

test("adding an MCP server waits for the engine to have started it; another call keeps the usual wait", async () => {
  const slow = `${path}-slow`;
  const engine = Bun.listen<{ lines: LineDecoder }>({ unix: slow, socket: {
    open(s) { s.data = { lines: new LineDecoder() }; },
    data(s, chunk) {
      for (const line of s.data.lines.push(chunk)) {
        const m = JSON.parse(line) as { id: number; method: string };
        const answer = () => s.write(encodeLine({ jsonrpc: "2.0", id: m.id, result: { name: "notes" } }));
        // (On Windows a client first asks for its pipe, which an engine answers at once.)
        if (m.method === METHODS.hello || m.method === "protocol.rendezvous") answer(); else setTimeout(answer, 600);
      }
    },
  } });
  const client = await MossClient.connect({ socketPath: slow, token: "t", clientName: "test", timeoutMs: 200, onEvent: () => {} });
  try {
    expect(await client.request(METHODS.mcpAdd, { name: "notes" })).toEqual({ name: "notes" });
    await expect(client.request(METHODS.sessionList)).rejects.toThrow("MOSS did not answer in time");
  } finally { client.close(); engine.stop(true); }
});

// Each engine answers what the command asks and is then gone, as one that quits or crashes.
test("a client is told that its engine went away, and not when it left itself", async () => {
  const at = `${path}-gone`;
  const sockets: { end(): void }[] = [];
  const engine = Bun.listen<{ lines: LineDecoder }>({ unix: at, socket: {
    open(s) { s.data = { lines: new LineDecoder() }; sockets.push(s); },
    data(s, chunk) { for (const line of s.data.lines.push(chunk)) s.write(encodeLine({ jsonrpc: "2.0", id: (JSON.parse(line) as { id: number }).id, result: {} })); },
  } });
  let lost = 0;
  const open = () => MossClient.connect({ socketPath: at, token: "t", clientName: "test", onEvent: () => {}, onLost: () => { lost++; } });
  try {
    (await open()).close();
    await Bun.sleep(100);
    expect(lost).toBe(0);
    await open();
    sockets.at(-1)!.end();
    const until = Date.now() + 2_000;
    while (lost === 0 && Date.now() < until) await Bun.sleep(10);
    expect(lost).toBe(1);
  } finally { engine.stop(true); }
});
