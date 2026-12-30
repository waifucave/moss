// `EditBot`: everything about a bot in one call (bots/edit-bot.ts), through the bot side with records as the source, and `MakeBot` in the
// same fields.
import { afterEach, describe, expect, test } from "bun:test";
import { EDIT_BOT_TOOL, EditBotInput, MAKE_BOT_TOOL, MakeBotInput, type SettingsEntry, type SettingValue } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { BotSideOptions } from "../wiring";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

type Text = { text: string; isError: boolean };

/** The rows of every bot's page beside its record, as the one settings list has them. */
function pages(bots: () => string[]) {
  const held = new Map<string, SettingValue>(), sent: { id: string; value: SettingValue; confirmed?: boolean; byBot?: boolean }[] = [];
  const rows = (id: string): SettingsEntry[] => [
    { id: `bot:${id}.toolType`, section: `bot:${id}`, title: "Tool type", apps: ["moss"], kind: "choice", choices: [{ value: "normal", title: "Normal tools" }, { value: "script", title: "Script tool" }], value: "normal", belongs: { bot: id }, change: "yes", asOf: 1 },
    { id: `bot:${id}.plugin:moss/voice.voice`, section: `bot:${id}`, title: "Voice", apps: ["moss"], kind: "text", value: "", belongs: { bot: id }, change: "yes", asOf: 1 },
    { id: `bot:${id}.lan`, section: `bot:${id}`, title: "Local network", apps: ["moss"], kind: "toggle", value: false, belongs: { bot: id }, change: "yes", asOf: 1 },
  ].map((e) => ({ ...e, value: held.get(e.id) ?? e.value }) as SettingsEntry);
  const settingsList: NonNullable<BotSideOptions["settingsList"]> = {
    list: async () => [{ computer: "Studio", device: "a".repeat(32), self: true, online: true, entries: bots().flatMap(rows) }],
    set: async (_caller, p) => { sent.push(p); held.set(p.id, p.value); return { applied: true, entry: bots().flatMap(rows).find((e) => e.id === p.id)! }; },
  };
  return { settingsList, held, sent };
}

async function world(levelOf?: BotSideOptions["levelOf"]) {
  const clock = new FakeClock();
  const broker = new FakeApprovalBroker({ clock });
  // How many cards were asked for (`cards()` holds the waiting ones).
  let cards = 0;
  const request = broker.request.bind(broker);
  broker.request = (...a) => { cards++; return request(...a); };
  let ids: () => string[] = () => [];
  const { settingsList, held, sent } = pages(() => ids());
  const b = await boot({
    home: tempDir(), clock, plugins: [], botSource: "records", approvals: broker, settingsList, ...(levelOf === undefined ? {} : { levelOf }),
    modelOffer: (m) => (m === "acme/unset" ? "absent" : "offered"),
  });
  ids = () => b.bots.records!.list().map((r) => r.id);
  // Alpha is MOSS; Juniper is a bot of the person's, and so is Luna.
  await b.bots.createBot({ name: "Alpha", instructions: "a1", model: "acme/large", face: { shape: "drop", color: "gold" } }, { kind: "default" });
  await b.bots.createBot({ name: "Juniper", instructions: "j1", face: { shape: "dome", color: "coral" } }, { kind: "user" });
  await b.bots.createBot({ name: "Luna", instructions: "l1" }, { kind: "user" });
  const run = (bot: string, input: unknown, tool = EDIT_BOT_TOOL): Promise<Text> => b.side.tools(`b_${bot}`).find((t) => t.name === tool)!.run(input);
  /** A turn of the person's own message in this bot's conversation, held open. */
  const asked = async (bot: string) => { await b.host.sendUser(`b_${bot}`, { text: "go", device: "studio0000000000000", sentAt: 1, clientMessageId: `m-${bot}` }); await flush(); };
  const press = async (kind: "approve" | "deny") => {
    for (let i = 0; i < 50 && broker.cards().length === 0; i++) await flush();
    const card = broker.cards().at(-1)!;
    expect(await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === kind)!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: clock.now() } }, { role: "app" })).toBe("accepted");
    return card;
  };
  const record = (id: string) => b.bots.records!.get(id)!;
  /** The call the answer gives to put it back. */
  const undoOf = (r: Text): unknown => JSON.parse(r.text.slice(r.text.indexOf("To undo: EditBot ") + "To undo: EditBot ".length));
  return { b, asks: () => cards, held, sent, run, asked, press, record, undoOf, words: (id: string) => b.bots.records!.instructions(id) };
}

