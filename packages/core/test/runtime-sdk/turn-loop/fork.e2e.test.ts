// `Fork`: a bot gives a task to a copy of itself in the middle of a turn (spec §6.4). A whole engine against a stand-in for the provider, which keeps each request: the
// copy's first request is the conversation's next one, to the letter, with its own call answered; the conversation goes on at once; and only the report comes back.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cutAfterStep } from "../../../src/agents/saved-fork";
import { rowForTag } from "../../../src/runtime-sdk/provider-selection";
import { FROM_THE_CHAT, taskWords } from "../../../src/runtime-sdk/turn-loop/copied-chat";
import { app, daemon, engine, stopEngine, type Asked } from "../../helpers/stand-in-engine";

afterEach(stopEngine);
type World = Awaited<ReturnType<typeof engine>>;
type Sent = Asked["body"] & Record<string, unknown>;
type Answers = Parameters<World["api"]["answer"]>[1][];
const LIMIT = 120_000;

/** What only the copy with this task has in its requests. */
const mark = (title: string): string => JSON.stringify(taskWords(title)).slice(1, 200);
const isCopy = (a: Asked): boolean => a.text.includes("You are the copy of yourself that you just started");
const fork = (title: string, task: string) => ({ call: "mcp__moss_core__Fork", input: { title, task } });
const say = (text: string) => ({ call: "mcp__moss_core__MessagePerson", input: { body: text } });
const withTools = (a: Asked): boolean => (a.body.tools?.length ?? 0) > 0;
const asksOf = (w: World, title: string): Asked[] => w.api.asked.filter((a) => withTools(a) && a.text.includes(mark(title)));
const inputs = (w: World) => daemon!.mossParts.bots()!.host.history(w.bot).flatMap((r) => (r.type === "input" && r.requeues === undefined && r.input.from === "task-notification" ? [r.input] : []));
const forks = (w: World) => { const { host } = daemon!.mossParts.bots()!; return host.list({ kind: "side-thread" }).filter((v) => v.parent === w.bot); };
/** A copy rests for a moment once its report has gone, and is ended then. */
const over = async (w: World) => w.until("the copies to be over", () => forks(w).every((v) => v.status === "stopped"));
const idle = async (w: World) => w.until("the conversation to rest", () => daemon!.mossParts.bots()!.host.get(w.bot)!.status === "idle");
/** What the calls of a request got, in order. */
const results = (a: Asked): string[] => a.body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result").map((b) => JSON.stringify(b.content));
/** Waits in a command until the row lets it go. */
const waiting = (w: World, name: string) => ({ call: "Bash", input: { command: `until [ -f '${join(w.work, name)}' ]; do sleep 0.1; done; echo inner-${name}`, description: "Wait for the row" } });
const letGo = (w: World, name: string): void => writeFileSync(join(w.work, name), "");

const talk = async (w: World): Promise<void> => {
  w.api.verdict = "safe";
  await w.turn(w.bot, "Hello row-one", { call: "Read", input: { file_path: join(w.work, "none.txt") } }, say("Hello to you"), { say: "" });
  await w.turn(w.bot, "Tell me about row-two", say("It is a row"), { say: "" });
};
/** The person asks, and the bot's turn runs as `answers` say, while each copy does as its own do. */
async function start(w: World, words: string, answers: Answers, copies: Record<string, Answers>): Promise<void> {
  w.api.answer(words, ...answers);
  for (const [title, does] of Object.entries(copies)) w.api.answer(mark(title), ...does);
  await w.ask(w.bot, words);
}

const bare = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : x)));
const head = (b: Sent) => { const { messages: _m, diagnostics: _d, ...rest } = b; return bare(rest); };
/** Every block of the messages, with whose it is. */
const blocks = (b: Sent): unknown[] => (bare(b.messages) as Asked["body"]["messages"]).flatMap((m) => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content).map((c) => ({ role: m.role, ...c })));

