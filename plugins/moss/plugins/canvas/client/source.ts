// Where the canvas's sessions come from: the core, through the part's own door (`useCore`), and nothing else. It listens
// first (`session_changed`, `session_link`), then lists (`session.list`), so a change made while the list is on its way is
// never lost: a view replaces an older one by `updatedAt` (the protocol's `foldSessionEvents` rule). Each link is applied
// against the model as it stands when it arrives (links.ts). The engine serves this; until it does, the spine's
// `playSessionScene` answers the same calls and events in the tests and the gallery.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { useCore, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { coalesced } from "./writes";
import { applyLink, applyPairs, EMPTY_LINKS, waveDone, type LinkEvent, type LinkPair, type LinkState } from "./links";
import type { BackendLook, BotState } from "./look";
import type { BotFacePins } from "./model";

/** A record's face pins, kept only as short strings (its shape, colour, eyes and temper), and its seed, a whole number
 *  the kit draws the rest from. */
function facePins(v: unknown): BotFacePins | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const short = (x: unknown) => (typeof x === "string" && x.length <= 16 ? x : undefined);
  const out: BotFacePins = {};
  for (const k of ["shape", "color", "eyes", "temper", "material"] as const) {
    const v = short(o[k]);
    if (v !== undefined) out[k] = v;
  }
  if (typeof o.seed === "number" && Number.isInteger(o.seed) && o.seed >= 0 && o.seed <= 4_294_967_295) out.seed = o.seed;
  return out;
}
import { buildModel } from "./model";
import type { BackendRow } from "./preselect";

export interface GraphState {
  sessions: Readonly<Record<string, SessionView>>;
  links: LinkState;
  backends: ReadonlyMap<string, BackendLook>;
  /** `agent.backends` as listed, for the + panel; undefined until it answers. */
  rows: readonly BackendRow[] | undefined;
  botNames: ReadonlyMap<string, string>;
  /** Each bot's face pins from its record (its colour paints its block's light and its lines). */
  botFaces: ReadonlyMap<string, BotFacePins>;
  /** Each bot's state from the activity feed (`activity.read.bots`): what its face shows. */
  botStates: ReadonlyMap<string, BotState>;
  /** Each code session's state from the activity feed (`activity.read.sessions`): what its shard shows. */
  sessionStates: ReadonlyMap<string, BotState>;
  /** Computers currently offline/unreachable (`computer.list`): their sessions draw asleep. */
  offlineComputers: ReadonlySet<string>;
  /** This computer's name (`computer.list`'s `self`), for which agents it has. */
  here: string | undefined;
  /** False until `session.list` has answered once. */
  loaded: boolean;
}

type Action =
  | { t: "view"; view: SessionView }
  | { t: "list"; views: readonly SessionView[] }
  | { t: "link"; link: LinkEvent }
  | { t: "pairs"; pairs: readonly LinkPair[]; seenAt: number | undefined }
  | { t: "done"; wave: number }
  | { t: "backends"; rows: readonly BackendRow[] }
  | { t: "bots"; names: ReadonlyMap<string, string>; faces: ReadonlyMap<string, BotFacePins> }
  | { t: "botState"; bot: string; state: BotState }
  | { t: "sessionState"; session: string; state: BotState }
  | { t: "here"; here: string | undefined; offline: ReadonlySet<string> };

const newer = (old: SessionView | undefined, view: SessionView) => old === undefined || view.updatedAt >= old.updatedAt;

export const EMPTY_GRAPH: GraphState = { sessions: {}, links: EMPTY_LINKS, backends: new Map(), rows: undefined, botNames: new Map(), botFaces: new Map(), botStates: new Map(), sessionStates: new Map(), offlineComputers: new Set(), here: undefined, loaded: false };

export function graphReducer(state: GraphState, a: Action): GraphState {
  switch (a.t) {
    case "view":
      return newer(state.sessions[a.view.id], a.view) ? { ...state, sessions: { ...state.sessions, [a.view.id]: a.view } } : state;
    case "list": {
      const sessions = { ...state.sessions };
      for (const v of a.views) if (newer(sessions[v.id], v)) sessions[v.id] = v;
      return { ...state, sessions, loaded: true };
    }
    case "pairs":
      return { ...state, links: applyPairs(state.links, a.pairs, buildModel(state.sessions, state.backends, state.botNames, state.botStates, state.botFaces, state.sessionStates, state.offlineComputers), a.seenAt) };
    case "link":
      return { ...state, links: applyLink(state.links, a.link, buildModel(state.sessions, state.backends, state.botNames, state.botStates, state.botFaces, state.sessionStates, state.offlineComputers)) };
    case "done": {
      const links = waveDone(state.links, a.wave);
      return links === state.links ? state : { ...state, links };
    }
    case "backends":
      return { ...state, rows: a.rows, backends: new Map(a.rows.map((r) => [r.id, r])) };
    case "bots":
      return { ...state, botNames: a.names, botFaces: a.faces };
    case "botState":
      return state.botStates.get(a.bot) === a.state ? state : { ...state, botStates: new Map(state.botStates).set(a.bot, a.state) };
    case "sessionState":
      return state.sessionStates.get(a.session) === a.state ? state : { ...state, sessionStates: new Map(state.sessionStates).set(a.session, a.state) };
    case "here":
      return { ...state, here: a.here, offlineComputers: a.offline };
  }
}

