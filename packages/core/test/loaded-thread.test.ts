// A thread that never loads is replaced, with what was sent to it, and counts as ended when no fresh one loads either.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setKeychainThreadForTests, keychainWorkerBackend } from "../src/auth/keychain-worker";
import { openLeaseLater, runProfile, setProfileThreadForTests, startBeside } from "../src/fence/win-profile";
import { threadThatLoads } from "../src/loaded-thread";

const dirs: string[] = [];
afterEach(() => { setKeychainThreadForTests(); setProfileThreadForTests(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-thread-")); dirs.push(d); return d; };
/** `body` from the `n`th thread on; the ones before it never say a word. */
const from = (n: number, body: string): string => {
  const d = temp(), file = join(d, "thread.ts"), marks = join(d, "made");
  writeFileSync(file, `import { appendFileSync, readFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(marks)}, "x");
    if (readFileSync(${JSON.stringify(marks)}, "utf8").length >= ${n}) { ${body} } else onmessage = () => {};`);
  return file;
};
const echo = "onmessage = (e) => postMessage({ said: e.data }); postMessage({ ready: true });";
const loaded = (m: unknown) => (m as { ready?: boolean }).ready === true;

test("what was sent to a thread that never loaded reaches the fresh one, in order, once", async () => {
  const lines: string[] = [], heard: unknown[] = [];
  const file = from(2, echo);
  const w = threadThatLoads(() => new Worker(file), { loaded, silentMs: 400, said: (l) => lines.push(l) });
  w.onmessage = (e: MessageEvent) => heard.push(e.data);
  w.postMessage(1); w.postMessage(2);
  for (let i = 0; i < 200 && heard.length < 3; i++) await Bun.sleep(25);
  expect(heard).toEqual([{ ready: true }, { said: 1 }, { said: 2 }]);
  expect(lines.length).toBe(1);
  w.terminate();
});

test("with none that loads it closes, once, and one let go of before it loaded closes at once", async () => {
  const never = from(99, "");
  let closed = 0;
  const w = threadThatLoads(() => new Worker(never), { loaded, silentMs: 100 });
  w.addEventListener("close", () => closed++);
  for (let i = 0; i < 200 && closed === 0; i++) await Bun.sleep(25);
  await Bun.sleep(300);
  expect(closed).toBe(1);
  const other = threadThatLoads(() => new Worker(never), { loaded });
  other.addEventListener("close", () => closed++);
  other.terminate();
  expect(closed).toBe(2);
});

const begins = { asked: (m: unknown) => m === "start", heard: (m: unknown) => (m as { said?: unknown }).said !== undefined, silentMs: 400 };

test("one that loads, is set to work and says nothing gives way to a fresh one, which is sent everything once, in order; one that has said its first word stays", async () => {
  const lines: string[] = [], heard: unknown[] = [];
  const d = temp(), file = join(d, "thread.ts"), marks = join(d, "made"), took = join(d, "took");
  // Each writes down what it is sent. The first never answers.
  writeFileSync(file, `import { appendFileSync, readFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(marks)}, "x"); const n = readFileSync(${JSON.stringify(marks)}, "utf8").length;
    onmessage = (e) => { appendFileSync(${JSON.stringify(took)}, n + ":" + e.data + " "); if (n > 1) postMessage({ said: e.data }); }; postMessage({ ready: true });`);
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

test("one that isn't set to work is waited for as long as it takes, and with three that say nothing it closes, once", async () => {
  let closed = 0;
  const lines: string[] = [], mute = from(1, "onmessage = () => {}; postMessage({ ready: true });");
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

test("the keychain's thread: a call to one that never loads is answered by the fresh one; with none, it fails and the next call asks anew", async () => {
  // (No keychain is opened here: the thread is the test's own.)
  const kept = keychainWorkerBackend(() => ({ ref: 1n }) as never);
  const flag = join(temp(), "asked");
  const answers = "onmessage = (e) => postMessage({ id: e.data.id, ok: true, result: 'dummy' }); postMessage({ ready: true });";
  setKeychainThreadForTests({ silentMs: 400, source: `import { existsSync, writeFileSync } from "node:fs"; if (existsSync(${JSON.stringify(flag)})) { ${answers} } else { writeFileSync(${JSON.stringify(flag)}, ""); onmessage = () => {}; }` });
  expect(await kept.get({ service: "s", name: "n" })).toBe("dummy");
  expect(existsSync(flag)).toBe(true);
  setKeychainThreadForTests({ silentMs: 100, source: "onmessage = () => {};" });
  await expect(kept.get({ service: "s", name: "n" })).rejects.toThrow();
  setKeychainThreadForTests({ source: answers });
  expect(await kept.get({ service: "s", name: "n" })).toBe("dummy");
});

test("the Windows helpers' thread: one that loads and never answers is waited for only so long, and the next is asked anew", async () => {
  const silent = { entry: from(1, "onmessage = () => {}; postMessage({ ready: true });"), silentMs: 5_000, answerMs: 200 };
  setProfileThreadForTests(silent);
  await expect(runProfile("launcher", ["profile", "status"], {}, 100)).rejects.toThrow();
  await expect(openLeaseLater("lock")).rejects.toThrow();
  setProfileThreadForTests({ ...silent, entry: from(1, "onmessage = () => postMessage(7n); postMessage({ ready: true });"), answerMs: 5_000 });
  expect(await openLeaseLater("lock")).toBe(7n);
});

test("a plugin's program that never comes to run: it fails with a sentence in time, the next start gets another thread, and one that runs already stays", async () => {
  // Its first program runs; the thread hangs at the second. A thread made later starts what it is asked for.
  const seen = join(temp(), "kills");
  setProfileThreadForTests({ silentMs: 5_000, answerMs: 400, entry: from(1, `let n = 0; onmessage = (e) => { const m = e.data;
    if (m.kill) { appendFileSync(${JSON.stringify(seen)}, m.host + m.kill + " "); return; }
    if (m.cmd[0] === "hangs") { setTimeout(() => postMessage({ host: m.host, pid: 9 }), 900); return; }
    postMessage({ host: m.host, pid: 7 }); if (m.cmd[0] === "talks") setTimeout(() => postMessage({ host: m.host, line: "still here" }), 1_200); }; postMessage({ ready: true });`) });
  const start = (what: string) => {
    const told: string[] = [];
    startBeside({ cmd: [what], env: {}, checks: [] }, { pid: () => told.push("runs"), failed: (why) => told.push(why), line: (l) => told.push(l), exited: () => told.push("ended") });
    return told;
  };
  const first = start("talks"), hung = start("hangs");
  for (let i = 0; i < 200 && hung.length === 0; i++) await Bun.sleep(25);
  expect(hung).toEqual(["its program didn't start within 0.4 seconds"]);
  const next = start("runs");
  for (let i = 0; i < 200 && (next.length === 0 || first.length < 2); i++) await Bun.sleep(25);
  await Bun.sleep(200);
  expect([first, hung.length, next]).toEqual([["runs", "still here"], 1, ["runs"]]);
  // The one that came to run after all is ended: nobody waits for it.
  expect(readFileSync(seen, "utf8")).toMatch(/^\d+SIGKILL $/);
});

test("a plugin's program whose thread never loads: whoever waits for it is told that it failed", async () => {
  setProfileThreadForTests({ entry: from(99, ""), silentMs: 100, answerMs: 5_000 });
  const why = await new Promise<string>((r) => { startBeside({ cmd: ["none"], env: {}, checks: [] }, { pid: () => r("runs"), failed: r, line: () => {}, exited: () => {} }); });
  expect(why).toBe("The Windows helper worker stopped.");
});
