// The browser panel: what fills the `panel` spot keyed `browser`. It drives the plugin API's `browser` member (lane B's
// `BrowserApi`, which needs the `browser` capability) and draws the tab row, the toolbar and the frame the browser's
// live view fills (the parts are `BrowserTabs` and `BrowserChrome`; this container holds the state and the calls).
//
// Whose tabs. A bot's tab shows that bot's tabs, a coding session's panel that session's own (ruling R10: a session
// without a bot has a partition of its own; the person's is never a session's by default), and a panel of neither the
// person's own tabs (spec §12.1: never per site). Lane B's `panel` spot hands `{ app, session? }`; this panel also
// reads `bot` from its props (a request to lanes B and F: the host passes the bot's id in a bot's tab).
//
// The live view. Bot tabs are drawn offscreen, and the person sees one through the browser's live view: a native view
// the browser draws above the page's DOM at this frame's place, laid out at the frame's size (§12.1, spike S7). While
// a tab is active and the frame has a size, the panel asks `browser.show(tab, "browser", size)`; the view's name is
// the panel's key, which lane E's runtime maps to where the frame is on screen. Switching tabs hides the old one and
// shows the new one, a resize shows it again at the new size once it settles, and unmounting hides it. Nothing is
// ever drawn over the frame.
//
// Two panels (ruling R8). The panel the person used last has the live view. When another panel takes it, this one's
// tab leaves the view, and the frame holds the tab's last picture, marked as paused. Using the picture, or using the
// panel at all (lane F's host says so with `usedLast`), brings the live view back here.
//
// The header. Lane F's panel host hands each panel its header row (`header`); the tab row is drawn there, inside
// `.cl-panel__head-own`, and the host's title steps aside. Without a host row (the gallery, another host) the panel
// draws the row itself, above the toolbar.
import { saidWords, useCore, useMenu, useOpenLink, usePluginApi, useViewFrame } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BrowserChrome } from "./BrowserChrome";
import { BrowserTabs } from "./BrowserTabs";
import { deviceViewport, FIT, type DeviceChoice, type DeviceKind } from "./device";
import { readSteps, type Steps } from "./history";
import { useLiveView } from "./live-view";
import { usePresenting } from "./presenting";
import type { Found, FoundServer } from "./Servers";
import { around, cutOut, pointed, type Area, type PageReading, type PartWords } from "./point";
import { S } from "./strings";
import type { BrowserApi, BrowserEntryProps, BrowserTab, TabOwner, TabView, Viewport } from "./types";
import { normalizeAddress, tabName } from "./url";

/** The browser view's name: the panel's key. */
export const VIEW = "browser";
/** The most the browser lays a view out at, either way (lane B's `Viewport`). */
const MAX_SIDE = 16_384;

const sameOwner = (a: TabOwner, b: TabOwner): boolean =>
  a.kind === "bot" ? b.kind === "bot" && a.bot === b.bot : a.kind === "session" ? b.kind === "session" && a.session === b.session : a.kind === "plugin" ? b.kind === "plugin" && a.plugin === b.plugin : b.kind === "user";

/** The list with `tab` in it: replaced where it is, or added at the end. */
const upsert = (list: TabView[], tab: TabView): TabView[] => (list.some((t) => t.id === tab.id) ? list.map((t) => (t.id === tab.id ? tab : t)) : [...list, tab]);

/** The record without one key. */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const rest = { ...record };
  delete rest[key];
  return rest;
}

/** One sentence for a failure: what it was doing, then the browser's own reason when it gave one. */
function describe(lead: string, error: unknown): string {
  const reason = error instanceof Error ? error.message.trim() : typeof error === "string" ? error.trim() : "";
  return reason === "" ? lead : `${lead} ${saidWords(reason)}`;
}

