// `SendMessage`'s `notifyWhenIdle` over the engine's real host (`session-watches.ts`, `send-message.ts`), for bots and for sessions alike: one notice
// when the other has nothing left to do, however it ended, and always one: nobody is left waiting. Also that both tools are one definition, and that
// a file goes as its library id in the words.
import { afterEach, expect, test } from "bun:test";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { TurnInput } from "../../contracts/session-host";
import { EngineSessionMessenger } from "../../agents/bridge/messenger";
import { SEND_MESSAGE } from "../../agents/bridge/tools";
import { ALPHA_FOLDER, boot, botManifest, pluginFromFolder, removeTemps, tempDir, writePlugin } from "../../bots/tests/fixtures";
import { EXCHANGE_DEPTH_LIMIT } from "../exchange-depth";
import { givenTo } from "../get-file-tool";
import { readSendMessage, sentWords, type NoticeAsked } from "../send-message";
import { HEARD_MAX, HELD_MS, OFF_MS, PERSON_MS, SessionWatches } from "../session-watches";

const stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); removeTemps(); });

type Said = { text: string; isError: boolean };
type Notice = Extract<TurnInput, { from: "task" }>;

async function world(o: { home?: string; clock?: FakeClock } = {}) {
  const home = o.home ?? tempDir(), clock = o.clock ?? new FakeClock(), root = tempDir(), box: { watches?: SessionWatches; off?: string } = {};
  const luna = (await pluginFromFolder(writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." }))).inputs;
  const b = await boot({ home, clock, notices: () => box.watches, plugins: [...(await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, ...luna] });
  const { host } = b, drivers = new Map<string, FakeSessionDriver>();
  /** A session of the person's (`c_…`), or one a session started for a task. */
  const session = (id: string, more: Partial<Parameters<typeof host.open>[0]> = {}, d = new FakeSessionDriver()) => { drivers.set(id, d); host.open({ id, kind: "coding", computer: "Studio", backend: "codex", title: id.slice(2), startedBy: { kind: "user" }, ...more }, d); return d; };
  const driver = (id: string) => drivers.get(id) ?? b.drivers.for(id);
  const make = () => { box.watches = new SessionWatches({ host, clock, off: (v) => (box.off === v.id ? "Laptop" : undefined) }); return box.watches; };
  make();
  const messenger = new EngineSessionMessenger({ sessions: () => host.list(), deliver: (to, i) => host.deliver(to, i), now: () => clock.now(), botsThatWrote: (s) => host.botsThatWrote(s), notices: () => box.watches, reportsTo: (s, by, d) => host.reportsTo(s, by, d), endedWhy: (s) => host.endedWhy(s) }, undefined, host.depths);
  /** `SendMessage` as `from` has it: a bot's own tool, or the bridge's. */
  const send = async (from: string, input: Record<string, unknown>): Promise<Said> => {
    let said: Said;
    if (from.startsWith("b_")) said = await b.side.tools(from).find((t) => t.name === "SendMessage")!.run(input);
    else {
      const r = await messenger.send(from, input as never);
      said = "refused" in r ? { text: r.refused, isError: true } : { text: "about" in r ? sentWords(r.about, undefined, r.notice) : sentWords(r.delivered, String(r.disposition), r.notice), isError: false };
    }
    await flush();
    return said;
  };
  const person = async (to: string, text = "go") => { await host.sendUser(to, { text, device: "studio", sentAt: clock.now(), clientMessageId: `p-${Math.random()}` }); await flush(); };
  const end = async (id: string, how: Parameters<FakeSessionDriver["end"]>[0] = {}) => { driver(id).end(how); await flush(); };
  const notices = (id: string): Notice[] => host.history(id).flatMap((r) => (r.type === "input" && r.requeues === undefined && r.input.from === "task" ? [r.input] : []));
  const later = async (ms: number) => { clock.advance(ms); await flush(); };
  const stop = async () => { box.watches?.close(); await b.shutdown(); };
  stops.push(() => stop().catch(() => undefined));
  return { ...b, home, clock, box, make, session, driver, send, person, end, notices, later, stop };
}

test("bots and sessions have one SendMessage: the same fields in the same words, and only whom it reaches is said apart", async () => {
  const w = await world(), bots = w.side.tools("b_alpha").find((t) => t.name === "SendMessage")!;
  const fields = (t: { inputSchema: Record<string, unknown> }) => t.inputSchema["properties"] as Record<string, { type: string; description: string }>;
  expect(Object.keys(fields(bots))).toEqual(["to", "message", "summary", "notifyWhenIdle"]);
  const { to: _a, ...one } = fields(bots), { to: _b, ...other } = fields(SEND_MESSAGE);
  expect(one).toEqual(other);
  const after = (d: string) => d.slice(d.indexOf("The message joins"));
  expect(after(bots.description)).toBe(after(SEND_MESSAGE.description));
  expect(after(bots.description)).toContain("library id (file_…)");
  expect([bots.inputSchema["required"], SEND_MESSAGE.inputSchema["required"]]).toEqual([["to"], []]);
});

test("what a model writes is read one way: another tool's names are understood, an empty call and a field there isn't are refused", () => {
  expect(readSendMessage({ to: " luna ", text: "hi", notify_when_idle: "true", summary: " One\nline " })).toEqual({ to: "luna", message: "hi", summary: "One line", notifyWhenIdle: true });
  expect(readSendMessage({ to: "luna", message: "hi", notifyWhenIdle: false, summary: null })).toEqual({ to: "luna", message: "hi" });
  expect(readSendMessage({ to: "luna", notifyWhenIdle: true, summary: "no message, no line" })).toEqual({ to: "luna", notifyWhenIdle: true });
  expect((readSendMessage({ message: "x", summary: "s".repeat(500) }) as { summary: string }).summary).toHaveLength(120);
  for (const none of [{ to: "luna" }, { to: "luna", message: "  " }, undefined]) expect(readSendMessage(none)).toEqual({ refused: "SendMessage needs a message." });
  expect((readSendMessage({ to: "luna", message: "hi", attachmentIds: [] }) as { refused: string }).refused).toContain('and no "attachmentIds". A file goes as its library id');
});

test("a bot asks another bot, and a session another session: one notice when that turn is over, which wakes the sender, and none after", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  for (const [from, to, at] of [["b_alpha", "luna", "b_luna"], ["c_docs", "tests", "c_tests"], ["b_alpha", "c_tests", "c_tests"]] as const) {
    await w.person(from); await w.end(from);
    const before = w.notices(from).length, turns = w.driver(from).turns.length;
    const said = await w.send(from, { to, message: "Run them, please.", notifyWhenIdle: true });
    expect(said.isError).toBe(false);
    expect(said.text).toContain("You get one notice when they have nothing left to do");
    expect(w.notices(from).length).toBe(before);
    await w.end(at);
    expect(w.notices(from).slice(before).map((n) => [n.status, n.task])).toEqual([["completed", `session:${at}`]]);
    expect(w.notices(from).at(-1)!.text).toMatch(/has nothing left to do: its last turn is finished\. This is the one notice/);
    expect(w.driver(from).turns.length).toBe(turns + 1);
    expect(w.driver(from).turns.at(-1)!.origin).toBe("task-notification");
    await w.end(from);
    // What it does after that is no news.
    await w.person(at); await w.end(at);
    expect(w.notices(from).length).toBe(before + 1);
  }
});

test("successive notices about a long session id reach the sender once each", async () => {
  const w = await world(), id = `c_${"a".repeat(126)}`;
  w.session(id);
  w.session("c_docs");
  for (const message of ["first", "second"]) {
    expect(await w.send("c_docs", { to: id, message, notifyWhenIdle: true })).toMatchObject({ isError: false });
    await w.end(id);
    await w.later(1);
  }
  const notices = w.notices("c_docs");
  expect(notices).toHaveLength(2);
  expect(new Set(notices.map((n) => n.deliveryId)).size).toBe(2);
});

test("a message without it brings none", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  expect((await w.send("c_docs", { to: "c_tests", message: "Hi." })).text).toBe("Sent to c_tests: turn.");
  await w.end("c_tests"); await w.later(HELD_MS);
  expect(w.notices("c_docs")).toEqual([]);
});

test("alone it sends nothing: of a session at work it tells the end, of one at rest it says so at once", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  expect(await w.send("c_docs", { to: "c_tests", notifyWhenIdle: true })).toEqual({ text: "c_tests has nothing to do right now, so there is no notice to wait for; nothing was sent.", isError: false });
  await w.person("c_tests");
  const inputs = w.host.history("c_tests").filter((r) => r.type === "input").length;
  expect((await w.send("c_docs", { to: "c_tests", notifyWhenIdle: true })).text).toBe("You get one notice when c_tests has nothing left to do; nothing was sent. Go on meanwhile.");
  expect((await w.send("b_alpha", { to: "c_tests", notifyWhenIdle: true })).text).toContain("You get one notice when c_tests");
  expect(w.host.history("c_tests").filter((r) => r.type === "input").length).toBe(inputs);
  await w.end("c_tests", { reason: "failed", failure: "provider" as never });
  for (const from of ["c_docs", "b_alpha"]) expect(w.notices(from).map((n) => [n.status, /its last turn failed/.test(n.text)])).toEqual([["failed", true]]);
});

