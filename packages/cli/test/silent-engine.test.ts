import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mossCall } from "@waifucave/moss-core";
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
