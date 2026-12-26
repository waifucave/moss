// The runtime's own turn (background work ended) beside the person's prompts: which result ends the turn the session is in (`moss-code/mid-turn.ts`).
import { expect, test } from "bun:test";
import { MidTurn } from "../moss-code/mid-turn";

const NOTICE = "[SYSTEM NOTIFICATION]\n<task-notification>done</task-notification>";
const never = new AbortController().signal;

/** A runtime driven by hand: `prompt` as the ACP server sends one, `ended` a turn's result, `out` what the ACP server reads. */
function world() {
  const mid = new MidTurn();
  const queue = <T,>() => {
    const items: T[] = [];
    let wake = () => {};
    return { push: (x: T) => { items.push(x); wake(); }, async *read() { for (;;) { while (items.length > 0) yield items.shift()!; await new Promise<void>((r) => { wake = r; }); } } };
  };
  const prompts = queue<unknown>(), frames = queue<unknown>();
  const reached: unknown[] = [], out: string[] = [], late: number[] = [];
  void (async () => { for await (const p of mid.prompts(prompts.read())) reached.push(p); })();
  const q = mid.watch({ [Symbol.asyncIterator]: () => frames.read(), clearQueuedInput: async () => ({ cleared: 0 }) } as never);
  void (async () => { for await (const m of q as AsyncIterable<{ type: string; result?: string }>) if (m.type === "result") out.push(m.result!); })();
  mid.onLate(() => late.push(1));
  const settle = () => Bun.sleep(5);
  return {
    mid, reached, out, late, settle,
    prompt: async (p: string) => { prompts.push(p); await settle(); },
    ended: async (result: string) => { frames.push({ type: "result", result, usage: { input_tokens: 1, output_tokens: 1 } }); await settle(); },
    folded: async (count: number) => { frames.push({ type: "system", subtype: "host_input_folded", count }); await settle(); },
  };
}

test("between turns it waits for a turn of the session; the one asked for that alone sends no prompt, and its result ends it", async () => {
  const w = world();
  let begun = false;
  void w.mid.ownTurn(NOTICE, never).then(() => { begun = true; });
  await w.settle();
  expect([begun, w.late.length, w.mid.hasLate()]).toEqual([false, 1, true]);
  w.mid.takeOwn();
  await w.prompt("the session's words for it");
  expect([begun, w.reached, w.mid.hasLate()]).toEqual([true, [], false]);
  await w.ended("its answer");
  expect(w.out).toEqual(["its answer"]);
});

test("it says which tasks the turn that waits is about, for as long as it waits", async () => {
  const w = world();
  void w.mid.ownTurn("<task-notification>\n<task-id>bash_1</task-id>\n<status>completed</status>\n</task-notification>\n<task-notification>\n<task-id>a7</task-id>\n</task-notification>", never);
  expect(w.mid.lateTasks()).toEqual(["bash_1", "a7"]);
  w.mid.takeOwn();
  await w.prompt("its turn");
  expect(w.mid.lateTasks()).toEqual([]);
});

test("a message sent while it waits goes with it: the turn ends with the message's answer, or with the one when the runtime took it in", async () => {
  for (const taken of [false, true]) {
    const w = world();
    void w.mid.ownTurn(NOTICE, never);
    await w.prompt("What about now?");
    expect(w.reached).toEqual(["What about now?"]);
    if (taken) await w.folded(1);
    else { await w.ended("its answer"); expect(w.out).toEqual([]); }
    await w.ended("the message's");
    expect(w.out).toEqual(["the message's"]);
  }
});

test("begun with a message already on its way: the turn ends with that message's answer", async () => {
  const w = world();
  await w.prompt("What about now?");
  await w.mid.ownTurn(NOTICE, never);
  expect(w.late).toEqual([]);
  await w.ended("its answer");
  expect(w.out).toEqual([]);
  await w.ended("the message's");
  expect(w.out).toEqual(["the message's"]);
  // The next one is as ever.
  await w.prompt("And then?");
  await w.ended("that one's");
  expect(w.out).toEqual(["the message's", "that one's"]);
});

test("begun before a message said during the last turn has run: the turn ends with that message's answer", async () => {
  const w = world();
  await w.prompt("Go");
  void w.mid.steer("and this");
  await w.ended("go's");
  await w.mid.ownTurn(NOTICE, never);
  await w.ended("its answer");
  expect(w.out).toEqual([]);
  await w.ended("and this one's");
  expect(w.out).toEqual(["and this one's"]);
});

test("a person's message that holds such a notice is their message", async () => {
  const w = world();
  await w.prompt(NOTICE);
  await w.mid.ownTurn(NOTICE, never);
  await w.ended("the answer");
  expect([w.out, w.late]).toEqual([["the answer"], []]);
});

test("the session ends while it waits: it is let go", async () => {
  const w = world();
  const stop = new AbortController();
  const waits = w.mid.ownTurn(NOTICE, stop.signal);
  await w.settle();
  stop.abort();
  expect([await waits, w.mid.hasLate()]).toEqual(["over", false]);
  // Its end is told before the runtime is asked to stop: one that waits is given up, and none waits after it.
  const next = w.mid.ownTurn(NOTICE, never);
  await w.settle();
  w.mid.end();
  expect([await next, await w.mid.ownTurn(NOTICE, never), w.mid.hasLate()]).toEqual(["over", "over", false]);
});