test("with something still in line, or begun and running on, it isn't over yet", async () => {
  const w = await world();
  // (An agent that takes nothing into a running turn: the message waits for the next one.)
  w.session("c_docs"); w.session("c_acp", {}, new FakeSessionDriver({ canFold: false }));
  await w.person("c_acp");
  expect((await w.send("c_docs", { to: "c_acp", message: "And then this.", notifyWhenIdle: true })).text).toStartWith("Sent to c_acp: queued.");
  await w.end("c_acp");
  expect([w.driver("c_acp").turns.length, w.notices("c_docs").length]).toEqual([2, 0]);
  w.host.taskStarted("c_acp", "t1");
  await w.end("c_acp");
  expect(w.notices("c_docs")).toEqual([]);
  w.host.taskEnded("c_acp", "t1");
  await w.later(PERSON_MS);
  expect(w.notices("c_docs").length).toBe(1);
});

test("one the sender started reports by itself: no second notice, and the answer says so; a turn the person began there is told by the notice", async () => {
  const w = await world();
  w.session("c_docs");
  w.session("c_nested", { startedBy: { kind: "session", session: "c_docs" }, reports: true });
  w.session("s_agent", { kind: "agent", bot: "alpha", parent: "b_alpha", startedBy: { kind: "session", session: "b_alpha" } });
  for (const [from, to] of [["c_docs", "c_nested"], ["b_alpha", "s_agent"]] as const) {
    expect((await w.send(from, { to, message: "Go on.", notifyWhenIdle: true })).text).toContain("Their report comes to you by itself when they are done, so there is no notice beside it.");
    expect((await w.send(from, { to, notifyWhenIdle: true })).text).toContain("reports to you by itself when it is done");
    await w.end(to, { text: "Done." });
    expect(w.notices(from)).toEqual([]);
    expect(w.host.history(from).filter((r) => r.type === "input" && r.input.from === "task-notification").length).toBe(1);
    await w.end(from);
  }
  await w.person("c_nested");
  expect((await w.send("c_docs", { to: "c_nested", message: "Also this.", notifyWhenIdle: true })).text).toContain("You get one notice");
  await w.end("c_nested");
  expect(w.notices("c_docs").length).toBe(1);
});

