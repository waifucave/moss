// MOSS's own tools in a bot's calls: what each does is known to the approval check (`CORE_TOOL_RULES`), so none of them is judged as a tool nobody
// knows. Two whole engines, against a stand-in for Anthropic that keeps what it was asked.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { CORE_TOOL_RULES } from "../../src/approvals/bot-check";
import type { BotSessionContext } from "../../src/bots/service";
import { BOT_BUILTIN_TOOLS } from "../../src/runtime-sdk/turn-loop/driver";
import { RUN_TOOL_NAME } from "../../src/tree/run-tool-call";
import { environment, fresh, pairUp, say, stopAll, until, type Asked } from "./whole-engines";

setDefaultTimeout(120_000);
afterEach(stopAll);

async function pair() {
  const { api, net } = fresh();
  const studio = await (await environment("Studio", net, api))(), laptop = await (await environment("Laptop", net, api))();
  await pairUp(studio, laptop);
  const main = (await studio.app.request("bot.list", {})).bots[0] as { id: string; mainSession: string };
  /** The cards raised since, on either. */
  const cards: string[] = [];
  for (const e of [studio, laptop]) e.daemon.mossParts.broker()!.watch((ev) => { if (ev.type === "requested") cards.push(JSON.stringify(ev.card.fields)); });
  const turns = async () => ((await studio.app.request("session.history", { id: main.mainSession, limit: 500 })).events as { type: string }[]).filter((x) => x.type === "turn_completed").length;
  /** One message and its turn, up to its end or a card it waits for. */
  const turn = async (text: string) => {
    const before = await turns(), had = cards.length;
    await say(studio, main.mainSession, text);
    await until(`the turn of ${text}`, async () => cards.length > had || await turns() > before);
  };
  /** What the safety reviewer was asked. */
  const reviews = () => api.asked.filter((a) => a.body.tools === undefined && a.text.includes('\\"verdict\\"')).map((a) => a.text);
  return { api, studio, laptop, bot: main, cards, reviews, turn };
}

/** The tools of a request, loaded or to be found, by the names the model has. */
function offered(a: Asked): string[] {
  const later = [...a.text.matchAll(/deferred tools are now available via Glossary:\\n(.*?)\\n<\/system-reminder>/g)].flatMap((m) => m[1]!.split("\\n"));
  return [...new Set([...(a.body.tools ?? []).map((t) => t.name), ...later])].sort();
}

describe("a bot's calls of MOSS's own tools", () => {
  /** The bot, at this level, lists the environments and carries a file from Studio to Laptop. */
  async function carries(level: Level) {
    const w = await pair();
    w.api.verdict = "safe";
    await w.laptop.daemon.mossParts.node()!.registry.setLevel("Laptop", "automatic", { via: "terminal" });
    await w.studio.daemon.mossParts.node()!.registry.setLevel("Studio", level, { via: "terminal" });
    writeFileSync(join(w.studio.userHome, "work", "plants.txt"), "forty tomato plants");
    w.api.answer("carry-it-over", { call: "list_environments", input: {} }, { call: "transfer_files", input: { from: "home/Studio/work/plants.txt", to: "home/Laptop/work/plants.txt" } }, { say: "done" });
    await w.turn("carry-it-over");
    const there = join(w.laptop.userHome, "work", "plants.txt");
    const reviews = w.reviews();
    return {
      cards: w.cards, ofTheTools: reviews.filter((r) => /list_environments|transfer_files|TOOL NAME/.test(r)), ofTheFile: reviews.filter((r) => r.includes("WRITE TARGET")).length,
      // The other environment's reviewer was told what the person asked for.
      told: reviews.filter((r) => /WHAT WAS ASKED:[^}]*own last message[^}]*carry-it-over/.test(r)).length,
      there: existsSync(there) ? readFileSync(there, "utf8") : JSON.stringify(w.api.asked.filter((a) => a.text.includes("carry-it-over") && a.body.tools !== undefined).at(-1)!.body.messages.at(-1)).slice(0, 900),
    };
  }

  test("at automatic, listing the environments and copying a file to another asks nobody: no review, no card", async () => {
    expect(await carries("automatic")).toEqual({ cards: [], ofTheTools: [], ofTheFile: 0, told: 0, there: "forty tomato plants" });
  });

  test("at ask for risky actions neither tool is asked about; the file is judged once, where it lands", async () => {
    expect(await carries("ask-risky")).toEqual({ cards: [], ofTheTools: [], ofTheFile: 1, told: 1, there: "forty tomato plants" });
  });

  test("every tool of MOSS's own that a bot is offered is one the approval check knows, with what it does", async () => {
    const w = await pair();
    await w.turn("hello-there");
    const first = w.api.asked.find((a) => a.text.includes("hello-there") && a.body.tools !== undefined)!;
    // (`run_tool` is judged as the tool it runs. A plugin's or a connector's tool goes by its server's name.)
    const own = offered(first).filter((name) => !BOT_BUILTIN_TOOLS.includes(name) && name !== RUN_TOOL_NAME && !name.startsWith("mcp__"));
    expect(own).toEqual(expect.arrayContaining(["ListAgents", "MakeBot", "SendMessage", "SettingsGet", "list_environments", "transfer_files"]));
    const known = w.studio.daemon.mossParts.ownTools({ botId: w.bot.id, sessionId: w.bot.mainSession, kind: "bot", computer: "Studio" } as unknown as BotSessionContext);
    expect(own).not.toContain("RequestAccess");
    expect({ notInTheList: own.filter((name) => !known.includes(name)), withoutARule: own.filter((name) => !CORE_TOOL_RULES.has(name)) }).toEqual({ notInTheList: [], withoutARule: [] });
  });
});
