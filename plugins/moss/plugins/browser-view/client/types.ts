// The browser view's types: lane B's browser contract, mirrored, and the props of its parts.
//
// The first half is a local copy of what the plugin needs from lane B's contract (`TabView`, `TabOwner`,
// `Viewport` in `packages/protocol/src/browser.ts`, and `BrowserApi` in `packages/plugin-sdk/src/api/plugin-api.ts`,
// both on lane/b-m0 until B merges), the way lane F's parts mirror theirs. When B is on main, this half becomes a
// re-export of `@waifucave/moss-protocol` and `@waifucave/moss-plugin-sdk`. Only the fields the view reads are
// kept where a type is large; none is renamed.
import type { Area, PageReading, PartWords, PointedPart } from "./point";
import type { PointLayerProps } from "./PointLayer";
import type { Ref } from "react";
import type { DeviceChoice, DeviceKind } from "./device";
import type { Found, FoundServer } from "./Servers";

// ---- Lane B's contract (mirrored) -----------------------------------------------------------------------------

/** A bot's tabs live in its own partition, the user's in another. */
export type TabOwner = { kind: "bot"; bot: string } | { kind: "session"; session: string } | { kind: "plugin"; plugin: string } | { kind: "user" };

/** `headless` in the host window at the agent's 1280x800, `shown` in a browser view at the view's size, `resting` in
 *  the never-shown window until a bot's next command. */
export type TabPlace = "headless" | "shown" | "resting";

export interface Viewport {
  width: number;
  height: number;
}

export interface TabView {
  id: string;
  computer: string;
  owner: TabOwner;
  partition: string;
  url: string;
  title: string;
  place: TabPlace;
  viewport: Viewport;
  loading: boolean;
  /** The user holds it in the view; an agent's commands are refused meanwhile. */
  heldByUser: boolean;
  /** The site's own icon, a data: URL (`TabView.icon`): absent until the page's declared icon loaded, and for a site with none. */
  icon?: string;
  /** Why the page the tab was sent to didn't load, in the browser's own word (`ERR_NAME_NOT_RESOLVED`), while it stands on that failure. */
  failed?: string;
}

export type Unsubscribe = () => void;

/** A picture of a tab (lane B's `Screenshot`). */
export interface Screenshot {
  format: "png" | "jpeg" | "webp";
  /** Base64. */
  data: string;
  width: number;
  height: number;
  takenAt: number;
}

/** The `browser` member of the plugin API (the plugin needs the `browser` capability). The call the view does not
 *  make (`onCdpEvent`) is left out of this copy. */
/** A report of the browser's `watch`. */
export type BrowserChange = { type: "changed"; tab: TabView } | { type: "closed"; id: string; computer?: string; by?: string };

export interface BrowserApi {
  tabs(filter?: { owner?: TabOwner; computer?: string }): Promise<TabView[]>;
  /** `show` puts it in that view at that size at once (lane B's B-M1 shape); headless otherwise. */
  open(opts: { owner: TabOwner; url?: string; show?: { view: string; viewport: Viewport }; computer?: string }): Promise<TabView>;
  close(tab: string): Promise<void>;
  navigate(tab: string, url: string): Promise<TabView>;
  show(tab: string, view: string, viewport: Viewport): Promise<TabView>;
  hide(tab: string): Promise<TabView>;
  /** Gives a tab the person took back to its bot. Present only where the plugin API serves it: the panel draws its "Give back"
   *  only then. */
  giveBack?(tab: string): Promise<void>;
  cdp<R = unknown>(tab: string, method: string, params?: Record<string, unknown>, opts?: { viewport?: Viewport }): Promise<R>;
  /** What the person points at: the page's parts, or with `of` the words of the one they chose (its place in `parts`, or an area). One press,
   *  one call. Present only where the plugin API serves it. */
  point?(tab: string, of?: number | Area): Promise<PageReading | PartWords>;
  screenshot(tab: string, opts?: { format?: "png" | "jpeg" | "webp"; quality?: number }): Promise<Screenshot>;
  /** What the browser reports: a tab changed (or is new), or one is gone. */
  watch(listener: (change: BrowserChange) => void): Unsubscribe;
}

/** What the plugin API hands a component, as far as this view uses it. */
export interface PluginApi {
  readonly browser?: BrowserApi;
}

// ---- The spot's props (lane B's `panel` spot; lane E hands them over) -----------------------------------------

/** The `panel` spot's props, `{ app, session? }` in lane B's catalog, plus `bot`: the host passes the bot's id
 *  in a bot's tab so the view shows that bot's tabs (a request to lanes B and F; see the container's comment). */
export interface BrowserSpotProps {
  app?: string;
  /** A coding session's panel shows that session's own tabs (R10), unless `bot` says whose. */
  session?: string;
  /** Present in a bot's tab: whose tabs these are. */
  bot?: string;
  /** The panel host's header row for this panel (lane F's `PanelHost`): the tab row is drawn there, and the host's
   *  title steps aside. Absent or null: the panel draws its own row. */
  header?: HTMLElement | null;
  /** Whether the person used this panel last (lane F's `PanelHost`): of two panels showing browser tabs, the one used
   *  last has the live view (ruling R8), so becoming the one used last takes the live view back. */
  usedLast?: boolean;
  /** Puts a part of the page the person pointed at into the message box of this panel's session; false when that box isn't there. Absent: the
   *  host has no such door, and nothing can be pointed at. */
  onPointed?: (part: PointedPart) => boolean;
  /** Present when the host draws each page as a tab of its own (the shell's side panel): the panel then shows the ONE page the
   *  host names, draws no row of tabs, and tells the host which pages there are. Absent: the panel keeps its own row. */
  pages?: PageHost;
}

