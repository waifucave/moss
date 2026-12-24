// A line kept for a project's main agent (`TurnControl.takeNotes`) goes to it with the words of its next turn. A turn started only for what
// the agent began on its own sends no words, so the line waits for the turn after it.
import { expect, test } from "bun:test";
import type { AgentSession, AgentTurnEnd } from "../../contracts/agent-backend";
import type { TurnControl, TurnInput } from "../../contracts/session-host";
import { AgentDriver, LATE_RESULT_TASK } from "../driver";

test("a kept line isn't taken by a turn for the agent's own background work, and reaches it with the next message", async () => {
  const sent: { text: string; late?: boolean }[] = [];
  const session = {
    agentSessionId: "a1", state: () => "idle", cancel: async () => {}, setConfig: async () => {}, stop: async () => {}, onPermission: () => {}, onEvent: () => () => {}, lastProgressAt: () => 0,
    prompt: async (p: { text: string; late?: boolean }) => { sent.push(p); return { stopReason: "end_turn", text: "ok" } as AgentTurnEnd; },
  } as unknown as AgentSession;
  const driver = new AgentDriver({ start: async () => session, promptOf: async (i) => ({ text: (i as { text?: string }).text ?? "" }), coalesceMs: 0, keepsNotes: () => true });
  const notes: TurnInput[] = [{ from: "note", label: "Project", text: "A session was added." } as TurnInput];
  const ctl = { signal: new AbortController().signal, onFold: () => () => {}, record: () => {}, takeNotes: () => notes.splice(0) } as unknown as TurnControl;

  await driver.turn({ from: "task", task: LATE_RESULT_TASK, status: "completed", label: "", text: "Background work finished" } as TurnInput, ctl);
  expect(notes).toHaveLength(1);
  expect(sent[0]).toMatchObject({ late: true });
  expect(sent[0]!.text).not.toContain("A session was added.");

  await driver.turn({ from: "user", text: "Go on.", device: "d", sentAt: 1, clientMessageId: "m1" } as TurnInput, ctl);
  expect(notes).toHaveLength(0);
  expect(sent[1]!.text).toBe("[Project] A session was added.\n\nGo on.");
});
