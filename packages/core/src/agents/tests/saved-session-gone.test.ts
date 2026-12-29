// Another maker's agent that has its saved session no more (its own clean-up, a new version of it): the person is told once, and their next
// message goes on with what was said here, however the agent words its refusal. A model it doesn't take is no such thing.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { waitFor } from "./world";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { MEMORY_GONE, NOT_OPENED_AGAIN } from "../heard";
import { CHOOSE_ANOTHER } from "../../projector/failure-words";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

/** It answers its first message, and its program ends. */
const ENDS = `on["session/prompt"] = () => { say("the first answer"); if (first("ended")) setTimeout(() => process.exit(0), 50); return { stopReason: "end_turn" }; };`;
const again = async (o: OddWorld) => { await o.send("one"); await o.ended(1); await waitFor(() => !o.alive(o.pids()[0]!) || undefined, "its program's end"); };

for (const [code, what] of [[-32602, "-32602"], [-32002, "-32002, which always read so"], [-32603, "-32603, which always read so"]] as const) {
  test(`it refuses its saved session with ${what}: told once, then it goes on from the conversation`, async () => {
    const o = (odd = await oddWorld(`${ENDS} on["session/load"] = () => { throw Object.assign(new Error("Session not found"), { code: ${code} }); };`));
    await again(o);
    await o.send("two");
    await o.ended(2);
    expect(o.told()).toEqual([NOT_OPENED_AGAIN]);
    await o.send("three");
    await o.ended(3);
    expect(o.ends()[2]).toMatchObject({ reason: "end_turn" });
    expect(o.told()).toEqual([NOT_OPENED_AGAIN, MEMORY_GONE]);
    const read = JSON.stringify(o.asked("session/prompt").at(-1));
    for (const part of ["the first answer", "two", "three"]) expect(read).toContain(part);
  });
}

test("it opens its saved session and refuses the model: the session is kept, whatever is sent", async () => {
  const o = (odd = await oddWorld(`${ENDS}
const cfg = () => [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "one", options: [{ value: "one", name: "One" }] }];
on["session/new"] = () => ({ sessionId: "s1", configOptions: cfg() }); on["session/load"] = () => ({ configOptions: cfg() });
on["session/set_config_option"] = () => { if (first("taken")) return { configOptions: cfg() }; throw new Error("this model isn't there any more"); };`, { model: "old" }));
  await again(o);
  for (const [n, text] of [[2, "two"], [3, "three"]] as const) { await o.send(text); await o.ended(n); }
  expect(o.asked("session/new")).toHaveLength(1);
  expect(o.told()).not.toContain(NOT_OPENED_AGAIN);
});

test("the same for an agent that lists its models apart (Gemini CLI)", async () => {
  const o = (odd = await oddWorld(`${ENDS}
const models = () => ({ models: { currentModelId: "auto", availableModels: [{ modelId: "auto", name: "Auto" }, { modelId: "old", name: "Old" }] } });
on["session/new"] = () => ({ sessionId: "s1", ...models() }); on["session/load"] = models;
on["session/set_model"] = () => { if (first("taken")) return {}; throw new Error("this model isn't there any more"); };`, { model: "old" }));
  await again(o);
  for (const [n, text] of [[2, "two"], [3, "three"]] as const) { await o.send(text); await o.ended(n); }
  expect(o.asked("session/new")).toHaveLength(1);
  expect(o.told()).toEqual([CHOOSE_ANOTHER, `This happened again. ${CHOOSE_ANOTHER}`]);
});

const CANT = { load: { supported: false, replays: false }, resume: { supported: false, replays: false } };
for (const [what, body, odd_] of [
  ["its plugin says so", "", { sessions: { ...WELL_BEHAVED_QUIRKS.sessions, ...CANT } }],
  ["its installed version says so", `on.initialize = () => ({ protocolVersion: 1, agentCapabilities: {} });`, {}],
] as const) {
  test(`an agent that opens no session again (${what}): the next message goes on from the conversation at once`, async () => {
    const o = (odd = await oddWorld(`${ENDS} ${body}`, { odd: odd_ }));
    await again(o);
    await o.send("two");
    await o.ended(2);
    expect(o.ends()[1]).toMatchObject({ reason: "end_turn", text: "the first answer" });
    expect(o.told()).toEqual([MEMORY_GONE]);
    const read = JSON.stringify(o.asked("session/prompt").at(-1));
    for (const part of ["User: one", "You: the first answer", "two"]) expect(read).toContain(part);
    await o.send("three");
    await o.ended(3);
    expect(JSON.stringify(o.asked("session/prompt").at(-1))).not.toContain("User: one");
  });
}

test("a level only its start can say, on an agent that opens no session again: the next message is answered at the new level", async () => {
  const o = (odd = await oddWorld(`note({ level: process.env.ODD_LEVEL ?? "none" });`, {
    level: "ask", odd: { sessions: { ...WELL_BEHAVED_QUIRKS.sessions, ...CANT } }, backend: { levelModes: { start: { automatic: { env: { ODD_LEVEL: "all" } } } } },
  }));
  await o.send("one");
  await o.ended(1);
  await o.world.manager.setLevel(o.id, "automatic");
  await o.send("two");
  await o.ended(2);
  expect(o.ends()[1]).toMatchObject({ reason: "end_turn", text: "done" });
  expect(o.told()).toEqual([MEMORY_GONE]);
  expect(o.noted("level").at(-1)).toBe("all");
});
