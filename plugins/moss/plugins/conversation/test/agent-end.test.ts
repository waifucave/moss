import { describe, expect, test } from "bun:test";
import { coarseStatus, END_LABEL, END_PHRASE, endOfItem, endOfReason } from "../client/agent-end";
import { project } from "../client/project";

describe("agent end", () => {
  test("every stop reason the protocol sends reads as what happened", () => {
    const reasons = { end_turn: "finished", stopped: "stopped", cancelled: "stopped", refusal: "declined", stalled: "stalled", "sign-in": "sign-in", crashed: "crashed", error: "failed" } as const;
    for (const [reason, end] of Object.entries(reasons)) expect(endOfReason(reason)).toBe(end);
  });
  test("a value from the future, or none, reads Ended and is never completed", () => {
    expect(endOfReason("melted")).toBe("ended");
    expect(endOfReason(undefined)).toBe("ended");
    expect(END_LABEL.ended).toBe("Ended");
    expect(coarseStatus("ended")).toBe("stopped");
  });
  test("labels and the coarse status for the colours", () => {
    expect(END_LABEL).toMatchObject({ finished: "Finished", stopped: "Stopped", declined: "Declined (the model refused)", stalled: "Stalled", "sign-in": "Needs sign-in", crashed: "Crashed", failed: "Failed" });
    expect(END_PHRASE.finished).toBe("finished");
    expect(["finished", "stopped", "declined", "stalled", "sign-in", "crashed", "failed"].map((e) => coarseStatus(e as never))).toEqual(["completed", "stopped", "failed", "stalled", "failed", "failed", "failed"]);
  });
  test("an item without its own end reads from its status", () => {
    const item = (status: string, end?: string) => ({ id: "f", kind: "task-notification", at: 1, task: { kind: "agent", agentId: "a", name: "a" }, status, ...(end ? { end } : {}) }) as never;
    expect(endOfItem(item("completed"))).toBe("finished");
    expect(endOfItem(item("failed", "crashed"))).toBe("crashed");
    expect(endOfItem(item("failed", "unknown-end"))).toBe("failed");
  });
  test("the projection carries the end from agent_finished", () => {
    const ev = (stopReason: string, i: number) => ({ type: "agent_finished", seq: i, ts: i, agent: "a1", backend: "x", stopReason, text: "", transcript: "t" });
    const items = project([ev("crashed", 1), ev("refusal", 2), ev("sign-in", 3), ev("end_turn", 4), ev("zzz", 5)]).items as unknown as { kind: string; end?: string; status?: string }[];
    expect(items.filter((i) => i.kind === "task-notification").map((i) => [i.end, i.status])).toEqual([["crashed", "failed"], ["declined", "failed"], ["sign-in", "failed"], ["finished", "completed"], ["ended", "stopped"]]);
  });
});
