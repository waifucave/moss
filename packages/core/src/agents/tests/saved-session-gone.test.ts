// Another maker's agent that has its saved session no more (its own clean-up, a new version of it): the person is told once, and their next
// message goes on with what was said here, however the agent words its refusal. A model it doesn't take is no such thing.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { waitFor } from "./world";
import { MEMORY_GONE, NOT_OPENED_AGAIN } from "../heard";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

/** It answers its first message, and its program ends. */
const ENDS = `on["session/prompt"] = () => { say("the first answer"); if (first("ended")) setTimeout(() => process.exit(0), 50); return { stopReason: "end_turn" }; };`;
const again = async (o: OddWorld) => { await o.send("one"); await o.ended(1); await waitFor(() => !o.alive(o.pids()[0]!) || undefined, "its program's end"); };

for (const code of [-32602, -32002, -32603]) {
  test(`it refuses its saved session with ${code}: told once, then it goes on from the conversation`, async () => {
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
