// The island's copy of the rule that says who started what a card asks about, held to the protocol's own over every kind, origin and asker.
import { expect, test } from "bun:test";
import { personsCard as protocols } from "@waifucave/moss-plugin-sdk/card-starter";
import { islandCards, personsCard } from "../src/model/strip-cards";

const KINDS = ["tool", "agent-permission", "plugin-ok", "change", "confirm", "elicitation", "person-browser", "something-new"];
const ORIGINS = [undefined, "user", "bot", "routine", "task-notification", "agent", "plugin", "peer", "something-new"];
const WHO = [{}, { session: "s_1" }, { bot: "luna" }, { session: "b_luna", bot: "luna" }];

test("the same answer as the protocol's, and only a session's own asking is on the island", () => {
  for (const kind of KINDS) for (const origin of ORIGINS) for (const who of WHO) for (const wantedByOther of [{}, { wantedByOther: true as const }]) {
    const card = { kind, ...(origin === undefined ? {} : { origin }), ...who, ...wantedByOther };
    expect([card, personsCard(card)]).toEqual([card, protocols(card)]);
    expect(islandCards([{ ...card, id: "card_1", computer: null, issuedAt: 1, options: [] }]).length).toBe(protocols(card) ? 0 : 1);
  }
});
