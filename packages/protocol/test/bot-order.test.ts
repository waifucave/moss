import { describe, expect, test } from "bun:test";
import { arrangeBots, pinBot, placeBot, type OrderOfBots, type OrderedBot } from "../src/bot-order";
import { BotOrder } from "../src/bots";
import cases from "./bot-order-cases.json";

const bots = cases.bots as OrderedBot[];
const ids = (list: readonly OrderedBot[]) => list.map((b) => b.id);

describe("the person's order of their bots", () => {
  for (const c of cases.arrange) test(c.what, () => {
    const got = arrangeBots(bots, c.order as OrderOfBots);
    expect([ids(got.pinned), ids(got.others)]).toEqual([c.pinned, c.others]);
  });
  for (const c of cases.place) test(c.what, () => { expect(placeBot(bots, c.order as OrderOfBots, c.id, c.to)).toEqual(c.after); });
  for (const c of cases.pin) test(c.what, () => { expect(pinBot(bots, c.order as OrderOfBots, c.id, c.pinned)).toEqual(c.after); });
  test("what is made is what the protocol takes", () => {
    for (const c of [...cases.place, ...cases.pin]) expect(BotOrder.safeParse(c.after).success).toBe(true);
  });
});
