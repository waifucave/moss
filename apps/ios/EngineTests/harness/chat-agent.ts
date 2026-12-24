// The agent of the harnesses' chats (both phones'): the scripted one, which besides can go on from an earlier answer, and keeps a saved
// conversation where MOSS's own agent keeps its, under an id of its own. A message written anew needs the first; Move takes the second along.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const core = join(resolve(import.meta.dir, "../../../.."), "packages/core");
const { FakeAgentBackend, WELL_BEHAVED_QUIRKS } = await import(join(core, "src/contracts/fakes/agent-backend"));
const { storeProjectsDir } = await import(join(core, "src/agent/paths"));

export function chatAgent(o: { home: string; clock: unknown }) {
  const agent = new FakeAgentBackend({
    id: "moss-code", clock: o.clock, script: Array.from({ length: 50 }, () => [{ say: "Coding reply" }, { end: "end_turn" }]),
    quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } },
  });
  const start = agent.start.bind(agent);
  agent.start = async (spec: { reattach?: unknown }) => {
    const session = await start(spec);
    if (spec.reattach === undefined) session.agentSessionId = randomUUID();
    const prompt = session.prompt.bind(session);
    session.prompt = async (input: { text: string }) => {
      const dir = join(storeProjectsDir(o.home), "chats");
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `${session.agentSessionId}.jsonl`), `${JSON.stringify({ type: "user", text: input.text })}\n`);
      return prompt(input);
    };
    return session;
  };
  return agent;
}