/** A page can already have gone, or its environment can have stopped answering. */
function pageGone(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return /^(not_found|no_tab|tab_closed|no_app|no_computer|offline|closed|computer_offline|timeout|not_yet)$/i.test(String(code))
    || /\b(no (?:such )?(?:tab|page)|unknown (?:tab|page)|(?:tab|page) (?:is )?(?:gone|closed|not found|already closed))\b/i.test(String(e))
    || /\b(shows no UI now|not connected|disconnected|offline|unreachable|out of reach|can['’]t be reached|connection (?:is )?closed|timed out|took longer than)\b/i.test(String(e))
    || /\b(?:MOSS Code|engine|environment|browser) (?:is away|went away|isn['’]t running|is not running|didn['’]t come up)\b/i.test(String(e));
}

/** How the id of a tab begins that runs in another environment's browser (the protocol's `AWAY_TAB_PREFIX`). */
export const AWAY = "away_";

export function BrowserPanel({ props }: BrowserEntryProps) {
  // A component's browser: its panel's members too (`show`, `hide`, `watch`, `onCdpEvent`, which the SDK serves a
  // component), though the SDK's `PluginApi` types them absent, as for a host half.
  const plugin = usePluginApi();
  const api = plugin?.browser as unknown as BrowserApi | undefined;
  const core = useCore();
  const menu = useMenu();
  const openLink = useOpenLink();
  const bot = props?.bot;
  const session = props?.session;
  const header = props?.header ?? null;
  const usedLast = props?.usedLast;
  // Pages as the host's tabs: the host names the page, the panel draws no row.
  const host = props?.pages;
  const owner = useMemo<TabOwner>(() => (bot ? { kind: "bot", bot } : session ? { kind: "session", session } : { kind: "user" }), [bot, session]);

  const [tabs, setTabs] = useState<TabView[]>([]);
  // The owner's list has been read at least once (a host is told the pages only then).
  const [loaded, setLoaded] = useState(false);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState<Steps>({});
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  // The live view's place: the host draws the browser's native view over this frame (lane E's `useViewFrame`).
  const viewFrame = useViewFrame(VIEW);
  // The person points at a part of the page: the picture they choose in stands in the frame, and the live view has no place there meanwhile.
  const [pointing, setPointing] = useState<{ tab: string; url: string; picture: string; page: PageReading } | undefined>(undefined);
  const frameRef = useCallback((el: HTMLDivElement | null) => {
    setFrame(el);
  }, []);
  const pointingNow = pointing !== undefined;
  useEffect(() => viewFrame(pointingNow ? null : frame), [viewFrame, frame, pointingNow]);
  // The device area (a phone or a tablet draws its bezel in it), and what the panel measured: the frame in Fit, the
  // area in a device.
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState<{ el: Element; size: Viewport } | null>(null);
  // Each tab's device, kept while the panel lives: switching back to a tab brings its device back. Fit is the default.
  const [devices, setDevices] = useState<Record<string, DeviceChoice>>({});
  // The tab this panel last had in the view, and its last picture once another panel took the view (R8).
  const [liveHere, setLiveHere] = useState<string | null>(null);
  // The tab the browser answered it put in this view, none while it is on its way in or out (live-view.ts `onHeld`).
  const [held, setHeld] = useState<string | null>(null);
  const [still, setStill] = useState<{ id: string; picture: string } | null>(null);

  // Tabs this panel closed: a late report about one never brings it back.
  const closed = useRef(new Set<string>());
  const refused = useRef(new Set<string>());
  // The list request in flight, so a late answer is dropped, and what the watch reported while it was out.
  const load = useRef({ n: 0, open: false, buffered: [] as (TabView | string)[] });

  const refresh = useCallback(async () => {
    if (!api) return;
    const mine = ++load.current.n;
    load.current.open = true;
    load.current.buffered = [];
    try {
      const list = await api.tabs({ owner });
      if (mine !== load.current.n) return;
      // Replay removals in order too: the snapshot may predate a close, or an earlier update
      // buffered for the same page. Neither should put an already closed page back on screen.
      setTabs(load.current.buffered.reduce<TabView[]>((all, change) =>
        typeof change === "string" ? all.filter((t) => t.id !== change) : upsert(all, change), list)
        .filter((t) => !closed.current.has(t.id)));
      setLoaded(true);
    } catch (e) {
      if (mine === load.current.n) setError(describe(S.failed.tabs, e));
    } finally {
      if (mine === load.current.n) {
        load.current.open = false;
        load.current.buffered = [];
      }
    }
  }, [api, owner]);

  // The owner's tabs, kept current by the browser's own reports.
  useEffect(() => {
    if (!api) return;
    setTabs([]);
    setLoaded(false);
    setDevices({});
    setPicked(undefined);
    closed.current.clear();
    refused.current.clear();
    const unwatch = api.watch((change) => {
      if (change.type === "closed") {
        if (load.current.open) load.current.buffered.push(change.id);
        // A tab gone (closed here, by the page or by its bot): out of the row.
        setTabs((cur) => cur.filter((t) => t.id !== change.id));
        setDevices((cur) => withoutKey(cur, change.id));
        return;
      }
      const tab = change.tab;
      if (!sameOwner(tab.owner, owner) || closed.current.has(tab.id)) return;
      if (load.current.open) load.current.buffered.push(tab);
      setTabs((cur) => upsert(cur, tab));
    });
    void refresh();
    const state = load.current;
    return () => {
      unwatch();
      state.n++;
      state.open = false;
    };
  }, [api, owner, refresh]);

  // The tab shown: the one picked, else the one already in a view, else the first.
  const active = host !== undefined ? tabs.find((t) => t.id === host.page) : (tabs.find((t) => t.id === picked) ?? tabs.find((t) => t.place === "shown") ?? tabs[0]);

  // A page in another environment's browser: its picture is here, its DevTools aren't, so what needs them is off.
  const away = active?.id.startsWith(AWAY) === true;
  const choice = (active && !away && devices[active.id]) || FIT;
  const shaped = choice.kind !== "fit";

  // What the panel measures, in whole CSS pixels, never larger than the element; none while it has no area (a hidden
  // panel). In Fit it is the frame, so the page fills the panel. In a device it is the area around the device, and the
  // page's size is the device's cut to fit it.
  const measuring = shaped ? stage : frame;
  useEffect(() => {
    setMeasured(null);
    if (!measuring || typeof ResizeObserver === "undefined") return;
    const measure = (width: number, height: number) => {
      const w = Math.min(Math.floor(width), MAX_SIDE);
      const h = Math.min(Math.floor(height), MAX_SIDE);
      setMeasured((cur) => (w > 0 && h > 0 ? (cur && cur.el === measuring && cur.size.width === w && cur.size.height === h ? cur : { el: measuring, size: { width: w, height: h } }) : null));
    };
    const observer = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) measure(last.contentRect.width, last.contentRect.height);
    });
    observer.observe(measuring);
    return () => observer.disconnect();
  }, [measuring]);
  // What was measured counts only for the element that is measured now: when the device changes, the old element's size
  // is not this one's, and the page waits for the new one (so nothing is sent to a tab that is about to move).
  const measuredSize = measured !== null && measured.el === measuring ? measured.size : null;
  const size = useMemo(() => (shaped ? deviceViewport(choice, measuredSize) : measuredSize), [shaped, choice, measuredSize]);

  const fail = useCallback(
    (lead: string, e: unknown) => {
      setError(describe(lead, e));
      // A call that failed may have failed because the tab is gone: look again at what is there.
      void refresh();
    },
    [refresh],
  );

  // A page that didn't load has nothing to show, and the live view would cover the words about it: it steps aside until the page is there.
  const failed = active?.failed;
  const live = useLiveView(api, VIEW, active && size && failed === undefined ? { id: active.id, size } : null, {
    onError: (e) => fail(S.failed.show, e),
    // What the browser says about a tab after it moved it. A tab this panel no longer lists stays gone.
    onTab: (tab) => {
      if (tab.place === "shown") setLiveHere(tab.id);
      setTabs((cur) => (cur.some((t) => t.id === tab.id) ? upsert(cur, tab) : cur));
    },
    onHeld: setHeld,
  });

  // Paused: this panel had the tab in the view, and it has left (another panel took the live view, R8).
  const paused = active !== undefined && failed === undefined && size !== null && liveHere === active.id && active.place !== "shown";
  const pausedId = paused ? active.id : undefined;

  // The page acts like the device chosen, on the tab shown here and no other, while the view is at the size it wants
  // (a tab on its way to another size or out of the view gets nothing, and one on its way in waits for the browser's
  // answer: the app refuses a device's calls for a tab it hasn't seen put in this view yet).
  usePresenting(api, active !== undefined && size !== null && held === active.id && active.place === "shown" && !away ? active.id : null, choice.kind, (e) => fail(S.failed.device, e));

  // R8: becoming the panel the person used last takes the live view back, if another panel has it.
  const wasUsedLast = useRef(usedLast);
  const claim = live.claim;
  useEffect(() => {
    const before = wasUsedLast.current;
    wasUsedLast.current = usedLast;
    if (usedLast === true && before === false && paused) claim();
  }, [usedLast, paused, claim]);
  useEffect(() => {
    if (!api || pausedId === undefined) return;
    let stale = false;
    api.screenshot(pausedId, { format: "jpeg", quality: 70 }).then(
      (shot) => { if (!stale) setStill({ id: pausedId, picture: `data:image/${shot.format};base64,${shot.data}` }); },
      () => { if (!stale) setStill(null); },
    );
    return () => { stale = true; };
  }, [api, pausedId]);

  // Back and forward from the page's own history. Asked again when the page or its loading changes.
  const activeId = active?.id;
  const activeUrl = active?.url;
  const activeLoading = active?.loading;
  useEffect(() => {
    if (!api || activeId === undefined || activeId.startsWith(AWAY)) {
      setSteps({});
      return;
    }
    let current = true;
    api.cdp(activeId, "Page.getNavigationHistory").then(
      (result) => current && setSteps(readSteps(result)),
      // Without the history there is nothing to go back to; the buttons stay off.
      () => current && setSteps({}),
    );
    return () => {
      current = false;
    };
  }, [api, activeId, activeUrl, activeLoading]);

  const pickKind = (kind: DeviceKind) => {
    if (!active) return;
    const id = active.id;
    setDevices((cur) => ({ ...cur, [id]: { kind, rotated: (cur[id] ?? FIT).rotated } }));
  };
  const rotate = () => {
    if (!active) return;
    const id = active.id;
    setDevices((cur) => ({ ...cur, [id]: { ...(cur[id] ?? FIT), rotated: !(cur[id] ?? FIT).rotated } }));
  };

  const select = (id: string) => {
    setError(null);
    setPicked(id);
  };

  const open = async () => {
    if (!api) return;
    setError(null);
    try {
      // Straight into this panel's view at its size when it has one; the live view keeps it there.
      const tab = await api.open({ owner, ...(size ? { show: { view: VIEW, viewport: size } } : {}) });
      setTabs((cur) => upsert(cur, tab));
      setPicked(tab.id);
    } catch (e) {
      fail(S.failed.open, e);
    }
  };

  // Keep the page in its list until close succeeds. A second press dismisses
  // this page even if the browser still refuses to close it.
  const end = useCallback(async (id: string) => {
    const again = refused.current.delete(id);
    try { await api?.close(id); }
    catch (e) {
      if (!again && !pageGone(e)) {
        refused.current.add(id);
        throw e;
      }
    }
    closed.current.add(id);
    setDevices(cur => withoutKey(cur, id));
    setTabs(cur => cur.filter(t => t.id !== id));
  }, [api]);

  const close = async (id: string) => {
    setError(null);
    try {
      await end(id);
      if (active?.id === id) {
        const at = tabs.findIndex(t => t.id === id);
        setPicked((tabs[at + 1] ?? tabs[at - 1])?.id);
      }
    } catch (e) { fail(S.failed.close, e); }
  };

  // As the host's page tab (see `PageHost`): a tab with no page takes an unclaimed page of the owner; with none free it shows an empty
  // page, and a page opens only when the person types an address (never of its own accord: opening one at once on a press, with the
  // window and the engine still starting, kept the Browser tool's own page from loading). The host is told every page there is and
  // each page's name, and gets a handle that closes a page.
  const hostTab = host?.tab;
  const hostPage = host?.page;
  const hostAddress = host?.address;
  const savedAddress = host?.savedAddress;
  /** The tab whose given address was opened: once each. */
  const opened = useRef<string | undefined>(undefined);
  const taken = host?.taken.join("\n");
  useEffect(() => {
    if (host === undefined || !api || !loaded || hostTab === undefined || hostPage !== undefined) return;
    if (hostAddress !== undefined) {
      if (opened.current === hostTab) return;
      opened.current = hostTab;
      void navigate(hostAddress);
      return;
    }
    const free = tabs.find((t) => (!savedAddress || t.url === savedAddress) && !host.taken.includes(t.id) && !closed.current.has(t.id));
    if (free !== undefined) {
      host.onPage(hostTab, free.id);
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, loaded, hostTab, hostPage, hostAddress, savedAddress, tabs, taken]);
  useEffect(() => {
    if (host !== undefined && loaded) host.onList(tabs.map((t) => t.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, tabs]);
  useEffect(() => {
    host?.onInfo(Object.fromEntries(tabs.map((t) => [t.id, { title: tabName(t.title, t.url) || S.newTab, url: t.url === "about:blank" ? "" : t.url, loading: t.loading, held: t.heldByUser, ...(t.icon !== undefined ? { icon: t.icon } : {}) }])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs]);
  const control = host?.control;
  useEffect(() => {
    if (control === undefined || !api) return;
    control.current = { close: end };
    return () => { control.current = null; };
  }, [control, api, end]);

  /** Opens one of the session's servers: here, or, of another environment, its page in the session's browser there. */
  const openServer = async (server: FoundServer): Promise<void> => {
    if (server.elsewhere === undefined) return void navigate(server.url);
    if (!api) return;
    setError(null);
    try {
      const tab = await api.open({ owner, url: server.url, computer: server.elsewhere, ...(size ? { show: { view: VIEW, viewport: size } } : {}) });
      setTabs((cur) => upsert(cur, tab));
      if (host !== undefined && hostTab !== undefined && hostPage === undefined) host.onPage(hostTab, tab.id);
      else setPicked(tab.id);
    } catch (e) {
      setError(describe(S.failed.open, e));
    }
  };

  const navigate = async (input: string): Promise<boolean> => {
    const url = normalizeAddress(input);
    // A host's page-less tab: the address typed opens the page, in this panel's view when it has a size.
    if (api && !active && host !== undefined && hostTab !== undefined && hostPage === undefined && url !== "") {
      setError(null);
      try {
        const tab = await api.open({ owner, url, ...(size ? { show: { view: VIEW, viewport: size } } : {}) });
        setTabs((cur) => upsert(cur, tab));
        host.onPage(hostTab, tab.id);
        return true;
      } catch (e) {
        setError(describe(S.failed.open, e));
        return false;
      }
    }
    if (!api || !active || url === "") return false;
    setError(null);
    try {
      const tab = await api.navigate(active.id, url);
      setTabs((cur) => (cur.some((t) => t.id === tab.id) ? upsert(cur, tab) : cur));
      return true;
    } catch (e) {
      // The browser refuses what it cannot open, and says why: that goes in the bar as it is.
      setError(describe(S.failed.navigate, e));
      return false;
    }
  };

  /** One DevTools call on the active tab, with its failure said in the bar. */
  const devtools = (lead: string, method: string, params?: Record<string, unknown>) => {
    if (!api || !active) return;
    setError(null);
    api.cdp(active.id, method, params).catch((e) => fail(lead, e));
  };

  /** The person gives a held tab back to its bot (the engine tells the bot). */
  const giveBack = async (id: string) => {
    if (!api || api.giveBack === undefined) return;
    setError(null);
    try {
      await api.giveBack(id);
      setTabs((cur) => cur.map((t) => (t.id === id ? { ...t, heldByUser: false } : t)));
    } catch (e) {
      fail(S.failed.giveBack, e);
    }
  };

  /** The session's web servers, looked for on the environment that runs it: only one of this environment is this browser's `localhost`. */
  const detect = core === undefined || session === undefined ? undefined : async (): Promise<Found> => {
    type Answer = { servers: { url: string; computer: string; title: string; inside?: boolean }[]; notice?: string };
    const [found, all] = await Promise.all([core.call("session.servers", { id: session }) as Promise<Answer>, Promise.resolve(plugin?.computers?.list?.()).catch(() => undefined)]);
    const here = all?.find((c) => c.link === "self")?.name;
    return {
      servers: found.servers.map((s) => ({ url: s.url, title: s.title, ...(s.computer !== here ? { elsewhere: s.computer } : {}), ...(s.inside === true ? { inside: true } : {}) })),
      ...(found.notice !== undefined ? { notice: found.notice } : {}),
    };
  };

  /** What can be done with the page, in the system's own menu: one drawn here would lie under the live view. */
  const more = async (tab: TabView, at: { x: number; y: number }) => {
    // An address of another environment may mean something else in the person's own browser here (`localhost`).
    const pick = await menu([{ id: "copy", label: S.copyAddress }, ...(away ? [{ label: S.noCopy(tab.computer), enabled: false }] : [{ id: "outside", label: S.openOutside }, { id: "reload", label: S.reloadAll }])], at).catch(() => null);
    // Both go by a press the app has just seen: chosen long after the menu opened, it may not count any more, and the panel says so.
    if (pick === "copy") await Promise.resolve(globalThis.navigator?.clipboard?.writeText(tab.url)).catch(() => setError(S.notCopied));
    else if (pick === "outside") { if (!await openLink(tab.url).catch(() => false)) setError(S.notOpened); }
    else if (pick === "reload") devtools(S.failed.reload, "Page.reload", { ignoreCache: true });
  };

  // Pointing: the picture and the places of its parts are read together, and the person chooses in the picture. The page gets no press,
  // so nothing is taken over and nobody is told. Another page, another tab or another size ends it.
  const onPointed = props?.onPointed;
  const pointable = api?.point !== undefined && onPointed !== undefined && active !== undefined && active.place === "shown" && !away && !active.loading && failed === undefined && active.url !== "" && active.url !== "about:blank";
  const pointAt = pointing !== undefined && pointing.tab === active?.id && pointing.url === active.url ? pointing : undefined;
  useEffect(() => { if (pointing !== undefined && pointAt === undefined) setPointing(undefined); }, [pointing, pointAt]);
  useEffect(() => setPointing(undefined), [size?.width, size?.height]);
  const startPointing = async (tab: TabView) => {
    setError(null);
    try {
      const page = (await api!.point!(tab.id)) as PageReading;
      const shot = await api!.screenshot(tab.id, { format: "png" });
      setPointing({ tab: tab.id, url: tab.url, picture: `data:image/${shot.format};base64,${shot.data}`, page });
    } catch (e) {
      fail(S.failed.point, e);
    }
  };
  const choose = async (now: NonNullable<typeof pointing>, index: number | undefined, marked: Area) => {
    setPointing(undefined);
    try {
      const { page } = now;
      const said = (await api!.point!(now.tab, index ?? marked)) as PartWords;
      const picture = await cutOut(now.picture, index === undefined ? marked : around(marked, page), page);
      if (onPointed?.(pointed(page, index === undefined ? undefined : page.parts[index], marked, said, picture)) !== true) setError(S.failed.pointed);
    } catch (e) {
      fail(S.failed.point, e);
    }
  };

  const rows: BrowserTab[] = tabs.map((t) => ({
    id: t.id,
    title: tabName(t.title, t.url) || S.newTab,
    // A blank page has no address to show.
    url: t.url === "about:blank" ? "" : t.url,
    loading: t.loading,
    held: t.heldByUser,
    ...(t.icon !== undefined ? { icon: t.icon } : {}),
  }));
  const current = rows.find((r) => r.id === active?.id);

  const tabRow = <BrowserTabs tabs={rows} active={active?.id} onSelect={select} onClose={(id) => void close(id)} onNew={api ? () => void open() : undefined} />;

  return (
    <div className="cl-browser-panel" data-owner={owner.kind} data-used-last={usedLast === undefined ? undefined : String(usedLast)}>
      {host !== undefined ? null : header ? createPortal(<div className="cl-panel__head-own cl-browser-panel__head-own">{tabRow}</div>, header) : <div className="cl-browser-panel__head">{tabRow}</div>}
      <BrowserChrome
        tab={current}
        savedAddress={savedAddress}
        focusAddress={host?.focus === true && hostPage === undefined && active === undefined}
        onFocused={host?.onFocused}
        canOpen={host !== undefined && hostTab !== undefined && hostPage === undefined && active === undefined}
        live={active?.place === "shown"}
        paused={paused ? { picture: still?.id === active.id ? still.picture : undefined, onResume: live.claim } : undefined}
        failed={active !== undefined && failed !== undefined ? { reason: failed, onRetry: () => void navigate(active.url) } : undefined}
        error={error ?? (api ? null : S.unavailable)}
        frameRef={frameRef}
        device={active && !away ? { choice, onKind: pickKind, onRotate: rotate, size, stageRef: setStage } : undefined}
        onBack={steps.back !== undefined ? () => devtools(S.failed.history, "Page.navigateToHistoryEntry", { entryId: steps.back }) : undefined}
        onForward={steps.forward !== undefined ? () => devtools(S.failed.history, "Page.navigateToHistoryEntry", { entryId: steps.forward }) : undefined}
        onReload={active ? (away ? () => void navigate(active.url) : () => devtools(S.failed.reload, "Page.reload")) : savedAddress ? () => void navigate(savedAddress) : undefined}
        onNavigate={navigate}
        who={bot !== undefined ? "bot" : session !== undefined ? "agent" : "none"}
        onDetect={detect}
        onServer={(s) => void openServer(s)}
        runsOn={away ? active?.computer : undefined}
        point={onPointed === undefined ? undefined : {
          onStart: pointable ? () => void startPointing(active!) : undefined,
          onStop: () => setPointing(undefined),
          ...(pointAt !== undefined ? { layer: {
            picture: pointAt.picture, page: pointAt.page, onCancel: () => setPointing(undefined),
            onPart: (i: number) => void choose(pointAt, i, pointAt.page.parts[i]!), onArea: (a: Area) => void choose(pointAt, undefined, a),
          } } : {}),
        }}
        onMore={current !== undefined && current.url !== "" && active !== undefined ? (at) => void more(active, at) : undefined}
        onGiveBack={active !== undefined && api?.giveBack !== undefined ? () => void giveBack(active.id) : undefined}
      />
    </div>
  );
}
