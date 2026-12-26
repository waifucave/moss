// The bots in the menu on MOSS's icon (src/main/icon-rows.ts), and the flags its lines start MOSS with.
import { describe, expect, test } from "bun:test";
import { newsFirst } from "@waifucave/moss-app-release/icon-menu";
import { botIconRows } from "../src/main/icon-rows";
import { parseLaunchArgs } from "../src/main/identity";
import type { BotRow, MossView } from "../src/shared/view";

const bot = (id: string, more: Partial<BotRow> = {}): BotRow => ({ id, name: id.toUpperCase(), mood: "idle", unread: false, ...more });
const view = (bots: BotRow[], more: Partial<MossView> = {}): MossView => ({ connection: { kind: "connected" }, pieces: { bots: "ready" }, bots, cards: [], ...more } as MossView);

describe("the bots in the icon's menu", () => {
  test("who needs the person first, then who wrote, then the rest in the person's order", () => {
    const rows = botIconRows(view([bot("a"), bot("b", { unread: true }), bot("c", { mood: "asking" }), bot("d"), bot("e", { unread: true })], { cards: [{ id: "k", bot: "e", kind: "tool" }] as MossView["cards"] }))!;
    expect(newsFirst(rows)).toEqual([
      { id: "c", title: "C", news: "needs you" }, { id: "e", title: "E", news: "needs you" }, { id: "b", title: "B", news: "new" },
      { id: "a", title: "A" }, { id: "d", title: "D" },
    ]);
  });

  test("while the bots are still read the menu is left as it is", () => {
    expect(botIconRows(view([], { pieces: { bots: "waiting" } as MossView["pieces"] }))).toBeUndefined();
    expect(botIconRows(view([bot("a")], { botsLoading: true }))).toBeUndefined();
    expect(botIconRows(view([]))).toEqual([]);
  });
});

test("a line of the menu starts MOSS at a bot or at a new one; anything else opens the window as ever", () => {
  expect(parseLaunchArgs(["MOSS.exe", "--open-bot=pack/luna"]).ask).toEqual({ open: "pack/luna" });
  expect(parseLaunchArgs(["moss-app", "--no-sandbox", "--new-bot"]).ask).toEqual({ create: true });
  expect(parseLaunchArgs(["moss-app"]).ask).toBeUndefined();
  expect(parseLaunchArgs(["moss-app", "--open-bot=a b"]).ask).toBeUndefined();
});
