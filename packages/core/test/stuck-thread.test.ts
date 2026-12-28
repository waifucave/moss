// A thread that stands still in a blocking call: before its first word it gives way to a fresh one that is sent the same, one that is only slow is waited for, and
// one told to end counts as closed after its time and runs no line more. On Windows too (windows-fence.yml's unit job): that is where a bot's first turn stood still.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadThatLoads } from "../src/loaded-thread";
import { embeddedWorkerEntry } from "../src/runtime-sdk/embedded";
import { EMBEDDED_BEGINS, EMBEDDED_HERE, EMBEDDED_LOADED } from "../src/runtime-sdk/embedded-loaded";

const dirs: string[] = [];
// (A thread's program may still hold its folder on Windows for a moment.)
afterEach(() => { for (const d of dirs.splice(0)) try { rmSync(d, { recursive: true, force: true, maxRetries: 10 }); } catch { /* the runner's temp folder goes with it */ } });
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-stuck-thread-")); dirs.push(d); return d; };
const thread = (body: string): string => { const f = join(temp(), "thread.ts"); writeFileSync(f, body); return f; };
const loaded = (m: unknown) => (m as { ready?: boolean }).ready === true;

const begins = { asked: (m: unknown) => m === "start", heard: (m: unknown) => (m as { said?: unknown }).said !== undefined, there: "there?", silentMs: 400 };

test("one that loads, is set to work and says nothing gives way to a fresh one, which is sent everything once, in order; one that has said its first word stays", async () => {
  const lines: string[] = [], heard: unknown[] = [];
  const d = temp(), file = join(d, "thread.ts"), marks = join(d, "made"), took = join(d, "took");
  // Each writes down what it is sent. The first never answers.
  writeFileSync(file, `import { appendFileSync, readFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(marks)}, "x"); const n = readFileSync(${JSON.stringify(marks)}, "utf8").length;
    onmessage = (e) => { if (e.data === "there?") return; appendFileSync(${JSON.stringify(took)}, n + ":" + e.data + " "); if (n > 1) postMessage({ said: e.data }); }; postMessage({ ready: true });`);
  const w = threadThatLoads(() => new Worker(file), { loaded, begins, said: (l) => lines.push(l) });
  w.onmessage = (e: MessageEvent) => heard.push(e.data);
  w.postMessage("before"); w.postMessage("start"); w.postMessage("hello");
  for (let i = 0; i < 200 && heard.length < 5; i++) await Bun.sleep(25);
  // Nothing more comes for a while: it has spoken, so it isn't replaced, and what it was sent isn't sent again.
  await Bun.sleep(1_200);
  w.postMessage("more");
  for (let i = 0; i < 200 && heard.length < 6; i++) await Bun.sleep(25);
  expect(heard).toEqual([{ ready: true }, { ready: true }, { said: "before" }, { said: "start" }, { said: "hello" }, { said: "more" }]);
  expect([lines.length, readFileSync(marks, "utf8")]).toEqual([1, "xx"]);
  expect(readFileSync(took, "utf8")).toBe("1:before 1:start 1:hello 2:before 2:start 2:hello 2:more ");
  w.terminate();
});

test("one that is slow with its first word but answers that it is there is waited for, and one that begins to stand still is not", async () => {
  const lines: string[] = [], heard: unknown[] = [];
  // The first word takes 1.5 s, more than three times what a thread may be silent. The one that stands still answers twice before.
  const slow = thread(`onmessage = (e) => { if (e.data === "there?") postMessage({ here: true }); else setTimeout(() => postMessage({ said: "slow" }), 1_500); }; postMessage({ ready: true });`);
  const w = threadThatLoads(() => new Worker(slow), { loaded, begins, said: (l) => lines.push(l) });
  w.onmessage = (e: MessageEvent) => { if ((e.data as { said?: string }).said !== undefined) heard.push(e.data); };
  w.postMessage("start");
  for (let i = 0; i < 200 && heard.length === 0; i++) await Bun.sleep(25);
  expect([heard, lines]).toEqual([[{ said: "slow" }], []]);
  w.terminate();
  const d = temp(), marks = join(d, "made"), file = join(d, "thread.ts");
  writeFileSync(file, `import { appendFileSync, readFileSync } from "node:fs"; appendFileSync(${JSON.stringify(marks)}, "x"); const n = readFileSync(${JSON.stringify(marks)}, "utf8").length; let asked = 0;
    onmessage = (e) => { if (e.data !== "there?") { if (n > 1) postMessage({ said: "fresh" }); return; } postMessage({ here: true }); if (++asked === 2) Bun.spawnSync([process.execPath, "-e", "await Bun.sleep(3000)"]); }; postMessage({ ready: true });`);
  const then = threadThatLoads(() => new Worker(file), { loaded, begins, said: (l) => lines.push(l) });
  then.onmessage = (e: MessageEvent) => { if ((e.data as { said?: string }).said !== undefined) heard.push(e.data); };
  then.postMessage("start");
  for (let i = 0; i < 300 && heard.length < 2; i++) await Bun.sleep(25);
  expect([heard[1], lines.length, readFileSync(marks, "utf8")]).toEqual([{ said: "fresh" }, 1, "xx"]);
  then.terminate();
}, 20_000);

