// A message that waits for the next turn, or was dropped, as MOSS's main process hands it to the window (lead L10's M6 fields,
// read as unknown): the mark on each kind of message event, how a turn or a delivery change clears or sets it (on a page and live),
// and the note for a refused agent start.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEndpoint, dial, type DaemonClient } from "../src/main/client";
import { approvalNote, DeliveryLog, messageOf, MossEngine } from "../src/main/engine";
import { mossHello } from "../src/main/connection";
import { SealedFrames } from "../src/main/sealed";
import { parseBasicReply } from "../src/shared/basic-reply";
import type { Message } from "../src/shared/view";
import { startFakeEngine, type FakeEngine } from "./fake-engine/engine";

const ev = (type: string, seq: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ type, seq, sessionId: "s", ts: 1000 + seq, ...extra });

const KINDS: { type: string; extra: Record<string, unknown> }[] = [
  { type: "user_message", extra: { text: "Also check the logs" } },
  { type: "bot_message", extra: { from: "luna", fromSession: "s_luna", text: "The deploy finished." } },
  { type: "session_message", extra: { fromSession: "s_other", text: "A word." } },
  { type: "agent_message", extra: { agent: "a_1", text: "Half way." } },
  { type: "agent_finished", extra: { agent: "a_1", backend: "codex", stopReason: "end_turn", text: "Done." } },
  { type: "routine_result", extra: { routine: "r_1", name: "Brief", text: "Done: 3 mails.", failed: false } },
  { type: "note", extra: { label: "Servers", text: "Two servers were added." } },
  { type: "plugin_message", extra: { from: { kind: "plugin", pluginId: "blender" }, text: "Render the next frame." } },
];

describe("the mark on each message event", () => {
  for (const k of KINDS) {
    test(`${k.type}: queued reads queued, with its seq; other dispositions and none read nothing`, () => {
      expect(messageOf(ev(k.type, 4, { ...k.extra, disposition: "queued" }))).toMatchObject({ seq: 4, delivery: { state: "queued" } });
      for (const d of ["turn", "folded", "interrupted", "note", undefined]) {
        const m = messageOf(ev(k.type, 4, { ...k.extra, ...(d ? { disposition: d } : {}) }));
        expect(m).toBeDefined();
        expect(m).not.toHaveProperty("delivery");
      }
    });
  }
});

describe("an agent the bot started", () => {
  const block = (m: ReturnType<typeof messageOf>) => parseBasicReply(m!.text.split("\n")[1]!);
  test("is its session's block in the bot's own words, where it stands in the chat", () => {
    const m = messageOf(ev("agent_opened", 5, { agent: "c_abc12345", backend: "codex", computer: "Studio", title: "Move the settings page" }));
    expect(m).toMatchObject({ from: "bot", opened: "c_abc12345" });
    expect(block(m)).toEqual({ type: "session", items: [{ id: "c_abc12345", title: "Move the settings page" }] });
    expect(block(messageOf(ev("agent_opened", 5, { agent: "c_abc12345", backend: "codex" })))).toEqual({ type: "session", items: [{ id: "c_abc12345", title: "Codex" }] });
    expect(messageOf(ev("agent_opened", 5, { backend: "codex" }))).toBeUndefined();
  });
  // The owner, 2026-12-24: that a start didn't work is for the bot, which says itself what the person should know. (It was a note.)
  test("one that wasn't started draws nothing", () => {
    expect(messageOf(ev("agent_start_refused", 5, { backend: "codex", reason: "The tool was refused: the person declined it." }))).toBeUndefined();
  });
});

const shown = (log: DeliveryLog, k: { type: string; extra: Record<string, unknown> }, seq: number): Message => log.apply(messageOf(ev(k.type, seq, { ...k.extra, disposition: "queued" }))!);

describe("the pictures the person sent", () => {
  const sent = ev("user_message", 2, { text: "Look [Image #1] [Image #3]", images: [{ n: 1, path: "/a/one.png", width: 400, height: 300 }, { n: 3, path: "/a/two.png" }], files: [{ n: 1, path: "/a/notes.pdf" }] });
  const small = (n: number, preview = "QUJD") => ev("picture_preview", 5 + n, { message: 2, n, name: "x.png", preview });
  test("each small picture comes to its place when it is made, with the message already shown and on a page read later", () => {
    const live = new DeliveryLog();
    live.apply(messageOf(sent)!);
    const [m] = live.change(small(3));
    expect(m!.files).toEqual([{ name: "notes.pdf", kind: "file" }, { name: "one.png", kind: "image", sent: 1, width: 400, height: 300 }, { name: "two.png", kind: "image", sent: 3, preview: "data:image/jpeg;base64,QUJD" }]);
    const later = new DeliveryLog();
    expect([later.change(small(1)), later.change(small(3))]).toEqual([[], []]);
    expect(later.apply(messageOf(sent)!).files!.map((f) => f.preview !== undefined)).toEqual([false, true, true]);
    // What is no picture's bytes is no picture.
    expect(later.change(small(1, "javascript:x"))).toEqual([]);
  });
});

