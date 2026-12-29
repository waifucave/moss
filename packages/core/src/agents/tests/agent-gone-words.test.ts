// What the person reads when another maker's agent is gone or gives no reason: a sentence with a code, which the apps say in their language and
// offer to try again, never an empty line, a JSON-RPC text or nothing at all. What a bot is told (`text`) stays as it was.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { START_EXITED, START_TIMEOUT } from "../../projector/errors";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const GONE = "The agent stopped unexpectedly. Try again.";
const NO_REASON = "The answer stopped unexpectedly. Check what finished before continuing.";

/** The short limit is for the ones that never answer: the others start in their own time. */
const HANGS = { backend: { startTimeoutMs: 700 } };
const ROWS: [string, string, { failure: string; code: string; said: string }, typeof HANGS?][] = [
  ["dies as it starts", `process.exit(1);`, { failure: "crashed", code: "process_death", said: START_EXITED }],
  ["never answers at its start", `on["session/new"] = () => new Promise(() => {});`, { failure: "error", code: "process_death", said: START_TIMEOUT }, HANGS],
  ["dies in the middle of a turn", `on["session/prompt"] = () => { say("part"); setTimeout(() => process.exit(3), 50); };`, { failure: "crashed", code: "process_death", said: GONE }],
  ["says a line longer than MOSS reads", `on["session/prompt"] = () => { say("x".repeat(33 * 1024 * 1024)); return { stopReason: "end_turn" }; };`, { failure: "crashed", code: "process_death", said: GONE }],
  ["fails with no reason", `on["session/prompt"] = (_p, id) => { send({ id, error: { code: -32603 } }); };`, { failure: "error", code: "unknown_error", said: NO_REASON }],
];

for (const [what, body, want, limit] of ROWS) {
  test(`an agent that ${what}`, async () => {
    const o = (odd = await oddWorld(body, limit));
    await o.send("one");
    await o.ended(1);
    expect(o.ends()[0]).toMatchObject({ reason: "failed", failure: want.failure, said: want.said });
    expect(o.events().filter((e) => e.type === "agent_error" || e.type === "agent_notice")).toEqual([{ type: "agent_error", code: want.code, message: want.said }]);
  });
}

test("one that never answers is waited for once in a turn, not twice", async () => {
  const o = (odd = await oddWorld(`on.initialize = () => new Promise(() => {});`, HANGS));
  await o.send("one");
  await o.ended(1);
  expect(o.pids()).toHaveLength(1);
});

test("a reason the agent gives stays its own, as it always did", async () => {
  const o = (odd = await oddWorld(`on["session/prompt"] = () => { throw new Error("Your plan has no requests left today."); };`));
  await o.send("one");
  await o.ended(1);
  expect(o.told()).toEqual(["Your plan has no requests left today."]);
});
