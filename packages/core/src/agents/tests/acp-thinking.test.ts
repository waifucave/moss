// An ACP agent's thoughts reach the apps as a runtime session's thinking does: `thinking_delta` while they stream, one
// `thinking_block` when the kind of output switches or the turn ends, titled by the same rules (projector/thinking-title.ts).
import { describe, expect, test } from "bun:test";
import type { AgentEvent, AgentSession, AgentTurnEnd } from "../../contracts/agent-backend";
import type { SessionRecord, TurnControl } from "../../contracts/session-host";
import { HISTORY_EVENT_TYPES } from "../../sessions/history";
import { filterRemoteStreamEvent } from "../../sessions/remote-stream";
import { projectRecords } from "../../sessions/wire";
import { AgentDriver } from "../driver";

function scriptedSession(script: AgentEvent[]): AgentSession {
  const fns: ((e: AgentEvent) => void)[] = [];
  return {
    agentSessionId: "a1",
    state: () => "idle" as never,
    prompt: async (): Promise<AgentTurnEnd> => {
      for (const e of script) for (const fn of fns) fn(e);
      return { stopReason: "end_turn", text: "done" } as AgentTurnEnd;
    },
    cancel: async () => {},
    setConfig: async () => {},
    stop: async () => {},
    onPermission: () => {},
    onEvent: (fn) => {
      fns.push(fn);
      return () => void fns.splice(fns.indexOf(fn), 1);
    },
    lastProgressAt: () => Date.now(),
  };
}

async function run(script: AgentEvent[]) {
  const driver = new AgentDriver({ start: async () => scriptedSession(script), promptOf: async (i) => ({ text: (i as { text?: string }).text ?? "" }), coalesceMs: 0, threadId: "s_code" });
  const recorded: { type: string; [k: string]: unknown }[] = [];
  const ctl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: { type: string }) => recorded.push(e as never) } as unknown as TurnControl;
  await driver.turn({ from: "user", text: "go", device: "d", sentAt: 1, clientMessageId: "m1" } as never, ctl);
  // What the host stores: everything but the transient streaming events.
  const stored = recorded.filter((e) => e.type !== "thinking_delta");
  const records = stored.map((event, seq) => ({ type: "driver", seq, sessionId: "s_code", ts: 1, event })) as SessionRecord[];
  return { live: recorded.filter((e) => e.type === "thinking_delta"), wire: projectRecords(records, { kind: "coding" }) };
}

describe("an ACP agent's thoughts", () => {
  test("stream as thinking_delta and close as one thinking_block, titled by a bold heading first", async () => {
    const { live, wire } = await run([
      { type: "thought", text: "**Reading the config**\n\n" },
      { type: "thought", text: "The file sets the port." },
    ]);
    expect(live[0]).toMatchObject({ phase: "start", kind: "summary", threadId: "s_code" });
    expect(live.filter((e) => e["phase"] === "delta").map((e) => e["text"]).join("")).toBe("**Reading the config**\n\nThe file sets the port.");
    const blocks = wire.filter((e) => e.type === "thinking_block");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ text: "**Reading the config**\n\nThe file sets the port.", title: "Reading the config", threadId: "s_code" });
    expect(blocks[0]!["blockId"]).toBe(live[0]!["blockId"]);
  });

  test("with no heading the block takes an action title from the text", async () => {
    const { wire } = await run([{ type: "thought", text: "Let me read the files." }]);
    expect(wire.find((e) => e.type === "thinking_block")).toMatchObject({ title: "Reading the files" });
  });

  test("text after a thought closes the block, and no thought text is in the message", async () => {
    const { wire } = await run([
      { type: "thought", text: "First idea. " },
      { type: "thought", text: "Second part." },
      { type: "text", text: "Here is the answer." },
      { type: "thought", text: "Another thought." },
    ]);
    expect(wire.map((e) => [e.type, e["text"]])).toEqual([
      ["thinking_block", "First idea. Second part."],
      ["assistant_message", "Here is the answer."],
      ["thinking_block", "Another thought."],
    ]);
  });

  test("a phone's stream and history carry the block as a runtime session's, without its text", async () => {
    const { wire } = await run([{ type: "thought", text: "**Reading the config**\n\nBody." }]);
    const block = wire.find((e) => e.type === "thinking_block")!;
    expect(HISTORY_EVENT_TYPES.has("thinking_block")).toBe(true);
    expect(filterRemoteStreamEvent(block as never)).toMatchObject({ type: "thinking_block", title: "Reading the config", text: "" });
  });
});
