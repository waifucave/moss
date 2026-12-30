// A routine's run that knows the conversation begins with the very request the conversation would send next (`runtime-sdk/turn-loop/copied-chat.ts`): the same
// instructions, the same tools in their order, the same model and effort and the same messages, to the letter. Only then does it read them from the cache.
// A whole engine against a stand-in for the provider, which keeps each request.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { botPaths } from "../../../src/bots/paths";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { observeCounts, observeNamedSteps } from "../../../src/loop-watch";
import { PluginMcp } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import type { BotMcpServer } from "../../../src/runtime-sdk/turn-loop/servers";
import { routineFilePath } from "../../../src/routines/engine";
import { daemon, engine, stopEngine, type Asked } from "../../helpers/stand-in-engine";

afterEach(stopEngine);
type World = Awaited<ReturnType<typeof engine>>;
type Sent = Asked["body"] & Record<string, unknown>;

const ID = "r_copycopy";
/** A routine of the bot's, run now, and the first request of its run. */
async function run(w: World, mark: string, more = "chat: true\n", ...answers: Parameters<World["api"]["answer"]>[1][]): Promise<{ asked: Sent; session: string; all: Sent[] }> {
  const bot = (daemon!.mossParts.bots()!.host.get(w.bot)!.bot)!, path = routineFilePath(w.home, bot, mark);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `---\nid: ${ID}${mark}\nname: ${mark}\n${more}triggers:\n  - schedule: "every 30d"\n---\nDo ${mark}.\n`);
  await daemon!.mossParts.bots()!.routines!.rescan();
  if (answers.length > 0) w.api.answer(`Do ${mark}.`, ...answers);
  const from = w.api.asked.length, { session } = await daemonRun(w, `${ID}${mark}`);
  await w.until(`the run of ${mark}`, () => daemon!.mossParts.bots()!.routines!.runs(`${ID}${mark}`).runs.length > 0);
  await w.until("the report's turn", async () => daemon!.mossParts.bots()!.host.get(w.bot)!.status === "idle");
  const all = w.api.asked.slice(from).filter((a) => a.text.includes(`Do ${mark}.`) && (a.body.tools?.length ?? 0) > 0).map((a) => a.body as Sent);
  return { asked: all[0]!, session, all };
}
const daemonRun = async (_w: World, id: string) => ({ session: await daemon!.mossParts.bots()!.routines!.runNow(id) });
/** A request without what moves from call to call and is no part of what is cached: where the cache points stand, and which answer the provider is to compare with. */
const bare = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : x)));
const head = (b: Sent) => { const { messages: _m, diagnostics: _d, ...rest } = b; return bare(rest); };
const talk = async (w: World): Promise<void> => {
  await w.turn(w.bot, "Hello row-one", { call: "Read", input: { file_path: join(w.work, "none.txt") } }, { call: "mcp__moss_core__MessagePerson", input: { body: "Hello to you" } }, { say: "" });
  await w.turn(w.bot, "Tell me about row-two", { call: "mcp__moss_core__MessagePerson", input: { body: "It is a row" } }, { say: "" });
};

const nextOf = async (w: World, text: string): Promise<Sent> => {
  const before = w.api.asked.length;
  await w.turn(w.bot, text);
  return w.api.asked.slice(before).find((a) => (a.body.tools?.length ?? 0) > 0)!.body as Sent;
};
/** Every message of the conversation is in both, the same; the last of each holds what is new: the routine's words, and the person's. */
function alike(run: Sent, next: Sent): void {
  expect(head(run)).toEqual(head(next));
  const a = bare(run.messages) as Asked["body"]["messages"], b = bare(next.messages) as Asked["body"]["messages"];
  const upTo = a.findIndex((m, i) => JSON.stringify(m) !== JSON.stringify(b[i]));
  expect(upTo).toBeGreaterThan(3);
  // Where they part, both begin a new message of the user's side; nothing before it differs.
  expect([a.slice(upTo).filter((m) => m.role === "assistant").length, b.slice(upTo).filter((m) => m.role === "assistant" && !JSON.stringify(m).includes("tool_use")).length]).toEqual([0, 0]);
}

