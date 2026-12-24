// The versions of a chat: one row for all of them, and at which message the way goes from one to the next.
import { describe, expect, test } from "bun:test";
import { chatOf, oneOfEach, sharesPlace, versionsIn } from "../src/chat-versions";
import type { SessionView } from "../src/index";

const s = (id: string, startedAt: number, version?: { from: string; at: number; files?: true }, more: Partial<SessionView> = {}): SessionView =>
  ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt, updatedAt: startedAt, chat: version === undefined ? {} : { version: { root: "a", ...version } }, ...more }) as SessionView;
// a: the first. b and c: its message at 5 written anew, twice. d: b's own message at 9. e: a's first message. x: a session of its own.
const all = [s("a", 1, undefined, { title: "Words" }), s("b", 2, { from: "a", at: 5, files: true }), s("c", 3, { from: "a", at: 5 }), s("d", 4, { from: "b", at: 9 }), s("e", 5, { from: "a", at: 0 }), s("x", 6, undefined, { title: "Other" })];

describe("a chat's versions", () => {
  test("are one row: the one shown, else one that waits, else the last spoken in; with the chat's name", () => {
    const rows = (list: SessionView[], shown?: string) => oneOfEach(list, shown).map((x) => [x.id, x.title]);
    expect(rows(all)).toEqual([["e", "Words"], ["x", "Other"]]);
    expect(rows(all, "c")).toEqual([["c", "Words"], ["x", "Other"]]);
    expect(rows(all.map((x) => (x.id === "d" ? { ...x, needsYou: { cards: 1, questions: 0 } } : x)))).toEqual([["d", "Words"], ["x", "Other"]]);
    expect([chatOf(all[3]!), chatOf(all[5]!)]).toEqual(["a", "x"]);
  });

  test("each message with versions says which is shown, those before it that the shown one shares included", () => {
    expect(versionsIn("a", all)).toEqual([{ at: 0, ids: ["a", "e"], now: 0 }, { at: 5, ids: ["a", "b", "c"], now: 0 }]);
    expect(versionsIn("d", all)).toEqual([{ at: 0, ids: ["a", "e"], now: 0 }, { at: 5, ids: ["a", "b", "c"], now: 1, files: true }, { at: 9, ids: ["b", "d"], now: 1 }]);
    expect(versionsIn("c", all)).toEqual([{ at: 0, ids: ["a", "e"], now: 0 }, { at: 5, ids: ["a", "b", "c"], now: 2 }]);
    expect(versionsIn("e", all)).toEqual([{ at: 0, ids: ["a", "e"], now: 1 }]);
    expect(versionsIn("x", all)).toEqual([]);
  });

  test("a place in one is in another when it stands before what they don't share", () => {
    expect([sharesPlace("d", { session: "a", seq: 4 }, all), sharesPlace("d", { session: "a", seq: 6 }, all), sharesPlace("d", { session: "b", seq: 8 }, all), sharesPlace("d", { session: "c", seq: 7 }, all), sharesPlace("a", { session: "a", seq: 50 }, all)]).toEqual([true, false, true, false, true]);
  });
});
