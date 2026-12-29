// An agent that takes ACP's `session/set_mode` and never says which mode it is in afterwards (Gemini CLI): the level's mode is set once, and a
// lower level takes it out of the mode that asks nothing.
import { afterEach, expect, test } from "bun:test";
import { oddWorld, type OddWorld } from "./odd-agent";

let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const MODES = `on["session/new"] = () => ({ sessionId: "s1", modes: { currentModeId: "default", availableModes: ["default", "yolo"].map((id) => ({ id, name: id })) } });`;
const LEVELS = { modes: { ask: ["default"], "accept-edits": ["default"], automatic: ["yolo", "default"] } };
const sets = (o: OddWorld) => o.asked("session/set_mode").map((p) => p["modeId"]);

test("fully automatic puts it into its mode once, not again before every message; ask takes it out of it", async () => {
  const o = (odd = await oddWorld(`${MODES} on["session/set_mode"] = () => ({});`, { level: "automatic", backend: { levelModes: LEVELS, modeConfirmMs: 100 } }));
  await o.send("one");
  await o.ended(1);
  await o.send("two");
  await o.ended(2);
  expect(sets(o)).toEqual(["yolo"]);
  await o.world.manager.setLevel(o.id, "ask");
  await o.send("three");
  await o.ended(3);
  expect(sets(o)).toEqual(["yolo", "default"]);
  expect(o.ends()[2]).toMatchObject({ reason: "end_turn" });
});

test("one that refuses to leave that mode is ended, and nothing is sent to it at the lower level", async () => {
  const o = (odd = await oddWorld(`${MODES} on["session/set_mode"] = (p) => { if (p.modeId === "default") throw new Error("no"); return {}; };`, { level: "automatic", backend: { levelModes: LEVELS, modeConfirmMs: 100 } }));
  await o.send("one");
  await o.ended(1);
  const pid = o.pids()[0]!;
  await o.world.manager.setLevel(o.id, "ask").catch(() => {});
  await o.send("two");
  await o.ended(2);
  expect(o.alive(pid)).toBe(false);
});
