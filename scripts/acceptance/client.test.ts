import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossClient, watchTimeouts } from "./client";

let server: Server | undefined;
let dir: string | undefined;
afterEach(() => {
  watchTimeouts(undefined);
  server?.close();
  server = undefined;
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

// An engine that takes the connection and answers nothing.
async function silentEngine(): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "acc-client-"));
  const path = process.platform === "win32" ? `\\\\.\\pipe\\acc-client-${process.pid}-${Date.now()}` : join(dir, "core.sock");
  server = createServer(() => { /* reads, never answers */ });
  await new Promise<void>((r) => server!.listen(path, r));
  return path;
}

test("a request with no answer in time is told to the run's timeout watch, with its method and wait", async () => {
  if (process.platform === "win32") return; // the client reaches a Windows engine through its rendezvous, not a bare pipe
  const told: string[] = [];
  watchTimeouts((what) => told.push(what));
  const c = await MossClient.connect(await silentEngine());
  const err = await c.request("session.list", {}, 60).catch((e: unknown) => e);
  expect(String(err)).toContain("no answer within");
  expect(told).toHaveLength(1);
  expect(told[0]).toMatch(/^session\.list \(no answer within \d+ ms\)$/);
  c.close();
});

test("no watch set: a timeout still rejects as before", async () => {
  if (process.platform === "win32") return;
  const c = await MossClient.connect(await silentEngine());
  const err = await c.request("protocol.hello", {}, 60).catch((e: unknown) => e);
  expect(String(err)).toContain("protocol.hello: no answer within");
  c.close();
});

test("a watch that throws: the timeout still rejects", async () => {
  if (process.platform === "win32") return;
  watchTimeouts(() => { throw new Error("the look broke"); });
  const c = await MossClient.connect(await silentEngine());
  const err = await c.request("session.list", {}, 60).catch((e: unknown) => e);
  expect(String(err)).toContain("session.list: no answer within");
  c.close();
});
