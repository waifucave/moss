// The wire (../wire.ts): every record a session's log can hold projects onto an event the protocol's schemas accept,
// in order, with the envelope and the lease epoch; sealed card parts never reach a plugin.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossSessionEvent, SessionEvent, UserMessageEvent, UserMessageStamp } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { SessionRecord } from "../../contracts/session-host";
import { crashNoticeText } from "../../plugin-host/crash-notice";
import { PACKING_LABEL, packingWords } from "../../agents/move-list";
import { arrivedWords, chatArrivedWords, projectArrivedWords } from "../../agents/moves";
import { connectedText, setUpAwayText } from "../../registry/suggest";
import { HANDBACK_LABEL, pageOpenedText, tabClosedWhileHeldText, tabGivenBackText, tabTakenText } from "../../browser/handback";
import { SCREEN_LABEL, screenGivenBackText, screenTakenText } from "../../screen/bot-screen";
import { DurableSessionHost } from "../durable-host";
import { projectRecord, projectRecords, WIRE_EVENT_TYPES } from "../wire";
import { planNearlyUsedWords } from "../../bots/own-work";
import { WAITING_TEXT } from "../../local-model/offline";
import { cutRulesText } from "../atomic-file";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

/** The inherited user message, with the stamp MOSS adds (§6.4). */
const StampedUserMessage = UserMessageEvent.extend(UserMessageStamp.shape);

function parseWire(event: Record<string, unknown>): void {
  if (event.type === "user_message") {
    StampedUserMessage.parse(event);
    return;
  }
  const moss = MossSessionEvent.safeParse(event);
  if (moss.success) return;
  SessionEvent.parse(event);
}

