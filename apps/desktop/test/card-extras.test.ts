import { describe, expect, test } from "bun:test";
import { CardKeys, CardNotes, isCardKey, KEY_MS, nextLevel, stepOf } from "../src/main/card-extras";

const key = (more: Partial<Parameters<typeof isCardKey>[0]> = {}) => ({ key: "Enter", meta: false, control: false, alt: false, shift: false, ...more });

describe("the key that allows a card", () => {
  test("is Command with Return on a Mac and Ctrl with Return elsewhere, with nothing else held and not a repeat", () => {
    expect(isCardKey(key({ meta: true }), true)).toBe(true);
    expect(isCardKey(key({ control: true }), false)).toBe(true);
    for (const other of [key(), key({ meta: true, shift: true }), key({ meta: true, alt: true }), key({ meta: true, isAutoRepeat: true }), { ...key({ meta: true }), key: "a" }]) expect(isCardKey(other, true)).toBe(false);
    expect(isCardKey(key({ control: true }), true)).toBe(false);
  });

  test("one press seen in a frame serves one card, there and at once", () => {
    let now = 1_000;
    const keys = new CardKeys(() => now);
    expect(keys.take(1, "7:1")).toBe(false);
    keys.saw(1, "7:1");
    expect(keys.take(1, "8:1")).toBe(false);
    expect(keys.take(2, "7:1")).toBe(false);
    expect(keys.take(1, "7:1")).toBe(true);
    expect(keys.take(1, "7:1")).toBe(false);
    keys.saw(1, "7:1");
    now += KEY_MS + 1;
    expect(keys.take(1, "7:1")).toBe(false);
  });
});

test("a note is kept as it was last written, trimmed, until the card is answered; an empty one is taken back", () => {
  const notes = new CardNotes();
  notes.set("c1", "  Use the test branch \n");
  expect(notes.get("c1")).toBe("Use the test branch");
  notes.set("c1", "   ");
  expect(notes.get("c1")).toBeUndefined();
  notes.set("c1", "again");
  notes.drop("c1");
  expect(notes.get("c1")).toBeUndefined();
});

test("the next higher level by its short name with a line of what it does; none above the highest, nor out of read only", () => {
  expect([undefined, "read-only", "ask", "ask-risky", "accept-edits", "automatic"].map((l) => nextLevel(l)?.level)).toEqual([undefined, undefined, "ask-risky", "accept-edits", "automatic", undefined]);
  expect(nextLevel("ask-risky")).toEqual({ level: "accept-edits", label: "Allow and switch to Edits allowed", says: "It edits files without asking, and asks before other risky actions." });
});

test("the agent's words for a command come from its newest call of that very command", () => {
  const call = (command: string, description?: string) => ({ type: "tool_call", argsJson: JSON.stringify({ command, ...(description !== undefined ? { description } : {}) }) });
  const events = [call("ls", "Look first"), { type: "assistant_message" }, call("touch a", "Create the\n file"), { type: "tool_call", argsJson: "{cut" }];
  expect(stepOf("touch a", events)).toBe("Create the file");
  expect(stepOf("ls", events)).toBe("Look first");
  expect(stepOf("touch b", events)).toBeUndefined();
  expect(stepOf("pwd", [call("pwd")])).toBeUndefined();
});
