// https://agentclientprotocol.com/protocol/v1/session-list ("Opaque cursor token")
// https://opencode.ai/docs/acp/ ("session/load replays the saved messages.")
// OpenCode 17502a19, packages/cli/src/acp/service.ts:174-228 and replay.ts:46-66.
// ACP v1 session/list and session/load. A listing is only metadata. Only
// display text from the chosen session is imported, never calls or grants.
import { obj, str, textOf } from "@waifucave/clover-agent-sdk/acp";
import { ContractError } from "../../contracts/common";

import type { OutsideSession } from "../../contracts/agent-backend";
export type { OutsideSession };
export interface PastMessage { role: "user" | "assistant"; text: string }

export async function listOutside(request: (params: { cursor?: string }) => Promise<unknown>): Promise<OutsideSession[]> {
  const found = new Map<string, OutsideSession>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = obj(await request(cursor ? { cursor } : {}));
    if (!Array.isArray(page?.sessions)) throw new ContractError("failed", "The agent returned no session list.");
    for (const raw of page.sessions) {
      const row = obj(raw);
      const sessionId = str(row?.sessionId);
      const cwd = str(row?.cwd);
      if (!sessionId || !cwd || sessionId.length > 512 || cwd.length > 4096 || /[\x00-\x1f]/.test(sessionId + cwd)) continue;
      if (obj(row?._meta)?.["opencode/child-session"] || found.has(sessionId)) continue;
      const title = str(row?.title)?.replace(/[\x00-\x1f]/g, " ").trim().slice(0, 120) || "Untitled session";
      const updatedAt = Date.parse(str(row?.updatedAt) ?? "");
      found.set(sessionId, { sessionId, cwd, title, ...(Number.isFinite(updatedAt) ? { updatedAt } : {}) });
      if (found.size >= 10000) break;
    }
    cursor = str(page.nextCursor);
    if (!cursor || cursors.has(cursor) || cursor.length > 8192) break;
    cursors.add(cursor);
  } while (found.size < 10000 && cursors.size < 100);
  return [...found.values()];
}

export class OutsideHistory {
  readonly messages: PastMessage[] = [];
  #lastId?: string;
  #size = 0;
  #overflow = false;

  update(params: unknown, sessionId: string) {
    const envelope = obj(params);
    if (envelope?.sessionId !== sessionId) return;
    const update = obj(envelope.update);
    const role = update?.sessionUpdate === "user_message_chunk" ? "user"
      : update?.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
    if (!role || this.#overflow || obj(update?.content)?.type !== "text") return;
    const text = textOf(update?.content);
    if (!text) return;
    const id = str(update?.messageId);
    const last = this.messages.at(-1);
    this.#size += text.length;
    if (this.#size > 16_000_000 || this.messages.length >= 20000) { this.#overflow = true; return; }
    if (last && last.role === role && id === this.#lastId) last.text += text;
    else this.messages.push({ role, text });
    this.#lastId = id;
    if (this.messages.at(-1)!.text.length > 1_000_000) this.#overflow = true;
  }

  check() {
    if (this.#overflow) throw new ContractError("refused", "This conversation is too large to import.");
  }
}
