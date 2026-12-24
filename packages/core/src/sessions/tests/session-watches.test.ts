// The sessions an agent asked to hear of (`session-watches.ts`): one message when the session is done, and none after.
import { expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import type { DeliveredInput } from "../../contracts/session-host";
import { SessionWatches } from "../session-watches";

function world(watched: Record<string, string[]> = {}) {
  const views = new Map<string, SessionView>(), said: [string, string][] = [], box = { away: false, far: new Set<string>() };
  let told: (v: SessionView) => void = () => undefined;
  const set = async (id: string, more: Partial<SessionView> = {}) => { const v = { id, status: "idle", updatedAt: 1, ...more } as SessionView; views.set(id, v); told(v); await Bun.sleep(1); return said.splice(0); };
  const make = () => new SessionWatches({ host: {
    list: () => [...views.values()], get: (id) => views.get(id), watch: (fn) => { told = fn; return () => { told = () => undefined; }; }, keptHere: (id) => !box.far.has(id),
    watchedSessions: (id) => watched[id] ?? [], setWatchedSessions: (id, s) => { watched[id] = [...s]; },
    deliver: async (id, input: DeliveredInput) => { if (box.away) throw new Error("not now"); said.push([id, (input as { text: string }).text]); },
  } });
  return { views, said, box, set, make, watched };
}
const WORKS = { status: "prompting" } as const, NAMED = { title: "Tests" };

test("one message when it is done, whatever it waited for in between; at rest already there is nothing to watch", async () => {
  const w = world(), watches = w.make();
  await w.set("me"); await w.set("other", NAMED);
  expect([watches.watch("me", "other"), watches.watch("me", "none")]).toEqual([false, false]);
  await w.set("other", { ...WORKS, ...NAMED });
  expect(watches.watch("me", "other")).toBe(true);
  expect(await w.set("other", { waiting: { tasks: 1, children: 0 }, ...NAMED })).toEqual([]);
  expect(await w.set("other", { queued: 1, ...NAMED })).toEqual([]);
  expect(await w.set("other", NAMED)).toEqual([["me", 'The session "Tests" (other) is done with what it was at. Read what it said with Sessions. You don\'t watch it any more.']]);
  await w.set("other", WORKS);
  expect(await w.set("other")).toEqual([]);
});

test("two that asked both hear; one that ended says how; unwatched and archived ones hear nothing", async () => {
  const w = world(), watches = w.make();
  for (const id of ["a", "b", "c", "d"]) await w.set(id);
  await w.set("other", WORKS);
  for (const id of ["a", "b", "c", "d"]) watches.watch(id, "other");
  expect([watches.unwatch("c", "other"), watches.unwatch("c", "other")]).toEqual([true, false]);
  await w.set("d", { archived: true });
  const said = await w.set("other", { status: "stopped" });
  expect(said.map(([id]) => id).sort()).toEqual(["a", "b"]);
  expect(said[0]![1]).toContain("was stopped");
});

test("what ended while the engine was down, or couldn't be told, is told then; one kept on another environment is told there", async () => {
  const w = world({ me: ["other"], far: ["other"] });
  w.box.far.add("far");
  await w.set("me"); await w.set("far"); await w.set("other");
  const watches = w.make();
  w.box.away = true;
  watches.start(); await Bun.sleep(1);
  expect(w.said).toEqual([]);
  w.box.away = false;
  expect((await w.set("other", { updatedAt: 2 })).map(([id]) => id)).toEqual(["me"]);
  expect(w.watched).toEqual({ me: [], far: ["other"] });
});
