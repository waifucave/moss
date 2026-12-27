// The sessions in the menu on MOSS Code's icon (src/main/icon-sessions.ts), and the flags its lines start the app with.
import { describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import { IconSessions } from "../src/main/icon-sessions";
import { parseLaunchArgs } from "../src/main/identity";
import { WaitingSessions } from "../src/main/waiting";

const s = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 10, title: id, ...more });
const asks = { needsYou: { cards: 1, questions: 0 } };

function both(views: SessionView[]) {
  const waiting = new WaitingSessions(), sessions = new IconSessions();
  waiting.list(views); sessions.list(views);
  return { rows: () => sessions.rows(waiting.rows()), hear: (v: SessionView) => { waiting.hear(v); sessions.hear(v); }, gone: (id: string) => { waiting.gone(id); sessions.gone(id); } };
}

describe("the sessions in the icon's menu", () => {
  test("those that wait for the person first, then the last ones", () => {
    const m = both([s("old", { updatedAt: 1 }), s("new", { updatedAt: 9 }), s("asks", { updatedAt: 5, ...asks })]);
    expect(m.rows()).toEqual([{ id: "asks", title: "asks", news: "needs you" }, { id: "new", title: "new" }, { id: "old", title: "old" }]);
    m.hear(s("asks", { updatedAt: 6 }));
    expect(m.rows().map((r) => [r.id, r.news])).toEqual([["new", undefined], ["asks", undefined], ["old", undefined]]);
    m.gone("new");
    expect(m.rows().map((r) => r.id)).toEqual(["asks", "old"]);
  });

  test("two that work at once keep their places while they work", () => {
    const m = both([s("a", { status: "prompting", updatedAt: 20 }), s("b", { status: "prompting", updatedAt: 10 })]);
    m.hear(s("b", { status: "prompting", updatedAt: 30 }));
    expect(m.rows().map((r) => r.id)).toEqual(["a", "b"]);
    m.hear(s("b", { status: "idle", updatedAt: 40 }));
    m.hear(s("a", { status: "idle", updatedAt: 41 }));
    expect(m.rows().map((r) => r.id)).toEqual(["a", "b"]);
    m.hear(s("b", { status: "prompting", updatedAt: 50 }));
    expect(m.rows().map((r) => r.id)).toEqual(["b", "a"]);
  });

  test("a side chat that asks stands under its session's title and is what opens; archived ones and a bot's tasks are left out", () => {
    const m = both([s("main", { title: "Oak table" }), s("side", { sideOf: "main", ...asks }), s("put-away", { archived: true }), s("task", { kind: "agent" }), s("bots", { bot: "luna" })]);
    expect(m.rows()).toEqual([{ id: "side", title: "Oak table", news: "needs you" }]);
  });

  test("only the menu's own words change language", () => {
    const sessions = new IconSessions();
    sessions.list([s("a", { title: undefined }), s("b", { title: "New session" })]);
    expect(sessions.rows([], () => "新しいセッション")).toEqual([{ id: "a", title: "新しいセッション" }, { id: "b", title: "New session" }]);
  });

  test("one with no title yet says New session", () => {
    expect(both([s("a", { title: undefined })]).rows()).toEqual([{ id: "a", title: "New session" }]);
  });
});

test("a line of the menu starts MOSS Code at a session or at a new one; anything else opens the window as ever", () => {
  expect(parseLaunchArgs(["MOSS Code.exe", "--open-session=c-1"]).ask).toEqual({ open: "c-1" });
  expect(parseLaunchArgs(["moss-code", "--no-sandbox", "--new-session"]).ask).toEqual({ create: true });
  expect(parseLaunchArgs(["moss-code"]).ask).toBeUndefined();
});
