import { expect, test } from "bun:test";
import { RpcError } from "./client";
import { LIVENESS_METHOD, LOG_TAIL_LINES, diagnoseNoAnswer, logTail, noAnswerOf } from "./rpc-timeout-diagnosis";

const noAnswer = new RpcError("bot.list", -2, "no answer within 15000 ms");
const LOG = Array.from({ length: 50 }, (_, i) => `[moss] line ${i + 1}`).join("\n");
let t = 0;
const clock = () => (t += 40);

test("a call with no answer is told apart from every other error", () => {
  expect(noAnswerOf(noAnswer)).toEqual({ method: "bot.list" });
  expect(noAnswerOf(new RpcError("bot.list", -1, "the connection is closed"))).toBeUndefined();
  expect(noAnswerOf(new Error("other"))).toBeUndefined();
});

test("the second call answers: the loop is alive and the first method is stuck; the log's last 30 lines are printed", async () => {
  const asked: string[] = [];
  const printed: string[] = [];
  const said = await diagnoseNoAnswer(noAnswer, { request: async (m) => { asked.push(m); return { ok: true }; } }, LOG, (b) => printed.push(b), clock);
  expect(asked).toEqual([LIVENESS_METHOD]);
  expect(said).toBe(`the engine answered ${LIVENESS_METHOD} in 40 ms: its loop is alive and bot.list is stuck`);
  const lines = printed[0]!.split("\n");
  expect(lines.slice(1)).toEqual(Array.from({ length: LOG_TAIL_LINES }, (_, i) => `[moss] line ${i + 21}`));
});

test("the second call gets no answer either: the engine is not answering at all", async () => {
  const said = await diagnoseNoAnswer(noAnswer, { request: async (m) => { throw new RpcError(m, -2, "no answer within 5000 ms"); } }, LOG, () => {}, clock);
  expect(said).toBe(`nothing answered ${LIVENESS_METHOD} within 40 ms: the engine is not answering at all`);
});

test("a closed connection says so; another error prints and reports nothing", async () => {
  expect(await diagnoseNoAnswer(noAnswer, { request: async (m) => { throw new RpcError(m, -1, "the connection is closed"); } }, LOG, () => {}, clock)).toContain("the connection is closed");
  const printed: string[] = [];
  expect(await diagnoseNoAnswer(new Error("x"), undefined, LOG, (b) => printed.push(b))).toBeUndefined();
  expect(printed).toEqual([]);
  expect(logTail("a\n\nb\n", 30)).toEqual(["a", "b"]);
});

test("the second call is refused: the engine still answered, so its loop is alive", async () => {
  const said = await diagnoseNoAnswer(noAnswer, { request: async (m) => { throw new RpcError(m, -32601, "method not served"); } }, LOG, () => {}, clock);
  expect(said).toContain(`the engine refused ${LIVENESS_METHOD}`);
  expect(said).toContain("its loop is alive and bot.list is stuck");
});
