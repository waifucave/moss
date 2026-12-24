import { describe, expect, test } from "bun:test";
import { handOver, takesHanded } from "../client/handed";

describe("what is handed to a session's message box", () => {
  test("goes to that session's box, the newest when two show it; none there, or one that doesn't take it, says so", () => {
    const got: string[] = [];
    expect(handOver("s1", "a")).toBe(false);
    const first = takesHanded("s1", (p) => { got.push(`first ${String(p)}`); return true; });
    const second = takesHanded("s1", (p) => { got.push(`second ${String(p)}`); return p !== "no"; });
    expect([handOver("s1", "b"), handOver("s1", "no"), handOver("s2", "c")]).toEqual([true, false, false]);
    second();
    expect(handOver("s1", "d")).toBe(true);
    first();
    expect(handOver("s1", "e")).toBe(false);
    expect(got).toEqual(["second b", "second no", "first d"]);
  });
});
