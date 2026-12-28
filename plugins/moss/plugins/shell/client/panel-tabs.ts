// The side panel's tabs, per session: every panel the person opens is a tab in ONE row, browser pages among them.
// Pure functions over plain data (no React), so rows can decide every rule:
//   - a tab is a panel of some kind; several only where it helps (`MULTI_KINDS`), else opening a kind that has a tab
//     fronts that tab;
//   - a new tab opens right of the front one; closing a tab fronts its right neighbour (else its left one); closing the
//     last leaves the options page, which is the panel's face when no tab is in front (`front: null`);
//   - `shown` is the whole panel's visibility (the bar's panel button): hiding it keeps the tabs.
// The shell keeps one `PanelTabs` per session tab (`useKept`), and reads a kept value only through `sanitize`.

/** One tab. `id` is the kind for a kind with one tab, `<kind>:<n>` for one of several. A browser page's tab has its `page`
 *  (the browser's tab id) once it has one. */
export interface PanelTab {
  id: string;
  /** The view id: a stock panel's key (`terminal`, `diff`, `files`, `browser`, `agent`) or `<plugin id>#<key>`. */
  kind: string;
  page?: string;
  /** The side chat a `side-chat` tab shows; none: the page to begin one. */
  chat?: string;
  /** A terminal the session's agent opened (`SessionView.terminals`), by its id; none: one of the person's own. */
  terminal?: string;
  /** Opaque request id for the file waiting in the plugin host. */
  documentId?: string;
  /** A browser tab the person just opened: its address line takes the focus once (never kept, so a restored or a bot's tab has none). */
  ask?: true;
  /** The address a new browser tab opens at once, by the person's press on it elsewhere in the window: until it has its page. */
  address?: string;
  /** An address restored without a press. It waits in the bar for the person to open it. */
  restored?: true;
  /** The session's agent put it there behind the tab in front, and it hasn't been in front since: it wears a small sign. */
  news?: true;
  /** What its agent wants shown in it (a file's place) once the person has it in front: until then it shows what it showed. */
  wants?: string;
}

export interface PanelTabs {
  tabs: PanelTab[];
  /** The tab in front; `null`: the options page. */
  front: string | null;
  /** Whether the panel shows at all. */
  shown: boolean;
  /** The panel takes the whole area right of the sidebar, the conversation hidden but kept. Only while `shown`: hiding the panel ends it. */
  full?: true;
  /** The next number for a tab of one of several. Only grows. */
  seq: number;
  /** While the options page is in front: the tab that was in front before it. A tab opened from the page goes right of it. */
  anchor?: string;
  /** The tab of each kind that was in front last: a shortcut for a kind with several fronts it. */
  last?: Record<string, string>;
}

/** Each document gets a separate Spot instance and thus its own editor frame and canvas. */
export const DOCUMENT_KINDS = ["office#documents", "office#sheets", "office#slides", "creative#pdf", "creative#vector", "creative#design", "media#video", "media#motion", "whiteboard#whiteboard", "whiteboard#datapage"];
export const MULTI_KINDS: readonly string[] = ["browser", "terminal", "side-chat", ...DOCUMENT_KINDS];
/** Of those, the kinds whose tabs share ONE drawn view, because the view is a native one two tabs must not hold (the browser's live view). */
export const SHARED_VIEW_KINDS: readonly string[] = ["browser"];
export const isMulti = (kind: string): boolean => MULTI_KINDS.includes(kind);

export const EMPTY_TABS: PanelTabs = { tabs: [], front: null, shown: false, seq: 0 };

const frontIndex = (s: PanelTabs): number => (s.front === null ? -1 : s.tabs.findIndex((t) => t.id === s.front));
/** Where a new tab goes: right of the front tab, or right of the tab the options page came from, else at the end. */
const insertIndex = (s: PanelTabs): number => {
  const at = s.front !== null ? frontIndex(s) : s.anchor !== undefined ? s.tabs.findIndex((t) => t.id === s.anchor) : -1;
  return at < 0 ? s.tabs.length : at + 1;
};
const settled = (s: PanelTabs): PanelTabs => { const { anchor: _a, ...rest } = s; return rest; };
/** The panel hidden: its full-area state ends with it. */
const hidden = (s: PanelTabs): PanelTabs => { const { full: _f, ...rest } = s; return { ...rest, shown: false }; };
/** Notes the tab in front as the last of its kind in front; in front, it is no news any more. */
const noted = (was: PanelTabs): PanelTabs => {
  const t = was.tabs.find((x) => x.id === was.front);
  const s = t?.news === undefined ? was : { ...was, tabs: was.tabs.map((x) => { if (x !== t) return x; const { news: _n, ...rest } = x; return rest; }) };
  return t === undefined || s.last?.[t.kind] === t.id ? s : { ...s, last: { ...(s.last ?? {}), [t.kind]: t.id } };
};

