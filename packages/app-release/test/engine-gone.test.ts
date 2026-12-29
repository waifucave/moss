// The wait before an app's update installs (`src/engine-gone.ts`): the engine's endpoint falls silent first, its process ends after its stores are closed.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineGone } from "../src/engine-gone";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

/** An engine that is told to stop at 0: silent from `silentAt` on, its name cleared at `clearedAt`, its process gone at `endsAt`. */
function engine(o: { silentAt: number; clearedAt?: number; endsAt: number; platform?: NodeJS.Platform; nameless?: boolean }) {
  const home = mkdtempSync(join(tmpdir(), "engine-gone-")), platform = o.platform ?? "linux", said: string[] = [];
  homes.push(home);
  mkdirSync(join(home, "run"));
  const name = join(home, "run", platform === "win32" ? "core.pid" : "core.lock");
  if (o.nameless !== true) writeFileSync(name, JSON.stringify({ pid: 4242, startedAt: 1 }));
  let at = 0;
  const deps = {
    home, platform, log: (l: string) => void said.push(l),
    answers: async () => at < o.silentAt, alive: (pid: number) => pid === 4242 && at < o.endsAt, now: () => at,
    wait: async (ms: number) => { at += ms; if (o.clearedAt !== undefined && at >= o.clearedAt) writeFileSync(name, ""); },
  };
  return { deps, said, at: () => at };
}

for (const platform of ["darwin", "linux", "win32"] as const) test(`an engine that answers no more and still closes its stores is waited for (${platform})`, async () => {
  const e = engine({ silentAt: 0, clearedAt: 1_000, endsAt: 1_200, platform });
  expect(await engineGone(e.deps)).toBe(true);
  expect([e.at(), e.said]).toEqual([1_250, []]);
});

test("an engine that has ended isn't waited for, whether its name is still there or not", async () => {
  for (const nameless of [true, false]) {
    const e = engine({ silentAt: 0, endsAt: 0, nameless });
    await engineGone(e.deps);
    expect([e.at(), e.said]).toEqual([0, []]);
  }
});

test("one that never ends doesn't hold the install for ever, and the log says what it did", async () => {
  const closing = engine({ silentAt: 500, endsAt: Infinity }), answering = engine({ silentAt: Infinity, endsAt: Infinity });
  expect(await engineGone(closing.deps)).toBe(false);
  expect(await engineGone(answering.deps)).toBe(false);
  expect([closing.at(), closing.said]).toEqual([15_000, ["updater: the engine was still closing after 15 s; update deferred"]]);
  expect([answering.at(), answering.said]).toEqual([15_000, ["updater: the engine was still answering after 15 s; update deferred"]]);
});

test("a real process is asked about, never signalled", async () => {
  const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(400)"]), home = mkdtempSync(join(tmpdir(), "engine-gone-"));
  homes.push(home);
  mkdirSync(join(home, "run"));
  writeFileSync(join(home, "run", process.platform === "win32" ? "core.pid" : "core.lock"), JSON.stringify({ pid: child.pid }));
  await engineGone({ home, answers: async () => false, log: () => {} });
  expect([child.exitCode, child.signalCode]).toEqual([0, null]);
});
