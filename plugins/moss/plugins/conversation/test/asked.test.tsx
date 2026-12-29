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

  test("while the agent rests the last one can be asked again, and the first after each answer written anew", () => {
    expect(askedOf(talk, false, false)).toEqual({ edit: [1, 3], versions: {}, again: { seq: 3, failed: false } });
    expect(askedOf(talk, true, false)).toEqual({ edit: [], versions: {} });
    expect(askedOf([...talk.slice(0, 3), failed], false, false).again).toEqual({ seq: 3, failed: true });
    expect(askedOf([...talk.slice(0, 3), user(5, "And this")], false, false).edit).toEqual([1, 3]);
    // Where the chat goes on above what is read, nobody knows what stood before the first one shown.
    expect(askedOf(talk, false, true).edit).toEqual([3]);
  });

  test("the message with versions is the person's first at their place, once what stands before it is read", () => {
    const v = { at: 3, ids: ["a", "b"], now: 1 };
    expect(askedOf(talk, true, false, [v]).versions).toEqual({ 3: v });
    expect(askedOf(talk, false, true, [v]).versions).toEqual({ 3: v });
    expect(askedOf(talk.slice(2), false, true, [v]).versions).toEqual({});
  });

  test("a file or picture in the words stands there by its name", () => {
    const attachments = [{ n: 1, kind: "file" as const, name: "trip.csv", path: "x" }];
    expect(wordsAnew({ text: "What did we spend? [File #1]", attachments })).toBe("What did we spend? trip.csv");
  });

  const view = (more: object, items = talk) => <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} session="c1" items={items} loaded {...more} />;

  test("try again says why it couldn't; without its handlers the row is as it was", async () => {
    const again: unknown[] = [];
    const r = render(view({ onAgain: async (...a: unknown[]) => { again.push(a); throw new Error("The agent is working."); }, onEditMessage: async () => undefined }));
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(again).toEqual([["Second", false]]);
    expect(screen.getByText("The agent is working.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
    r.rerender(view({}));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  test("a message is written anew in its place: Cancel and Escape leave it, Enter and Send send it, and what was refused stays with why", async () => {
    const edits: unknown[] = [];
    let refuse = true;
    render(view({ onEditMessage: async (at: unknown) => { edits.push(at); if (refuse) throw new Error("Write the message anew once the chat has finished its answer."); } }));
    const open = () => { fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]!); return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit" }); };
    expect(open().value).toBe("Second");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(open(), { key: "Escape" });
    expect([screen.queryByRole("textbox", { name: "Edit" }), edits]).toEqual([null, []]);
    const field = open();
    fireEvent.change(field, { target: { value: "" } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    fireEvent.change(field, { target: { value: "Another second" } });
    await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
    expect([edits, field.value]).toEqual([[{ seq: 3, text: "Another second" }], "Another second"]);
    expect(screen.getByText("Write the message anew once the chat has finished its answer.")).toBeTruthy();
    refuse = false;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); });
    expect([edits.length, screen.queryByRole("textbox", { name: "Edit" })]).toEqual([2, null]);
  });

  test("a turn started in another window pauses sending an edit without losing the new words", async () => {
    const sent: unknown[] = [];
    const edit = { onEditMessage: async (at: unknown) => { sent.push(at); } };
    const r = render(view(edit));
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]!);
    const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit" });
    fireEvent.change(field(), { target: { value: "A careful revision" } });
    r.rerender(view({ ...edit, turn: { running: true } }, [...talk, user(5, "From there")]));
    expect(field().value).toBe("A careful revision");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(sent).toEqual([]);
    r.rerender(view(edit, [...talk, user(5, "From there"), bot(6, "Done")]));
    await act(async () => { fireEvent.keyDown(field(), { key: "Enter" }); });
    expect(sent).toEqual([{ seq: 3, text: "A careful revision" }]);
  });

  test("a message with versions says which one it is, leads to the others, and says when files stayed as they are now", () => {
    const went: unknown[] = [];
    const r = render(view({ versions: [{ at: 3, ids: ["a", "b", "c"], now: 1, files: true }], onVersion: (...a: unknown[]) => went.push(a) }));
    expect(screen.getByText("2 / 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Version before" }));
    fireEvent.click(screen.getByRole("button", { name: "Version after" }));
    expect(went).toEqual([["a", 3], ["c", 3]]);
    expect(screen.getByText(/^The files in this chat are as they are now/)).toBeTruthy();
    r.rerender(view({ versions: [{ at: 3, ids: ["a", "b"], now: 0 }], onVersion: () => undefined }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Version before" }).disabled).toBe(true);
    expect(screen.queryByText(/^The files in this chat/)).toBeNull();
  });
});
