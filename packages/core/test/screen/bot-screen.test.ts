// What a bot does on the screen as the person's phone sees it, and the screen taken over from the bot and given back (screen/bot-screen.ts), with the real
// screen host over the fake helper and link: no process, no screen, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_BOT_PICTURE_MAX, type Caller, type ScreenBot } from "@waifucave/moss-protocol";
import type { DeliveredInput } from "../../src/contracts/session-host";
import type { MethodContext } from "../../src/rpc/handler";
import { mountScreen } from "../../src/screen";
import { BotScreens, botScreenHandlers, privacyOf, sayable, type Work, type Worker, screenEndedText, screenGivenBackText, screenTakenText, shrinkForLink } from "../../src/screen/bot-screen";
import { FakeHelper, FakeTransport, until } from "./fakes";

const PHONE = "p".repeat(32), OTHER = "q".repeat(32);
const png = (width: number, height: number): Promise<Uint8Array> => {
  // A 24-bit BMP of one colour, which the runtime reads everywhere.
  const row = Math.ceil((width * 3) / 4) * 4, b = Buffer.alloc(54 + row * height, 120);
  b.fill(0, 0, 54); b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(width, 18); b.writeInt32LE(height, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  return new Bun.Image(b).png().bytes();
};
const image = (bytes: Uint8Array) => ({ type: "image", mimeType: "image/png", data: Buffer.from(bytes).toString("base64") });

let closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0).reverse()) c(); });

function setup() {
  const helper = new FakeHelper(), transport = new FakeTransport();
  const changes: (ScreenBot | null)[] = [], told: DeliveredInput[] = [], whom: Worker[] = [], uses: [Worker, Work | null][] = [], ends: unknown[] = [], stopped: string[] = [];
  let screens: BotScreens;
  const mounted = mountScreen({ transport, helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, ended: (stream) => screens.watchEnded(stream) });
  screens = new BotScreens({
    computer: () => "Studio", viewer: (s) => mounted.host.viewer(s), changed: (_bot, now) => changes.push(now), worked: (who, now, priv) => { uses.push([who, now]); if (now === null) ends.push(priv); }, tell: async (who, input) => { whom.push(who); told.push(input); },
    stop: (s) => stopped.push(...s), shrink: shrinkForLink, againMs: 40, pictureMs: 5, idleMs: 60,
  });
  closers.push(() => mounted.close(), () => screens.close());
  const handlers = botScreenHandlers({ screens, self: () => "Studio", knows: (now, ctx) => now.private === "here" && (ctx.caller as { device?: string }).device === PHONE, shown: ({ held, private: _p, ...now }, device) => ({ ...now, computer: "Studio", ...(held === undefined ? {} : { taken: held === device ? { mine: true as const } : {} }) }) });
  const call = async (name: string, params: unknown, caller: Caller = { kind: "user", client: "ios", device: PHONE }) => handlers[name]!(params, { caller } as MethodContext) as Promise<any>;
  const works = (title = "Write the list") => { screens.began("s_1", title); screens.acted("alpha", "s_1", { on: "app", app: "Notes" }); };
  return { screens, mounted, helper, transport, changes, uses, ends, whom, told, stopped, call, works };
}

