// A bot's messages from the environment that doesn't run it: the person answers one, reacts, takes the reaction back and reads the thread, as beside the bot.
import { afterEach, expect, test } from "bun:test";
import { environment, fresh, pairUp, say, stopAll, until, type Engine } from "./whole-engines";

afterEach(stopAll);
const events = async (e: Engine, id: string): Promise<Record<string, any>[]> => (await e.app.request("session.history", { id, limit: 500 })).events;

test("a reply, a reaction, one taken back and the thread, from the other environment", async () => {
  const { api, net } = fresh();
  const studio = await (await environment("Studio", net, api))(), laptop = await (await environment("Laptop", net, api))();
  await pairUp(studio, laptop);
  const bot = (await studio.app.request("bot.list", {})).bots[0].mainSession as string;
  // Which of the two runs the bots now, and the other one.
  let near!: Engine, far!: Engine;
  await until("one environment running the bots for both", async () => {
    const [a, b] = [studio, laptop].map((e) => e.daemon.mossParts.bots()?.host.runsNowHere(bot) === true);
    [near, far] = a ? [studio, laptop] : [laptop, studio];
    return a !== b && (await far.app.request("bot.list", {})).bots.length > 0;
  });
  api.answer("find-a-table", { call: "MessagePerson", input: { text: "Shall I book it?", ends_turn: true } });
  await until("the message taken", () => say(far, bot, "find-a-table").then(() => true, () => false));
  await until("the bot's message there", async () => (await events(far, bot)).some((e) => e.text === "Shall I book it?"));
  const ask = (await events(far, bot)).find((e) => e.text === "Shall I book it?")!.message as string;
  expect((await events(near, bot)).find((e) => e.text === "Shall I book it?")!.message).toBe(ask);

  await far.app.request("session.react", { id: bot, message: ask, emoji: "\u{1F44D}" });
  const shows = async (e: Engine) => (await events(e, bot)).find((x) => x.message === ask && x.type === "assistant_message")!.reactions?.person as string | undefined;
  for (const e of [near, far]) await until("the reaction there", async () => await shows(e) === "\u{1F44D}");
  await far.app.request("session.react", { id: bot, message: ask, emoji: null });
  for (const e of [near, far]) await until("the reaction gone", async () => await shows(e) === undefined);

  api.answer("at-eight-please", { call: "MessagePerson", input: { text: "Booked for eight.", ends_turn: true } });
  await far.app.request("session.send", { id: bot, message: { text: "at-eight-please", clientMessageId: crypto.randomUUID(), replyTo: ask, replyOn: { piece: "0", words: "Shall I book it?" } } });
  await until("the answer there", async () => (await events(far, bot)).some((e) => e.text === "Booked for eight."));
  expect((await events(far, bot)).find((e) => e.text === "at-eight-please")!.replyTo).toEqual({ message: ask, thread: ask, said: { by: "bot", text: "Shall I book it?" }, on: { piece: "0", words: "Shall I book it?" } });
  expect(api.asked.find((a) => a.text.includes("at-eight-please") && a.body.tools !== undefined)!.text).toContain(`It answers this part of your message ${ask}`);
  expect((await far.app.request("session.thread", { id: bot, message: ask })).events.map((e: { text: string }) => e.text)).toEqual(["Shall I book it?", "at-eight-please", "Booked for eight."]);
}, 90_000);
