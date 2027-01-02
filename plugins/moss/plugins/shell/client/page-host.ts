// The shell's side of the browser's pages as panel tabs. The browser panel (a plugin of its own, `browser-view`) draws ONE page and no
// strip: the shell hands it the page to show and what to tell back, and each of the session's pages is a tab in the panel's row.
//   - `page`: the page the front browser tab shows (the last one fronted while another kind of tab is in front: the view stays
//     on it, hidden);
//   - `onPage`: a tab with no page yet took one (an unclaimed page of the session, else a new one);
//   - `onList`: every page the browser holds for the session, once it has answered: pages no tab shows join the row, tabs whose
//     page went (the page closed, or a bot closed it) leave it;
//   - `onInfo`: each page's title and state, for the tab's name;
//   - `control`: the panel puts a handle here while mounted, so closing a tab closes its page.
// This contract is between the bundled shell and the bundled browser panel; it adds nothing to the plugin SDK.
import { useCallback, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as T from "./panel-tabs";

export interface PageInfo {
  title: string;
  url: string;
  loading: boolean;
  held: boolean;
  /** The site's own icon, a data: URL (`TabView.icon`): the tab draws it in place of the type's icon (`SiteIcon`). */
  icon?: string;
}

export interface PageControl {
  close(page: string): Promise<void>;
}

/** What the browser panel gets as its `pages` prop when the shell manages its pages as tabs. */
export interface PageHost {
  /** The shell's tab this view serves (a tab with no `page` asks to be given one). */
  tab: string | undefined;
  page: string | undefined;
  /** Pages other tabs already show. */
  taken: readonly string[];
  onPage(tab: string, page: string): void;
  onList(pages: readonly string[]): void;
  onInfo(info: Readonly<Record<string, PageInfo>>): void;
  control: MutableRefObject<PageControl | null>;
  /** The person just opened this tab: its address line takes the focus once, then says so (`onFocused`). */
  focus: boolean;
  onFocused(): void;
  /** A tab with no page yet that opens this address at once (the person pressed it elsewhere in the window). */
  address?: string;
  savedAddress?: string;
}

export function usePageHost({ model, setModel, sessionKey }: { sessionKey?: string; model: T.PanelTabs; setModel: (f: (m: T.PanelTabs) => T.PanelTabs) => void; kind?: unknown }) {
  // The hidden watcher may report a page again after a refused close was
  // dismissed locally. Don't turn that report back into a new tab.
  const dismissed = useMemo(() => new Set<string>(), [sessionKey]);
  const [info, setInfo] = useState<Record<string, PageInfo>>({});
  const control = useRef<PageControl | null>(null);
  const watchControl = useRef<PageControl | null>(null);
  const setModelRef = useRef(setModel);
  setModelRef.current = setModel;
  const last = useRef<string | undefined>(undefined);
  const front = T.frontTab(model);
  if (front?.kind === "browser") last.current = front.id;
  const browsers = T.tabsOfKind(model, "browser");
  const shownTab = browsers.find((t) => t.id === last.current) ?? browsers[0];

  const onPage = useCallback((tab: string, page: string) => setModelRef.current((m) => T.setPage(m, tab, page)), []);
  const onList = useCallback((list: readonly string[]) => {
    const visible = list.filter(page => !dismissed.has(page));
    setModelRef.current(m => T.dropPages(T.adoptPages(m, visible), visible));
  }, [dismissed]);
  const onInfo = useCallback((next: Readonly<Record<string, PageInfo>>) => setInfo((cur) => (sameInfo(cur, next) ? cur : { ...next })), []);

  const shownId = shownTab?.id;
  const onFocused = useCallback(() => { if (shownId !== undefined) setModelRef.current((m) => T.clearAsk(m, shownId)); }, [shownId]);
  const host: PageHost = {
    tab: shownTab?.id,
    page: shownTab?.page,
    taken: [...dismissed, ...browsers.flatMap((t) => (t.page !== undefined && t.id !== shownTab?.id ? [t.page] : []))],
    onPage,
    onList,
    onInfo,
    control,
    focus: shownTab?.ask === true && shownTab.page === undefined,
    onFocused,
    ...(shownTab?.address !== undefined && shownTab.page === undefined ? (shownTab.restored ? { savedAddress: shownTab.address } : { address: shownTab.address }) : {}),
  };
  // While no browser tab draws the pages (none exists, or the panel is hidden), a hidden browser view only watches: it asks nothing of a page,
  // and every page the session's browser holds, a bot's among them, joins the row as a tab (never fronted by this).
  const watching: PageHost = { tab: undefined, page: undefined, taken: [], onPage: () => undefined, onList, onInfo, control: watchControl, focus: false, onFocused: () => undefined };
  return {
    info,
    watchHost: watching,
    dismiss: (page: string) => {
      dismissed.add(page);
      if (dismissed.size > 128) dismissed.delete(dismissed.values().next().value!);
    },
    /** What the browser panel is given. */
    hostFor: (_usedLast: boolean): PageHost => host,
    /** Closes a page: its tab is closing. */
    closePage: (page: string) => (control.current ?? watchControl.current)?.close(page),
  };
}

function sameInfo(a: Readonly<Record<string, PageInfo>>, b: Readonly<Record<string, PageInfo>>): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => {
    const x = a[k]!;
    const y = b[k];
    return y !== undefined && x.title === y.title && x.url === y.url && x.loading === y.loading && x.held === y.held && x.icon === y.icon;
  });
}
