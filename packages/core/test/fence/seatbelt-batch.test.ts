import { expect, test } from "bun:test";
import { sandboxedBatch } from "./seatbelt-batch";

const darwin = process.platform === "darwin";
const PROFILE = "(version 1)(allow default)";

test("a batch of steps gives each its status and output; one past its bound throws, never reads as a refusal", () => {
  if (!darwin) return;
  const done = sandboxedBatch(PROFILE, [{ id: "ok", script: 'printf hi' }, { id: "no", script: "exit 3" }]);
  expect(done.ok).toEqual({ status: 0, out: "hi" });
  expect(done.no!.status).toBe(3);
  expect(() => sandboxedBatch(PROFILE, [{ id: "slow", script: "sleep 5" }], 300)).toThrow("timed out");
});
