// A coding session whose folder's question no thread answers: the start ends in time, the person is told, and what they sent is read by the agent
// that comes up at their next message.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryDirFor } from "../../agent/memory-dir";
import { forgetProjectKeys, setProjectKeysWorkerEntryForTests } from "../../runtime-sdk/project-keys";
import { NOT_STARTED } from "../heard";
import { MOSS_CODE_ID } from "../moss-code/backend";
import { waitFor, World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
const dir = mkdtempSync(join(tmpdir(), "moss-waits-"));
afterEach(async () => { setProjectKeysWorkerEntryForTests(); forgetProjectKeys(); await world?.close(); world = undefined; rmSync(dir, { recursive: true, force: true }); });

test("no thread answers: the turn ends with its sentence after one wait, and the next message starts the agent, which reads both", async () => {
  const silent = join(dir, "silent.ts");
  writeFileSync(silent, "(self as any).onmessage = () => {}; self.postMessage({ ready: true });");
  setProjectKeysWorkerEntryForTests(silent, 200, 1_500);
  const lines: string[] = [];
  const w = (world = new World({ backendId: MOSS_CODE_ID, script: [[{ say: "done" }], [{ say: "again" }]], log: (l) => lines.push(l), memoryFolder: (home, root) => memoryDirFor(root, { mossHome: home }) }));
  const device = "d".repeat(16);
  const send = (text: string) => w.host.sendUser(id, { text, device, clientMessageId: text, sentAt: w.clock.now() });
  const id = (await w.manager.start({ caller: { kind: "user", device, clientMessageId: "m0" }, backend: MOSS_CODE_ID, prompt: "", root: "home/Studio/project1" })).sessionId;
  const ends = () => w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []));
  const from = Date.now();
  await send("Fix the tests.");
  await waitFor(() => ends().length === 1 || undefined, "the first turn's end");
  expect(ends()).toEqual(["failed"]);
  expect(Date.now() - from).toBeLessThan(2_900); // one wait, joined; never a second one in the same turn
  expect(w.host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_notice" ? [(r.event as { text?: string }).text] : []))).toEqual([NOT_STARTED]);
  expect(lines.some((l) => l.includes("no answer in 1.5 s"))).toBe(true);
  expect(w.report("prompt")).toEqual([]);

  setProjectKeysWorkerEntryForTests();
  await send("Are you there?");
  await waitFor(() => ends().length === 2 || undefined, "the second turn's end");
  const read = String(w.report("prompt")[0]!["text"]);
  expect([read.includes("nobody has read it yet:\n\nFix the tests.\n\nAnd now:"), read.endsWith("Are you there?"), read.match(/Are you there/g)!.length]).toEqual([true, true, 1]);
  await send("And now?");
  await waitFor(() => ends().length === 3 || undefined, "the third turn's end");
  expect(String(w.report("prompt")[1]!["text"])).not.toContain("Fix the tests.");
});
