// A program's answer comes back (`platform/program-answer.ts`), blocking or not: what it printed and its exit code, though something it left behind holds its
// output, with none at its limit; and the waiting form leaves the thread free. The programs are Bun's own, so the rows are the same on every system (the
// Windows unit job runs them too: windows-fence.yml).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { programAnswer, programAnswerLater } from "../../src/platform/program-answer";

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
    const leaves = script("leaves.ts", `Bun.spawn([process.execPath, ${JSON.stringify(lives)}], { stdio: ["ignore", "inherit", "ignore"] }).unref(); console.log("answer"); process.exit(0);`);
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