export const isView = (v: unknown): v is SessionView => typeof v === "object" && v !== null && typeof (v as SessionView).id === "string" && typeof (v as SessionView).updatedAt === "number"
  // A side chat is its session's, not a block of its own.
  && (v as SessionView).sideOf === undefined && (v as SessionView).private === undefined;
const plainName = (n: unknown): string | undefined => (typeof n === "string" ? n : typeof (n as { en?: unknown } | undefined)?.en === "string" ? (n as { en: string }).en : undefined);

export function useSessionGraph(): GraphState & { waveDone(id: number): void } {
  const core = useCore();
  // The API object is read through a ref: the listening and the reads start once per core, whatever its identity.
  const apiRef = useRef(usePluginApi());
  apiRef.current = usePluginApi();
  const [state, dispatch] = useReducer(graphReducer, EMPTY_GRAPH);
  useEffect(() => {
    if (core === undefined) return;
    let live = true;
    const offView = core.on("session_changed", (e) => { if (isView(e.session)) dispatch({ t: "view", view: e.session }); });
    const offLink = core.on("session_link", (e) => { if (typeof e.ts === "number" && typeof e.to === "object") dispatch({ t: "link", link: e as unknown as LinkEvent }); });
    // When the canvas was last seen (its hidden `seen` setting), read before it is marked seen again.
    const seen = Promise.resolve(apiRef.current.settings?.get?.("seen")).then((v) => (typeof v === "number" && v > 0 ? v : undefined), () => undefined);
    void Promise.resolve(core.call("session.list", {})).then(
      (r: { sessions?: unknown[] } | undefined) => { if (live) dispatch({ t: "list", views: (r?.sessions ?? []).filter(isView) }); },
      () => { if (live) dispatch({ t: "list", views: [] }); },
    ).then(async () => {
      // The engine's record of links, once the blocks are there: the lines that survive the canvas being closed, and
      // what crossed while it was away (marked, not played).
      const seenAt = await seen;
      const r = (await Promise.resolve(core.call("session.links", {})).catch(() => undefined)) as { pairs?: LinkPair[] } | undefined;
      if (live && Array.isArray(r?.pairs)) dispatch({ t: "pairs", pairs: r.pairs, seenAt });
    });
    void Promise.resolve(core.call("agent.backends", {})).then(
      (r: { backends?: BackendRow[] } | undefined) => {
        if (!live) return;
        dispatch({ t: "backends", rows: (r?.backends ?? []).map((b) => ({ ...b, name: plainName(b.name) ?? b.id, computers: b.computers ?? [] })) });
      },
      () => { if (live) dispatch({ t: "backends", rows: [] }); },
    );
    void Promise.resolve(core.call("computer.list", {})).then(
      (r: { computers?: { name: string; link?: string; state?: string }[] } | undefined) => {
        if (!live) return;
        const list = r?.computers ?? [];
        const offline = new Set(list.filter((c) => c.link !== "self" && c.state !== undefined && c.state !== "online").map((c) => c.name));
        dispatch({ t: "here", here: list.find((c) => c.link === "self")?.name, offline });
      },
      () => undefined,
    );
    void Promise.resolve(apiRef.current.bots?.list?.()).then(
      (bots: { id: string; name: unknown; face?: unknown; record?: { face?: unknown } }[] | undefined) => {
        if (!live || bots === undefined) return;
        dispatch({
          t: "bots",
          names: new Map(bots.flatMap((b) => { const n = plainName(b.name); return n !== undefined ? [[b.id, n] as const] : []; })),
          faces: new Map(bots.flatMap((b) => { const f = facePins(b.face ?? b.record?.face); return f !== undefined ? [[b.id, f] as const] : []; })),
        });
      },
      () => undefined,
    );
    // Each bot's and each code session's live state, as MOSS's own window follows it: the activity feed (listen first, then read).
    const onActivity = (a: { subject?: { kind?: string; id?: string }; state?: string }) => {
      if (!live || typeof a.subject?.id !== "string" || typeof a.state !== "string") return;
      if (a.subject.kind === "bots") dispatch({ t: "botState", bot: a.subject.id, state: a.state as BotState });
      else if (a.subject.kind === "sessions") dispatch({ t: "sessionState", session: a.subject.id, state: a.state as BotState });
    };
    const offActivity = apiRef.current.activity?.watch?.("bots", onActivity as never);
    const offSessionActivity = apiRef.current.activity?.watch?.("sessions", onActivity as never);
    void Promise.resolve(apiRef.current.activity?.list?.("bots")).then((list) => { for (const a of list ?? []) onActivity(a as never); }, () => undefined);
    void Promise.resolve(apiRef.current.activity?.list?.("sessions")).then((list) => { for (const a of list ?? []) onActivity(a as never); }, () => undefined);
    // The canvas is seen while it is shown: the time is kept when it is hidden (at most once a minute: MOSS's pages share
    // one budget of setting writes) and when it is closed. Only after the last look was read, so it isn't written over first.
    const seenWriter = coalesced((v: number) => Promise.resolve(apiRef.current.settings?.set?.("seen", v)), SEEN_GAP_MS);
    const markSeen = () => { void seen.then(() => seenWriter.put(Date.now())); };
    const onVisibility = () => { if (document.visibilityState === "hidden") markSeen(); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      void seen.then(() => { seenWriter.put(Date.now()); seenWriter.flush(); });
      offView();
      offLink();
      offActivity?.();
      offSessionActivity?.();
    };
  }, [core]);
  const done = useCallback((wave: number) => dispatch({ t: "done", wave }), []);
  return { ...state, waveDone: done };
}