test("one that reports by itself but is deleted before it could: the sender hears that", async () => {
  const w = await world();
  w.session("s_agent", { kind: "agent", bot: "alpha", parent: "b_alpha", startedBy: { kind: "session", session: "b_alpha" } });
  await w.send("b_alpha", { to: "s_agent", message: "Go on.", notifyWhenIdle: true });
  await w.host.remove("s_agent"); await flush();
  expect(w.notices("b_alpha").map((n) => n.text.includes("was deleted"))).toEqual([true]);
  // One whose report came leaves nothing behind.
  w.session("s_more", { kind: "agent", bot: "alpha", parent: "b_alpha", startedBy: { kind: "session", session: "b_alpha" } });
  await w.send("b_alpha", { to: "s_more", message: "Go on.", notifyWhenIdle: true });
  await w.end("s_more", { text: "Done." });
  expect([w.host.idleNotices("b_alpha").length, w.notices("b_alpha").length]).toEqual([0, 1]);
});

test("stopped, deleted or its engine's turn cut off: the notice says which", async () => {
  const w = await world();
  w.session("c_docs");
  for (const [id, over, says, status] of [
    ["c_one", () => w.host.stop("c_one"), "was stopped", "stopped"], ["c_two", () => w.host.remove("c_two"), "was deleted", "stopped"], ["c_three", () => w.host.interrupt("c_three", { by: "user" }), "its last turn was interrupted", "stopped"],
  ] as const) {
    w.session(id);
    await w.send("c_docs", { to: id, message: "Go.", notifyWhenIdle: true });
    await over(); await flush(); await w.later(PERSON_MS);
    const said = w.notices("c_docs").filter((n) => n.task === `session:${id}`);
    expect([id, said.map((n) => n.status), said[0]?.text.includes(says)]).toEqual([id, [status], true]);
  }
});

