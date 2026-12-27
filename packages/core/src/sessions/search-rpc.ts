// `session.search`: the person's coding sessions by words said in them (said.ts), for MOSS Code's search window, with the
// previous app's coding sessions by what its archive lists them under.
import { SESSIONS_METHODS, type SessionView } from "@waifucave/moss-protocol";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { sessionLogPath } from "./ids";
import { SaidWords } from "./said";

const LIMIT = 30;
const OLD_MAX = 20;

export interface OldSession { id: string; title?: string; at: number }

/** The previous app's coding sessions among what `archive.list` answers: its chats are a bot's, which MOSS Code doesn't show. */
export function oldCodeSessions(answer: unknown): OldSession[] {
  const { sessions } = answer as { sessions: { id: string; title?: string; mode: string; updatedAt: number }[] };
  return sessions.filter((s) => s.mode === "code").slice(0, OLD_MAX).map((s) => ({ id: s.id, ...(s.title === undefined ? {} : { title: s.title }), at: s.updatedAt }));
}

export function sessionSearch(o: { home: string; list(): SessionView[]; old?(query: string): Promise<OldSession[]>; log?(line: string): void }): { handlers: Record<string, MethodHandler>; close(): void } {
  const M = SESSIONS_METHODS.sessionSearch;
  const said = new SaidWords({
    sessions: () => o.list().flatMap((v) => {
      if (v.kind !== "coding" && v.kind !== "agent") return [];
      const under = (v as { sideOf?: string }).sideOf;
      const version = v.chat?.version;
      return [{ id: v.id, kind: v.kind, path: sessionLogPath(o.home, v.bot, v.id), updatedAt: v.updatedAt, ...(under === undefined ? {} : { under }), ...(version === undefined ? {} : { after: version.at }) }];
    }),
    ...(o.log === undefined ? {} : { log: o.log }),
  });
  return {
    handlers: {
      [M.name]: handler(M, async ({ query, limit }, ctx) => {
        requireUser(ctx, "search their sessions");
        const [found, old] = await Promise.all([said.search(query, limit ?? LIMIT, true), o.old?.(query).catch(() => []) ?? []]);
        return { ...found, old };
      }),
    },
    close: () => said.close(),
  };
}
