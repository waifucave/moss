// Where the person has been in this window: the sessions, the start page, Settings, the plugins, in the order they were shown, for the back and
// forward buttons of the first row. A place is noted when the window shows it, never when it is asked for (a press may first ask about unsaved
// work, or bring another window forward). Pure.
export interface Place {
  route: string;
  params: Record<string, string>;
}

export interface Places {
  list: readonly Place[];
  /** The one shown. */
  at: number;
}

const MAX = 60;
export const NO_PLACES: Places = { list: [], at: -1 };

/** A session is a place of its own; any page is one, whatever it was asked to bring into view. */
const same = (a: Place | undefined, b: Place | undefined): boolean =>
  a !== undefined && b !== undefined && a.route === b.route && (a.route !== "agent" || a.params.session === b.params.session);

/** What a reload gave back, if it is one. */
export function placesOf(raw: unknown): Places {
  const p = raw as Places | null;
  const good = (x: unknown): x is Place => typeof (x as Place | null)?.route === "string" && typeof (x as Place).params === "object" && (x as Place).params !== null;
  return p !== null && typeof p === "object" && Array.isArray(p.list) && p.list.every(good) && Number.isInteger(p.at) && p.at >= -1 && p.at < p.list.length ? p : NO_PLACES;
}

/** The window shows `to` now. */
export function shown(p: Places, to: Place): Places {
  const now = p.list[p.at];
  if (same(now, to)) return { ...p, list: p.list.map((x, i) => (i === p.at ? to : x)) };
  // A step back or forward lands on the place that is there already; so does closing Settings, which lay over it.
  if (same(p.list[p.at + 1], to)) return { ...p, at: p.at + 1 };
  if (now?.route === "settings" && same(p.list[p.at - 1], to)) return { ...p, at: p.at - 1 };
  const list = [...p.list.slice(0, p.at + 1), to].slice(-MAX);
  return { list, at: list.length - 1 };
}

/** The place `by` steps away that is still there; undefined at the end of the way. */
export function step(p: Places, by: 1 | -1, there: (place: Place) => boolean): number | undefined {
  for (let i = p.at + by; i >= 0 && i < p.list.length; i += by) if (there(p.list[i]!) && !same(p.list[i], p.list[p.at])) return i;
  return undefined;
}

/** The window went to the place at `i`; a place that isn't there any more is no step. */
export function went(p: Places, i: number, to: Place): Places {
  return same(p.list[i], to) ? { list: p.list.map((x, n) => (n === i ? to : x)), at: i } : shown(p, to);
}
