// The person's Stop on another maker's agent that doesn't react to it: the agent is ended, and their next message is answered by one started again.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { waitFor } from "./world";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

/** It takes the first prompt and never ends it, whatever it is told. */
const DEAF = `
on["session/prompt"] = () => { if (first("deaf")) { say("working"); return new Promise(() => {}); } say("here again"); return { stopReason: "end_turn" }; };`;

test("Stop on an agent that never ends its turn ends the agent, and the next message is answered", async () => {
  const o = (odd = await oddWorld(DEAF));
  await o.send("one");
  await waitFor(() => o.said().includes("working") || undefined, "its first words");
  const pid = o.pids()[0]!;
  await o.stop();
  await o.ended(1);
  await waitFor(() => !o.alive(pid) || undefined, "the agent's end");
  await o.send("two");
  await o.ended(2);
  expect(o.ends()).toMatchObject([{ reason: "interrupted" }, { reason: "end_turn", text: "here again" }]);
});

test("a message sent right after such a Stop is answered too", async () => {
  const o = (odd = await oddWorld(DEAF));
  await o.send("one");
  await waitFor(() => o.said().includes("working") || undefined, "its first words");
  await o.stop();
  await o.send("two");
  await o.ended(2);
  expect(o.ends()[1]).toMatchObject({ reason: "end_turn", text: "here again" });
});

test("a message sent while such an agent is still being ended is answered by the next one", async () => {
  const o = (odd = await oddWorld(`process.on("SIGTERM", () => {});${DEAF}`));
  await o.send("one");
  await waitFor(() => o.said().includes("working") || undefined, "its first words");
  const stopped = o.stop();
  await waitFor(() => o.ends().length === 1 || undefined, "the stopped turn's end");
  // (On Windows its job is ended at once, whatever the program does with a signal: `process/launch.ts`. The message is answered all the same.)
  if (process.platform !== "win32") expect(o.alive(o.pids()[0]!)).toBe(true);
  await o.send("two");
  await o.ended(2);
  await stopped;
  expect(o.ends()[1]).toMatchObject({ reason: "end_turn", text: "here again" });
  expect(o.pids()).toHaveLength(2);
});
