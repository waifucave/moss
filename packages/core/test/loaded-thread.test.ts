// A thread that never loads is replaced, with what was sent to it, and counts as ended when no fresh one loads either.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

test("a plugin's program whose thread never loads: whoever waits for it is told that it failed", async () => {
  setProfileThreadForTests({ entry: from(99, ""), silentMs: 100, answerMs: 100 });
  const why = await new Promise<string>((r) => { startBeside({ cmd: ["none"], env: {}, checks: [] }, { pid: () => r("runs"), failed: r, line: () => {}, exited: () => {} }); });
  expect(why).toBe("The Windows helper worker stopped.");
});
