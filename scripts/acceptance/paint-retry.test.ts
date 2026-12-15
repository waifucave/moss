import { expect, test } from "bun:test";
import { retakeUntilPainted, runInspection } from "./paint-retry";

const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };

test("a picture that is painted at once is taken once", async () => {
  const c = clock();
  const r = await retakeUntilPainted(async () => ({ colours: 9 }), { min: 3, withinMs: 10_000, everyMs: 500, ...c });
  expect(r).toMatchObject({ painted: true, waitedMs: 0, takes: 1 });
});

test("a picture painted late is retaken until it is, and says how long that took", async () => {
  const c = clock();
  const seen = [1, 1, 2, 11];
  const r = await retakeUntilPainted(async () => ({ colours: seen.shift()! }), { min: 3, withinMs: 10_000, everyMs: 500, ...c });
  expect(r).toMatchObject({ painted: true, waitedMs: 1_500, takes: 4 });
  expect(r.shot.colours).toBe(11);
});

test("a picture that never paints is retaken until the time is over and fails there", async () => {
  const c = clock();
  const r = await retakeUntilPainted(async () => ({ colours: 1 }), { min: 3, withinMs: 2_000, everyMs: 500, ...c });
  expect(r).toMatchObject({ painted: false, waitedMs: 2_000, takes: 5 });
});

class Check extends Error {}
class StepOwn extends Error {}

test("a check that fails in a card's inspection ends the step with its message; the step's own errors pass as they are", async () => {
  const keep = (e: unknown) => e instanceof StepOwn;
  const make = (m: string) => new StepOwn(m);
  const err = await runInspection(async () => { throw new Check("the island's picture has 1 colour(s)"); }, {}, keep, make).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(StepOwn);
  expect((err as Error).message).toBe("the island's picture has 1 colour(s)");
  const own = new StepOwn("blocked");
  expect(await runInspection(async () => { throw own; }, {}, keep, make).catch((e: unknown) => e)).toBe(own);
  await runInspection(async () => {}, {}, keep, make);
});
