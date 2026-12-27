// The person's Stop that lands while an agent's turn is still turning its input into a prompt (`promptOf`): the turn
// ends interrupted and the agent is sent nothing.
import { describe, expect, test } from "bun:test";
import type { AgentSession, AgentTurnEnd } from "../../contracts/agent-backend";
import type { TurnControl } from "../../contracts/session-host";
import { AgentDriver } from "../driver";

function fakeSession(prompts: string[], cancels: { n: number }): AgentSession {
  return {
    agentSessionId: "p1",
    state: () => "idle",
    prompt: async (input) => {
      prompts.push(input.text);
      return { stopReason: "end_turn", text: "answered" } as unknown as AgentTurnEnd;
    },
    cancel: async () => { cancels.n += 1; },
    setConfig: async () => {},
    stop: async () => {},
    onPermission: () => {},
    onEvent: () => () => {},
    lastProgressAt: () => 0,
  };
}

describe("an agent's turn stopped before its prompt goes out", () => {
  test("a Stop during promptOf sends no prompt, and the turn ends interrupted", async () => {
    const prompts: string[] = [];
    const cancels = { n: 0 };
    let made: (() => void) | undefined;
    const ac = new AbortController();
    const driver = new AgentDriver({
      start: async () => fakeSession(prompts, cancels),
      // The prompt takes a while (pictures read from disk, say): the Stop comes meanwhile.
      promptOf: (i) => new Promise((resolve) => { made = () => resolve({ text: (i as { text?: string }).text ?? "" }); }),
      coalesceMs: 0,
    });
    const ctl = { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
    const input = { from: "user", text: "go", device: "d", sentAt: 1, clientMessageId: "go" } as never;
    try {
      const turn = driver.turn(input, ctl);
      for (let i = 0; i < 50 && made === undefined; i++) await new Promise((r) => setTimeout(r, 1));
      expect(made).toBeDefined();
      ac.abort("interrupted");
      made!();
      expect(await turn).toMatchObject({ reason: "interrupted" });
      expect(prompts).toEqual([]);
    } finally {
      await driver.stop();
    }
  });
});

test("a session stopped while its message waits for the agent before to be gone: no other agent is started, and the turn ends stopped", async () => {
  const prompts: string[] = [], recorded: string[] = [];
  let starts = 0, idle: (() => void) | undefined, gone: (() => void) | undefined;
  const driver = new AgentDriver({
    // An agent that takes its time to end.
    start: async () => { starts++; return Object.assign(fakeSession(prompts, { n: 0 }), { stop: () => new Promise<void>((r) => { gone = r; }) }); },
    after: (_ms, fn) => { idle = fn; return () => { idle = undefined; }; },
    promptOf: async (i) => ({ text: (i as { text?: string }).text ?? "" }),
    coalesceMs: 0,
  });
  await driver.warm();
  idle!();
  const turn = driver.turn({ from: "user", text: "go", device: "d", sentAt: 1, clientMessageId: "go" } as never, { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: { type: string }) => void recorded.push(e.type) } as unknown as TurnControl);
  const stopped = driver.stop();
  gone!();
  await stopped;
  expect(await turn).toEqual({ reason: "stopped", unread: true }); // its next agent is given the message
  expect([starts, prompts, recorded]).toEqual([1, [], []]);
});