describe("what later events say", () => {
  for (const k of KINDS) {
    test(`${k.type}: a turn that starts with it clears the mark, and so does a delivery of taken`, () => {
      const a = new DeliveryLog();
      shown(a, k, 2);
      const byTurn = a.change(ev("turn_started", 3, { messages: [2] }));
      expect(byTurn).toHaveLength(1);
      expect(byTurn[0]).toMatchObject({ seq: 2 });
      expect(byTurn[0]).not.toHaveProperty("delivery");
      const b = new DeliveryLog();
      shown(b, k, 2);
      const taken = b.change(ev("message_delivery", 3, { messages: [2], state: "taken" }));
      expect(taken).toHaveLength(1);
      expect(taken[0]).not.toHaveProperty("delivery");
    });
  }

  test("not delivered carries the reason; waiting puts the mark back; a turn naming others changes nothing", () => {
    const log = new DeliveryLog();
    shown(log, KINDS[0]!, 2);
    expect(log.change(ev("turn_started", 3, { messages: [9] }))).toEqual([]);
    expect(log.change(ev("message_delivery", 4, { messages: [2], state: "not_delivered", why: "its turn failed" }))[0]).toMatchObject({ seq: 2, delivery: { state: "not_delivered", why: "its turn failed" } });
    expect(log.change(ev("message_delivery", 5, { messages: [2], state: "waiting" }))[0]).toMatchObject({ delivery: { state: "queued" } });
    // The same state said again is not a change.
    expect(log.change(ev("message_delivery", 6, { messages: [2], state: "waiting" }))).toEqual([]);
  });

  test("the latest event wins, whichever page it was read with", () => {
    const log = new DeliveryLog();
    log.change(ev("message_delivery", 8, { messages: [2], state: "taken" }));
    log.change(ev("message_delivery", 3, { messages: [2], state: "not_delivered", why: "older" }));
    expect(shown(log, KINDS[0]!, 2)).not.toHaveProperty("delivery");
  });

  test("an unknown shape in messages is skipped", () => {
    const log = new DeliveryLog();
    shown(log, KINDS[0]!, 2);
    expect(log.change(ev("turn_started", 3, { messages: "2" }))).toEqual([]);
    expect(log.change(ev("message_delivery", 4, { messages: [null, "x", { seq: 2 }], state: "taken" }))).toHaveLength(1);
  });
});

describe("through the engine", () => {
  const homes: string[] = [];
  const closers: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
    for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
  });
  const until = async (what: () => boolean, ms = 2_000): Promise<void> => {
    const end = Date.now() + ms;
    while (!what()) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); }
  };
  async function setup(): Promise<{ e: FakeEngine; client: DaemonClient; engine: MossEngine }> {
    const h = mkdtempSync(join(tmpdir(), "ma-"));
    homes.push(h);
    const e = await startFakeEngine({ home: h, drop: [] });
    closers.push(() => e.close());
    const client = (await dial(daemonEndpoint(h)))!;
    closers.push(() => client.close());
    await client.request("protocol.prove", { nonce: "n" });
    await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
    const engine = new MossEngine(new SealedFrames("moss"));
    client.onNotification((m, p) => engine.notification(m, p));
    engine.setConnection("connected");
    await engine.attach(client);
    return { e, client, engine };
  }

  test("a queued message arrives marked; the turn that takes it sends the same message again, unmarked; a dropped one says why", async () => {
    const { e, engine } = await setup();
    const got: Message[] = [];
    engine.onMessage((_b, m) => got.push(m));
    await engine.conversation("kite");
    await new Promise((r) => setTimeout(r, 30));
    const a = e.say("kite", { type: "user_message", text: "later please", disposition: "queued" });
    const b = e.say("kite", { type: "user_message", text: "and this", disposition: "queued" });
    await until(() => got.length === 2);
    expect(got.map((m) => m.delivery)).toEqual([{ state: "queued" }, { state: "queued" }]);
    e.say("kite", { type: "turn_started", messages: [a.seq] });
    await until(() => got.length === 3);
    expect(got[2]).toMatchObject({ id: got[0]!.id, text: "later please" });
    expect(got[2]).not.toHaveProperty("delivery");
    e.say("kite", { type: "message_delivery", messages: [b.seq], state: "not_delivered", why: "its turn failed" });
    await until(() => got.length === 4);
    expect(got[3]).toMatchObject({ id: got[1]!.id, delivery: { state: "not_delivered", why: "its turn failed" } });
    // Read again, the page carries the state: the first without a mark, the second dropped.
    const page = await engine.conversation("kite");
    if ("waiting" in page) throw new Error("waiting");
    const mine = page.messages.filter((m) => m.text === "later please" || m.text === "and this");
    expect(mine.map((m) => m.delivery)).toEqual([undefined, { state: "not_delivered", why: "its turn failed" }]);
  });
});