test("one that isn't set to work is waited for as long as it takes, and with three that say nothing it closes, once", async () => {
  let closed = 0;
  const lines: string[] = [], mute = thread("onmessage = () => {}; postMessage({ ready: true });");
  const w = threadThatLoads(() => new Worker(mute), { loaded, begins: { ...begins, silentMs: 100 }, said: (l) => lines.push(l) });
  w.addEventListener("close", () => closed++);
  w.postMessage("before");
  await Bun.sleep(700);
  expect([closed, lines]).toEqual([0, []]);
  w.postMessage("start");
  for (let i = 0; i < 200 && closed === 0; i++) await Bun.sleep(25);
  await Bun.sleep(300);
  expect([closed, lines.length]).toEqual([1, 3]);
});

test("one told to end in the middle of a blocking call counts as closed after its time, and runs no line more when the call comes back", async () => {
  const d = temp(), ran = join(d, "ran"), lines: string[] = [];
  let closed = 0, blocks = false;
  const body = `import { writeFileSync } from "node:fs"; onmessage = () => { postMessage({ said: "blocks" }); try { Bun.spawnSync([process.execPath, "-e", "await Bun.sleep(2500)"]); } catch {} writeFileSync(${JSON.stringify(ran)}, "on"); }; postMessage({ ready: true });`;
  writeFileSync(join(d, "thread.ts"), body);
  const w = threadThatLoads(() => new Worker(join(d, "thread.ts")), { loaded, begins, endsMs: 300, said: (l) => lines.push(l) });
  w.onmessage = (e: MessageEvent) => { if ((e.data as { said?: string }).said === "blocks") blocks = true; };
  w.addEventListener("close", () => closed++);
  w.postMessage("start");
  for (let i = 0; i < 200 && !blocks; i++) await Bun.sleep(25);
  const at = Date.now();
  w.terminate();
  for (let i = 0; i < 200 && closed === 0; i++) await Bun.sleep(25);
  expect([closed, Date.now() - at < 2_000, lines.length]).toEqual([1, true, 1]);
  await Bun.sleep(3_500);
  expect([closed, existsSync(ran)]).toEqual([1, false]);
}, 15_000);

test("a session's own thread answers that it is there from the moment it has loaded, beside the runtime's own messages", async () => {
  const w = new Worker(embeddedWorkerEntry()), heard: unknown[] = [];
  w.onmessage = (e: MessageEvent) => heard.push(e.data);
  for (let i = 0; i < 1_200 && heard.length === 0; i++) await Bun.sleep(25);
  w.postMessage(EMBEDDED_BEGINS.there); w.postMessage(EMBEDDED_BEGINS.there);
  for (let i = 0; i < 400 && heard.length < 3; i++) await Bun.sleep(25);
  expect(heard).toEqual([EMBEDDED_LOADED, EMBEDDED_HERE, EMBEDDED_HERE]);
  w.terminate();
}, 45_000);

test("the worker reports a setting's arrival, its next loop and Stop without any frame contents", async () => {
  const w = new Worker(embeddedWorkerEntry()), heard: unknown[] = [];
  w.onmessage = (e: MessageEvent) => heard.push(e.data);
  try {
    // The real bridge can queue input before start. No session or model is needed.
    for (let i = 0; i < 1_200 && !heard.length; i++) await Bun.sleep(25);
    const send = (subtype: string) => w.postMessage({ kind: "stdin", chunk: JSON.stringify({
      type: "control_request", requestId: "example", subtype, payload: { model: "sample" },
    }) + "\n" });
    send("other");
    send("set_model");
    for (let i = 0; i < 200 && heard.length < 3; i++) await Bun.sleep(25);
    w.postMessage({ kind: "abort" });
    for (let i = 0; i < 200 && heard.length < 4; i++) await Bun.sleep(25);
    expect(heard).toEqual([EMBEDDED_LOADED, ...["set_model", "tick", "abort"].map(step => ({ kind: "moss-opening", step }))]);
  } finally { w.terminate(); }
}, 45_000);
