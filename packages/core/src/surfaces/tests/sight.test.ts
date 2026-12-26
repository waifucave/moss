// Which session the person has before them: the window in front, by its own report. Its change is heard, a report that says the same isn't.
import { expect, test } from "bun:test";
import { FakeClock } from "../../contracts/fakes/clock";
import { EngineCardRouter } from "../card-router";

test("a session is in sight while the window in front shows it", () => {
  const clock = new FakeClock(), router = new EngineCardRouter({ clock });
  const shows = (session: string | null, focused = true) => router.report({ connId: 1, program: "code" }, { windows: [{ window: "main", focused, visible: true, showing: session === null ? null : { kind: "session", id: session } }] });
  let changes = 0;
  router.watchSight(() => { changes++; });
  expect(router.inSight("s_1")).toBe(false);
  shows("s_1");
  shows("s_1");
  expect([router.inSight("s_1"), router.inSight("s_2"), changes]).toEqual([true, false, 1]);
  shows("s_2");
  expect([router.inSight("s_1"), router.inSight("s_2"), changes]).toEqual([false, true, 2]);
  // Behind another app's window, on a page with no session, and once the window says nothing any more.
  shows("s_2", false);
  expect([router.inSight("s_2"), changes]).toEqual([false, 3]);
  shows("s_2");
  shows(null);
  expect(router.inSight("s_2")).toBe(false);
  shows("s_2");
  clock.advance(21_000);
  expect(router.inSight("s_2")).toBe(false);
});