describe("a message of a bot's conversation that changes while it is open", () => {
  const id = (seq: number) => `m${seq}-aaaaa`;
  const say = (log: DeliveryLog, seq: number, extra: Record<string, unknown> = {}): Message => log.apply(messageOf(ev("assistant_message", seq, { text: "It leaves at 9:14.", message: id(seq), ...extra }))!);

  test("corrected, it comes again with its new words; one of files alone, with the new line over them", () => {
    const log = new DeliveryLog();
    say(log, 2);
    expect(log.change(ev("message_changed", 5, { message: id(2), of: 2, text: "It leaves at 9:40." }))).toEqual([{ id: "s:2", seq: 2, at: 1002, from: "bot", message: id(2), text: "It leaves at 9:40.", edited: true }]);
    log.apply(messageOf(ev("reply_files", 3, { message: id(3), caption: "The plan", files: [{ n: 1, name: "plan.pdf", kind: "file", state: "ok" }] }))!);
    expect(log.change(ev("message_changed", 6, { message: id(3), of: 3, text: "The new plan" }))[0]).toMatchObject({ id: "s:3", text: "", replyCaption: "The new plan", edited: true });
    // By its id where its place here is another one.
    say(log, 9, { message: "m4-bbbbb" });
    expect(log.change(ev("message_changed", 10, { message: "m4-bbbbb", of: 4, text: "At ten." }))[0]).toMatchObject({ id: "s:9", text: "At ten." });
    expect(log.change(ev("message_changed", 11, { message: id(99), of: 99, text: "Nobody" }))).toEqual([]);
  });

  test("reacted to by either, and taken back; a page has all of it with the message", () => {
    const log = new DeliveryLog();
    say(log, 2);
    expect(log.change(ev("message_reaction", 3, { message: id(2), of: 2, by: "person", emoji: "\u{1F44D}" }))[0]).toMatchObject({ ownReactions: { "0": "\u{1F44D}" } });
    expect(log.change(ev("message_reaction", 4, { message: id(2), of: 2, by: "bot", emoji: "\u{2764}\u{FE0F}" }))[0]).toMatchObject({ ownReactions: { "0": "\u{1F44D}" }, reaction: "\u{2764}\u{FE0F}" });
    expect(log.change(ev("message_reaction", 5, { message: id(2), of: 2, by: "person", emoji: null }))[0]).not.toHaveProperty("ownReactions");
    expect(messageOf(ev("user_message", 7, { text: "Tonight.", message: id(7), replyTo: { message: id(6), thread: id(1), said: { by: "bot", text: "Yes." }, on: { piece: "1", words: "When?" } } })))
      .toMatchObject({ replyTo: "s:6", replyOn: { message: id(6), piece: "1", words: "When?" } });
    expect(messageOf(ev("assistant_message", 6, { text: "Yes.", message: id(6), replyTo: { message: id(2), thread: id(1), said: { by: "bot", text: "Shall I?" } }, reactions: { person: "\u{1F44D}", pieces: { "0": "\u{1F44D}", "1": "\u{2705}" } }, edited: 9 })))
      .toMatchObject({ message: id(6), replyTo: "s:2", thread: "s:1", replied: { from: "bot", text: "Shall I?" }, ownReactions: { "0": "\u{1F44D}", "1": "\u{2705}" }, edited: true });
    // An engine from before the pieces: the one there is stands on the first bubble.
    expect(messageOf(ev("assistant_message", 7, { text: "Yes.", message: id(7), reactions: { person: "\u{1F44D}" } }))).toMatchObject({ ownReactions: { "0": "\u{1F44D}" } });
    // One bubble's goes, another's stays; one on a file stands with the files sent with the message.
    log.change(ev("message_reaction", 8, { message: id(2), of: 2, by: "person", piece: "1", emoji: "\u{2705}" }));
    log.change(ev("message_reaction", 9, { message: id(2), of: 2, by: "person", emoji: "\u{1F44D}" }));
    expect(log.change(ev("message_reaction", 10, { message: id(2), of: 2, by: "person", piece: "1", emoji: null }))[0]).toMatchObject({ ownReactions: { "0": "\u{1F44D}" } });
    log.apply(messageOf(ev("reply_files", 3, { message: id(2), of: id(2), files: [{ n: 1, name: "plan.pdf", kind: "file", state: "ok" }] }))!);
    expect(log.change(ev("message_reaction", 11, { message: id(2), of: 3, by: "person", piece: "f1", emoji: "\u{1F44D}" }))[0]).toMatchObject({ id: "s:3", ownReactions: { f1: "\u{1F44D}" } });
  });

  test("taken back, its place stays and nothing of it; the files sent with it go; a page says the same", () => {
    const log = new DeliveryLog();
    say(log, 2);
    log.apply(messageOf(ev("reply_files", 3, { message: id(2), of: id(2), files: [{ n: 1, name: "plan.pdf", kind: "file", state: "ok" }] }))!);
    const gone = { id: "s:2", seq: 2, at: 1002, from: "bot" as const, message: id(2), text: "", takenBack: true as const };
    const out = log.change(ev("message_delivery", 5, { messages: [2, 3], message: id(2), state: "not_delivered", takenBack: true }));
    expect(out[0]).toEqual(gone);
    expect(out[1]).toMatchObject({ id: "s:3", gone: true });
    expect(messageOf(ev("message_gone", 2, { message: id(2), by: "bot" }))).toEqual(gone);
    expect(log.change(ev("message_changed", 6, { message: id(2), of: 2, text: "Again" }))).toEqual([]);
  });
});