describe("one call changes what it gives and leaves the rest", () => {
  test("\"Make Alpha blue and call it Kite\": one call in the person's turn, no card, told to every client, and the answer undoes it", async () => {
    const w = await world();
    await w.asked("alpha");
    const seen: unknown[] = [];
    w.b.bots.records!.watch((c) => { if ("bot" in c) seen.push([c.bot.name, c.bot.face?.color]); });
    const before = w.record("alpha");
    const r = await w.run("alpha", { bot: "alpha", name: "Kite", face: { color: "sky" } });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Name: Kite (was Alpha). Colour: sky (was gold).");
    expect(w.record("alpha")).toEqual({ ...before, name: "Kite", face: { ...before.face!, color: "sky" } });
    expect(seen).toEqual([["Kite", "sky"]]);
    expect(w.undoOf(r)).toEqual({ bot: "alpha", name: "Alpha", face: { color: "gold" } });
    expect(await w.run("alpha", w.undoOf(r))).toMatchObject({ isError: false });
    expect(w.record("alpha")).toEqual(before);
    expect(w.asks()).toBe(0);
    await w.b.shutdown();
  });

  test("every field at once, another bot by its name; what was unset goes back to unset", async () => {
    const w = await world();
    await w.asked("alpha");
    const before = w.record("juniper");
    const face = { shape: "gem", color: "#12ab34", eyes: "calm", temper: "slow", material: "glass" };
    const r = await w.run("alpha", {
      bot: "Juniper", name: "Fern", face, model: "acme/small", effort: "high", greeting: "Hello!", visualAnswers: false,
      settings: { toolType: "script", "plugin:moss/voice.voice": "reed" },
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Tool type: Script tool (was Normal tools).");
    expect(w.record("juniper")).toMatchObject({ name: "Fern", face, model: "acme/small", effort: "high", greeting: "Hello!", visualAnswers: false });
    expect([...w.held.values()]).toEqual(["script", "reed"]);
    expect(await w.run("alpha", w.undoOf(r))).toMatchObject({ isError: false });
    expect(w.record("juniper")).toEqual({ ...before, visualAnswers: true, face: { ...before.face!, material: "flat" } });
    expect([...w.held.values()]).toEqual(["normal", ""]);
    expect(await w.run("alpha", { bot: "juniper", name: "Juniper" })).toMatchObject({ isError: false, text: expect.stringContaining("nothing was changed") });
    await w.b.shutdown();
  });

  test("a bot sets no more routines by itself when the person tells it to, and says how to put it back", async () => {
    const w = await world();
    await w.asked("juniper");
    const r = await w.run("juniper", { bot: "juniper", ownWork: false });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Sets routines by itself");
    expect(w.asks()).toBe(0);
    expect(w.record("juniper").ownWork).toBe(false);
    expect(await w.run("juniper", w.undoOf(r))).toMatchObject({ isError: false });
    expect(w.record("juniper").ownWork).toBe(true);
    // Of itself alone, and nothing beside it.
    for (const call of [{ bot: "luna", ownWork: false }, { bot: "juniper", ownWork: false, name: "Fern" }]) expect(await w.run("juniper", call)).toMatchObject({ isError: true, text: expect.stringContaining("Nothing was changed") });
    expect(w.record("luna").ownWork).toBeUndefined();
    await w.b.shutdown();
  });

  test("a model that isn't set up, a setting that isn't there and a value it doesn't take change nothing of the call", async () => {
    const w = await world();
    await w.asked("alpha");
    const before = w.record("juniper");
    for (const [more, why] of [
      [{ model: "acme/unset" }, "isn't a model the person has set up"], [{ settings: { "plugin:moss/voice.hum": "x" } }, "no setting"], [{ settings: { toolType: "loud" } }, "takes one of"],
      [{ settings: { name: "x" } }, "a field of its own"], [{ face: { color: "teal" } }, "face.color"], [{ mood: "happy" }, "EditBot takes"],
    ] as const) expect([why, await w.run("alpha", { bot: "juniper", name: "Fern", ...more })]).toMatchObject([why, { isError: true, text: expect.stringContaining(why) }]);
    expect(await w.run("alpha", { bot: "nobody", name: "Fern" })).toMatchObject({ isError: true, text: "There is no bot nobody." });
    expect(w.record("juniper")).toEqual(before);
    await w.b.shutdown();
  });

  test("EditBot takes each field MakeBot takes, and MakeBot makes a bot with all of them", async () => {
    expect(Object.keys(EditBotInput.shape).sort()).toEqual(["bot", ...Object.keys(MakeBotInput.shape)].sort());
    const w = await world();
    const props = (tool: string) => Object.keys((w.b.side.tools("b_alpha").find((t) => t.name === tool)!.inputSchema as { properties: object }).properties);
    expect(props(EDIT_BOT_TOOL)).toEqual(["bot", ...props(MAKE_BOT_TOOL)]);
    const running = w.run("alpha", { name: "Reed", instructions: "r1", face: { color: "mint" }, model: "acme/small", effort: "low", greeting: "Hi!", visualAnswers: false, settings: { "plugin:moss/voice.voice": "reed" } }, MAKE_BOT_TOOL);
    const card = await w.press("approve");
    for (const part of ["Reed", "r1", "mint", "acme/small", "low", "Hi!", "Voice", "reed"]) expect(JSON.stringify(card.fields)).toContain(part);
    expect(await running).toMatchObject({ isError: false });
    expect(w.record("reed")).toMatchObject({ model: "acme/small", effort: "low", greeting: "Hi!", visualAnswers: false, face: { color: "mint" } });
    expect(Object.fromEntries(w.held)).toEqual({ "bot:reed.plugin:moss/voice.voice": "reed" });
    await w.b.shutdown();
  });
});

describe("who may change what stays as it was", () => {
  test("another bot's instructions with a new look: one card with both, nothing changed before the yes, nothing after a no", async () => {
    const w = await world();
    await w.asked("alpha");
    const call = { bot: "luna", name: "Moon", instructions: "l2", face: { color: "violet" } };
    const before = w.record("luna");
    const no = w.run("alpha", call);
    const card = await w.press("deny");
    expect(card).toMatchObject({ kind: "confirm", fields: { title: { text: "Change another bot?" }, command: { code: "l2" } } });
    const rows = (card.fields.detail as { rows: { label: string; value: string }[] }).rows;
    expect(rows).toEqual([{ label: "Bot", value: "Luna (luna)" }, { label: "Name", value: "Luna → Moon" }, { label: "Colour", value: `${before.face!.color} → violet` }]);
    expect(await no).toMatchObject({ isError: true });
    expect([w.record("luna"), w.words("luna")]).toEqual([before, "l1"]);
    const yes = w.run("alpha", call);
    for (let i = 0; i < 20; i++) await flush();
    expect([w.record("luna"), w.words("luna")]).toEqual([before, "l1"]);
    await w.press("approve");
    const r = await yes;
    expect(r.isError).toBe(false);
    expect(w.record("luna")).toMatchObject({ name: "Moon", face: { color: "violet" } });
    expect(w.words("luna")).toBe("l2");
    expect(w.undoOf(r)).toEqual({ bot: "luna", name: "Luna", face: { color: before.face!.color }, instructions: "l1" });
    expect(w.asks()).toBe(2);
    await w.b.shutdown();
  });

  test("the instructions on both tools' cards keep their lines, and a hidden character in them is seen", async () => {
    const w = await world();
    const text = "You are Moon.\n\n- You like tea.\u202e";
    for (const [tool, input] of [[EDIT_BOT_TOOL, { bot: "luna", instructions: text }], [MAKE_BOT_TOOL, { name: "Moon", instructions: text }]] as const) {
      const running = w.run("juniper", input, tool);
      expect((await w.press("deny")).fields.command).toEqual({ type: "code", code: "You are Moon.\n\n- You like tea.\\u{202E}", language: "markdown" });
      await running;
    }
    await w.b.shutdown();
  });

  test("a bot's local network is switched on only with the person's yes on a card, also in a turn they started; off needs none", async () => {
    const w = await world();
    await w.asked("alpha");
    const LAN = "bot:juniper.lan";
    const no = w.run("alpha", { bot: "juniper", name: "Fern", settings: { lan: true } });
    const card = await w.press("deny");
    expect(card).toMatchObject({ kind: "change", fields: { title: { text: "Change this bot?" }, detail: { rows: [{ label: "Bot" }, { label: "Name", value: "Juniper → Fern" }, { label: "Local network", value: "Off → On" }] } } });
    expect(await no).toMatchObject({ isError: true });
    expect([w.held.get(LAN), w.record("juniper").name, w.sent]).toEqual([undefined, "Juniper", []]);
    const yes = w.run("alpha", { bot: "juniper", settings: { lan: true } });
    await w.press("approve");
    expect(await yes).toMatchObject({ isError: false });
    expect(w.sent).toEqual([{ computer: "Studio", id: LAN, value: true, byBot: true, confirmed: true }] as never);
    expect(await w.run("alpha", { bot: "juniper", settings: { lan: false } })).toMatchObject({ isError: false });
    expect([w.held.get(LAN), w.asks()]).toEqual([false, 2]);
    await w.b.shutdown();
  });

  test("a new bot's local network goes with the yes to the card that makes it", async () => {
    const w = await world();
    await w.asked("alpha");
    const running = w.run("alpha", { name: "Reed", instructions: "r1", settings: { lan: true } }, MAKE_BOT_TOOL);
    const card = await w.press("approve");
    expect((card.fields.detail as { rows: unknown[] }).rows).toContainEqual({ label: "Local network", value: "On" });
    expect(await running).toMatchObject({ isError: false });
    expect(w.sent).toEqual([{ computer: "Studio", id: "bot:reed.lan", value: true, byBot: true, confirmed: true }] as never);
    expect(w.asks()).toBe(1);
    await w.b.shutdown();
  });

  test("a bot that isn't MOSS changes instructions alone, its own look included", async () => {
    const w = await world();
    await w.asked("juniper");
    for (const input of [{ bot: "juniper", face: { color: "sky" } }, { bot: "luna", instructions: "l2", name: "Moon" }]) expect(await w.run("juniper", input)).toMatchObject({ isError: true, text: expect.stringContaining("Among bots, only MOSS changes settings") });
    expect(await w.run("juniper", { name: "Reed", settings: { toolType: "script" } }, MAKE_BOT_TOOL)).toMatchObject({ isError: true, text: expect.stringContaining("Among bots, only MOSS changes settings") });
    expect(await w.run("juniper", { bot: "juniper", instructions: "j2" })).toMatchObject({ isError: false });
    expect([w.words("juniper"), w.words("luna"), w.record("juniper").face!.color]).toEqual(["j2", "l1", "coral"]);
    expect(w.asks()).toBe(0);
    await w.b.shutdown();
  });

  test("a look wanted in a turn the person's message didn't start waits for the card that says so; MOSS's own instructions with it are on that card", async () => {
    const w = await world();
    const running = w.run("alpha", { bot: "alpha", instructions: "a2", face: { color: "sky" } });
    const card = await w.press("approve");
    expect(card).toMatchObject({ kind: "change", fields: { title: { text: "Change this bot?" }, command: { code: "a2" }, reason: { rows: [{ label: "Wanted by" }] } } });
    expect(await running).toMatchObject({ isError: false });
    expect([w.record("alpha").face!.color, w.words("alpha")]).toEqual(["sky", "a2"]);
    // Its instructions alone need none, as before.
    expect(await w.run("alpha", { bot: "alpha", instructions: "a3" })).toMatchObject({ isError: false });
    expect(w.asks()).toBe(1);
    await w.b.shutdown();
  });
});