/** The tab in front, if one is. */
export const frontTab = (s: PanelTabs): PanelTab | undefined => s.tabs.find((t) => t.id === s.front);

/** The tabs of one kind, left to right. */
export const tabsOfKind = (s: PanelTabs, kind: string): PanelTab[] => s.tabs.filter((t) => t.kind === kind);

/** The kinds that have a tab, each once, in tab order. */
export const kindsOpen = (s: PanelTabs): string[] => [...new Set(s.tabs.map((t) => t.kind))];

/** Whether a view of this kind is showing in front. */
export const kindInFront = (s: PanelTabs, kind: string): boolean => s.shown && frontTab(s)?.kind === kind;

function insertAt(s: PanelTabs, tab: PanelTab, at: number): PanelTabs {
  const tabs = [...s.tabs.slice(0, at), tab, ...s.tabs.slice(at)];
  return { ...s, tabs };
}

export interface OpenOptions {
  /** A browser page the tab shows: a tab already showing it is fronted instead. */
  page?: string;
  /** Of a kind with several: open one more even when a tab of the kind exists (the options page's press). */
  fresh?: boolean;
  documentId?: string;
  /** An address to open in a new browser tab. */
  address?: string;
  /** The person opened it (a press on a shortcut, the + menu or the options page): a new browser tab then asks for the address line's focus. */
  person?: boolean;
}

/**
 * Opens a panel of `kind`: fronts the tab it already has, or makes one right of the front tab (at the end when the options
 * page is in front), and shows the panel. A kind with several opens one more with `fresh`, or when it has none; otherwise it
 * fronts the tab of the kind nearest the front one (the front itself when it is one).
 */
export function openTab(s: PanelTabs, kind: string, o: OpenOptions = {}): PanelTabs {
  if (o.page !== undefined) {
    const held = s.tabs.find((t) => t.page === o.page);
    if (held !== undefined) return noted({ ...settled(s), front: held.id, shown: true });
  }
  const have = tabsOfKind(s, kind);
  if (have.length > 0 && !(isMulti(kind) && (o.fresh === true || o.page !== undefined))) {
    const at = frontIndex(s);
    const fronted = frontTab(s)?.kind === kind ? frontTab(s) : undefined;
    const last = have.find((t) => t.id === s.last?.[kind]);
    const near = fronted ?? last ?? have.slice().sort((a, b) => Math.abs(s.tabs.indexOf(a) - at) - Math.abs(s.tabs.indexOf(b) - at))[0]!;
    return noted({ ...settled(s), front: near.id, shown: true });
  }
  // A kind with several: the first of a kind that does not share a view is plain (`terminal`), the rest numbered; pages are always numbered.
  const plain = !isMulti(kind) || (!SHARED_VIEW_KINDS.includes(kind) && !s.tabs.some((t) => t.id === kind));
  const id = plain ? kind : `${kind}:${s.seq + 1}`;
  const tab: PanelTab = { id, kind, ...(o.documentId ? { documentId: o.documentId } : {}), ...(o.page !== undefined ? { page: o.page } : {}), ...(o.address !== undefined && kind === "browser" ? { address: o.address } : o.person === true && kind === "browser" && o.page === undefined ? { ask: true as const } : {}) };
  const next = insertAt(settled(s), tab, insertIndex(s));
  return noted({ ...next, front: id, shown: true, seq: plain ? s.seq : s.seq + 1 });
}

/** A saved command's text has its own tab beside Files. The id names one recorded stream within this
 *  session, so it survives a window restart without keeping any output or an absolute path. */
export function openOutput(s: PanelTabs, seq: number, name: string): PanelTabs {
  if (!Number.isSafeInteger(seq) || seq < 0 || !/^[\w-]{1,128}-(?:stdout|stderr)\.txt$/.test(name)) return s;
  const id = `r.${seq}.${name}`;
  return front(s.tabs.some((t) => t.id === id) ? s : insertAt(settled(s), { id, kind: "result" }, insertIndex(s)), id);
}

/** What the session's agent wants shown. `page`: the browser's page that shows `address` already. `terminal`: one it opened, by its id. `content`: what the
 *  tab's own view is to show there (a file, one changed file). */
