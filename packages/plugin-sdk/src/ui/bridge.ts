// The channel between a plugin layer and the app's main process (spec §5.5), as the layer's preload exposes it on
// `window.mossLayer`. Lane E's runtime is both ends: the app's main process (apps/desktop/src/main/ui) answers, and
// the UI API (`index.tsx`) calls. A plugin's components never see it; they use `<Spot>`, the hooks and the plugin
// API.
//
// Every mount is one entry in one place: a document of its own (a frame from the entry's layer, loaded with a
// single-use token the core issued) or a part inside its parent's document (inline, same layer). The main process
// binds each document to its frame, so a layer can only resolve spots its own entries declare and only mount what the
// core chose.
import type { OpenTalk, ShellAccount, ShellApp, ShellState, ShellTarget } from "../api/plugin-api";
import type { SealedLook } from "../api/ui-api";
import type { TokenValue } from "../catalogs/tokens";
import type { StringTable } from "./strings";

export * from "./strings";
export { alertWords } from "./alert-words";
export { stepWords, toldFrom, toldIn, toldWords } from "./notice-words";
export { errorWords, saidBy, saidWords } from "./said-words";
export { windowBackdrops } from "./window-material";

/** Where a part is, as the runtime tells it: the tab (its bot), the surface, the session's kind, the OS, the window's
 *  material, safe mode. */
export interface MountContext {
  bot?: string;
  surface?: string;
  session?: string;
  os: "macos" | "windows" | "linux";
  /** The window's system material behind transparent parts (§86: macOS sidebar vibrancy, Windows 11 acrylic). */
  material: "vibrancy" | "acrylic" | "none";
  safeMode: boolean;
  /** The window the part is in: `narrow` is the shell's own 900px rule (the window is narrower than 900 CSS pixels), kept live
   *  (`useMountContext()` re-renders on the change), so a page can fold its layout the way the shell folds its. */
  window: { narrow: boolean };
  /** The app draws without graphics: what blurs the page beneath it is drawn opaque. Kept live too. */
  opaque?: boolean;
  /** How much larger than usual the window's pages are drawn (MOSS Code's text size): a pixel of the page is this many points of the window. Kept
   *  live too; left out where it is 1. */
  textFactor?: number;
  /** The bots this computer knows, for the default shell until the plugin API's `bots` reaches layers (E-M2). */
  bots?: readonly { id: string; name: string }[];
}

/** A mounted entry, as its document learns it. */
export interface MountInfo {
  mount: string;
  pluginId: string;
  entryId: string;
  /** The `client.entry` export to render; absent for a web or style entry. */
  component?: string;
  spot: string;
  key?: string;
  props: unknown;
  /** The document that placed this part hasn't said its props yet: they come as a message, and the part is drawn then. */
  propsWait?: true;
  /** The part's resolved tokens, by name (its tab's theme, plus what dresses it). */
  tokens: Readonly<Record<string, TokenValue>>;
  context: MountContext;
  /** The plugin's client module, served from this layer's origin; absent for the `moss` layer, whose modules come
   *  with the runtime. */
  module?: string;
  /** The plugin's page is still being built (`module` comes with the document's next load, by itself). */
  preparing?: true;
  /** The plugin's stylesheets, served from this layer's origin. */
  css: readonly string[];
  /** The themes' sheets the core applies in this document, in the stack's order, after the plugin's own (§5.5):
   *  cleaned, each scoped to the part it dresses. */
  sheets?: readonly ThemeSheet[];
  /** The document's root is a bot's tab (its bot), or is dressed by a style entry: the sheets' scopes find it so. */
  tab?: string;
  styled?: boolean;
  /** The document's strings: its plugin's keys (`<top-level id>.…`; `moss.…` for the `moss` layer and the core),
   *  in the user's language (§5.5). */
  strings?: StringTable;
  /** How long a frame of this document's stays away from the screen before it sleeps, when the app sets it (a test or
   *  acceptance build's seam only; the layer's own `SLEEP_AFTER_MS` otherwise). */
  sleepAfterMs?: number;
}

/** A question a bot asked (`AskUserQuestion`), with its text (lane B's `PendingQuestion`). */
export interface PendingQuestion {
  readonly session: string;
  readonly callId: string;
  readonly bot?: string;
  readonly at: number;
  readonly questions: readonly {
    readonly question: string;
    readonly header?: string;
    readonly multiSelect?: boolean;
    readonly options: readonly { readonly label: string; readonly description?: string }[];
  }[];
}

