// A routine's run that knows the conversation begins with the very request the conversation would send next (`runtime-sdk/turn-loop/copied-chat.ts`): the same
// instructions, the same tools in their order, the same model and effort and the same messages, to the letter. Only then does it read them from the cache.
// A whole engine against a stand-in for the provider, which keeps each request.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { botPaths } from "../../../src/bots/paths";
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
  await w.turn(w.bot, "Hello row-one", { call: "Read", input: { file_path: join(w.work, "none.txt") } }, { call: "mcp__moss_core__MessagePerson", input: { text: "Hello to you" } }, { say: "" });
  await w.turn(w.bot, "Tell me about row-two", { call: "mcp__moss_core__MessagePerson", input: { text: "It is a row" } }, { say: "" });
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

  test("asks for the hour of cache its conversation asks for; one without the conversation for nothing longer", async () => {
    const w = await engine();
    await talk(w);
    const lives = (b: Sent): string[] => [...new Set([...JSON.stringify([b.system, b.messages]).matchAll(/"cache_control":(\{[^}]*\})/g)].map((m) => (JSON.parse(m[1]!) as { ttl?: string }).ttl ?? "default"))];
    const { asked } = await run(w, "alpha", undefined, { say: "NOTHING" });
    const alone = await run(w, "beta", "chat: false\n", { say: "NOTHING" });
    const next = await nextOf(w, "And row-three?");
    expect([lives(asked), lives(next), lives(alone.asked)]).toEqual([["1h"], ["1h"], ["default"]]);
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
    const { all, session } = await run(w, "beta", undefined, { call: "mcp__moss_core__MessagePerson", input: { text: "Straight to you" } }, { call: "Bash", input: { command: "echo inner-work" } }, { say: "REPORT: The parcel is there." });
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

  test("a bot whose switch \"Starts things by itself\" is off isn't told to make routines unasked, from its next turn on, and is again once it is on", async () => {
    const w = await engine(), side = daemon!.mossParts.bots()!, bot = side.host.get(w.bot)!.bot!;
    // (A tool's changed words go at the conversation's end, so that what is cached before them stays: the newest ones hold.)
    const told = async (): Promise<boolean[]> => { const b = await nextOf(w, "And now?"), words = JSON.stringify([b.tools, b.messages]); return [JSON.stringify(b.system).includes("Look ahead by yourself"), words.lastIndexOf("Make them unasked too") > words.lastIndexOf("they turned off that you start things by yourself")]; };
    expect(await told()).toEqual([true, true]);
    await side.bots.records!.edit(bot, { ownWork: false });
    expect(await told()).toEqual([false, false]);
    await side.bots.records!.edit(bot, { ownWork: true });
    expect(await told()).toEqual([true, true]);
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
    const say = { call: "mcp__moss_core__MessagePerson", input: { text: "The parcel comes at four." } };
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
