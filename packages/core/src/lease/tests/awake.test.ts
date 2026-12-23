import { expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import { keepAwakeForSessions } from "../awake";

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