/** Where the user's own words go (lane B's `UserSendTarget`): a bot's main conversation, a session, or a
 *  `pill.target` entry by its ref. */
export type UserSendTarget = { bot: string } | { target: string } | { session: string };

/** One entry of a spot, as its declaring part lists it (lane B's `SpotEntryView`): its ref for `<Spot entry>`, its
 *  plugin, by name too, whether it is the bundled tree's, its key and the spot's own fields. */
export interface SpotEntryView {
  readonly ref: string;
  /** The entry's own id (the ref's part after `#`). */
  readonly id: string;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly bundled: boolean;
  readonly key?: string;
  /** Its place, where its manifest names one. */
  readonly order?: number;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** One sheet the core applies in a document. */
export interface ThemeSheet {
  id: string;
  css: string;
}

/** One thing a spot shows. */
export type SpotItem =
  | {
    kind: "inline";
    mount: string;
    ref: string;
    pluginId: string;
    entryId: string;
    component: string;
    /** Present when the part's tokens differ from its parent's (another tab, or a dressing plugin). */
    tokens?: Readonly<Record<string, TokenValue>>;
    context: MountContext;
    /** The part is a bot's tab (its bot), or is dressed by a style entry: the document's sheets find it so. */
    tab?: string;
    styled?: boolean;
    /** A bot's layout (§5.5), which the runtime draws in place of a component: data only. */
    layout?: LayoutView;
  }
  | {
    kind: "frame";
    mount: string;
    ref: string;
    /** What the person calls it (a panel's title, the app's or the plugin's name): the frame's name for a screen reader, never a tooltip. */
    name?: string;
    pluginId: string;
    entryId: string;
    layer: string;
    /** Empty while the frame sleeps. */
    url: string;
    /** The frame is asleep (far from the screen a while); it wakes rebuilt from the core's state. */
    asleep?: boolean;
    /** The plugin's manifest says `client.isolated`: its frame may be cross-origin isolated (`allow="cross-origin-isolated"`). */
    isolated?: true;
    /** The part is a background part (`app.background`) of a plugin holding `audio`: its frame may play sound with no press (`allow="autoplay"`). */
    autoplay?: true;
    /** A plugin of the frame's own layer holds `microphone`: the frame may open the microphone (`allow="microphone"`). */
    microphone?: true;
  }
  /** A web page entry (§5.5 "Web pages"): an isolated view with its own session, which the core draws over the
   *  place the part reports (`webFrame`). */
  | { kind: "web"; mount: string; ref: string; pluginId: string; entryId: string };

/** A node of a bot's layout as the core hands it to the runtime: sizes as CSS lengths, classes already prefixed with
 *  the plugin's id, images as the core's asset URLs, text in the user's language and markdown as its text. */
export interface LayoutAttrs {
  size?: string;
  min?: string;
  max?: string;
  grow?: number;
  /** Hidden while the window is narrower than this, in CSS pixels. */
  hideBelow?: number;
  className?: string;
  gap?: string;
  padding?: string;
  align?: "start" | "center" | "end" | "stretch";
}

export type LayoutView = LayoutAttrs & (
  | { kind: "row" | "column" | "stack"; children: LayoutView[] }
  | { kind: "tabs"; tabs: { title: string; node: LayoutView }[] }
  | { kind: "spot"; spot: string; key?: string }
  | { kind: "image"; src: string }
  | { kind: "text"; text: string }
  | { kind: "markdown"; markdown: string }
  | { kind: "spacer" }
);

/** What a `<Spot>` shows, as the core resolved it. */
export interface SpotView {
  spot: string;
  key?: string;
  shape: "single" | "list" | "keyed";
  items: readonly SpotItem[];
  /** A hide won, or the user picked nothing: the part shows nothing (Settings can bring it back). */
  hidden: boolean;
  /** Two entries tied up to "the most recently enabled": Settings shows a conflict badge. */
  conflict: boolean;
  /** The spot isn't declared by the part asking, so what would fill it waits (§5.5). */
  undeclared?: boolean;
  /** Something of it is from a layer this document can't frame, so the document is loaded again: what shows here stays as it is until the new one stands there. */
  loadsAnew?: true;
}

/** A session that waits for the person, in the bell's list. `open`: where a press goes (a side chat stands under its session's name). */
export interface WaitingSession { id: string; open: string; title: string; since: number; side?: true; routine?: true }

/** Messages from the main process to a layer document. */
export type LayerMessage =
  /** A frame's props changed in its parent. */
  | { type: "props"; mount: string; props: unknown }
  /** A child frame called one of the callbacks its parent handed it. */
  | { type: "callback"; child: string; id: string; args: unknown[] }
  /** The tokens changed (appearance, accent, theme): by mount, every mount in this document. Each mount's tokens carry `appearance`, `"light"` or `"dark"`: the appearance in effect, never `"system"` (also the CSS variable `--moss-appearance`). */
  | { type: "tokens"; tokens: Readonly<Record<string, Readonly<Record<string, TokenValue>>>> }
  /** The registry or the user's choices changed: resolve every spot again. */
  | { type: "respot" }
  /** The themes' sheets for this document changed (a theme, a style entry, a part placed). */
  | { type: "sheets"; sheets: readonly ThemeSheet[] }
  | { type: "strings"; strings: StringTable }
  /** An event on a plugin's own connection to the core (its subscriptions' `core.event`s), for that plugin's parts. */
  | { type: "api-event"; pluginId: string; method: string; params: unknown }
  /** Questions waiting in any session, with their text: only to a document whose plugin has `conversation.read`. */
  | { type: "questions"; questions: readonly PendingQuestion[] }
  /** The core root only: one of the core's own pages to show over the window (the welcome guide, safe mode's plugin
   *  manager), or none. */
  | { type: "core-page"; page: "welcome" | "plugins" | "key" | null }
  /** The core root only: the engine's notices changed (an add, a seen, a dismiss): the small notices pill reads them again. */
  | { type: "core-notices" }
  /** Root only. Even a corner overlay can invalidate visibility of a sealed frame. */
  | { type: "core-notices-placement"; floating: boolean }
  /** The core root only: the person's own card stands over this window, which is dimmed under it. */
  | { type: "core-dim"; on: boolean }
  /** The core root only: a key's origin or a sign-in changed (key sync): the setup guide's rows read again. */
  | { type: "core-keys" }
  /** The core root only: a card waits in this window (or the old home's copy does): the core's page steps aside, kept as
   *  it is, and is back when none waits. */
  | { type: "core-page-aside"; aside: boolean }
  /** Files the user dropped on this document, as tokens (like a pick's), for a plugin that holds `files`: never paths. */
  | { type: "files-dropped"; grants: readonly { token: string; name: string; kind: "file" | "folder"; access: "read" | "write" | "readwrite"; size?: number }[]; refused?: string }
  /** A child frame's layer stopped; the parent shows a placeholder with a reload. */
  | { type: "child-gone"; child: string; reason: string }
  /** A child frame's document loads again, from this fresh single-use URL (it must frame a layer installed after it
   *  was served). */
  | { type: "child-reload"; child: string; url: string; /** The frame's `allow` flags as main has them now (its item's). */ isolated?: true; autoplay?: true; microphone?: true;
    /** What stood there wasn't the part yet: the frame's height so far says nothing of its own. */ first?: true;
    /** The page that stood there is gone: there is nothing to keep on the screen until the new one has drawn. */ gone?: true }
  /** The window's width class changed (`MountContext.window`), to every frame of the window. */
  | { type: "window"; narrow: boolean; opaque?: boolean; textFactor?: number }
  /** A child frame's content height, for the parent to size it (§5.5: the core sizes the frame). */
  | { type: "child-size"; child: string; height: number }
  /** A document that loads again stands there with all it draws (`reportDrawn`), so it may take the old one's place. `late`: it didn't say so in
   *  time, and takes the place all the same. */
  | { type: "child-drawn"; child: string; late?: true }
  /** This document is loaded again in another: it stays on the screen until that one has drawn, and only the field the person types in goes on. */
  | { type: "leaving" }
  /** A child frame holds unsaved work (`useHoldAwake`), or has none now: while it holds, or a frame under it does, the parent
   *  doesn't put it to sleep (§5.5). `survivesQuit`: every hold at or under it is one whose work comes back by itself, so
   *  nothing is asked before it closes. `kept`: all it would ask about has a copy on this environment; `"older"`: some of it has, or one that is behind it. */
  | { type: "child-hold"; child: string; held: boolean; survivesQuit?: true; kept?: true | "older" }
  /** An act of the window a bot's own frame asked for through `shell.*` (main checked the capability, the user's press and whose tab shows), to the main
   *  window's `moss` shell only. */
  | { type: "shell-act"; act: ShellAct }
  /** The window's shell only: the sessions that are in windows of their own now (each shows there, and not as a tab of this window). */
  | { type: "session-windows"; sessions: readonly string[] }
  /** An acknowledged saved draft, for the other built-in shell displaying this session. */
  | { type: "draft-sent"; session: string; words: string; files: readonly string[] }
  /** The window's shell only: what of a session's side panel floats in a small window now, why this system can't float anything
   *  (`cannot`), and why the last press came to nothing (`problem`). */
  | { type: "floating"; cannot?: string; now?: { session: string; of: PanelFloat }; problem?: string }
  /** The window's shell only: the window is small in a corner now, while an agent works with the screen, or itself again. */
  | { type: "small"; on: boolean }
  /** The window's shell only: whether the engine has notices for the person. The app draws their bell itself; the shell only leaves it room.
   *  `waiting`: while an approval card waits anywhere the app draws nothing over the shell's frame, its bell neither, so MOSS's own shell
   *  draws the bell at that same place, with the sessions that wait for the person. */
  | { type: "notices"; any: boolean; /** One of them hasn't been seen. */ unseen?: true; waiting?: readonly WaitingSession[];
      /** What the person started and has to confirm, placed in this very window: its shell draws them over itself (their cards' ids). */ own?: readonly string[];
      /** Every card of the person's placed in this very window, those of its conversation and a device's too: Settings asks these alone. */ placed?: readonly string[] }
  /** Where the window is now (`ShellState`), to the frames of the plugin whose bot's tab shows that hold `shell.read`. */
  | { type: "shell-state"; state: ShellState }
  /** Which essential handles the shown bot's own controls offer (`shell.provide`), to the `moss` shell only. */
  | { type: "shell-provides"; sidebar: boolean; drag: boolean }
  /** The window got the focus back after the core's own overlay: restore the element that had it (S9). */
  | { type: "focus-returned" }
  /** An app command from the window's shortcuts or menus (open settings, a new chat…), with its arguments
   *  (`open-settings`: `section`, `item`). */
  | { type: "command"; name: string; args?: Readonly<Record<string, string>> }
  /** A surface window's display changed (resolution, arrangement, the menu bar): its environment as it is now. */
  | { type: "surface-environment"; environment: SurfaceEnvironment }
  /** The core asks where a child frame is in this document's viewport (the menu broker); answered by `rectReply`. */
  | { type: "rect-query"; id: string; child: string }
  /** An MCP Apps page's view of a tool call (`<AppView call>`): its content height as the page last said it, or that the page
   *  can't be shown (the tool's text result is what shows then). */
  | { type: "app-view"; session: string; callId: string; height?: number; unavailable?: true; /** Whether it says it can be shown larger. */ can?: boolean; /** It asks for its larger place, or back to its own. */ asks?: "larger" | "back" };


/** What the side panel shows live and can float: a tab of the browser, or another environment's screen. */
export type PanelFloat =
  | { kind: "page"; tab: string }
  | { kind: "screen"; computer: string; display: { id: number; width: number; height: number; os?: "macos" | "windows" | "linux" } };

/** What the app kept of this window (its shell's own data), and of every box: the words, and how many files stood by them. */
export interface KeptHere { window?: unknown; boxes: Record<string, { words: string; files: number; fileIds?: readonly string[]; start?: { computer: string; token: string } | null }> }

/** What a window's shell asks of the app about a session in a window of its own: open it there (a shift-click, a menu's item),
 *  a tab let go after a drag (`outside`: the page saw it end outside its window), bring its window forward, move it back to the
 *  main window, bring the main window forward (at a session, or the start page), or the session window's title. And about what the panel
 *  shows live: float it in a small window above the other apps, or end that. `enlarge`: this window is small while an agent works with the screen, and
 *  the person wants it at its size again. */
export type SessionWindowAsk =
  | { op: "open"; session: string }
  | { op: "drop"; session: string; outside?: boolean }
  | { op: "focus"; session: string }
  | { op: "back"; session: string }
  | { op: "main"; session?: string }
  | { op: "float"; session: string; of: PanelFloat }
  | { op: "unfloat" }
  | { op: "enlarge" }
  | { op: "title"; title: string };

/** An item of a menu the core shows for a part (it crosses frames, so the core draws it): data only. */
export interface MenuItem {
  id?: string;
  label?: string;
  enabled?: boolean;
  checked?: boolean;
  type?: "normal" | "separator" | "checkbox";
  submenu?: MenuItem[];
  /** The place in the app the person's pick of it opens (the capability `shell.control`). */
  opens?: OpenTarget;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a surface window (the pill) asks of the core: to show or hide, its size or its whole place on
 *  the screen, and where it takes clicks (elsewhere clicks pass through to whatever is under it). `bounds` is in screen
 *  CSS pixels and wins over `width` and `height`; the core keeps it on the surface's display (a plugin outside the
 *  `moss` tree, inside the work area and 800 × 600). With neither, the core places the window by its surface (the
 *  pill at the bottom centre). */
export interface SurfaceRequest {
  visible?: boolean;
  width?: number;
  height?: number;
  bounds?: Rect;
  /** In the window's own space. */
  regions?: readonly Rect[];
  /** It rests off the screen: it shows only once the person calls it (its tray line, a tap its manifest asks for), until they put
   *  it away again or it asks for that itself (`away`). Its environment says when it was called (`called`). */
  rests?: boolean;
  /** Where it takes clicks, as a shape: the window cut in `columns` by `rows` equal cells, `cells` one character for each, row by row
   *  from the top left (`1` takes clicks, `0` lets them through). At most 128 a side. Wins over `regions`; null takes it back. */
  mask?: SurfaceMask | null;
  /** The person's press here moves the window until they let go (a surface with `window.moves`). Asked on the press itself. */
  move?: true;
  /** Its size on this display, as a factor of `width` and `height` (0.4 to 3), kept for the display (a surface with `window.moves`). */
  zoom?: number;
  /** It stands on the display's lower edge (on a taskbar or panel; on a Mac behind the Dock): the person slides it along that, and it grows
   *  upward (a surface with `window.moves`). */
  stands?: boolean;
  /** Put away until the person calls it back (its line in the tray), or called back. One that rests off the screen says so when the person is done
   *  with it. */
  away?: boolean;
  /** Also over another app's full screen, and also in pictures and recordings of the screen (a surface with `window.moves`; both off
   *  until asked). */
  overFullScreen?: boolean;
  inPictures?: boolean;
}

/** Where a surface takes clicks, as a grid of cells. */
export interface SurfaceMask {
  readonly columns: number;
  readonly rows: number;
  readonly cells: string;
}

/** Where a surface window lives, as its part reads it (lane G's `SurfaceEnvironment`): the OS, on Linux the display
 *  server, and its display, in screen CSS pixels. `notch` is the camera housing in the display's own coordinates,
 *  null on a display without one (and until the native add-on reads it, E-M2). On Wayland a surface is a normal framed
 *  window the user places, never an overlay. */
export interface SurfaceEnvironment {
  os: "macos" | "windows" | "linux";
  session?: "wayland" | "x11";
  display: { bounds: Rect; workArea: Rect; notch: Rect | null };
  /** The person called up a surface that rests off the screen, and hasn't put it away again. */
  called?: boolean;
  /** A surface with `window.moves`: its size on the display it stands on (`SurfaceRequest.zoom`). */
  zoom?: number;
}

/** A place in the app the core opens on a part's request. */
export type OpenTarget =
  | { kind: "settings"; section?: string; item?: string }
  | { kind: "bot"; bot: string };

/** Data a part offers for a drag to another part, through the core (the drag broker). Text and links are strings. A
 *  file is its place in the folder tree (`{ path }`) and a message its `{ session, seq }`: the core mints the grant from
 *  those alone, so the part that claims a file gets `{ path, name }` and one that claims a message `{ session, seq }`,
 *  and reads either through its own plugin API. */
export interface DragOffer {
  type: "text/plain" | "text/uri-list" | "application/x-moss-file" | "application/x-moss-message";
  data: unknown;
}

/** The drag's data type that carries a grant token from the core. */
export const DRAG_GRANT_TYPE = "application/x-moss-grant";

/** A value handed across a frame's edge in place of a function: the core routes calls back to the parent. */
export interface CallbackMarker {
  "$moss.callback": string;
}

export const CALLBACK_KEY = "$moss.callback";

/** The bridge the preload puts on `window.mossLayer`. */
/** What `shell.*` acts come to, as the shell applies them. */
export type ShellAct =
  | { kind: "sidebar"; collapsed?: boolean }
  | { kind: "panel"; view: string; documentId?: string; to?: "open" | "closed" }
  | { kind: "editor"; bot?: string }
  | { kind: "go"; target: ShellTarget }
  | { kind: "settings"; section?: string };

/** The methods of `PluginApi["shell"]`, as the bridge carries them. */
export const SHELL_READS = ["state", "apps", "account"] as const;
export const SHELL_ACTS = ["openBotEditor", "openPanel", "closePanel", "togglePanel", "setSidebar", "toggleSidebar", "go", "openSettings", "dragWindow", "provide"] as const;
export type ShellMethod = (typeof SHELL_READS)[number] | (typeof SHELL_ACTS)[number];

/** What the window's shell says to the app's log besides its state: the last bar press taken and why a panel last left (ids and fixed words only). */
export interface ShellTrailView { readonly n: number; readonly kind?: string; readonly why?: "press" | "filler" | "pushed" | "plugin"; readonly press?: { readonly id: string; readonly to: "open" | "closed" } }

/** How many tabs the window's shell could close now: the open panel's tabs and the session strip's. The app's key for "close" asks the shell to close one while
 *  either is above 0, and closes the window itself only when both are 0. */
export interface ShellTabCounts { readonly panel: number; readonly sessions: number }

/** The name of the error a call fails with while the engine's side is still starting (the engine's code `not_yet`). Electron hands a page an
 *  error's name and message and nothing else of it, so the name is what carries the code. */
export const NOT_YET_ERROR = "NotYetError";

export interface LayerBridge {
  /** The mount token this document was loaded with, from its URL. */
  readonly token: string | undefined;
  /** Binds this document to its mount, once. */
  describe(): Promise<MountInfo>;
  /** Resolves a spot that the part `mount` (this document's, or an inline part in it) declares. `hints.session` (the
   *  kind of session the part shows, for `when.session`) is heard from the `moss` layer only. `hints.instance` names the `<Spot>`
   *  asking (1 to 64 of `A-Z a-z 0-9 _ -`, kept for the `<Spot>`'s life): each instance's entries get mounts of their own, so a
   *  spot drawn once for each message has one frame for each. A caller that sends none shares one place per entry, as before. */
  resolve(mount: string, spot: string, key?: string, hints?: { session?: string; entry?: string; bot?: string; instance?: string }): Promise<SpotView>;
  /** A spot the part declares, as its entries, in the spot's order. */
  entries(mount: string, spot: string, key?: string, bot?: string, session?: string): Promise<readonly SpotEntryView[]>;
  /** New props for a child frame. */
  setProps(child: string, props: unknown): void;
  /** Calls a callback the parent handed this frame. */
  callback(id: string, args: unknown[]): void;
  /** This frame's content height. */
  reportSize(height: number): void;
  /** Nothing in this frame waits any more for what it shows first (`useDrawing`): said once. */
  reportDrawn?(): void;
  /** This frame holds unsaved work (`useHoldAwake`) or doesn't any more: while it does, its parent doesn't put it to
   *  sleep. `survivesQuit`: the work is on disk and comes back by itself the next time the panel opens, without the person doing anything, so the hold is nothing to ask about before a quit, a restart or a close.
   *  `kept`: it is asked about, but a copy of the work is on this environment and comes back when the page stops, so that isn't told as lost (`"older"`: one that is behind it, which is).
   *  Only the frame's own say, never a child's; absent in a bridge that has no frames of its own. */
  holdAwake?(held: boolean, opts?: { survivesQuit?: true; kept?: true | "older" }): void;
  /** Somebody is typing in this document, or isn't any more (typing.ts): the window isn't loaded anew under them. */
  typing?(on: boolean): void;
  /** Parts no longer shown: their mounts, and everything under them, are dropped. */
  release(mounts: readonly string[]): void;
  /** A fresh URL for a stopped child. For the calling frame itself only its parent gets the URL. */
  reload(child: string): Promise<string | undefined>;
  /** A child frame far from the screen a while goes to sleep; `wake` brings it back with a fresh single-use URL. */
  /** Answers whether it did (`false`: a frame holding unsaved work is not put to sleep); a bridge that answers nothing sleeps it. */
  sleep(child: string): unknown;
  wake(child: string): Promise<string | undefined>;
  /** Answers the core's `rect-query`: the child frame's place in this document's viewport. */
  rectReply(id: string, rect: { x: number; y: number; width: number; height: number } | null): void;
  /** Shows a menu for the part `mount` at a point in this frame; the id picked, or null. */
  menu(mount: string, items: readonly MenuItem[], x: number, y: number): Promise<string | null>;
  /** This document's surface window (only the document a surface window's root placed). */
  surface(request: SurfaceRequest): void;
  /** This document's surface window's environment (only the document a surface window's root placed). */
  surfaceEnvironment(): Promise<SurfaceEnvironment | undefined>;
  /** Opens a place in the main window for the part `mount` (the `moss` tree's parts only, in 1.111.1). */
  open(mount: string, target: OpenTarget): Promise<void>;
  /** Opens an http or https address in the person's browser for the part `mount`, on the person's own press there; true
   *  when it was opened (an app with no such door answers nothing: `useOpenLink` says false). */
  openLink?(mount: string, url: string): Promise<boolean>;
  /** Where the part `mount`'s native view `name` goes (the MOSS Browser's live view): its rect in this document's
   *  viewport, null when it has no place; `used` when the person just used it (ruling R8: the view the person used
   *  last gets the live view). */
  viewFrame(mount: string, name: string, rect: Rect | null, used?: boolean): void;
  /** Where a web page part's view goes, in this document's viewport (null: hidden). Only the document that placed
   *  the web part places its view. */
  webFrame(mount: string, rect: Rect | null): void;
  /** The `moss` layer only: the session the window shows now (null: none), so a desktop notification for it is held
   *  back while the app is in front. */
  activeSession(mount: string, session: string | null): void;
  /** The shell only: the press that just came to the window was on an element that declares `-webkit-app-region: drag`.
   *  Chromium honors the CSS only in the main frame, and the shell is a frame; the core moves the window itself, from its
   *  own sight of the press and the cursor, and only for the shell it mounted in `app.root`. */
  windowDrag(mount: string): void;
  /** The `composer` spot's host callbacks (spec §5.5), for the entry the core mounted there: `models` and `commands`,
   *  and the acting `setModel`, `setOption`, `setLevel`, `interrupt`, `stop` and `runCommand`, each of which counts only inside the user's own
   *  key press or click. `commands`, `runCommand` and `setLevel` are the bundled composer's only. */
  composer(mount: string, op: "models" | "setModel" | "setOption" | "setLevel" | "interrupt" | "stop" | "commands" | "runCommand", args?: unknown): Promise<unknown>;
  /** `PluginApi.shell` from a component: the window's state and apps, or an act of the window's own. Main checks the plugin's capability, that a bot of
   *  the plugin shows its tab, and for an act the user's own key press or click in this frame. */
  shell(mount: string, method: ShellMethod, args?: unknown): Promise<unknown>;
  /** The `moss` shell only: where the window is now (and its sidebar's app buttons); main keeps it for the plugin frames that read it. */
  shellReport(mount: string, report: { state: ShellState; apps: readonly ShellApp[]; account?: ShellAccount; trail?: ShellTrailView; tabs?: ShellTabCounts; /** Something dims the window now: the app takes its bell off it, and the shell draws it. */ dimmed?: boolean }): void;
  /** The window's shell only (the part the core mounted in `app.root`): a session in a window of its own (`SessionWindowAsk`).
   *  Main takes it only from that part of that window, and decides each ask itself (a drop by where the pointer let go). */
  sessionWindow?(mount: string, ask: SessionWindowAsk): void;
  /** The app's own parts only (main checks it): what this window had open and what stands in its boxes, kept on this computer for when a window opens
   *  again (`useKeptHere`). `kept` answers at once, so a window's first frame has it; `keepFile` gives a word for a file the person attached, whose
   *  place only main knows; `keptFiles` reads the files that stood in a box, without those that are gone. */
  kept?(mount: string): KeptHere | undefined;
  sentBox?(mount: string, session: string, words: string, files: readonly string[]): true;
  keep?(mount: string, what: { window: unknown } | { box: string; words: string; files: readonly string[]; folder?: string | null }): void;
  keepFile?(mount: string, file: File | string): Promise<string | undefined>;
  keptFiles?(mount: string, box: string): Promise<{ id: string; file: { name: string; data: Uint8Array } }[]>;
  /** A plugin-API call to the core, on this part's own plugin's connection (the daemon checks it as that plugin). One the engine can't take
   *  yet (its side is still starting; nothing ran) fails as `NOT_YET_ERROR`. */
  api(mount: string, method: string, params?: unknown): Promise<unknown>;
  /** A key press or paste in a terminal's own element (`TerminalApi.input`): the core writes only what it derives
   *  from the input it saw come to the window (a key press's bytes; a paste through the paste door). */
  terminalInput(mount: string, terminalId: string, input: { kind: "key"; key: string } | { kind: "paste" }): Promise<void>;
  /** The user's own words from a `moss` surface's part, inside the key press or click that sends (`useUserSend`):
   *  the core carries them to the daemon as `user.send` only after it saw that input come to this window. */
  userSend(mount: string, to: UserSendTarget, message: { text: string; wait?: true; images?: readonly { mediaType: string; data: Uint8Array }[]; files?: readonly { name: string; data: Uint8Array }[] }): Promise<{ seq?: number }>;
  /** Opens a talk to one session (`useTalk`), inside the key press or click that asks for it, as `userSend` is. */
  talk?(mount: string, session: string, environment?: string): Promise<{ talk: OpenTalk }>;
  /** Offers data for a drag from the part `mount`: a token to put in the drag's `DRAG_GRANT_TYPE`. */
  dragOffer(mount: string, offer: DragOffer): Promise<{ token: string } | { error: string }>;
  /** Claims a dropped grant for the part `mount`. */
  dragClaim(mount: string, token: string): Promise<DragOffer | { error: string }>;
  /** A sealed frame's own single-use URL for the part `mount`: one per sealed element of the card (§5.5). A plugin
   *  with the `approvals` capability places its `<Card>`'s fields and buttons inside iframes from the app's sealed
   *  scheme, which the part can position and style but never read. `option` names the option a button answers;
   *  undefined for a field. */
  sealedFrame(mount: string, cardId: string, element: `field:${string}` | `button:${string}` | "own", look?: SealedLook, tokens?: Readonly<Record<string, TokenValue>>): Promise<string | undefined>;
  /** The person pressed the key that allows a card (Command or Ctrl with Return): asks the app to press that card's `key` button. The app
   *  goes by the press it saw itself come to this frame, and the button by its own checks; a call without one does nothing. */
  cardKey?(mount: string, cardId: string): Promise<boolean>;
  /** What the person wrote to go with their answer to a card, kept by the app until they press one of its buttons; an empty text takes it back. Answers
   *  whether the app has it (false: an answer would go without it). */
  cardNote?(mount: string, cardId: string, text: string): Promise<boolean>;
  /** MCP Apps (`<AppView call>`): where the page of a tool call goes, in this document's viewport (null: hidden). The core
   *  reads the page through the engine and draws it in a view of its own over that place; its answer is the state of the
   *  view now (`pending` until the page is read), and later changes arrive as `app-view` messages. `gone`: its place is no
   *  longer drawn, so a file's page is closed, not kept behind. `larger`: whether
   *  the place is its larger one (undefined: it has none). The answer also has what is known of the page already. Absent: no pages. */
  appView?(mount: string, call: { session: string; callId: string }, rect: Rect | null, gone?: true, larger?: boolean): Promise<{ state: "pending" | "shown" | "hidden"; height?: number; can?: true } | undefined>;
  /** Opens the app's own page for a plugin's OK card the part `mount` places (navigation, never an answer): the card
   *  whole, with its Review (the owner's ruling, 2026-11-13). The user's click only. True when it opened. */
  cardPage?(mount: string, cardId: string): Promise<boolean>;
  onMessage(listener: (message: LayerMessage) => void): () => void;
}

declare global {
  interface Window {
    mossLayer?: LayerBridge;
  }
}
