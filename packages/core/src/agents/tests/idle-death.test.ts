// A message to an idle agent whose process died: the driver starts it again before the turn, so the message is answered
// and not used up on a turn that fails "The agent's process exited."
import { describe, expect, test } from "bun:test";
import type { AgentSession, AgentSessionState, AgentTurnEnd } from "../../contracts/agent-backend";
import type { TurnControl } from "../../contracts/session-host";
import { AgentDriver } from "../driver";

function fakeSession(id: string, prompts: string[]): AgentSession & { die(): void } {
  let state: AgentSessionState = "idle";
  return {
    agentSessionId: id,
    state: () => state,
    prompt: async (input) => {
      if (state === "failed") throw Object.assign(new Error("the agent's process exited"), { code: "closed" });
      prompts.push(`${id}:${input.text}`);
      return { stopReason: "end_turn", text: `answered by ${id}` } as unknown as AgentTurnEnd;
    },
    cancel: async () => {},
    setConfig: async () => {},
    stop: async () => { state = "stopped"; },
    onPermission: () => {},
    onEvent: () => () => {},
    lastProgressAt: () => 0,
    die: () => { state = "failed"; },
  };
}

describe("an idle agent whose process died", () => {
  test("a message to it restarts it and is answered, not used up", async () => {
    const prompts: string[] = [];
    const made: (AgentSession & { die(): void })[] = [];
    const driver = new AgentDriver({
      start: async () => { const s = fakeSession(`p${made.length + 1}`, prompts); made.push(s); return s; },
      promptOf: async (i) => ({ text: (i as { text?: string }).text ?? "" }),
      coalesceMs: 0,
    });
    const ctl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
    const input = (text: string) => ({ from: "user", text, device: "d", sentAt: 1, clientMessageId: text }) as never;
    try {
      expect(await driver.turn(input("one"), ctl)).toMatchObject({ reason: "end_turn" });
      made[0]!.die();
      const second = await driver.turn(input("two"), ctl);
      expect(second).toMatchObject({ reason: "end_turn", text: "answered by p2" });
      expect(prompts).toEqual(["p1:one", "p2:two"]);
      expect(made).toHaveLength(2);
    } finally {
      await driver.stop();
    }
  });
});
