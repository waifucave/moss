// A look at what waits under a window over this one (Settings, a new project): the person presses the line that says so, answers in the conversation,
// and what they left comes back as it was, with all they had typed in it.
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import type { ShellRoute } from "./Shell";
import { titleOfSession } from "./strings";

/** What was left, and for which session's request. */
export interface Look {
  session: string;
  route: ShellRoute;
  /** The tab under Settings then. */
  under: ShellRoute | null;
  /** The number of its place in the window's body. */
  place: number;
}

export const sameRoute = (a: ShellRoute, b: ShellRoute): boolean => a.route === b.route && (a.route !== "agent" || a.params.session === b.params.session);

interface Asking { id: string; kind?: string; title?: string; chat?: unknown; archived?: boolean; sideOf?: string; updatedAt: number; needsYou?: { cards: number; questions: number } }

/** The conversations with a request for permission or a question nobody has answered, the longest waiting first; a side chat's stands under its
 *  session's name. `own`: a change the person made themselves, which is answered where they made it. */
export function waitsUnder(sessions: readonly Asking[], cards: readonly CardMeta[], own: (c: CardMeta) => boolean): { ids: string[]; title: string }[] {
  const found = new Map<string, { ids: string[]; title: string; since: number }>();
  for (const x of sessions) {
    const home = x.sideOf === undefined ? x : sessions.find((h) => h.id === x.sideOf);
    if (home === undefined || home.archived === true || (home.kind !== "coding" && home.kind !== "agent")) continue;
    const mine = cards.filter((c) => c.session === x.id), asked = mine.filter((c) => !own(c));
    if (asked.length === 0 && (x.needsYou?.questions ?? 0) === 0 && (x.needsYou?.cards ?? 0) <= mine.length) continue;
    const since = Math.min(...asked.map((c) => c.issuedAt), ...(asked.length === 0 ? [x.updatedAt] : []));
    const had = found.get(home.id);
    if (had === undefined) found.set(home.id, { ids: [x.id], title: titleOfSession(home), since });
    else { if (since < had.since) had.ids.unshift(x.id); else had.ids.push(x.id); had.since = Math.min(had.since, since); }
  }
  return [...found.values()].sort((a, b) => a.since - b.since).map(({ ids, title }) => ({ ids, title }));
}