const REST = 15 * 60_000;
async function chat() {
  const clock = new FakeClock(), starts: string[] = [], exits: string[] = [];
  const w = await engine({ rest: { clock }, life: (e) => (e.event === "start" ? starts : exits).push(e.backendSessionId) });
  const side = daemon!.mossParts.bots()!, bot = side.host.get(w.bot)!.bot!;
  const rest = async () => {
    const before = exits.length;
    expect(clock.pending()).toBe(1);
    clock.advance(REST - 1);
    expect(clock.pending()).toBe(1);
    clock.advance(1);
    await w.until("the chat's runtime to close", () => exits.length > before);
    expect(exits.at(-1)).toBe(starts[0]!);
  };
  return { w, clock, starts, exits, rest, side, bot };
}

describe("a bot's conversation at rest", () => {
  test("closes after fifteen minutes and resumes with the same beginning, down to the last message, until the cache is cold", async () => {
    const { w, starts, clock, rest, side, bot } = await chat();
    await talk(w);
    clock.advance(REST - 1);
    let pending: number | undefined;
    await w.turn(w.bot, "A long turn", () => {
      pending = clock.pending();
      clock.advance(REST);
      return { say: "This row is ready." };
    });
    expect(pending).toBe(0);
    const before = await nextOf(w, "One more row");
    await rest();
    writeFileSync(join(botPaths(w.home, bot).memory, "MEMORY.md"), "# Memory\n\n- They like rows.\n");
    const after = await nextOf(w, "And another?");
    expect(starts).toEqual([starts[0]!, starts[0]!]);
    expect(JSON.stringify(after.system)).toBe(JSON.stringify(before.system));
    expect(JSON.stringify(after.tools)).toBe(JSON.stringify(before.tools));
    expect(JSON.stringify(head(after))).toBe(JSON.stringify(head(before)));
    expect(JSON.stringify(bare(after.messages.slice(0, before.messages.length)))).toBe(JSON.stringify(bare(before.messages)));
    expect(JSON.stringify(after.system)).not.toContain("They like rows");
    await rest();
    side.compaction.cacheCold = () => true;
    expect(JSON.stringify((await nextOf(w, "After the hour")).system)).toContain("They like rows");
  }, 120_000);

  test("a long chat reopens with its three connectors and the whole prefix", async () => {
    const { w, rest } = await chat();
    const servers = ["calendar", "notes", "letters"];
    const listing = spyOn(PluginMcp.prototype, "servers").mockImplementation(() => servers.map((server) => ({
      server, plugin: server, instructions: `Find records by date or title in ${server}.`,
      tools: ["List", "Search", "Read", "Save", "Find", "Archive", "Tag", "Update"].map((name) => ({
        name, description: `${name} a record in ${server}.`, load: "preload" as const,
        inputSchema: { type: "object" as const, properties: { title: { type: "string" }, date: { type: "string" } } },
      })),
    })));
    let start = 0, elapsed = 0;
    const off = observeNamedSteps((name) => { if (name === "bot runtime: open") start = performance.now(); });
    const counted = observeCounts((name) => { if (name === "bot runtime resumed with its cached prompt") elapsed = performance.now() - start; });
    try {
      // Roughly 100k tokens including the instructions and tools. Measure the open separately from Worker startup and the request.
      const body = "a word or two ".repeat(23_800);
      await w.turn(w.bot, "For the record: " + body, { say: "Recorded." });
      const before = await nextOf(w, "Before the rest");
      await rest();
      const after = await nextOf(w, "After the rest");
      expect(elapsed).toBeGreaterThan(0);
      expect(JSON.stringify(after.messages).includes(body)).toBe(true);
      expect(after.tools!.filter((t) => servers.some((s) => t.name.includes(s + "__")))).toHaveLength(24);
      expect(JSON.stringify(head(before)) === JSON.stringify(head(after))).toBe(true);
      expect(JSON.stringify(bare(before.messages)) === JSON.stringify(bare(after.messages.slice(0, before.messages.length)))).toBe(true);
      console.log(`[bot rest] open ${elapsed.toFixed(1)} ms, ${JSON.stringify(after).length} characters, three connectors`);
    } finally { off(); counted(); listing.mockRestore(); }
  }, 120_000);

  test("a quiet copy keeps an open chat running and lets a sleeping one go again with the same beginning", async () => {
    const { w, starts, exits, clock, rest, bot } = await chat();
    await talk(w);
    clock.advance(REST - 1);
    let pending: number | undefined;
    const first = await run(w, "first", undefined, () => {
      pending = clock.pending();
      clock.advance(REST);
      return { say: "NOTHING" };
    });
    expect(pending).toBe(0);
    await w.until("only the copy to close", () => exits.length === 1);
    expect(exits).toEqual([starts[1]!]);
    await rest();
    writeFileSync(join(botPaths(w.home, bot).memory, "MEMORY.md"), "# Memory\n\n- A new row.\n");
    const second = await run(w, "second", undefined, { say: "NOTHING" });
    await w.until("both runtimes to close", () => exits.length === 4);
    alike(first.asked, second.asked);
    alike(second.asked, await nextOf(w, "And row-three?"));
  }, 120_000);

  test("a message sent as the runtime closes gets one answer in the same conversation", async () => {
    const { w, clock, starts, exits, side } = await chat();
    await talk(w);
    const mark = "A row while closing", before = side.host.history(w.bot).filter((r) => r.type === "turn_ended").length;
    let sent: Promise<unknown> | undefined;
    const off = observeNamedSteps((name) => {
      if (name === "bot runtime: close, wait for its loop") sent ??= w.ask(w.bot, mark);
    });
    try {
      clock.advance(REST);
      await w.until("the close to begin", () => sent !== undefined);
      await sent;
      await w.until("the answer", () => side.host.history(w.bot).filter((r) => r.type === "turn_ended").length > before);
    } finally { off(); }
    expect([starts, exits]).toEqual([[starts[0]!, starts[0]!], [starts[0]!]]);
    const requests = w.api.asked.filter((a) => a.body.tools?.length && a.text.includes(mark));
    expect(requests).toHaveLength(1);
    expect(requests[0]!.text).toContain("It is a row");
  }, 120_000);

  test("a background command keeps the runtime until it finishes and the bot has heard about it", async () => {
    const { w, clock, exits, rest } = await chat();
    await w.turn(w.bot, "Wait for a row", { call: "Bash", input: { command: "sleep 3", run_in_background: true, description: "Wait for a row" } }, { say: "Waiting" });
    const state = JSON.parse(readFileSync(join(w.home, "sessions-runtime", w.bot + ".json"), "utf8"));
    expect(state.tasks).toHaveLength(1);
    expect(clock.pending()).toBe(0);
    const before = w.api.asked.length;
    clock.advance(REST);
    await w.until("the task's own turn", () => w.api.asked.length > before && clock.pending() === 1);
    expect(exits).toEqual([]);
    await rest();
  }, 120_000);

  test("no rest during compaction, and the next open rebuilds its instructions", async () => {
    const { w, clock, rest, side, bot } = await chat();
    // More than the four exchanges the runtime always keeps.
    for (let i = 1; i <= 6; i++) await w.turn(w.bot, `Remember row ${i}.`, { say: `Kept row ${i}.` });
    clock.advance(REST - 1);
    let pending: number | undefined;
    const off = observeNamedSteps((name) => {
      if (name === "bot runtime: compaction") {
        pending = clock.pending();
        clock.advance(REST);
      }
    });
    try { expect(await side.host.compact(w.bot, "user")).toBe("compacted"); }
    finally { off(); }
    expect(pending).toBe(0);
    await rest();
    writeFileSync(join(botPaths(w.home, bot).memory, "MEMORY.md"), "# Memory\n\n- After shortening.\n");
    expect(JSON.stringify((await nextOf(w, "What now?")).system)).toContain("After shortening");
  }, 120_000);

  test("changed instructions, the switch for its own routines and read rules each reach the first request after a rest", async () => {
    const { w, rest, side, bot } = await chat();
    const words = async (text: string) => JSON.stringify((await nextOf(w, text)).system);
    expect(await words("Hello")).toContain("So set routines yourself");
    await rest();
    await side.bots.records!.edit(bot, { instructions: "Count each row." });
    expect(await words("One")).toContain("Count each row.");
    await rest();
    await side.bots.records!.edit(bot, { ownWork: false });
    expect(await words("One more")).not.toContain("So set routines yourself");
    await rest();
    expect(await words("Two")).not.toContain("The user has read rules");
    await rest();
    mkdirSync(join(w.home, "sdk"), { recursive: true });
    writeFileSync(join(w.home, "sdk", "settings.json"), JSON.stringify({ permissions: { deny: ["Read(~/private-row.txt)"] } }));
    expect(await words("Three")).toContain("The user has read rules");
  }, 120_000);

  test("a connector's new words come once at the end, and turning it off rebuilds the beginning", async () => {
    const { w, rest } = await chat();
    let instructions = "Count the blue rows.";
    const listing = spyOn(PluginMcp.prototype, "servers").mockImplementation((): BotMcpServer[] => !instructions ? [] : [{
      plugin: "rows", server: "rows", instructions, tools: [{ name: "Count", load: "preload", inputSchema: { type: "object" } }],
    }]);
    try {
      const before = await nextOf(w, "First count");
      expect(JSON.stringify(before.system)).toContain(instructions);
      await rest();
      instructions = "Count the green rows.";
      const changed = await nextOf(w, "Next count");
      expect(head(changed)).toEqual(head(before));
      expect(JSON.stringify(changed.messages.at(-1))).toContain(instructions);
      await rest();
      expect(JSON.stringify((await nextOf(w, "Again")).messages.at(-1))).not.toContain(instructions);
      await rest();
      instructions = "";
      expect(JSON.stringify((await nextOf(w, "After switching off")).system)).not.toContain("Count the blue rows.");
    } finally { listing.mockRestore(); }
  }, 120_000);
});

