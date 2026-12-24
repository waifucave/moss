// A file the person sends to a bot, and one the bot made, are in the library and open on the person's other environment. Two whole engines: the bot's own
// folders, its fence and the message box as they are, against a stand-in for Anthropic.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { botPaths } from "../../src/bots/paths";
import { environment, fresh, pairUp, say, stopAll, until, type Engine } from "./whole-engines";

setDefaultTimeout(120_000);
afterEach(stopAll);

test("a file the person sends to a bot and one the bot made open on the other environment", async () => {
  const { api, net } = fresh();
  const studio = await (await environment("Studio", net, api))(), laptop = await (await environment("Laptop", net, api))();
  await pairUp(studio, laptop);
  const bot = (await studio.app.request("bot.list", {})).bots[0] as { id: string; mainSession: string };
  type Said = { type: string; files?: { path?: string; name?: string; file?: string }[] };
  const events = async () => (await studio.app.request("session.history", { id: bot.mainSession, limit: 500 })).events as Said[];
  const turns = async (n: number) => until(`turn ${n}`, async () => (await events()).filter((e) => e.type === "turn_completed").length >= n);
  const opens = async (e: Engine, id: string) => {
    await until(`${id} there`, async () => (await e.app.request("library.files", { ids: [id] })).files[0].state === "ready");
    const r = await e.app.request("library.read", { id: `k.${id}`, whole: true });
    return Buffer.from(r.dataBase64 as string, "base64").toString();
  };
  // From outside the person's home folder: it is put in the bot's own folder, as one from a phone is.
  const seeds = join(dirname(studio.userHome), "seeds.txt");
  writeFileSync(seeds, "forty tomato seeds");
  await studio.app.request("user.send", { to: { bot: bot.id }, text: "look-at-these", files: [{ path: seeds }], clientMessageId: "seeds-1" });
  await turns(1);
  const sent = (await events()).flatMap((e) => e.files ?? []).find((f) => f.path?.endsWith("seeds.txt"))!;
  expect(sent.path).toContain("attachments");
  expect([await opens(studio, sent.file!), await opens(laptop, sent.file!)]).toEqual(["forty tomato seeds", "forty tomato seeds"]);

  const report = join(botPaths(join(dirname(studio.userHome), "Studio"), bot.id).scratch, "report.txt");
  mkdirSync(dirname(report), { recursive: true });
  writeFileSync(report, "they will grow");
  api.answer("show-me-the-report", { call: "send_file", input: { files: [report] } }, { say: "done" });
  await say(studio, bot.mainSession, "show-me-the-report");
  await turns(2);
  const shown = (await events()).flatMap((e) => e.files ?? []).find((f) => f.name === "report.txt");
  expect(shown?.file).toMatch(/^file_[0-9a-f]{32}$/);
  expect(await opens(laptop, shown!.file!)).toBe("they will grow");
});