describe("a copy with a task", () => {
  test("begins with what the conversation sends next, to the letter, its own call answered, and ends with the task", async () => {
    const w = await engine();
    await talk(w);
    await start(w, "Look into row-three", [fork("Compare the rows", "Compare row-one and row-two."), say("On it"), { say: "" }], { "Compare the rows": [{ say: "REPORT: Row-two is longer." }] });
    await w.until("the report", () => inputs(w).length === 1);
    await idle(w);
    const copy = asksOf(w, "Compare the rows")[0]!.body as Sent;
    const next = w.api.asked.filter((a) => withTools(a) && !isCopy(a) && a.text.includes("Look into row-three"))[1]!.body as Sent;
    expect(JSON.stringify(head(copy))).toBe(JSON.stringify(head(next)));
    const had = blocks(next), has = blocks(copy);
    expect(JSON.stringify(has.slice(0, had.length))).toBe(JSON.stringify(had));
    expect(JSON.stringify(had.at(-1))).toContain("Its report comes to you when it is done");
    // After it nothing but the words to the copy, and its task.
    expect(has.slice(had.length)).toHaveLength(1);
    expect(JSON.stringify(has.at(-1))).toContain("Compare row-one and row-two.");
    expect(JSON.stringify(has)).toContain("It is a row");
    // The runtime's own copy of the conversation goes with it.
    await over(w);
    expect(forks(w).map((v) => [v.title, v.status])).toEqual([["Compare the rows", "stopped"]]);
    const all = JSON.stringify([copy, next]).length;
    console.log(`[fork] the copy's first request: ${JSON.stringify(copy).length} characters, ${JSON.stringify(head(copy)).length + JSON.stringify(had).length} of them the conversation's own; both ${all}`);
  }, LIMIT);

  test("two at once while the person writes: the talk goes on, both show in the bot's list, and each report comes once, with nothing of the work", async () => {
    const w = await engine();
    await talk(w);
    await start(w, "Look into row-three", [fork("Compare the rows", "Compare them."), fork("Read the rows", "Read them."), say("On it"), { say: "" }], {
      "Compare the rows": [waiting(w, "one"), { say: "REPORT: Row-two is longer." }],
      "Read the rows": [waiting(w, "two"), { say: "REPORT: Row-one is the older." }],
    });
    await w.until("both copies at work", () => asksOf(w, "Compare the rows").length > 0 && asksOf(w, "Read the rows").length > 0);
    await idle(w);
    expect(forks(w).map((v) => v.status)).toEqual(["prompting", "prompting"]);
    await w.turn(w.bot, "And the weather?", { call: "mcp__moss_core__ListAgents", input: {} }, say("Sunny"), { say: "" });
    const listed = w.results("And the weather?").join("\n");
    for (const v of forks(w)) expect(listed).toContain(v.id);
    for (const words of ["Compare the rows", "Read the rows", "a task given to Fork"]) expect(listed).toContain(words);
    letGo(w, "two");
    await w.until("the second's report", () => inputs(w).length === 1);
    letGo(w, "one");
    await w.until("the first's report", () => inputs(w).length === 2);
    await idle(w);
    expect(inputs(w).map((i) => [i.agent === forks(w).find((v) => v.title === "Read the rows")!.id, i.stopReason, i.text])).toEqual([[true, "end_turn", "Row-one is the older."], [false, "end_turn", "Row-two is longer."]]);
    for (const i of inputs(w)) expect([i.usage !== undefined, (i.tookMs ?? -1) >= 0]).toEqual([true, true]);
    await w.turn(w.bot, "Thank you", { say: "" });
    const last = w.api.asked.filter((a) => withTools(a) && a.text.includes("Thank you")).at(-1)!.text;
    for (const words of ["Row-two is longer.", "Row-one is the older."]) expect(last.split(words)).toHaveLength(2);
    for (const words of ["inner-one", "inner-two", "You are the copy of yourself"]) expect(last).not.toContain(words);
    // The second copy began after the first was sent off, and knows it.
    expect(asksOf(w, "Read the rows")[0]!.text).toContain("Compare them.");
    // The person's app: two blocks with their titles, and no word of the reports.
    const seen = await w.events(w.bot);
    await over(w);
    // The lists the apps draw from hold both, by title and state, also after their end: the desktop's, and the phones', which name no kinds.
    for (const asked of [{ kinds: ["agent", "coding", "side-thread"] }, {}]) {
      const rows = ((await app!.request("session.list", asked)).sessions as Record<string, unknown>[]).filter((s) => s["backend"] === "fork");
      expect(rows.map((s) => [s["kind"], s["title"], s["status"]]).sort()).toEqual([["side-thread", "Compare the rows", "stopped"], ["side-thread", "Read the rows", "stopped"]]);
    }
    expect(seen.filter((e) => e.type === "agent_opened").map((e) => e.title)).toEqual(["Compare the rows", "Read the rows"]);
    expect(JSON.stringify(seen)).not.toContain("REPORT");
  }, LIMIT);

  test("begun in a step the person's next message cuts short, it still begins, with every call before it answered", async () => {
    const w = await engine();
    await talk(w);
    await start(w, "Look into row-three", [{ calls: [fork("Compare the rows", "Compare them."), waiting(w, "never")] }], { "Compare the rows": [{ say: "REPORT: Row-two is longer." }] });
    await w.until("the task", () => forks(w).length === 1);
    await w.turn(w.bot, "Never mind that wait", { say: "" });
    await w.until("the report", () => inputs(w).length === 1);
    const { messages } = asksOf(w, "Compare the rows")[0]!.body, all = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
    const answered = new Set(all.filter((b) => b.type === "tool_result").map((b) => b.tool_use_id));
    expect(all.filter((b) => b.type === "tool_use" && !answered.has(b.id))).toEqual([]);
    expect(JSON.stringify(messages.at(-1))).toContain("Compare them.");
    expect(inputs(w)[0]!.text).toBe("Row-two is longer.");
  }, LIMIT);

  test("writes nothing to the person, asks them nothing, starts no agent and no copy: each is refused in words, with no card, and what it wanted to say is in its report; its conversation it may write to", async () => {
    const w = await engine();
    await talk(w);
    await start(w, "Look into row-three", [fork("Compare the rows", "Compare them."), { say: "" }], { "Compare the rows": [
      say("Straight to you"), fork("Again", "Again."), { call: "mcp__moss_core__Agent", input: { prompt: "Do it", worker: "moss-code" } },
      { call: "AskUserQuestion", input: { questions: [{ question: "Which?", header: "Row", options: [{ label: "One", description: "1" }, { label: "Two", description: "2" }], multiSelect: false }] } },
      { call: "mcp__moss_core__SendMessage", input: { to: w.bot, message: "Half done" } }, { say: "All said." },
    ] });
    await w.until("the report", () => inputs(w).length === 1);
    await idle(w);
    const got = results(asksOf(w, "Compare the rows").at(-1)!).slice(-5);
    for (const [i, words] of ["nothing goes out to the person", "isn't copied again", "starts no agent", "nobody is here to answer", "Sent to"].entries()) expect(got[i]).toContain(words);
    expect(forks(w)).toHaveLength(1);
    expect(inputs(w)[0]!.text).toContain("Straight to you");
    const events = await w.events(w.bot);
    expect(JSON.stringify(events)).not.toContain("Straight to you");
    expect(events.filter((e) => e.type === "question_asked")).toEqual([]);
  }, LIMIT);

  test("is told something more while it runs, and is stopped", async () => {
    const w = await engine();
    await talk(w);
    await start(w, "Look into row-three", [fork("Compare the rows", "Compare them."), { say: "" }], { "Compare the rows": [waiting(w, "one"), waiting(w, "two"), { say: "REPORT: never" }] });
    await w.until("the copy at work", () => asksOf(w, "Compare the rows").length > 0);
    await idle(w);
    const id = forks(w)[0]!.id;
    await w.turn(w.bot, "Leave out the third", { call: "mcp__moss_core__SendMessage", input: { to: id, message: "Leave out row-nine." } }, { say: "" });
    letGo(w, "one");
    await w.until("the copy's next step", () => asksOf(w, "Compare the rows").length > 1);
    expect(asksOf(w, "Compare the rows").at(-1)!.text).toContain(FROM_THE_CHAT);
    expect(asksOf(w, "Compare the rows").at(-1)!.text).toContain("Leave out row-nine.");
    await w.turn(w.bot, "Stop it", { call: "mcp__moss_core__TaskStop", input: { id } }, { say: "" });
    // (Its end may come in with that very step.)
    expect(w.results("Stop it").find((r) => r.startsWith(`Stopped ${id}.`))).toBeDefined();
    await w.until("its end", () => inputs(w).length === 1);
    expect(inputs(w)).toMatchObject([{ agent: id, stopReason: "stopped" }]);
  }, LIMIT);

  test("waits for a command it left running, and reports then", async () => {
    const w = await engine();
    await talk(w);
    const long = waiting(w, "one");
    await start(w, "Look into row-three", [fork("Watch the row", "Wait for it."), { say: "" }], { "Watch the row": [{ call: "Bash", input: { ...long.input, run_in_background: true } }, { say: "I wait for the row." }, { say: "REPORT: The row is there." }] });
    await w.until("the copy to wait", () => asksOf(w, "Watch the row").length === 2 && forks(w)[0]?.status === "idle");
    expect(inputs(w)).toEqual([]);
    letGo(w, "one");
    await w.until("the report", () => inputs(w).length === 1);
    expect(inputs(w)[0]!.text).toBe("The row is there.");
    await w.until("the copy to be over", () => forks(w)[0]!.status === "stopped");
  }, LIMIT);

  test("made shorter while it is at work, it is told again what it is at, and goes on", async () => {
    const w = await engine();
    await talk(w);
    // More than the four exchanges the runtime always keeps.
    for (let i = 1; i <= 6; i++) await w.turn(w.bot, `Remember row ${i}.`, { say: `Kept row ${i}.` });
    const last = (a: Asked): string => JSON.stringify(a.body.messages.at(-1));
    const goOn = (a: Asked) => (last(a).includes("tool_result") ? { say: "REPORT: The row is there." } : last(a).includes("task-notification") ? { call: "Read", input: { file_path: join(w.work, "none.txt") } } : { say: "They spoke of rows." });
    await start(w, "Look into row-three", [fork("Watch the row", "Wait for it by the door."), { say: "" }], { "Watch the row": [{ call: "Bash", input: { ...waiting(w, "one").input, run_in_background: true } }, { say: "I wait for the row." }, goOn, goOn, goOn, goOn] });
    await w.until("the copy to wait", () => forks(w)[0]?.status === "idle");
    expect(await daemon!.mossParts.bots()!.host.compact(forks(w)[0]!.id, "user")).toBe("compacted");
    letGo(w, "one");
    await w.until("the report", () => inputs(w).length === 1);
    expect(inputs(w)[0]!.text).toBe("The row is there.");
    expect(last(asksOf(w, "Watch the row").at(-1)!)).toContain("Wait for it by the door.");
  }, LIMIT);

  test("cut off by the engine's restart, the bot hears it once and talks on", async () => {
    const w = await engine();
    await talk(w);
    await start(w, "Look into row-three", [fork("Compare the rows", "Compare them."), { say: "" }], { "Compare the rows": [waiting(w, "one"), { say: "REPORT: never" }] });
    await w.until("the copy at work", () => asksOf(w, "Compare the rows").length > 0);
    await idle(w);
    await w.again();
    await w.until("its end", () => inputs(w).length === 1);
    await idle(w);
    expect(inputs(w)).toMatchObject([{ agent: forks(w)[0]!.id, stopReason: "cancelled" }]);
    await w.turn(w.bot, "And now?", say("I start it again"), { say: "" });
    expect(inputs(w)).toHaveLength(1);
  }, LIMIT);

  test("a card it needs is the bot's, and names the task", async () => {
    const w = await engine();
    await talk(w);
    w.api.verdict = "unsafe";
    const at = join(w.work, "made.txt");
    await start(w, "Look into row-three", [fork("Tidy the rows", "Tidy them."), { say: "" }], { "Tidy the rows": [{ call: "Bash", input: { command: `rm -rf '${w.work}/old'; echo x > '${at}'`, description: "Remove the old rows" } }, { say: "REPORT: Tidied." }] });
    const pending = () => app!.request("card.list", {}).then((r) => r.cards as Record<string, any>[]);
    await w.until("the card", async () => (await pending()).length > 0);
    const card = (await pending())[0]!;
    expect([card["session"], card["bot"]]).toEqual([forks(w)[0]!.id, daemon!.mossParts.bots()!.host.get(w.bot)!.bot]);
    expect(JSON.stringify(card)).toContain("Tidy the rows");
    // It waits for the person, however long, as an agent's does.
    expect(card["expiresAt"]).toBeNull();
    await daemon!.mossParts.bots()!.bots.stopFork(w.bot, forks(w)[0]!.id);
    expect(await pending()).toEqual([]);
    expect(existsSync(at)).toBe(false);
  }, LIMIT);
});