describe("projecting a session's log", () => {
  test("a conversation with every kind of input projects onto events the protocol accepts, records without one left out", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-d-wire-"));
    homes.push(home);
    const clock = new FakeClock();
    const host = new DurableSessionHost({ home, clock, epoch: () => 7 });
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", { text: "Look at [Image #1]", device: "studio0000000000000", sentAt: clock.now(), clientMessageId: "c1", images: [{ n: 1, path: "/tmp/a.png" }] });
    await flush();
    d.emit({ type: "tool_call", callId: "call_1", name: "Bash", argsJson: "{\"command\":\"ls\"}" });
    d.emit({ type: "tool_result", callId: "call_1", output: "a.txt", isError: false });
    d.emit({ type: "turn_usage", model: "anthropic/claude-sonnet-5-5", inputTokens: 10, outputTokens: 2 });
    await host.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "b_pack--luna", text: "Deploy done." });
    await host.deliver("b_alpha", { from: "agent", agent: "a_1", text: "Tests pass." });
    await host.deliver("b_alpha", { from: "routine", routine: "r_1", name: "Morning", sideThread: "t_1", text: "3 issues" });
    await host.deliver("b_alpha", { from: "plugin", pluginId: "blender", text: "Render frame 2", app: { callId: "call_7" } });
    await host.deliver("b_alpha", { from: "note", label: "Forecast", text: "Rain", by: { kind: "plugin", pluginId: "weather" } });
    await host.deliver("b_alpha", { from: "task-notification", agent: "a_1", backend: "claude-code", stopReason: "end_turn", text: "Done.", transcript: "bots/alpha/agents/a_1/acp.ndjson", usage: { inputTokens: 5, outputTokens: 1 } });
    d.emit({ type: "assistant_message", text: "All set." });
    d.end({ text: "All set.", usage: { inputTokens: 40, outputTokens: 8 } });
    await flush();
    const records = host.history("b_alpha");
    const events = projectRecords(records, { kind: "bot", botsOwn: true });
    for (const e of events) parseWire(e);
    // What the person's chat is given of it: not what is said to the bot alone.
    expect(projectRecords(records, { kind: "bot" })).toEqual(events.filter((e) => !["bot_message", "agent_message", "agent_finished", "note"].includes(e.type)));
    expect(events.map((e) => e.type)).toEqual([
      "user_message", "turn_started", "tool_call", "tool_result", "bot_message", "agent_message",
      "plugin_message", "note", "agent_finished", "assistant_message", "turn_completed",
    ]);
    expect(events.every((e) => e.epoch === 7 && e.sessionId === "b_alpha")).toBe(true);
    expect(events[0]).toMatchObject({ device: "studio0000000000000", sentAt: clock.now(), images: [{ n: 1, path: "/tmp/a.png" }] });
    expect(events.at(-1)).toMatchObject({ stopReason: "end_turn", inputTokens: 40, outputTokens: 8 });
    // Status records reach clients as `session_changed`; `turn_usage` is the usage counter's.
    expect(records.filter((r) => r.type === "status").map((r) => projectRecord(r, { kind: "bot" }))).toEqual([undefined, undefined, undefined]);
    expect(WIRE_EVENT_TYPES.has("turn_usage")).toBe(false);
  });

  test("a saved refusal reopens with the current remedy and keeps the original log intact", () => {
    const detail = "messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true.";
    const message = "Anthropic refused this message. Try again, or choose another model. Anthropic said: " + detail;
    const record: SessionRecord = { type: "driver", seq: 4, sessionId: "b_alpha", ts: 1, event: { type: "agent_error", code: "bad_request", message, detail: "private echo" } };
    const shown = projectRecord(record, { kind: "bot" });
    expect(shown).toMatchObject({ type: "agent_error", code: "malformed_request", detail });
    expect(shown?.message).toContain("Nothing was lost");
    expect(shown?.message).not.toMatch(/refused|tool_result|Try again/);
    expect(record.event.message).toBe(message);
    expect(projectRecord({ ...record, event: { type: "assistant_message", text: message } }, { kind: "bot" })?.text).toBe(message);
  });

  test("a failure's own words for the person are drawn where there are any", () => {
    const at = { type: "input" as const, disposition: "note" as const, seq: 0, sessionId: "b_alpha", ts: 1 };
    const report = { ...at, input: { from: "task-notification", agent: "s_1", backend: "moss-code", stopReason: "error", text: "HTTP 529 — {}", said: "Anthropic is busy.", transcript: "agents/s_1/acp.ndjson" } } as SessionRecord;
    expect(projectRecord(report, { kind: "side-thread" })).toMatchObject({ type: "agent_finished", text: "Anthropic is busy." });
  });

  test("a routine's input is the run's instructions in its side thread, and its result in the conversation", () => {
    const record: SessionRecord = { type: "input", disposition: "turn", seq: 0, sessionId: "t_1", ts: 1, input: { from: "routine", routine: "r_1", name: "Nightly backup", sideThread: "t_1", text: "Back up the photos." } };
    expect(projectRecord(record, { kind: "side-thread" })).toEqual({ type: "note", seq: 0, sessionId: "t_1", ts: 1, from: { kind: "core" }, label: "Nightly backup", text: "Back up the photos.", disposition: "turn" });
    // One an older MOSS posted as it was is shown to nobody. A report projects under its own type, which clients do not draw, with when it ended.
    expect(projectRecord(record, { kind: "bot" })).toBeUndefined();
    const notice: SessionRecord = { type: "input", disposition: "turn", seq: 2, sessionId: "b_alpha", ts: 3, input: { from: "routine", routine: "r_1", name: "Nightly backup", sideThread: "t_1", text: "Backed up.", failed: false, notify: true, at: 3 } };
    const projected = projectRecord(notice, { kind: "bot" })!;
    expect(projected).toMatchObject({ type: "routine_notification", routine: "r_1", name: "Nightly backup", sideThread: "t_1", text: "Backed up.", failed: false, at: 3 });
    parseWire(projected);
  });

  test("a turn's end maps onto the inherited stop reasons", () => {
    const end = (reason: "end_turn" | "refusal" | "interrupted" | "cancelled" | "stopped" | "failed") =>
      projectRecord({ type: "turn_ended", seq: 1, sessionId: "s", ts: 1, end: { reason } }, { kind: "bot" })?.stopReason;
    expect(["end_turn", "refusal", "interrupted", "cancelled", "stopped", "failed"].map((r) => end(r as never))).toEqual(["end_turn", "end_turn", "aborted", "aborted", "aborted", "error"]);
  });

  test("a plugin reader never gets a card's sealed parts", () => {
    const record: SessionRecord = {
      type: "driver", seq: 3, sessionId: "b_alpha", ts: 1,
      event: { type: "approval_requested", callId: "call_2", toolName: "Bash", summary: "rm -rf build", reviewerReason: "deletes files" },
    };
    expect(projectRecord(record, { kind: "bot" })).toMatchObject({ summary: "rm -rf build", reviewerReason: "deletes files" });
    const forPlugin = projectRecord(record, { kind: "bot", sealed: true })!;
    expect(forPlugin.summary).toBeUndefined();
    expect(forPlugin.reviewerReason).toBeUndefined();
    expect(forPlugin).toMatchObject({ type: "approval_requested", callId: "call_2", toolName: "Bash" });
  });
});

