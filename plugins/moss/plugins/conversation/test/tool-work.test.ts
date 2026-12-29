import { expect, test } from "bun:test";
import { project } from "../client/project";

test("the command and its hint read the same arguments once per call in a long conversation", () => {
  let reads = 0;
  const events = Array.from({ length: 250 }, (_, i) => [
    { type: "tool_call", callId: String(i), name: "Bash", get argsJson() {
      reads++;
      return JSON.stringify({ command: "echo " + i + "\necho done" });
    } },
    { type: "tool_result", callId: String(i), output: "done" },
  ]).flat();
  const { items } = project(events);
  expect(items).toHaveLength(250);
  expect(items.at(-1)).toMatchObject({ kind: "tool", call: { command: "echo 249\necho done", detail: "echo 249", status: "succeeded" } });
  expect(reads).toBe(250);
});
