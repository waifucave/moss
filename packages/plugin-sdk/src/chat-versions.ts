// The versions of a chat (`SessionView.chat.version`): each time the person writes one of their messages anew the chat goes on in a session
// of its own, which shares everything before that message. To them it is one chat: one row in a list, and at the message the way from
// one version to the next. Pure: no React, no calls.
import type { SessionView } from "./views";

type Of = Pick<SessionView, "id" | "chat">;
/** What of a session tells its chat's versions apart. */
export type VersionOf = Pick<SessionView, "id" | "chat" | "title" | "updatedAt" | "needsYou">;

/** What a chat's versions have in common; a session's own id otherwise. */
export const chatOf = (s: Of): string => s.chat?.version?.root ?? s.id;

/** The sessions with one of each chat's versions: the one shown, else one that waits for the person, else the one last spoken in. A version
 *  that has no name yet has the chat's. */
export function oneOfEach<T extends VersionOf>(sessions: readonly T[], shown?: string): T[] {
  const all = new Map<string, T[]>();
  for (const s of sessions) { const of = chatOf(s), has = all.get(of); if (has === undefined) all.set(of, [s]); else has.push(s); }
  const waits = (s: T): boolean => (s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0;
  return sessions.flatMap((s) => {
    const versions = all.get(chatOf(s))!;
    if (versions.length === 1) return [s];
    const one = versions.find((v) => v.id === shown) ?? versions.find(waits) ?? versions.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
    if (one !== s) return [];
    const title = s.title?.trim() ? undefined : versions.find((v) => v.title?.trim())?.title;
    return [title === undefined ? s : { ...s, title }];
  });
}

/** A message with versions: the first of the person's at `at` or later in the log. `ids`: the sessions with the versions, the oldest first; `now`: the one shown.
 *  `files`: the chat's files were changed after the message this one was written in place of, and stayed so. */
export interface MessageVersions { at: number; ids: string[]; now: number; files?: true }

/** Where the shown chat has versions. */
export function versionsIn(shown: string, sessions: readonly Pick<SessionView, "id" | "chat" | "startedAt">[]): MessageVersions[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const out: MessageVersions[] = [];
  let of = byId.get(shown);
  let end = Number.POSITIVE_INFINITY;
  let taken: string | undefined;
  for (const seen = new Set<string>(); of !== undefined && !seen.has(of.id);) {
    seen.add(of.id);
    const { id, chat } = of;
    const made = sessions.filter((s) => s.chat?.version?.from === id).sort((a, b) => a.startedAt - b.startedAt);
    for (const at of new Set(made.map((s) => s.chat!.version!.at))) {
      if (at > end || (at === end && taken === undefined)) continue;
      const ids = [id, ...made.filter((s) => s.chat!.version!.at === at).map((s) => s.id)];
      const now = at === end ? ids.indexOf(taken!) : 0;
      out.push({ at, ids, now, ...(now > 0 && byId.get(ids[now]!)?.chat?.version?.files === true ? { files: true as const } : {}) });
    }
    // What stands before the message this version was made at is the other one's.
    end = Math.min(end, chat?.version?.at ?? 0);
    taken = id;
    of = chat?.version === undefined ? undefined : byId.get(chat.version.from);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Whether what stands at `seq` in the session `in` is in the shown one too. */
export function sharesPlace(shown: string, where: { session: string; seq: number }, sessions: readonly Of[]): boolean {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  let end = Number.POSITIVE_INFINITY;
  const seen = new Set<string>();
  for (let of = byId.get(shown); of !== undefined && !seen.has(of.id);) {
    seen.add(of.id);
    if (of.id === where.session) return where.seq < end;
    const v: { from: string; at: number } | undefined = of.chat?.version;
    if (v === undefined) return false;
    end = Math.min(end, v.at);
    of = byId.get(v.from);
  }
  return false;
}
