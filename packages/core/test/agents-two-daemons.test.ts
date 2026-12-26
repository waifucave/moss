// A bot's agent on another of the person's environments, on two whole engines paired as a person pairs them (screen/joined-engines.ts): the engine's own
// wiring of `agent.begin`, of the report's way back, of the bots' pause and of what the person writes into it. What the parts do by themselves is in src/agents/tests/agents-there.test.ts.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAgentBackend } from "../src/contracts/fakes/agent-backend";
import { botManifest, pluginFromFolder, writePlugin } from "../src/bots/tests/fixtures";
import { pausedFile, readPaused } from "../src/bots/gate";
import { mainSessionIdFor } from "../src/sessions/ids";
import { NOT_BEFORE_THE_PERSON } from "../src/agents/bridge/sessions";
import { botQuestions } from "../src/bots/questions";
import { brakeRefusal, EXCHANGE_DEPTH_LIMIT } from "../src/sessions/exchange-depth";
import { SystemClock } from "../src/clock/system-clock";
import { deniedMossHomes } from "../src/fence/mount-homes";
import { defaultMossHomeSpellings } from "../src/mount/engine-records";
import { joinEngines, waitFor, type JoinedEngine } from "./screen/joined-engines";

setDefaultTimeout(120_000);
const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); });

