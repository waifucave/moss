// What a restart stopped goes to an agent ahead of its prompt, and is no part of the person's message: the prompt is made of
// their words alone, and a command of the agent's own ("/…") goes as it was typed.
import { expect, test } from "bun:test";
import type { AgentSession, AgentTurnEnd } from "../../contracts/agent-backend";
import type { TurnControl } from "../../contracts/session-host";
import { AgentDriver } from "../driver";

test("an agent's prompt has the line about a stopped command ahead of the person's words, which are read as they wrote them", async () => {
  const sent: string[] = [], read: string[] = [];
  let asked = 0;
  const driver = new AgentDriver({
    start: async () => ({
      agentSessionId: "p1", state: () => "idle", cancel: async () => {}, setConfig: async () => {}, stop: async () => {}, onPermission: () => {}, onEvent: () => () => {}, lastProgressAt: () => 0,
      prompt: async (input) => { sent.push(input.text); return { stopReason: "end_turn", text: "answered" } as unknown as AgentTurnEnd; },
    }) satisfies AgentSession,
    promptOf: async (i) => { const text = (i as { text: string }).text; read.push(text); return { text }; },
    coalesceMs: 0,
  });
  const ctl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {}, takeStopped: () => { asked++; return "[stopped: Run the dev server]"; } } as unknown as TurnControl;
  const input = (text: string) => ({ from: "user", text, device: "d", sentAt: 1, clientMessageId: text }) as never;
  try {
    await driver.turn(input("Is it still up?"), ctl);
    await driver.turn(input("/compact"), ctl);
    expect(read).toEqual(["Is it still up?", "/compact"]);
    expect(sent).toEqual(["[stopped: Run the dev server]\n\nIs it still up?", "/compact"]);
    expect(asked).toBe(1);
  } finally {
    await driver.stop();
  }
});