/** The host's side of a page-per-tab panel (mirrored in the shell's `page-host.ts`). */
export interface PageInfo { title: string; url: string; loading: boolean; held: boolean; /** The site's own icon (`TabView.icon`), when it has one. */ icon?: string }
export interface PageHost {
  /** The host's tab this view serves; a tab with no `page` asks to be given one. */
  tab: string | undefined;
  /** The page to show. */
  page: string | undefined;
  /** Pages other tabs already show. */
  taken: readonly string[];
  /** A tab with no page took this one. */
  onPage(tab: string, page: string): void;
  /** Every page the browser holds for this owner, once it has answered. */
  onList(pages: readonly string[]): void;
  /** Each page's title and state, for its tab's name. */
  onInfo(info: Readonly<Record<string, PageInfo>>): void;
  /** Set while the panel is mounted: closing a tab closes its page through it. */
  control: { current: { close(page: string): Promise<void> } | null };
  /** The person just opened this tab: the address line takes the focus once, then says so. */
  focus?: boolean;
  onFocused?(): void;
  /** A tab with no page yet opens this address at once: the person pressed it elsewhere in the window. */
  address?: string;
  /** The window reopened. Its saved address needs a fresh press. */
  savedAddress?: string;
}

/** What lane E's runtime gives every component (`EntryProps` in `ui-api.ts`): its spot's props, the resolved tokens
 *  and which entry it is. The view reads only `props`. */
export interface BrowserEntryProps {
  props?: BrowserSpotProps;
  tokens?: Readonly<Record<string, unknown>>;
  entry?: { pluginId: string; id: string; spot: string; key?: string };
}

// ---- The parts' own props -------------------------------------------------------------------------------------

/** A tab as the row draws it. */
export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  loading?: boolean;
  /** The user holds it in the view: the bot's commands wait. */
  held?: boolean;
  /** The site's own icon (a data: URL), drawn in place of the globe. */
  icon?: string;
}

export type AnnotateTool = "pointer" | "pen" | "box" | "text";

export interface BrowserTabsProps {
  tabs: BrowserTab[];
  active: string | undefined;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew?: () => void;
}

/** The chrome around the live view: back, forward, reload, the address bar, the frame, and the annotate strip. */
export interface BrowserChromeProps {
  tab: BrowserTab | undefined;
  savedAddress?: string;
  /** No page yet, but an address typed opens one (a host's page-less tab): the address line is live without a tab. */
  canOpen?: boolean;
  /** Takes the focus into the address line (once per true), and says so through `onFocused`. */
  focusAddress?: boolean;
  onFocused?: () => void;
  /** Whether the browser's live view is on screen in the frame (the tab is `shown`): nothing then sits under it. */
  live?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onReload?: () => void;
  /** What the user typed in the address bar, on Enter. The container decides what it opens, and says `false` when
   *  it could not, so the typed address stays in the bar to be fixed. */
  onNavigate?: (input: string) => void | boolean | Promise<void | boolean>;
  /** A failure to say in plain words, attached to the bar. */
  error?: string | null;
  /** The live view went to another panel the person used since (ruling R8): the frame holds the tab's last picture,
   *  and using it brings the live view back here. */
  paused?: { picture?: string; onResume: () => void };
  /** The page didn't load: the frame says so with the reason in plain words, and the button asks for the page again. */
  failed?: { reason: string; onRetry: () => void };
  /** The person gives the held tab back to its bot: drawn beside the address bar while the tab is held. */
  onGiveBack?: () => void;
  /** The frame the browser's live view fills; the container measures it. */
  frameRef?: Ref<HTMLDivElement>;
  /** The device the page is shown in. Without it the chrome has no device control and the frame fills the panel. */
  device?: {
    choice: DeviceChoice;
    onKind: (kind: DeviceKind) => void;
    onRotate: () => void;
    /** The size the page lays out at in a device (the frame's own); none while there is no room. */
    size: Viewport | null;
    /** The area the device sits in: the container measures it to fit the device to the panel. */
    stageRef: Ref<HTMLDivElement>;
  };
  /** Who else opens pages here, for the words of an empty page. */
  who?: "agent" | "bot" | "none";
  /** Looks for the session's web servers (an empty page offers it); without it there is no such offer. */
  onDetect?: () => Promise<Found>;
  /** Opens one of them; without it the address goes the way of a typed one. */
  onServer?: (server: FoundServer) => void;
  /** The environment the page runs on, when it isn't this one: what shows here is its live picture. */
  runsOn?: string;
  /** Pointing at a part of the page: the button, and while the person chooses, the picture they choose in. Off without `onStart` (no page
   *  to point at). */
  point?: { onStart?: () => void; onStop: () => void; layer?: PointLayerProps };
  /** The page's menu, at a point of the window; without it (no page) the button is off. */
  onMore?: (at: { x: number; y: number }) => void;
  /** Mark up the page for the bot: point, draw, box or write on it. Not mounted until the API can send marks. */
  annotate?: { tool: AnnotateTool | null; onTool: (tool: AnnotateTool | null) => void };
}
