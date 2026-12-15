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
