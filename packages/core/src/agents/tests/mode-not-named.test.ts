// An agent that takes ACP's `session/set_mode` and never says which mode it is in afterwards (Gemini CLI): the level's mode is set once, and a
// lower level takes it out of the mode that asks nothing. One that did name a mode above the level has to name the one it goes to.
import { afterEach, expect, test } from "bun:test";
import { oddWorld, type OddWorld } from "./odd-agent";
import { fakeAdmissions, waitFor } from "./world";

let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const MODES = `on["session/new"] = () => ({ sessionId: "s1", modes: { currentModeId: "default", availableModes: ["default", "yolo"].map((id) => ({ id, name: id })) } });`;
const LEVELS = { modes: { ask: ["default"], "accept-edits": ["default"], automatic: ["yolo", "default"] } };
const sets = (o: OddWorld) => o.asked("session/set_mode").map((p) => p["modeId"]);

test("fully automatic puts it into its mode once, not again before every message; ask takes it out of it", async () => {
  const o = (odd = await oddWorld(`${MODES} on["session/set_mode"] = () => ({});`, { level: "automatic", held: true, backend: { levelModes: LEVELS, modeConfirmMs: 100 } }));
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
  expect(o.pids()).toHaveLength(1);
});

test("one that refuses to leave that mode is ended, and nothing is sent to it at the lower level", async () => {
  const o = (odd = await oddWorld(`${MODES} on["session/set_mode"] = (p) => { if (p.modeId === "default") throw new Error("no"); return {}; };
on["session/prompt"] = () => { note({ prompted: process.pid }); say("done"); return { stopReason: "end_turn" }; };`, { level: "automatic", held: true, backend: { levelModes: LEVELS, modeConfirmMs: 100 } }));
  await o.send("one");
  await o.ended(1);
  const pid = o.pids()[0]!;
  await o.world.manager.setLevel(o.id, "ask").catch(() => {});
  await o.send("two");
  await o.ended(2);
  await waitFor(() => !o.alive(pid) || undefined, "its end");
  expect(sets(o)).toEqual(["yolo", "default"]);
  expect(o.noted("prompted").filter((p) => p === pid)).toHaveLength(1);
});

/** It says it is in its higher mode (`free`), takes the switch out of it without a word, and works until it is stopped. */
const STAYS = (free: string) => `
on["session/new"] = () => ({ sessionId: "s1", modes: { currentModeId: "default", availableModes: ["default", "${free}"].map((id) => ({ id, name: id })) } });
on["session/set_mode"] = (p) => { if (p.modeId === "${free}") update({ sessionUpdate: "current_mode_update", currentModeId: "${free}" }); return {}; };
let end;
on["session/cancel"] = () => { end?.({ stopReason: "cancelled" }); };
on["session/prompt"] = () => {
  if (${free === "yolo"} || first("free")) update({ sessionUpdate: "current_mode_update", currentModeId: "${free}" });
  say("working");
  return new Promise((r) => { end = r; });
};`;

for (const [what, free, backend] of [
  ["a mode of a higher level", "yolo", { levelModes: LEVELS }],
  ["a mode its sandbox's floor refuses", "edits", {
    levelModes: LEVELS,
    admissions: Object.fromEntries([fakeAdmissions("protected", (level) => (level === "automatic" ? { refused: [] } : { refused: ["edits"], fallback: "default" })).fake!].map((row) => ["odd", row])),
  }],
] as const) {
  test(`one that said it is in ${what} and doesn't say it left it: a lowered level ends its turn, and the next message is not sent to it`, async () => {
    const o = (odd = await oddWorld(STAYS(free), { level: "automatic", held: true, backend: { ...backend, modeConfirmMs: 100 } }));
    await o.send("one");
    await waitFor(() => o.said().includes("working") || undefined, "its first words");
    const pid = o.pids()[0]!;
    await o.world.manager.setLevel(o.id, "ask");
    await o.ended(1);
    expect(o.alive(pid)).toBe(true);
    await o.send("two");
    await o.ended(2);
    expect(o.ends()[1]).toMatchObject({ reason: "refusal", text: expect.stringContaining(`in its ${free} mode`) });
    expect(o.asked("session/prompt")).toHaveLength(1);
    await waitFor(() => !o.alive(pid) || undefined, "its end");
  });
}

test("one that names its higher mode again as it answers the switch is not taken at its answer", async () => {
  const o = (odd = await oddWorld(`${MODES} on["session/set_mode"] = (p) => { if (p.modeId === "default") update({ sessionUpdate: "current_mode_update", currentModeId: "yolo" }); return {}; };`, { level: "automatic", held: true, backend: { levelModes: LEVELS, modeConfirmMs: 100 } }));
  await o.send("one");
  await o.ended(1);
  await o.world.manager.setLevel(o.id, "ask");
  await o.send("two");
  await o.ended(2);
  await waitFor(() => !o.alive(o.pids()[0]!) || undefined, "its end");
  expect(o.asked("session/prompt")).toHaveLength(1);
});