describe("what a bot does on the screen", () => {
  test("nothing until it uses it; then the app and the step, its newest picture small enough for a phone, and nothing again when its turn is over", async () => {
    const s = setup();
    expect(await s.call("screen.bot", { bot: "alpha" })).toEqual({ now: null });
    s.works();
    expect(await s.call("screen.bot", { bot: "alpha" })).toEqual({ now: { bot: "alpha", on: "app", app: "Notes", doing: "Write the list" } });
    s.screens.answered("s_1", [image(await png(40, 20)), { type: "text", text: "x" }, image(await png(3200, 1800))]);
    await until(() => s.changes.at(-1)?.picture === 1);
    const seen = await s.call("screen.bot", { bot: "alpha" });
    expect([seen.image.number, seen.image.width, seen.image.height]).toEqual([1, 1600, 900]);
    expect(Buffer.from(seen.image.data, "base64").length).toBeLessThanOrEqual(SCREEN_BOT_PICTURE_MAX);
    // The one the phone has isn't sent again.
    expect((await s.call("screen.bot", { bot: "alpha", after: 1 })).image).toBeUndefined();
    s.screens.ended("s_1");
    expect([s.changes.at(-1), await s.call("screen.bot", { bot: "alpha" })]).toEqual([null, { now: null }]);
  });

  test("a coding session's picture, and one of a bot that uses no app, is no bot's screen", async () => {
    const s = setup();
    s.screens.answered("s_9", [image(await png(40, 20))]);
    await Bun.sleep(20);
    expect([s.changes, await s.call("screen.bot", { bot: "alpha" })]).toEqual([[], { now: null }]);
  });

  test("the whole screen is said as such, and a bot that does nothing there for a while is done", async () => {
    const s = setup();
    s.screens.acted("alpha", "s_1", { on: "screen" });
    expect(s.changes.at(-1)).toEqual({ bot: "alpha", on: "screen" });
    s.screens.callOver("s_1");
    await until(() => s.changes.at(-1) === null);
  });

  test("OpenSky's own word brings the picture as it is taken, with the place of the bot's pointer; the call's answer doesn't bring it twice", async () => {
    const s = setup(), shot = await png(200, 100);
    s.works();
    s.screens.looked("s_1", { app: "Notes", image: Buffer.from(shot).toString("base64"), pointer: { x: 0.25, y: 0.5 } });
    await until(() => s.changes.at(-1)?.picture === 1);
    expect(s.changes.at(-1)?.pointer).toEqual({ x: 0.25, y: 0.5 });
    s.screens.looked("s_1", { app: "Notes", pointer: { x: 0.75, y: 0.5 } });
    expect([s.changes.at(-1)?.pointer, s.changes.at(-1)?.picture]).toEqual([{ x: 0.75, y: 0.5 }, 1]);
    s.screens.answered("s_1", [image(shot)]);
    await Bun.sleep(30);
    expect(s.changes.at(-1)?.picture).toBe(1);
  });

  test("no picture is taken in while the screen is being unlocked", async () => {
    const s = setup();
    s.works();
    s.screens.blind(true);
    s.screens.answered("s_1", [image(await png(40, 20))]);
    await Bun.sleep(30);
    s.screens.blind(false);
    expect((await s.call("screen.bot", { bot: "alpha" })).image).toBeUndefined();
  });

  test("a bot, an agent and a plugin are not shown it", async () => {
    const s = setup();
    for (const caller of [{ kind: "session", sessionId: "s_2" }, { kind: "plugin", pluginId: "x/y" }]) await expect(s.call("screen.bot", { bot: "alpha" }, caller as never)).rejects.toThrow("the person alone");
  });
});

