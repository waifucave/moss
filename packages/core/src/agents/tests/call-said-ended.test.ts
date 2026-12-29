// A tool call an agent names for the first time when it is over (ACP lets one `tool_call` hold its output and its diff): it reads as done, with
// what it came to, never as cut off.
import { afterEach, expect, test } from "bun:test";
import { oddWorld, type OddWorld } from "./odd-agent";

let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const turn = (updates: object[]) => `on["session/prompt"] = () => { for (const u of ${JSON.stringify(updates)}) update(u); say("ok"); return { stopReason: "end_turn" }; };`;
const calls = (o: OddWorld) => o.events().filter((e) => /tool/.test(e.type)).map(({ type, status, output, edits, interrupted }) => [type, status, ...(output === undefined ? [] : [output]), ...(edits === undefined ? [] : [(edits as unknown[]).length]), ...(interrupted === undefined ? [] : ["interrupted"])]);

test("a command and an edit said once, already over, and one that failed", async () => {
  const text = (t: string) => ({ type: "content", content: { type: "text", text: t } });
  const o = (odd = await oddWorld(turn([
    { sessionUpdate: "tool_call", toolCallId: "a", title: "ls", kind: "execute", status: "completed", content: [text("notes.txt")] },
    { sessionUpdate: "tool_call", toolCallId: "b", title: "Edit notes.txt", kind: "edit", status: "completed", content: [{ type: "diff", path: "notes.txt", oldText: "a\n", newText: "a\nb\n" }] },
    { sessionUpdate: "tool_call", toolCallId: "c", title: "cat nothing", kind: "execute", status: "failed", content: [text("no such file")] },
  ])));
  await o.send("one");
  await o.ended(1);
  expect(calls(o)).toEqual([
    ["agent_tool_call", "completed"], ["agent_tool_call_update", "completed", "notes.txt"],
    ["agent_tool_call", "completed"], ["agent_tool_call_update", "completed", 1],
    ["agent_tool_call", "failed"], ["agent_tool_call_update", "failed", "no such file"],
  ]);
});

test("one said whole again after its end isn't begun a second time; one that begins as ever says nothing more", async () => {
  const o = (odd = await oddWorld(turn([
    { sessionUpdate: "tool_call", toolCallId: "a", title: "ls", kind: "execute", status: "in_progress" },
    { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
    { sessionUpdate: "tool_call", toolCallId: "a", title: "ls", kind: "execute", status: "completed" },
  ])));
  await o.send("one");
  await o.ended(1);
  expect(calls(o)).toEqual([["agent_tool_call", "in_progress"], ["agent_tool_call_update", "completed"]]);
});