export interface AgentShow { kind: string; page?: string; address?: string; terminal?: string; content?: string }

/** The one rule for whatever an agent shows: its tab stands beside the tab the person looks at, right of it, and wears a small sign until it has been in
 *  front; the tab in front stays, with what it shows. To the front (`toFront`) only where nothing is there, or where they open the panel to see it. What
 *  it is to show there waits on the tab (`wants`) until it is in front. `made`: a tab was made for it. */
export function agentShows(s: PanelTabs, w: AgentShow, toFront: boolean): { tabs: PanelTabs; tab: string; made: boolean } {
  const held = s.tabs.find((t) => (w.terminal !== undefined ? t.terminal === w.terminal : w.kind === "browser" ? w.page !== undefined && t.page === w.page : t.kind === w.kind));
  const many = isMulti(w.kind);
  const id = held?.id ?? (many ? `${w.kind}:${s.seq + 1}` : w.kind);
  const put = held !== undefined ? s : { ...insertAt(s, { id, kind: w.kind, ...(w.address === undefined ? {} : { address: w.address }), ...(w.terminal === undefined ? {} : { terminal: w.terminal }) }, insertIndex(s)), seq: many ? s.seq + 1 : s.seq };
  // In front already and nothing new to show in it: they see it.
  const seen = id === s.front && w.content === undefined;
  const told = { ...put, tabs: put.tabs.map((t) => (t.id !== id ? t : { ...t, ...(w.content === undefined ? {} : { wants: w.content }), ...(seen ? {} : { news: true as const }) })) };
  return { tabs: toFront ? front(told, id) : told, tab: id, made: held === undefined };
}

/** Its agent took back what it showed in a tab that was there before: the sign and what waited go, the tab stays. */
export function takenBack(s: PanelTabs, id: string): PanelTabs {
  return { ...s, tabs: s.tabs.map((t) => { if (t.id !== id) return t; const { wants: _w, news: _n, ...rest } = t; return rest; }) };
}

/** The view took what its agent wanted shown in it. */
export function taken(s: PanelTabs, id: string): PanelTabs {
  if (!s.tabs.some((t) => t.id === id && t.wants !== undefined)) return s;
  return { ...s, tabs: s.tabs.map((t) => { if (t.id !== id) return t; const { wants: _w, ...rest } = t; return rest; }) };
}

/** What a side chat's tab shows from now on: a chat, or (none) the page to begin one. */
export function setChat(s: PanelTabs, id: string, chat: string | undefined): PanelTabs {
  return { ...s, tabs: s.tabs.map((t) => { if (t.id !== id) return t; const { chat: _c, ...rest } = t; return chat === undefined ? rest : { ...rest, chat }; }) };
}

/** Shows a side chat: in the tab that has it, in the empty one in front, else in a new tab. None: an empty tab in front. */
export function openChat(s: PanelTabs, chat?: string): PanelTabs {
  const held = s.tabs.find((t) => t.kind === "side-chat" && t.chat === chat && (chat !== undefined || t.id === s.front));
  if (held !== undefined) return noted({ ...settled(s), front: held.id, shown: true });
  const f = frontTab(s);
  const at = f?.kind === "side-chat" && f.chat === undefined ? s : openTab(s, "side-chat", { fresh: true });
  return chat === undefined ? at : setChat({ ...at, shown: true }, at.front!, chat);
}

/** Brings a tab to the front (and shows the panel). An id no tab has changes nothing. */
export function front(s: PanelTabs, id: string): PanelTabs {
  return s.tabs.some((t) => t.id === id) ? noted({ ...settled(s), front: id, shown: true }) : s;
}

/** The options page in front: the panel's own "new tab". */
export function showOptions(s: PanelTabs): PanelTabs {
  return { ...s, front: null, shown: true, ...(s.front !== null ? { anchor: s.front } : {}) };
}

/** The options page's own tab closed: the tab that was in front before it comes back, else the last one; with none, the panel hides. */
export function closeOptions(s: PanelTabs): PanelTabs {
  if (s.front !== null) return s;
  const back = s.anchor !== undefined && s.tabs.some((t) => t.id === s.anchor) ? s.anchor : s.tabs[s.tabs.length - 1]?.id;
  return back !== undefined ? front(s, back) : hidden(s);
}

/** Shows or hides the whole panel (`to`, else the other); the tabs stay. */
export function setShown(s: PanelTabs, to?: boolean): PanelTabs {
  const shown = to ?? !s.shown;
  if (shown === s.shown) return s;
  return shown ? { ...s, shown } : hidden(s);
}

