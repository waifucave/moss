// What a bot does on the screen as the person's phone sees it, and the screen taken over from the bot and given back (screen/bot-screen.ts), with the real
// screen host over the fake helper and link: no process, no screen, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_BOT_PICTURE_MAX, type Caller, type ScreenBot } from "@waifucave/moss-protocol";
import type { DeliveredInput } from "../../src/contracts/session-host";
import type { MethodContext } from "../../src/rpc/handler";
import { mountScreen } from "../../src/screen";
import { BotScreens, botScreenHandlers, sayable, screenEndedText, screenGivenBackText, screenTakenText, shrinkForLink } from "../../src/screen/bot-screen";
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
  const changes: (ScreenBot | null)[] = [], told: DeliveredInput[] = [], stopped: string[] = [];
  let screens: BotScreens;
  const mounted = mountScreen({ transport, helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, ended: (stream) => screens.watchEnded(stream) });
  screens = new BotScreens({
    computer: () => "Studio", viewer: (s) => mounted.host.viewer(s), changed: (_bot, now) => changes.push(now), tell: async (_bot, input) => { told.push(input); },
    stop: (s) => stopped.push(...s), shrink: shrinkForLink, againMs: 40, pictureMs: 5, idleMs: 60,
  });
  closers.push(() => mounted.close(), () => screens.close());
  const handlers = botScreenHandlers({ screens, self: () => "Studio" });
  const call = async (name: string, params: unknown, caller: Caller = { kind: "user", client: "ios", device: PHONE }) => handlers[name]!(params, { caller } as MethodContext) as Promise<any>;
  const works = (title = "Write the list") => { screens.began("s_1", title); screens.acted("alpha", "s_1", { on: "app", app: "Notes" }); };
  return { screens, mounted, helper, transport, changes, told, stopped, call, works };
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