test("a question or a card left open for a minute ends the wait with a notice that says so; one answered before doesn't", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  const ask = (callId: string) => w.driver("c_tests").emit({ type: "question_asked", threadId: "main", callId, questions: [{ question: "Which?", header: "Which", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }], multiSelect: false }] });
  await w.send("c_docs", { to: "c_tests", message: "Go.", notifyWhenIdle: true });
  ask("q1"); await flush();
  expect(w.host.get("c_tests")!.needsYou?.questions).toBe(1);
  await w.later(PERSON_MS - 1_000);
  w.driver("c_tests").emit({ type: "question_resolved", threadId: "main", callId: "q1", answers: { "Which?": "A" }, by: "user" }); await flush();
  await w.later(PERSON_MS * 2);
  expect(w.notices("c_docs")).toEqual([]);
  ask("q2"); await flush();
  await w.later(PERSON_MS);
  expect(w.notices("c_docs").map((n) => [n.status, n.text.includes("waits for the user")])).toEqual([["event", true]]);
  await w.end("c_tests");
  expect(w.notices("c_docs").length).toBe(1);
});

test("an environment that stays off ends the wait after ten minutes; asked of one that is off, it is refused", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_far");
  await w.send("c_docs", { to: "c_far", message: "Go.", notifyWhenIdle: true });
  w.box.off = "c_far";
  await w.later(OFF_MS - 60_000);
  expect(w.notices("c_docs")).toEqual([]);
  await w.later(3 * 60_000);
  expect(w.notices("c_docs").map((n) => n.text.includes("Laptop has been off for 10 minutes"))).toEqual([true]);
  expect(await w.send("c_docs", { to: "c_far", notifyWhenIdle: true })).toEqual({ text: "No notice: Laptop is off.", isError: true });
});

test("what waited through a restart is told once, whether it ended before or after", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests"); w.session("c_more");
  for (const to of ["c_tests", "c_more"]) await w.send("c_docs", { to, message: "Go.", notifyWhenIdle: true });
  w.box.watches!.close();
  await w.end("c_tests");
  await w.stop();
  const again = await world({ home: w.home, clock: w.clock });
  for (const id of ["c_docs", "c_tests", "c_more"]) again.session(id);
  await flush();
  again.box.watches!.start(); await flush();
  expect(again.notices("c_docs").filter((n) => n.task === "session:c_tests").length).toBe(1);
  if (again.driver("c_more").running) await again.end("c_more");
  await again.later(PERSON_MS);
  again.box.watches!.start(); await flush();
  expect(again.notices("c_docs").map((n) => n.task).sort()).toEqual(["session:c_more", "session:c_tests"]);
});

test("a sender that was stopped is not started again by it: it is told once it is open", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  await w.send("c_docs", { to: "c_tests", message: "Go.", notifyWhenIdle: true });
  await w.host.stop("c_docs"); await w.end("c_tests"); await w.later(PERSON_MS);
  expect([w.host.get("c_docs")!.status, w.notices("c_docs").length]).toEqual(["stopped", 0]);
  w.host.reopenStopped("c_docs", new FakeSessionDriver()); await flush();
  expect(w.notices("c_docs").length).toBe(1);
});

test("a notice counts as an answer: two that wake each other stop at the limit, and a notice never sets an exchange back", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  await w.person("c_docs");
  const depths: number[] = [];
  let refused: string | undefined;
  for (let i = 0; i < 20 && refused === undefined; i++) {
    const r = await w.send("c_docs", { to: "c_tests", message: `round ${i}`, notifyWhenIdle: true });
    if (r.isError) { refused = r.text; break; }
    if (w.driver("c_docs").running) await w.end("c_docs");
    await w.end("c_tests");
    depths.push(w.host.depths.depthOf("c_docs"));
  }
  expect(depths).toEqual([2, 4, 6, 8]);
  expect(refused).toContain(`gone ${EXCHANGE_DEPTH_LIMIT} messages`);
  expect((await w.send("c_docs", { to: "c_tests", notifyWhenIdle: true })).text).toContain("without the person");
  // The person's word lets it go on; a notice of little depth leaves a longer exchange where it is.
  await w.end("c_docs"); await w.person("c_docs");
  expect(w.host.depths.depthOf("c_docs")).toBe(0);
  await w.end("c_docs");
  await w.host.deliver("c_docs", { from: "session", session: "c_tests", text: "far along", depth: 6 }); await flush(); await w.end("c_docs");
  await w.host.deliver("c_docs", { from: "task", task: "session:c_tests", status: "completed", text: "x", depth: 2 }); await flush();
  expect(w.host.depths.depthOf("c_docs")).toBe(6);
});

