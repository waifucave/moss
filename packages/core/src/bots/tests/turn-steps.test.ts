// The line a bot's turn shows (turn-steps.ts): which step stands, and when it changes.
import { describe, expect, test } from "bun:test";
import type { SessionRecord } from "../../contracts/session-host";
import { THINK_AGAIN_MS, TurnSteps } from "../turn-steps";

function follow(records: { type: string; [k: string]: unknown }[] = [], running = false) {
  let at = 1_000;
  const said: (string | null)[] = [];
  const steps = new TurnSteps({ session: "b_cook", now: () => at, say: (t) => said.push(t) });
  const record = (r: { type: string; [k: string]: unknown }) => ({ seq: 1, sessionId: "b_cook", ts: at, ...r }) as unknown as SessionRecord;
  steps.begin(records.map(record), running);
  const start = () => steps.record(record({ type: "turn_started", origin: { kind: "user" } }));
  return {
    said, start, wait: (ms: number) => { at += ms; },
    end: () => steps.record(record({ type: "turn_ended", end: { reason: "end_turn" } })),
    think: (title?: string) => steps.event({ type: "thinking_delta", threadId: "main", blockId: "b", phase: title === undefined ? "start" : "delta", ...(title === undefined ? {} : { title }) }),
    tool: (callId: string, name: string, args: unknown = {}, more: Record<string, unknown> = {}) => steps.event({ type: "tool_call", threadId: "main", callId, name, argsJson: JSON.stringify(args), ...more }),
    done: (callId: string) => steps.event({ type: "tool_result", threadId: "main", callId, output: "", isError: false }),
    write: () => steps.event({ type: "assistant_delta", threadId: "main", delta: "Do" }),
    bubble: () => steps.event({ type: "reply_bubble", text: "Done.\n\n", first: true }),
    answer: () => steps.record(record({ type: "driver", event: { type: "assistant_message", threadId: "main", text: "Done." } })),
  };
}

describe("a bot's steps", () => {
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

  test("a title that says nothing, or carries a path, code or an address, leaves the tool's words", () => {
    const f = follow();
    f.start();
    f.tool("1", "WebSearch", { query: "somebody's private question" });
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

  test("a tool that ends changes nothing; reasoning without a title says Thinking again once the words have stood", () => {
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
    const started = { type: "turn_started", origin: { kind: "user" } }, ended = { type: "turn_ended", end: { reason: "end_turn" } };
    expect(follow([started, call], true).said).toEqual(["Searching the web"]);
    expect(follow([call], true).said).toEqual(["Searching the web"]);
    expect(follow([started, call, ended], false).said).toEqual([]);
    expect(follow([started, call], false).said).toEqual([]);
  });
});
