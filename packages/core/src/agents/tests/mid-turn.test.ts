// MOSS's own coding agent and what the person says while it works (moss-code/mid-turn.ts), on a scripted query: the words reach the running
// turn, or the runtime's own next one under the same turn, or come back after a stop; and the compaction.
import { expect, test } from "bun:test";
import type { AgentSession } from "../../contracts/agent-backend";
import { canCompact } from "../../sessions/durable-host";
import { AgentDriver } from "../driver";
import { MidTurn } from "../moss-code/mid-turn";

/** A query whose frames the test sends, keeping what was pushed. */
function scripted(mid: MidTurn) {
  const frames: unknown[] = [];
  let wake: (() => void) | undefined;
  const did: string[] = [];
  const pushed: unknown[] = [];
  let cleared = 0;
  const q = Object.assign((async function* () {
    for (;;) {
      while (frames.length > 0) { const f = frames.shift(); if (f === undefined) return; yield f; }
      await new Promise<void>((r) => { wake = r; });
    }
  })(), {
    interrupt: async () => { did.push("interrupt"); }, setModel: async () => {}, setPermissionMode: async () => {},
    clearQueuedInput: async () => { did.push("clear"); return { cleared }; },
    compact: async () => { did.push("compact"); return { retainedCount: 3 }; },
  });
  let push!: (t: string) => void;
  const first = new Promise<string>((r) => { push = r; });
  const prompts = mid.prompts((async function* () { yield await first; await new Promise(() => {}); })());
  void (async () => { for await (const p of prompts) pushed.push(p); })();
  const watched = mid.watch(q as never);
  const seen: unknown[] = [];
  void (async () => { for await (const m of watched as AsyncIterable<unknown>) seen.push(m); })();
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return { push, pushed, did, seen, watched, clears: (n: number) => { cleared = n; }, send: async (...f: unknown[]) => { frames.push(...f); wake?.(); await settle(); }, settle };
}
const result = (input: number, output: number) => ({ type: "result", subtype: "success", usage: { input_tokens: input, output_tokens: output } });
const folded = (count: number) => ({ type: "system", subtype: "host_input_folded", count });

test("said mid-turn, it goes in after the next tool and the turn ends once", async () => {
  const mid = new MidTurn();
  const s = scripted(mid);
  s.push("build it");
  await s.settle();
  const said = mid.steer("and the tests");
  await s.settle();
  expect(s.pushed).toEqual(["build it", "and the tests"]);
  await s.send(folded(1));
  expect(await said).toBe("delivered");
  await s.send(result(5, 2));
  expect(s.seen).toEqual([folded(1), result(5, 2)]);
});

test("said too late for the running turn, the runtime's next one is part of it: one end, both counted", async () => {
  const mid = new MidTurn();
  const s = scripted(mid);
  s.push("build it");
  await s.settle();
  const said = mid.steer("and the tests");
  await s.send(result(5, 2));
  expect(await said).toBe("delivered");
  expect(s.seen).toEqual([]);
  await s.send(result(7, 3));
  expect(s.seen).toEqual([result(12, 5)]);
});

test("a picture sent while the coding agent works reaches its next prompt with the words", async () => {
  const mid = new MidTurn(), s = scripted(mid);
  s.push("Compare these.");
  await s.settle();
  const images = [{ mimeType: "image/png", data: "AQID" }];
  const said = mid.steer("And this one?", images);
  await s.send(result(5, 2));
  expect(await said).toBe("delivered");
  expect(s.pushed).toEqual(["Compare these.", { text: "And this one?", images }]);
  await s.send(result(7, 3));
  expect(s.seen).toEqual([result(12, 5)]);
});

test("a stop takes back what the model hasn't read", async () => {
  const mid = new MidTurn();
  const s = scripted(mid);
  s.push("build it");
  await s.settle();
  const said = mid.steer("and the tests");
  s.clears(1);
  await s.watched.interrupt();
  expect(await said).toBe("refused");
  expect(s.did).toEqual(["clear", "interrupt"]);
  await s.send(result(1, 1));
  expect(s.seen).toEqual([result(1, 1)]);
});

test("a compaction runs on the query", async () => {
  const mid = new MidTurn();
  const s = scripted(mid);
  expect(await mid.compact(new AbortController().signal)).toEqual({ compacted: true });
  expect(s.did).toEqual(["compact"]);
});

test("the session host may compact MOSS's own agent, started for it if need be, and no agent that compacts itself", async () => {
  const mid = new MidTurn();
  const s = scripted(mid);
  let starts = 0;
  const session = { agentSessionId: "a", state: () => "idle", compact: (signal: AbortSignal) => mid.compact(signal) } as unknown as AgentSession;
  const opts = { start: async () => { starts++; return session; }, promptOf: async () => ({ text: "" }) };
  const own = new AgentDriver({ ...opts, compacts: true });
  expect(canCompact(new AgentDriver(opts))).toBe(false);
  if (!canCompact(own)) throw new Error("no compact");
  expect(await own.compact({ reason: "user", signal: new AbortController().signal })).toEqual({ compacted: true });
  expect(starts).toBe(1);
  expect(s.did).toEqual(["compact"]);
});
