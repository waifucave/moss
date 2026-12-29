// A file the person sends to a bot, and one the bot made, are in the library and open on the person's other environment. Two whole engines: the bot's own
// folders, its fence and the message box as they are, against a stand-in for Anthropic.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  const folder = botPaths(join(dirname(studio.userHome), "Studio"), bot.id).scratch;
  // Where a file from a phone, or one dropped on the window, is put for the bot.
  const seeds = join(folder, "attachments", "phone-1", "seeds.txt");
  mkdirSync(dirname(seeds), { recursive: true });
  writeFileSync(seeds, "forty tomato seeds");
  await studio.app.request("session.send", { id: bot.mainSession, message: { text: "look-at-these [File #1]", files: [{ n: 1, path: `home/Studio/.moss/scratch/${bot.id}/attachments/phone-1/seeds.txt` }], clientMessageId: "seeds-1" } });
  await turns(1);
  const sent = (await events()).flatMap((e) => e.files ?? []).find((f) => f.path?.endsWith("seeds.txt"))!;
  expect([await opens(studio, sent.file!), await opens(laptop, sent.file!)]).toEqual(["forty tomato seeds", "forty tomato seeds"]);

  // A picture the person sent: its message says how large it is, and its small picture is had by its id on either environment.
  const photo = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 60, 0, 80, 1, 1, 0x11, 0, 0xff, 0xd9]);
  const photos = join(folder, "attachments", "phone-1", "garden.jpg");
  writeFileSync(photos, photo);
  await studio.app.request("session.send", { id: bot.mainSession, message: { text: "look-at-this-one [Image #1]", images: [{ n: 1, path: photos }], clientMessageId: "photo-1" } });
  await turns(2);
  const pictures = (await events()).flatMap((e) => (e as { images?: { file?: string; width?: number; height?: number }[] }).images ?? []);
  expect(pictures).toMatchObject([{ width: 80, height: 60 }]);
  for (const e of [studio, laptop]) {
    await until("the photo there", async () => (await e.app.request("library.files", { ids: [pictures[0]!.file] })).files[0].state === "ready");
    expect(await e.app.request("library.preview", { id: `k.${pictures[0]!.file}` })).toEqual({ picture: photo.toString("base64") });
    expect(await e.app.request("library.preview", { id: `k.${sent.file}` })).toEqual({ text: "forty tomato seeds" });
  }

  const report = join(folder, "report.txt");
  writeFileSync(report, "they will grow");
  // (A bot has no `send_file`: its file goes with its message.)
  api.answer("upload-the-report", { call: "UploadFiles", input: { paths: [report] } });
  await say(studio, bot.mainSession, "upload-the-report");
  await turns(3);
  const uploaded = api.asked.at(-1)!.text.match(/(file_[0-9a-f]{32}) · report\.txt/)![1]!;
  api.answer("show-me-the-report", { call: "MessagePerson", input: { body: "Here it is.", attachmentIds: [uploaded] } });
  await say(studio, bot.mainSession, "show-me-the-report");
  await turns(4);
  const shown = (await events()).flatMap((e) => e.files ?? []).find((f) => f.name === "report.txt");
  expect(shown?.file).toMatch(/^file_[0-9a-f]{32}$/);
  expect(await opens(laptop, shown!.file!)).toBe("they will grow");

  // A picture its words show goes the same way.
  const bed = join(folder, "bed.png");
  copyFileSync(join(import.meta.dir, "..", "local-model", "note.png"), bed);
  api.answer("show-me-the-bed", { call: "MessagePerson", input: { body: `This is the bed.\n\n![The bed](${bed})` } });
  await say(studio, bot.mainSession, "show-me-the-bed");
  await turns(5);
  const picture = (await events()).flatMap((e) => (e.type === "assistant_message" ? e.files ?? [] : [])).find((f) => f.name === "bed.png");
  expect(await opens(laptop, picture!.file!)).toBe(readFileSync(bed).toString());
});
