import { expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import { awakeWhileWorking, keepAwakeForSessions } from "../awake";

test("this environment stays awake while a session here asks for it, and not for one that is archived, deleted or elsewhere", () => {
  let held = 0;
  const views = new Map<string, SessionView>();
  let told: (v: SessionView) => void = () => undefined, look: () => void = () => undefined;
  const set = (id: string, more: Partial<SessionView>): void => { const v = { id, ...more } as SessionView; views.set(id, v); told(v); };
  views.set("s_was", { id: "s_was", awake: true } as SessionView);
  const stop = keepAwakeForSessions(
    { list: () => [...views.values()], watch: (fn) => { told = fn; return () => undefined; }, keptHere: (id) => id !== "s_far" },
    { hold: () => { held++; return () => { held--; }; }, get held() { return held; } },
    (fn) => { look = fn; return () => undefined; },
  );
  const seen: number[] = [held]; // kept from before the engine started
  set("s_a", { awake: true }); seen.push(held); // one hold for all of them
  views.delete("s_was"); look(); seen.push(held);
  set("s_a", { awake: true, archived: true }); seen.push(held);
  set("s_far", { awake: true }); seen.push(held);
  set("s_b", { awake: true }); seen.push(held);
  stop(); seen.push(held);
  expect(seen).toEqual([1, 1, 1, 0, 0, 1, 0]);
});

test("a session's agent keeps it awake for as long as its work runs: its turn, what that left running, a message still to come; never past it", () => {
  let held = 0;
  const views = new Map<string, SessionView>();
  let told: (v: SessionView) => void = () => undefined;
  const set = (id: string, more: Partial<SessionView>): void => { const v = { id, status: "idle", ...more } as SessionView; views.set(id, v); told(v); };
  const awake = awakeWhileWorking(
    { list: () => [...views.values()], watch: (fn) => { told = fn; return () => undefined; }, keptHere: (id) => id !== "s_far" },
    { hold: () => { held++; return () => { held--; }; }, get held() { return held; } },
  );
  const works = { status: "prompting" } as const, waits = { waiting: { tasks: 1, children: 0 } };
  set("s_a", {});
  expect([awake.hold("s_a"), awake.hold("s_none"), held]).toEqual([false, false, 0]);
  set("s_a", works);
  expect([awake.hold("s_a"), awake.hold("s_a"), held]).toEqual([true, true, 1]);
  const after = (more: Partial<SessionView>) => { set("s_a", more); return held; };
  expect([after(waits), after({ queued: 1 }), after(works), after({}), after(works)]).toEqual([1, 1, 1, 0, 0]);
  for (const over of [{ status: "stopped" }, { ...works, archived: true }] as Partial<SessionView>[]) {
    set("s_a", works); awake.hold("s_a");
    expect([held, after(over)]).toEqual([1, 0]);
  }
  set("s_a", works); awake.hold("s_a"); awake.letGo("s_a");
  expect(held).toBe(0);
  set("s_far", works);
  expect(awake.hold("s_far")).toBe(false);
  awake.hold("s_a"); awake.close();
  expect(held).toBe(0);
});
