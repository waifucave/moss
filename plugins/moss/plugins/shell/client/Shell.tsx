import { personsCard } from "@waifucave/moss-plugin-sdk/card-starter";
import { errorWords, saidWords, MossIcon, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The default shell: the `app.root` entry. It holds the route (what `main` shows) and the panels open on each tab, and
// it places every spot it declares (spec §5.5): the sidebar, `main` keyed by route, the panel host keyed by panel, the
// column beside the conversation, the status bar, and a dialog layer for Settings. What fills each spot is another
// entry, mounted through `<Spot>`; the shell draws only the frame (`Window`), the panel host and its toggles.
//
// MOSS Code's window has no bots (spec §9.4, G8: bots are shown only by MOSS). Routes (`main`'s keys): `agent` (a
// session's live tab: a coding session with any agent the person picked, or a bot's coding task opened from MOSS),
// `new` (the shell's own page to start a session), `settings` (a dialog over the tab under it), `plugins`, and the keys
// app buttons open (`archive`). A route the window kept from before that names a bot (`bot`, `bot-editor`) is dropped:
// the window starts on the newest code session, or on `new` when there is none. Panels by tab (the owner's item 90): a
// session has its column, the terminal, the changes, the files and the browser.
import { fieldText } from "./local";
import { panelIconUrl } from "./own-bar";
import { OwnGlyph } from "./OwnPanelToggles";
import { versionsIn } from "@waifucave/moss-plugin-sdk/chat-versions";
import { turnRunning } from "@waifucave/moss-plugin-sdk/session-words";
import { firstOf, PanelOptions, type PanelOption } from "./PanelOptions";
import { onMac, panelOfKey, windowKeyOf, writtenKey, writtenWindowKey, type WindowKey } from "./panel-keys";
import { PanelTabRow } from "./PanelTabRow";
import { ProjectLead, ProjectTabMark, ProjectTools } from "./ProjectHeader";
import { IconGlobe } from "./icons";
import { useMadeCount } from "./made-count";
import { handOver } from "./handed";
import * as T from "./panel-tabs";
import { toKeep, type KeptShell } from "./kept-window";
import { SHARED_VIEW_KINDS, type PanelTabs } from "./panel-tabs";
import { usePageHost } from "./page-host";
import { SiteIcon } from "./SiteIcon";
import { useTabTitles } from "./tab-titles";
import type { ActivityView, ComputerView, EntryProps, SessionKind, SessionView } from "@waifucave/moss-plugin-sdk";
type ActivityState = ActivityView["state"];
import { DEFAULT_SHARD, OverStateContext, readShard, SHARD_KEY, ShardProvider, sessionShardState, Spot, useApprovals, useCore, useDrawing, useKept, useMenu, useDimmed, usePluginApi, useSpotEntries, useTokens, type ProjectToldAll } from "@waifucave/moss-plugin-sdk/ui";
import { personColour } from "./person-colour";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ShellApp, ShellState } from "@waifucave/moss-plugin-sdk";
import type { PanelFloat, SessionWindowAsk, ShellAct, WaitingSession } from "@waifucave/moss-plugin-sdk/ui/bridge";
import type { FloatingNow } from "@waifucave/moss-plugin-sdk/ui";
import { KnownSessions, useLiveList } from "./data";
import { PanelEmpty, PanelHost } from "./PanelHost";
import { belongsIn, PanelToggles, VIEWS_BY_KIND, VIEW_ICONS } from "./PanelToggles";
import type { PanelViewId } from "./panel-types";
import type { OwnPanel, PanelView } from "./panel-types";
import { newRoute, placeOn, sideOf, withTab, type Sides } from "./side";
import { S, titleOfSession } from "./strings";
import { NARROW_WINDOW, PANEL_WIDTH_KEY, keptWidthOf } from "./PanelResize";
import { SIDEBAR_WIDTH_KEY, keptSidebarWidthOf } from "./SidebarResize";
import { Window, shapeOf } from "./Window";
import { NewSession } from "./NewSession";
import { TasksView } from "./TasksView";
import { Waiting, waitingSessions } from "./Waiting";
import { SessionTabs, markOf, type OpenTab } from "./SessionTabs";
import { CloseConfirm, useCloseGuard } from "./close-guard";
import { Bell, waitingPlace } from "./Bell";
import { windowUp } from "./window-up";
import type { WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { FoundKind } from "./find";
import { type Held, useStill } from "./held";
import { type Look, waitsUnder, sameRoute } from "./looks";
import { IconApp, IconArchive, IconExpand, IconFindSession, IconGear, IconNewSession, IconPlugin, IconSidebar } from "./icons";
import * as Way from "./places";
import { RecentFiles } from "./RecentFiles";
import { SearchWindow } from "./SearchWindow";
import { asQuestion, reasonOf, sideChatsOf, sideTitle, useTabAgents, useSideDrafts, type SideAsk } from "./beside";
import { BranchDialog, type BranchPlace } from "./BranchDialog";
import { SideChat } from "./SideChat";

/** An entry's ref (`<plugin id>#<entry id>`). */
const entryRef = (e: { pluginId: string; id: string }) => `${e.pluginId}#${e.id}`;

/** The panel keys besides the session column, each a `panel` entry's key. */
const PANEL_KEYS = ["terminal", "diff", "browser", "files", "tasks", "agent", "members", "project"] as const;
/** Those a project's sessions alone have. */
const PROJECT_PANELS: readonly string[] = ["members", "project"];

/** What `main` shows: B's `main` props (`route`, `params`). */
export interface ShellRoute {
  route: string;
  params: Record<string, string>;
}

/** Where the shell starts, for the gallery and the tests: not part of `app.root`'s props in the app. */
export interface ShellStart {
  route?: ShellRoute;
  /** The tab under Settings, when `route` is Settings. */
  under?: ShellRoute;
  /** The panels open on the tab shown; `session` is the column beside the conversation. */
  panels?: string[];
  /** The panel shows its options page (no tab yet). */
  options?: boolean;
  /** The panel fills the area right of the sidebar. */
  full?: boolean;
  /** The sidebar starts hidden. */
  sidebarHidden?: boolean;
  /** A side chat of the session, in front in the panel. */
  chat?: string;
  /** A coding agent open in the panel. */
  agent?: string;
  /** The window that tells every session of the project shown, open, or with what came of it. */
  telling?: true | ProjectToldAll;
  /** The search window is open, on one kind when it is named. */
  search?: FoundKind | true;
  /** It opens as the box for a new session's first message. */
  composing?: boolean;
  /** The side of the window a page of neither starts on (`side.ts`); none: coding. */
  side?: Sides["side"];
  /** Where the person has been, the place shown last. */
  places?: readonly ShellRoute[];
  /** The sessions whose tabs are open in the strip, in order (the session `route` shows is added when it is not among them). */
  tabs?: string[];
}

/** The screen of another environment a `screen` panel shows (its part says so, and is told one to show again). */
export type ScreenShown = Omit<Extract<PanelFloat, { kind: "screen" }>, "kind">;
/** A tab of the panel the app asks for with a session. */
export type AskedPanel = { view: "browser"; page: string } | { view: "screen"; screen?: ScreenShown };

export interface ShellProps {
  /** Only the first new session gets the model and effort just picked in setup. */
  clearFirstChoice?: () => void;
  firstChoice?: { model?: string; effort?: string };
  /** The window has the system's own material behind it (macOS, Windows 11): the whole sidebar is glass over it. Elsewhere its ground is plain. */
  translucent?: boolean;
  /** The app draws without graphics: the bars are opaque. */
  opaque?: boolean;
  /** How much larger than usual the window's pages are drawn (its text size). */
  textFactor?: number;
  start?: ShellStart;
  /** An act of the window a plugin asked for through `shell.*` (main checked the capability and the user's press): applied once per `n`. */
  act?: { n: number; act: ShellAct };
  /** A place the app asked for (Settings from the menu or a plugin's part, a session from the tray): gone to once per `n`, over what the window shows. */
  asked?: { n: number; route: ShellRoute; panel?: AskedPanel };
  /** The essential handles a plugin's own controls offer (`shell.provide`). */
  provides?: { sidebar: boolean; drag: boolean };
  /** Where the window is, for the plugin frames that read it (`shell.state`); the app's own layer hands it to the core. */
  report?: (report: { state: ShellState; apps: readonly ShellApp[]; account?: { name: string; detail?: string }; trail?: ShellTrail; tabs?: { panel: number; sessions: number }; dimmed?: boolean }) => void;
  /** A tab chord the app took (new, close, next, previous tab), applied once per `n` to the row the focus is in: the panel's tabs with the focus in the
   *  panel (`where: "panel"` for a browser page's, whose focus is in the native view), else the session strip's. */
  /** Counts the Escape presses made inside a browser page of the panel (the page's keys never reach this document). */
  panelEscape?: number;
  /** Whether the person holds something with the pointer anywhere in the window, as the app says it. */
  held?: Held;
  tabKey?: { n: number; chord: "new" | "close" | "next" | "prev"; where?: "panel" };
  /** A session window (`app.root`'s `session`): the one session this window is given to. Its route stays on it (Settings may open
   *  over it); its bar holds that session's tab alone; going anywhere else is the main window's. None: the main window. */
  session?: string;
  /** With `session`: that window shows one panel of it (`<plugin id>#<key>`) and nothing else, for another of the person's devices to watch. */
  onlyPanel?: string;
  /** The sessions in windows of their own now (one place at a time): the main window has no tab for them, and going to one brings
   *  its window forward. */
  elsewhere?: readonly string[];
  /** The engine has notices for the person, as the app last said. */
  notices?: boolean;
  /** One of them hasn't been seen. */
  noticesNew?: boolean;
  /** There while the app's own bell is away (an approval card waits, or something dims the window): the shell draws it, with the sessions that wait for the person. */
  waiting?: readonly WaitingSession[];
  /** What the person started and has to confirm, placed in this window (cards' ids). */
  ownCards?: readonly string[];
  /** Every card of the person's placed in this window: its Settings ask these alone, never one another window has. */
  placedCards?: readonly string[];
  /** What of a panel floats in a small window now, as the app last said, and whether this system can (`cannot`: why not). */
  floating?: FloatingNow;
  /** What this window had open when it was last closed (`kept-window.ts`); a reload of its document has its own, newer. */
  kept?: KeptShell;
  /** What it has open now, for the next time. */
  onKeep?: (state: KeptShell) => void;
  /** The window is small in a corner now, while an agent works with this computer's screen (apps/desktop's small/): the conversation, its box, Stop and the way
   *  back to its size. What else is open stays as it is, unseen, so the window comes back as it was. */
  small?: boolean;
  /** Asks the app about a session in a window of its own (open, a drop, focus, move back, the main window, the title). */
  onWindow?: (ask: SessionWindowAsk) => void;
}

/** The routes a window kept from before bots left MOSS Code's window: a bot's tab and its editor. */
const BOT_ROUTES: ReadonlySet<string> = new Set(["bot", "bot-editor"]);

/** A kept route as this window shows it: one that names a bot is no route (the window then starts where it starts). */
export function keptRouteOf(r: ShellRoute | null | undefined): ShellRoute | undefined {
  if (r === null || r === undefined || typeof r !== "object" || typeof r.route !== "string") return undefined;
  return BOT_ROUTES.has(r.route) || (r.params !== null && typeof r.params === "object" && typeof r.params.bot === "string") ? undefined : r;
}

/** The server an address is on: `http://localhost:5173`; undefined for none. */
/** A page's address as its tab says it before the page has a title. */
const addressName = (url: string): string => { try { const u = new URL(url); return `${u.host}${u.pathname === "/" ? "" : u.pathname}`; } catch { return url; } };
const originOf = (url: string): string | undefined => { try { const o = new URL(url).origin; return o === "null" ? undefined : o; } catch { return undefined; } };
const tabKey = (r: ShellRoute | undefined) => (r ? `${r.route}:${r.params.session ?? ""}` : "");

function NothingHere({ title }: { title: string }) {
  return (
    <div className="cl-shell-empty" role="status">
      <p className="cl-shell-empty__title">{title}</p>
      <p className="cl-shell-empty__detail">{S.nothingHereDetail}</p>
    </div>
  );
}

/** Where the window starts and where "Code" goes: the newest coding session (by when it started) that is live; with
 *  none live, the newest that has stopped (it stays in the lists, marked). An archived one never. */
export function newestCoding(sessions: readonly SessionView[]): SessionView | undefined {
  const newest = (list: readonly SessionView[]) => list.reduce<SessionView | undefined>((a, x) => (a === undefined || x.startedAt > a.startedAt ? x : a), undefined);
  const mine = sessions.filter((x) => x.kind === "coding" && x.archived !== true && x.sideOf === undefined && x.private !== true);
  return newest(mine.filter((x) => x.status !== "stopped")) ?? newest(mine);
}

/** Where the window goes with no route: the newest code session, else the page that starts one. */
export function startRoute(sessions: readonly SessionView[] | undefined): ShellRoute | undefined {
  if (sessions === undefined) return undefined;
  const code = newestCoding(sessions);
  return code !== undefined ? { route: "agent", params: { session: code.id } } : { route: "start", params: {} };
}

/** What the shell tells the main process's log besides its state (ids and fixed words only): the last bar press taken and why a panel last
 *  left the list. `n` counts the events, so the same words twice are two lines. */
export interface ShellTrail { n: number; kind?: string; why?: "press" | "filler" | "pushed" | "plugin"; press?: { id: string; to: "open" | "closed" } }

/** A width the window keeps app-wide in one of the plugin's own device settings: read at the start and followed, written when told. */
function useDeviceWidth(api: ReturnType<typeof usePluginApi>, key: string, valid: (v: unknown) => number | undefined): [number | undefined, (px: number | undefined) => void, string | undefined] {
  const [why, setWhy] = useState<string>();
  const newest = useRef(0), change = useRef(0);
  const [width, setWidth] = useState<number | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = () => {
      const mine = ++newest.current;
      void Promise.resolve().then(() => api.settings.get<number>(key)).then((v) => {
        if (live && mine === newest.current) setWidth(valid(v));
      }, () => undefined);
    };
    let stop: (() => void) | undefined;
    try { stop = api.settings.watch(key, read); } catch { /* no watch: the start's read is enough */ }
    read();
    return () => { live = false; stop?.(); };
  }, [api, key, valid]);
  const keep = useCallback((px: number | undefined) => {
    newest.current++;
    const mine = ++change.current;
    setWhy(undefined);
    setWidth(px);
    void Promise.resolve().then(() => api.settings.set(key, px ?? null)).catch(e => { if (mine === change.current) setWhy(errorWords(e) || S.widthFailed); });
  }, [api, key]);
  return [width, keep, why];
}

/** A plugin's panel whose entry's `order` is less than this stands with the app's own on the panel's start page; the others are under "More". */
const BESIDE_THE_APPS = 100;

