// What the search window finds, and in what order: pure, so 1,000 sessions are narrowed while the person types and a test can say how long it takes.
import type { SessionView } from "@waifucave/moss-plugin-sdk";

export type FoundKind = "session" | "project" | "file" | "setting" | "action";
export const KINDS: readonly FoundKind[] = ["session", "project", "file", "setting", "action"];

export interface Thing {
  id: string;
  kind: FoundKind;
  title: string;
  /** After the title, in grey: its project or folder, its environment. */
  detail?: string;
  /** Found by too, and not shown. */
  words?: string;
  at?: number;
  /** Put away: found when it is asked for, never offered first. */
  away?: true;
}

/** What was said in a session (`session.search`). */
export interface SaidHit {
  session: string;
  /** The message's event in the session, to open it there. */
  seq?: number;
  at: number;
  by: "person" | "agent";
  text: string;
}

/** Small letters, accents off (a plain text has none to take off). */
export const plain = (text: string): string => (/^[\x00-\x7f]*$/.test(text) ? text : text.normalize("NFD").replace(/\p{M}+/gu, "")).toLowerCase();
export const wordsOf = (query: string): string[] => plain(query).split(/\s+/).filter((w) => w !== "");

const read = new WeakMap<Thing, { title: string; rest: string }>();
const textOf = (t: Thing) => {
  let r = read.get(t);
  if (r === undefined) read.set(t, (r = { title: plain(t.title), rest: plain(`${t.detail ?? ""} ${t.words ?? ""}`) }));
  return r;
};
const starts = (text: string, word: string): boolean => {
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]!)) return true;
  return false;
};

/** How well a thing fits: every word has to be in it; one at a title's start is best, then at a word's start, then anywhere, then beside the title. */
export function fit(t: Thing, words: readonly string[]): number {
  const { title, rest } = textOf(t);
  let sum = title === words.join(" ") ? 6 : 0;
  for (const w of words) {
    const f = title.startsWith(w) ? 9 : title.includes(w) ? (starts(title, w) ? 7 : 4) : rest.includes(w) ? (starts(rest, w) ? 2 : 1) : 0;
    if (f === 0) return 0;
    sum += f;
  }
  return sum / words.length;
}

/** The things that fit, the best first, then the latest. */
export function find<T extends Thing>(things: readonly T[], query: string): { thing: T; fit: number }[] {
  const words = wordsOf(query);
  if (words.length === 0) return things.map((thing) => ({ thing, fit: 0 }));
  return things.map((thing, i) => ({ thing, i, fit: fit(thing, words) })).filter((x) => x.fit > 0)
    .sort((a, b) => b.fit - a.fit || (b.thing.at ?? 0) - (a.thing.at ?? 0) || a.i - b.i);
}

const folderOf = (root: string | undefined): string | undefined => root?.split("/").filter(Boolean).pop();

/** The sessions as rows are made of them, the latest first. A side chat is its session's, never a row of its own. */
export function sessionThings(sessions: readonly SessionView[], o: { here?: string; off: ReadonlySet<string>; untitled: string; offline(name: string): string; archived: string }): Thing[] {
  return sessions
    .filter((s) => (s.kind === "coding" || s.kind === "agent") && (s as { sideOf?: string }).sideOf === undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((s) => ({
      id: s.id, kind: "session" as const, title: s.title?.trim() ? s.title : o.untitled, at: s.updatedAt,
      detail: [s.project?.name ?? folderOf(s.root), o.off.has(s.computer) ? o.offline(s.computer) : s.computer !== o.here && o.here !== undefined ? s.computer : undefined, s.archived === true ? o.archived : undefined].filter((x) => x !== undefined).join(" · "),
      ...(s.archived === true ? { away: true as const } : {}),
      words: [s.computer, s.branch, folderOf(s.root), s.repository].filter((x) => x !== undefined).join(" "),
    }));
}

/** The projects, each by its main session. */
export function projectThings(sessions: readonly SessionView[]): Thing[] {
  return sessions.filter((s) => s.project !== undefined && s.project.id === s.id && s.archived !== true)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((s) => ({ id: s.id, kind: "project" as const, title: s.project!.name, detail: s.computer, words: folderOf(s.root) ?? "", at: s.updatedAt }));
}

const DAY = 86_400_000;
const dayOf = (t: number): number => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
/** When, in a word or two: as short as it can be said. */
export function when(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "Now";
  if (min < 60) return `${min} min`;
  const days = Math.round((dayOf(now) - dayOf(at)) / DAY);
  if (days <= 0) return `${Math.floor(min / 60)} h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  const d = new Date(at);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

const SHOWN: Readonly<Record<FoundKind, number>> = { session: 6, project: 4, file: 5, setting: 5, action: 5 };
/** The most rows one kind's own tab draws: a word more narrows them. */
export const ROWS_MAX = 60;
/** With nothing typed: the latest sessions and what is done most. */
const FIRST: Readonly<Partial<Record<FoundKind, number>>> = { session: 7, action: 6 };

/** A row: a thing, and the words said in it that were found where its title doesn't hold them. */
export interface Row<T extends Thing> { thing: T; said?: SaidHit }
export interface Group<T extends Thing> { kind: FoundKind; rows: Row<T>[] }

/** The groups the window draws, the one with the best find first. `said` joins the sessions: one its title found keeps its row. */
export function groupsOf<T extends Thing>(things: readonly T[], query: string, only: FoundKind | undefined, said: readonly SaidHit[] = []): Group<T>[] {
  const typed = wordsOf(query).length > 0;
  const groups: (Group<T> & { best: number })[] = [];
  for (const kind of KINDS) {
    if (only !== undefined && only !== kind) continue;
    const max = only !== undefined ? ROWS_MAX : typed ? SHOWN[kind] : FIRST[kind] ?? 0;
    const all = things.filter((t) => t.kind === kind && (typed || only !== undefined || t.away !== true));
    const found = find(all, query);
    const rows: Row<T>[] = found.map((f) => ({ thing: f.thing }));
    if (kind === "session" && typed) {
      const have = new Set(rows.map((r) => r.thing.id));
      const byId = new Map(all.map((t) => [t.id, t] as const));
      for (const s of said) { const thing = byId.get(s.session); if (thing !== undefined && !have.has(s.session)) rows.push({ thing, said: s }); }
    }
    if (rows.length > 0 && max > 0) groups.push({ kind, rows: rows.slice(0, max), best: found[0]?.fit ?? 0.5 });
  }
  return typed ? groups.sort((a, b) => b.best - a.best || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)).map(({ best: _, ...g }) => g) : groups.map(({ best: _, ...g }) => g);
}
