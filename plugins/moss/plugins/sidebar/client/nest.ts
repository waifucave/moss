// Whose session is whose: a session stands under the one it came from, wherever its own folder is, each a step further in, and a label the
// person gave stands in its folder's list with the sessions that have it. Pure.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import type { SidebarSession } from "./types";

/** The session it stands under: where the person put it (null: at the top level), else the one it came from, which it goes on from or whose agent
 *  started it. The protocol's `standsUnder`, which this bundle doesn't carry (apps/desktop/test/session-standing.test.ts holds the two equal). */
export const cameFrom = (s: SessionView): string | undefined =>
  s.under !== undefined ? s.under ?? undefined : s.branchOf ?? s.parent ?? (s.startedBy?.kind === "session" ? s.startedBy.session : undefined);

/** Whether the person can put it under another one: a session of the code side, in no project. */
export const canNest = (s: SessionView): boolean =>
  (s.kind === "coding" || s.kind === "agent") && s.chat === undefined && s.sideOf === undefined && s.project === undefined && s.archived !== true;

/** The sessions it can stand under, the last used first: not itself, and none that stands below it. */
export function placesFor(id: string, sessions: readonly SessionView[]): SessionView[] {
  const by = new Map(sessions.map((s) => [s.id, s]));
  const below = (s: SessionView): boolean => {
    const seen = new Set<string>();
    for (let at: SessionView | undefined = s; at !== undefined && !seen.has(at.id); at = by.get(cameFrom(at) ?? "")) { if (at.id === id) return true; seen.add(at.id); }
    return false;
  };
  return sessions.filter((s) => canNest(s) && !below(s)).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** For each session of a list, the one it stands under there. A pinned one stands by itself, and a project keeps to its own. */
export function parentsIn(sessions: readonly SessionView[]): ReadonlyMap<string, string> {
  const by = new Map(sessions.map((s) => [s.id, s]));
  const out = new Map<string, string>();
  for (const s of sessions) {
    const from = by.get(cameFrom(s) ?? "");
    if (from === undefined || from === s || s.pinned || from.project?.id !== s.project?.id) continue;
    // Never round in a circle, whatever the records say.
    let up: string | undefined = from.id;
    while (up !== undefined && up !== s.id) up = out.get(up);
    if (up === undefined) out.set(s.id, from.id);
  }
  return out;
}

/** The one at the top of those a session stands under: its place in the list is where that one's folder is. */
export function topOf(id: string, parents: ReadonlyMap<string, string>): string {
  let at = id;
  for (let up = parents.get(at); up !== undefined; up = parents.get(at)) at = up;
  return at;
}

/** A folder's rows with each one's own under it, in the order they came. */
export function nested(rows: readonly SidebarSession[], parents: ReadonlyMap<string, string>): SidebarSession[] {
  const here = new Set(rows.map((r) => r.id));
  // Build each sibling list once, in display order. A navigation used to visit
  // all the sessions again for every row, even when they all stood alone.
  const children = new Map<string, SidebarSession[]>(), roots: SidebarSession[] = [];
  for (const row of rows) {
    const up = parents.get(row.id);
    if (up === undefined || !here.has(up)) roots.push(row);
    else {
      const list = children.get(up);
      if (list === undefined) children.set(up, [row]); else list.push(row);
    }
  }
  const out: SidebarSession[] = [];
  const place = (row: SidebarSession, depth: number) => {
    out.push(depth > 0 ? { ...row, depth } : row);
    for (const r of children.get(row.id) ?? []) place(r, depth + 1);
  };
  for (const r of roots) place(r, 0);
  return out;
}

/** The sessions that have a label, under a heading of that name before the others, by the headings' names; what stands under one goes with it. */
export function underLabels(rows: readonly SidebarSession[], of: string, labelOf: (id: string) => string | undefined): SidebarSession[] {
  const groups = new Map<string, { name: string; rows: SidebarSession[] }>();
  const rest: SidebarSession[] = [];
  let into = rest;
  for (const row of rows) {
    if ((row.depth ?? 0) === 0) {
      const name = labelOf(row.id);
      if (name === undefined) into = rest;
      else {
        const key = name.toLowerCase();
        const group = groups.get(key) ?? { name, rows: [] };
        groups.set(key, group);
        into = group.rows;
      }
    }
    into.push(into === rest ? row : { ...row, depth: (row.depth ?? 0) + 1 });
  }
  return [
    ...[...groups].sort((a, b) => a[1].name.localeCompare(b[1].name)).flatMap(([key, g]) => [{ id: `label:${of}:${key}`, title: g.name, status: "idle" as const, heading: true as const }, ...g.rows]),
    ...rest,
  ];
}
