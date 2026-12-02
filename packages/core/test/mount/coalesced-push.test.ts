// The walk stops' push is BOUNDED whatever the scratch folder's event rate (the security review of engine-8: the events
// are bot-writable, `mkdir scratch/_/a; rmdir scratch/_/a` in a loop): at most one push in flight, one trailing push
// after the last event, and the last push carries the last state.
import { expect, test } from "bun:test";
import { coalescedPush, walkStopPushes } from "../../src/mount/scratch-homes";

test("a live mount's change (the engine's own event) pushes AT ONCE, every time; the scratch folder's events stay coalesced", async () => {
  let n = 0;
  const p = walkStopPushes(async () => { n++; }, () => {}, { quietMs: 20, maxWaitMs: 100 });
  p.live(); p.live(); p.live();
  expect(n).toBe(3);
  for (let i = 0; i < 1_000; i++) p.scratch();
  expect(n).toBe(3);
  await Bun.sleep(80);
  expect(n).toBe(4);
  p.stop();
});

test("ten thousand events in a burst make a bounded number of pushes, and the last push reads the last state", async () => {
  let state = 0;
  const seen: number[] = [];
  let inFlight = 0, maxInFlight = 0;
  const p = coalescedPush(async () => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    seen.push(state);
    await Bun.sleep(5);
    inFlight--;
  }, { quietMs: 20, maxWaitMs: 200 });
  for (let i = 1; i <= 10_000; i++) { state = i; p.event(); }
  await Bun.sleep(150);
  p.stop();
  expect(seen.length).toBeGreaterThanOrEqual(1);
  expect(seen.length).toBeLessThanOrEqual(2);
  expect(seen.at(-1)).toBe(10_000);
  expect(maxInFlight).toBe(1);
});

test("a stream that never goes quiet is pushed at most once per max wait, never more than one at a time, and the state after its end is pushed last", async () => {
  let state = 0;
  const seen: number[] = [];
  let inFlight = 0, maxInFlight = 0;
  const p = coalescedPush(async () => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    seen.push(state);
    await Bun.sleep(15);
    inFlight--;
  }, { quietMs: 30, maxWaitMs: 100 });
  // About 600 ms of events, 50 every 2 ms (15,000 events): never 30 ms quiet.
  const until = Date.now() + 600;
  while (Date.now() < until) {
    for (let i = 0; i < 50; i++) { state++; p.event(); }
    await Bun.sleep(2);
  }
  const last = state;
  await Bun.sleep(250);
  p.stop();
  console.log(`coalesced-push: ${last} events, ${seen.length} pushes`);
  // The stream still got pushes (no starvation), a bounded number of them (one per max wait plus the push time).
  expect(seen.length).toBeGreaterThanOrEqual(3);
  expect(seen.length).toBeLessThanOrEqual(12);
  expect(seen.at(-1)).toBe(last);
  expect(maxInFlight).toBe(1);
});

test("an event while a push runs arms exactly one trailing push; stop cancels what is armed", async () => {
  let n = 0;
  let release!: () => void;
  const p = coalescedPush(async () => { n++; if (n === 1) await new Promise<void>((r) => { release = r; }); }, { quietMs: 5, maxWaitMs: 50 });
  p.event();
  await Bun.sleep(20);
  expect(n).toBe(1);
  for (let i = 0; i < 1_000; i++) p.event();
  release();
  await Bun.sleep(40);
  expect(n).toBe(2);
  p.event();
  p.stop();
  await Bun.sleep(30);
  expect(n).toBe(2);
});
