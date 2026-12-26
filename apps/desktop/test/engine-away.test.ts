import { expect, test } from "bun:test";
import { AWAY_SAID_MS, EngineAway } from "../src/main/engine-away";

function world() {
  const waits: { fn: () => void; ms: number; off: boolean }[] = [];
  let told = 0;
  const away = new EngineAway({ later: (fn, ms) => { const w = { fn, ms, off: false }; waits.push(w); return () => { w.off = true; }; }, changed: () => { told++; } });
  return { away, told: () => told, pass: () => { for (const w of waits.splice(0)) if (!w.off) w.fn(); }, waits };
}

test("an engine that goes while the app is open is said once it lasts, and the windows are drawn anew by the next one, once", () => {
  const w = world();
  w.away.said("connecting");
  w.pass();
  expect([w.away.away, w.told()]).toEqual([false, 0]); // the first start has its own page
  w.away.said("connected");
  expect(w.away.takeBack()).toBe(false);
  w.away.said("reconnecting");
  w.away.said("connecting");
  expect(w.waits.map((x) => x.ms)).toEqual([AWAY_SAID_MS]);
  expect(w.away.away).toBe(false);
  w.pass();
  expect([w.away.away, w.told()]).toEqual([true, 1]);
  w.away.said("connected");
  expect([w.away.away, w.away.takeBack(), w.away.takeBack()]).toEqual([false, true, false]);
});

test("one that is back at once is not said, and the windows are still drawn anew", () => {
  const w = world();
  w.away.said("connected");
  w.away.said("reconnecting");
  w.away.said("connected");
  w.pass();
  expect([w.away.away, w.told(), w.away.takeBack()]).toEqual([false, 0, true]);
});

test("an app on its way out says nothing", () => {
  const w = world();
  w.away.said("connected");
  w.away.said("reconnecting");
  w.away.said("quitting");
  w.away.said("stopped");
  w.pass();
  expect([w.away.away, w.told(), w.away.takeBack()]).toEqual([false, 0, false]);
});
