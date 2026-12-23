// What stands beside a coding session (the owner, 2026-12-23): its side chats, each a tab of the panel, and a new session that goes on
// from an answer. The engine makes both (`session.sideChat`, `session.branch`); this is what the window knows and says about them.
import { useEffect, useState } from "react";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { plain, type Text } from "./local";
import { S } from "./strings";

type Core = { call(method: string, params: unknown): Promise<unknown>; on?(event: string, listener: (event: Record<string, unknown>) => void): () => void };

/** What a session's agent can do beside it, as `agent.backends` says. */
export interface BesideAgent { name: string; branches?: "answer" | "end"; sideChats?: boolean }

/** The agent of the session shown; undefined until it is known. */
export function useBesideAgent(core: Core | undefined, backend: string | undefined): BesideAgent | undefined {
  const [known, setKnown] = useState<{ backend: string; agent: BesideAgent } | undefined>(undefined);
  useEffect(() => {
    if (core === undefined || backend === undefined) return;
    let live = true;
    void Promise.resolve(core.call("agent.backends", {})).then((r) => {
      const b = (r as { backends?: ({ id: string; name?: Text } & BesideAgent)[] } | undefined)?.backends?.find((x) => x.id === backend);
      if (live && b !== undefined) setKnown({ backend, agent: { name: plain(b.name) || backend, ...(b.branches ? { branches: b.branches } : {}), ...(b.sideChats ? { sideChats: true } : {}) } });
    }, () => undefined);
    return () => { live = false; };
  }, [core, backend]);
  return known?.backend === backend ? known?.agent : undefined;
}

/** The sessions a person deleted while the window is open: a list that is only ever added to would keep them. */
export function useDeletedSessions(core: Core | undefined): ReadonlySet<string> {
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => core?.on?.("session_removed", (e) => { if (typeof e.id === "string") { const id = e.id; setGone((was) => new Set(was).add(id)); } }), [core]);
  return gone;
}

/** A session's side chats, the one last used first. */
export const sideChatsOf = (sessions: readonly SessionView[], id: string | undefined, gone: ReadonlySet<string>): SessionView[] =>
  id === undefined ? [] : sessions.filter((s) => s.sideOf === id && !gone.has(s.id)).sort((a, b) => b.updatedAt - a.updatedAt);

export const sideTitle = (s: Pick<SessionView, "title"> | undefined): string => s?.title?.trim() || S.views["side-chat"]!;

/** A question on its way to a side chat that isn't there yet, or one that didn't go. */
export interface SideAsk { about?: string; text?: string; going?: boolean; note?: string }

/** The most of an answer a question quotes: the side chat remembers the conversation, this only says which part is meant. */
const QUOTED_MAX = 1_200;
/** The person's question, with the words it is about quoted over it. */
export function asQuestion(question: string, about: string | undefined): string {
  const words = about?.trim();
  if (!words) return question;
  const cut = words.length > QUOTED_MAX ? `${words.slice(0, QUOTED_MAX).trimEnd()} […]` : words;
  return `${cut.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n")}\n\n${question}`;
}

/** The engine's reason, as a person reads it. */
export function reasonOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(Error|LayerError|ContractError):\s*/, "").trim() || S.besideFailed;
}
