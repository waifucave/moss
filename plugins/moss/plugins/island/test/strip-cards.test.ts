// The island's strip from the pending cards' metas (its host maps them; the island draws them).
import { describe, expect, test } from "bun:test";
import { sealedButtons } from "../src/model/cards";
import { islandCards, type CardMeta } from "../src/model/strip-cards";

describe("the island's strip", () => {
  test("reads the pending cards' metas: elicitation draws as a link, the rest as approvals", () => {
    expect(islandCards([])).toEqual([]);
    const meta: CardMeta = {
      id: "card_1", kind: "tool", computer: "Laptop", issuedAt: 7, 
      options: [{ id: "allow_once", kind: "approve" }, { id: "deny", kind: "deny" }],
    };
    expect(islandCards([meta])).toEqual([{
      id: "card_1", kind: "approval", tool: true, computer: "Laptop", issuedAt: 7,
      options: [{ id: "allow_once", kind: "approve" }, { id: "deny", kind: "deny" }],
    }]);
    expect(islandCards([{ ...meta, away: "Laptop" }])[0]).toMatchObject({ away: "Laptop" });
    // A coding agent's card has a tool card's shape and draws the same way: the app's line and preview.
    expect(islandCards([{ ...meta, id: "card_3", kind: "agent-permission" }])[0]).toMatchObject({ kind: "approval", tool: true });
    // Its session goes along, where this environment has one; no other card has a session to open.
    expect(islandCards([{ ...meta, id: "card_3", kind: "agent-permission", session: "agent_1" }])[0]).toMatchObject({ session: "agent_1" });
    for (const other of [{ ...meta, kind: "agent-permission" }, { ...meta, session: "s_1" }]) expect(islandCards([other])[0]).not.toHaveProperty("session");
    // A plugin's OK and a change (a bot's, in its own turn) are not a tool call.
    expect(islandCards([{ ...meta, id: "card_4", kind: "plugin-ok", origin: "bot" }])[0]).not.toHaveProperty("tool");
    // A link request draws as a link; no computer and no options fall back to the island's own defaults.
    const link: CardMeta = { ...meta, id: "card_2", kind: "elicitation", origin: "agent", computer: null, options: [] };
    expect(islandCards([link])).toEqual([
      { id: "card_2", kind: "link", issuedAt: 7 },
    ]);
  });

  test("the no-internet card is drawn with its title, and answered in words, Wait first; met by the person's own message it is the app's", () => {
    const [card] = islandCards([{ id: "card_9", kind: "change", origin: "user", wantedByOther: true, subject: "local-model", session: "b_luna", bot: "luna", computer: null, issuedAt: 1, options: [{ id: "allow", kind: "approve" }, { id: "wait", kind: "deny" }] }]);
    expect(card).toMatchObject({ kind: "approval", titled: true });
    expect(sealedButtons(card!)).toEqual([{ approve: false, option: "wait", look: "label" }, { approve: true, option: "allow", look: "label" }]);
    expect(islandCards([{ id: "card_9", kind: "change", origin: "user", subject: "local-model", session: "b_luna", bot: "luna", computer: null, issuedAt: 1, options: [] }])).toEqual([]);
  });

  test("what the person started (a device, a plugin, a setting) is never on the island; an agent's or a routine's request still is", () => {
    const meta: CardMeta = { id: "card_5", kind: "change", origin: "user", subject: "device-add", computer: null, issuedAt: 1, options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }] };
    expect(islandCards([meta])).toEqual([]);
    expect(islandCards([{ ...meta, subject: "plugin-load" }, { ...meta, kind: "plugin-ok" }, { ...meta, subject: "computer-level", bot: "luna" }])).toEqual([]);
    expect(islandCards([{ ...meta, id: "card_6", origin: "routine" }]).map((c) => c.id)).toEqual(["card_6"]);
    expect(islandCards([{ ...meta, id: "card_7", kind: "tool", origin: "bot" }]).map((c) => c.id)).toEqual(["card_7"]);
    expect(islandCards([meta, { ...meta, id: "card_8", origin: "agent" }]).map((c) => c.id)).toEqual(["card_8"]);
  });
});

test("a card about an app keeps what it is and which answers sit behind More options", () => {
  const meta = { id: "card_app", kind: "tool", computer: "Studio", issuedAt: 5, access: "app" as const, options: [{ id: "always", kind: "approve" as const }, { id: "refuse", kind: "deny" as const, more: true as const }] };
  expect(islandCards([meta])[0]).toMatchObject({ kind: "approval", tool: true, access: "app", options: [{ id: "always", kind: "approve" }, { id: "refuse", kind: "deny", more: true }] });
});
