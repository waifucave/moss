// The SDK also uses parent_tool_use_id for delegated agents. Only a live
// exec call establishes script ancestry. Never infer it from an id prefix,
// arguments supplied by the model, or the order in which calls finish.
import { asAssistantFrame, asUserFrame, threadIdOf } from "./conversation";
import type { ProtocolSdkMessage } from "./types";

export interface ScriptAction { parentCallId: string; threadId: string; name: string }

export class ScriptCalls {
  readonly #scripts = new Map<string, string>();
  readonly #actions = new Map<string, ScriptAction>();

  observe(message: unknown): void {
    if (!message || typeof message !== "object") return;
    const frame = message as ProtocolSdkMessage;
    const assistant = asAssistantFrame(frame);
    if (assistant) {
      const parent = assistant.parent_tool_use_id;
      const thread = parent ? this.#scripts.get(parent) : undefined;
      for (const b of assistant.message.content) {
        if (b.type !== "tool_use" || typeof b.id !== "string" || !b.id || typeof b.name !== "string" || !b.name) continue;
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

  action(id: string, finished = false): ScriptAction | undefined {
    const info = this.#actions.get(id);
    if (finished) this.#actions.delete(id);
    return info;
  }

  clear(): void { this.#scripts.clear(); this.#actions.clear(); }
}