export function Shell({ props }: EntryProps<ShellProps>) {
  const api = usePluginApi();
  const [design, setDesign] = useState(DEFAULT_SHARD);
  useEffect(() => {
    let revision = 0;
    const read = async () => {
      const current = ++revision;
      try {
        const value = await api.settings.get(SHARD_KEY);
        if (current === revision) setDesign(readShard(value));
      } catch { /* Keep the last known design while disconnected. */ }
    };
    void read();
    const stop = api.settings.watch(SHARD_KEY, read);
    return () => { revision++; stop(); };
  }, [api]);
  // Where the user is (the route, the tab under Settings, each tab's open panels and agent) outlives a reload of this
  // document: installing, turning on or updating a plugin with its own layer loads it again, and the window shows the
  // same place from its first frame (`useKept`, the window's own session storage). A kept route that names a bot (from
  // before bots left this window) is dropped.
  const [keptRoute, setRoute] = useKept<ShellRoute | null>("shell.route", () => props.start?.route ?? (props.session !== undefined ? { route: "agent", params: { session: props.session } } : props.kept?.route ?? null));
  // A session window shows its one session, or Settings over it; nothing else.
  const pinned = props.session;
  const alone = pinned !== undefined && props.onlyPanel !== undefined;
  const pinnedRoute: ShellRoute | undefined = pinned !== undefined ? { route: "agent", params: { session: pinned } } : undefined;
  const route = pinnedRoute !== undefined ? (keptRouteOf(keptRoute)?.route === "settings" ? keptRouteOf(keptRoute) : pinnedRoute) : keptRouteOf(keptRoute);
  const elsewhere = useMemo(() => new Set(pinned === undefined ? (props.elsewhere ?? []) : []), [pinned, (props.elsewhere ?? []).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  // Settings opens over the tab the user was on, which stays under it.
  const [keptUnder, setUnder] = useKept<ShellRoute | null>("shell.under", () => props.start?.under ?? null);
  const under = pinnedRoute ?? keptRouteOf(keptUnder);
  const startTab = props.start?.route?.route === "settings" ? props.start.under : props.start?.route;
  // Each session tab's side column (beside the conversation; `session` in its list) and its panel's tabs (`panel-tabs.ts`).
  const [panels, setPanels] = useKept<Record<string, string[]>>("shell.panels", () => (startTab && props.start?.panels?.includes("session") ? { [tabKey(startTab)]: ["session"] } : props.kept?.panels ?? {}));
  const [tabStates, setTabStates] = useKept<Record<string, PanelTabs>>("shell.panelTabs", () => (pinnedRoute !== undefined && props.onlyPanel !== undefined ? { [tabKey(pinnedRoute)]: T.fromKinds([props.onlyPanel]) } : startTab && props.start?.chat ? { [tabKey(startTab)]: T.openChat(T.fromKinds(props.start.panels ?? []), props.start.chat) } : startTab && props.start?.options ? { [tabKey(startTab)]: { ...T.fromKinds(props.start.panels ?? []), front: null, shown: true } } : startTab && props.start?.panels ? { [tabKey(startTab)]: T.setFull(T.fromKinds(props.start.panels), props.start.full === true) } : props.kept?.panelTabs ?? {}));
  // The open session tabs in the top bar's strip, in the order they were opened: a session the window shows has one (added below), and closing
  // a tab only drops it from here. Kept with the route, so a reload of this document shows the same strip.
  const [keptTabs, setTabs] = useKept<string[]>("shell.tabs", () => props.start?.tabs ?? props.kept?.tabs ?? []);
  // A session in a window of its own has no tab here (one place at a time); a session window's bar holds its own session alone.
  const tabs = useMemo(() => (pinned !== undefined ? [pinned] : elsewhere.size === 0 ? keptTabs : keptTabs.filter((id) => !elsewhere.has(id))), [pinned, keptTabs, elsewhere]);
  const [agents] = useKept<Record<string, string | undefined>>("shell.agents", () => (startTab && props.start?.agent ? { [tabKey(startTab)]: props.start.agent } : {}));

  // The side panel's and the sidebar's widths: ONE each for the whole app, the plugin's own device settings, so they outlive a restart
  // (`useKept` is only the window's own session storage). Read at the start and followed; written once when a drag or key press ends.
  const [panelWidth, keepPanelWidth, panelFailure] = useDeviceWidth(api, PANEL_WIDTH_KEY, keptWidthOf);
  const [sidebarKept, keepSidebarWidth, sidebarFailure] = useDeviceWidth(api, SIDEBAR_WIDTH_KEY, keptSidebarWidthOf);

  // The code sessions, read once and followed through `sessions.watch` (`sessions.read`): one started outside the window
  // (the CLI, another window, a bot's coding task) is known at once.
  const listed = useLiveList<SessionView>(() => api.sessions?.list?.() ?? Promise.resolve([] as SessionView[]), api.sessions?.watch ? (l) => api.sessions!.watch(l) : undefined, (a, b) => a.id === b.id, [api]);
  // Live session moods (`activity.read.sessions`) and computer online state (`computers.read`) drive each tab's shard.
  const [sessionActivity, setSessionActivity] = useState<ReadonlyMap<string, ActivityState>>(() => new Map());
  const [environments, setEnvironments] = useState<ComputerView[]>([]);
  const [offlineComputers, setOfflineComputers] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    const onActivity = (a: { subject?: { kind?: string; id?: string }; state?: string }) => {
      if (!live || a.subject?.kind !== "sessions" || typeof a.subject.id !== "string" || typeof a.state !== "string") return;
      const id = a.subject.id;
      const st = a.state as ActivityState;
      setSessionActivity((cur) => (cur.get(id) === st ? cur : new Map(cur).set(id, st)));
    };
    const stopActivity = api.activity?.watch?.("sessions", onActivity as never);
    void Promise.resolve(api.activity?.list?.("sessions")).then((all) => {
      if (!live || !all || all.length === 0) return;
      setSessionActivity((cur) => {
        let next: Map<string, ActivityState> | undefined;
        for (const a of all as { subject?: { kind?: string; id?: string }; state?: string }[]) {
          if (a.subject?.kind !== "sessions" || typeof a.subject.id !== "string" || typeof a.state !== "string") continue;
          const st = a.state as ActivityState;
          if ((next ?? cur).get(a.subject.id) === st) continue;
          next ??= new Map(cur);
          next.set(a.subject.id, st);
        }
        return next ?? cur;
      });
    }, () => undefined);
    const known = new Map<string, ComputerView>();
    const syncComputers = () => {
      setEnvironments([...known.values()]);
      setOfflineComputers(new Set([...known.values()].filter((c) => c.link !== "self" && c.state !== "online").map((c) => c.name)));
    };
    void api.computers?.list?.().then((all) => { if (!live) return; for (const c of all) known.set(c.name, c); syncComputers(); }, () => undefined);
    const stopComputers = api.computers?.watch?.((c: ComputerView) => {
      for (const [k, v] of known) if (v.device === c.device && k !== c.name) known.delete(k);
      known.set(c.name, c);
      syncComputers();
    });
    return () => {
      live = false;
      stopActivity?.();
      stopComputers?.();
    };
  }, [api]);

  // A session the route shows that the loaded list doesn't hold (a window that opened before the core answered) is asked for by id,
  // twice at most: once the list has loaded, and once more after the list next changes. What it finds joins the list; the list's own view wins.
  const [byId, setById] = useState<SessionView[]>([]);
  const askedFor = useRef(new Map<string, number>());
  /** The session this window was closed at, gone since (deleted, its environment left): it doesn't come back, and the window opens at another of its tabs, or as a
   *  fresh one does. Only that first place: a session that goes while it is looked at says so itself. */
  const openedAt = useRef(pinned === undefined ? props.kept?.route?.params.session : undefined);
  const goneSince = (id: string) => {
    if (openedAt.current !== id) return;
    openedAt.current = undefined;
    const other = tabs.findLast((t) => t !== id && listed?.some((x) => x.id === t));
    dropTab(id);
    setRoute((at) => (at?.route === "agent" && at.params.session === id ? other === undefined ? null : { route: "agent", params: { session: other } } : at));
  };
  const asking = useRef(false);
  const wanted = (route?.route === "settings" ? under : route);
  const wantedId = wanted?.route === "agent" ? wanted.params.session : undefined;
  useEffect(() => {
    if (wantedId === undefined || listed === undefined || listed.some((x) => x.id === wantedId) || byId.some((x) => x.id === wantedId)) return;
    const n = askedFor.current.get(wantedId) ?? 0;
    if (n >= 2 || asking.current) return;
    askedFor.current.set(wantedId, n + 1);
    asking.current = true;
    void (async () => api.sessions?.get?.(wantedId))().then(
      (found) => { if (found) setById((l) => (l.some((x) => x.id === found.id) ? l : [...l, found])); else goneSince(wantedId); },
      () => goneSince(wantedId),
    ).finally(() => { asking.current = false; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedId, listed]);
  const sessions = useMemo(() => (listed === undefined ? undefined : [...listed, ...byId.filter((x) => !listed.some((y) => y.id === x.id))]), [listed, byId]);

  // No route (a first start, or a kept one that named a bot): the newest code session, else the page that starts one. Only where there is still none:
  // this runs a moment after the list is drawn, and a press in that moment (New session, on a first start) has already said where to go.
  useEffect(() => {
    if (route !== undefined) return;
    const to = startRoute(sessions);
    if (to !== undefined) setRoute((at) => (keptRouteOf(at) === undefined ? to : at));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route === undefined, sessions === undefined]);
  // A kept tab under Settings that named a bot goes too.
  useEffect(() => {
    if (keptUnder !== null && under === undefined) setUnder((at) => (keptRouteOf(at) === undefined ? null : at));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keptUnder !== null && under === undefined]);

  const dialog = route?.route === "settings" ? route : undefined;
  // What the person left open to look at a request that waited under it (`looks.ts`), the last one last. A page of the window's stays drawn, hidden,
  // under the number of its place; Settings stays in the dialog's own.
  const [looks, setLooks] = useState<readonly Look[]>([]);
  const [place, setPlace] = useState(0);
  const lastPlace = useRef(0);
  const look = looks.at(-1);
  const keptDialog = looks.find((l) => l.route.route === "settings")?.route;
  const shown = dialog ? under : route;
  const session = shown?.route === "agent" ? sessions?.find((s) => s.id === shown.params.session) : undefined;
  const kind: SessionKind | undefined = shown?.route === "agent" ? (session?.kind ?? "agent") : undefined;
  // Before the sessions list has loaded the route's id stands for the tab's session (a panel opened that early gets it at once); once it has, only a session the list holds does.
  const tabSession = sessions === undefined ? (shown?.route === "agent" ? shown.params.session : undefined) : session?.id;
  const key = tabKey(shown);
  const column = (panels[key] ?? []).includes("session");
  // What this window made itself keeps the ask for the address line's focus; what a reload gives back doesn't (`T.sanitize`).
  const made = useRef(new WeakSet<object>());
  const tabsOf = (raw: unknown): PanelTabs => T.sanitize(raw, typeof raw === "object" && raw !== null && made.current.has(raw));
  const model = useMemo(() => tabsOf(tabStates[key]), [tabStates[key]]); // eslint-disable-line react-hooks/exhaustive-deps
  // The panels open, as a plugin reads them (`shell.state`): the column and the kind of every tab, while the panel shows.
  const open = [...(column ? ["session"] : []), ...(model.shown ? T.kindsOpen(model) : [])];
  /** The drawn views that could hold unsaved work (the column, and each tab's view: a browser's pages share one): what a tab switch or a close asks about. */
  const viewIds = [...(column ? ["session"] : []), ...(model.shown ? [...new Set(model.tabs.map((t) => (SHARED_VIEW_KINDS.includes(t.kind) ? t.kind : t.id)))] : [])];
  // Opening a session opens its tab (or selects the one it has): every way in (the sidebar, a canvas block, New session, a card's open, a plugin's go) is a route change.
  const shownId = shown?.route === "agent" ? shown.params.session : undefined;
  const tabIds = shownId !== undefined && !elsewhere.has(shownId) ? withTab(tabs, shownId, sessions) : tabs;
  useEffect(() => {
    if (pinned === undefined && tabIds !== tabs) setTabs([...tabIds]);
  }, [tabIds !== tabs, shownId]);
  const [note, setNote] = useState<Omit<ShellTrail, "kind">>({ n: 0 });
  // What stands beside a coding session: its side chats (sessions of their own, which only this tab's panel shows), and what its agent can do.
  const core = useCore();
  // A private chat (`SessionView.private`) is in no list: this window alone hears of it, and drops it once it is deleted.
  useEffect(() => {
    if (core === undefined) return;
    const heard = core.on("session_changed", (e) => { const s = (e as { session?: SessionView }).session; if (s?.private === true) setById((l) => (l.some((x) => x.id === s.id) ? l.map((x) => (x.id === s.id ? s : x)) : [...l, s])); });
    const gone = core.on("session_removed", (e) => { const id = (e as { id?: string }).id; setById((l) => (l.some((x) => x.id === id) ? l.filter((x) => x.id !== id) : l)); });
    return () => { heard?.(); gone?.(); };
  }, [core]);
  const isPrivate = (id: string | undefined): boolean => sessions?.some((x) => x.id === id && x.private === true) === true;
  // A private chat is deleted as it closes, without a question. Only one that couldn't be is said, and stays open.
  const [endsPrivate, setEndsPrivate] = useState<{ id: string; then: () => void } | undefined>(undefined);
  const endPrivate = (id: string, then: () => void) => {
    setEndsPrivate(undefined);
    (core === undefined ? Promise.reject(new Error("no engine")) : core.call("session.closePrivate", { id })).then(then, () => setEndsPrivate({ id, then }));
  };
  const openIds = new Set(tabIds);
  const tabBackends = new Set(sessions?.filter(x => openIds.has(x.id)).map(x => x.backend).filter(Boolean));
  const tabAgents = useTabAgents(core as never, [...tabBackends].sort().join(","));
  const besideAgent = session?.kind === "coding" && session.backend ? tabAgents.get(session.backend) : undefined;
  const sideChats = useMemo(() => sideChatsOf(sessions ?? [], session?.id), [sessions, session?.id]);
  const [sideAsks, setSideAsks] = useState<Readonly<Record<string, SideAsk>>>({});
  const drafts = useSideDrafts();
  const sideDraft = (tab: string) => drafts(tabSession!, tab, session !== undefined && !session.private);
  const [branching, setBranching] = useState<{ of: string; seq?: number; text?: string; going?: BranchPlace; note?: string } | undefined>(undefined);
  const agent = agents[key];
  const agentSession = agent ? sessions?.find((s) => s.id === agent) : undefined;

  const [wish, setWish] = useState<{ of: string; what: "level" | "branch"; n: number } | undefined>(undefined);
  /** `looking`: the session whose request the person goes to from a window over this one, which is kept for them. */
  const navigate = (asked: ShellRoute, looking?: string) => {
    if (keptRouteOf(asked) === undefined) return;
    // What a session's menu wants done once the session is on show (`wish`) is no part of the route that is kept.
    const { wish: wished, ...params } = asked.params ?? {};
    const next: ShellRoute = wished === undefined ? asked : { route: asked.route, params };
    setWish((was) => (params.session !== undefined && (wished === "level" || wished === "branch") ? { of: params.session, what: wished, n: (was?.n ?? 0) + 1 } : undefined));
    // A side chat has no tab of its own: its session's, with the chat in the panel.
    const chat = next.route === "agent" ? sessions?.find((x) => x.id === next.params.session) : undefined;
    if (chat?.sideOf !== undefined) {
      const home: ShellRoute = { route: "agent", params: { session: chat.sideOf } };
      setTabStates((p) => ({ ...p, [tabKey(home)]: T.openChat(tabsOf(p[tabKey(home)]), chat.id) }));
      navigate(home, looking);
      return;
    }
    const toSession = next.route === "agent" ? next.params.session : undefined;
    // A session window goes nowhere but its own session and Settings over it: anything else is the main window's to show.
    if (pinned !== undefined && next.route !== "settings" && toSession !== pinned) {
      props.onWindow?.(next.route === "agent" && toSession !== undefined ? { op: "main", session: toSession } : { op: "main" });
      return;
    }
    // A session in a window of its own: that window comes forward (one place at a time), whichever way in (the list, a card's
    // open, a plugin's go).
    if (toSession !== undefined && elsewhere.has(toSession)) {
      props.onWindow?.({ op: "focus", session: toSession });
      return;
    }
    // Another tab drops this tab's panels (their frames are released with them): a panel holding unsaved work asks first.
    // Settings opens over the tab, which stays, so it and closing it change no tab. Even a view id the next tab has open
    // too is asked about: whether React keeps its frame there isn't known here.
    const target = next.route === "settings" ? shown : next;
    if (key !== "" && tabKey(target) !== key) {
      const heldId = viewIds.find((id) => guard.holds(elOfView(id)));
      if (heldId !== undefined) {
        guard.request(titleOfView(heldId), elOfView(heldId), () => go(next, looking), { leave: true });
        return;
      }
      // A page that edits a file of its own (the library's).
      const page = shown !== undefined && shown?.route !== "agent" ? document.querySelector(".cl-window__main") : null;
      if (guard.holds(page)) {
        guard.request(shown!.params.title ?? S.untitled, page, () => go(next, looking), { leave: true });
        return;
      }
    }
    go(next, looking);
  };
  const go = (next: ShellRoute, looking?: string) => {
    if (looking !== undefined && route !== undefined) {
      setLooks((l) => [...l, { session: looking, route, under: keptUnder, place }]);
      if (route.route !== "agent" && route.route !== "settings") setPlace(++lastPlace.current);
    } else if (look !== undefined && sameRoute(next, look.route)) {
      // Asked for again: it comes back as it was left, Settings over what shows now.
      comeBack(next.route === "settings" ? route ?? null : look.under, Object.keys(next.params).length > 0 ? next : look.route);
      return;
    }
    if (next.route === "settings" && route?.route !== "settings") setUnder(route ?? null);
    setRoute(next);
  };
  const comeBack = (over: ShellRoute | null = look!.under, to: ShellRoute = look!.route) => {
    setLooks((l) => l.slice(0, -1));
    setPlace(look!.place);
    setUnder(over);
    setRoute(to);
  };
  // The sidebar's close button on a session's tab. Only the tab shown has panels to drop: it goes to the start page, asking
  // first when one of its panels holds unsaved work (then the answer comes later, so this says "not now"). Another tab has
  // nothing of this window's to drop.
  const dropTab = (id: string) => { if (pinned === undefined) setTabs((t) => (t.includes(id) ? t.filter((x) => x !== id) : t)); };
  /** The panels shown that hold unsaved work, and their names in one line. */
  const heldViews = () => viewIds.filter((v) => guard.holds(elOfView(v)));
  const titlesOf = (held: string[]) => held.map((v) => titleOfView(v)).join(", ");
  const closeTab = (id: string): boolean => {
    if (shown?.route !== "agent" || shown.params.session !== id) {
      dropTab(id);
      return true;
    }
    const away: ShellRoute = onSide === "chat" ? newRoute("chat") : { route: "start", params: {} };
    const held = heldViews();
    const finish = () => closeSessionViews(() => { dropTab(id); go(away); });
    if (held.length === 0) return finish();
    guard.request(titlesOf(held), elOfView(held[0]!), () => letGo(held, finish));
    return false;
  };
  const closeDialog = () => setRoute(under ?? null);
  // Where the person has been: a place is noted once the window shows it, so a press that asked first, or that brought another window forward,
  // leaves nothing behind. A session window has its one session and no way to walk.
  const [keptPlaces, setPlaces] = useKept<Way.Places>("shell.places", () => (props.start?.places ? { list: props.start.places, at: props.start.places.length - 1 } : Way.NO_PLACES));
  const places = useMemo(() => Way.placesOf(keptPlaces), [keptPlaces]);
  const stepping = useRef<number | undefined>(undefined);
  const routeKey = route === undefined ? "" : JSON.stringify(route);
  useEffect(() => {
    if (route === undefined || pinned !== undefined) return;
    const to = stepping.current;
    stepping.current = undefined;
    setPlaces((p) => (to === undefined ? Way.shown(Way.placesOf(p), route) : Way.went(Way.placesOf(p), to, route)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);
  // A session that was deleted, or that stands in a window of its own, is no place to go back to.
  const stillThere = (p: Way.Place) => p.route !== "agent" || (p.params.session !== undefined && !elsewhere.has(p.params.session) && (sessions === undefined || sessions.some((s) => s.id === p.params.session)));
  const walk = (by: 1 | -1): (() => void) | undefined => {
    const to = pinned === undefined ? Way.step(places, by, stillThere) : undefined;
    return to === undefined ? undefined : () => { stepping.current = to; navigate(places.list[to]!); };
  };
  const goBack = walk(-1), goForward = walk(1);
  // The search window, over whatever shows.
  const [searching, setSearching] = useState<{ kind?: FoundKind } | undefined>(() => (props.start?.search === undefined ? undefined : props.start.search === true ? {} : { kind: props.start.search }));
  const closeSearch = useCallback(() => setSearching(undefined), []);
  // The message to go to, a search's find or a pinned answer, for the conversation to open at; `ask` is new with each press, so the same one is shown again. It goes with the
  // person's next place: coming back to the session shows its end, as ever.
  const [found, setFound] = useState<{ session: string; seq: number; ask: number; later?: true } | undefined>(undefined);
  const foundAsk = useRef(0);
  useEffect(() => { if (route !== undefined && route.route !== "settings") setFound((f) => (f !== undefined && (route.route !== "agent" || f.session !== route.params.session) ? undefined : f)); }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const setColumn = (on: boolean) => setPanels((p) => ({ ...p, [key]: on ? ["session"] : [] }));
  const setModel = (f: (m: PanelTabs) => PanelTabs) => setTabStates((p) => { const next = f(tabsOf(p[key])); made.current.add(next); return { ...p, [key]: next }; });
  // A panel whose frame (or one under it) holds unsaved work isn't closed without asking: closing by its toggle, by a
  // third view pushing it out, or by a plugin's request goes through here (the panel's own close button asks in the host).
  const guard = useCloseGuard();
  const elOfView = (id: string): Element | null =>
    id === "session" ? document.querySelector("[data-side-panel]") : ([...document.querySelectorAll("[data-view]")].find((e) => e.getAttribute("data-view") === id) ?? null);

  const titleOfView = (id: string) => views.find((v) => v.id === id)?.title ?? S.views[id] ?? id;

  // Any card this window will draw: one in a session it shows (the tab's, the agent's in the panel), or one raised
  // from a dialog (a level change, removing a device), which has no session.
  const { cards } = useApprovals();
  // The background tasks' tab may show the transcript of one of them, in place of its list.
  const [inTasks, setInTasks] = useState<{ of: string; session: string; title: string; stop?: () => void } | undefined>();
  // The one of them a step's "View live output" asked for: its list unfolds it, each ask once.
  const [taskAsk, setTaskAsk] = useState<{ of: string; id: string; n: number } | undefined>();
  // The place beside the tabs where the tab in front draws its own buttons.
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const taskShown = inTasks !== undefined && inTasks.of === tabSession && model.shown && T.frontTab(model)?.kind === "tasks" ? inTasks.session : undefined;
  const chatShown = model.shown ? T.frontTab(model)?.chat : undefined;
  const showing = new Set([tabSession, agent, taskShown, chatShown].filter((s): s is string => s !== undefined));
  // What the person started themselves (a device or a plugin added, a level changed: `personsCard`, as Settings reads it) is placed by Settings
  // itself, over its body, or by the window's strip when Settings is shut: it never holds a dialog shut, and it never closes one.
  const ownChange = (c: (typeof cards)[number]) => personsCard(c) && (c.kind !== "change" || c.subject !== undefined);
  // On the page that starts a session: the sessions that wait, and the one whose request the person opened there (a card this window draws).
  const [below, setBelow] = useState<HTMLElement | null>(null);
  const [openedRequest, openRequest] = useState<string | undefined>();
  // What the composer does with its own session, for the search: its menu hands it over while it is there.
  const [composerActions, setComposerActions] = useState<readonly WindowAction[] | undefined>(undefined);
  /** The message box's own Stop, while there is something to stop: what the small window has at its top. */
  const [boxStop, setBoxStop] = useState<{ run: () => void } | undefined>(undefined);
  const takeStop = useCallback((run: (() => void) | undefined) => setBoxStop(run === undefined ? undefined : { run }), []);
  /** The sidebar's way to look for sessions the agents had outside MOSS, while it has one. */
  const [findOutside, setFindOutside] = useState<{ run(): void } | undefined>(undefined);
  const takeFinds = useCallback((run: (() => void) | undefined) => setFindOutside(run === undefined ? undefined : { run }), []);
  // The settings' rows and the look's switch come from the settings' own part, asked for with the first search or by the composer's menu.
  const [settingActions, setSettingActions] = useState<readonly WindowAction[]>([]);
  /** What the window can do as it is asked: the composer's menu reads it when it opens. */
  const actionsAre = useRef<readonly WindowAction[]>([]);
  const actionsNow = useCallback(() => actionsAre.current, []);
  const [wantsSettings, setWantsSettings] = useState(false);
  useEffect(() => { if (searching !== undefined || composerActions !== undefined) setWantsSettings(true); }, [searching !== undefined, composerActions !== undefined]);
  // A question that stands as a dialog of its own over the window (a change the person started, an unsaved panel) is answered first; a card in a
  // conversation, this one or another, holds the search from nothing.
  const asksOverAll = cards.some((c) => c.session === undefined);
  useEffect(() => { if (asksOverAll) closeSearch(); }, [asksOverAll, closeSearch]);
  const onNew = shown?.route === "new";
  const waiting = useMemo(() => (onNew ? waitingSessions((sessions ?? []).filter((x) => x.sideOf === undefined), cards, new Set(agent !== undefined ? [agent] : [])) : []), [onNew, sessions, cards, agent]);
  const cardPending = cards.some((c) => !ownChange(c) && (c.session === undefined || showing.has(c.session) || (onNew && c.session === openedRequest)));
  // A card waiting in the conversation (the tab's own, or one raised from a dialog, which the window draws there): the panel cannot fill
  // the area over it, since a hidden card cannot be answered. The split comes back while it waits and the panel fills the area again
  // once it is answered (the choice is kept in the tab's panel state). A person's own change card is drawn by Settings or the window's
  // strip, not in the conversation, so it never brings the split back.
  // What waits in a conversation while a window lies over this one: a line over that window says so, and its press leads there.
  const waits = useMemo(() => waitsUnder(sessions ?? [], cards, ownChange), [sessions, cards]);
  const lookedAt = look === undefined ? undefined : sessions?.find((x) => x.id === look.session)?.sideOf ?? look.session;
  const answered = look !== undefined && sessions !== undefined && !waits.some((w) => w.ids.includes(look.session));
  useEffect(() => {
    if (look === undefined || dialog !== undefined) return;
    if (shownId === lookedAt) { if (answered && searching === undefined && !guard.asking) comeBack(); return; }
    // The person went on to somewhere else: what they left holding nothing typed is let go; the rest comes back when they open it again.
    if (look.route.route === "agent" || (look.route.route === "settings" && document.querySelector(".cl-window__dialog [data-unsaved]") === null)) setLooks((l) => l.slice(0, -1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, answered, shownId, lookedAt, dialog === undefined, searching === undefined, guard.asking]);
  const waitsGo = useRef<() => void>(() => undefined);
  waitsGo.current = () => { const first = waits[0]; if (first !== undefined) navigate({ route: "agent", params: { session: first.ids[0]! } }, first.ids[0]!); };
  const first = waits[0]?.title, more = waits.length - 1, aside = looks.length;
  const overState = useMemo(() => ({ aside, ...(first === undefined ? {} : { waits: { who: first, more, go: () => waitsGo.current() } }) }), [aside, first, more]);
  // (Settings asks them itself while it is open.)
  const [laidAside, setLaidAside] = useState<readonly string[]>([]);
  const ownHere = useMemo(() => (props.ownCards ?? []).filter((id) => !laidAside.includes(id) && cards.some((c) => c.id === id && ownChange(c))), [props.ownCards, cards, laidAside]);
  const conversationCard = cards.some((c) => !ownChange(c) && (c.session === undefined || c.session === tabSession));
  // The split comes (and goes again) only once the person has let go of what they hold: it moves the panel's page under their pointer.
  const cardSplits = useStill(conversationCard, props.held, tabSession ?? "");

  const appButtons = useSpotEntries("sidebar.app").entries;
  // A page's own line and controls on the bar (`page.bar`, keyed by route as `main` is): only from the plugin whose `main`
  // entry the window shows for this route. That page runs up under the bar, told the bar's height.
  const pageRoute = shown?.route ?? "start";
  // Only once both have answered for this route: a list held over from the last route is not this page's.
  const pageEntries = useSpotEntries("main", pageRoute);
  const barEntries = useSpotEntries("page.bar", pageRoute);
  const pageOwner = pageEntries.loaded ? pageEntries.entries[0] : undefined;
  const barOwn = barEntries.loaded ? barEntries.entries.find((e) => pageOwner !== undefined && e.pluginId === pageOwner.pluginId) : undefined;
  const [barMeasured, setBarMeasured] = useState<number | undefined>();
  const barHeight = barMeasured ?? 45;
  const underBar = barOwn !== undefined ? { barHeight } : {};
  // Chats or coding (`side.ts`), and the last place on each.
  const [sides, setSides] = useKept<Sides>("shell.sides", () => ({ side: props.start?.side ?? "code", last: {} }));
  const shownSide = sideOf(shown, session);
  const onSide = shownSide ?? sides.side;
  const hasLibrary = useSpotEntries("main", "library").entries.length > 0;
  const shownPlace = shownSide === undefined ? undefined : JSON.stringify(shown);
  useEffect(() => {
    if (shownSide !== undefined && shown) setSides((was) => ({ side: shownSide, last: { ...was.last, [shownSide]: shown } }));
  }, [shownSide, shownPlace]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = (() => {
    if (!shown) return "";
    const own = barOwn !== undefined ? fieldText(barOwn.fields?.title) : undefined;
    if (own !== undefined) return own;
    if (shown.route === "agent") return titleOfSession(session);
    if (shown.route === "start" || shown.route === "new") return onSide === "chat" ? S.untitledChat : S.newSession;
    if (shown.route === "plugins") return S.plugins;
    if (shown.route === "projects") return S.projects;
    if (shown.route === "routines") return S.routines;
    const app = appButtons.find((e) => e.fields?.opens === shown.route);
    return fieldText(app?.fields?.title) ?? (shown.params.title !== undefined ? fieldText(shown.params.title) : undefined) ?? shown.route;
  })();

  // The strip's tabs: a session whose record the loaded list lacks has none (it was deleted), except the one shown.
  const cardSessions = new Set(cards.flatMap((c) => (c.session !== undefined ? [c.session] : [])));
  const openTabs: OpenTab[] = tabIds
    .filter((id) => id === shownId || sessions === undefined || sessions.some((x) => x.id === id))
    .map((id) => {
      const x = sessions?.find((y) => y.id === id);
      // A card waiting in a session marks its tab as the sidebar's row does (the engine keeps such a turn at "prompting"), unless the session ended badly.
      const mark = x !== undefined ? (cardSessions.has(id) && (markOf(x) === undefined || markOf(x) === "running") ? "needs-you" as const : markOf(x)) : undefined;
      const shard = x !== undefined ? sessionShardState({ status: x.status, failure: x.failure, needsYou: x.needsYou, activity: sessionActivity.get(id), environmentOff: offlineComputers.has(x.computer), hasCard: cardSessions.has(id) }) : undefined;
      // The environment it acts on is named only when it is another one than this computer.
      const actsOn = x?.shellMode === "attached" && (x.kind === "coding" || x.kind === "agent")
        ? x.attachedComputer === undefined ? environments.find((c) => c.name === x.computer) ?? { name: x.computer, link: undefined } : environments.find((c) => c.device === x.attachedComputer)
        : undefined;
      const environment = environments.length > 1 && actsOn?.link !== "self" ? actsOn?.name : undefined;
      const label = titleOfSession(x);
      const title = x?.project && x.project.id !== id ? `${label} · ${x.project.name}` : label;
      const backend = x?.backend && x.backend !== "moss" && x.backend !== "moss-code"
        ? tabAgents.get(x.backend) ?? { id: x.backend, name: x.backend } : undefined;
      return { id, title, backend, ...(x?.project?.id === id ? { picture: <ProjectTabMark session={x} /> } : {}), ...(environment ? { environment } : {}), ...(mark !== undefined ? { mark } : {}), ...(shard !== undefined ? { mood: shard.mood } : {}) };
    });
  // Closing a tab only closes the tab: the session stays in the sidebar. The selected tab's neighbour takes over (the right one, else the left),
  // or the start page with none; a panel of the tab shown that holds unsaved work asks first, as the sidebar's close does.
  const closeSessionTab = (id: string) => {
    if (shownId !== id) {
      if (isPrivate(id)) return endPrivate(id, () => dropTab(id));
      dropTab(id);
      return;
    }
    const at = openTabs.findIndex((t) => t.id === id);
    const rest = openTabs.filter((t) => t.id !== id);
    const next = rest[at] ?? rest[at - 1];
    const to: ShellRoute = next !== undefined ? { route: "agent", params: { session: next.id } } : { route: "start", params: {} };
    const leave = () => { dropTab(id); go(to); };
    const finish = () => closeSessionViews(isPrivate(id) ? () => endPrivate(id, leave) : leave);
    const held = heldViews();
    if (held.length === 0) finish();
    else guard.request(titlesOf(held), elOfView(held[0]!), () => letGo(held, finish));
  };
  // A page's tab closes back to the session last shown here, if its tab is still open, else to the last tab, else to the start page.
  const lastSession = useRef<string | undefined>(undefined);
  useEffect(() => { if (shownId !== undefined) lastSession.current = shownId; }, [shownId]);
  const closePage = () => {
    const back = openTabs.find((t) => t.id === lastSession.current) ?? openTabs.at(-1);
    navigate(back !== undefined ? { route: "agent", params: { session: back.id } } : { route: "start", params: {} });
  };
  // The session shown here went to a window of its own: this window shows its neighbour's tab (the right one, else the left), or the
  // start page. Its tab is already gone from the strip; its panels go with the route.
  const movedAway = shownId !== undefined && elsewhere.has(shownId);
  useEffect(() => {
    if (!movedAway || shownId === undefined) return;
    const at = keptTabs.indexOf(shownId);
    const rest = keptTabs.filter((t) => t !== shownId && !elsewhere.has(t));
    const next = rest[at] ?? rest[at - 1] ?? rest[rest.length - 1];
    const to: ShellRoute = next !== undefined ? { route: "agent", params: { session: next } } : { route: "start", params: {} };
    // Only from that session's place: a press meanwhile has gone somewhere else.
    const away = (at: ShellRoute | null) => (at?.route === "agent" && at.params.session === shownId ? to : at);
    if (dialog !== undefined) setUnder(away); else setRoute(away);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movedAway, shownId]);
  // A session window's title is its session's name (the window's own title bar, the task switcher).
  const windowTitle = pinned !== undefined ? (session?.title?.trim() ? session.title : "") : undefined;
  useEffect(() => {
    if (windowTitle !== undefined) props.onWindow?.({ op: "title", title: windowTitle });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowTitle]);
  // A tab's menu: open it in a window of its own (the main window), or move it back (a session window's own tab).
  const menu = useMenu();
  const tabMenu = (id: string, at: { x: number; y: number }) => {
    // (A private chat stays in the window it was begun in.)
    if (props.onWindow === undefined || isPrivate(id)) return;
    const items = pinned !== undefined ? [{ id: "back", label: S.moveBack }] : [{ id: "window", label: S.openInWindow }];
    void Promise.resolve(menu(items, at)).then((picked) => {
      if (picked === "back" && pinned !== undefined) props.onWindow?.({ op: "back", session: pinned });
      if (picked === "window") props.onWindow?.({ op: "open", session: id });
    }, () => undefined);
  };
  const small = props.small === true;
  const stripPage = shown !== undefined && shown.route !== "agent" && shown.route !== "start" ? title : undefined;
  const strip = (
    <SessionTabs
      tabs={openTabs}
      single={pinned !== undefined}
      {...(props.onWindow !== undefined ? { onDropOut: (id: string, outside: boolean) => { if (!isPrivate(id)) props.onWindow?.({ op: "drop", session: id, ...(outside ? { outside: true } : {}) }); }, onMenu: tabMenu } : {})}
      {...(props.onWindow !== undefined && pinned === undefined ? { onOpenWindow: (id: string) => { if (!isPrivate(id)) props.onWindow?.({ op: "open", session: id }); } } : {})}
      selected={shownId}
      startSelected={shown?.route === "start"}
      page={stripPage}
      pageRoute={shown?.route}
      onClosePage={closePage}
      onStart={() => navigate({ route: "start", params: shownId === undefined ? {} : { session: shownId } })}
      onSelect={(id) => navigate({ route: "agent", params: { session: id } })}
      onClose={closeSessionTab}
    />
  );
  // Ctrl+Tab and Ctrl+Shift+Tab move between the tabs (the start page first), wrapping round, while this document has the key focus.
  const cycle = useRef<(by: number) => void>(() => undefined);
  cycle.current = (by) => {
    if (dialog !== undefined || pinned !== undefined) return;
    const order = ["", ...openTabs.map((t) => t.id)];
    const at = shown?.route === "start" ? 0 : shownId !== undefined ? order.indexOf(shownId) : -1;
    const to = order[at < 0 ? (by > 0 ? 0 : order.length - 1) : (at + by + order.length) % order.length]!;
    navigate(to === "" ? { route: "start", params: {} } : { route: "agent", params: { session: to } });
  };
  // The tab chords follow the row the person is in: with the focus in the panel (or a browser page's own, `where: "panel"`) they act on the panel's
  // tabs, anywhere else on the session strip's. New: the options page / the start page. Close: the front panel tab / the shown session's or page's tab.
  const tabChord = useRef<(chord: "new" | "close" | "next" | "prev", where?: "panel") => void>(() => undefined);
  const panelKey = useRef<(id: string) => boolean>(() => false);
  tabChord.current = (chord, where) => {
    if (dialog !== undefined || searching !== undefined || windowUp()) return;
    const inPanel = kind !== undefined && model.shown && (where === "panel" || (document.activeElement?.closest(".cl-window__panel") ?? null) !== null);
    if (inPanel) {
      if (chord === "new") return setModel(T.showOptions);
      const tab = T.frontTab(model);
      if (chord === "close" && tab !== undefined) return closeTabAsking(tab.id);
      if ((chord === "next" || chord === "prev") && model.tabs.length > 0) return setModel((m) => T.cycle(m, chord === "next" ? 1 : -1));
    }
    if (chord === "new") navigate(newRoute(onSide));
    else if (chord === "close") { if (shownId !== undefined) closeSessionTab(shownId); else if (stripPage !== undefined) closePage(); }
    else cycle.current(chord === "next" ? 1 : -1);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      e.preventDefault();
      tabChord.current(e.shiftKey ? "prev" : "next");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const windowKey = useRef<(id: WindowKey) => void>(() => undefined);
  windowKey.current = (id) => {
    if (windowUp()) return;
    if (id === "search") { if (searching !== undefined) closeSearch(); else if (!asksOverAll && !guard.asking) setSearching({}); }
    else if (searching === undefined) (id === "back" ? goBack : goForward)?.();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      const id = windowKeyOf(e, e.target instanceof Element && e.target.closest('[data-view="terminal"]') !== null);
      if (id === undefined) return;
      e.preventDefault();
      windowKey.current(id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      const id = panelOfKey(e, e.target instanceof Element && e.target.closest('[data-view="terminal"]') !== null);
      if (id !== undefined && panelKey.current(id)) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const tabKeyAct = props.tabKey;
  const tabKeyDone = useRef(props.tabKey?.n ?? 0);
  useEffect(() => {
    if (tabKeyAct === undefined || tabKeyAct.n === tabKeyDone.current) return;
    tabKeyDone.current = tabKeyAct.n;
    tabChord.current(tabKeyAct.chord, tabKeyAct.where);
  }, [tabKeyAct]);

  // A file the person opened from the changes: the files panel comes forward with it. `n` counts the asks, so the same file opens again.
  const showAskNow = useRef<(person?: boolean) => void>(() => undefined);
  const [selectedFiles, setSelectedFiles] = useKept<Record<string, { path: string; n: number }>>("shell.selectedFiles", {});
  const fileAsk = tabSession === undefined ? undefined : selectedFiles[tabSession];
  const showFile = (id: string, path: string, asked = true) => setSelectedFiles((all) => ({
    ...all, [id]: { path, n: (all[id]?.n ?? 0) + Number(asked) },
  }));
  /** Opens a session of a project: one another environment keeps is brought here first, or the refusal says why it can't be. */
  const openOfProject = (project: string) => async (id: string) => {
    if (!sessions?.some((x) => x.id === id)) {
      const r = await core?.call("projects.openSession", { project, session: id }) as { refused?: { why: string } } | undefined;
      if (r?.refused !== undefined) throw new Error(saidWords(r.refused.why));
    }
    navigate({ route: "agent", params: { session: id } });
  };
  // The files a step changed, asked for from the transcript: the changes panel comes forward at them. `n` as above.
  const [changesAsk, setChangesAsk] = useState<{ session: string; files: string[]; file?: string; made?: readonly { call: string; path: string }[]; n: number } | undefined>(undefined);
  /** What the stock panels hand each other through the window; never in `panelProps`, which also goes to the core as plain data. */
  const panelLinks = (id: string): Record<string, unknown> =>
    id === "diff" && session?.root !== undefined
      ? { ...(changesAsk !== undefined && changesAsk.session === session.id ? { openChanges: { files: changesAsk.files, ...(changesAsk.file !== undefined ? { file: changesAsk.file } : {}), ...(changesAsk.made !== undefined ? { made: changesAsk.made } : {}), n: changesAsk.n } } : {}), ...(!filled.has("files") ? {} : { onOpenFile: (path: string) => { showFile(session.id, `${session.root!.replace(/\/+$/, "")}/${path}`); openPanelTab("files", { person: true }); } }) }
      : PROJECT_PANELS.includes(id) && session?.project !== undefined ? { project: session.project.id, onOpenSession: openOfProject(session.project.id), onEditProject: () => navigate({ route: "projects", params: { edit: session.project!.id } }) }
      : id === "files" && tabSession !== undefined ? { ...(fileAsk ? { openFile: fileAsk } : {}), onSelectedFile: (path: string) => showFile(tabSession, path, false) } : {};
  // The screen each session's panel shows (its part says it), and the one the small window gave back.
  const [screens, setScreens] = useState<Readonly<Record<string, ScreenShown>>>({});
  const [screenBack, setScreenBack] = useState<(ScreenShown & { session: string; n: number }) | undefined>(undefined);
  const floatingOf = props.floating?.now !== undefined && props.floating.now.session === tabSession ? props.floating.now.of : undefined;
  const screenLinks = (): Record<string, unknown> => tabSession === undefined ? {} : {
    onShown: (shown: ScreenShown | undefined) => setScreens((all) => { const { [tabSession]: _was, ...rest } = all; return shown === undefined ? rest : { ...rest, [tabSession]: shown }; }),
    floating: floatingOf?.kind === "screen",
    ...(screenBack !== undefined && screenBack.session === tabSession ? { pick: { computer: screenBack.computer, display: screenBack.display, n: screenBack.n } } : {}),
  };
  const panelProps = (id: string): Record<string, unknown> =>
    id === "agent" && agentSession
      ? { app: id, session: agentSession.id, sessionKind: agentSession.kind }
      : { app: id, session: tabSession, sessionKind: kind, ...(id === "tasks" && session && offlineComputers.has(session.computer) ? { away: session.computer } : {}) };
  // Which panels anything fills (the `panel` spot by key): a toggle is offered only for one that does, and an open panel
  // whose filler goes away closes. A constant list of hooks, whatever the tab.
  const answers: boolean[] = [];
  const entriesOf = (spot: string, key: string | undefined, props: Record<string, unknown>) => {
    const r = useSpotEntries(spot, key, { ...props, forSessionKind: props.sessionKind });
    answers.push((r as { loaded?: boolean }).loaded !== false);
    return r.entries;
  };
  const entryLists = [
    entriesOf("panel", "session", panelProps("session")),
    ...PANEL_KEYS.map((id) => entriesOf("panel", id, panelProps(id))),
  ];
  // What the session made is the library's, shown for this one session.
  const madeHere = entriesOf("main", "library", { route: "library" }).length > 0 && session?.kind === "coding" && session.chat === undefined;
  const filledList = entryLists.map((l) => l.length > 0);
  // The panels plugins add (a `panel` entry whose key isn't a stock panel's): the main process lists those that apply on this tab, and each
  // is named `<plugin id>#<key>` in the window's state so two plugins' keys never collide.
  const ownEntries = entriesOf("panel", "*", panelProps("*"));
  const ownById = new Map<string, (typeof ownEntries)[number]>(kind ? ownEntries.flatMap((e) => (e.key !== undefined && fieldText(e.fields?.title) !== undefined ? [[`${e.pluginId}#${e.key}`, e] as const] : [])) : []);
  const own: OwnPanel[] = [...ownById].map(([id, e]) => {
    const icon = panelIconUrl(e.pluginId, e.fields?.icon);
    return { id, title: fieldText(e.fields?.title)!, pluginId: e.pluginId, pluginName: e.pluginName, ...((e.order ?? 500) < BESIDE_THE_APPS ? {} : { later: true }), ...(icon !== undefined ? { icon } : {}) };
  });
  const holdsChats = session?.kind === "coding" && (besideAgent?.sideChats === true || sideChats.length > 0);
  const filled = new Set<string>([...(filledList[0] ? ["session"] : []), ...(holdsChats ? ["side-chat"] : []), ...(madeHere ? ["outputs"] : []), ...PANEL_KEYS.filter((id, i) => filledList[i + 1] && (session?.project !== undefined || !PROJECT_PANELS.includes(id))), ...ownById.keys()]);
  // Not before the tab's session is known: its kind decides which panels fit it (`when.session`), and until then it is a guess.
  const settled = (shown?.route !== "agent" || session !== undefined) && (agent === undefined || agentSession !== undefined);
  // Nor before every spot has answered once: a window document that loads again (a plugin's layer first served) starts with empty
  // lists, and an open panel is not one whose filler went away.
  // A panel that no longer fits goes with its tabs: its filler went away, or this kind of session has no place for it.
  const fits = (id: string) => filled.has(id === "result" ? "files" : id) && (kind === undefined || belongsIn({ id }, kind));
  const closing = kind && settled && answers.every(Boolean) ? [...(column ? ["session"] : []), ...T.kindsOpen(model)].filter((id) => !fits(id) && !(id === "side-chat" && besideAgent === undefined)) : [];
  // A window that loads again waits for the page and the bar's buttons: which session it is, and what each panel answers.
  useDrawing(shown === undefined || (kind !== undefined && !(settled && answers.every(Boolean))));
  useEffect(() => {
    if (closing.length > 0) {
      setNote((p) => ({ n: p.n + 1, why: "filler" }));
      if (closing.includes("session")) setColumn(false);
      setModel((m) => T.keepKinds(m, fits));
    }
  }, [closing.join("|"), key]);
  // A project's main conversation has its sessions beside it from the first look; put away, they stay away.
  const leads = kind === "coding" && session !== undefined && session.project?.id === session.id;
  useEffect(() => {
    if (!leads || !filled.has("members") || tabStates[key] !== undefined) return;
    setModel((m) => { const both = T.openTab(T.openTab(m, "members"), "project"); return T.openTab(both, "members"); });
  }, [leads, filled.has("members"), key]); // eslint-disable-line react-hooks/exhaustive-deps
  // The browser's pages, as this panel's tabs: the one browser view told which page to show and reporting its pages back.
  const pages = usePageHost({ model, setModel, kind, sessionKey: key });
  // What it has open goes to the app for the next time, once the sessions are known (a private chat leaves nothing).
  const addresses = useRef<Record<string, { url: string }>>({});
  for (const [page, i] of Object.entries(pages.info)) if (i.url !== "") addresses.current[page] = { url: i.url };
  const { onKeep } = props;
  const keeping = onKeep === undefined || sessions === undefined || route === undefined ? undefined : JSON.stringify(toKeep({
    route: shown, tabs: pinned === undefined ? tabIds : [], panels, panelTabs: tabStates, pages: addresses.current,
    leaves: (id) => sessions.some((x) => x.id === id && (x as { private?: boolean }).private === true),
  }));
  useEffect(() => { if (keeping !== undefined) onKeep!(JSON.parse(keeping) as KeptShell); }, [keeping]); // eslint-disable-line react-hooks/exhaustive-deps
  // What each view's part says it shows (`useTabTitle`): its tab's title in place of the panel's name. A browser page's comes from the page.
  const tabTitles = useTabTitles();
  // One drawn view for all the tabs of a kind that shares one (the browser's pages); every other tab, a terminal among them, is a view of its own.
  const shared = (kindOfTab: string) => SHARED_VIEW_KINDS.includes(kindOfTab);
  const viewOf = (t: { id: string; kind: string }) => (shared(t.kind) ? t.kind : t.id);
  /** The terminals' handles (one per terminal tab): closing a terminal's tab closes its shell. */
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  const closeKey = (id: string) => JSON.stringify([key, id]);
  const closeFailure = model.tabs.map(t => refusals[closeKey(t.id)]).find(Boolean);
  const termControls = useRef(new Map<string, { current: { close(): void | Promise<void> } | null }>());
  const termControl = (tabId: string) => { let c = termControls.current.get(tabId); if (c === undefined) termControls.current.set(tabId, (c = { current: null })); return c; };
  /** A tab's name: its panel's, and its place among the tabs of its kind when the kind has several. */
  const nameOf = (t: T.PanelTab, base: string) => { const same = T.tabsOfKind(model, t.kind); return same.length > 1 && !shared(t.kind) ? `${base} ${same.findIndex((x) => x.id === t.id) + 1}` : base; };
  /** The views the person closes with changes in them. */
  const [closingViews, setClosing] = useState<readonly string[]>([]);
  const views: PanelView[] = kind
    ? [...new Set(model.tabs.map(viewOf))]
        .map((id) => {
          const mine = model.tabs.filter((t) => viewOf(t) === id);
          const tabKind = mine[0]!.kind;
          if (tabKind === "result") {
            const title = id.replace(/^r\.\d+\./, "");
            return {
              id, title, sessions: ["coding" as const],
              content: tabSession === undefined ? undefined : (
                <Spot name="panel" spotKey="files" props={{ ...panelProps("files"), outputId: `${id}.${tabSession}` }} fallback={<PanelEmpty id={id} title={title} />} />
              ),
            };
          }
          const added = ownById.get(tabKind);
          if (added !== undefined) {
            const title = fieldText(added.fields?.title)!;
            return {
              id,
              title: tabTitles.titleOf(id) ?? title,
              content: (header: HTMLElement | null, usedLast: boolean) => (
                <Spot name="panel" spotKey={added.key} entry={entryRef(added)} props={{ app: added.key, documentId: mine[0]?.documentId, session: tabSession, ...(session !== undefined ? { tab: `${tabSession}/${id}`, privateChat: isPrivate(tabSession) } : {}), ...(closingViews.includes(id) ? { closing: true } : {}), sessionKind: kind, header, usedLast, setTitle: tabTitles.setterFor(id) }} fallback={<PanelEmpty id={id} title={title} onFindPlugin={() => undefined} />} />
              ),
            };
          }
          if (tabKind === "side-chat") {
            const tab = mine[0]!;
            return {
              id,
              title: tab.chat !== undefined ? sideTitle(sideChats.find((c) => c.id === tab.chat)) : S.views["side-chat"]!,
              content: tabSession === undefined ? undefined : (
                <SideChat key={`${key} ${id}`} draft={sideDraft(id)}
                  main={tabSession} computer={session?.computer} chats={sideChats} ask={sideAsks[`${key} ${id}`]} navigate={navigate}
                  {...(tab.chat !== undefined ? { chat: tab.chat } : {})}
                  {...(besideAgent !== undefined && besideAgent.sideChats !== true ? { off: S.sideChatOff(besideAgent.name) } : {})}
                  onAsk={(question, about) => askBeside(id, question, about)}
                  onEdit={() => tellSide(id, undefined)}
                  onOpen={(chat) => { tellSide(id, undefined); setModel((m) => (chat !== undefined && m.tabs.some((t) => t.chat === chat) ? T.openChat(m, chat) : T.setChat(m, id, chat))); }}
                />
              ),
            };
          }
          const base = tabKind === "agent" ? titleOfSession(agentSession) : (S.views[tabKind] ?? tabKind);
          const empty = <PanelEmpty id={tabKind} title={S.views[tabKind] ?? tabKind} onFindPlugin={(k) => navigate({ route: "plugins", params: { spot: "panel", key: k } })} />;
          const browser = tabKind === "browser";
          const terminal = tabKind === "terminal";
          return {
            id,
            title: (browser ? undefined : tabTitles.titleOf(id)) ?? nameOf(mine[0]!, base),
            ...(browser ? { covers: mine.map((t) => t.id), onlyFront: true } : {}),
            content: (header: HTMLElement | null, usedLast: boolean) => tabKind === "outputs" ? (
              <Spot key={tabSession} name="main" spotKey="library" props={{ route: "library", session: tabSession, navigate }} fallback={empty} />
            ) : tabKind === "tasks" ? (
              <TasksView
                {...(inTasks !== undefined && inTasks.of === tabSession ? { open: inTasks, ...(inTasks.stop !== undefined && sessions?.some((x) => x.id === inTasks.session && turnRunning(x.status)) ? { onStop: inTasks.stop } : {}) } : {})} onBack={() => setInTasks(undefined)}
                navigate={(to) => (to.route === "agent" && to.params.session !== undefined ? setInTasks({ of: tabSession!, session: to.params.session, title: titleOfSession(sessions?.find((x) => x.id === to.params.session)) }) : navigate(to))}
              >
                <Spot name="panel" spotKey="tasks" props={{ ...panelProps(tabKind), setTitle: tabTitles.setterFor(id), onTranscript: (of: string, title: string, stop?: () => void) => setInTasks({ of: tabSession!, session: of, title, ...(stop !== undefined ? { stop } : {}) }), tools: usedLast && taskShown === undefined ? tools : null, ...(taskAsk !== undefined && taskAsk.of === tabSession ? { openTask: { id: taskAsk.id, n: taskAsk.n } } : {}), ...(filled.has("browser") ? { onOpenAddress: openAddress } : {}) }} fallback={empty} />
              </TasksView>
            ) : (
              <Spot name="panel" spotKey={tabKind} props={{ ...panelProps(tabKind), ...panelLinks(tabKind), ...(tabKind === "screen" ? screenLinks() : {}), header, usedLast, ...(browser ? { pages: pages.hostFor(usedLast), ...(kind === "coding" && tabSession !== undefined ? { onPointed: (part: unknown) => handOver(tabSession, part) } : {}) } : { setTitle: tabTitles.setterFor(id) }), ...(terminal ? { single: { control: termControl(closeKey(id)) }, ...((of) => (of === undefined ? {} : { agentTab: { id: of.id, title: of.title, ...(of.away === true ? { away: session!.computer } : {}) }, ...(typeAsk?.terminal === of.id ? { typeAsk: typeAsk.n } : {}) }))(session?.terminals?.find((x) => x.id === mine[0]!.terminal)) } : {}) }} fallback={empty} />
            ),
          };
        })
        .filter((v) => belongsIn(v, kind))
    : [];

  // A personal terminal cannot be rejoined. Hiding its panel must not unmount the view and open
  // a different shell on return. Never start a terminal just because a hidden tab was restored.
  const mountedTerms = useRef(new Set<string>());
  const personal = model.tabs.filter((t) => t.kind === "terminal" && t.terminal === undefined);
  const keptTerminals = !model.shown && kind === "coding" ? views.filter((v) =>
    mountedTerms.current.has(`${key} ${v.id}`) && personal.some((t) => t.id === v.id)) : [];
  useLayoutEffect(() => {
    mountedTerms.current = new Set((model.shown ? personal : keptTerminals).map((t) => `${key} ${t.id}`));
  });
  // Pages the session's browser holds (a bot opened one) join the row whatever the panel is doing: while no browser page is in front, a hidden view watches.
  const watchesPages = kind !== undefined && settled && filled.has("browser") && !(model.shown && T.frontTab(model)?.kind === "browser");

  /** "Close anyway" is the person's word that the changes may go: each part lets its copy of them go first (it holds nothing then), or a second is up. */
  const letGo = (vids: string[], done: () => void) => {
    const kept = vids.filter((v) => guard.holds(elOfView(v), true));
    if (kept.length === 0) return done();
    setClosing(kept);
    const until = Date.now() + 1_000;
    const look = () => { if (kept.some((v) => guard.holds(elOfView(v))) && Date.now() < until) return void setTimeout(look, 30); setClosing([]); done(); };
    setTimeout(look, 30);
  };
  // All ways out use the same handles. Only a live refusal keeps a view,
  // and only once for that tab in that session.
  const closeView = (tab: T.PanelTab): boolean | Promise<boolean> => {
    const at = closeKey(tab.id);
    const remove = () => {
      if (tab.page !== undefined) pages.dismiss(tab.page);
      termControls.current.delete(at);
      if (refusals[at]) setRefusals(({ [at]: _old, ...left }) => left);
      setModel(m => T.closeTab(m, tab.id));
      return true;
    };
    const refused = (e: unknown) => {
      if (refusals[at]) return remove();
      setRefusals(all => ({ ...all, [at]: errorWords(e) || S.closeFailed }));
      return false;
    };
    try {
      const closing = tab.kind === "browser" && tab.page !== undefined ? pages.closePage(tab.page)
        : tab.kind === "terminal" ? termControls.current.get(at)?.current?.close() : undefined;
      return closing ? closing.then(remove, refused) : remove();
    } catch (e) { return refused(e); }
  };
  const activeKey = useRef(key);
  activeKey.current = key;
  const closeSessionViews = (leave: () => void): boolean => {
    const results = model.tabs.filter(t => t.kind === "terminal" || t.kind === "browser").map(closeView);
    if (results.every(r => r === true)) { leave(); return true; }
    void Promise.all(results).then(done => { if (done.every(Boolean) && activeKey.current === key) leave(); });
    return false;
  };
  /** A tab whose frame holds unsaved work asks first. */
  const closeTabAsking = (id: string) => {
    const tab = model.tabs.find((t) => t.id === id);
    if (tab === undefined) return;
    const vid = viewOf(tab);
    const done = () => {
      if (tab.kind === "side-chat" && tabSession !== undefined) { sideDraft(id).write(""); tellSide(id, undefined); }
      if (tab.kind === "files" && tabSession !== undefined) setSelectedFiles(({ [tabSession]: _old, ...rest }) => rest);
      setNote(p => ({ n: p.n + 1, why: "press" }));
      void closeView(tab);
    };
    const el = shared(tab.kind) ? null : elOfView(vid);
    if (el !== null && guard.holds(el)) guard.request(titleOfView(vid), el, () => letGo([vid], done));
    else done();
  };
  /** What a side chat's tab says of a question on its way, or one that didn't go. */
  const tellSide = (tab: string, ask: SideAsk | undefined) => setSideAsks(({ [`${key} ${tab}`]: _was, ...rest }) => (ask === undefined ? rest : { ...rest, [`${key} ${tab}`]: ask }));
  /** The first question of a new side chat: the chat begins with it, inside the person's own press. */
  const askBeside = (tab: string, question: string, about?: string) => {
    if (core === undefined || tabSession === undefined) return;
    const quoted = about === undefined ? {} : { about };
    tellSide(tab, { ...quoted, text: question, going: true });
    core.call("session.sideChat", { id: tabSession, question: asQuestion(question, about) }).then(
      (r: { id: string; unsent?: string }) => {
        if (r.unsent === undefined) sideDraft(tab).write("");
        setModel((m) => T.setChat(m, tab, r.id));
        tellSide(tab, r.unsent === undefined ? undefined : { text: question, note: r.unsent });
      },
      (err: unknown) => tellSide(tab, { ...quoted, text: question, note: reasonOf(err) }),
    );
  };
  /** A side chat from the conversation: about an answer, with a question already (`/btw`), or empty. */
  const openBeside = (o: { about?: string; question?: string }) => {
    const next = T.openChat(model);
    setModel(() => next);
    if (o.question !== undefined) askBeside(next.front!, o.question, o.about);
    else if (o.about !== undefined) tellSide(next.front!, { about: o.about });
  };
  // A new session from an answer: the folder is the person's to choose where there is a choice.
  const branchPlaces: BranchPlace[] = session?.branch !== undefined && besideAgent?.branches === "answer" ? ["folder", "worktree"] : ["folder"];
  // Words put into the box of a session the person hasn't written in.
  const [fill, setFill] = useState<{ of: string; text: string; n: number } | undefined>(undefined);
  const fillFor = (of: string) => (fill?.of === of ? { fill: { text: fill.text, n: fill.n } } : {});
  const putInBox = (of: string, text: string) => setFill((was) => ({ of, text, n: Math.max(Date.now(), (was?.n ?? 0) + 1) }));
  const goOnFrom = (at: { of: string; seq?: number }, place: BranchPlace) => {
    setBranching({ ...at, going: place });
    core?.call("session.branch", { id: at.of, place, ...(at.seq === undefined ? {} : { seq: at.seq }) }).then(
      (r: { id: string }) => { setBranching(undefined); navigate({ route: "agent", params: { session: r.id } }); },
      (err: unknown) => setBranching({ ...at, note: reasonOf(err) }),
    );
  };
  const branchFrom = (seq?: number) => {
    if (session === undefined) return;
    const at = { of: session.id, ...(seq === undefined ? {} : { seq }) };
    if (branchPlaces.length > 1) setBranching(at);
    else goOnFrom(at, "folder");
  };
  // Another version of a chat stands where this one stood: in its tab, with its column beside it.
  const showVersion = (id: string) => {
    if (session === undefined) return;
    const from = session.id;
    const [was, now] = [tabKey({ route: "agent", params: { session: from } }), tabKey({ route: "agent", params: { session: id } })];
    if (pinned === undefined) setTabs((t) => (t.includes(id) ? t.filter((x) => x !== from) : t.map((x) => (x === from ? id : x))));
    setPanels((p) => (p[was] === undefined ? p : { ...p, [now]: p[was]! }));
    navigate({ route: "agent", params: { session: id } });
  };
  /** A message of a chat written anew: the chat goes on from there. Words that didn't go stand in its box. */
  const editMessage = async ({ seq, text }: { seq: number; text: string }) => {
    if (session === undefined || core === undefined) throw new Error(S.notSent);
    const r = await (core.call as (m: string, p: unknown) => Promise<{ id: string; unsent?: string }>)("session.branch", { id: session.id, place: "folder", instead: seq, text }).catch((err: unknown) => { throw new Error(reasonOf(err)); });
    if (r.unsent !== undefined) putInBox(r.id, text);
    showVersion(r.id);
  };
  const versions = useMemo(() => (session?.chat === undefined ? [] : versionsIn(session.id, sessions ?? [])), [session?.id, session?.chat, sessions]);
  const beside = session?.kind !== "coding" || session.private === true || besideAgent === undefined ? {} : {
    ...(besideAgent.sideChats === true ? { onSideChat: openBeside } : { sideChatOff: S.sideChatOff(besideAgent.name) }),
    ...(besideAgent.branches !== undefined ? { onBranch: branchFrom, branchFrom: besideAgent.branches, ...(session.chat !== undefined && besideAgent.branches === "answer" ? { onEditMessage: editMessage } : {}), ...(versions.length > 0 ? { versions, onVersion: (id: string, at: number) => { setFound({ session: id, seq: at, ask: ++foundAsk.current, later: true }); showVersion(id); } } : {}) } : { forkOff: S.forkOff(besideAgent.name) }),
  };
  // Branching off from the session's menu: the same as from its last answer, once the session and its agent are known.
  const wishes = wish !== undefined && wish.of === session?.id ? wish : undefined;
  useEffect(() => {
    if (wishes?.what !== "branch" || besideAgent === undefined) return;
    setWish(undefined);
    if (besideAgent.branches !== undefined) branchFrom();
  }, [wishes?.n, besideAgent]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Opens or fronts a panel's tab. */
  const openPanelTab = (id: string, o: T.OpenOptions = {}) => {
    const plugin = o.person === true ? ownById.get(id)?.pluginId : undefined;
    if (plugin !== undefined) core?.call("plugin.shown", { opened: plugin }).catch(() => undefined);
    // What the person presses stands in front; what the agent asked for meanwhile, behind it.
    if (o.person === true) showAskNow.current(true);
    setModel((m) => T.openTab(m, id, o));
  };
  // What the session's agent asked to have shown beside it (`SessionView.shows`): each ask once. A closed panel stays closed, its button wearing a
  // sign until the person opens it; in an open one it stands beside the tab they look at, wearing the same sign. The focus stays where it is.
  const [shownAsks, setShownAsks] = useKept<Record<string, { n: number; tab?: string; on?: string }>>("shell.agentShows", {});
  const agentTabs = session?.kind === "coding" ? (session.terminals ?? []).map((t) => t.id) : [];
  const agentTabsKey = agentTabs.join(" ");
  useEffect(() => {
    if (session?.kind === "coding" && filled.has("terminal")) setModel((m) => T.agentTerminals(m, agentTabs));
  }, [agentTabsKey, key, session?.id, filled.has("terminal")]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The terminal the person goes to type in (a command of a reply waits for them): it takes the cursor. */
  const [typeAsk, setTypeAsk] = useState<{ terminal: string; n: number } | undefined>();
  /** Brings a terminal that holds a command to the front, the panel with it. */
  const frontTerminal = (id: string) => setModel((m) => { const all = T.agentTerminals(m, agentTabs); const tab = all.tabs.find((t) => t.terminal === id); return tab === undefined ? all : T.front(all, tab.id); });
  const askOf = (s: SessionView | undefined) => {
    const a = s?.kind === "coding" ? s.shows : undefined;
    if (a === undefined || s === undefined || (shownAsks[s.id]?.n ?? 0) >= a.n) return undefined;
    const view = a.what === "file" ? "files" : a.what === "changes" ? "diff" : a.what === "tasks" ? "tasks" : a.what === "terminal" ? "terminal" : a.what === "page" && a.url !== undefined ? "browser" : undefined;
    return a.what === "nothing" ? { ...a, view: undefined } : view !== undefined && filled.has(view) ? { ...a, view } : undefined;
  };
  const agentAsk = askOf(session);
  /** The ask that came while the panel was closed: opening the panel is to see it. */
  const askedShut = useRef<number | undefined>(undefined);
  if (agentAsk !== undefined && !model.shown) askedShut.current = agentAsk.n;
  /** Shows it now, by the one rule for all of them (`agentShows`). The tab it made, if it made one, is the one it may take back. `person`: they are
   *  bringing a tab of their own to the front. */
  const showAsk = (person = false) => {
    if (agentAsk === undefined || session === undefined) return;
    const { tab: was, on } = shownAsks[session.id] ?? {};
    const { view, path, url, n } = agentAsk;
    if (view === undefined) {
      setShownAsks((all) => ({ ...all, [session.id]: { n } }));
      const page = model.tabs.find((t) => t.id === was)?.page;
      if (page !== undefined) void pages.closePage(page)?.catch(() => undefined);
      if (was !== undefined && model.tabs.some((t) => t.id === was)) { const left = T.closeTab(model, was); setModel(() => (left.tabs.length === 0 ? T.setShown(left, false) : left)); }
      else if (on !== undefined) setModel((m) => T.takenBack(m, on));
      return;
    }
    // A terminal closed meanwhile has nothing to show.
    if (view === "terminal" && (agentAsk.tab === undefined || !agentTabs.includes(agentAsk.tab))) { setShownAsks((all) => ({ ...all, [session.id]: { n } })); return; }
    const page = view !== "browser" ? undefined : Object.keys(pages.info).find((id) => pages.info[id]!.url === url && model.tabs.some((t) => t.page === id));
    const what: T.AgentShow = {
      kind: view, ...(page === undefined ? {} : { page }), ...(view === "browser" && url !== undefined ? { address: url } : {}),
      ...(view === "terminal" && agentAsk.tab !== undefined ? { terminal: agentAsk.tab } : {}), ...((view === "files" || view === "diff") && path !== undefined ? { content: path } : {}),
    };
    const next = T.agentShows(model, what, !person && (model.front === null || askedShut.current === n));
    // (A terminal goes with its command, not with an ask.)
    setShownAsks((all) => ({ ...all, [session.id]: { n, ...(view !== "terminal" && (next.made || next.tab === was) ? { tab: next.tab } : { on: next.tab }) } }));
    setModel(() => next.tabs);
  };
  showAskNow.current = showAsk;
  useEffect(() => {
    if (agentAsk === undefined || (!model.shown && agentAsk.view !== undefined)) return;
    const busy = () => (document.activeElement?.closest(".cl-panel") ?? null) !== null;
    // (What comes beside the tab they work in changes nothing there. What takes a tab back, or the place of the options page, waits until they leave.)
    if (!busy() || (agentAsk.view !== undefined && model.front !== null)) { showAskNow.current(); return; }
    const left = () => setTimeout(() => { if (!busy()) showAskNow.current(); }, 0);
    document.addEventListener("focusout", left);
    return () => document.removeEventListener("focusout", left);
  }, [agentAsk?.n, session?.id, model.shown, agentAsk?.view]); // eslint-disable-line react-hooks/exhaustive-deps
  // What an agent wanted shown in a tab, once the person has that tab in front.
  const inFront = model.shown ? T.frontTab(model) : undefined;
  const toShow = inFront?.news === true ? undefined : inFront?.wants;
  useEffect(() => {
    if (toShow === undefined || inFront === undefined || session === undefined) return;
    if (inFront.kind === "files") showFile(session.id, toShow);
    if (inFront.kind === "diff") setChangesAsk((a) => ({ session: session.id, files: [toShow], file: toShow, n: (a?.n ?? 0) + 1 }));
    setModel((m) => T.taken(m, inFront.id));
  }, [toShow, inFront?.id, session?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The engine is told which plugins' panels the window shows: while MOSS starts, those still waiting come up first, the open panels' before the
  // ones in the list of panels once the person has opened it.
  const [listSeen, setListSeen] = useState(false);
  const listShows = Boolean(kind) && model.shown && model.front === null;
  const openPlugins = kind && model.shown ? [...new Set(T.kindsOpen(model).flatMap((k) => ownById.get(k)?.pluginId ?? []))].join(" ") : "";
  const listedPlugins = listSeen || listShows ? [...new Set(own.map((o) => o.pluginId))].join(" ") : "";
  useEffect(() => { if (listShows) setListSeen(true); }, [listShows]);
  useEffect(() => {
    if (core === undefined || (openPlugins === "" && listedPlugins === "")) return;
    const ids = (s: string) => (s === "" ? [] : s.split(" "));
    core.call("plugin.shown", { open: ids(openPlugins), listed: ids(listedPlugins) }).catch(() => undefined);
  }, [core, openPlugins, listedPlugins]);
  const openChanges = (files: readonly string[], file?: string, made?: readonly { call: string; path: string }[]) => {
    if (session === undefined) return;
    setChangesAsk((a) => ({ session: session.id, files: [...files], ...(file !== undefined ? { file } : {}), ...(made !== undefined ? { made } : {}), n: (a?.n ?? 0) + 1 }));
    openPanelTab("diff", { person: true });
  };
  const openTask = (id: string) => {
    if (tabSession === undefined) return;
    setInTasks(undefined);
    setTaskAsk((a) => ({ of: tabSession, id, n: (a?.n ?? 0) + 1 }));
    openPanelTab("tasks", { person: true });
  };
  const hidePanel = (after?: () => void) => {
    const heldTab = model.tabs.find((t) => !shared(t.kind) && guard.holds(elOfView(viewOf(t))));
    const done = () => { setModel((m) => T.setShown(m, false)); after?.(); };
    if (heldTab === undefined) done();
    else guard.request(titleOfView(viewOf(heldTab)), elOfView(viewOf(heldTab)), done);
  };
  /** Sets the session column (it is not a tab). */
  const setColumnAsking = (on: boolean) => {
    // At the container's narrow width the panel and overview cannot stand together. Keep the tabs, but give the requested column room.
    const width = model.shown ? document.querySelector(".cl-window__main")?.getBoundingClientRect().width : undefined;
    if (width && width <= NARROW_WINDOW && (on || column)) return hidePanel(() => setColumn(true));
    if (!on && column && guard.holds(elOfView("session"))) guard.request(titleOfView("session"), elOfView("session"), () => setColumn(false));
    else setColumn(on);
  };

  /** An address in the session's browser: the tab already on that server comes forward, else a new one opens it. */
  const openAddress = (url: string) => {
    const at = originOf(url);
    const page = at === undefined ? undefined : Object.keys(pages.info).find((id) => originOf(pages.info[id]!.url) === at);
    setModel((m) => (page !== undefined && m.tabs.some((t) => t.page === page) ? T.openTab(m, "browser", { page }) : T.openTab(m, "browser", { fresh: true, address: url })));
  };

  const side: ReactNode = kind && column
    ? <div data-side-panel="" style={{ display: "contents" }}><Spot name="panel" spotKey="session" props={{ app: "session", session: tabSession, sessionKind: kind, navigate, onOpenAgent: (id: string) => navigate({ route: "agent", params: { session: id } }), ...(filled.has("diff") || filled.has("tasks") ? { onOpenPanel: (id: string) => openPanelTab(id, { person: true }) } : {}), ...(filled.has("browser") ? { onOpenAddress: openAddress } : {}), onShowMessage: (seq: number) => setFound({ session: tabSession!, seq, ask: ++foundAsk.current }) }} /></div>
    : undefined;

  // What a panel holds now, as the session's own row says it.
  const madeCount = useMadeCount(core, kind && madeHere && model.shown && T.frontTab(model) === undefined ? tabSession : undefined);
  const noteOf = (id: string) => {
    const added = session?.added ?? 0, removed = session?.removed ?? 0;
    const on = Math.max(session?.waiting?.tasks ?? 0, (session?.subagents ?? []).filter((a) => a.state === "running").length); // (An agent in the background is one of its tasks too.)
    if (id === "diff" && added + removed > 0) return { note: <>{added > 0 && <span className="cl-panel-options__added">+{added.toLocaleString(windowLanguage())}</span>}{removed > 0 && <span className="cl-panel-options__removed">−{removed.toLocaleString(windowLanguage())}</span>}</> };
    if (id === "outputs" && madeCount !== undefined) return { note: madeCount };
    return id === "tasks" && on > 0 ? { note: S.tasksOn(on) } : {};
  };
  // What the options page lists: every panel this session can open, the stock ones and each plugin's, with their pictures.
  const stockOptions: PanelOption[] = kind ? VIEWS_BY_KIND[kind].filter((id) => id !== "session" && filled.has(id)).map((id) => { const Icon = VIEW_ICONS[id]; return { id, title: S.views[id] ?? id, icon: <Icon />, ...noteOf(id), ...(writtenKey(id) !== undefined ? { keys: writtenKey(id)! } : {}) }; }) : [];
  const options: PanelOption[] = [...stockOptions, ...own.map((o) => ({ id: o.id, title: o.title, icon: <OwnGlyph icon={o.icon} />, ...(o.later === true ? { later: true } : {}) }))];
  const lookOf = (tab: T.PanelTab) => {
    if (tab.kind === "result") return { title: tab.id.replace(/^r\.\d+\./, ""), icon: <MossIcon name="file" size={16} /> };
    const o = options.find((x) => x.id === tab.kind) ?? (tab.kind === "agent" ? { title: S.views.agent!, icon: null } : undefined);
    const info = tab.page !== undefined ? pages.info[tab.page] : undefined;
    // The name: the page's title, else what the part says it shows, else the panel's own. The picture: the type's; a browser page's site icon once it has one.
    const said = shared(tab.kind) ? undefined : tab.chat !== undefined ? sideChats.find((c) => c.id === tab.chat)?.title?.trim() || undefined : tabTitles.titleOf(viewOf(tab));
    const typeIcon = o?.icon ?? <IconGlobe />;
    return {
      typeTitle: o?.title,
      title: info?.title ?? said ?? (tab.address !== undefined ? addressName(tab.address) : nameOf(tab, o?.title ?? tab.kind)),
      icon: tab.kind === "browser" ? <SiteIcon icon={info?.icon} fallback={typeIcon} /> : typeIcon,
      ...(info?.loading ? { mark: <span className="cl-panel-tabs__loading" aria-hidden="true" /> } : tab.news === true ? { mark: <span className="cl-panel-tabs__news" role="img" aria-label={S.tabNews} title={S.tabNews} /> } : {}),
    };
  };
  const pressShortcut = (id: PanelViewId) => {
    setNote((p) => ({ n: p.n + 1, press: { id, to: "open" } }));
    openPanelTab(id, { person: true });
  };
  // The row: no shortcuts of its own (the bar draws them only while the panel is closed); + lists the same types the options page does.
  const openFromPicker = (id: string) => { setNote((p) => ({ n: p.n + 1, press: { id, to: "open" } })); openPanelTab(id, { fresh: true, person: true }); };
  // A panel's keys open it, or bring it to the front; pressed again they put the panel away.
  panelKey.current = (id) => {
    if (dialog !== undefined || searching !== undefined || !options.some((o) => o.id === id)) return false;
    if (model.shown && T.frontTab(model)?.kind === id) hidePanel();
    else openPanelTab(id, { person: true });
    return true;
  };
  // The panel fills the area right of the sidebar: kept per session tab with the tab's other panel state, ended by hiding the panel.
  const panelFull = Boolean(kind) && model.shown && model.full === true && !cardSplits;
  // What the tab in front shows live: a page of the browser, or a screen; its sign floats it, or ends that.
  const front = T.frontTab(model);
  const livePage = front?.kind === "browser" && front.page !== undefined && (pages.info[front.page]?.url ?? "") !== "" ? front.page : undefined;
  const shownScreen = front?.kind === "screen" && tabSession !== undefined ? screens[tabSession] ?? (floatingOf?.kind === "screen" ? floatingOf : undefined) : undefined;
  const canFloat: PanelFloat | undefined = livePage !== undefined ? { kind: "page", tab: livePage } : shownScreen !== undefined ? { kind: "screen", computer: shownScreen.computer, display: shownScreen.display } : undefined;
  const floatsNow = canFloat !== undefined && floatingOf !== undefined && (canFloat.kind === "page" ? floatingOf.kind === "page" && floatingOf.tab === canFloat.tab : floatingOf.kind === "screen" && floatingOf.computer === canFloat.computer);
  const cannot = props.floating?.cannot;
  const float = {
    on: floatsNow,
    ...(canFloat === undefined || cannot !== undefined || props.onWindow === undefined || tabSession === undefined ? {} : { onPress: () => props.onWindow?.(floatsNow ? { op: "unfloat" } : { op: "float", session: tabSession, of: canFloat }) }),
    ...(cannot !== undefined ? { why: cannot } : {}),
    ...(props.floating?.problem !== undefined ? { problem: props.floating.problem } : {}),
  };
  // The one sign for the whole panel stands in the bar while it is closed and in the panel's row while it is open, at one place in the
  // window. Pressed by keyboard the focus goes over to it, so the next press takes the panel back.
  const refocus = useRef(false);
  const pressPanel = () => {
    refocus.current = document.activeElement?.closest("[data-panel-button]") != null;
    setNote((p) => ({ n: p.n + 1, press: { id: "panel", to: model.shown ? "closed" : "open" }, ...(model.shown ? { why: "press" as const } : {}) }));
    if (model.shown) hidePanel();
    else setModel((m) => T.setShown(m, true));
  };
  useEffect(() => {
    if (refocus.current) document.querySelector<HTMLElement>(".cl-window [data-panel-button]")?.focus();
    refocus.current = false;
  }, [model.shown]);
  const row = <PanelTabRow model={model} float={float} look={lookOf} types={firstOf(options)} onList={() => setListSeen(true)} onPick={openFromPicker} onFront={(id) => setModel((m) => T.front(m, id))} onClose={closeTabAsking} onNew={() => setModel(T.showOptions)} onClosePicker={() => setModel(T.closeOptions)} onReorder={(id, to) => setModel((m) => T.reorder(m, id, to))}
    {...(model.shown && T.frontTab(model)?.kind === "tasks" ? { onTools: setTools } : {})} full={panelFull} fullBlocked={conversationCard} onFull={() => setModel((m) => T.setFull(m))} onHide={pressPanel} />;
  const optionsPage = <PanelOptions options={options} onOpen={openFromPicker} {...(kind && VIEWS_BY_KIND[kind].includes("session") && filled.has("session") ? { column: { open: column, onToggle: () => setColumnAsking(!column) } } : {})} />;

  const toggles = small ? (
    <>
      {/* The message box's own, which isn't drawn here: the same press, as long as the box would have it. */}
      {boxStop !== undefined && (
        <button type="button" className="cl-small__stop" onClick={boxStop.run}><span className="cl-small__square" aria-hidden="true" /><span className="cl-small__word">{S.stopNow}</span></button>
      )}
      <button type="button" className="cl-small__large" aria-label={S.makeLarge} title={S.makeLarge} onClick={() => props.onWindow?.({ op: "enlarge" })}><IconExpand /></button>
    </>
  ) : kind ? (
    <PanelToggles
      kind={kind}
      shortcuts={[...filled] as PanelViewId[]}
      shown={model.shown}
      onShortcut={pressShortcut}
      loading={!(settled && answers.every(Boolean))}
      roomKey={key}
      quiet={session?.chat !== undefined}
      {...(VIEWS_BY_KIND[kind].includes("session") && filled.has("session") ? { column: { open: column, onToggle: () => setColumnAsking(!column) } } : {})}
      onPanel={pressPanel}
      news={!model.shown && agentAsk?.view !== undefined}
    />
  ) : undefined;

  const editProject = () => navigate({ route: "projects", params: { edit: session!.project!.id } });
  const statusEntries = useSpotEntries("status").entries;
  const failure = closeFailure || panelFailure || sidebarFailure;
  const line = failure && <div role="status" className="cl-window-failure">{failure}</div>;
  const status = statusEntries.length > 0 ? <Spot name="status" /> : undefined;

  // The name the person gave their account, for the greeting of a new chat.
  const [personName, setPersonName] = useState<string | undefined>();
  const greets = shown?.route === "new";
  useEffect(() => {
    if (!greets) return;
    let live = true;
    void core?.call("account.status", {}).then((a) => { if (live) setPersonName(a?.user?.name?.trim() || undefined); }, () => undefined);
    return () => { live = false; };
  }, [core, greets]);
  const projects = sessions?.flatMap((s) => !s.archived && s.project?.id === s.id ? [s.project] : []) ?? [];
  const ownNew = <NewSession key="new" projects={projects} initialChoice={props.firstChoice} onStarted={(id) => { props.clearFirstChoice?.(); navigate({ route: "agent", params: { session: id } }); }} />;
  const ownPage = <>{ownNew}<div className="cl-waiting-place" ref={setBelow} /></>;
  const mainOf = (shown: ShellRoute | undefined, kept = false) => !shown ? (
    <NothingHere key="loading" title={S.loading} />
  ) : shown.route === "start" ? (
    // A plugin's entry keyed `start` is the start page, given the route's params (the session a tab's corner asks it to
    // bring into view); with none, the shell's own new-session page.
    // If that entry stops (it throws, at once or later; its frame is gone), the shell's own page takes its place with a
    // plain line saying so: the person can always start a session.
    <Spot
      key="start"
      name="main"
      spotKey="start"
      props={{ route: "start", params: shown.params, navigate, ...underBar, ...(props.firstChoice ? { firstChoice: props.firstChoice, clearFirstChoice: props.clearFirstChoice } : {}) }}
      fallback={ownNew}
      stopped={(
        <div className="cl-start-stopped" data-start-stopped="">
          <p className="cl-start-stopped__note" role="status">{S.startStopped}</p>
          {ownNew}
        </div>
      )}
    />
  ) : shown.route === "new" ? (
    // Where a session is started: a plugin's entry keyed `new`, or the shell's own page when none fills it or its entry stops.
    <>
    <Spot
      key="new" name="main" spotKey="new"
      props={{ route: "new", params: shown.params, navigate, ...(kept ? {} : { belowRef: setBelow }), ...(personName !== undefined ? { personName } : {}), ...underBar, ...(props.firstChoice ? { firstChoice: props.firstChoice, clearFirstChoice: props.clearFirstChoice } : {}) }}
      fallback={ownPage} stopped={ownPage}
    />
    {!kept && below !== null && createPortal(<Waiting sessions={waiting} open={openedRequest} onOpen={openRequest} onSession={(id) => navigate({ route: "agent", params: { session: id } })} />, below)}
    {!kept && below !== null && onSide === "chat" && hasLibrary && core !== undefined && createPortal(
      <RecentFiles ask={core.call as (m: string, p: unknown) => Promise<unknown>} onFile={(item) => navigate({ route: "library", params: { item, title: S.library } })} onAll={() => navigate({ route: "library", params: { title: S.library } })} />, below)}
    </>
  ) : (
    <Spot key="page" name="main" spotKey={shown.route} props={{ route: shown.route, params: shown.params, navigate, ...underBar, ...(shown.route === "agent" && kind ? { ...(found !== undefined && found.session === shown.params.session ? { found: { seq: found.seq, ask: found.ask, ...(found.later ? { later: true as const } : {}) } } : {}), actions: actionsNow, onActions: setComposerActions, onStop: takeStop, onOpenPanel: (id: string) => openPanelTab(id, { person: true }), terminalPanel: filled.has("terminal"), tasksPanel: filled.has("tasks"), ...(kind === "coding" && filled.has("tasks") ? { onOpenTask: openTask, ...(model.shown && T.frontTab(model)?.kind === "tasks" ? { tasksShown: true } : {}) } : {}), ...(wishes?.what === "level" ? { openLevel: wishes.n } : {}), ...beside, ...(shown.params.session !== undefined ? fillFor(shown.params.session) : {}), ...(kind === "coding" && filled.has("files") ? { onOpenOutput: (seq: number, name: string) => setModel((m) => T.openOutput(m, seq, name)) } : {}), ...(kind === "coding" && filled.has("diff") && session?.root !== undefined ? { onOpenChanges: openChanges } : {}), ...(kind === "coding" && filled.has("terminal") ? { terminals: agentTabs, onOpenTerminal: (id: string, type?: true) => { showAskNow.current(); frontTerminal(id); if (type) setTypeAsk({ terminal: id, n: Date.now() }); } } : {}) } : {}) }} fallback={<NothingHere title={S.nothingHere} />} />
  );
  // Each in a box of its own, so that a page left for a look keeps all it holds.
  const main = [...looks.filter((l) => l.place !== place), undefined].map((l) => (
    <div key={l?.place ?? place} className="cl-window__page-box" hidden={l !== undefined}>{mainOf(l === undefined ? shown : l.route, l !== undefined)}</div>
  ));

  const tokens = useTokens();
  const shape = shapeOf(undefined);
  // The sidebar is the app's own and the same on every tab: one fold the user's toggle sets, kept for the window's life.
  // A session window starts with the sidebar hidden: it shows one session (the list is the main window's; shown, a row there goes to it).
  const [collapsedBy, setCollapsedBy] = useKept<Record<string, boolean>>("shell.sidebar", () => (props.start?.sidebarHidden === true || props.session !== undefined ? ({ "*": true } as Record<string, boolean>) : ({} as Record<string, boolean>)));
  const sidebarCollapsed = collapsedBy["*"] ?? false;
  // The sidebar's drawn width (Window measures it): a tab starts at its right edge.
  const [sidebarWidth, setSidebarWidth] = useState<number | undefined>();
  // The window's own controls' reach, from the frame's variables (macOS: the traffic lights, 80 px; Windows and Linux draw theirs at the other end: 0).
  const px = (v: unknown, or: number) => { const n = Number.parseFloat(String(v ?? "")); return Number.isFinite(n) && n >= 0 ? Math.round(n) : or; };
  const safeArea = { left: px(tokens["frame.window.controls"], 80), top: px(tokens["frame.inset.top"], 44) };
  const setCollapsed = (v: boolean) => setCollapsedBy((c) => ({ ...c, "*": v }));
  // What a hidden sidebar still has to say: the sidebar counts its own (a session that needs an answer besides the one shown, the link
  // being down); a card waiting in a session this window does not show is the same news.
  const [sidebarCount, setSidebarCount] = useState(0);
  const sidebarNotice = sidebarCount > 0 || cards.some((c) => c.session !== undefined && !showing.has(c.session) && !sessions?.some((x) => x.id === c.session && x.sideOf !== undefined));

  // Where the window is, said to the core for the plugin frames that read it (`shell.state`): data only, whenever it changes.
  const appEntries = useSpotEntries("sidebar.app").entries;
  const stateOut: ShellState = {
    tab: { kind: !shown ? "other" : shown.route === "agent" ? "agent" : shown.route === "settings" || shown.route === "plugins" || shown.route === "archive" ? shown.route : shown.route === "start" || shown.route === "new" ? "other" : "app", ...(shown?.params.session !== undefined ? { id: shown.params.session } : shown !== undefined && !["agent", "settings", "plugins", "archive"].includes(shown.route) ? { id: shown.route } : {}) },
    ...(dialog ? { dialog: "settings" as const } : {}),
    sidebar: { collapsed: sidebarCollapsed, side: "code", ...(sidebarWidth !== undefined ? { width: sidebarWidth } : {}) },
    panels: { open, available: kind ? [...VIEWS_BY_KIND[kind].filter((id) => filled.has(id)), ...own.map((o) => o.id)] : [], ...(kind && own.length > 0 ? { titles: Object.fromEntries(own.map((o) => [o.id, o.title])) } : {}) },
    safeArea,
  };
  const appsOut: ShellApp[] = appEntries.flatMap((e) => (typeof e.fields?.opens === "string" && fieldText(e.fields?.title) !== undefined ? [{ id: e.fields.opens, title: fieldText(e.fields.title)!, ...(typeof e.fields?.icon === "string" ? { icon: e.fields.icon } : {}) }] : []));
  // The account row's data, as the stock sidebar reads it: who is signed in and which computer this is. Said only when a plugin's frame may read it.
  const person = useMemo(() => personColour(design), [design]);
  const [account, setAccount] = useState<{ name: string; detail?: string } | undefined>();
  useEffect(() => {
    if (props.report === undefined) return;
    let live = true;
    void Promise.all([core?.call("account.status", {}).catch(() => undefined), api.computers?.list?.().catch(() => [])]).then(([a, computers]) => {
      if (!live) return;
      const here = computers?.find((c: { link?: string; name: string }) => c.link === "self");
      const name = a?.user?.name ?? a?.user?.email ?? here?.name ?? "";
      setAccount({ name, ...(here && name !== here.name ? { detail: here.name } : {}) });
    });
    return () => { live = false; };
  }, [api, core, props.report === undefined]);
  const reportKey = JSON.stringify([stateOut, appsOut, account, note.n, model.tabs.length, model.shown, openTabs.length]);
  const report = props.report;
  const dimmed = useDimmed();
  useEffect(() => {
    report?.({ state: stateOut, apps: appsOut, dimmed, ...(account ? { account } : {}), tabs: { panel: kind && model.shown ? model.tabs.length : 0, sessions: pinned !== undefined ? 0 : openTabs.length }, trail: { n: note.n, ...(kind ? { kind } : {}), ...(note.why ? { why: note.why } : {}), ...(note.press ? { press: note.press } : {}) } });
  }, [report, reportKey, dimmed]);

  const here = environments.find((c) => c.link === "self")?.name;
  const walkable = { ...(goBack !== undefined ? { back: goBack } : {}), ...(goForward !== undefined ? { forward: goForward } : {}) };
  // What the window can do now, the most useful first: the search window lists it, and the composer's menu names it.
  const hasProjects = useSpotEntries("main", "projects").entries.length > 0, hasRoutines = useSpotEntries("main", "routines").entries.length > 0, hasNew = useSpotEntries("main", "new").entries.length > 0;
  const page = (id: string, title: string): WindowAction => ({ id, name: id, title, about: S.openPage(title), icon: id === "archive" ? <IconArchive /> : <IconApp />, run: () => navigate({ route: id, params: { title } }) });
  const appPages = appsOut.filter((a) => a.id !== "projects" && a.id !== "routines" && a.id !== "library");
  const actions: WindowAction[] = [
    { id: "new-session", name: "new", title: onSide === "chat" ? S.untitledChat : S.newSession, about: S.newSessionAbout, words: ["start", "agent"], keys: onMac() ? "\u2318T" : "Ctrl+T", icon: <IconNewSession />, run: () => navigate(newRoute(onSide)) },
    ...["terminal", "diff", "browser", "files", "outputs", "tasks"].flatMap((id): WindowAction[] => {
      const o = stockOptions.find((x) => x.id === id);
      return o === undefined ? [] : [{ id: `panel-${id}`, name: id, title: S.openPanel(o.title), about: S.openPanelAbout(o.title), words: ["panel", "show"], icon: o.icon, ...(o.keys !== undefined ? { keys: o.keys } : {}), run: () => openPanelTab(id, { person: true }) }];
    }),
    { id: "find-session", name: "resume", title: S.findSession, about: S.findSessionAbout, keys: writtenWindowKey("search"), run: () => { if (!asksOverAll) setSearching({ kind: "session" }); } },
    ...(findOutside === undefined ? [] : [{ id: "find-outside", name: "find-outside", title: S.findOutside, about: S.findOutsideAbout, words: ["import", "started outside"], icon: <IconFindSession />, run: () => findOutside.run() }]),
    { id: "sidebar", name: "sidebar", title: sidebarCollapsed ? S.showSidebar : S.hideSidebar, about: sidebarCollapsed ? S.showSidebarAbout : S.hideSidebarAbout, words: ["list"], icon: <IconSidebar />, run: () => setCollapsed(!sidebarCollapsed) },
    ...(props.onWindow !== undefined && pinned === undefined && shownId !== undefined ? [{ id: "own-window", name: "window", title: S.openInWindow, about: S.openInWindowAbout, icon: <IconApp />, run: () => props.onWindow?.({ op: "open", session: shownId }) }] : []),
    { id: "settings", name: "settings", title: S.settings, about: S.settingsAbout, words: ["preferences", "options"], keys: onMac() ? "\u2318," : "Ctrl+,", icon: <IconGear />, run: () => navigate({ route: "settings", params: {} }) },
    { id: "plugins", name: "plugins", title: S.plugins, about: S.pluginsAbout, words: ["add", "install"], icon: <IconPlugin />, run: () => navigate({ route: "plugins", params: {} }) },
    ...(hasProjects ? [page("projects", S.projects)] : []), ...(hasRoutines ? [page("routines", S.routines)] : []), ...(hasLibrary ? [page("library", S.library)] : []),
    ...appPages.map((a) => page(a.id, a.title)),
    ...settingActions.filter((a) => a.setting !== true),
  ];
  actionsAre.current = actions;
  const FIRST = ["new-session", "panel-terminal", "panel-diff", "look", "settings", "sidebar"];
  const placeOf = (a: WindowAction) => { const i = FIRST.indexOf(a.id); return i < 0 ? FIRST.length : i; };
  const searched = () => [...actions.filter((a) => a.id !== "find-session"), ...(composerActions ?? []), ...settingActions.filter((a) => a.setting === true)].sort((a, b) => placeOf(a) - placeOf(b));

  // An act a plugin asked for: once per request. Main checked it (the capability, the user's press); this only does it.
  // A target that names a bot, or the bots' side, has no place in this window and is ignored.
  const handled = useRef(props.act?.n ?? 0);
  const latest = useRef({ navigate, model, column, setColumn: setColumnAsking, setModel, closeTab: closeTabAsking, setCollapsed, sidebarCollapsed, sessions, kind, ownIds: own.map((o) => o.id) });
  latest.current = { navigate, model, column, setColumn: setColumnAsking, setModel, closeTab: closeTabAsking, setCollapsed, sidebarCollapsed, sessions, kind, ownIds: own.map((o) => o.id) };
  const act = props.act;
  useEffect(() => {
    if (act === undefined || act.n === handled.current) return;
    handled.current = act.n;
    const l = latest.current;
    const a = act.act;
    if (a.kind === "sidebar") l.setCollapsed(a.collapsed ?? !l.sidebarCollapsed);
    else if (a.kind === "panel") {
      if (!l.kind || !(VIEWS_BY_KIND[l.kind].includes(a.view as PanelViewId) || l.ownIds.includes(a.view))) return;
      // `openPanel` opens or fronts the matching tab; `closePanel` closes the front tab of that kind; `togglePanel` does the one or the other.
      const column = a.view === "session";
      const has = column ? l.column : T.tabsOfKind(l.model, a.view).length > 0;
      if (a.to === "open" && a.documentId && T.DOCUMENT_KINDS.includes(a.view)) {
        l.setModel((m) => T.openTab(m, a.view, { fresh: true, documentId: a.documentId }));
        return;
      }
      const change = a.to === "open" ? !has || (!column && !T.kindInFront(l.model, a.view)) : a.to === "closed" ? has : true;
      if (a.to === "open" ? !has : a.to === "closed" ? has : true) setNote((p) => ({ n: p.n + 1, why: "plugin" }));
      if (!change) return;
      if (column) l.setColumn(a.to === "open" ? true : a.to === "closed" ? false : !l.column);
      else if (a.to === "closed" || (a.to !== "open" && has)) {
        const tab = T.tabToClose(l.model, a.view);
        if (tab !== undefined) l.closeTab(tab.id);
      } else l.setModel((m) => T.openTab(m, a.view));
    } else if (a.kind === "settings") l.navigate({ route: "settings", params: a.section !== undefined ? { section: a.section } : {} });
    else if (a.kind === "go") {
      const t = a.target;
      if ("session" in t) l.navigate({ route: "agent", params: { session: t.session } });
      else if ("app" in t) l.navigate({ route: t.app, params: {} });
      else if ("page" in t) l.navigate({ route: t.page, params: {} });
      else if ("side" in t && t.side === "code") {
        const code = newestCoding(l.sessions ?? []);
        l.navigate(code ? { route: "agent", params: { session: code.id } } : { route: "start", params: {} });
      }
    }
  }, [act]);
  const askedDone = useRef(0);
  const asked = props.asked;
  useEffect(() => {
    if (asked === undefined || asked.n === askedDone.current) return;
    askedDone.current = asked.n;
    latest.current.navigate(asked.route);
    // The panel's own tab comes forward with it, in that session's panel.
    const { panel, route } = asked;
    if (panel === undefined || route.route !== "agent" || route.params.session === undefined) return;
    const of = route.params.session;
    setTabStates((p) => ({ ...p, [tabKey(route)]: T.openTab(tabsOf(p[tabKey(route)]), panel.view, panel.view === "browser" ? { page: panel.page } : {}) }));
    if (panel.view === "screen" && panel.screen !== undefined) { const back = panel.screen; setScreenBack((b) => ({ ...back, session: of, n: (b?.n ?? 0) + 1 })); }
  }, [asked]);

  // Escape puts the split back while the panel fills the area, unless something in the page took the key (a field, a menu, the terminal, a dialog).
  useEffect(() => {
    if (!panelFull) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="dialog"], [data-view="terminal"], .cl-window__dialog, [data-new-tab-menu]')) return;
      e.preventDefault();
      latest.current.setModel((m) => T.setFull(m, false));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panelFull]);
  // The same, when the key was pressed inside a browser page of the panel (the desktop app tells the shell; the page got the key too).
  const escapeDone = useRef(props.panelEscape ?? 0);
  useEffect(() => {
    const n = props.panelEscape ?? 0;
    if (n === escapeDone.current) return;
    escapeDone.current = n;
    if (panelFull) latest.current.setModel((m) => T.setFull(m, false));
  }, [props.panelEscape, panelFull]);

  // Resolving a page, its bar and its panels updates the shell several times. Leave
  // the session list in place between those replies. Presses use the latest tab,
  // unsaved-work checks and navigation history even when the list hasn't changed.
  const sidebarActions = { navigate, setCollapsed, closeTab, goBack, goForward, window: props.onWindow,
    switchSide: (to: Sides["side"]) => { if (to !== shownSide) navigate(placeOn(to, sides.last, sessions)); } };
  const sidebarNow = useRef(sidebarActions);
  useLayoutEffect(() => { sidebarNow.current = sidebarActions; });
  const windows = [...new Set([...(props.elsewhere ?? []), ...(pinned !== undefined ? [pinned] : [])])];
  const sidebar = useMemo(() => <Spot name="sidebar" props={{
    route: shown ?? { route: "start", params: {} }, collapsed: sidebarCollapsed, side: onSide, windows,
    navigate: (...args: Parameters<typeof navigate>) => sidebarNow.current.navigate(...args),
    onCollapsedChange: (v: boolean) => sidebarNow.current.setCollapsed(v),
    onSide: (to: Sides["side"]) => sidebarNow.current.switchSide(to), onNotice: setSidebarCount,
    onClose: (id: string) => sidebarNow.current.closeTab(id), onSearch: () => setSearching({}), onFinds: takeFinds,
    ...(pinned === undefined ? { places: {
      ...(goBack ? { back: () => sidebarNow.current.goBack?.() } : {}),
      ...(goForward ? { forward: () => sidebarNow.current.goForward?.() } : {}),
    } } : {}),
    ...(props.onWindow ? { onOpenWindow: (id: string) => sidebarNow.current.window?.(pinned === id ? { op: "focus", session: id } : { op: "open", session: id }) } : {}),
  }} />, [shown, sidebarCollapsed, onSide, JSON.stringify(windows), pinned, !!goBack, !!goForward, !!props.onWindow, takeFinds, windowLanguage()]);

  return (
    <OverStateContext.Provider value={overState}>
    <KnownSessions.Provider value={sessions}>
    <ShardProvider value={design} paused={dialog !== undefined || searching !== undefined}>
    {alone ? (
      <div className="cl-window" data-panel-only="">
        <aside className="cl-window__panel">{kind && <PanelHost kind={kind} views={views} front={model.front} row={line ?? null} options={null} />}</aside>
      </div>
    ) : <Window
      translucent={props.translucent}
      opaque={props.opaque}
      textFactor={props.textFactor}
      person={person}
      panelWidth={panelWidth}
      onPanelWidth={keepPanelWidth}
      sidebarKept={sidebarKept}
      onSidebarKept={keepSidebarWidth}
      shape={shape}
      provides={props.provides}
      onSidebarWidth={setSidebarWidth}
      safeArea={safeArea}
      controlsEnd={px(tokens["frame.window.controls.end"], 0)}
      sidebar={sidebar}
      small={small}
      sidebarHidden={sidebarCollapsed || small}
      {...(small ? {} : { onShowSidebar: () => setCollapsed(false) })}
      {...(pinned === undefined && !small ? { places: walkable } : {})}
      {...(searching !== undefined && !asksOverAll ? { search: { cards: cardPending, onClose: closeSearch, content: (beside: boolean) => (
        <SearchWindow beside={beside}
          sessions={(sessions ?? []).filter((x) => x.private !== true)} {...(shownId !== undefined ? { shown: shownId } : {})} waits={cardSessions} off={offlineComputers} {...(here !== undefined ? { here } : {})}
          actions={searched()}
          {...(core ? { ask: (method: string, params: unknown) => (core.call as (m: string, p: unknown) => Promise<unknown>)(method, params) } : {})}
          {...(searching.kind !== undefined ? { kind: searching.kind } : {})}
          onSession={(id, seq) => { setFound(seq === undefined ? undefined : { session: id, seq, ask: ++foundAsk.current }); navigate({ route: "agent", params: { session: id } }); }}
          {...(props.onWindow !== undefined && pinned === undefined ? { onWindow: (id: string) => props.onWindow?.({ op: "open", session: id }) } : {})}
          {...(core ? { onOrganize: (id: string, edit: { pinned: boolean } | { archived: boolean }) => core.call("session.organize", { id, edit }) } : {})}
          {...(core && hasLibrary ? { onFileOpen: (id: string, action: "open" | "reveal") => (core.call as (m: string, p: unknown) => Promise<unknown>)("library.open", { id, action }) } : {})}
          {...(hasNew ? { compose: (words: string, onWords: (words: string) => void) => (
            <Spot name="main" spotKey="new" props={{ route: "new", params: newRoute(onSide).params, ...(personName !== undefined ? { personName } : {}), compose: { words, onWords }, navigate: (to: ShellRoute) => { closeSearch(); navigate(to); } }} />
          ) } : {})}
          {...(props.start?.composing === true ? { composing: true } : {})}
          onOld={(id, title) => navigate({ route: "archive", params: { session: id, ...(title?.trim() ? { title } : {}) } })}
          {...(hasRoutines ? { onRoutines: () => navigate({ route: "routines", params: {} }) } : {})}
          {...(hasLibrary ? { onFile: (item: string) => navigate({ route: "library", params: { item, title: S.library } }) } : {})}
          onClose={closeSearch}
        />
      ) } } : {})}
      sidebarNotice={sidebarNotice}
      notices={props.notices === true && !small}
      bell={props.waiting === undefined || small ? undefined : <Bell waiting={props.waiting} notices={props.notices === true} fresh={props.noticesNew === true} overSidebar={!sidebarCollapsed} shown={session?.id} onGo={(open) => navigate(waitingPlace(open, cards))} />}
      plainBar={onNew}
      title={title}
      tabs={small ? undefined : strip}
      {...(barOwn !== undefined && shown && !small ? { pageBar: <Spot key={`bar:${pageRoute}`} name="page.bar" spotKey={pageRoute} entry={entryRef(barOwn)} props={{ route: pageRoute, params: shown.params, navigate, barHeight }} /> } : {})}
      onBarHeight={setBarMeasured}
      {...(kind === "coding" && session?.project !== undefined && shownId === session.id && !small ? {
        afterTabs: <ProjectLead key={session.id} session={session} open={(id) => navigate({ route: "agent", params: { session: id } })} onEdit={editProject} />,
        ...(leads ? { barTools: <ProjectTools key={`tools:${session.id}`} session={session} onEdit={editProject} {...(props.start?.telling !== undefined ? { telling: props.start.telling } : {})} />, wideConversation: true } : {}),
      } : {})}
      toggles={toggles}
      side={side}
      panelFull={panelFull}
      panel={kind && model.shown ? <PanelHost kind={kind} views={views} front={model.front} row={<>{row}{line}</>} options={optionsPage} onFindPlugin={(k) => navigate({ route: "plugins", params: { spot: "panel", key: k } })} /> : undefined}
      hiddenPanel={keptTerminals.length > 0 ? <PanelHost hidden kind="coding" views={keptTerminals} front={null} row={null} options={null} /> : undefined}
      dialog={dialog ?? keptDialog ? <Spot name="main" spotKey="settings" props={{ route: "settings", params: (dialog ?? keptDialog)!.params, navigate, close: closeDialog, ...(props.placedCards !== undefined ? { cardsHere: props.placedCards } : {}) }} /> : undefined}
      dialogAside={dialog === undefined}
      ownCards={dialog === undefined && ownHere.length > 0 ? <Spot name="main" spotKey="settings" props={{ route: "settings", ownCards: ownHere }} /> : undefined}
      onOwnAside={() => setLaidAside((was) => [...was, ...ownHere])}
      onCloseDialog={closeDialog}
      status={!model.shown && failure ? <>{line}{status}</> : status}
    >
      {main}
    </Window>}
    {guard.dialog}
    {endsPrivate !== undefined && (
      <CloseConfirm title="" words={{ text: S.privateNotClosed, close: S.closeAgain }} onKeep={() => setEndsPrivate(undefined)} onClose={() => endPrivate(endsPrivate.id, endsPrivate.then)} />
    )}
    {wantsSettings && pinned === undefined && (
      <div hidden data-settings-rows=""><Spot name="main" spotKey="settings" props={{ route: "settings", params: {}, navigate, onActions: setSettingActions }} /></div>
    )}
    {branching !== undefined && (branchPlaces.length > 1 || branching.note !== undefined) && (
      <BranchDialog places={branchPlaces} going={branching.going} note={branching.note} onGo={(place) => goOnFrom(branching, place)} onClose={() => setBranching(undefined)} />
    )}
    {watchesPages && (
      <div hidden data-page-watcher="">
        <Spot name="panel" spotKey="browser" props={{ app: "browser", session: tabSession, sessionKind: kind, pages: pages.watchHost }} />
      </div>
    )}
    </ShardProvider>
    </KnownSessions.Provider>
    </OverStateContext.Provider>
  );
}