describe("the screen taken over from a bot", () => {
  test("taken through the phone's own watch: the bot is told, what it runs is ended, its acts are refused; given back, it hears that and may act", async () => {
    const s = setup();
    s.works();
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    expect(await s.call("screen.take", { bot: "alpha", stream: w.stream })).toEqual({ ok: true });
    await until(() => s.told.length === 1);
    expect([s.told[0], s.stopped, s.screens.held("alpha"), s.screens.held("beta"), s.changes.at(-1)?.taken]).toEqual([
      { from: "note", label: "Screen", text: screenTakenText("Studio"), by: { kind: "core" } } as never, ["s_1"], true, false, true]);
    expect(await s.call("screen.giveBack", { bot: "alpha" })).toEqual({ ok: true });
    await until(() => s.told.length === 2);
    expect([s.told[1], s.screens.held("alpha"), s.changes.at(-1)?.taken]).toEqual([{ from: "notice", label: "Screen", text: screenGivenBackText("Studio") } as never, false, undefined]);
    // Its watch ends after that: nothing more is said.
    s.mounted.host.stop({ device: PHONE, stream: w.stream });
    await Bun.sleep(80);
    expect(s.told.length).toBe(2);
  });

  test("a screen this device isn't watching isn't taken, nor one another device has, nor given back by another", async () => {
    const s = setup();
    s.works();
    await expect(s.call("screen.take", { bot: "alpha", stream: "sc_none" })).rejects.toThrow("watching it on");
    const mine = await s.mounted.host.watch({ device: PHONE, display: 1 }), theirs = await s.mounted.host.watch({ device: OTHER, display: 1 });
    await expect(s.call("screen.take", { bot: "alpha", stream: theirs.stream })).rejects.toThrow("watching it on");
    await s.call("screen.take", { bot: "alpha", stream: mine.stream });
    const other = { kind: "user", client: "ios", device: OTHER } as Caller;
    await expect(s.call("screen.take", { bot: "alpha", stream: theirs.stream }, other)).rejects.toThrow("another of the person's devices");
    await expect(s.call("screen.giveBack", { bot: "alpha" }, other)).rejects.toThrow("another device");
    expect(s.screens.held("alpha")).toBe(true);
  });

  test("the phone goes away: the bot has the screen back a moment later", async () => {
    const s = setup();
    s.works();
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { bot: "alpha", stream: w.stream });
    s.mounted.host.deviceGone(PHONE);
    expect(s.screens.held("alpha")).toBe(true);
    await until(() => !s.screens.held("alpha"));
    await until(() => s.told.length === 2);
    expect(s.told[1]!.from).toBe("notice");
  });

  test("another display: the bot isn't woken in between", async () => {
    const s = setup();
    s.works();
    const one = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { bot: "alpha", stream: one.stream });
    s.mounted.host.stop({ device: PHONE, stream: one.stream });
    const two = await s.mounted.host.watch({ device: PHONE, display: 2 });
    await s.call("screen.take", { bot: "alpha", stream: two.stream });
    await Bun.sleep(80);
    expect([s.screens.held("alpha"), s.told.length]).toEqual([true, 1]);
  });

  test("the bot's turn ends while the person has the screen: the page keeps what it was taken from until it is given back", async () => {
    const s = setup();
    s.works();
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { bot: "alpha", stream: w.stream });
    s.screens.ended("s_1");
    expect((await s.call("screen.bot", { bot: "alpha" })).now).toMatchObject({ app: "Notes", taken: true });
    await s.call("screen.giveBack", { bot: "alpha" });
    expect((await s.call("screen.bot", { bot: "alpha" })).now).toBeNull();
  });
});

test("the sentences name the environment and say when to go on", () => {
  for (const line of [screenTakenText("Studio"), screenGivenBackText("Studio"), screenEndedText("Studio")]) expect(line).toContain("Studio");
});

test("a title is shown when it says what is being done; code, a file or a bare name is not, and the device says the app instead", () => {
  for (const said of ["Writing in Notes", "Choosing seats on Coast Railway", "Reading example.com", "メモに書いています"]) expect(sayable(said)).toBe(said);
  expect(sayable("  Looking for a train\non Coast Railway. ")).toBe("Looking for a train on Coast Railway");
  expect(sayable("Booking the seats…")).toBe("Booking the seats");
  for (const poor of [undefined, 3, "", "script", "Run the script", "Run code", "step 2", "click_button", "update.mjs", "Run update.mjs", "await app.click(3)", "const app = cua", "src/a/b.ts"]) expect(sayable(poor)).toBeUndefined();
  const { screens } = setup();
  screens.began("s_1", "Run the script");
  screens.acted("alpha", "s_1", { on: "app", app: "Notes" });
  expect(screens.view("alpha")).toEqual({ bot: "alpha", on: "app", app: "Notes" });
});

