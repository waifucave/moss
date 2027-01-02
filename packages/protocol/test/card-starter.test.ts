// Who started what a card asks about: a session in its work, or the person. It decides only where the card shows.
import { expect, test } from "bun:test";
import { CARD_KINDS, notifierTells, personsCard, TurnOrigin, type CardStart } from "../src";

const S = { session: "s_1" }, B = { session: "b_luna", bot: "luna" };

test("what a session asks in its work is its own, whoever started the turn", () => {
  const asks: CardStart[] = [
    { kind: "tool", origin: "user", ...S }, { kind: "tool", origin: "bot", ...B }, { kind: "tool", origin: "routine", ...B }, { kind: "tool", origin: "user" },
    { kind: "agent-permission", origin: "user", ...S }, { kind: "person-browser", origin: "user", ...S }, { kind: "elicitation", origin: "user", ...S }, { kind: "confirm", origin: "user", ...B },
    // About MOSS, in a turn the person didn't start.
    { kind: "change", origin: "bot", ...B }, { kind: "change", origin: "routine" }, { kind: "change", origin: "agent", ...S }, { kind: "plugin-ok", origin: "bot", ...B }, { kind: "change", origin: "peer", ...S },
  ];
  expect(asks.filter((c) => personsCard(c))).toEqual([]);
});

test("a plugin, a setting, a device, an account, a sign-in, a deletion is the person's: from an app, a terminal, a phone, or their own message to a bot", () => {
  const theirs: CardStart[] = [
    { kind: "plugin-ok", origin: "user" }, { kind: "change", origin: "user" }, { kind: "change", origin: "user", ...B }, { kind: "change", origin: "user", ...S },
    { kind: "confirm", origin: "user" }, { kind: "elicitation", origin: "user" }, { kind: "change", origin: "plugin" }, { kind: "change" },
  ];
  expect(theirs.filter((c) => !personsCard(c))).toEqual([]);
});

test("what somebody else wanted, in a turn no message of the person's began, is that session's asking, though the card waits as the person's own", () => {
  const wantedByOther = { origin: "user", wantedByOther: true } as const;
  const asks: CardStart[] = [{ kind: "plugin-ok", ...wantedByOther }, { kind: "plugin-ok", ...wantedByOther, ...B }, { kind: "change", ...wantedByOther }, { kind: "change", ...wantedByOther, ...S }];
  expect(asks.filter((c) => personsCard(c))).toEqual([]);
  // The same cards when their message began it.
  expect(asks.filter((c) => !personsCard({ ...c, wantedByOther: undefined }))).toEqual([]);
});

test("a card in a bot's own conversation has the notifier's one notification, and what a coding session or an agent asks the engine's; any other has the app's", () => {
  expect(notifierTells({ kind: "change", origin: "user", ...B })).toBe(true);
  expect(notifierTells({ kind: "tool", origin: "user", ...S })).toBe(true);
  expect(notifierTells({ kind: "agent-permission", origin: "bot", session: "a_1", bot: "luna" })).toBe(true);
  // A routine's run in a side thread, and what no session asks: the engine's notices say nothing of them.
  for (const c of [{ kind: "tool", origin: "routine", session: "t_1", bot: "luna" }, { kind: "tool", origin: "routine" }, { kind: "change", origin: "routine" }]) expect([c, notifierTells(c)]).toEqual([c, false]);
  for (const c of [{ kind: "plugin-ok", origin: "user" }, { kind: "change", origin: "user", ...S }, { kind: "change", origin: "user", bot: "luna" }]) expect([c, notifierTells(c)]).toEqual([c, false]);
});

test("a card of a kind or an origin that isn't known here is the person's", () => {
  expect(personsCard({ kind: "something-new", origin: "bot", ...B })).toBe(true);
  expect(personsCard({ kind: "change", origin: "something-new", ...S })).toBe(true);
  // Every kind there is today has an answer for a bot's own turn: its own.
  for (const kind of CARD_KINDS) expect([kind, personsCard({ kind, origin: "bot", ...B })]).toEqual([kind, false]);
  expect([...TurnOrigin.options].sort()).toEqual(["agent", "bot", "peer", "plugin", "routine", "task-notification", "user"]);
});
