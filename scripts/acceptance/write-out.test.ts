import { expect, test } from "bun:test";
import { writeOut } from "./write-out";

test("the run's table: resolved only once the write has left, and never later than the cap", async () => {
  const got: string[] = [];
  let left: (() => void) | undefined;
  const slow = { write(chunk: string, cb: () => void) { got.push(chunk); left = cb; return false; } };
  let done = false;
  const p = writeOut("| 1 | a row | PASS |\n", { stream: slow, capMs: 10_000 }).then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toEqual(["| 1 | a row | PASS |\n"]);
  expect(done).toBe(false);
  left!();
  await p;
  expect(done).toBe(true);

  // A stream whose callback never comes: the cap ends the wait.
  const never = { write(_chunk: string, _cb: () => void) { return false; } };
  const t0 = Date.now();
  await writeOut("x\n", { stream: never, capMs: 50 });
  expect(Date.now() - t0).toBeGreaterThanOrEqual(40);
});
