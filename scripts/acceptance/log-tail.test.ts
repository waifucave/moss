import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineLinesSince, engineLogTails, engineLogTailsIn, lastLines } from "./log-tail";

test("the last 60 lines of a log, each cut to 400 characters, blank lines left out", () => {
  const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n\n");
  const tail = lastLines(text);
  expect(tail).toHaveLength(60);
  expect(tail[0]).toBe("line 40");
  expect(tail.at(-1)).toBe("line 99");
  expect(lastLines("x".repeat(1000))[0]).toBe(`${"x".repeat(400)}…`);
});

test("each log has its own prefix, and a log that can't be read says so and nothing else changes", () => {
  const out = engineLogTails([["daemon-alpha.log", "a1\na2"], ["daemon-beta.log", undefined]]);
  expect(out).toEqual(["[acceptance] engine log tail (daemon-alpha.log):\na1\na2", "[acceptance] engine log tail (daemon-beta.log): no engine log"]);
  expect(engineLogTails([])).toEqual(["[acceptance] engine log tail: no engine log"]);
});

test("the whole print is at most the total cap: the oldest lines of a log go first, and a log that no longer fits says so", () => {
  const small = Array.from({ length: 60 }, (_, i) => `${i} ${"y".repeat(90)}`).join("\n");
  const three = engineLogTails([["daemon.log", small], ["daemon-beta.log", small], ["daemon-gamma.log", small]]);
  expect(three.join("\n")).not.toContain("not shown");
  expect(three[0]!.split("\n")[1]).toMatch(/^0 y/);
  const big = Array.from({ length: 60 }, (_, i) => `${i} ${"y".repeat(390)}`).join("\n");
  const out = engineLogTails([["daemon.log", big], ["daemon-beta.log", big], ["daemon-gamma.log", big]]);
  const size = out.reduce((n, s) => n + s.length + 1, 0);
  expect(size).toBeLessThanOrEqual(24 * 1024);
  expect(out[0]).toContain("59 y");
  // The first log took nearly all of it; the later ones are cut to their newest lines or say they didn't fit.
  expect(out[1]!.split("\n").length).toBeLessThan(out[0]!.split("\n").length);
  expect(out.at(-1)).toMatch(/not shown: the size cap|\(empty\)/);
  const tight = engineLogTails([["daemon.log", big], ["daemon-beta.log", big]], { totalMax: 2000 });
  expect(tight[0]!.split("\n").length).toBeLessThan(8);
  expect(tight[0]).toContain("59 y");
  expect(tight[0]).not.toContain("\n0 y");
  expect(tight[1]).toMatch(/not shown: the size cap|\(empty\)/);
});

test("the tails of a folder's daemon logs, and a folder that isn't there", () => {
  const dir = mkdtempSync(join(tmpdir(), "log-tail-"));
  try {
    writeFileSync(join(dir, "daemon.log"), "one\ntwo\n");
    writeFileSync(join(dir, "daemon-beta.log"), "three\n");
    writeFileSync(join(dir, "app.log"), "not an engine\n");
    const out = engineLogTailsIn(dir);
    expect(out).toEqual(["[acceptance] engine log tail (daemon-beta.log):\nthree", "[acceptance] engine log tail (daemon.log):\none\ntwo"]);
    expect(engineLogTailsIn(join(dir, "nope"))).toEqual(["[acceptance] engine log tail: no engine log"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what the engine said during a turn that never ended: from the message on, without the loop's measures, the first and the last lines", () => {
  const before = "[agents] before\n";
  const text = `${before}[agents] a_1: start took 5 ms\n  \n[loop] named step totals\n${Array.from({ length: 50 }, (_, n) => `line ${n}`).join("\n")}\n`;
  const said = engineLinesSince(text, before.length, 4);
  expect(said).toEqual(["[agents] a_1: start took 5 ms", "line 0", "(47 more)", "line 48", "line 49"]);
  expect(engineLinesSince("a\nb\n", 2)).toEqual(["b"]);
});