/** What requests cost in the order they were sent, in thousandths of a dollar at the catalog's prices for the bot's model (a token is four characters here): what an
 *  earlier one already sent, up to the first difference, is read out of the cache; the rest is written into it for an hour, at twice the input's price. */
function costOf(sent: readonly Sent[]): { cost: number; read: number; wrote: number } {
  const before: string[][] = [];
  let read = 0, wrote = 0;
  for (const b of sent) {
    const parts = [JSON.stringify(head(b)), ...blocks(b).map((x) => JSON.stringify(x))];
    const same = Math.max(0, ...before.map((p) => { const at = parts.findIndex((x, i) => p[i] !== x); return at === -1 ? parts.length : at; }));
    parts.forEach((x, i) => { if (i < same) read += x.length / 4; else wrote += x.length / 4; });
    before.push(parts);
  }
  const p = rowForTag("anthropic/claude-opus-5-5")!.pricing!.value;
  return { cost: (read * p.cacheReadPerMTokUsd! + wrote * 2 * p.inputPerMTokUsd!) / 1_000, read: Math.round(read), wrote: Math.round(wrote) };
}

test("the same work beside the conversation and in it: the conversation stays small, and what it costs once is made up by the turns after it", async () => {
  // Six pages of some 5,000 tokens each, read one after the other; then the person goes on.
  const pages = (w: World): Answers => Array.from({ length: 6 }, (_, i) => {
    const at = join(w.work, `page-${i}.txt`);
    writeFileSync(at, `Page ${i}. `.concat(`Line of page ${i} with some words in it.\n`.repeat(480)));
    return { call: "Read", input: { file_path: at } };
  });
  const after = 12, spent: Record<"beside" | "within", { at: number[]; size: number }> = { beside: { at: [], size: 0 }, within: { at: [], size: 0 } };
  for (const way of ["beside", "within"] as const) {
    const w = await engine();
    await talk(w);
    const from = w.api.asked.length;
    const sofar = () => costOf(w.api.asked.slice(0).filter(withTools).map((a) => a.body as Sent)).cost - base;
    const base = costOf(w.api.asked.slice(0, from).filter(withTools).map((a) => a.body as Sent)).cost;
    if (way === "beside") {
      await start(w, "Look into row-three", [fork("Read the pages", "Read the six pages."), { say: "" }], { "Read the pages": [...pages(w), { say: "REPORT: The pages say the same." }] });
      await w.until("the report", () => inputs(w).length === 1);
      await idle(w);
    } else await w.turn(w.bot, "Look into row-three", ...pages(w), say("The pages say the same."), { say: "" });
    spent[way].at.push(sofar());
    for (let i = 1; i <= after; i++) { await w.turn(w.bot, `And then number ${i}?`, { say: "" }); spent[way].at.push(sofar()); }
    spent[way].size = Math.round(JSON.stringify(bare(w.api.asked.filter((a) => withTools(a) && !isCopy(a)).at(-1)!.body.messages)).length / 4);
    await stopEngine();
  }
  const even = spent.beside.at.findIndex((n, i) => n <= spent.within.at[i]!);
  console.log(`[fork] the same work, in thousandths of a dollar: beside ${spent.beside.at.map((n) => n.toFixed(1)).join(" ")}; within ${spent.within.at.map((n) => n.toFixed(1)).join(" ")}; even after ${even} more turns; the conversation then has ${spent.beside.size} against ${spent.within.size} tokens`);
  expect(spent.beside.size).toBeLessThan(spent.within.size - 25_000);
  // At once it costs hardly more: the copy reads the conversation out of the cache.
  expect(spent.beside.at[0]!).toBeLessThan(spent.within.at[0]! * 1.25);
  expect(spent.beside.at.at(-1)! - spent.beside.at[0]!).toBeLessThan((spent.within.at.at(-1)! - spent.within.at[0]!) / 2);
}, 240_000);

describe("where a copy is cut", () => {
  const line = (type: string, content: unknown, more = {}) => JSON.stringify({ type, message: { content }, ...more });
  const saved = [
    line("user", "Hello"), line("assistant", [{ type: "tool_use", id: "a", name: "Fork" }]), line("assistant", [{ type: "tool_use", id: "b", name: "Read" }]),
    line("user", [{ type: "tool_result", tool_use_id: "a", content: "Started" }, { type: "tool_result", tool_use_id: "b", content: "x" }]), line("attachment", "a note"),
    line("assistant", [{ type: "text", text: "On it" }]), line("user", "And?"),
  ];
  test("after the step that made it, with every answer and what came in with them", () => {
    expect(cutAfterStep(saved, ["a"])).toEqual(saved.slice(0, 5));
    expect(cutAfterStep(saved, ["gone", "b"])).toEqual(saved.slice(0, 5));
    expect(cutAfterStep(saved.slice(0, 4), ["a"])).toEqual(saved.slice(0, 4));
  });
  test("nowhere while the step has no answer yet", () => {
    expect(cutAfterStep(saved.slice(0, 3), ["a"])).toBeUndefined();
    expect(cutAfterStep(saved, [])).toBeUndefined();
  });
});
