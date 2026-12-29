// What stands beside a coding session (the owner, 2026-12-23): its side chats, each a tab of the panel, and a new session that goes on
// from an answer. The engine makes both (`session.sideChat`, `session.branch`); this is what the window knows and says about them.
import { useEffect, useRef, useState } from "react";
import { saidWords, useKeptHere } from "@waifucave/moss-plugin-sdk/ui";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { plain, type Text } from "./local";
import { S } from "./strings";

type Core = { call(method: string, params: unknown): Promise<unknown> };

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

/** A session's side chats, the one last used first. */
export const sideChatsOf = (sessions: readonly SessionView[], id: string | undefined): SessionView[] =>
  id === undefined ? [] : sessions.filter((s) => s.sideOf === id).sort((a, b) => b.updatedAt - a.updatedAt);

export const sideTitle = (s: Pick<SessionView, "title"> | undefined): string => s?.title?.trim() || S.views["side-chat"]!;

/** A question on its way to a side chat that isn't there yet, or one that didn't go. */
export interface SideAsk { about?: string; text?: string; going?: boolean; note?: string }
export interface SideDraft { read(): SideAsk; write(text: string, about?: string): void }

/** Before the first send there isn't a session id for the question. Use the parent and panel tab for its boxes.
 *  Keep only the quoted excerpt, never the whole answer, an error or the pending state of a request. */
export function useSideDrafts() {
  const here = useKeptHere();
  const drafts = useRef(new Map<string, SideAsk>());
  return (session: string, tab: string, keep: boolean): SideDraft => {
    const name = `${tab}:words:${session}`, quote = `${tab}:quote:${session}`;
    return {
      read(): SideAsk {
        const draft = drafts.current.get(name);
        if (draft) return draft;
        const boxes = keep ? here.read().boxes : undefined;
        const came = { text: boxes?.[name]?.words ?? "", about: boxes?.[quote]?.words };
        drafts.current.set(name, came);
        return came;
      },
      write(text: string, about?: string) {
        const excerpt = text && about ? quoteOf(about) : "";
        drafts.current.set(name, { text, about });
        if (!keep) return;
        here.box(name, text, []);
        here.box(quote, excerpt, []);
      },
    };
  };
}

/** The most of an answer a question quotes: the side chat remembers the conversation, so its beginning says which one is meant. */
const QUOTED_MAX = 280;
/** An answer as a question quotes it: its words without their Markdown, cut between two words. */
export function quoteOf(answer: string): string {
  const words = answer.replace(/```[^\n]*\n?/g, "").replace(/^\s*(?:[-*+]|\d+\.|#{1,6}|>)\s+/gm, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  if (words.length <= QUOTED_MAX) return words;
  const cut = words.slice(0, QUOTED_MAX + 1);
  return cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : QUOTED_MAX);
}
/** The person's question, with the words it is about quoted over it. */
export const asQuestion = (question: string, about: string | undefined): string => {
  const quote = about === undefined ? "" : quoteOf(about);
  return quote === "" ? question : `\u201c${quote}\u201d\n\n${question}`;
};

/** The engine's reason, as a person reads it. */
export function reasonOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return saidWords(raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(Error|LayerError|ContractError):\s*/, "").trim()) || S.besideFailed;
}
