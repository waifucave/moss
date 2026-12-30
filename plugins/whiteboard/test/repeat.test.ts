// Temporary, for one run on GitHub: this folder's tests many times over, on a machine kept busy. The next commit takes it out.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";

const WORKERS = 16, TIMES = 8;

test("this folder's tests, many times on a busy machine", async () => {
  const files = readdirSync(import.meta.dir).filter((f) => /\.test\.tsx?$/.test(f) && f !== "repeat.test.ts").map((f) => `./test/${f}`);
  const red: string[] = [];
  let ran = 0;
  const started = Date.now();
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let i = 0; i < TIMES; i++) {
      const p = Bun.spawn([process.execPath, "test", ...files], { cwd: `${import.meta.dir}/..`, stdout: "ignore", stderr: "pipe" });
      const said = await new Response(p.stderr).text();
      ran++;
      if ((await p.exited) !== 0) red.push(said.split("\n").filter((l) => /\(fail\)|error:|^\s+at .*test/.test(l)).slice(0, 12).join("\n"));
    }
  }));
  console.error(`[repeat] ${ran} runs of ${files.length} files on ${navigator.hardwareConcurrency} processors in ${Math.round((Date.now() - started) / 1000)} s, ${red.length} red\n${red.join("\n---\n")}`);
  expect(red).toEqual([]);
}, 900_000);