/** Two engines, Desk running Luna, and the coding agent each of them has. */
async function two(script: ConstructorParameters<typeof FakeAgentBackend>[0]["script"]) {
  // (On Linux an agent's commands write /tmp, which can't hold the folders they are kept out of: the engines' homes lie beside it, as a person's do.)
  const root = realpathSync(mkdtempSync(join(process.platform === "linux" ? "/var/tmp" : tmpdir(), "moss-two-agents-")));
  stops.push(async () => rmSync(root, { recursive: true, force: true }));
  const luna = writePlugin(join(root, "plugins"), "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
  const made = new Map<string, FakeAgentBackend>();
  const e = await joinEngines({
    root, plugins: (await pluginFromFolder(luna)).inputs,
    backends: (name) => { const b = new FakeAgentBackend({ id: "fake", clock: new SystemClock(), script }); made.set(name, b); return [b]; },
  });
  stops.push(() => e.stop());
  await e.desk.app.call("main.set", { device: e.desk.daemon.mossParts.links()!.key.id });
  await waitFor("Desk running Luna", () => side(e.desk).bots.botsRunHere().includes("luna"));
  await waitFor("Studio knowing it", () => side(e.studio).bots.computerFor("luna") === "Desk");
  mkdirSync(join(root, "Studio-user", "project"), { recursive: true });
  const main = mainSessionIdFor("luna"), { manager } = e.desk.daemon.mossParts.agents()!;
  /** Luna starts an agent on Studio. */
  const send = () => manager.start({ caller: { kind: "bot", bot: "luna", session: main, origin: "bot" }, backend: "fake", prompt: "Look.", root: "home/Studio/project", title: "Look", computer: "Studio" });
  return { e, made, main, send };
}
const side = (x: JoinedEngine) => x.daemon.mossParts.bots()!;

test("a bot's agent runs on the other engine as that one's session, reports to the bot's conversation, and the bots' pause holds it there", async () => {
  const { e, made, main, send } = await two([[{ say: "Working." }, { wait: true }, { say: "Done." }]]);
  const r = await send();
  const here = side(e.desk).host, there = side(e.studio).host;
  expect([there.keptHere(r.sessionId), here.runsElsewhere(r.sessionId)]).toEqual([true, true]);
  expect(await r.up).toEqual({ up: true });
  // Pressed on Desk, it holds on Studio.
  await e.desk.app.call("bots.pause", { paused: true });
  await waitFor("Studio paused too", () => readPaused(pausedFile(e.studio.home)).paused);
  await e.desk.app.call("bots.pause", { paused: false });
  await waitFor("Studio going on", () => !readPaused(pausedFile(e.studio.home)).paused);
  made.get("Studio")!.sessions[0]!.proceed();
  const report = await waitFor("the report in Luna's conversation", () => here.history(main).find((x) => x.type === "input" && x.input.from === "task-notification"));
  expect(report).toMatchObject({ input: { agent: r.sessionId, stopReason: "end_turn", text: expect.stringContaining("Done."), transcript: `home/Studio/.moss/bots/luna/agents/${r.sessionId}/acp.ndjson` } });
  await waitFor("the copy whole", () => here.length(r.sessionId) === there.length(r.sessionId));
  // While it runs, an engine names the other's home in every sandbox it draws; stopped, it names none, so nothing drawn later in this process does.
  expect(deniedMossHomes("/m")).toContain(e.desk.home);
  await e.stop();
  expect(deniedMossHomes("/m")).toEqual(["/m", ...defaultMossHomeSpellings()]);
});

test("a bot's session on the other engine puts forward one of its own only once the person has written into it, on whichever engine; that holds after a start of MOSS there", async () => {
  const { e, main, send } = await two(Array.from({ length: 6 }, () => [{ say: "Done." }]));
  let studio = e.studio;
  const here = side(e.desk).host, there = () => side(studio).host;
  /** The session's agent, on Studio, puts a session of its own before the person. (Starting one goes by the same mark: src/agents/tests/bot-session-own.test.ts.) */
  const propose = async (id: string): Promise<string> => JSON.stringify(await studio.daemon.mossParts.agents()!.manager.bridgeHandlers().call(id, { callId: crypto.randomUUID(), tool: "Sessions", input: { do: "propose", task: "Run the tests.", title: "Tests" } } as never));
  const CARD = "The card is in the conversation.";
  /** What the person writes, in the window of one of the two. */
  const words = (at: JoinedEngine, id: string) => at.app.call("session.send", { id, message: { text: "Do the tests on their own.", clientMessageId: crypto.randomUUID() } });
  const ends = (id: string) => there().history(id).filter((x) => x.type === "turn_ended").length;

  const ids: string[] = [];
  for (let i = 0; i < 2; i++) { const r = await send(); expect(await r.up).toEqual({ up: true }); ids.push(r.sessionId); }
  for (const id of ids) {
    await waitFor("its first turn", () => ends(id) === 1);
    // Its bot writes to it: that isn't the person.
    await here.deliver(id, { from: "bot", bot: "luna", session: main, text: "And the docs?", depth: 1 });
    await waitFor("its second", () => ends(id) === 2);
    expect(await propose(id)).toContain(NOT_BEFORE_THE_PERSON);
  }

  // The first is written to at Desk, where Luna runs; the second at Studio, where it runs itself.
  await words(e.desk, ids[0]!);
  await waitFor("the words there", () => ends(ids[0]!) === 3);
  expect([there().personWrote(ids[0]!), there().personWrote(ids[1]!)]).toEqual([true, false]);
  await words(studio, ids[1]!);
  await waitFor("the words", () => ends(ids[1]!) === 3);
  expect(await propose(ids[0]!)).toContain(CARD);

  studio = await e.again(studio);
  expect(ids.map((id) => there().personWrote(id))).toEqual([true, true]);
  expect(await propose(ids[1]!)).toContain(CARD);
});

/** What the person writes in the window of `at`. */
const write = (at: JoinedEngine, id: string, more: object = {}) => at.app.call("session.send", { id, message: { text: "Go on.", clientMessageId: crypto.randomUUID(), ...more } });

test("what the person writes in the other engine's window is their own word: an exchange between sessions at its limit goes on, not after a bot's message there, a plugin's, or one whose signature doesn't hold", async () => {
  const { e, main, send } = await two(Array.from({ length: 8 }, () => [{ say: "Done." }]));
  const here = side(e.desk), there = side(e.studio).host, desk = e.desk.daemon.mossParts.links()!.key.id;
  const { sessionId: id, up } = await send();
  expect(await up).toEqual({ up: true });
  const ends = () => there.history(id).filter((x) => x.type === "turn_ended").length;
  await waitFor("its first turn", () => ends() === 1);
  /** How far the exchange has gone without the person after the turn that `said` at Desk starts on Studio. */
  const after = async (said: () => Promise<unknown>): Promise<number> => {
    const before = ends();
    await said();
    await waitFor("its turn", () => ends() === before + 1);
    return there.depths.depthOf(id);
  };
  /** The session starts one of its own, which is a message between sessions too. */
  const start = async () => JSON.stringify(await e.studio.daemon.mossParts.agents()!.manager.bridgeHandlers().call(id, { callId: crypto.randomUUID(), tool: "Sessions", input: { do: "start", task: "Run the tests." } } as never));
  const last = () => there.history(id).flatMap((x) => (x.type === "input" && x.input.from === "user" ? [x.input] : [])).at(-1);
  const LIMIT = EXCHANGE_DEPTH_LIMIT;
  expect(await after(() => here.host.deliver(id, { from: "bot", bot: "luna", session: main, text: "And the docs?", depth: EXCHANGE_DEPTH_LIMIT }))).toBe(LIMIT);
  // A plugin's own message isn't taken from another environment at all.
  await expect(here.host.deliver(id, { from: "plugin", pluginId: "luna", text: "Go on." })).rejects.toThrow("not a session's message");
  expect(there.depths.depthOf(id)).toBe(LIMIT);
  // What a plugin passes on of a talk with the person goes the way of their messages, and says nothing of them having written it.
  const said = { text: "Go on.", clientMessageId: "talk-1", sentAt: Date.now() };
  expect(await after(() => here.bots.sendUserToSession("Studio", id, { ...said, device: desk }, said))).toBe(LIMIT);
  // A signature is what counts where there is one, never the other engine's word instead.
  expect(await after(() => write(e.desk, id, { sentAt: Date.now(), signature: "AAAA" }))).toBe(LIMIT);
  expect(last()).toMatchObject({ device: desk, relayed: { by: desk, signed: false } });
  expect(last()!.relayed).not.toHaveProperty("person");
  expect(await start()).toContain(brakeRefusal(LIMIT));

  expect(await after(() => write(e.desk, id))).toBe(0);
  expect(await start()).not.toContain(brakeRefusal(LIMIT));
  // Where it came from stays with it.
  expect(last()).toMatchObject({ text: "Go on.", device: desk, relayed: { by: desk, signed: false, person: true } });
});

test("a question asked in a turn the person began from the other engine's window waits for them; one in a turn its bot began ends unanswered", async () => {
  const { e, made, main, send } = await two([[{ say: "Done." }], [{ wait: true }, { say: "Done." }], [{ wait: true }, { say: "Done." }]]);
  const there = side(e.studio).host;
  const { sessionId: id, up } = await send();
  expect(await up).toEqual({ up: true });
  const ends = () => there.history(id).filter((x) => x.type === "turn_ended").length;
  await waitFor("its first turn", () => ends() === 1);
  const questions = botQuestions({ host: there, unattendedMs: 100 });
  const ask = questions.canUseTool(id, async () => ({ behavior: "deny", message: "" }));
  const open = () => there.openQuestions(id).length;
  /** Asked in the turn that `said` starts: whether it is still open well past the time an unattended one has. */
  const waits = async (said: () => Promise<unknown>, call: string): Promise<boolean> => {
    const before = ends();
    await said();
    await waitFor("the turn", () => there.get(id)?.status === "prompting" && there.history(id).filter((x) => x.type === "turn_started").length === before + 1);
    const answered = ask("AskUserQuestion", { questions: [{ question: "Which one?", header: "Which", options: [{ label: "This", description: "" }, { label: "That", description: "" }] }] }, { signal: new AbortController().signal, toolUseID: call } as never);
    await waitFor("the question", () => open() === 1);
    await Bun.sleep(1_000);
    const still = open() === 1;
    if (still) questions.answer(id, call, { "Which one?": "This" }, "user");
    await answered;
    made.get("Studio")!.sessions[0]!.proceed();
    await waitFor("its end", () => ends() === before + 1);
    return still;
  };
  expect(await waits(() => write(e.desk, id), "q1")).toBe(true);
  expect(await waits(() => side(e.desk).host.deliver(id, { from: "bot", bot: "luna", session: main, text: "And the docs?", depth: 1 }), "q2")).toBe(false);
});
