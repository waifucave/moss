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

describe("the refused agent start", () => {
  test("is a note: the backend, then the reason", () => {
    expect(messageOf(ev("agent_start_refused", 5, { backend: "codex", reason: "The tool was refused: the person declined it." }))).toMatchObject({ from: "note", text: "Codex wasn't started: The tool was refused: the person declined it." });
  });
  test("with no reason it draws nothing", () => {
    expect(messageOf(ev("agent_start_refused", 5, { backend: "codex" }))).toBeUndefined();
    expect(messageOf(ev("agent_start_refused", 5, { backend: "codex", reason: "  " }))).toBeUndefined();
  });
});

const shown = (log: DeliveryLog, k: { type: string; extra: Record<string, unknown> }, seq: number): Message => log.apply(messageOf(ev(k.type, seq, { ...k.extra, disposition: "queued" }))!);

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

describe("the answer to a held command", () => {
  const fence = (c: string) => `\`\`\`sh\n${c}\n\`\`\``;
  const note = (text: string) => ev("note", 6, { from: { kind: "core" }, label: "Command approval", text });
  test("allowed, declined and lapsed read in the person's words, with the command's first line", () => {
    const run = `Approved: run it now; this approval is for exactly this command in this folder, once. It has not run yet: call Bash again with exactly this command (within 24 hours) and it runs without asking:\n${fence("git push\n  --force")}`;
    expect(messageOf(note(run), undefined, undefined, "Juniper")).toMatchObject({ from: "note", text: "You allowed this command; Juniper will run it.", command: "git push" });
    expect(messageOf(note(`The person declined your Bash command; it did not run:\n${fence("rm -rf x")}`))).toMatchObject({ text: "You declined this command.", command: "rm -rf x" });
    expect(messageOf(note(`The approval for your Bash command lapsed unused; it did not run. Ask again if you still need it:\n${fence("make")}`))).toMatchObject({ text: "The approval lapsed; the command didn't run.", command: "make" });
  });
  test("a long command is shortened; one with no block says the words alone; any other wording or label is shown as it was", () => {
    const long = approvalNote(`The person declined your Bash command; it did not run:\n${fence("x".repeat(300))}`)!;
    expect(long.command!.length).toBe(120);
    expect(approvalNote("Approved: run it.")).toEqual({ text: "You allowed this command; the bot will run it." });
    expect(approvalNote("Something else entirely")).toBeUndefined();
    expect(messageOf(note("Something else entirely"))).toMatchObject({ text: "Command approval: Something else entirely" });
    expect(messageOf(ev("note", 7, { label: "Servers", text: "Approved: yes" }))?.text).toBe("Servers: Approved: yes");
  });
});