/** The last line a session shows, from its history's newest events: the agent's last words (their last line), else the
 *  last tool it ran. */
export function lastLineOf(events: readonly Record<string, unknown>[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "assistant_message" && typeof e.text === "string" && e.text.trim() !== "") {
      const lines = e.text.split("\n").map((l) => l.trim()).filter(Boolean);
      return capLine(lines[lines.length - 1]!);
    }
    if (e.type === "tool_call") {
      const t = typeof e.displayTitle === "string" && e.displayTitle !== "" ? e.displayTitle : typeof e.name === "string" ? e.name : undefined;
      if (t !== undefined) return capLine(t);
    }
  }
  return undefined;
}

/** The most of a last line an opened block shows (one line, the rest faded at the edge; never the full text). */
export const LAST_LINE_MAX = 200;
const capLine = (line: string) => {
  const one = line.replace(/\s+/g, " ").trim();
  return one.length <= LAST_LINE_MAX ? one : one.slice(0, LAST_LINE_MAX).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
};

type HistoryPage = { events: Record<string, unknown>[]; hasMore: boolean } | undefined;

/** A session's last line: from its last 40 events, or, when they hold none and there is more, once from further back. */
export async function readLastLine(history: (page: { before?: number; limit: number }) => Promise<HistoryPage>, _session?: string): Promise<string | undefined> {
  const h = await history({ limit: 40 });
  const line = lastLineOf(h?.events ?? []);
  if (line !== undefined || h?.hasMore !== true) return line;
  const first = h.events[0]?.seq;
  if (typeof first !== "number") return undefined;
  return lastLineOf((await history({ before: first, limit: 200 }))?.events ?? []);
}

/** Where the person dragged blocks, kept in the plugin's own `places` setting (a device setting: a string of JSON, as
 *  settings hold no objects). Read once; written once per drag's end, only for blocks still known, newest kept when it
 *  would pass the setting's size (a string setting holds 8,192 characters; a page's write is held to 8,300 characters of
 *  its JSON, and 30 writes a minute per plugin tree). */
/** `seen` is written at most this often while the canvas is open (and always as it closes). */
export const SEEN_GAP_MS = 60_000;

export const PLACES_MAX_CHARS = 8_000;

export function encodePlaces(places: Readonly<Record<string, { x: number; y: number }>>, known: ReadonlySet<string>): string {
  const entries = Object.entries(places).filter(([id]) => known.has(id)).map(([id, p]) => [id, { x: Math.round(p.x), y: Math.round(p.y) }] as const);
  // Newest last (insertion order): drop from the front until it fits. Measured as the setting's value is (the string's
  // own JSON, every quote escaped), which the page's write is held to.
  while (entries.length > 0 && JSON.stringify(JSON.stringify(Object.fromEntries(entries))).length > PLACES_MAX_CHARS) entries.shift();
  return entries.length === 0 ? "" : JSON.stringify(Object.fromEntries(entries));
}

export function decodePlaces(raw: unknown): Record<string, { x: number; y: number }> {
  if (typeof raw !== "string" || raw === "") return {};
  try {
    const v = JSON.parse(raw) as Record<string, { x?: unknown; y?: unknown }>;
    const out: Record<string, { x: number; y: number }> = {};
    for (const [id, p] of Object.entries(v ?? {})) if (typeof p?.x === "number" && typeof p?.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y)) out[id] = { x: p.x, y: p.y };
    return out;
  } catch {
    return {};
  }
}