describe("how a message stands, as clients read it (lead L10, M6)", () => {
  const hostOf = () => {
    const home = mkdtempSync(join(tmpdir(), "moss-d-wire-"));
    homes.push(home);
    const clock = new FakeClock();
    return { host: new DurableSessionHost({ home, clock, epoch: () => 1 }), clock };
  };
  const seqOf = (events: readonly Record<string, unknown>[], text: string) => events.find((e) => e.text === text)!.seq as number;

  test("each message says whether it started a turn, joined the running one or waits for the next, and a turn names what it takes", async () => {
    const { host, clock } = hostOf();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", { text: "Start", device: "studio0000000000000", sentAt: clock.now(), clientMessageId: "c1" });
    await flush();
    await host.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "b_pack--luna", text: "Joined" });
    await host.deliver("b_alpha", { from: "note", label: "Forecast", text: "Joined note", by: { kind: "plugin", pluginId: "weather" } });
    d.end();
    await flush();
    await host.deliver("b_alpha", { from: "note", label: "Forecast", text: "Waiting note", by: { kind: "plugin", pluginId: "weather" } });
    await host.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "b_pack--luna", text: "Starts one" });
    await flush();
    const events = projectRecords(host.history("b_alpha"), { kind: "bot", botsOwn: true });
    for (const e of events) parseWire(e);
    const of = (text: string) => events.find((e) => e.text === text)!.disposition;
    expect(["Start", "Joined", "Joined note", "Waiting note", "Starts one"].map(of)).toEqual(["turn", "folded", "folded", "note", "turn"]);
    const starts = events.filter((e) => e.type === "turn_started").map((e) => e.messages);
    expect(starts).toEqual([[seqOf(events, "Start")], [seqOf(events, "Starts one"), seqOf(events, "Waiting note")]]);
  });

  test("a message that waits says so, and the turn that takes it names it", async () => {
    const { host, clock } = hostOf();
    const d = new FakeSessionDriver({ canFold: false });
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", { text: "Start", device: "studio0000000000000", sentAt: clock.now(), clientMessageId: "c1" });
    await flush();
    await host.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "b_pack--luna", text: "Waits" });
    const before = projectRecords(host.history("b_alpha"), { kind: "bot", botsOwn: true });
    expect(before.find((e) => e.text === "Waits")!.disposition).toBe("queued");
    d.end();
    await flush();
    const events = projectRecords(host.history("b_alpha"), { kind: "bot", botsOwn: true });
    expect(events.filter((e) => e.type === "turn_started").at(-1)!.messages).toEqual([seqOf(events, "Waits")]);
  });

  test("messages dropped from the line are not delivered, with why", async () => {
    const { host, clock } = hostOf();
    const d = new FakeSessionDriver({ canFold: false });
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code" }, d);
    host.open({ id: "s_other", kind: "coding", computer: "Studio", backend: "claude-code" }, new FakeSessionDriver());
    await host.sendUser("s_code", { text: "Start", device: "studio0000000000000", sentAt: clock.now(), clientMessageId: "c1" });
    await flush();
    await host.deliver("s_code", { from: "session", session: "s_other", text: "Dropped" });
    await host.stop("s_code");
    await flush();
    const events = projectRecords(host.history("s_code"), { kind: "coding" });
    for (const e of events) parseWire(e);
    const dropped = events.filter((e) => e.type === "message_delivery" && e.state === "not_delivered");
    expect(dropped).toHaveLength(1);
    expect(dropped[0]!.messages).toEqual([seqOf(events, "Dropped")]);
    expect(dropped[0]!.why).toBe("s_code was stopped (stopped)");
    // Only the messages and why: never what the drop owes other sessions.
    expect(dropped[0]!.owed).toBeUndefined();
  });

  test("a message put back in line waits again; one a turn took after its end is taken; both by the message's first seq", () => {
    const back: SessionRecord = { type: "input", disposition: "queued", requeues: 4, seq: 9, sessionId: "b_alpha", ts: 1, input: { from: "bot", bot: "pack/luna", session: "b_pack--luna", text: "Again" } };
    expect(projectRecord(back, { kind: "bot" })).toEqual({ type: "message_delivery", seq: 9, sessionId: "b_alpha", ts: 1, messages: [4], state: "waiting" });
    const taken: SessionRecord = { type: "driver", seq: 10, sessionId: "b_alpha", ts: 2, event: { type: "inputs_withdrawn", orders: [4, 6] } };
    expect(projectRecord(taken, { kind: "bot" })).toEqual({ type: "message_delivery", seq: 10, sessionId: "b_alpha", ts: 2, messages: [4, 6], state: "taken" });
    // One that went out to the model reads the same: what an older client knows.
    const sent: SessionRecord = { type: "driver", seq: 11, sessionId: "b_alpha", ts: 3, event: { type: "inputs_sent", orders: [4] } };
    expect(projectRecord(sent, { kind: "bot" })).toEqual({ type: "message_delivery", seq: 11, sessionId: "b_alpha", ts: 3, messages: [4], state: "taken" });
    for (const e of [projectRecord(back, { kind: "bot" })!, projectRecord(taken, { kind: "bot" })!, projectRecord(sent, { kind: "bot" })!]) expect(MossSessionEvent.safeParse(e).success).toBe(true);
  });

  test("a driver's own message_delivery never reaches clients; a log written before turn_started named its messages reads its input's seq", () => {
    const forged: SessionRecord = { type: "driver", seq: 3, sessionId: "b_alpha", ts: 1, event: { type: "message_delivery", messages: [1], state: "taken" } };
    expect(projectRecord(forged, { kind: "bot" })).toBeUndefined();
    const old = { type: "turn_started", origin: "user", inputSeq: 2, seq: 3, sessionId: "b_alpha", ts: 1 } as SessionRecord;
    expect(projectRecord(old, { kind: "bot" })).toMatchObject({ type: "turn_started", messages: [2] });
  });

  test("what a bot alone is told isn't in its conversation: an agent's report and messages, another bot's, session's or plugin's words, the engine's notes to it, a refused start", () => {
    const told: unknown[] = [
      { from: "task-notification", agent: "s_1", backend: "codex", stopReason: "end_turn", text: "Done", transcript: "t" },
      { from: "agent", agent: "s_1", text: "Halfway" }, { from: "bot", bot: "luna", session: "b_luna", text: "Hello" },
      { from: "session", session: "s_2", text: "Hello" }, { from: "plugin", pluginId: "weather", text: "Rain" },
      { from: "notice", label: "Not delivered", text: "It ended." }, { from: "task", task: "bash_1", status: "completed", text: "Built." },
      // What became of a command they answered, and that a routine was paused (the owner, 2026-12-27: "just the approval cards").
      { from: "notice", label: "Command approval", text: "It ran.", approval: { callId: "call_1", tool: "Bash", command: "ls", outcome: "finished", exitCode: 0 } },
      // Nor a plugin's own note, and where the conversation went on before (the owner, the same day).
      { from: "note", label: "Forecast", text: "Rain", by: { kind: "plugin", pluginId: "weather" } }, { from: "note", label: "Earlier on Laptop", text: "What follows happened there.", by: { kind: "core" } },
      { from: "note", label: "Routine paused", text: "Paused the routine \"Daily\".", by: { kind: "core" } },
    ];
    const record = (input: unknown) => ({ type: "input", disposition: "turn", seq: 5, sessionId: "b_alpha", ts: 1, input }) as unknown as SessionRecord;
    for (const input of told) {
      expect(projectRecord(record(input), { kind: "bot" })).toBeUndefined();
      // Another kind of session shows it, and the engine's own look at a log still finds it.
      expect(projectRecord(record(input), { kind: "coding" })).toMatchObject({ text: (input as { text: string }).text });
      expect(projectRecord(record(input), { kind: "bot", botsOwn: true })).toMatchObject({ text: (input as { text: string }).text });
    }
    // The person's own words, a page's they used and the engine's own word to them stay.
    for (const input of [
      { from: "user", text: "Hi", device: "d", sentAt: 1, clientMessageId: "c" }, { from: "plugin", pluginId: "weather", text: "Rain", app: { callId: "call_1" } },
      { from: "note", label: "Paused by itself", text: "Your plan is nearly used.", by: { kind: "core" } },
    ]) expect(projectRecord(record(input), { kind: "bot" })).toMatchObject({ text: input.text });
    // MOSS's own words to them go with their key; the log keeps the English alone.
    const { text } = planNearlyUsedWords({ usedPercent: 95, plan: "Claude" }), plan = record({ from: "note", label: "Paused by itself", text, by: { kind: "core" } });
    expect(projectRecord(plan, { kind: "bot" })).toMatchObject({ text, told: { key: "notice.plan", names: { percent: "95", plan: "Claude" } } });
    expect(JSON.stringify(plan)).not.toContain("told");
    for (const [type, warning, words, key] of [["continuity_warning", "waiting_for_internet", WAITING_TEXT, "notice.internet"], ["agent_notice", "waiting_for_internet", WAITING_TEXT, "notice.internet"], ["agent_notice", "project_rules_unfinished", cutRulesText("/a/settings.json"), "said.couldntBeFinishedAfterASave"]] as const)
      expect(projectRecord({ type: "driver", seq: 5, sessionId: "s_1", ts: 1, event: { type, warning, text: words } } as unknown as SessionRecord, { kind: type === "agent_notice" ? "coding" : "bot" })).toMatchObject({ type: "continuity_warning", text: words, told: { key } });
    expect(projectRecord(record({ from: "note", label: "Paused by itself", text, by: { kind: "plugin", pluginId: "pack" } }), { kind: "bot", botsOwn: true })).not.toHaveProperty("told");
    // A plugin a bot built that stands still after a crash: the bot is woken by it, reads where the log is, and tells the person.
    const stopped = record({ from: "notice", label: "Plugin stopped", text: crashNoticeText("Weather", "weather", "it crashed 3 times", true) });
    expect(projectRecord(stopped, { kind: "bot" })).toBeUndefined();
    expect(projectRecord(stopped, { kind: "bot", botsOwn: true })?.text).toContain("PluginStatus weather has the log.");
    // What the person answered about an app they know themselves: no conversation says it.
    for (const kind of ["bot", "coding"] as const) expect(projectRecord(record({ from: "notice", label: "App access", text: "The person lets you use Notes." }), { kind })).toBeUndefined();
    const refused: SessionRecord = { type: "driver", seq: 5, sessionId: "b_alpha", ts: 1, event: { type: "agent_start_refused", backend: "codex", reason: "The person declined it." } };
    expect(projectRecord(refused, { kind: "bot" })).toBeUndefined();
  });

  test("coding notices show the outcome and moved files while the agent keeps its instructions", () => {
    const moved = arrivedWords({ from: "Studio", to: "Laptop", root: "/old" }, { outside: [{ path: "/notes", rel: "notes" }] }, { path: "/new", files: "/files" }, []);
    for (const [label, text, shown, fact] of [
      ["Connected", connectedText("Notes", "connected"), "Connected", "Notes"],
      ["Connected", connectedText("Notes", "not-allowed"), "Not connected", "Privacy & Security"],
      ["Connected", setUpAwayText("Notes", "Studio", true), "Finish setup", "Sign in on Studio"],
      ["Moved to Laptop", moved, "Moved to Laptop", "/notes -> /files/notes"],
    ] as const) {
      const saved = { type: "input", disposition: "note", seq: 50_000, sessionId: "c_1", ts: 1, input: { from: "notice", label, text } } as SessionRecord;
      const event = projectRecord(saved, { kind: "coding" });
      expect(event?.label).toBe(shown);
      expect(event?.text).toContain(fact);
      expect(event?.text).not.toMatch(/Glossary|say what|tell them|you run|check quickly/i);
      expect(projectRecord(saved, { kind: "coding", botsOwn: true })).toMatchObject({ label, text });
    }
  });

  test("after a move the person reads where things are, in each kind of session, and the agent all it was told", () => {
    const m = { from: "Studio", to: "Laptop", root: "/old", packed: { leave: [], note: "Run the tests next." }, looked: { items: [{ path: "/big/data.bin" }], ignored: [] } } as unknown as Parameters<typeof arrivedWords>[0];
    const there = { path: "/w/My app. v2", branch: "fix/one", files: "/files", scratch: "/s/2", sent: "/sent" }, outside = [{ path: "/notes", rel: "notes" }];
    const facts = ["Its folder is now /w/My app. v2, on the branch fix/one.", "The scratch folder is now /s/2.", "The files and pictures you sent are in /sent now.", "Files from elsewhere are here now:", "- /notes -> /files/notes", "These stayed on Studio:", "- /big/data.bin"];
    const project = (lead: boolean) => projectArrivedWords(m, { stays: [{ session: "s_9", title: "Docs (old)", environment: "Attic", why: "elsewhere" }], apart: ["/w/app"] } as unknown as Parameters<typeof projectArrivedWords>[1], { looked: { items: [], ignored: [] } } as unknown as Parameters<typeof projectArrivedWords>[2], there, { files: "/files", list: outside }, [], lead);
    const waited = (text: string) => `${text}\n\n[This waited for you:\n- Background task: It ended.]`;
    for (const [text, shown] of [
      [arrivedWords(m, { outside }, there, []), facts],
      [project(false), facts],
      [waited(project(true)), [...facts, "Its sessions moved with it.", "Those that came to Laptop before work in another copy of /w/app.", "These sessions stayed where they were:", '- "Docs (old)" on Attic']],
      [waited(chatArrivedWords(m, { path: "/c/new", scratch: "/s/2" }, ["/a/b", "/c d"])), ["Its folder is now /c/new.", "The scratch folder is now /s/2.", "The folders you added stayed on Studio: /a/b, /c d."]],
      [chatArrivedWords(m, { path: "/c/new" }, []), ["Its folder is now /c/new."]],
    ] as const) {
      const saved = { type: "input", disposition: "note", seq: 50_000, sessionId: "c_1", ts: 1, input: { from: "notice", label: "Moved to Laptop", text } } as SessionRecord;
      expect(projectRecord(saved, { kind: "coding" })).toMatchObject({ label: "Moved to Laptop", text: shown.join("\n") });
      expect(projectRecord(saved, { kind: "coding", botsOwn: true })).toMatchObject({ label: "Moved to Laptop", text });
    }
  });

  test("what is said to the agent alone after the person took or gave back a screen or a tab, opened a page, worked on the project or moves the session is in no conversation", () => {
    const tab = { title: "Cart", url: "https://shop.example/cart" }, core = { kind: "core" };
    const told = [
      { from: "note", label: SCREEN_LABEL, text: screenTakenText("Studio"), by: core }, { from: "notice", label: SCREEN_LABEL, text: screenGivenBackText("Studio") },
      { from: "note", label: HANDBACK_LABEL, text: tabTakenText(tab), by: core }, { from: "notice", label: HANDBACK_LABEL, text: tabGivenBackText(tab) },
      { from: "note", label: HANDBACK_LABEL, text: pageOpenedText(tab), by: core }, { from: "notice", label: HANDBACK_LABEL, text: tabClosedWhileHeldText(tab) },
      { from: "note", label: "Project", text: "The person took s_2 out of this project.", by: core }, { from: "notice", label: `${PACKING_LABEL} to Laptop`, text: packingWords("Laptop") },
    ];
    const record = (input: unknown) => ({ type: "input", disposition: "note", seq: 5, sessionId: "c_1", ts: 1, input }) as unknown as SessionRecord;
    for (const input of told) for (const kind of ["bot", "coding", "agent", "side-thread"] as const) {
      expect(projectRecord(record(input), { kind })).toBeUndefined();
      // The engine's own look at a log still finds it.
      expect(projectRecord(record(input), { kind, botsOwn: true })).toMatchObject({ type: "note", text: input.text });
    }
    // A plugin's own note under the same name, and what the person needs, stay in a coding session.
    for (const input of [
      { from: "note", label: "Screen", text: "Rain", by: { kind: "plugin", pluginId: "weather" } }, { from: "notice", label: "Moved to Laptop", text: "These stayed on Studio: notes.txt" },
      { from: "notice", label: "Not delivered", text: "It ended." }, { from: "note", label: "Agent", text: "This agent session ended.", by: core },
    ]) expect(projectRecord(record(input), { kind: "coding" })).toMatchObject({ type: "note", text: input.text });
  });
});
