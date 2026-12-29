// What a window has open, as the app keeps it on this computer for the next time the window opens (`useKeptHere`): the session tabs, the place shown, and by
// tab the side panel (open or shut, its tabs). Its width is a setting of its own. Pure: what goes out, and what comes back read field by field.
import type { PageInfo } from "./page-host";
import { DOCUMENT_KINDS, sanitize, type PanelTab, type PanelTabs } from "./panel-tabs";
import type { ShellRoute } from "./Shell";

export interface KeptShell { route?: ShellRoute; tabs: string[]; panels: Record<string, string[]>; panelTabs: Record<string, PanelTabs> }

/** The most session tabs a window comes back with, the ones to the right. */
const TABS_MAX = 40;
/** The places a window opens at again; Settings and what lies over a page aren't. */
const PLACES: ReadonlySet<string> = new Set(["agent", "new", "start", "plugins", "routines", "projects", "library", "archive"]);
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const keyOf = (session: string): string => `agent:${session}`;
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A panel as it opens again. What only this run knew goes: a page of the browser comes back by its address, a terminal of the person's as a new one;
 *  one its agent opened, and a document in an editor, don't come back. */
function again(panel: PanelTabs, pages: Readonly<Record<string, Pick<PageInfo, "url">>>): PanelTabs {
  const tabs = panel.tabs.flatMap(({ id, kind, page, chat, terminal, address }): PanelTab[] => {
    if (terminal !== undefined || DOCUMENT_KINDS.includes(kind)) return [];
    if (kind !== "browser") return [{ id, kind, ...(chat === undefined ? {} : { chat }) }];
    const url = page === undefined ? address : pages[page]?.url;
    return url === undefined || !/^https?:\/\//.test(url) ? [] : [{ id, kind, address: url }];
  });
  const front = panel.front === null || tabs.some((t) => t.id === panel.front) ? panel.front : tabs.at(-1)?.id ?? null;
  const anchor = tabs.some((t) => t.id === panel.anchor) ? panel.anchor : undefined;
  // Only a shortcut with several surviving tabs needs to remember which one it last showed.
  const last = Object.fromEntries(Object.entries(panel.last ?? {}).filter(([kind, id]) =>
    tabs.some((t) => t.id === id) && tabs.some((t) => t.kind === kind && t.id !== id)));
  // Shut where everything it showed is gone: never an open panel with nothing in it that wasn't there.
  const shown = panel.shown && (tabs.length > 0 || panel.tabs.length === 0);
  return { tabs, front, shown, seq: panel.seq, ...(anchor ? { anchor } : {}), ...(Object.keys(last).length ? { last } : {}), ...(shown && panel.full ? { full: true as const } : {}) };
}

export function toKeep(now: {
  route: ShellRoute | undefined; tabs: readonly string[]; panels: Readonly<Record<string, readonly string[]>>; panelTabs: Readonly<Record<string, unknown>>;
  pages: Readonly<Record<string, Pick<PageInfo, "url">>>;
  /** A session that leaves nothing behind (a private chat). */
  leaves(session: string): boolean;
}): KeptShell {
  const session = now.route?.route === "agent" ? now.route.params.session : undefined;
  const tabs = now.tabs.filter((id) => !now.leaves(id)).slice(-TABS_MAX);
  const route = now.route !== undefined && PLACES.has(now.route.route) && (session === undefined || !now.leaves(session)) ? now.route : undefined;
  const keys = [...new Set([...tabs, ...(route !== undefined && session !== undefined ? [session] : [])])].map(keyOf);
  const panelTabs = keys.flatMap((k): [string, PanelTabs][] => { const p = again(sanitize(now.panelTabs[k], true), now.pages); return p.tabs.length > 0 || p.shown ? [[k, p]] : []; });
  return {
    ...(route === undefined ? {} : { route }), tabs,
    panels: Object.fromEntries(keys.flatMap((k) => ((now.panels[k]?.length ?? 0) > 0 ? [[k, [...now.panels[k]!]]] : []))),
    panelTabs: Object.fromEntries(panelTabs),
  };
}

/** What came back; anything that isn't as it was kept is left out, and what is no object at all is a fresh window. */
export function keptShell(raw: unknown): KeptShell | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>, at = rec(r.route), params = rec(at.params);
  const route = typeof at.route === "string" && PLACES.has(at.route) && Object.values(params).every((v) => typeof v === "string") && (at.route !== "agent" || (typeof params.session === "string" && ID.test(params.session)))
    ? { route: at.route, params: params as Record<string, string> } as ShellRoute : undefined;
  return {
    ...(route === undefined ? {} : { route }),
    tabs: Array.isArray(r.tabs) ? [...new Set(r.tabs.filter((t): t is string => typeof t === "string" && ID.test(t)))].slice(-TABS_MAX) : [],
    panels: Object.fromEntries(Object.entries(rec(r.panels)).flatMap(([k, v]) => (Array.isArray(v) ? [[k, v.filter((x): x is string => typeof x === "string")]] : []))),
    panelTabs: Object.fromEntries(Object.entries(rec(r.panelTabs)).map(([k, v]) => [k, sanitize(v)])),
  };
}
