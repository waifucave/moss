// What stands under the person's own message in a chat: ask it again, and go back to before it.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { askedOf, wordsAnew } from "../client/messages/asked";
import type { ConversationItem } from "../client/types";
import { BOT, DEVICE, FORMAT, NOW } from "../gallery/fixtures";

afterEach(cleanup);
const user = (seq: number, text: string, more: object = {}) => ({ id: `u${seq}`, kind: "user", at: seq, seq, text, ...more }) as unknown as ConversationItem;
const bot = (seq: number, text: string) => ({ id: `b${seq}`, kind: "bot", at: seq, seq, text }) as unknown as ConversationItem;
const failed = { id: "n", kind: "note", at: 9, tone: "error", text: "It failed", retry: true } as unknown as ConversationItem;

describe("a message of a chat, asked again or written anew", () => {
  const talk = [user(1, "First"), bot(2, "One"), user(3, "Second"), bot(4, "Two")];

  test("the last one can be asked again while the agent rests; each is gone back to from the answer before it, the first from nothing", () => {
    expect(askedOf(talk, false, false)).toEqual({ before: { 1: null, 3: 2 }, again: { seq: 3, failed: false } });
    expect(askedOf(talk, true, false).again).toBeUndefined();
    expect(askedOf([...talk.slice(0, 3), failed], false, false).again).toEqual({ seq: 3, failed: true });
    // Where the chat goes on above what is read, nobody knows what stood before the first one shown.
    expect(askedOf(talk, false, true).before).toEqual({ 3: 2 });
  });

  test("a file or picture in the words stands there by its name", () => {
    const attachments = [{ n: 1, kind: "file" as const, name: "trip.csv", path: "x" }];
    expect(wordsAnew({ text: "What did we spend? [File #1]", attachments })).toBe("What did we spend? trip.csv");
  });

  test("the signs say what they do and do it; without them the row is as it was", async () => {
    const again: unknown[] = [], edits: unknown[] = [];
    const view = (more: object) => <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} session="c1" items={talk} loaded {...more} />;
    const r = render(view({ onAgain: async (...a: unknown[]) => { again.push(a); throw new Error("The agent is working."); }, onEditMessage: (at: unknown) => edits.push(at) }));
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(again).toEqual([["Second", false]]);
    expect(screen.getByText("The agent is working.")).toBeTruthy();
    for (const b of screen.getAllByRole("button", { name: "Edit in a new chat" })) fireEvent.click(b);
    expect(edits).toEqual([{ text: "First" }, { text: "Second", after: 2 }]);
    r.rerender(view({}));
    expect(screen.queryByRole("button", { name: "Edit in a new chat" })).toBeNull();
  });
});
