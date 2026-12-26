// The messages between the person and a bot (src/messages.ts): their ids, the emoji of a reaction, and what the events carry.
import { describe, expect, test } from "bun:test";
import { MessageEmoji, MessageId, MessageStamp, SESSIONS_METHODS, UserMessageInput, userMessageHashInput } from "../src/index";

describe("a bot's messages", () => {
  test("an id is a place and a mark of when", () => {
    expect(MessageId.safeParse("m412-k3f9z").success).toBe(true);
    for (const other of ["412", "m412", "m-k3f9z", "m412-K3F9Z", "m412-k3f9z "]) expect(MessageId.safeParse(other).success).toBe(false);
  });
  test("a reaction is one emoji, the joined ones too", () => {
    for (const e of ["\u{1F44D}", "\u2764\uFE0F", "\u2764", "\u{1F44D}\u{1F3FD}", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\u{1F1F5}\u{1F1F9}"]) expect(MessageEmoji.safeParse(e).success).toBe(true);
    for (const e of ["", "ok", "\u{1F44D}\u{1F44D}", "a\u{1F44D}", "1"]) expect(MessageEmoji.safeParse(e).success).toBe(false);
  });
  test("a message can name the one it answers, and what its device signs stays as it was", () => {
    const plain = { text: "yes", clientMessageId: "c1" };
    expect(UserMessageInput.parse({ ...plain, replyTo: "m7-00abc" }).replyTo).toBe("m7-00abc");
    expect(userMessageHashInput(UserMessageInput.parse({ ...plain, replyTo: "m7-00abc" }))).toBe(userMessageHashInput(plain));
  });
  test("a reply can name the bubble it answers, which isn't in what its device signs", () => {
    const plain = { text: "yes", clientMessageId: "c1" }, to = { ...plain, replyTo: "m7-00abc", replyOn: { piece: "3", words: "Can you sign in there today?" } };
    expect(UserMessageInput.parse(to).replyOn).toEqual(to.replyOn);
    expect(userMessageHashInput(UserMessageInput.parse(to))).toBe(userMessageHashInput(plain));
    const stamp = { message: "m9-00abd", replyTo: { message: "m7-00abc", thread: "m7-00abc", on: { piece: "f1", words: "plan.pdf" } } };
    expect(MessageStamp.parse(stamp)).toEqual(stamp);
    expect(MessageStamp.safeParse({ replyTo: { message: "m7-00abc", thread: "m7-00abc", on: { piece: "the last one" } } }).success).toBe(false);
  });
  test("a reaction is taken back with null, and a stamp of nothing is fine", () => {
    expect(SESSIONS_METHODS.sessionReact.params.safeParse({ id: "b_alpha", message: "m7-00abc", emoji: null }).success).toBe(true);
    expect(MessageStamp.safeParse({}).success).toBe(true);
  });
});