describe("a run that knows the conversation", () => {
  test("begins with what the conversation sends next, to the letter, and ends with the routine's words", async () => {
    const w = await engine();
    await talk(w);
    const { asked } = await run(w, "alpha", undefined, { say: "NOTHING" });
    const next = await nextOf(w, "And row-three?");
    alike(asked, next);
    expect(JSON.stringify(asked.messages.at(-1))).toContain("Do alpha.");
    expect(JSON.stringify(asked.messages.slice(0, -1))).toContain("It is a row");
    // Nothing of the run is in the conversation.
    expect(JSON.stringify(next.messages)).not.toContain("Do alpha.");
  }, 120_000);

  test("runs on the bot's own model and effort, whatever its file names, and on the new ones right after the person changed them: each time to the letter as the conversation", async () => {
    const w = await engine(), side = daemon!.mossParts.bots()!, bot = side.host.get(w.bot)!.bot!;
    await talk(w);
    // (A new effort alone stands as a marker where it begins, so what comes before it stays as it was.)
    const on = (b: Sent) => [b["model"], [b, ...b.messages].flatMap((m) => (m as { output_config?: { effort?: string } }).output_config?.effort ?? []).at(-1)];
    const old = "chat: true\nmodel: anthropic/claude-haiku-5-5\neffort: low\n";
    const before = await run(w, "alpha", old, { say: "NOTHING" });
    alike(before.asked, await nextOf(w, "And row-three?"));
    expect(on(before.asked)).toEqual(["claude-opus-5-5", "medium"]);
    await side.bots.records!.edit(bot, { model: "anthropic/claude-sonnet-5-5", effort: "high" });
    const after = await run(w, "beta", old, { say: "NOTHING" });
    alike(after.asked, await nextOf(w, "And row-four?"));
    expect(on(after.asked)).toEqual(["claude-sonnet-5-5", "high"]);
    // The effort alone.
    await side.bots.records!.edit(bot, { effort: "low" });
    const third = await run(w, "gamma", old, { say: "NOTHING" });
    alike(third.asked, await nextOf(w, "And row-five?"));
    expect(on(third.asked)).toEqual(["claude-sonnet-5-5", "low"]);
    // Without the conversation too.
    expect(on((await run(w, "delta", old.replace("true", "false"), { say: "NOTHING" })).asked)).toEqual(["claude-sonnet-5-5", "low"]);
  }, 120_000);

  test("a routine the bot makes or changes naming a model, out of habit, is made and changed all the same, and it is told that its runs go on its own", async () => {
    const w = await engine(), own = "A routine always runs on your own model and effort.";
    await w.turn(w.bot, "Watch row-one", { call: "mcp__moss_core__CreateRoutine", input: { name: "Row watch", instructions: "Look at the row.", schedule: "every 1d", thread: "new", model: "anthropic/claude-haiku-5-5", effort: "low" } }, { say: "" });
    const routines = daemon!.mossParts.bots()!.routines!, { id } = routines.list()[0]!;
    await w.turn(w.bot, "Change row-one", { call: "mcp__moss_core__EditRoutine", input: { id, schedule: "every 2d", effort: "high" } }, { say: "" });
    const [made, changed] = w.results("Change row-one");
    expect([made!.startsWith("Created."), made!.includes(own), changed!.startsWith("Changed."), changed!.includes(own)]).toEqual([true, true, true, true]);
    expect(routines.get(id)!.triggers).toEqual([{ type: "schedule", summary: "every 2d" }]);
    // The list says who made it and when, by the conversation as it stands.
    expect(routines.get(id)!.made).toEqual({ by: "conversation", at: expect.any(Number) });
  }, 120_000);

  test("one that knows nothing of the conversation begins with its instructions and tools all the same, to the letter, also when the memory changed since, and with no word of what was said", async () => {
    const w = await engine();
    await talk(w);
    // (What the conversation was opened with stands until its cache is cold: the run has the same, not the newer memory.)
    writeFileSync(join(botPaths(w.home, daemon!.mossParts.bots()!.host.get(w.bot)!.bot!).memory, "MEMORY.md"), "# Memory\n\n- They like rows.\n");
    const one = await run(w, "alpha", "thread: new\n", { call: "mcp__moss_core__MessagePerson", input: { text: "Straight to you" } }, { say: "NOTHING" }), next = await nextOf(w, "And row-three?");
    expect(JSON.stringify(head(one.asked))).toBe(JSON.stringify(head(next)));
    expect(JSON.stringify(one.asked.system)).not.toContain("They like rows");
    const said = JSON.stringify(one.asked.messages);
    expect(["row-one", "row-two"].filter((x) => said.includes(x))).toEqual([]);
    for (const words of ["Nothing of that conversation is here", "The person isn't here", "Do alpha."]) expect(said).toContain(words);
    // What it may not do is refused as it is called, and nothing of the run is in the conversation.
    expect(JSON.stringify(one.all.at(-1)!.messages)).toContain("nothing goes out to the person from here");
    expect(JSON.stringify(next.messages)).not.toContain("Do alpha.");
    // The next run of another one begins the same.
    expect(head((await run(w, "beta", "thread: new\n", { say: "NOTHING" })).asked)).toEqual(head(one.asked));
  }, 120_000);

  test("a report whose turn fails or is refused at the provider is in the bot's next turn, once, and nobody is shown it; its run is listed", async () => {
    for (const how of [{ fails: 403 }, { refuses: true }] as const) {
      const w = await engine();
      await talk(w);
      // (The conversation's turn on the report, and none of the run's own: those carry its instructions.)
      w.api.answer("The blue one is there.", how);
      const side = daemon!.mossParts.bots()!, ends = () => side.host.history(w.bot).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : [])), before = ends().length;
      const { session } = await run(w, "colours", undefined, { say: "REPORT: The blue one is there." });
      // (The run is listed as its report leaves, so the conversation may not have begun its turn yet.)
      await w.until("the turn on the report to end", () => ends().length > before);
      expect([how, ends().at(-1)]).toEqual([how, "fails" in how ? "failed" : "refusal"]);
      const next = JSON.stringify((await nextOf(w, "And row-three?")).messages);
      expect([how, next.split("The blue one is there.").length - 1]).toEqual([how, 1]);
      expect((await w.events(w.bot)).filter((e) => e.type === "routine_result")).toEqual([]);
      expect(side.routines!.runs(`${ID}colours`).runs[0]).toMatchObject({ session, summary: "The blue one is there." });
      await stopEngine();
    }
  }, 120_000);

  test("a run's question to its own bot reaches the conversation, and the conversation's answer reaches the run while it works, with the conversation or without", async () => {
    for (const more of ["thread: fork\n", "thread: new\n"]) {
      const w = await engine(), go = join(w.work, "go");
      w.api.verdict = "safe";
      await talk(w);
      const side = daemon!.mossParts.bots()!, beside = () => side.host.list({ bot: side.host.get(w.bot)!.bot!, kind: "side-thread" }).find((s) => s.title === "colours")!.id;
      w.api.answer("Which colour is it?", () => ({ call: "mcp__moss_core__SendMessage", input: { to: beside(), message: "It is blue." } }), () => { writeFileSync(go, ""); return { say: "" }; });
      const { all } = await run(w, "colours", more, { call: "mcp__moss_core__SendMessage", input: { to: w.bot, message: "Which colour is it?" } },
        { call: "Bash", input: { command: `until [ -f '${go}' ]; do sleep 0.1; done; echo went-on`, description: "Go on" } }, { say: "REPORT: The blue one is there." });
      const last = JSON.stringify(all.at(-1)!.messages);
      expect([more, all.length, last.includes("went-on"), last.includes("It is blue.")]).toEqual([more, 3, true, true]);
      const chat = JSON.stringify((await nextOf(w, "And row-three?")).messages);
      expect([more, ...["Which colour is it?", "The blue one is there."].map((x) => chat.includes(x))]).toEqual([more, true, true]);
      await stopEngine();
    }
  }, 120_000);

  test("asks for the hour of cache its conversation asks for, with the conversation or without", async () => {
    const w = await engine();
    await talk(w);
    const lives = (b: Sent): string[] => [...new Set([...JSON.stringify([b.system, b.messages]).matchAll(/"cache_control":(\{[^}]*\})/g)].map((m) => (JSON.parse(m[1]!) as { ttl?: string }).ttl ?? "default"))];
    const { asked } = await run(w, "alpha", undefined, { say: "NOTHING" }), alone = await run(w, "beta", "thread: new\n", { say: "NOTHING" });
    expect([lives(asked), lives(await nextOf(w, "And row-three?")), lives(alone.asked)]).toEqual([["1h"], ["1h"], ["1h"]]);
  }, 120_000);

  test("the same when its memory changed since the conversation's runtime opened, and when the cache had run out and the conversation begins anew", async () => {
    for (const cold of [false, true]) {
      const w = await engine();
      await talk(w);
      writeFileSync(join(botPaths(w.home, daemon!.mossParts.bots()!.host.get(w.bot)!.bot!).memory, "MEMORY.md"), "# Memory\n\n- They like rows.\n");
      if (cold) (daemon!.mossParts.bots()!.compaction as unknown as { cacheCold: () => boolean }).cacheCold = () => true;
      const { asked } = await run(w, "alpha", undefined, { say: "NOTHING" });
      const next = await nextOf(w, "And row-three?");
      alike(asked, next);
      expect([cold, JSON.stringify(asked.system).includes("They like rows")]).toEqual([cold, cold]);
      await stopEngine();
    }
  }, 120_000);

  test("its report comes back to the bot alone, and what it did stays beside; it reaches the person from there with nothing and asks nothing", async () => {
    const w = await engine();
    await talk(w);
    const { all, session } = await run(w, "beta", undefined, { call: "mcp__moss_core__MessagePerson", input: { body: "Straight to you" } }, { call: "Bash", input: { command: "echo inner-work" } }, { say: "REPORT: The parcel is there." });
    expect(JSON.stringify(all.at(-1)!.messages)).toContain("nothing goes out to the person from here");
    const next = await nextOf(w, "And row-three?"), text = JSON.stringify(next.messages);
    expect([text.includes("The parcel is there."), text.includes("inner-work"), text.includes("Straight to you")]).toEqual([true, false, false]);
    expect(JSON.stringify(await w.events(w.bot))).not.toContain("Straight to you");
    // The runtime's copy went with the run; MOSS's record of it stays.
    expect((await w.events(session)).some((e) => JSON.stringify(e).includes("inner-work"))).toBe(true);
  }, 120_000);

  test("a conversation that is nearly full is shortened itself first, never by each run; where nothing of it can be, the run has it in words", async () => {
    const w = await engine();
    await talk(w);
    const side = daemon!.mossParts.bots()!, size = side.compaction as unknown as { contextOf: () => number };
    size.contextOf = () => 900_000;
    const before = w.api.asked.length;
    const { all } = await run(w, "alpha", undefined, { call: "Bash", input: { command: "echo one" } }, { say: "NOTHING" });
    const compactions = side.host.history(w.bot).filter((r) => r.type === "driver" && r.event.type === "compaction" && r.event["phase"] === "ended").length;
    expect([compactions, all.length]).toEqual([1, 2]);
    expect(w.api.asked.slice(before).filter((a) => a.text.includes("Do alpha.")).length).toBe(2);
    // (This one is far too short to shorten.)
    expect(JSON.stringify(all[0]!.messages)).toContain("User: Tell me about row-two");
  }, 120_000);

  test("a bot whose switch \"Sets routines by itself\" is off is told so, from its next turn on, and is told to set them again once it is on", async () => {
    const w = await engine(), side = daemon!.mossParts.bots()!, bot = side.host.get(w.bot)!.bot!;
    // (A tool's changed words go at the conversation's end, so that what is cached before them stays: the newest ones hold.)
    const told = async (): Promise<boolean[]> => { const b = await nextOf(w, "And now?"), words = JSON.stringify([b.tools, b.messages]), system = JSON.stringify(b.system); return [system.includes("So set routines yourself"), system.includes("turned off that you set routines on your own"), words.lastIndexOf("Make them unasked too") > words.lastIndexOf("they turned off that you set routines on your own")]; };
    expect(await told()).toEqual([true, false, true]);
    await side.bots.records!.edit(bot, { ownWork: false });
    expect(await told()).toEqual([false, true, false]);
    await side.bots.records!.edit(bot, { ownWork: true });
    expect(await told()).toEqual([true, false, true]);
  }, 120_000);

  test("a run that ends with a sentence though all is well is asked in the run, and the conversation takes no turn on it, with the chat or without", async () => {
    // (Word for word a run of 26 December, whose instructions said to send no message when all is well.)
    const well = "The auto clicker looks healthy. It is still running with an uptime of about 41 minutes, so I sent no message.";
    for (const more of ["chat: true\n", ""]) {
      const w = await engine();
      await talk(w);
      const before = w.api.asked.length, { all } = await run(w, "delta", more, { say: well }, { say: "NOTHING" });
      expect([more, all.length, JSON.stringify(all[1]!.messages.at(-1)).includes("Does your conversation need to hear")]).toEqual([more, 2, true]);
      // Every request since was the run's own.
      expect(w.api.asked.slice(before).filter((a) => (a.body.tools?.length ?? 0) > 0 && !a.text.includes("Do delta."))).toEqual([]);
      expect(JSON.stringify((await nextOf(w, "And row-three?")).messages)).not.toContain("auto clicker");
      await stopEngine();
    }
  }, 120_000);

  test("a conversation asleep since the engine started is opened for the copy, which asks the model nothing, and sleeps again when a run that brought nothing is over", async () => {
    const open = new Set<string>(), told: string[] = [];
    const w = await engine({ life: (e) => { if (e.event === "start") { open.add(e.backendSessionId); told.push(e.backendSessionId); } else if (e.event === "exited") open.delete(e.backendSessionId); } });
    await talk(w);
    expect(open.size).toBe(1);
    const chat = [...open][0]!;
    await w.again();
    expect([...open]).toEqual([]);
    told.length = 0;
    const before = w.api.asked.length;
    await run(w, "alpha", undefined, { say: "NOTHING" });
    await w.until("the chat to sleep again", () => open.size === 0);
    // The chat's own runtime, and the copy's.
    expect([told.length, told[0]]).toEqual([2, chat]);
    // Everything asked is the run's own: the one step of its turn.
    expect(w.api.asked.slice(before).filter((a) => !a.text.includes("Do alpha."))).toEqual([]);
    // With a report the chat takes a turn, and stays open as after any other.
    await run(w, "beta", undefined, { say: "REPORT: The parcel is there." });
    await w.until("the copy to be gone", () => open.size === 1);
    expect([...open]).toEqual([chat]);
    // A quiet run afterwards doesn't close what a turn opened.
    await run(w, "gamma", undefined, { say: "NOTHING" });
    await w.until("that copy to be gone", () => open.size === 1);
    await Bun.sleep(200);
    expect([...open]).toEqual([chat]);
  }, 120_000);

  test("what a run wanted to send the person is never lost: the tool says it wasn't sent and where to write it, and a run that ends without repeating it has it as its report", async () => {
    const w = await engine();
    await talk(w);
    const say = { call: "mcp__moss_core__MessagePerson", input: { body: "The parcel comes at four." } };
    const { all } = await run(w, "alpha", undefined, say, { say: "Nothing to add." });
    const refused = JSON.stringify(all.at(-1)!.messages);
    for (const words of ["Not sent, and nobody has read it", "write there, in full, what you wanted to say, beginning with REPORT:"]) expect(refused).toContain(words);
    // It isn't asked back: what it tried to send says that there was something.
    expect(all).toHaveLength(2);
    expect(JSON.stringify((await nextOf(w, "And row-three?")).messages)).toContain("The parcel comes at four.");
    // Its own report comes before that, and a clear NOTHING is one.
    await run(w, "beta", undefined, say, { say: "REPORT: At four, by the blue van." });
    await run(w, "gamma", undefined, say, { say: "NOTHING" });
    const runs = daemon!.mossParts.bots()!.routines!;
    expect(["alpha", "beta", "gamma"].map((m) => runs.runs(`${ID}${m}`).runs[0]!.summary)).toEqual(["The parcel comes at four.", "At four, by the blue van.", "Nothing to report."]);
  }, 120_000);

  test("without the conversation it knows its instructions alone, as every routine did", async () => {
    const w = await engine();
    await talk(w);
    const { asked } = await run(w, "gamma", "", { say: "REPORT: Done." });
    expect(JSON.stringify(asked.messages)).not.toContain("row-two");
    expect(JSON.stringify(asked.messages.at(-1))).toContain("Do gamma.");
  }, 120_000);
});
