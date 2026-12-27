// What a routine's run wanted to send the person and couldn't (`wantedToSay`): read out of its calls, by the names a message's fields have and had.
import { expect, test } from "bun:test";
import { wantedToSay } from "../ending";

const call = (name: string, input: unknown) => ({ type: "driver", event: { type: "tool_call", name, argsJson: typeof input === "string" ? input : JSON.stringify(input) } });

test("what a run wanted to send is kept, by the field's name and by the one from before, in the order it was tried", () => {
  expect(wantedToSay([
    call("MessagePerson", { body: " The parcel is there. ", attachmentIds: [] }),
    call("Bash", { command: "ls", text: "not a message" }),
    call("mcp__moss_core__MessagePerson", { text: "It came at nine.", files: ["/a.txt"], ends_turn: true }),
    { type: "input", input: { from: "routine", text: "check the parcel" } } as never,
  ])).toBe("The parcel is there.\n\nIt came at nine.");
});

test("a call without words, or one cut short in the record, says nothing", () => {
  expect(wantedToSay([call("MessagePerson", { attachmentIds: ["x"] }), call("MessagePerson", { body: "  " }), call("MessagePerson", "{\"body\":\"cut o"), call("MessagePerson", "null")])).toBe("");
});