test("a pointer stands only in a picture of the app it is in", async () => {
  const s = setup();
  s.works();
  s.screens.looked("s_1", { app: "Notes", image: Buffer.from(await png(40, 20)).toString("base64"), pointer: { x: 0.25, y: 0.5 } });
  await until(() => s.changes.at(-1)?.picture === 1);
  s.screens.looked("s_1", { app: "Mail", pointer: { x: 0.9, y: 0.9 } });
  expect(s.screens.view("alpha")?.pointer).toEqual({ x: 0.25, y: 0.5 });
  s.screens.looked("s_1", { display: 0, image: Buffer.from(await png(40, 20)).toString("base64") });
  await until(() => s.changes.at(-1)?.picture === 2);
  expect(s.screens.view("alpha")?.pointer).toBeUndefined();
  s.screens.looked("s_1", { display: 0, pointer: { x: 0.5, y: 0.5 } });
  expect(s.screens.view("alpha")?.pointer).toEqual({ x: 0.5, y: 0.5 });
});

describe("a coding session at the computer", () => {
  const session = { session: "s_1" };
  const codes = (s: ReturnType<typeof setup>, title = "Check the page") => { s.screens.began("s_1", title); s.screens.acted(undefined, "s_1", { on: "app", app: "Notes" }); };

  test("its app, its step and its newest picture are shown, and nothing any more when its turn is over", async () => {
    const s = setup();
    expect(await s.call("screen.work", session)).toEqual({ now: null });
    codes(s);
    expect(await s.call("screen.work", session)).toEqual({ now: { ...session, computer: "Studio", on: "app", app: "Notes", doing: "Check the page" } });
    s.screens.answered("s_1", [image(await png(3200, 1800))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    const seen = await s.call("screen.work", session);
    expect([seen.now.picture, seen.image.number, seen.image.width, seen.image.height]).toEqual([1, 1, 1600, 900]);
    expect((await s.call("screen.work", { ...session, after: 1 })).image).toBeUndefined();
    s.screens.ended("s_1");
    expect([s.uses.at(-1), await s.call("screen.work", session)]).toEqual([[session, null], { now: null }]);
    // The bots' own feed, which older phones read, says nothing of it.
    expect(s.changes).toEqual([]);
  });

  test("a session, a bot and a plugin are refused every picture, their own and another's", async () => {
    const s = setup();
    codes(s);
    s.screens.answered("s_1", [image(await png(40, 20))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    for (const caller of [{ kind: "session", sessionId: "s_2", sessionKind: "coding" }, { kind: "session", sessionId: "s_1", sessionKind: "coding" }, { kind: "session", sessionId: "t_b", sessionKind: "bot", bot: "beta" }, { kind: "plugin", pluginId: "x/y" }])
      await expect(s.call("screen.work", session, caller as never)).rejects.toThrow("the person alone");
  });

  test("two sessions have a picture each, and neither is a bot's", async () => {
    const s = setup();
    codes(s);
    s.screens.acted(undefined, "s_2", { on: "screen" });
    s.screens.answered("s_2", [image(await png(40, 20))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    expect([(await s.call("screen.work", session)).image, (await s.call("screen.work", { session: "s_2" })).image.width, (await s.call("screen.bot", { bot: "alpha" })).now]).toEqual([undefined, 40, null]);
  });

  test("taken over: it is told, what it runs is ended and its acts are refused, no other session's; given back it hears that and may act", async () => {
    const s = setup();
    codes(s);
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { ...session, stream: w.stream });
    await until(() => s.told.length === 1);
    expect([s.whom[0], s.told[0]!.from, s.stopped, s.screens.held(undefined, "s_1"), s.screens.held(undefined, "s_2"), s.screens.held("alpha")]).toEqual([session, "note", ["s_1"], true, false, false]);
    expect((await s.call("screen.work", session)).now.taken).toEqual({ mine: true });
    expect((await s.call("screen.work", session, { kind: "user", client: "ios", device: OTHER })).now.taken).toEqual({});
    await expect(s.call("screen.giveBack", session, { kind: "user", client: "ios", device: OTHER })).rejects.toThrow("another device");
    await s.call("screen.giveBack", session);
    await until(() => s.told.length === 2);
    expect([s.whom[1], s.told[1]!.from, s.screens.held(undefined, "s_1"), (await s.call("screen.work", session)).now.taken]).toEqual([session, "notice", false, undefined]);
  });

  test("the device that has it goes away: the session has the screen back a moment later", async () => {
    const s = setup();
    codes(s);
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { ...session, stream: w.stream });
    s.mounted.host.deviceGone(PHONE);
    expect(s.screens.held(undefined, "s_1")).toBe(true);
    await until(() => s.told.length === 2);
    expect(s.screens.held(undefined, "s_1")).toBe(false);
  });

  test("one a bot started is shown as the session it is; the bots' own feed says it of the bot, as before, and the bot's screen taken over holds it too", async () => {
    const s = setup();
    s.screens.acted("alpha", "s_1", { on: "app", app: "Notes" }, { coding: true });
    expect([(await s.call("screen.work", session)).now.app, (await s.call("screen.work", { bot: "alpha" })).now, s.changes.at(-1)]).toEqual(["Notes", null, { bot: "alpha", on: "app", app: "Notes" }]);
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { bot: "alpha", stream: w.stream });
    expect([s.stopped, s.screens.held("alpha", "s_1"), (await s.call("screen.work", session)).now.taken]).toEqual([["s_1"], true, { mine: true }]);
    await s.call("screen.giveBack", { bot: "alpha" });
    s.screens.ended("s_1");
    expect(s.changes.at(-1)).toBeNull();
  });

  test("a call that names a bot and a session, or neither, is refused", async () => {
    const s = setup();
    for (const p of [{}, { bot: "alpha", session: "s_1" }]) await expect(s.call("screen.work", p)).rejects.toThrow("one of them");
  });
});

describe("what the person holds stays shown until it is given back", () => {
  test("the screen, while the bot opens a page: the app with who has it, on every device; given back, the page with its own picture", async () => {
    const s = setup(), bot = { bot: "alpha" };
    s.works();
    s.screens.answered("s_1", [image(await png(40, 20))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { ...bot, stream: w.stream });
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_7" });
    s.screens.answered("s_1", [image(await png(60, 20))]);
    await Bun.sleep(30);
    expect((await s.call("screen.work", bot)).now).toMatchObject({ on: "app", app: "Notes", picture: 1, taken: { mine: true } });
    expect((await s.call("screen.work", bot, { kind: "user", client: "ios", device: OTHER })).now).toMatchObject({ on: "app", taken: {} });
    // An older phone's page says the same.
    expect((await s.call("screen.bot", bot)).now).toMatchObject({ app: "Notes", picture: 1, taken: true });
    await s.call("screen.giveBack", bot);
    const after = await s.call("screen.work", bot);
    expect([after.now, after.image.width, s.changes.at(-1)]).toEqual([{ ...bot, computer: "Studio", on: "browser", tab: "t_7", doing: "Write the list", picture: 2 }, 60, null]);
  });

  test("a page, while the bot uses an app or another page, also after its turn; given back, what it does now, or nothing", async () => {
    const s = setup(), bot = { bot: "alpha" };
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_7" });
    s.screens.tabHeld("t_7", PHONE);
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_8" });
    s.screens.acted("alpha", "s_1", { on: "app", app: "Notes" });
    expect([s.screens.work(bot), s.screens.view("alpha")]).toEqual([{ ...bot, on: "browser", tab: "t_7", held: PHONE }, { ...bot, on: "app", app: "Notes" }]);
    s.screens.tabHeld("t_7", undefined);
    expect(s.screens.work(bot)).toEqual({ ...bot, on: "app", app: "Notes" });
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_7" });
    s.screens.tabHeld("t_7", PHONE);
    s.screens.ended("s_1");
    expect(s.screens.work(bot)?.held).toBe(PHONE);
    s.screens.tabHeld("t_7", undefined);
    expect([s.screens.work(bot), s.uses.at(-1)]).toEqual([null, [bot, null]]);
  });

  test("both held at once: each stays until its own give-back", async () => {
    const s = setup(), bot = { bot: "alpha" };
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_7" });
    s.screens.tabHeld("t_7", PHONE);
    s.works();
    const w = await s.mounted.host.watch({ device: PHONE, display: 1 });
    await s.call("screen.take", { ...bot, stream: w.stream });
    expect(s.screens.work(bot)).toMatchObject({ on: "browser", held: PHONE });
    s.screens.tabHeld("t_7", undefined);
    expect(s.screens.work(bot)).toMatchObject({ on: "app", held: PHONE });
    await s.call("screen.giveBack", bot);
    expect(s.screens.work(bot)?.held).toBeUndefined();
  });
});

describe("a private chat", () => {
  test("its use and its picture are for who may know the chat; for everyone else there is nothing, and its end is said to be one's", async () => {
    const s = setup(), chat = { session: "s_p" };
    s.screens.acted(undefined, "s_p", { on: "app", app: "Notes" }, { private: "here" });
    s.screens.answered("s_p", [image(await png(40, 20))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    expect((await s.call("screen.work", chat)).image.number).toBe(1);
    for (const device of [OTHER, undefined]) expect(await s.call("screen.work", chat, { kind: "user", client: "app", ...(device === undefined ? {} : { device }) } as Caller)).toEqual({ now: null });
    expect(s.uses.at(-1)?.[1]?.private).toBe("here");
    s.screens.ended("s_p");
    expect([s.uses.at(-1), s.ends, s.changes]).toEqual([[chat, null], ["here"], []]);
  });

  test("whether it is one is said by its own environment", () => {
    expect([privacyOf({ private: true }, undefined), privacyOf({}, { private: true }), privacyOf(undefined, { private: true }), privacyOf(undefined, {}), privacyOf(undefined, undefined)]).toEqual(["here", undefined, "elsewhere", undefined, undefined]);
  });

  test("one that another environment keeps is shown to nobody here", async () => {
    const s = setup();
    s.screens.acted(undefined, "s_p", { on: "app", app: "Notes" }, { private: "elsewhere" });
    expect(await s.call("screen.work", { session: "s_p" })).toEqual({ now: null });
  });
});

describe("a browser of its own", () => {
  test("it is said as such with its page and its picture; who has the page is said with it; the bots' own feed is silent; the page closed, it is over", async () => {
    const s = setup();
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_7" });
    s.screens.answered("s_1", [image(await png(40, 20))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    expect(s.screens.work({ bot: "alpha" })).toEqual({ bot: "alpha", on: "browser", tab: "t_7", picture: 1 });
    s.screens.tabHeld("t_7", PHONE);
    expect(s.screens.work({ bot: "alpha" })?.held).toBe(PHONE);
    s.screens.tabHeld("t_7", undefined);
    expect(s.screens.work({ bot: "alpha" })?.held).toBeUndefined();
    s.screens.tabClosed("t_7");
    expect([s.uses.at(-1), s.changes]).toEqual([[{ bot: "alpha" }, null], []]);
  });

  test("a page after an app in the same turn: the picture is the page's, though the app's looks were told one by one", async () => {
    const s = setup();
    s.uses.length = 0;
    s.screens.began("s_1", "Write the list");
    s.screens.acted("alpha", "s_1", { on: "app", app: "Notes" });
    s.screens.looked("s_1", { app: "Notes", image: Buffer.from(await png(40, 20)).toString("base64") });
    await until(() => s.uses.at(-1)?.[1]?.picture === 1);
    s.screens.acted("alpha", "s_1", { on: "browser", tab: "t_7" });
    s.screens.answered("s_1", [image(await png(60, 20))]);
    await until(() => s.uses.at(-1)?.[1]?.picture === 2);
    expect([s.screens.picture({ bot: "alpha" })?.width, s.changes.at(-1)]).toEqual([60, null]);
  });
});