/** Makes the shown panel take the whole area (`to`, else the other way round), or puts the split back; a hidden panel has none to fill. */
export function setFull(s: PanelTabs, to?: boolean): PanelTabs {
  const full = (to ?? s.full !== true) && s.shown;
  if (full === (s.full === true)) return s;
  if (full) return { ...s, full: true };
  const { full: _f, ...rest } = s;
  return rest;
}

/** Closes a tab. The front one hands the front to its right neighbour, else its left one, else the options page. */
export function closeTab(s: PanelTabs, id: string): PanelTabs {
  const at = s.tabs.findIndex((t) => t.id === id);
  if (at < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  if (s.front !== id) return s.anchor === id ? settled({ ...s, tabs }) : { ...s, tabs };
  const next = s.tabs[at + 1] ?? s.tabs[at - 1];
  return noted({ ...settled(s), tabs, front: next?.id ?? null });
}

/** The tab a close of this kind means: the one in front when it is of the kind, else the last of the kind. */
export function tabToClose(s: PanelTabs, kind: string): PanelTab | undefined {
  const f = frontTab(s);
  if (f?.kind === kind) return f;
  return tabsOfKind(s, kind).at(-1);
}

/** Moves a tab to the place `to` (an index in the row). */
export function reorder(s: PanelTabs, id: string, to: number): PanelTabs {
  const from = s.tabs.findIndex((t) => t.id === id);
  if (from < 0) return s;
  const clamped = Math.max(0, Math.min(s.tabs.length - 1, to));
  if (clamped === from) return s;
  const tabs = s.tabs.slice();
  const [moved] = tabs.splice(from, 1);
  tabs.splice(clamped, 0, moved!);
  return { ...s, tabs };
}

/** The next (`by` 1) or previous (-1) tab, wrapping round; from the options page, the first or the last. */
export function cycle(s: PanelTabs, by: 1 | -1): PanelTabs {
  if (s.tabs.length === 0) return s;
  const at = frontIndex(s);
  const to = at < 0 ? (by > 0 ? 0 : s.tabs.length - 1) : (at + by + s.tabs.length) % s.tabs.length;
  return noted({ ...settled(s), front: s.tabs[to]!.id, shown: true });
}

/** The address line has had the focus: the tab asks no more. */
export function clearAsk(s: PanelTabs, id: string): PanelTabs {
  if (!s.tabs.some((t) => t.id === id && t.ask === true)) return s;
  return { ...s, tabs: s.tabs.map((t) => { if (t.id !== id) return t; const { ask: _a, ...rest } = t; return rest; }) };
}

/** Gives a tab its browser page (the page the tab's view opened or took). */
export function setPage(s: PanelTabs, id: string, page: string): PanelTabs {
  const tab = s.tabs.find((t) => t.id === id);
  if (tab === undefined || tab.page === page) return s;
  // A page is in one tab: another that already shows it gives way (the front, if it was, passes to this one).
  const twin = s.tabs.find((t) => t.id !== id && t.page === page);
  const base = twin === undefined ? s : { ...closeTab(s, twin.id), ...(s.front === twin.id ? { front: id } : {}) };
  return { ...base, tabs: base.tabs.map((t) => { if (t.id !== id) return t; const { address: _a, restored: _r, ...rest } = t; return { ...rest, page }; }) };
}

/** The pages the browser holds for this session that no tab shows yet join the row at its end, behind the tabs there, with
 *  the front and the panel's visibility as they were. */
export function adoptPages(s: PanelTabs, pages: readonly string[]): PanelTabs {
  const known = new Set(s.tabs.map((t) => t.page).filter((p): p is string => p !== undefined));
  const fresh = pages.filter((p) => !known.has(p));
  if (fresh.length === 0) return s;
  let seq = s.seq;
  const added = fresh.map((page): PanelTab => ({ id: `browser:${++seq}`, kind: "browser", page }));
  return { ...s, tabs: [...s.tabs, ...added], seq };
}

/** The row's tabs of the terminals the session's agent has open now (`open`, their ids): a new one joins at the end, behind the tabs there, with the
 *  front and the panel's visibility as they were; one that is gone goes. The person's own terminals stay. */
export function agentTerminals(s: PanelTabs, open: readonly string[]): PanelTabs {
  const gone = s.tabs.filter((t) => t.terminal !== undefined && !open.includes(t.terminal));
  const left = gone.reduce((acc, t) => closeTab(acc, t.id), s);
  const fresh = open.filter((id) => !left.tabs.some((t) => t.terminal === id));
  if (fresh.length === 0) return left;
  let seq = left.seq;
  const added = fresh.map((terminal): PanelTab => ({ id: `terminal:${++seq}`, kind: "terminal", terminal }));
  return { ...left, tabs: [...left.tabs, ...added], seq };
}

/** The tabs whose page the browser no longer holds go (`held` is the browser's list of this session's pages, once it has
 *  answered). A tab with no page yet stays. */
export function dropPages(s: PanelTabs, held: readonly string[]): PanelTabs {
  const gone = s.tabs.filter((t) => t.kind === "browser" && t.page !== undefined && !held.includes(t.page));
  return gone.reduce((acc, t) => closeTab(acc, t.id), s);
}

/** The tabs whose kind `keep` refuses go (a panel whose filler went away, or that the session's kind has no place for). */
export function keepKinds(s: PanelTabs, keep: (kind: string) => boolean): PanelTabs {
  return s.tabs.filter((t) => !keep(t.kind)).reduce((acc, t) => closeTab(acc, t.id), s);
}

/** The tabs a list of view ids stands for (what a window start or an older kept list names), one each, the panel shown when
 *  any is. */
export function fromKinds(kinds: readonly string[]): PanelTabs {
  const unique = [...new Set(kinds.filter((k) => k !== "session" && k !== ""))];
  if (unique.length === 0) return EMPTY_TABS;
  const tabs = unique.map((kind): PanelTab => ({ id: kind, kind }));
  return { tabs, front: tabs.at(-1)!.id, shown: true, seq: 0 };
}

/** A kept value read back: anything of another shape gives the empty panel, and a tab with no sound id, a repeated id, or a
 *  front that names no tab is dropped or set right. Never throws. */
export function sanitize(raw: unknown, live = false): PanelTabs {
  if (typeof raw !== "object" || raw === null) return EMPTY_TABS;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.tabs)) return EMPTY_TABS;
  const seen = new Set<string>();
  const tabs: PanelTab[] = [];
  for (const t of r.tabs.slice(0, 64)) {
    if (typeof t !== "object" || t === null) continue;
    const { id, kind, page, documentId, address, ask, chat, terminal, news, wants } = t as Record<string, unknown>;
    if (typeof id !== "string" || typeof kind !== "string" || id === "" || kind === "" || id.length > 200 || kind.length > 200 || seen.has(id)) continue;
    seen.add(id);
    // Every render and every tab change reads the kept model through this
    // path, including the first render before the editor connects.
    const request = DOCUMENT_KINDS.includes(kind) && typeof documentId === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(documentId) ? { documentId } : {};
    tabs.push({ id, kind, ...request, ...(news === true ? { news: true as const } : {}), ...(typeof wants === "string" && wants !== "" && wants.length <= 4096 ? { wants } : {}), ...(kind === "terminal" && typeof terminal === "string" && /^[\w.:-]{1,128}$/.test(terminal) ? { terminal } : {}), ...(kind === "side-chat" && typeof chat === "string" && /^[\w-]{1,128}$/.test(chat) ? { chat } : {}), ...(typeof page === "string" && page !== "" && page.length <= 200 ? { page } : kind === "browser" && typeof address === "string" && address.length <= 2000 && /^https?:\/\//.test(address) ? { address, ...(!live || (t as PanelTab).restored ? { restored: true as const } : {}) } : live && kind === "browser" && ask === true ? { ask: true as const } : {}) });
  }
  const front = typeof r.front === "string" && seen.has(r.front) ? r.front : null;
  const anchor = front === null && typeof r.anchor === "string" && seen.has(r.anchor) ? r.anchor : undefined;
  const lastRaw = typeof r.last === "object" && r.last !== null ? (r.last as Record<string, unknown>) : {};
  const last = Object.fromEntries(Object.entries(lastRaw).filter(([k, v]) => typeof v === "string" && tabs.some((t) => t.id === v && t.kind === k)));
  const seq = typeof r.seq === "number" && Number.isFinite(r.seq) && r.seq >= 0 ? Math.floor(r.seq) : 0;
  const shown = r.shown === true;
  return { tabs, front, shown, ...(shown && r.full === true ? { full: true as const } : {}), ...(anchor !== undefined ? { anchor } : {}), ...(Object.keys(last).length > 0 ? { last: last as Record<string, string> } : {}), seq: Math.max(seq, ...tabs.map((t) => Number(/:(\d+)$/.exec(t.id)?.[1] ?? 0))) };
}
