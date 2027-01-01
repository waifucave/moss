// The line a bot's turn shows (turn-steps.ts): which step stands, and when it changes.
import { describe, expect, test } from "bun:test";
import type { SessionRecord } from "../../contracts/session-host";
import { ANSWERED_MS, THINK_AGAIN_MS, TurnSteps } from "../turn-steps";

function follow(records: { type: string; [k: string]: unknown }[] = [], running = false) {
  let at = 1_000;
  const said: (string | null)[] = [], titles: string[] = [];
  let timers: { at: number; fn: () => void }[] = [];
  const steps = new TurnSteps({ session: "b_cook", now: () => at, say: (t, own) => { said.push(t); if (!own && t !== null) titles.push(t); }, later: (ms, fn) => { const t = { at: at + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; } });
  const record = (r: { type: string; [k: string]: unknown }) => ({ seq: 1, sessionId: "b_cook", ts: at, ...r }) as unknown as SessionRecord;
  steps.begin(records.map(record), running);
  const start = () => steps.record(record({ type: "turn_started", origin: { kind: "user" } }));
  return {
    said, titles, start, timers: () => timers.length, close: () => steps.close(),
    wait: (ms: number) => { at += ms; const due = timers.filter((t) => t.at <= at); timers = timers.filter((t) => t.at > at); for (const t of due) t.fn(); },
    end: () => steps.record(record({ type: "turn_ended", end: { reason: "end_turn" } })),
    think: (title?: string) => steps.event({ type: "thinking_delta", threadId: "main", blockId: "b", phase: title === undefined ? "start" : "delta", ...(title === undefined ? {} : { title }) }),
    tool: (callId: string, name: string, args: unknown = {}, more: Record<string, unknown> = {}) => steps.event({ type: "tool_call", threadId: "main", callId, name, argsJson: JSON.stringify(args), ...more }),
    done: (callId: string) => steps.event({ type: "tool_result", threadId: "main", callId, output: "", isError: false }),
    pricing: (callId: string, on: boolean) => steps.event({ type: "tool_pricing", threadId: "main", callId, on }),
    write: () => steps.event({ type: "assistant_delta", threadId: "main", delta: "Do" }),
    loads: (on: boolean) => steps.event({ type: "model_loads", threadId: "main", on }),
    bubble: () => steps.event({ type: "reply_bubble", text: "Done.\n\n", first: true }),
    files: (of?: string) => steps.record(record({ type: "driver", event: { type: "reply_files", threadId: "b_cook", files: [], ...(of === undefined ? {} : { of }) } })),
    answer: () => steps.record(record({ type: "driver", event: { type: "assistant_message", threadId: "main", text: "Done." } })),
  };
}

describe("a bot's steps", () => {
  test("while a call's price is asked for the line says so, and then what the call does", () => {
    const f = follow();
    f.start();
    f.tool("1", "mcp__moss__GenerateImage");
    f.pricing("1", true);
    f.pricing("1", false);
    f.pricing("other", true);
    expect(f.said).toEqual(["Thinking", "Making a picture", "Asking what it costs", "Making a picture"]);
  });

  test("a title the model gives its own work is told apart from the list's words", () => {
    const f = follow();
    f.start();
    f.think("Comparing two fares");
    f.answer();
    f.start();
    f.tool("1", "Read", { file_path: "/w/notes.md" });
    expect(f.said).toEqual(["Thinking", "Comparing two fares", null, "Thinking", "Reading notes.md"]);
    expect(f.titles).toEqual(["Comparing two fares"]);
  });

  test("a chat with Cook: thinking, the agents' models, the start, the answer", () => {
    const f = follow();
    f.start();
    f.think("Checking the home folders");
    f.tool("1", "mcp__moss_core__list_environments");
    f.done("1");
    f.tool("2", "mcp__moss_core__AgentModels", { agent: "opencode", search: "ember" });
    f.done("2");
    f.think("Asking");
    f.tool("3", "mcp__moss_core__Agent", { worker: "opencode/meta/muse-ember", prompt: "Plan the week", root: "/Users/someone/Delta" });
    f.answer();
    f.end();
    expect(f.said).toEqual(["Thinking", "Checking the home folders", "Checking the environments", "Listing OpenCode's models", "Starting OpenCode", null]);
  });

  test("the local model being loaded is said for as long as it is, and is no step of a turn that isn't there", () => {
    const f = follow();
    f.loads(true);
    f.start();
    f.loads(true);
    f.loads(true);
    f.loads(false);
    f.loads(false);
    f.answer();
    expect(f.said).toEqual(["Thinking", "Loading the local model", "Thinking", null]);
  });

  test("a bot that writes says so after each bubble, and before the first one only when it takes long", () => {
    const f = follow();
    f.start();
    f.write();
    f.answer();
    expect(f.said).toEqual(["Thinking", null]);
    f.tool("1", "AgentModels", { agent: "codex" });
    f.done("1");
    f.write();
    f.bubble();
    f.tool("2", "WebSearch");
    f.wait(THINK_AGAIN_MS);
    f.write();
    f.answer();
    expect(f.said.slice(2)).toEqual(["Listing Codex's models", "Writing", "Searching the web", "Writing", null]);
  });

  test("after its message the line stays away while the bot is only closing its turn, and is back when it goes on working", () => {
    const f = follow();
    f.start();
    f.answer();
    f.think();
    f.wait(1_500);
    f.think("Wrapping up the chat");
    f.wait(ANSWERED_MS - 1_501);
    f.end();
    f.wait(10_000);
    expect(f.said).toEqual(["Thinking", null]);
    // A message in the middle of the work: a tool shows at once, long thinking after a while.
    f.start();
    f.answer();
    f.tool("1", "WebSearch");
    f.done("1");
    f.answer();
    f.think("Comparing the prices");
    f.wait(ANSWERED_MS);
    f.end();
    expect(f.said.slice(2)).toEqual(["Thinking", null, "Searching the web", null, "Comparing the prices"]);
  });

  test("only thinking after an answer waits: between two steps the last one's words stand, no other words come by themselves", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch");
    f.done("1");
    expect(f.timers()).toBe(0);
    f.answer();
    f.tool("2", "Read", { file_path: "soup.md" });
    f.done("2");
    expect(f.timers()).toBe(0);
    f.wait(60_000);
    expect(f.said).toEqual(["Thinking", "Searching the web", null, "Reading soup.md"]);
    // What waits is gone with the next step, the turn's end, and whoever stops following.
    f.answer(); f.think(); expect(f.timers()).toBe(1);
    f.tool("3", "Glob"); expect(f.timers()).toBe(0);
    f.answer(); f.think(); f.end(); expect(f.timers()).toBe(0);
    f.start(); f.answer(); f.think(); f.close(); expect(f.timers()).toBe(0);
    f.wait(60_000);
    expect(f.said.slice(4)).toEqual([null, "Looking for files", null, "Thinking", null]);
  });

  test("a message of files alone is an answer, files under a message are part of it", () => {
    const f = follow();
    f.start();
    f.files();
    f.tool("1", "WebSearch");
    f.files("m3-aaaaa");
    expect(f.said).toEqual(["Thinking", null, "Searching the web"]);
  });

  test("a web search says what it looks for; an address in it is not said", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch", { query: "trains from Lisbon\nto Porto" });
    f.tool("2", "WebSearch", { query: "https://example.com/a?b=c" });
    f.tool("3", "WebSearch", { query: "a question that is much too long for the one line of a bubble and goes on" });
    f.tool("4", "Grep", { query: "somebody's private words" });
    expect(f.said).toEqual(["Thinking", "Searching for trains from Lisbon to Porto", "Searching the web", "Searching for a question that is much too long for the one", "Searching files"]);
  });

  test("a title that says nothing, or carries a path, code or an address, leaves the tool's words", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch");
    for (const t of ["Asking", "Looking into that as well", "Reading /Users/someone/notes.txt", "Running `ls -la`", "Opening https://example.com/a", "Writing to a@example.com"]) f.think(t);
    expect(f.said).toEqual(["Thinking", "Searching the web"]);
  });

  test("running commands never takes a title's place; a tool that says more does", () => {
    const f = follow();
    f.start();
    f.tool("1", "Bash", { command: "ls" });
    f.think("Comparing two recipes");
    f.tool("2", "Bash", { command: "cat x" });
    f.tool("3", "Read", { file_path: "/Users/someone/Recipes/soup.md" });
    expect(f.said).toEqual(["Thinking", "Running commands", "Comparing two recipes", "Reading soup.md"]);
  });

  test("a tool's words stand until something new is said, also once it is done; then the answer is written", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch", { query: "rice" });
    f.wait(4_000);
    f.done("1");
    f.wait(60_000);
    expect(f.said).toEqual(["Thinking", "Searching for rice"]);
    f.write();
    f.answer();
    expect(f.said.slice(2)).toEqual(["Writing", null]);
  });

  test("tools that follow each other go from one's words to the next one's; one that ends beside another leaves the other's", () => {
    const f = follow();
    f.start();
    f.tool("1", "Read", { file_path: "soup.md" });
    f.done("1");
    f.tool("2", "Glob");
    f.tool("3", "WebSearch");
    f.done("3");
    expect(f.said).toEqual(["Thinking", "Reading soup.md", "Looking for files", "Searching the web", "Looking for files"]);
  });

  test("a bot that writes straight after its tool says so at once; a turn that ends says nothing after it", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch");
    f.done("1");
    f.write();
    expect(f.said).toEqual(["Thinking", "Searching the web", "Writing"]);
    f.tool("2", "WebSearch");
    f.done("2");
    f.end();
    expect(f.said.slice(3)).toEqual(["Searching the web"]);
  });

  test("reasoning without a title says Thinking again once the words have stood, and never while a tool runs", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch");
    f.wait(THINK_AGAIN_MS);
    f.think();
    expect(f.said).toEqual(["Thinking", "Searching the web"]);
    f.done("1");
    expect(f.said).toHaveLength(2);
    f.think();
    expect(f.said).toEqual(["Thinking", "Searching the web", "Thinking"]);
  });

  test("the same words are said once; work after an answer has its line again; a helper's tools are not the bot's", () => {
    const f = follow();
    f.start();
    f.tool("1", "Glob"); f.tool("2", "Glob");
    f.answer(); f.answer();
    f.tool("3", "Read", {}, { threadId: "toolu_helper" });
    f.tool("4", "Glob");
    expect(f.said).toEqual(["Thinking", "Looking for files", null, "Looking for files"]);
  });

  test("whoever follows in the middle of a turn is told where it stands; between turns nothing is said", () => {
    const call = { type: "driver", event: { type: "tool_call", threadId: "main", callId: "1", name: "WebSearch", argsJson: "{}" } };
    const result = { type: "driver", event: { type: "tool_result", threadId: "main", callId: "1", output: "", isError: false } };
    const started = { type: "turn_started", origin: { kind: "user" } }, ended = { type: "turn_ended", end: { reason: "end_turn" } };
    expect(follow([started, call], true).said).toEqual(["Searching the web"]);
    expect(follow([call], true).said).toEqual(["Searching the web"]);
    expect(follow([started, call, result], true).said).toEqual(["Searching the web"]);
    expect(follow([started, call, ended], false).said).toEqual([]);
    expect(follow([started, call], false).said).toEqual([]);
  });
});