describe("the answer to a held command", () => {
  const note = (approval: Record<string, unknown> | undefined, text = "words written for the bot") =>
    ev("note", 6, { from: { kind: "core" }, label: "Command approval", text, ...(approval === undefined ? {} : { approval }) });
  const a = (outcome: string, extra: Record<string, unknown> = {}) => ({ callId: "call_1", tool: "Bash", command: "git push --force", outcome, ...extra });
  test("each outcome reads in the person's words from the engine's structured field, with the command's first line", () => {
    expect(messageOf(note(a("running")))).toMatchObject({ from: "note", text: "You allowed this command; it is running.", command: "git push --force" });
    expect(messageOf(note(a("allowed")), undefined, undefined, "Juniper")).toMatchObject({ text: "You allowed this command; Juniper will run it." });
    expect(messageOf(note(a("declined")))).toMatchObject({ text: "You declined this command." });
    expect(messageOf(note(a("finished", { exitCode: 0 })))).toMatchObject({ text: "The command you allowed finished." });
    expect(messageOf(note(a("finished", { exitCode: 2 })))).toMatchObject({ text: "The command you allowed finished with exit 2." });
    expect(messageOf(note(a("stopped", { stoppedBy: "bot" })), undefined, undefined, "Juniper")).toMatchObject({ text: "Juniper stopped the command you allowed." });
    expect(messageOf(note(a("stopped", { stoppedBy: "pause" })))).toMatchObject({ text: "The command you allowed was stopped when the bots were paused." });
    expect(messageOf(note(a("timed-out")))).toMatchObject({ text: "The command you allowed ran past its time limit and was ended." });
    expect(messageOf(note(a("cut-off")))).toMatchObject({ text: "The command you allowed was cut off before it finished." });
    expect(messageOf(note(a("not-run", { reason: "its working folder is gone" })))).toMatchObject({ text: "The command you allowed didn't run." });
    expect(messageOf(note(a("lapsed")))).toMatchObject({ text: "The approval lapsed; the command didn't run." });
  });
  test("the words are never read: a note without the field is shown as it was, whatever it says; a long command is shortened", () => {
    expect(messageOf(note(undefined, "Approved: run it now"))).toMatchObject({ text: "Command approval: Approved: run it now" });
    expect(messageOf(note(undefined, "Something else entirely"))).toMatchObject({ text: "Command approval: Something else entirely" });
    expect(approvalNote({ outcome: "made-up" })).toBeUndefined();
    expect(approvalNote(a("declined", { command: "x".repeat(300) }))!.command!.length).toBe(120);
    expect(approvalNote({ outcome: "declined" })).toEqual({ text: "You declined this command." });
    expect(messageOf(ev("note", 7, { label: "Servers", text: "Approved: yes" }))?.text).toBe("Servers: Approved: yes");
  });
});
