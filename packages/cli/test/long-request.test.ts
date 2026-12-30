import { expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mossCall, REQUEST_TOO_LONG } from "@waifucave/moss-core";
import { encodeLine, LineDecoder } from "@waifucave/moss-protocol";
import { MossClient } from "../src/client";
import { openCliConnection } from "../src/v1-connection";

// An engine that answers each request with the length of the text it was sent.
async function engine(): Promise<{ path: string; stop(): void }> {
  const path = process.platform === "win32" ? `\\\\.\\pipe\\moss-long-${process.pid}-${Math.random().toString(36).slice(2)}` : join(mkdtempSync(join(tmpdir(), "moss-long-")), "core.sock");
  const server = Bun.listen<{ lines: LineDecoder }>({ unix: path, socket: {
    open(s) { s.data = { lines: new LineDecoder() }; },
    data(s, chunk) {
      for (const line of s.data.lines.push(chunk)) {
        const m = JSON.parse(line) as { id: number; params?: { text?: string } };
        s.write(encodeLine({ jsonrpc: "2.0", id: m.id, result: { length: m.params?.text?.length ?? 0 } }));
      }
    },
  } });
  return { path, stop: () => server.stop(true) };
}

// A socket takes some 200 KB of a line at once. The rest was dropped, and the command waited half a minute for an answer.
const TEXT = "日本語 and 'quotes' ".repeat(100_000);

test("a long text reaches the engine whole in one call", async () => {
  const e = await engine();
  try {
    expect(await mossCall(e.path, { role: "cli", token: "t", clientName: "test" }, "session.send", { text: TEXT }, 10_000)).toEqual({ length: TEXT.length });
  } finally { e.stop(); }
}, 20_000);

test("a long text reaches the engine whole on a held connection, and so does what follows it", async () => {
  const e = await engine();
  const conn = await openCliConnection(e.path, "t", "test");
  try {
    const both = Promise.all([conn.request("session.send", { text: TEXT }), conn.request("session.send", { text: "after" })]);
    expect(await Promise.race([both, Bun.sleep(10_000)])).toEqual([{ length: TEXT.length }, { length: 5 }]);
  } finally { conn.close(); e.stop(); }
}, 20_000);

// The engine drops the connection for a line over its limit, so the command knew only that it had closed.
test("a request over the engine's limit is refused with the limit, by each of the command's connections", async () => {
  const e = await engine();
  const text = "x".repeat(8 * 1024 * 1024);
  const held = await openCliConnection(e.path, "t", "test");
  const client = await MossClient.connect({ socketPath: e.path, token: "t", clientName: "test", onEvent: () => {} });
  try {
    expect(REQUEST_TOO_LONG).toBe("That is too long for MOSS: a request can have 8 MB at most");
    await expect(mossCall(e.path, { role: "cli", token: "t", clientName: "test" }, "session.send", { text }, 10_000)).rejects.toThrow(REQUEST_TOO_LONG);
    await expect(held.request("session.send", { text })).rejects.toThrow(REQUEST_TOO_LONG);
    await expect(client.request("session.send", { text })).rejects.toThrow(REQUEST_TOO_LONG);
    // The connection is as it was.
    expect(await held.request("session.send", { text: "after" })).toEqual({ length: 5 });
  } finally { held.close(); client.close(); e.stop(); }
}, 20_000);

test("a connection that can't be written to ends each call in a plain sentence, and nothing of the program's own on stderr", async () => {
  const gone = { write(): number { throw Object.assign(new Error("gone"), { code: "EPIPE" }); }, end() {} };
  const connect = spyOn(Bun, "connect").mockImplementation((async () => gone) as never), printed = spyOn(console, "error").mockImplementation(() => {});
  try {
    const said = "MOSS closed the connection";
    await expect(mossCall("unused", { role: "cli", token: "t", clientName: "test" }, "models.list", {}, 5_000)).rejects.toThrow(said);
    await expect(openCliConnection("unused", "t", "test")).rejects.toThrow(said);
    await expect(MossClient.connect({ socketPath: "unused", token: "t", clientName: "test", onEvent: () => {} })).rejects.toThrow(said);
    expect(printed).not.toHaveBeenCalled();
  } finally { connect.mockRestore(); printed.mockRestore(); }
});
