// A program's answer comes back (`platform/program-answer.ts`), blocking or not: what it printed and its exit code, though something it left behind holds its
// output, with none at its limit; and the waiting form leaves the thread free. The programs are Bun's own, so the rows are the same on every system (the
// Windows unit job runs them too: windows-fence.yml). So does the answer of a program read as it runs, git's among them.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { afterLastWords, answerOf, outputOf, programAnswer, programAnswerLater } from "../../src/platform/program-answer";
import { readGit, run } from "../../src/sessions/work/git";
import { gitProgram } from "../../src/platform/git-program";
import { bunRunner } from "../../src/platform/login/live";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-program-answer-")));
afterAll(() => { try { rmSync(root, { recursive: true, force: true, maxRetries: 10 }); } catch { /* a program still ending holds it (Windows) */ } });
const bun = process.execPath;
const script = (name: string, body: string): string => { const f = join(root, name); writeFileSync(f, body); return f; };
const left = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith("moss-answer-"));

for (const [how, ask] of [["blocking", async (...a: Parameters<typeof programAnswer>) => programAnswer(...a)], ["waiting", programAnswerLater]] as const) {
  test(`${how}: what it printed, its exit code, its folder and variables, and no file left behind`, async () => {
    const says = script("says.ts", 'console.log("one\\ntwo ü " + process.argv[2] + " " + process.cwd() + " " + process.env.SAID); process.exit(Number(process.argv[3]));');
    const before = left();
    const r = await ask(bun, [says, "x y", "3"], { cwd: root, env: { ...process.env, SAID: "here" }, limitMs: 20_000 });
    expect([r.code, r.stdout.trim()]).toEqual([3, `one\ntwo ü x y ${root} here`]);
    expect(left().filter((f) => !before.includes(f))).toEqual([]);
    expect(await ask(join(root, "no-such-program"), [], { limitMs: 5_000 })).toEqual({ code: null, stdout: "" });
  }, 40_000);

  test(`${how}: it comes when the program ends, though one it started lives on with its output open; and at its limit there is none`, async () => {
    const lives = script("lives.ts", "await Bun.sleep(12_000);");
    const leaves = script("leaves.ts", `Bun.spawn([process.execPath, ${JSON.stringify(lives)}], { stdio: ["ignore", "inherit", "ignore"], detached: true, windowsHide: true }).unref(); console.log("answer"); process.exit(0);`);
    let at = Date.now();
    expect((await ask(bun, [leaves], { limitMs: 11_000 })).stdout.trim()).toBe("answer");
    expect(Date.now() - at).toBeLessThan(8_000);
    at = Date.now();
    expect((await ask(bun, [script("never.ts", "await Bun.sleep(30_000);")], { limitMs: 1_000 }))).toEqual({ code: null, stdout: "", late: true });
    expect(Date.now() - at).toBeLessThan(10_000);
  }, 60_000);
}

test("waiting leaves the thread free", async () => {
  let turns = 0;
  const t = setInterval(() => turns++, 20);
  await programAnswerLater(bun, [script("slow.ts", "await Bun.sleep(1_000);")], { limitMs: 20_000 });
  clearInterval(t);
  expect(turns).toBeGreaterThan(15);
}, 30_000);

/** Says one thing on each of its outputs and ends, while a program it started lives on with both open. */
const leavesBoth = (): string => {
  const lives = script("lives-on.ts", "await Bun.sleep(14_000);");
  return script("leaves-both.ts", `Bun.spawn([process.execPath, ${JSON.stringify(lives)}], { stdio: ["ignore", "inherit", "inherit"], detached: true, windowsHide: true }).unref(); await Bun.write(Bun.stderr, "last words"); await Bun.write(Bun.stdout, "answer"); process.exit(Number(process.argv[2] ?? 0));`);
};
// (`detached`: on Windows what a program started ends with it otherwise, and held nothing.)
/** The answer, which came soon; and that something did hold the output, as the engine's log says then. */
const soon = async <T>(ask: () => Promise<T>): Promise<T> => {
  const said: string[] = [], real = console.error;
  console.error = (...a: unknown[]) => { said.push(a.join(" ")); };
  try {
    const at = Date.now(), r = await ask();
    expect(Date.now() - at).toBeLessThan(9_000);
    expect(said.filter((l) => l.includes("its output stayed open")).length).toBeGreaterThan(0);
    return r;
  } finally { console.error = real; }
};