test("a session watched with `Sessions` counts as a notice asked for alone: its message takes the exchange one further", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  await w.person("c_docs");
  const depths: number[] = [];
  while (depths.length < 10 && !(await w.send("c_docs", { to: "c_tests", message: "again" })).isError) {
    expect(w.box.watches!.watch("c_docs", "c_tests", w.host.depths.depthOf("c_docs") + 1)).toBe(true);
    if (w.driver("c_docs").running) await w.end("c_docs");
    await w.later(1_000);
    await w.end("c_tests");
    depths.push(w.host.depths.depthOf("c_docs"));
  }
  expect(depths).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(w.notices("c_docs").map((n) => n.depth)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

test("it can wait for so many at once; one more is refused before anything is sent", async () => {
  const w = await world();
  w.session("c_docs");
  for (let i = 0; i <= HEARD_MAX; i++) { w.session(`c_n${i}`); w.clock.advance(5_000); const r = await w.send("c_docs", { to: `c_n${i}`, message: "Go.", notifyWhenIdle: true }); expect([i, r.isError]).toEqual([i, i === HEARD_MAX]); }
  expect(w.driver(`c_n${HEARD_MAX}`).turns).toEqual([]);
  expect((await w.send("c_docs", { to: "c_n0", message: "More.", notifyWhenIdle: true })).isError).toBe(false);
});

test("a message that can't be sent leaves no notice, and the one asked for before stands", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  const watches = w.box.watches!, before = () => w.host.idleNotices("c_docs").map((n) => n.session);
  watches.expect("c_docs", "c_tests", { depth: 2 }).drop();
  expect(before()).toEqual([]);
  await w.person("c_tests");
  await w.send("c_docs", { to: "c_tests", notifyWhenIdle: true });
  watches.expect("c_docs", "c_tests", { depth: 2 }).drop();
  expect(before()).toEqual(["c_tests"]);
  await w.end("c_tests");
  expect(w.notices("c_docs").length).toBe(1);
});

test("a message that turns out not to have arrived ends its notice: the sender hears that instead; one about work that still runs stands", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_far"); w.session("c_busy");
  for (const to of ["c_far", "c_busy"]) w.box.watches!.expect("c_docs", to, { depth: 2 });
  await w.person("c_busy");
  for (const to of ["c_far", "c_busy"]) w.box.watches!.undelivered("c_docs", to);
  expect(w.host.idleNotices("c_docs").map((n) => n.session)).toEqual(["c_busy"]);
});

test("a file goes as its library id in the words: whoever gets the message is given it, all four ways", async () => {
  const w = await world(), id = (n: number) => `file_${String(n).repeat(32)}`;
  w.session("c_docs"); w.session("c_tests");
  await w.send("b_luna", { to: "c_docs", message: "I write first." });
  const ways = [["b_alpha", "luna", "b_luna"], ["b_alpha", "c_tests", "c_tests"], ["c_docs", "c_tests", "c_tests"], ["c_docs", "b_luna", "b_luna"]] as const;
  for (const [n, [from, to, at]] of ways.entries()) {
    expect(givenTo(w.host.history(at), id(n + 1))).toBe(false);
    expect([from, to, (await w.send(from, { to, message: `The plan is ${id(n + 1)}, look at page 2.` })).isError]).toEqual([from, to, false]);
    expect([from, to, givenTo(w.host.history(at), id(n + 1))]).toEqual([from, to, true]);
  }
});

test("the summary travels with the message, for the person's screens, and stays out of the words", async () => {
  const w = await world();
  w.session("c_docs"); w.session("c_tests");
  await w.send("c_docs", { to: "c_tests", message: "The API moved.", summary: "API v2" });
  await w.send("b_alpha", { to: "luna", message: "The deploy is out.", summary: "Deploy done" });
  const last = (id: string) => w.host.history(id).flatMap((r) => (r.type === "input" ? [r.input] : [])).at(-1);
  expect(last("c_tests")).toMatchObject({ from: "session", text: "The API moved.", summary: "API v2" });
  expect(last("b_luna")).toMatchObject({ from: "bot", text: "The deploy is out.", summary: "Deploy done" });
});

test("what the answer says of the notice, in plain words", () => {
  const said = (n?: NoticeAsked) => sentWords("Luna", "it starts their next turn now", n);
  expect([said(), said("set"), said("reports")]).toEqual([
    "Sent to Luna: it starts their next turn now.", "Sent to Luna: it starts their next turn now. You get one notice when they have nothing left to do; go on meanwhile.",
    "Sent to Luna: it starts their next turn now. Their report comes to you by itself when they are done, so there is no notice beside it.",
  ]);
});

