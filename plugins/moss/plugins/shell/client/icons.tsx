import { iconComponent, MossIcon } from "@waifucave/moss-plugin-sdk/ui";

export const IconChevronDown = iconComponent("chevron-down", 14, "cl-window-icon");
/** The Return key's sign. Drawn on Windows, where the text sign comes from a font of its own: the first time a computer needs that font, the window stood still for
 *  up to 21 s. (The composer draws its own the same.) */
export const returnSign = (windows = typeof navigator !== "undefined" && /win/i.test(navigator.platform)) => (windows ? <svg className="cl-search__sign" width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8.6 1.8v2.4a1.6 1.6 0 0 1-1.6 1.6H1.6M3.7 3.6 1.5 5.8l2.2 2.2" /></svg> : "\u21b5");

// The bar's toggles and the panel headers.
export const IconSession = iconComponent("panel", 18, "cl-panel-icon");
export const IconTerminal = iconComponent("terminal", 18, "cl-panel-icon");
export const IconDiff = iconComponent("file-diff", 18, "cl-panel-icon");
export const IconGlobe = iconComponent("browser", 18, "cl-panel-icon");
export const IconFolder = iconComponent("folder", 18, "cl-panel-icon");
export const IconTasks = iconComponent("layers", 18, "cl-panel-icon");
export const IconSideChat = iconComponent("chats", 18, "cl-panel-icon");
export const IconBack = iconComponent("chevron-left", 20, "cl-panel-icon");
/** The first row's buttons to the place before and the one after. */
export const IconPlaceBack = iconComponent("chevron-left", 20, "cl-panel-icon");
export const IconPlaceForward = iconComponent("chevron-right", 20, "cl-panel-icon");
export const IconAgent = iconComponent("agent", 18, "cl-panel-icon");
export const IconMore = iconComponent("more", 18, "cl-panel-icon");
export const IconClose = iconComponent("close", 18, "cl-panel-icon");
export const IconExpand = iconComponent("expand", 16, "cl-panel-icon");
export const IconCollapse = iconComponent("collapse", 16, "cl-panel-icon");
/** What the panel shows live, in a small window above the other apps. */
export const IconFloat = iconComponent("float", 16, "cl-panel-icon");
export const IconPlugin = iconComponent("plugin", 18, "cl-panel-icon");
/** The glyph of a panel a plugin adds when it names no icon the shell can draw. */
export const IconOwnPanel = iconComponent("window", 18, "cl-panel-icon");
/** The small mark on a bar button that opens a menu (a plugin that adds several panels). */
export const IconMenuMark = iconComponent("chevron-down", 8, "cl-panel-toggle__mark");
/** The "Other panels" button: more panels than the bar had room for (not the ⋯ of More). */
export const IconOtherPanels = iconComponent("grid", 18, "cl-panel-icon");
export const IconProject = iconComponent("project", 18, "cl-panel-icon");
export const IconRoutine = iconComponent("routine", 18, "cl-panel-icon");
export const IconArchive = iconComponent("archive", 18, "cl-panel-icon");
export const IconLibrary = iconComponent("library", 18, "cl-panel-icon");
/** The bell, the size of the app's own (apps/desktop/src/core/notices.ts), whose place it takes. */
export const IconBell = iconComponent("bell", 20, "cl-panel-icon cl-bell__icon");
export const IconSidebar = iconComponent("sidebar", 19.5, "cl-panel-icon");
export const IconEdit = iconComponent("edit", 18, "cl-panel-icon");
/** The bar's one panel button: the whole side panel, shown or hidden. */
export const IconPanel = iconComponent("show-panel", 18, "cl-panel-icon");
/** The tab row's new-tab mark. */
export const IconPlus = iconComponent("plus", 14, "cl-tab__icon");

/** The fixed first tab's mark: the canvas (the same three blocks the canvas's own switch draws). */
export const IconStart = iconComponent("canvas", 16, "cl-tab__icon");
/** A tab's close mark. */
export const IconTabClose = iconComponent("close", 12, "cl-tab__icon");

/** What the search window's rows are. */
export const IconFindSession = iconComponent("code", 18, "cl-panel-icon");
export const IconAction = iconComponent("bolt", 18, "cl-panel-icon");
export const IconGear = iconComponent("gear", 18, "cl-panel-icon");
export const IconNewSession = iconComponent("plus", 18, "cl-panel-icon");
export const IconApp = iconComponent("window", 18, "cl-panel-icon");

export const IconScreen = iconComponent("monitor", 18, "cl-panel-icon");
export const IconClock = iconComponent("clock", 18, "cl-panel-icon");
export const IconMemory = iconComponent("notebook", 18, "cl-panel-icon");
export function documentIcon(name: string, size = 16) {
  const icon = /\.whiteboard$/i.test(name) ? "board" : /\.datapage$/i.test(name) ? "chart"
    : /\.(xlsx?|ods|csv)$/i.test(name) ? "sheet" : /\.(pptx?|odp)$/i.test(name) ? "slides"
    : /\.(jpe?g|png|gif|webp|svg)$/i.test(name) ? "file-image" : "file-text";
  return <MossIcon name={icon} size={size} />;
}
