import { describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import { WaitingSessions } from "../src/main/waiting";

const s = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 10, title: id, ...more });
const asks = (cards: number, questions = 0) => ({ needsYou: { cards, questions } });

describe("the sessions that wait for the person", () => {
  test("a question or a card makes a row, the longest waiting first, and its answer takes it off", () => {
    const w = new WaitingSessions();
    expect(w.list([s("a"), s("b", { ...asks(1), updatedAt: 30 }), s("c", { kind: "agent", ...asks(0, 1), updatedAt: 20 })])).toBe(true);
    expect(w.rows()).toEqual([{ id: "c", open: "c", title: "c", since: 20 }, { id: "b", open: "b", title: "b", since: 30 }]);
    // More of the same session moves nothing: one row, since it began to wait.
    expect(w.hear(s("b", { ...asks(2, 1), updatedAt: 90 }))).toBe(false);
    expect(w.hear(s("a", { updatedAt: 95, status: "prompting" }))).toBe(false);
    expect(w.hear(s("b", asks(0)))).toBe(true);
    expect(w.gone("c")).toBe(true);
    expect(w.rows()).toEqual([]);
  });

  test("a side chat's stands under its session, which goes first when it asks itself: one row; one whose session isn't here has none", () => {
    const w = new WaitingSessions();
    w.list([s("main", { title: "Oak table" }), s("side", { sideOf: "main", title: "Which wood", ...asks(0, 1) }), s("lost", { sideOf: "gone", ...asks(1) })]);
    expect(w.rows()).toEqual([{ id: "main", open: "side", title: "Oak table", since: 10, side: true }]);
    w.hear(s("main", { title: "Oak table", ...asks(1), updatedAt: 50 }));
    expect(w.rows()).toEqual([{ id: "main", open: "main", title: "Oak table", since: 50 }]);
    w.hear(s("main", { title: "Oak table" }));
    expect(w.rows().map((r) => r.open)).toEqual(["side"]);
  });

  test("whether one session waits, told once each time that turns: a side chat for itself, and one that is gone waits no more", () => {
    const told: [string, boolean][] = [];
    const w: WaitingSessions = new WaitingSessions((id) => told.push([id, w.waits(id)]));
    w.list([s("main"), s("side", { sideOf: "main", ...asks(1) })]);
    w.hear(s("side", { sideOf: "main", ...asks(1, 1) }));
    expect([w.waits("main"), w.waits("side"), w.waits("other")]).toEqual([false, true, false]);
    w.hear(s("side", { sideOf: "main" }));
    w.hear(s("main", asks(0, 1)));
    w.gone("main");
    expect(told).toEqual([["side", true], ["side", false], ["main", true], ["main", false]]);
  });

  test("a routine's run says so; an archived one and a bot's conversation are left out; a new list drops what it doesn't hold", () => {
    const w = new WaitingSessions();
    w.list([s("run", { startedBy: { kind: "routine", routine: "nightly" }, ...asks(1) }), s("away", { archived: true, ...asks(1) }), s("bot", { kind: "bot", bot: "alpha", ...asks(1) })]);
    expect(w.rows()).toEqual([{ id: "run", open: "run", title: "run", since: 10, routine: true }]);
    expect(w.list([])).toBe(true);
    expect(w.rows()).toEqual([]);
  });
});
