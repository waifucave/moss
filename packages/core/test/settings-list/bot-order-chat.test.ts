// "Put Alpha first", "pin Alpha": MOSS's own bot moves a bot in the person's list by the same rules as their own drag (`bot-order.ts`).
import { describe, expect, test } from "bun:test";
import { BotOrder } from "@waifucave/moss-protocol";
import { settingsTools, type SettingsTools } from "../../src/settings-list/bot-tools";

const NAMES = { alpha: "Alpha", fig: "Fig", luna: "Luna", wren: "Wren" };
const LAST = { luna: 90, wren: 70, alpha: 50 } as Record<string, number>;

function rig(start: BotOrder = { pinned: [] }, over: Partial<SettingsTools> = {}) {
  const at = { order: start }, cards: string[] = [];
  const d = {
    bot: "alpha", session: "b_alpha", home: "/none", origin: () => "user", granted: () => true, step: async () => ({}), routines: () => undefined, list: {} as never,
    request: async (r: { fields: { title: { text: string } } }) => { cards.push(r.fields.title.text); return false; },
    dispatch: async (method: string, params: { order: BotOrder }) => {
      if (method === "bot.order") return { order: at.order };
      if (method === "bot.records") return { bots: Object.entries(NAMES).map(([id, name]) => ({ id, name })) };
      if (method === "bot.summaries") return { summaries: Object.keys(NAMES).map((id) => ({ id, unread: false, ...(LAST[id] === undefined ? {} : { last: { text: "x", from: "bot", at: LAST[id] } }) })) };
      if (method === "bot.setOrder") return { order: (at.order = BotOrder.parse(params.order)) };
      throw new Error(method);
    }, ...over,
  } as unknown as SettingsTools;
  const tool = settingsTools(d).find((t) => t.name === "SettingsAction")!;
  const say = async (params: unknown, action = "bot.setOrder") => { const r = await tool.run({ action, params }); return { ...r, said: r.isError ? undefined : JSON.parse(r.text) as { pinned: { id: string; name: string }[]; others: { id: string; name: string }[]; byLastMessage?: true; undo?: { params: unknown } } }; };
  return { at, cards, say };
}

describe("the bots' order from a chat", () => {
  test("is read as the person sees it", async () => {
    const { say } = rig({ pinned: ["fig"] });
    expect((await say({}, "bot.order")).said).toEqual({ pinned: [{ id: "fig", name: "Fig" }], others: [{ id: "luna", name: "Luna" }, { id: "wren", name: "Wren" }, { id: "alpha", name: "Alpha" }], byLastMessage: true });
  });
  test("a bot goes first, last, or beside another; the others stay where they stood; undo brings back exactly what was", async () => {
    const { at, say } = rig();
    const first = await say({ id: "alpha", at: "first" });
    expect(at.order).toEqual({ pinned: [], others: ["alpha", "luna", "wren", "fig"] });
    await say({ id: "luna", after: "wren" });
    expect(at.order.others).toEqual(["alpha", "wren", "luna", "fig"]);
    await say({ id: "fig", before: "wren" });
    expect(at.order.others).toEqual(["alpha", "fig", "wren", "luna"]);
    await say({ id: "alpha", at: "last" });
    expect(at.order.others).toEqual(["fig", "wren", "luna", "alpha"]);
    await say(first.said!.undo!.params);
    expect(at.order).toEqual({ pinned: [] });
  });
  test("a bot is pinned and let go; beside a pinned one it is pinned too", async () => {
    const { at, say } = rig();
    await say({ id: "alpha", pinned: true });
    expect(at.order).toEqual({ pinned: ["alpha"] });
    await say({ id: "fig", pinned: true, at: "first" });
    expect(at.order.pinned).toEqual(["fig", "alpha"]);
    await say({ id: "wren", after: "fig" });
    expect(at.order.pinned).toEqual(["fig", "wren", "alpha"]);
    await say({ id: "fig", pinned: false });
    expect([at.order.pinned, at.order.others?.[0]]).toEqual([["wren", "alpha"], "fig"]);
  });
  test("what makes no sense changes nothing", async () => {
    const { at, say } = rig({ pinned: ["fig"] });
    for (const p of [{ id: "gone", at: "first" }, { id: "alpha", before: "gone" }, { id: "alpha", before: "alpha" }, { id: "alpha" }, { id: "alpha", at: "first", after: "wren" }, { id: "alpha", pinned: false, after: "fig" }, { order: { pinned: [7] } }]) expect((await say(p)).isError).toBe(true);
    expect(at.order).toEqual({ pinned: ["fig"] });
  });
  test("in a turn the person didn't start their card asks first; without a grant there is no change", async () => {
    const asked = rig({ pinned: [] }, { origin: () => "routine" as never });
    expect((await asked.say({ id: "alpha", pinned: true })).isError).toBe(true);
    expect((await asked.say({ id: "alpha", at: "first" })).isError).toBe(true);
    expect([asked.cards, asked.at.order]).toEqual([["Pin this bot?", "Change the order of your bots?"], { pinned: [] }]);
    const no = rig({ pinned: [] }, { granted: () => false });
    expect((await no.say({ id: "alpha", pinned: true })).isError).toBe(true);
    expect(no.at.order).toEqual({ pinned: [] });
  });
});

test("a bot's picture is for the eye: what MOSS's own bot reads of the bots has none", async () => {
  const bot = { id: "fig", name: "Fig", portrait: `data:image/webp;base64,${"A".repeat(16_000)}` };
  const { say } = rig(undefined, { dispatch: async () => ({ bots: [bot], bot }) } as never);
  for (const [params, action] of [[{}, "bot.records"], [{ id: "fig", patch: { name: "Fig" } }, "bot.edit"]] as const) {
    const r = await say(params, action);
    expect([action, r.isError, r.text.includes("Fig"), r.text.includes("base64")]).toEqual([action, false, true, false]);
  }
});
