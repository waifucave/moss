// `bot.delete` (the deletion lane, item 4): the person deletes a bot for good, listed or archived, from an app (on the
// engine's card) or their own terminal. Archive (`bot.remove`) stays as it is, beside it. The bot service archives a
// live bot first and then deletes the archive's copy (records.ts `deleteArchived`, journaled in its mark); what is kept
// beside its sessions goes after (`session-files.ts`).
//
// A bot a plugin still brings (one the move hasn't made a record of) isn't the person's to delete here: they remove its
// plugin, which takes its definition; its memory and conversation stay under its id until it is moved and deleted.
import { BOTS_METHODS, ERR } from "@waifucave/moss-protocol";
import { handler, MethodError, type CardOpener, type MethodHandler } from "../devices/rpc";
import { byThePerson } from "./person";
import { AGENT_KEEPS, ONLY_HERE, placedRows } from "./session-rpc";
import { mainSessionIdFor } from "../sessions/ids";
import { tombstoneBot, tombstoneConversation, tombstoneSessions } from "./tombstones";
import { journalSessionDeletion, LeftBehind, removeSessionFiles, removeWhatIsLeft, type SessionFileDeps } from "./session-files";
import { agentSessionsOf, placedOf } from "./agent-sessions";
import { orderThere, settleThere, type PlacedDeps } from "./placed";
import { nameInLine } from "../approvals/title-name";

export interface BotDeletionMethodsDeps {
  home: string;
  bots: {
    /** The bot's name as the person sees it, listed or archived; undefined when there is no such bot to delete. */
    nameOf(id: string): string | undefined;
    deleteBot(id: string, before?: (sessions: string[]) => void | Promise<void>): Promise<string[]>;
    sessionRemoved(id: string): void;
    /** The ids of the bot's sessions, listed or archived. */
    sessionsOf?(id: string): string[];
  };
  /** The computers that run the bot's agents. */
  placed?: PlacedDeps;
  openCard: CardOpener;
  files?: Omit<SessionFileDeps, "home">;
  now?(): number;
  log?(line: string): void;
}

export async function deleteBot(deps: BotDeletionMethodsDeps, id: string): Promise<void> {
  // (Its main conversation is always among them: with it goes the bot's scratch folder.)
  const as = (ids: string[]) => [...new Set([mainSessionIdFor(id), ...ids])].map((s) => ({ id: s, bot: id, kind: "bot" }));
  const at = deps.now?.() ?? Date.now();
  // Before anything goes: sync never brings back its memory or its sessions; its main conversation's id is reused by a
  // bot made again with this id, so there only what was written before now is refused.
  tombstoneBot(deps.home, id, at);
  tombstoneConversation(deps.home, mainSessionIdFor(id), at);
  // Journaled before the bot's copy goes (`before`), so a stop in the middle still removes what is kept beside them.
  const sessions = await deps.bots.deleteBot(id, async (ids) => {
    tombstoneSessions(deps.home, ids.filter((s) => s !== mainSessionIdFor(id)), at);
    const saved = await agentSessionsOf(deps.home, as(ids));
    journalSessionDeletion(deps.home, as(ids).map((s) => ({ ...s, saved: saved.get(s.id) ?? [] })));
    if (deps.placed !== undefined) orderThere(deps.home, (await placedOf(deps.home, as(ids), deps.placed.self())).map((p) => ({ ...p, saved: saved.get(p.id) ?? [] })));
  });
  let left: LeftBehind | undefined;
  await removeSessionFiles(filesOf(deps), as(sessions)).catch((err: unknown) => { if (!(err instanceof LeftBehind)) throw err; left = err; });
  for (const s of sessions) deps.bots.sessionRemoved(s);
  if (left !== undefined) throw left;
}

const filesOf = (deps: BotDeletionMethodsDeps): SessionFileDeps => ({ home: deps.home, ...(deps.files ?? {}), ...(deps.log ? { log: deps.log } : {}) });

export function botDeletionMethods(deps: BotDeletionMethodsDeps): Record<string, MethodHandler> {
  const M = BOTS_METHODS;
  return {
    [M.botDelete.name]: handler(M.botDelete, async (p, ctx) => {
      const name = deps.bots.nameOf(p.id);
      if (name === undefined) throw new MethodError(ERR.NOT_FOUND, `no bot ${p.id} to delete (a bot a plugin brings goes with its plugin)`);
      /** It is deleted, and some of its conversations' files are still there. */
      let left: LeftBehind | undefined;
      const placed = deps.placed === undefined ? [] : await placedOf(deps.home, (deps.bots.sessionsOf?.(p.id) ?? []).map((s) => ({ id: s, bot: p.id })), deps.placed.self());
      const ask = (): ReturnType<typeof byThePerson<{ later?: string[] }>> => byThePerson(ctx, {
        what: "delete a bot", confirm: p.confirm, openCard: deps.openCard,
        card: {
          change: "bot-delete",
          title: left === undefined ? "Delete this bot?" : "Some of its files couldn't be deleted. Try again?",
          asks: left === undefined ? "Delete a bot?" : "Try again?",
          ...(left === undefined ? { does: `delete ${nameInLine(name) ?? "this bot"} for good. It can't be undone` } : {}),
          yes: "Delete",
          what: left === undefined ? "This deletes the bot from this environment for good. It can't be undone. Archive keeps it instead." : left.message,
          rows: [
            { label: "The bot", value: name },
            { label: "Its id", value: p.id },
            { label: "Deleted", value: "its instructions and settings, its conversation and side threads, its memory, its scratch files, its agents' transcripts, its routines, your changes to it, and the rules you saved for it" },
            { label: "Stays", value: `files it wrote in your folders, other bots, and ${AGENT_KEEPS}` },
            ...placedRows(deps, placed.map((s) => s.computer)),
            { label: "Your other environments", value: ONLY_HERE },
          ],
        },
        run: async () => {
          if (left !== undefined) await removeWhatIsLeft(filesOf(deps), left.sessions);
          else await deleteBot(deps, p.id);
          const later = deps.placed === undefined || placed.length === 0 ? [] : (await settleThere(deps.home, deps.placed, undefined, deps.log)).filter((c) => placed.some((s) => s.computer === c));
          return later.length === 0 ? {} : { later };
        },
        onError: (err) => {
          if (err instanceof LeftBehind) {
            left = err;
            ask().catch((again: unknown) => deps.log?.(`[bots] ${p.id}: what is left of it couldn't be asked about (${again instanceof Error ? again.name : "error"})`));
            return;
          }
          deps.log?.(`[bots] ${p.id}'s deletion didn't finish (${err instanceof Error ? err.name : "error"}): it is finished at the next start`);
        },
      });
      const res = await ask();
      return res;
    }),
  };
}
