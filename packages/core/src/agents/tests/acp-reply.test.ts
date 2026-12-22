// One reply from an ACP agent reads as ONE message, live (streaming text, then the message) and from the log, however the
// agent cut it into pieces; a log written before pieces had a reply joins on read.
import { describe, expect, test } from "bun:test";
import type { AgentEvent, AgentSession, AgentTurnEnd } from "../../contracts/agent-backend";
import type { SessionRecord, TurnControl } from "../../contracts/session-host";
import { projectRecord, projectRecords } from "../../sessions/wire";
import { AgentDriver } from "../driver";

function pacedSession(script: (AgentEvent | number)[]): AgentSession {
  const fns: ((e: AgentEvent) => void)[] = [];
  return {
    agentSessionId: "a1",
    state: () => "idle" as never,
    prompt: async (): Promise<AgentTurnEnd> => {
      for (const e of script) {
        if (typeof e === "number") await new Promise((r) => setTimeout(r, e));
        else for (const fn of fns) fn(e);
      }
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

async function run(script: (AgentEvent | number)[]) {
  const driver = new AgentDriver({ start: async () => pacedSession(script), promptOf: async (i) => ({ text: (i as { text?: string }).text ?? "" }), coalesceMs: 5, threadId: "s_code" });
  const recorded: { type: string; [k: string]: unknown }[] = [];
  const ctl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: { type: string }) => recorded.push(e as never) } as unknown as TurnControl;
  await driver.turn({ from: "user", text: "go", device: "d", sentAt: 1, clientMessageId: "m1" } as never, ctl);
  const records = recorded.map((event, seq) => ({ type: "driver", seq, sessionId: "s_code", ts: 1, event })) as SessionRecord[];
  const opts = { kind: "coding" as const };
  const live = records.flatMap((r) => projectRecord(r, opts) ?? []);
  return { records, live, wire: projectRecords(records, opts) };
}

const say = (text: string): AgentEvent => ({ type: "text", text });
const words = (e: { type: string; [k: string]: unknown }) => [e.type, e["text"] ?? e["delta"]];

describe("an ACP agent's reply", () => {
  test("said in pieces with pauses, cut mid-word and after a slash, is one message with the exact text, live and from the log", async () => {
    const { live, wire } = await run([say("fix something that's been bothering /"), 30, say(" you, or just ch"), 30, say("at.\n\nSecond paragraph.")]);
    const whole = "fix something that's been bothering / you, or just chat.\n\nSecond paragraph.";
    expect(wire.map(words)).toEqual([["assistant_message", whole]]);
    // Live: the pieces are streaming text, the reply's end the one message.
    expect(live.filter((e) => e.type === "assistant_delta").map((e) => e["delta"]).join("")).toBe(whole);
    expect(live.filter((e) => e.type === "assistant_message").map((e) => e["text"])).toEqual([whole]);
  });

  test("a reply said at once is one record, and text, a tool call, then text are two messages", async () => {
    const { records, wire } = await run([say("One."), { type: "tool_call", id: "t1", kind: "execute", title: "bun test", status: "pending" }, say("Two "), 30, say("parts.")]);
    expect(records.filter((r) => r.type === "driver" && (r.event as { type: string }).type === "agent_text").length).toBeGreaterThanOrEqual(2);
    expect(wire.filter((e) => e.type === "assistant_message").map((e) => e["text"])).toEqual(["One.", "Two parts."]);
  });

  test("a reply over the cap is two messages, with every word of it", async () => {
    const a = "a".repeat(120_000);
    const b = "b".repeat(120_000);
    const c = "c".repeat(50);
    const { wire } = await run([say(a), say(b), say(c)]);
    const messages = wire.filter((e) => e.type === "assistant_message").map((e) => e["text"] as string);
    expect(messages).toHaveLength(2);
    expect(messages.join("")).toBe(a + b + c);
  });

  test("pieces, usage, a note, more pieces, the end: one message wherever a page cuts, never two and never none", () => {
    const rec = (seq: number, event: Record<string, unknown>) => ({ type: "driver", seq, sessionId: "s_code", ts: 1, event }) as unknown as SessionRecord;
    const log = [
      rec(0, { type: "agent_text", text: "bother", reply: "r" }),
      rec(1, { type: "agent_usage", inputTokens: 1, outputTokens: 1 }),
      rec(2, { type: "agent_notice", text: "A note." }),
      rec(3, { type: "agent_text", text: "ing /", reply: "r" }),
      rec(4, { type: "agent_text", text: " you", reply: "r" }),
      rec(5, { type: "agent_text_end", reply: "r", text: "bothering / you" }),
    ];
    const said = (events: { type: string; [k: string]: unknown }[]) => events.filter((e) => e.type === "assistant_message").map((e) => e["text"]);
    expect(said(projectRecords(log, { kind: "coding" }))).toEqual(["bothering / you"]);
    for (let cut = 0; cut <= log.length; cut++) {
      const both = [...projectRecords(log.slice(0, cut), { kind: "coding" }), ...projectRecords(log.slice(cut), { kind: "coding" })];
      expect(said(both)).toEqual(["bothering / you"]);
    }
  });

  test("records written before pieces had a reply join on read", () => {
    const rec = (seq: number, event: Record<string, unknown>) => ({ type: "driver", seq, sessionId: "s_code", ts: 1, event }) as unknown as SessionRecord;
    const old = projectRecords([rec(1, { type: "agent_text", text: "bothering " }), rec(2, { type: "agent_text", text: "you" }), rec(3, { type: "agent_tool_call", id: "t", kind: "other", title: "x", status: "pending" }), rec(4, { type: "agent_text", text: "Done." })], { kind: "coding" });
    expect(old.filter((e) => e.type === "assistant_message").map((e) => [e["text"], e.seq])).toEqual([["bothering you", 1], ["Done.", 4]]);
  });
});
