// The sessions whose deletion isn't through yet (`transcripts/deleting.json`): written before anything of one is removed, and taken off once all of it is gone
// (session-files.ts), so a stop in the middle, or a drive that refuses, doesn't bring one back.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BotId, SessionId } from "@waifucave/moss-protocol";
import { transcriptsDir } from "../sessions/ids";
import { SAVED_ID } from "./saved-id";

export interface DeletedSession {
  id: string;
  bot?: string;
  kind: string;
  /** The runtime's saved sessions that go with it (`agentSessionsOf`), read before its record went. */
  saved?: string[];
  /** The person deleted it while it couldn't be read here: its record goes once it can be. */
  unread?: true;
  /** With `unread`: only what it started before then goes with it, not itself (a bot's conversation, which opens again under the same id). */
  before?: number;
}

const JOURNAL = "deleting.json";
export const journalPath = (home: string) => join(transcriptsDir(home), JOURNAL);

export function readJournal(home: string): DeletedSession[] {
  try {
    const v = JSON.parse(readFileSync(journalPath(home), "utf8")) as unknown;
    // Only entries shaped as the engine writes them: a session id, and a bot id when there is one. A hand-made or
    // damaged entry is dropped, never turned into paths.
    return Array.isArray(v) ? (v as DeletedSession[]).filter((x) => x && SessionId.safeParse(x.id).success && (x.bot === undefined || BotId.safeParse(x.bot).success) && typeof x.kind === "string")
      .map(({ saved, ...x }) => ({ ...x, ...(Array.isArray(saved) ? { saved: saved.filter((s) => typeof s === "string" && SAVED_ID.test(s)) } : {}) })) : [];
  } catch {
    return [];
  }
}

export function writeJournal(home: string, sessions: DeletedSession[]): void {
  if (sessions.length === 0) {
    rmSync(journalPath(home), { force: true });
    return;
  }
  mkdirSync(transcriptsDir(home), { recursive: true });
  const tmp = `${journalPath(home)}.tmp`;
  writeFileSync(tmp, JSON.stringify(sessions), { mode: 0o600 });
  renameSync(tmp, journalPath(home));
}

/** The person deleted these while they, or some of what goes with them, couldn't be read here. Beside what else the journal says of them, until every session
 *  here was read (`noneUnread`). */
export function journalUnread(home: string, sessions: readonly { id: string; before?: number }[]): void {
  const have = readJournal(home).filter((h) => h.unread !== true || !sessions.some((s) => s.id === h.id));
  writeJournal(home, [...have, ...sessions.map(({ id, before }) => ({ id, kind: "coding", unread: true as const, ...(before === undefined ? {} : { before }) }))]);
}

/** Those, by id, with their `before`. */
export type DeletedUnread = ReadonlyMap<string, number | undefined>;
export function deletedUnread(home: string): DeletedUnread {
  return new Map(readJournal(home).flatMap((s) => (s.unread === true ? [[s.id, s.before] as const] : [])));
}

/** Every session here was read: what is still waited for never was here. */
export function noneUnread(home: string): void {
  if (deletedUnread(home).size > 0) writeJournal(home, readJournal(home).filter((s) => s.unread !== true));
}