test("read as it runs, a program's answer comes at its end though what it started holds its outputs: whole, with its code and its last words", async () => {
  const f = leavesBoth();
  expect(await soon(() => answerOf(Bun.spawn([bun, f, "3"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true }), "row"))).toEqual({ code: 3, stdout: "answer", stderr: "last words" });
  expect(await soon(() => new Promise((resolve) => {
    const child = spawn(bun, [f, "4"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    afterLastWords(child, "row", (code) => resolve([code, out]));
  }))).toEqual([4, "answer"]);
  let said = "";
  expect(await soon(() => run([bun, f], { cwd: root, timeoutMs: 12_000, said: (t) => { said += t; } }))).toEqual({ ok: true, out: "answer", err: "last words" });
  expect(said).toBe("last words");
}, 60_000);

test("the login service command answers at its own exit even when its child keeps both pipes", async () => {
  const file = leavesBoth();
  expect(await soon(() => bunRunner([bun, file]))).toEqual({ ok: true, out: "answerlast words" });
  expect(await soon(() => bunRunner([bun, file, "3"]))).toEqual({ ok: false, out: "answerlast words" });
}, 40_000);

test("its time limit and a stop end the wait too, though its outputs are held", async () => {
  const lives = script("lives-on.ts", "await Bun.sleep(14_000);");
  const f = script("stays.ts", `Bun.spawn([process.execPath, ${JSON.stringify(lives)}], { stdio: ["ignore", "inherit", "inherit"], detached: true, windowsHide: true }).unref(); await Bun.write(Bun.stdout, "so far"); await Bun.sleep(30_000);`);
  expect((await soon(() => run([bun, f], { cwd: root, timeoutMs: 3_000 }))).ok).toBe(false);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 3_000);
  expect((await soon(() => run([bun, f], { cwd: root, timeoutMs: 25_000, signal: stop.signal }))).ok).toBe(false);
}, 60_000);

test("the engine's reads of a repository come back the same way, and each gives its turn to the next", async () => {
  const dir = join(root, "repo");
  const git = (...args: string[]) => Bun.spawnSync([gitProgram(), ...args], { windowsHide: true });
  git("init", "-q", dir);
  const at = (p: string) => `"${p.replaceAll("\\", "/")}"`;
  git("-C", dir, "config", "alias.held", `!${at(bun)} ${at(leavesBoth())}`);
  // More at once than may run together on any system.
  const all = await soon(() => Promise.all(Array.from({ length: 18 }, () => readGit(dir, ["held"]))));
  expect(all).toEqual(Array.from({ length: 18 }, () => ({ out: "answer", cut: false })));
}, 60_000);

test("nothing of a large answer is lost, though this thread stands still as the program ends", async () => {
  const size = 32 * 1024 * 1024;
  const lives = script("lives-on.ts", "await Bun.sleep(14_000);");
  const f = script("large.ts", `const b = new Uint8Array(${size}); for (let i = 0; i < b.length; i++) b[i] = 33 + (i * 7 + (i >> 9)) % 90; Bun.spawn([process.execPath, ${JSON.stringify(lives)}], { stdio: ["ignore", "inherit", "ignore"], detached: true, windowsHide: true }).unref(); await Bun.write(Bun.stdout, b); process.exit(0);`);
  const want = new Uint8Array(size);
  for (let i = 0; i < size; i++) want[i] = 33 + (i * 7 + (i >> 9)) % 90;
  // It stands still for a third of a second, again and again, while the answer comes and as it ends.
  const still = setInterval(() => { const until = performance.now() + 300; while (performance.now() < until) { /* busy */ } }, 350);
  try {
    const r = await run([bun, f], { cwd: root, timeoutMs: 60_000, maxBytes: 2 * size });
    expect([r.ok, r.out.length, Bun.hash(r.out) === Bun.hash(new TextDecoder().decode(want))]).toEqual([true, size, true]);
  } finally { clearInterval(still); }
}, 90_000);

test("one who takes the answer slowly, longer than what is left behind may go on writing, still gets all of it", async () => {
  const parts = ["one ", "two ", "three"].map((t) => new TextEncoder().encode(t));
  // An ended program's output with three pieces in it, which never closes.
  const held = new ReadableStream<Uint8Array>({ pull: (c) => { const next = parts.shift(); if (next !== undefined) c.enqueue(next); else return new Promise(() => {}); } }, { highWaterMark: 0 });
  let got = "";
  for await (const piece of outputOf({ exited: Promise.resolve() }, held, "row")) {
    got += new TextDecoder().decode(piece);
    if (got === "one ") await Bun.sleep(11_500);
  }
  expect(got).toBe("one two three");
}, 30_000);

test("what is left behind and goes on writing doesn't keep the answer for good", async () => {
  const more = script("more.ts", 'for (const until = Date.now() + 25_000; Date.now() < until; await Bun.sleep(50)) await Bun.write(Bun.stdout, "more ");');
  // (Its own words first: on a slow machine what it starts could write before it, run 52375334153.)
  const f = script("leaves-more.ts", `await Bun.write(Bun.stdout, "answer "); Bun.spawn([process.execPath, ${JSON.stringify(more)}], { stdio: ["ignore", "inherit", "ignore"], detached: true, windowsHide: true }).unref(); process.exit(0);`);
  const at = Date.now();
  const r = await run([bun, f], { cwd: root, timeoutMs: 40_000 });
  expect([r.ok, r.out.startsWith("answer "), Date.now() - at < 20_000]).toEqual([true, true, true]);
}, 45_000);

test("a program that pauses while it runs is read to its end", async () => {
  const f = script("slowly.ts", 'for (const w of ["a", "b", "c"]) { await Bun.write(Bun.stdout, w); await Bun.sleep(1_200); }');
  expect(await run([bun, f], { cwd: root, timeoutMs: 30_000 })).toMatchObject({ ok: true, out: "abc" });
}, 40_000);
