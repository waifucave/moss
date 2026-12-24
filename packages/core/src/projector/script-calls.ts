// The SDK also uses parent_tool_use_id for delegated agents. Only a live
// exec call establishes script ancestry. Never infer it from an id prefix,
// arguments supplied by the model, or the order in which calls finish.
// A call of a delegated agent is named apart (`agentOf`): the call that sent that agent off.
import { asAssistantFrame, asUserFrame, threadIdOf } from "./conversation";
import type { ProtocolSdkMessage } from "./types";

const AGENT_CALLS_KEPT = 2_000;

export interface ScriptAction { parentCallId: string; threadId: string; name: string }

export class ScriptCalls {
  readonly #scripts = new Map<string, string>();
  readonly #actions = new Map<string, ScriptAction>();
  readonly #agents = new Map<string, string>();

  observe(message: unknown): void {
    if (!message || typeof message !== "object") return;
    const frame = message as ProtocolSdkMessage;
    const assistant = asAssistantFrame(frame);
    if (assistant) {
      const parent = assistant.parent_tool_use_id;
      const thread = parent ? this.#scripts.get(parent) : undefined;
      for (const b of assistant.message.content) {
        if (b.type !== "tool_use" || typeof b.id !== "string" || !b.id || typeof b.name !== "string" || !b.name) continue;
        if (parent && thread === undefined && b.id !== parent) this.#sent(b.id, parent);
        if (parent && thread && b.id !== parent) this.#actions.set(b.id, { parentCallId: parent, threadId: thread, name: b.name });
        if (b.name === "exec" && b.id.length <= 256) this.#scripts.set(b.id, thread ?? threadIdOf(assistant));
      }
    } else if (this.#scripts.size) {
      const user = asUserFrame(frame);
      if (user) for (const b of user.message.content) {
        if (b.type === "tool_result" && typeof b.tool_use_id === "string") this.#scripts.delete(b.tool_use_id);
      }
    }
  }

  /** Kept over a turn's end: an agent in the background goes on. The newest are kept. */
  #sent(id: string, parent: string): void {
    this.#agents.set(id, parent);
    if (this.#agents.size > AGENT_CALLS_KEPT) this.#agents.delete(this.#agents.keys().next().value!);
  }

  action(id: string, finished = false): ScriptAction | undefined {
    const info = this.#actions.get(id);
    if (finished) this.#actions.delete(id);
    return info;
  }

  /** The call that sent off the agent a call belongs to. */
  agentOf(id: string): string | undefined { return this.#agents.get(id); }

  clear(): void { this.#scripts.clear(); this.#actions.clear(); }
}
