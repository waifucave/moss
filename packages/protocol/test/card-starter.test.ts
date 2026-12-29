// Who started what a card asks about: a session in its work, or the person. It decides only where the card shows.
import { expect, test } from "bun:test";
import { CARD_KINDS, personsCard, TurnOrigin, type CardStart } from "../src";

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

test("a card of a kind or an origin that isn't known here is the person's: it can't open over another app", () => {
  expect(personsCard({ kind: "something-new", origin: "bot", ...B })).toBe(true);
  expect(personsCard({ kind: "change", origin: "something-new", ...S })).toBe(true);
  // Every kind there is today has an answer for a bot's own turn: its own.
  for (const kind of CARD_KINDS) expect([kind, personsCard({ kind, origin: "bot", ...B })]).toEqual([kind, false]);
  expect([...TurnOrigin.options].sort()).toEqual(["agent", "bot", "peer", "plugin", "routine", "task-notification", "user"]);
});
