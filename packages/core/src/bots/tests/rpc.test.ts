// Lane D's session-area methods (../rpc.ts), called as lane C's server will call them: params checked by each method's
// schema, results that parse with its result schema, callers checked again where it matters, and the error codes a
// client branches on.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { sessionTmpDirPath } from "../../agent/session-tmp";
import { stageSessionImage } from "../../agent/stage-image";
import { join } from "node:path";
import { MOSS_ERR, ERR, SENT_AT_WINDOW_MS, SESSIONS_METHODS as M, ReplyBubbleEvent, TurnStepEvent, type Caller, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import type { Unsubscribe } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { WireEvent } from "../../sessions/wire";
import { MossFence } from "../../fence/fence";
import { personReadRules } from "../../fence/person-reads";
import { windowWords } from "../../mcp-apps/window-words";
import { botPaths } from "../paths";
import { MethodError, sessionsMethods, type MethodContext } from "../rpc";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const theUser: Caller = { kind: "user", client: "app" };
const thePhone: Caller = { kind: "user", client: "ios", device: "phone00000000000000" };
const aBot: Caller = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" };
const aPlugin: Caller = { kind: "plugin", pluginId: "weather" };
const theCli: Caller = { kind: "user", client: "cli" };

async function setup(readRules?: () => string[], phoneMay?: () => boolean) {
  const home = tempDir();
  const clock = new FakeClock();
  const b = await boot({ home, clock, plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
  const methods = sessionsMethods({ home, ...(phoneMay ? { phoneMay } : {}), ...(readRules ? { homeReads: { fence: new MossFence({ home, mossHome: home }), userHome: home, personReads: () => personReadRules({ user: readRules(), userHome: home, sdkHome: join(home, "sdk") }) } } : {}), computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000" });
  const call = async <S extends MethodSpec>(spec: S, params: unknown, caller: Caller = theUser, ctx: Partial<MethodContext> = {}): Promise<z.output<S["result"]>> =>
    spec.result.parse(await methods[spec.name]!(params, { caller, ...ctx })) as z.output<S["result"]>;
  const fails = async (spec: MethodSpec, params: unknown, caller: Caller = theUser): Promise<MethodError> => {
    const err = await methods[spec.name]!(params, { caller }).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(MethodError);
    return err as MethodError;
  };
  return { home, clock, b, methods, call, fails };
}

describe("the sessions area's methods", () => {
  test("bot.list and bot.get show each bot with its state; an unknown bot is not found", async () => {
    const { b, call, fails } = await setup();
    expect(await call(M.botList, {})).toEqual({ bots: [b.bots.get("alpha")!] });
    expect(await call(M.botGet, { id: "alpha" })).toMatchObject({ bot: { id: "alpha", state: "idle", mainSession: "b_alpha" } });
    expect((await fails(M.botGet, { id: "nobody" })).code).toBe(ERR.NOT_FOUND);
    expect((await fails(M.botGet, { id: "Not An Id" })).code).toBe(ERR.INVALID_PARAMS);
    await b.shutdown();
  });

  test("bot.setUserLayer changes the layer for the user only", async () => {
    const { b, call, fails } = await setup();
    expect(await call(M.botSetUserLayer, { id: "alpha", patch: { name: "Ally", effort: "high" } })).toEqual({ applied: true });
    expect((await call(M.botGet, { id: "alpha" })).bot).toMatchObject({ name: "Ally", effort: "high", userLayer: ["name", "effort"] });
    expect((await fails(M.botSetUserLayer, { id: "alpha", patch: { name: "Evil" } }, aBot)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await fails(M.botSetUserLayer, { id: "alpha", patch: { model: "not-a-model" } })).code).toBe(ERR.INVALID_PARAMS);
    await b.shutdown();
  });

  test("session.send takes a message from each place that shows pages, and knows which it was", async () => {
    const { b, call } = await setup();
    const from = [["code", theUser, { window: true, pages: true }], ["moss", theUser, { pages: true }], ["phone", thePhone, { pages: true }], ["cli", theCli, {}]] as const;
    const shows = (bot: boolean) => from.filter(([id]) => windowWords.from({ from: "user", text: "x", device: "d", sentAt: 1, clientMessageId: `page-${id}` }, bot)).map(([id]) => id);
    for (const [id, caller, ctx] of from) await call(M.sessionSend, { id: "b_alpha", message: { text: `hi from ${id}`, clientMessageId: `page-${id}` } }, caller, ctx);
    expect([shows(true), shows(false)]).toEqual([["code", "moss", "phone"], ["code", "phone"]]);
    await b.shutdown();
  });

  test("session.send is the user's message: stamped with its device, deduplicated, refused to bots and side threads", async () => {
    const { b, call, fails } = await setup();
    const message = { text: "hi", clientMessageId: "c-1" };
    const sent = await call(M.sessionSend, { id: "b_alpha", message }, thePhone);
    expect(await call(M.sessionSend, { id: "b_alpha", message }, thePhone)).toEqual(sent);
    await flush();
    expect(b.drivers.for("b_alpha").turns[0]!.input).toMatchObject({ from: "user", text: "hi", device: "phone00000000000000", sentAt: b.clock.now() });
    expect((await fails(M.sessionSend, { id: "b_alpha", message: { text: "  ", clientMessageId: "c-2" } })).code).toBe(ERR.INVALID_PARAMS);
    expect((await fails(M.sessionSend, { id: "b_alpha", message: { text: "x", clientMessageId: "c-3" } }, aBot)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await fails(M.sessionSend, { id: "b_nobody", message: { text: "x", clientMessageId: "c-4" } })).code).toBe(ERR.NOT_FOUND);
    b.host.setAsleep("b_alpha", true);
    expect((await fails(M.sessionSend, { id: "b_alpha", message: { text: "x", clientMessageId: "c-5" } })).code).toBe(MOSS_ERR.BOT_ASLEEP);
    b.host.setAsleep("b_alpha", false);
    const run = b.bots.runSideThread("alpha", { routine: "r_1", name: "Check", text: "Check." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    expect((await fails(M.sessionSend, { id: side.ctx.sessionId, message: { text: "x", clientMessageId: "c-6" } })).code).toBe(ERR.INVALID_REQUEST);
    side.driver.end({ text: "ok" });
    await run;
    await b.shutdown();
  });

  test("a message of a bot's can be answered and reacted to from any client of the person's, and its thread read; by nobody else", async () => {
    const { b, call, fails } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "plan my week", clientMessageId: "c-1" } });
    await flush();
    const driver = b.drivers.for("b_alpha");
    driver.emit({ type: "assistant_message", threadId: "main", text: "Monday is the dentist." });
    driver.end({ text: "Monday is the dentist." });
    await flush();
    const page = async () => (await call(M.sessionHistory, { id: "b_alpha", limit: 100 })).events as WireEvent[];
    const message = String((await page()).find((e) => e["text"] === "Monday is the dentist.")!["message"]);
    await call(M.sessionSend, { id: "b_alpha", message: { text: "at what time?", clientMessageId: "c-2", replyTo: message } }, thePhone);
    await flush();
    expect(driver.turns.at(-1)!.input).toMatchObject({ text: "at what time?", replyTo: { message, thread: message, by: "bot", text: "Monday is the dentist." } });
    const reply = (await page()).find((e) => e.type === "user_message" && e["text"] === "at what time?")!;
    expect(reply["replyTo"]).toEqual({ message, thread: message, said: { by: "bot", text: "Monday is the dentist." } });
    for (const caller of [theUser, thePhone, theCli]) await call(M.sessionReact, { id: "b_alpha", message, emoji: "\u{1F44D}" }, caller);
    expect((await page()).find((e) => e["message"] === message && e.type === "assistant_message")!["reactions"]).toEqual({ person: "\u{1F44D}", pieces: { "0": "\u{1F44D}" } });
    await call(M.sessionReact, { id: "b_alpha", message, emoji: null }, thePhone);
    expect((await page()).find((e) => e["message"] === message && e.type === "assistant_message")!["reactions"]).toBeUndefined();
    expect((await page()).filter((e) => e.type === "message_reaction").map((e) => e["emoji"])).toEqual(["\u{1F44D}", null]);
    // A phone reads and follows the same: reactions, a corrected message with its new words, and one taken back gone.
    const live: WireEvent[] = [];
    await call(M.sessionAttach, { id: "b_alpha" }, thePhone, { stream: { send: (e: WireEvent) => live.push(e), follows: new Map() } });
    await b.host.changeSaid("b_alpha", message, "Tuesday is the dentist.");
    await call(M.sessionReact, { id: "b_alpha", message, emoji: "\u{1F44D}" }, thePhone);
    expect(live.filter((e) => e["message"] === message).map((e) => [e.type, e["text"] ?? e["emoji"]])).toEqual([["message_changed", "Tuesday is the dentist."], ["message_reaction", "\u{1F44D}"]]);
    // The line over files sent without words is corrected as a page has it; one taken back leaves its place.
    await b.host.recordReplyFiles("b_alpha", [{ n: 1, name: "plan.pdf", kind: "file", state: "ok", written: "/x/plan.pdf" }], "The plan", {});
    const files = (await page()).find((e) => e.type === "reply_files")!;
    await b.host.changeSaid("b_alpha", String(files["message"]), "p".repeat(600));
    expect([live.at(-1)!["of"], String(live.at(-1)!["text"]).length]).toEqual([files.seq, 500]);
    expect((await page()).find((e) => e.type === "reply_files")!["caption"]).toBe(live.at(-1)!["text"] as string);
    await b.host.changeSaid("b_alpha", String(files["message"]), null);
    expect(live.at(-1)).toMatchObject({ type: "message_delivery", state: "not_delivered", takenBack: true, message: files["message"] as string, messages: [files.seq] });
    expect((await page()).filter((e) => e.seq === files.seq)).toEqual([expect.objectContaining({ type: "message_gone", message: files["message"] as string, by: "bot" })]);
    const phones = (await call(M.sessionHistory, { id: "b_alpha", limit: 100 }, thePhone)).events as WireEvent[];
    expect(phones.find((e) => e["message"] === message && e.type === "assistant_message")).toMatchObject({ text: "Tuesday is the dentist.", reactions: { person: "\u{1F44D}" }, edited: expect.any(Number) });
    const thread = await call(M.sessionThread, { id: "b_alpha", message: String(reply["message"]) }, thePhone);
    expect([thread.thread, thread.events.map((e) => e["text"]), thread.more]).toEqual([message, ["Tuesday is the dentist.", "at what time?"], false]);
    for (const caller of [aBot, aPlugin]) expect((await fails(M.sessionReact, { id: "b_alpha", message, emoji: null }, caller)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await fails(M.sessionReact, { id: "b_alpha", message: "m999-aaaaa", emoji: null })).code).toBe(ERR.NOT_FOUND);
    expect((await fails(M.sessionThread, { id: "b_alpha", message: "m999-aaaaa" })).code).toBe(ERR.NOT_FOUND);
    b.host.setAsleep("b_alpha", true);
    expect((await fails(M.sessionReact, { id: "b_alpha", message, emoji: null })).code).toBe(MOSS_ERR.BOT_ASLEEP);
    await b.shutdown();
  });

  test("session.resend: the user's app only; the user's own failed turn is sent again once as the caller's new message; the caller names the session and nothing else", async () => {
    const { b, call, fails } = await setup();
    const driver = () => b.drivers.for("b_alpha");
    await call(M.sessionSend, { id: "b_alpha", message: { text: "  say it  again ", clientMessageId: "c-1" } }, thePhone);
    await flush();
    driver().end({ reason: "failed", failure: "error" });
    await flush();
    // Not the user's: a bot, a plugin; and the schema takes only {session}.
    expect((await fails(M.sessionResend, { session: "b_alpha" }, aBot)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await fails(M.sessionResend, { session: "b_alpha" }, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await fails(M.sessionResend, { session: "b_nobody" })).code).toBe(ERR.NOT_FOUND);
    // Words, a message or an id the caller adds are not read: the stored message is what goes.
    const seq = (await call(M.sessionResend, { session: "b_alpha", text: "evil", message: { text: "evil" }, clientMessageId: "mine" })).seq;
    await flush();
    expect(driver().turns.at(-1)!.input).toMatchObject({ from: "user", text: "  say it  again ", device: "studio0000000000000", sentAt: b.clock.now() });
    expect(seq).toBeGreaterThan(0);
    await b.shutdown();
  });

  test("session.send to a session another environment runs, where this environment has no way to send it there, is refused saying so; nothing is written or staged", async () => {
    const { b, clock, fails, call } = await setup();
    const desk = await boot({ home: tempDir(), clock, computer: "Desk", plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    desk.host.open({ id: "c_desk1", kind: "coding", computer: "Desk", title: "Desk project" }, new FakeSessionDriver());
    b.host.ingest(desk.host.get("c_desk1")!, desk.host.history("c_desk1"), { from: "devdesk0000000000000", late: false });
    const err = await fails(M.sessionSend, { id: "c_desk1", message: { text: "hello", clientMessageId: "c-copy" } }, thePhone);
    expect(err.message).toBe("Not delivered: Desk project runs on Desk, and this environment has no way to send it there");
    expect(b.host.history("c_desk1").filter((x) => x.type === "input")).toEqual([]);
    // A bot's own conversation is sent as before.
    await call(M.sessionSend, { id: "b_alpha", message: { text: "hi alpha", clientMessageId: "c-main" } }, thePhone);
    expect(b.host.history("b_alpha").some((x) => x.type === "input" && x.input.from === "user" && x.input.text === "hi alpha")).toBe(true);
    await desk.shutdown();
    await b.shutdown();
  });

  test("session.resend refuses a side thread, a turn that wasn't the user's, an unsigned relay, a turn that didn't fail and a second call", async () => {
    const { b, call, fails } = await setup();
    const driver = () => b.drivers.for("b_alpha");
    const run = b.bots.runSideThread("alpha", { routine: "r_1", name: "Check", text: "Check." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    expect((await fails(M.sessionResend, { session: side.ctx.sessionId })).message).toMatch(/only a bot's own conversation/);
    side.driver.end({ text: "ok" });
    await run;
    await flush();
    // The routine's report came as a notification: its write-up turn is running on the conversation now.
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/running/);
    driver().end({ text: "ok" });
    await flush();
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/did not fail/);
    // A bot's message starts the turn, and it fails: not the user's.
    await b.host.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "s_luna", text: "from luna" });
    await flush();
    driver().end({ reason: "failed", failure: "error" });
    await flush();
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/not begun by a message you sent/);
    // An unsigned relay from another computer's device: its turn's origin is peer, so it is not the user's either.
    await b.host.sendUser("b_alpha", { text: "relayed words", device: "devlaptop000000000", sentAt: b.clock.now(), clientMessageId: "r-1", relayed: { by: "devlaptop000000000", signed: false } });
    await flush();
    driver().end({ reason: "failed", failure: "error" });
    await flush();
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/not begun by a message you sent/);
    // The user's own message that failed is sent again; a second call finds a turn running, then (after it ends well) a turn that did not fail.
    await call(M.sessionSend, { id: "b_alpha", message: { text: "mine", clientMessageId: "c-2" } });
    await flush();
    driver().end({ reason: "failed", failure: "error" });
    await flush();
    await call(M.sessionResend, { session: "b_alpha" });
    await flush();
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/running/);
    driver().end();
    await flush();
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/did not fail/);
    await b.shutdown();
  });

  test("session.resend sends a message's pictures again only while the daemon still holds them in full", async () => {
    const { b, call, fails } = await setup();
    const driver = () => b.drivers.for("b_alpha");
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const { path } = await call(M.sessionStageImage, { id: "b_alpha", mediaType: "image/png", dataBase64: png });
    await call(M.sessionSend, { id: "b_alpha", message: { text: "look [Image #1]", clientMessageId: "i-1", images: [{ n: 1, path }] } });
    await flush();
    driver().end({ reason: "failed", failure: "error" });
    await flush();
    await call(M.sessionResend, { session: "b_alpha" });
    await flush();
    expect(driver().turns.at(-1)!.input).toMatchObject({ text: "look [Image #1]", images: [{ n: 1, path }] });
    driver().end({ reason: "failed", failure: "error" });
    await flush();
    // The staged copy is gone: refused, with the composer named, and nothing recorded.
    rmSync(path);
    const before = b.host.length("b_alpha");
    expect((await fails(M.sessionResend, { session: "b_alpha" })).message).toMatch(/send it again from the composer/);
    expect(b.host.length("b_alpha")).toBe(before);
    await b.shutdown();
  });

  test("session.send keeps the client's own send stamp inside the window, holds one outside it to the edge, and stamps a message without one as it arrives", async () => {
    // (Waiting messages then run in `(sentAt, device)` order: lane B's conformance suite, run on the durable host.)
    const { b, call } = await setup();
    const sent = b.clock.now() - 30_000;
    await call(M.sessionSend, { id: "b_alpha", message: { text: "from the phone", clientMessageId: "p", sentAt: sent } }, thePhone);
    await flush();
    expect(b.drivers.for("b_alpha").turns[0]!.input).toMatchObject({ sentAt: sent, device: "phone00000000000000" });
    b.drivers.for("b_alpha").end();
    await flush();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "no clock", clientMessageId: "n" } });
    await flush();
    expect(b.drivers.for("b_alpha").turns[1]!.input).toMatchObject({ sentAt: b.clock.now() });
    b.drivers.for("b_alpha").end();
    await flush();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "from 2023", clientMessageId: "o", sentAt: 1_700_000_000_000 } }, thePhone);
    await flush();
    expect(b.drivers.for("b_alpha").turns[2]!.input).toMatchObject({ sentAt: b.clock.now() - SENT_AT_WINDOW_MS });
    await b.shutdown();
  });

  test("session.post is a plugin's note or message; the turn a message starts is the plugin's", async () => {
    const { b, call, fails } = await setup();
    await call(M.sessionPost, { id: "b_alpha", kind: "note", text: "Rain after 4", label: "Forecast" }, aPlugin);
    await call(M.sessionPost, { id: "b_alpha", kind: "message", text: "Storm alert" }, aPlugin);
    await flush();
    expect(b.drivers.for("b_alpha").turns.map((t) => [t.origin, t.input.from])).toEqual([["plugin", "plugin"]]);
    expect(b.drivers.for("b_alpha").turns[0]!.folded).toMatchObject([{ from: "note", label: "Forecast" }]);
    const { events } = await call(M.sessionHistory, { id: "b_alpha", limit: 10 });
    // Both are the bot's to read, who says what matters of them itself (the owner, 2026-12-27).
    expect(events.filter((e) => e.type === "note" || e.type === "plugin_message")).toEqual([]);
    expect((await fails(M.sessionPost, { id: "b_alpha", kind: "note", text: "x" }, theUser)).code).toBe(ERR.INVALID_REQUEST);
    // A session the person turned the plugin off for takes neither.
    const off = (aPlugin as { pluginId: string }).pluginId;
    b.host.open({ id: "c_off00001", kind: "coding", computer: "Studio", title: "Work" }, new FakeSessionDriver());
    b.host.setOwn("c_off00001", { plugin: { id: off, on: false } });
    const post = b.side.methods({ localDevice: "studio" })[M.sessionPost.name]!;
    for (const kind of ["note", "message"] as const) await expect((async () => post({ id: "c_off00001", kind, text: "x" }, { caller: aPlugin }))()).rejects.toThrow(`c_off00001 has ${off} turned off, so nothing was sent`);
    expect(b.host.history("c_off00001").filter((r) => r.type === "input")).toEqual([]);
    await b.shutdown();
  });

  test("session.history pages back from the newest events; a plugin never reads a card's sealed parts", async () => {
    const { b, call } = await setup();
    for (const text of ["one", "two", "three"]) {
      await call(M.sessionSend, { id: "b_alpha", message: { text, clientMessageId: text } });
      await flush();
      const d = b.drivers.for("b_alpha");
      d.emit({ type: "approval_requested", callId: `call_${text}`, toolName: "Bash", summary: `rm ${text}` });
      d.end({ text: `done ${text}` });
      await flush();
    }
    const last = await call(M.sessionHistory, { id: "b_alpha", limit: 2 });
    expect(last.events.map((e) => e.type)).toEqual(["approval_requested", "turn_completed"]);
    expect(last.hasMore).toBe(true);
    const all = await call(M.sessionHistory, { id: "b_alpha", limit: 500 });
    expect(all.hasMore).toBe(false);
    expect(all.events.map((e) => e.type)).toEqual([
      "assistant_message", // the greeting
      ...["one", "two", "three"].flatMap(() => ["user_message", "turn_started", "approval_requested", "turn_completed"]),
    ]);
    const before = await call(M.sessionHistory, { id: "b_alpha", before: Number(last.events[0]!.seq), limit: 3 });
    expect(before.events.map((e) => e.type)).toEqual(["turn_completed", "user_message", "turn_started"]);
    expect(before.hasMore).toBe(true);
    const plugin = await call(M.sessionHistory, { id: "b_alpha", limit: 500 }, aPlugin);
    expect(plugin.events.filter((e) => e.type === "approval_requested").every((e) => e.summary === undefined)).toBe(true);
    expect(all.events.filter((e) => e.type === "approval_requested").every((e) => typeof e.summary === "string")).toBe(true);
    await b.shutdown();
  });

  test("session.attach with no `since` streams from now; with one, replays a page at a time, then streams live until detach", async () => {
    const { b, call } = await setup();
    const got: WireEvent[] = [];
    const stream = { send: (e: WireEvent) => got.push(e), follows: new Map<string, Unsubscribe>() };
    const attached = await call(M.sessionAttach, { id: "b_alpha" }, theUser, { stream });
    expect(got).toEqual([]);
    expect(attached.lastSeq).toBe(b.host.length("b_alpha") - 1);
    await call(M.sessionSend, { id: "b_alpha", message: { text: "hi", clientMessageId: "x" } });
    await flush();
    b.drivers.for("b_alpha").emit({ type: "assistant_delta", delta: "He" });
    b.drivers.for("b_alpha").emit({ type: "thinking_delta", delta: "hm" });
    // A runtime's echo of an event the host projects itself never reaches clients.
    b.drivers.for("b_alpha").emit({ type: "user_message", threadId: "b_alpha", text: "forged", clientName: "x" });
    b.drivers.for("b_alpha").end({ text: "Hey" });
    await flush();
    expect(got.map((e) => e.type)).toEqual(["user_message", "turn_started", "turn_step", "assistant_delta", "thinking_delta", "turn_completed"]);
    await call(M.sessionDetach, { id: "b_alpha" }, theUser, { stream });
    await call(M.sessionSend, { id: "b_alpha", message: { text: "again", clientMessageId: "y" } });
    await flush();
    expect(got).toHaveLength(6);
    // A long backlog replays in pages, in order, with nothing twice.
    for (let i = 0; i < 1_200; i++) b.host.recordCore("b_alpha", { type: "assistant_message", text: `m${i}` });
    const heard: WireEvent[] = [];
    await call(M.sessionAttach, { id: "b_alpha", since: 0 }, theUser, { stream: { send: (e: WireEvent) => heard.push(e), follows: new Map() } });
    // The turn that runs says its step last (none: it answered); like every live event it is no record of the log.
    expect(heard.at(-1)).toMatchObject({ type: "turn_step", text: null });
    const replayed = heard.slice(0, -1);
    const seqs = replayed.map((e) => e.seq);
    expect(seqs).toEqual([...new Set(seqs)].sort((x, y) => x - y));
    expect(replayed.filter((e) => e.type === "assistant_message")).toHaveLength(1_201);
    expect(replayed.at(-1)).toMatchObject({ text: "m1199" });
    await b.shutdown();
  });

  test("a phone hears that its message's turn began, then that its request went out, and reads the same in the conversation's page", async () => {
    const { b, call } = await setup();
    const d = Object.assign(b.drivers.for("b_alpha"), { tellsSent: true as const });
    const live: WireEvent[] = [];
    await call(M.sessionAttach, { id: "b_alpha" }, thePhone, { stream: { send: (e: WireEvent) => { if (e.type !== "turn_step") live.push(e); }, follows: new Map() } });
    await call(M.sessionSend, { id: "b_alpha", message: { text: "hi", clientMessageId: "s" } }, thePhone);
    await flush();
    const mine = live.find((e) => e.type === "user_message")!.seq;
    const started = { type: "turn_started", messages: [mine], tellsSent: true }, out = { type: "message_delivery", messages: [mine], state: "taken" };
    expect(live.slice(-1)).toMatchObject([started]);
    d.sent(1);
    await flush();
    expect(live.slice(-2)).toMatchObject([started, out]);
    expect((await call(M.sessionHistory, { id: "b_alpha", limit: 500 }, thePhone)).events.slice(-2)).toMatchObject([started, out]);
    await b.shutdown();
  });

  test("what a bot is doing goes to the person's app and phone in words, never to the CLI or a plugin, and never into the log", async () => {
    const { b, call } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "start an OpenCode agent on ember", clientMessageId: "s" } });
    await flush();
    const d = b.drivers.for("b_alpha");
    d.emit({ type: "tool_call", threadId: "main", callId: "c1", name: "mcp__moss_core__AgentModels", argsJson: JSON.stringify({ agent: "opencode", search: "ember" }) });
    await flush();
    const streams = new Map<string, WireEvent[]>();
    for (const [name, caller] of [["app", theUser], ["phone", thePhone], ["cli", theCli], ["plugin", aPlugin]] as const) {
      const got: WireEvent[] = [];
      streams.set(name, got);
      await call(M.sessionAttach, { id: "b_alpha" }, caller, { stream: { send: (e: WireEvent) => got.push(e), follows: new Map() } });
    }
    d.emit({ type: "tool_call", threadId: "main", callId: "c2", name: "mcp__moss_core__Agent", argsJson: JSON.stringify({ worker: "opencode/meta/muse-ember", prompt: "Say hi" }) });
    d.emit({ type: "assistant_message", threadId: "main", text: "OpenCode is running." });
    await flush();
    const steps = (name: string) => streams.get(name)!.filter((e) => e.type === "turn_step").map((e) => e.text);
    // Whoever starts to follow in the middle of a turn is told the step it is at.
    for (const name of ["app", "phone"]) expect(steps(name)).toEqual(["Listing OpenCode's models", "Starting OpenCode", null]);
    expect(streams.get("phone")!.filter((e) => e.type === "turn_step").map((e) => e.told)).toEqual([{ key: "step.listingNamedModels", names: { a: "OpenCode" } }, { key: "step.startingNamed", names: { a: "OpenCode" } }, undefined]);
    for (const name of ["cli", "plugin"]) expect(steps(name)).toEqual([]);
    expect(streams.get("app")!.slice(-2).map((e) => e.type)).toEqual(["assistant_message", "turn_step"]);
    expect(TurnStepEvent.safeParse(streams.get("app")!.at(-1)).success).toBe(true);
    expect((await call(M.sessionHistory, { id: "b_alpha", limit: 500 })).events.some((e) => e.type === "turn_step")).toBe(false);
    await b.shutdown();
  });

  test("an answer is told bubble by bubble to the person's app and phone, to one that starts in the middle too, and the log has the whole", async () => {
    const { b, call } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "dinner?", clientMessageId: "s" } });
    await flush();
    const d = b.drivers.for("b_alpha");
    const streams = new Map<string, WireEvent[]>();
    const attach = async (name: string, caller: typeof theUser) => {
      const got: WireEvent[] = [];
      streams.set(name, got);
      await call(M.sessionAttach, { id: "b_alpha" }, caller, { stream: { send: (e: WireEvent) => got.push(e), follows: new Map() } });
    };
    for (const [name, caller] of [["app", theUser], ["phone", thePhone], ["cli", theCli], ["plugin", aPlugin]] as const) await attach(name, caller as typeof theUser);
    const say = (delta: string, threadId = "main") => d.emit({ type: "assistant_delta", threadId, delta });
    say("Egg fried rice.\n\nBeat");
    say("A helper's own words.\n\nMore", "call_1");
    say(" two eggs.\n\nWant");
    await flush();
    await attach("late", theUser);
    d.emit({ type: "assistant_message", threadId: "main", text: "Egg fried rice.\n\nBeat two eggs.\n\nWant a list?" });
    await flush();
    const bubbles = (name: string) => streams.get(name)!.filter((e) => e.type === "reply_bubble").map((e) => [e.first, e.text]);
    for (const name of ["app", "phone"]) expect(bubbles(name)).toEqual([[true, "Egg fried rice.\n\n"], [false, "Beat two eggs.\n\n"]]);
    expect(bubbles("late")).toEqual([[true, "Egg fried rice.\n\nBeat two eggs.\n\n"]]);
    for (const name of ["cli", "plugin"]) expect(bubbles(name)).toEqual([]);
    expect(streams.get("app")!.filter((e) => e.type === "turn_step").map((e) => e.text)).toEqual(["Thinking", "Writing", null]);
    expect(ReplyBubbleEvent.safeParse(streams.get("app")!.find((e) => e.type === "reply_bubble")).success).toBe(true);
    const log = await call(M.sessionHistory, { id: "b_alpha", limit: 500 });
    expect(log.events.some((e) => e.type === "reply_bubble")).toBe(false);
    expect(log.events.at(-1)).toMatchObject({ type: "assistant_message", text: "Egg fried rice.\n\nBeat two eggs.\n\nWant a list?" });
    await b.shutdown();
  });

  test("that the local model is being loaded is told live to whoever follows the session, a code session's window too, and never kept", async () => {
    const { b, call } = await setup();
    b.host.open({ id: "s_code", kind: "coding", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    const got = new Map<string, WireEvent[]>();
    for (const [name, id, caller] of [["window", "s_code", theUser], ["page", "s_code", aPlugin], ["phone", "s_code", thePhone], ["bot", "b_alpha", theUser], ["bot's phone", "b_alpha", thePhone]] as const) {
      const events: WireEvent[] = [];
      got.set(name, events);
      await call(M.sessionAttach, { id }, caller, { stream: { send: (e: WireEvent) => events.push(e), follows: new Map() } });
    }
    const loads = (on: boolean) => { for (const id of ["s_code", "b_alpha"]) b.host.modelLoads((s) => s === id, on); };
    loads(true);
    for (const id of ["s_code", "b_alpha"]) await call(M.sessionSend, { id, message: { text: "hi", clientMessageId: id } });
    await flush();
    loads(true);
    loads(false);
    await flush();
    const steps = (name: string) => got.get(name)!.filter((e) => e.type === "turn_step").map((e) => e.text);
    for (const name of ["window", "page"]) expect(steps(name)).toEqual(["Loading the local model", null]);
    for (const name of ["bot", "bot's phone"]) expect(steps(name)).toEqual(["Thinking", "Loading the local model", "Thinking"]);
    expect(steps("phone")).toEqual([]);
    for (const events of got.values()) expect(events.some((e) => e.type === "model_loads")).toBe(false);
    for (const id of ["s_code", "b_alpha"]) expect((await call(M.sessionHistory, { id, limit: 500 })).events.map((e) => e.type).slice(-2)).toEqual(["user_message", "turn_started"]);
    await b.shutdown();
  });

  test("a code session opened while it writes: the answer from its first word, then what comes next; nothing once it is written", async () => {
    const { b, call } = await setup();
    const d = new FakeSessionDriver({ canFold: false });
    b.host.open({ id: "s_code", kind: "coding", computer: "Studio" }, d);
    await call(M.sessionSend, { id: "s_code", message: { text: "the history", clientMessageId: "h" } });
    await flush();
    const attach = async (caller: Caller) => {
      const got: WireEvent[] = [];
      await call(M.sessionAttach, { id: "s_code" }, caller, { stream: { send: (e: WireEvent) => got.push(e), follows: new Map() } });
      return got;
    };
    const words = (got: WireEvent[]) => got.filter((e) => e.type === "reply_bubble" || e.type === "assistant_delta").map((e) => [e.type, e.text ?? e.delta]);
    const say = (delta: string, threadId = "main") => d.emit({ type: "assistant_delta", threadId, delta });
    const early = await attach(theUser);
    say("Year one. The shop ");
    say("A helper's own words.", "call_1");
    say("opened");
    await flush();
    const late = await attach(theUser), page = await attach(aPlugin);
    say(" in May.");
    await flush();
    expect(words(early).filter(([type]) => type === "reply_bubble")).toEqual([]);
    // The provider asked again is told live to the window too, and the log has nothing of it.
    b.host.retrying("s_code", { attempt: 2, maxRetries: 10, retryDelayMs: 800, status: null, message: "unknown" });
    await flush();
    for (const got of [late, page]) expect(got.at(-1)).toMatchObject({ type: "provider_retry", attempt: 2, maxRetries: 10, status: null });
    expect((await call(M.sessionHistory, { id: "s_code", limit: 500 })).events.some((e) => e.type === "provider_retry")).toBe(false);
    for (const got of [late, page]) expect(words(got)).toEqual([["reply_bubble", "Year one. The shop opened"], ["assistant_delta", " in May."]]);
    d.emit({ type: "assistant_message", threadId: "main", text: "Year one. The shop opened in May." });
    await flush();
    expect(words(await attach(theUser))).toEqual([]);
    // As MOSS's own coding agent says it: in recorded pieces, then its end with the whole.
    const piece = (text: string) => d.emit({ type: "agent_text", text, reply: "r1" });
    piece("Year two. The ");
    piece("second shop");
    await flush();
    const inPieces = await attach(aPlugin);
    piece(" too.");
    await flush();
    expect(words(inPieces)).toEqual([["reply_bubble", "Year two. The second shop"], ["assistant_delta", " too."]]);
    d.emit({ type: "agent_text_end", reply: "r1", text: "Year two. The second shop too." });
    await flush();
    expect(words(await attach(theUser))).toEqual([]);
    say("Year three");
    d.end({});
    await flush();
    expect(words(await attach(theUser))).toEqual([]);
    await b.shutdown();
  });

  test("the bubbles of an answer the person stopped stay in the conversation", async () => {
    const { b, call } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "dinner?", clientMessageId: "s" } });
    await flush();
    const d = b.drivers.for("b_alpha");
    d.emit({ type: "assistant_delta", threadId: "main", delta: "Egg fried rice.\n\nBeat two" });
    await call(M.sessionInterrupt, { id: "b_alpha" });
    await flush();
    const events = (await call(M.sessionHistory, { id: "b_alpha", limit: 500 })).events;
    expect(events.slice(-2)).toMatchObject([{ type: "assistant_message", text: "Egg fried rice." }, { type: "turn_completed" }]);
    await b.shutdown();
  });

  test("an answer cut off by the person's next message keeps its bubbles, before that message's own answer", async () => {
    const { b, call } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "dinner?", clientMessageId: "s" } });
    await flush();
    const d = b.drivers.for("b_alpha");
    d.emit({ type: "assistant_delta", threadId: "main", delta: "Egg fried rice.\n\nBeat two" });
    d.end({ reason: "interrupted", text: "" });
    await flush();
    const events = (await call(M.sessionHistory, { id: "b_alpha", limit: 500 })).events;
    expect(events.slice(-2)).toMatchObject([{ type: "assistant_message", text: "Egg fried rice." }, { type: "turn_completed" }]);
    await b.shutdown();
  });

  test("the CLI and plugins read cards without their sealed parts, and plugins get only the reply's text as it streams", async () => {
    const { b, call } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "go", clientMessageId: "g" } });
    await flush();
    const streams = new Map<string, WireEvent[]>();
    for (const [name, caller] of [["app", theUser], ["cli", theCli], ["plugin", aPlugin]] as const) {
      const got: WireEvent[] = [];
      streams.set(name, got);
      await call(M.sessionAttach, { id: "b_alpha" }, caller, { stream: { send: (e: WireEvent) => got.push(e), follows: new Map() } });
    }
    const d = b.drivers.for("b_alpha");
    d.emit({ type: "approval_requested", callId: "c1", toolName: "Bash", summary: "rm -rf build", reviewerReason: "deletes", options: [] });
    d.emit({ type: "assistant_delta", delta: "Do" });
    d.emit({ type: "thinking_delta", delta: "hm" });
    await flush();
    const card = (name: string) => streams.get(name)!.find((e) => e.type === "approval_requested")!;
    expect(card("app")).toMatchObject({ summary: "rm -rf build" });
    for (const name of ["cli", "plugin"]) expect(card(name).summary).toBeUndefined();
    expect(streams.get("app")!.map((e) => e.type)).toContain("thinking_delta");
    expect(streams.get("plugin")!.map((e) => e.type)).toEqual(["approval_requested", "assistant_delta"]);
    await b.shutdown();
  });

  test("only a client on this environment sends images, and only files it may", async () => {
    const { b, fails, home } = await setup();
    const message = { text: "look [Image #1]", clientMessageId: "i1", images: [{ n: 1, path: join(home, "user-layers", "alpha.json") }] };
    const remote = await fails(M.sessionSend, { id: "b_alpha", message }, thePhone);
    expect(remote.code).toBe(ERR.INVALID_PARAMS);
    expect(remote.message).toContain("isn't an image this device staged for this session");
    // Here, a file inside the MOSS home is no image of the user's.
    expect((await fails(M.sessionSend, { id: "b_alpha", message })).code).toBe(ERR.INVALID_PARAMS);
    expect(b.host.history("b_alpha").some((r) => r.type === "input")).toBe(false);
    await b.shutdown();
  });

  test("session.stageImage is the user's; a phone names exactly the images it staged in that session, never its own files", async () => {
    const { b, call, fails, home } = await setup();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const stage = { id: "b_alpha", mediaType: "image/png", dataBase64: png };
    expect((await fails(M.sessionStageImage, stage, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await fails(M.sessionStageImage, stage, aBot)).code).toBe(MOSS_ERR.NOT_THE_USER);
    // The bytes must be the type they say.
    expect((await fails(M.sessionStageImage, { ...stage, mediaType: "image/jpeg" }, thePhone)).code).toBe(ERR.INVALID_PARAMS);
    const { path } = await call(M.sessionStageImage, stage, thePhone);
    expect(path).toMatch(/\/images\/image_\d+\.png$/);
    const send = (n: number, p: string, clientMessageId: string) => ({ id: "b_alpha", message: { text: `look [Image #${n}]`, clientMessageId, images: [{ n, path: p }] } });
    // Another device, or the app on another computer, can't name the phone's image; nor can the phone name another's.
    const otherPhone: Caller = { kind: "user", client: "ios", device: "phone11111111111111" };
    expect((await fails(M.sessionSend, send(1, path, "p0"), otherPhone)).message).toContain("this device staged");
    const { path: appPath } = await call(M.sessionStageImage, stage);
    expect((await fails(M.sessionSend, send(1, appPath, "p1"), thePhone)).message).toContain("this device staged");
    // Its own image goes.
    await call(M.sessionSend, send(1, path, "p2"), thePhone);
    await flush();
    const input = b.host.history("b_alpha").find((r) => r.type === "input");
    expect(input?.type === "input" && input.input.from === "user" && input.input.images).toEqual([{ n: 1, path, width: 1, height: 1 }]);
    // The app here names any staged copy for this session, as before.
    await call(M.sessionSend, send(1, appPath, "p3"));
    // After a restart (new methods over the same home), the phone still names what it staged.
    const again = sessionsMethods({ home, computer: "Studio", bots: b.bots, host: b.host, clock: new FakeClock(), localDevice: "studio0000000000000" });
    await again[M.sessionSend.name]!(send(1, path, "p4"), { caller: thePhone });
    // A client off this computer that doesn't say which device it is attaches nothing.
    const nameless: Caller = { kind: "user", client: "ios" };
    const unnamed = await again[M.sessionStageImage.name]!(stage, { caller: nameless }).catch((e: unknown) => e);
    expect(unnamed instanceof MethodError && unnamed.message).toContain("says which device it is");
    const unnamedSend = await again[M.sessionSend.name]!(send(1, path, "p5"), { caller: nameless }).catch((e: unknown) => e);
    expect(unnamedSend instanceof MethodError && unnamedSend.message).toContain("says which device it is");
    // A session this computer doesn't hold isn't staged for.
    expect((await fails(M.sessionStageImage, { ...stage, id: "s_nosuch" }, thePhone)).code).toBe(ERR.NOT_FOUND);
    b.host.open({ id: "s_box", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Box", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    const here = sessionsMethods({ home: tempDir(), computer: "Studio", bots: b.bots, host: b.host, clock: new FakeClock(), localDevice: "studio0000000000000" });
    // One this computer keeps while its agent runs on another takes its pictures here (they go there with the message); a copy of
    // one that other computer keeps doesn't.
    expect(((await here[M.sessionStageImage.name]!({ ...stage, id: "s_box" }, { caller: thePhone })) as { path: string }).path).toMatch(/\/images\/image_\d+\.png$/);
    const box = await boot({ home: tempDir(), clock: new FakeClock(), computer: "Box", plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    box.host.open({ id: "c_box1", kind: "coding", computer: "Box" }, new FakeSessionDriver());
    b.host.ingest(box.host.get("c_box1")!, box.host.history("c_box1"), { from: "devbox00000000000000", late: false });
    const elsewhere = await here[M.sessionStageImage.name]!({ ...stage, id: "c_box1" }, { caller: thePhone }).catch((e: unknown) => e);
    expect(elsewhere instanceof MethodError && elsewhere.message).toContain("runs on Box");
    await box.shutdown();
    await b.shutdown();
  });

  test("a staged picture is kept with its session, not in the system's temp folder: after a restart that cleared it the message still names it; one staged there before still goes", async () => {
    const { b, home } = await setup();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const app: Caller = { kind: "user", client: "app" };
    const methods = () => sessionsMethods({ home, computer: "Studio", bots: b.bots, host: b.host, clock: new FakeClock(), localDevice: "studio0000000000000" });
    const { path } = (await methods()[M.sessionStageImage.name]!({ id: "b_alpha", mediaType: "image/png", dataBase64: png }, { caller: app })) as { path: string };
    expect(path).toBe(join(realpathSync(`${home}-received`), "b_alpha", "images", "image_1.png"));
    // What a restart does to the temp folder.
    rmSync(sessionTmpDirPath("b_alpha"), { recursive: true, force: true });
    const send = (p: string, id: string) => methods()[M.sessionSend.name]!({ id: "b_alpha", message: { text: "look [Image #1]", clientMessageId: id, images: [{ n: 1, path: p }] } }, { caller: app });
    await send(path, "k1");
    const before = stageSessionImage({ sessionId: "b_alpha", mediaType: "image/png", dataBase64: png });
    expect(before.startsWith(`${home}-received`)).toBe(false);
    await send(before, "k2");
    expect(b.host.history("b_alpha").flatMap((r) => (r.type === "input" && r.input.from === "user" ? r.input.images ?? [] : [])).map((i) => i.path)).toEqual([path, before]);
    await b.shutdown();
  });

  test("session.interrupt and session.stop are the user's; a bot's conversation is interrupted, never stopped", async () => {
    const { b, call, fails } = await setup();
    await call(M.sessionSend, { id: "b_alpha", message: { text: "go", clientMessageId: "g" } });
    await flush();
    expect((await fails(M.sessionInterrupt, { id: "b_alpha" }, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    await call(M.sessionInterrupt, { id: "b_alpha" });
    await flush();
    expect(b.drivers.for("b_alpha").interrupts).toBe(1);
    expect((await fails(M.sessionStop, { id: "b_alpha" })).code).toBe(ERR.INVALID_REQUEST);
    const run = b.bots.runSideThread("alpha", { routine: "r_1", name: "Long", text: "Long job." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    await call(M.sessionStop, { id: side.ctx.sessionId });
    expect(await run).toMatchObject({ outcome: "failed", summary: "The run was stopped." });
    expect((await call(M.sessionGet, { id: side.ctx.sessionId })).session.status).toBe("stopped");
    expect((await call(M.sessionList, { bot: "alpha", kinds: ["side-thread"] })).sessions.map((s) => s.id)).toEqual([side.ctx.sessionId]);
    await b.shutdown();
  });

  test("session.interrupt reaches the host as the person's Stop", async () => {
    const { b, call } = await setup();
    const seen: unknown[] = [];
    const interrupt = b.host.interrupt.bind(b.host);
    b.host.interrupt = (id: string, o?: { by?: "user" }) => {
      seen.push(o);
      return interrupt(id, o);
    };
    await call(M.sessionSend, { id: "b_alpha", message: { text: "go", clientMessageId: "g" } });
    await flush();
    await call(M.sessionInterrupt, { id: "b_alpha" });
    expect(seen).toEqual([{ by: "user" }]);
    await b.shutdown();
  });

  test("bot.home lists the bot's folders and rechecks the conversation's read rules on every open", async () => {
    let blocked = false;
    const { home, b, call, fails } = await setup(() => [
      "Read(~/bots/alpha/notes/private.md)",
      ...(blocked ? ["Read(~/bots/alpha/notes/trip.md)"] : []),
    ]);
    const root = botPaths(home, "alpha").root;
    for (const dir of ["notes", "agents", "memory"]) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, "memory/MEMORY.md"), "Travel notes");
    writeFileSync(join(root, "notes/trip.md"), "Train at noon");
    writeFileSync(join(root, "notes/private.md"), "Private");
    const read = (path: string) => call(M.botHome, { bot: "alpha", path });
    const listing = await read("");
    expect("entries" in listing && listing.entries.map(e => e.name)).toContain("memory");
    expect("entries" in listing && listing.entries.map(e => e.name)).not.toContain("agents");
    expect(await read("memory/MEMORY.md")).toEqual({ text: "Travel notes" });
    expect(await read("notes")).toEqual({ entries: [{ name: "trip.md", folder: false }] });
    expect(await read("notes/trip.md")).toEqual({ text: "Train at noon" });
    // Where a file is, for MOSS's main process: the same files under the same rules, of any kind.
    const place = (path: string) => call(M.botFile, { bot: "alpha", file: { path }, action: "place" });
    writeFileSync(join(root, "notes/map.png"), Buffer.from([0x89, 0x50, 0, 1]));
    expect((await fails(M.botHome, { bot: "alpha", path: "notes/map.png" })).code).toBeDefined();
    expect(await place("notes/map.png")).toEqual({ path: join(realpathSync(root), "notes/map.png") });
    expect(await place("notes/private.md")).toEqual({ why: "This file or folder is unavailable." });
    expect(await place("notes")).toEqual({ why: "This file or folder is unavailable." });
    expect(await place("../beta/notes.md")).toEqual({ why: "This file or folder is unavailable." });
    expect((await fails(M.botFile, { bot: "alpha", file: { path: "notes/trip.md" }, action: "place" }, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect([M.botFile.roles, M.botFile.windowOnly]).toEqual([["app"], true]);
    // An id of the library that names nothing here.
    expect(await call(M.botFile, { bot: "alpha", file: { library: "nothing" }, action: "place" })).toEqual({ why: "no such file" });
    rmSync(join(root, "notes/map.png"));
    blocked = true;
    expect(await place("notes/trip.md")).toEqual({ why: "This file or folder is unavailable." });
    expect(await read("notes")).toEqual({ entries: [] });
    expect((await fails(M.botHome, { bot: "alpha", path: "notes/trip.md" })).code).toBe(ERR.NOT_FOUND);
    expect((await fails(M.botHome, { bot: "alpha", path: "" }, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect(M.botHome.roles).toEqual(["app"]);
    await b.shutdown();
  });

  test("memory.list shows MEMORY.md first; memory.read stays inside the bot's memory", async () => {
    const { home, b, call, fails } = await setup();
    const dir = botPaths(home, "alpha").memory;
    mkdirSync(join(dir, "people"), { recursive: true });
    writeFileSync(join(dir, "people", "sam.md"), "Sam likes trains.");
    writeFileSync(join(dir, "a-note.md"), "A note.");
    symlinkSync(join(home, "transcripts"), join(dir, "escape"));
    const { entries } = await call(M.memoryList, { bot: "alpha" });
    // Alpha's own seeded memory (`stage.md`, what her stage is) is one of hers like any other: the user can read it,
    // change it or delete it.
    expect(entries.map((e) => e.path)).toEqual(["MEMORY.md", "a-note.md", "people/sam.md", "stage.md"]);
    expect(await call(M.memoryRead, { bot: "alpha", path: "people/sam.md" })).toEqual({ text: "Sam likes trains." });
    expect((await fails(M.memoryRead, { bot: "alpha", path: "../user-layers/alpha.json" })).code).toBe(ERR.INVALID_PARAMS);
    expect((await fails(M.memoryRead, { bot: "alpha", path: "escape/alpha/bot.json" })).code).toBe(ERR.INVALID_PARAMS);
    expect((await fails(M.memoryRead, { bot: "alpha", path: "missing.md" })).code).toBe(ERR.NOT_FOUND);
    expect((await fails(M.memoryList, { bot: "nobody" })).code).toBe(ERR.NOT_FOUND);
    await b.shutdown();
  });

  test("a phone reads a bot's memory, of the bots in its list, while it is paired", async () => {
    let paired = true;
    const { home, b, call, fails } = await setup(undefined, () => paired);
    const dir = botPaths(home, "alpha").memory;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a-note.md"), "A note.");
    expect((await call(M.memoryList, { bot: "alpha" }, thePhone)).entries.map((e) => e.path)).toContain("a-note.md");
    expect(await call(M.memoryRead, { bot: "alpha", path: "a-note.md" }, thePhone)).toEqual({ text: "A note." });
    // One whose folder is still there, but which is in nobody's list.
    mkdirSync(botPaths(home, "gone").memory, { recursive: true });
    writeFileSync(join(botPaths(home, "gone").memory, "MEMORY.md"), "Old");
    expect((await fails(M.memoryList, { bot: "gone" }, thePhone)).code).toBe(ERR.NOT_FOUND);
    expect((await fails(M.memoryRead, { bot: "gone", path: "MEMORY.md" }, thePhone)).code).toBe(ERR.NOT_FOUND);
    paired = false;
    expect((await fails(M.memoryList, { bot: "alpha" }, thePhone)).message).toContain("isn't paired");
    await b.shutdown();
  });
});


describe("session.links", () => {
  test("the person hears every pair; a plugin only those whose both ends it may read; another caller nothing", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const b = await boot({ home, clock, plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    const caps: Record<string, string[]> = { weather: ["sessions.read"], both: ["sessions.read", "conversation.read"] };
    const methods = sessionsMethods({ home, computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000", capabilitiesOf: (id) => caps[id] ?? [] });
    b.host.open({ id: "s_a", kind: "coding", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    b.host.open({ id: "s_b", kind: "coding", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    await b.host.deliver("s_b", { from: "session", session: "s_a", text: "hello" });
    await b.host.deliver("b_alpha", { from: "session", session: "s_a", text: "to the bot" });
    const links = async (caller: Caller, since?: number) => M.sessionLinks.result.parse(await methods[M.sessionLinks.name]!(since === undefined ? {} : { since }, { caller }));
    expect((await links(theUser)).pairs.map((p) => p.to.session).sort()).toEqual(["b_alpha", "s_b"]);
    expect((await links(aPlugin)).pairs.map((p) => p.to.session)).toEqual(["s_b"]);
    expect((await links({ kind: "plugin", pluginId: "both" })).pairs.length).toBe(2);
    expect(await links(aBot)).toEqual({ pairs: [], links: [] });
    expect((await links(theUser, clock.now())).links).toEqual([]);
    await b.shutdown();
  });
});
