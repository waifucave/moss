// The frame's line icons: Lucide's (ISC, `LICENSES/lucide-react.txt`), drawn in the text colour around them. 18 px at
// a 1.75 stroke in the bars, 16 px at Lucide's 2 elsewhere: both a 1.3 px line, as the reference app's icons are.
// Decorative: each is hidden from assistive tech, and the control or text beside it carries the meaning.
import { Monitor, Clock, Notebook, FileText, FileSpreadsheet, FileImage, Presentation, AppWindow, Bot, LayoutGrid, PanelLeft, ChevronDown, Ellipsis, FileDiff, Folder, Globe, Maximize2, Minimize2, PanelRight, PanelRightOpen, PencilLine, Plus, Puzzle, SquareTerminal, X, type LucideIcon } from "lucide-react";

function icon(Glyph: LucideIcon, size: number, className = "cl-panel-icon") {
  const Icon = () => <Glyph className={className} size={size} strokeWidth={size >= 18 ? 1.75 : 2} aria-hidden="true" focusable="false" />;
  Icon.displayName = `Icon(${Glyph.displayName ?? "lucide"})`;
  return Icon;
}

export const IconChevronDown = () => <ChevronDown className="cl-window-icon" size={14} strokeWidth={2} aria-hidden="true" focusable="false" />;

// The bar's toggles and the panel headers.
export const IconSession = icon(PanelRight, 18);
export const IconTerminal = icon(SquareTerminal, 18);
export const IconDiff = icon(FileDiff, 18);
export const IconGlobe = icon(Globe, 18);
export const IconFolder = icon(Folder, 18);
export const IconAgent = icon(Bot, 18);
export const IconMore = icon(Ellipsis, 18);
export const IconClose = icon(X, 18);
export const IconExpand = icon(Maximize2, 16);
export const IconCollapse = icon(Minimize2, 16);
export const IconPlugin = icon(Puzzle, 18);
/** The glyph of a panel a plugin adds when it names no icon the shell can draw. */
export const IconOwnPanel = icon(AppWindow, 18);
/** The small mark on a bar button that opens a menu (a plugin that adds several panels). */
export const IconMenuMark = () => <ChevronDown className="cl-panel-toggle__mark" size={8} strokeWidth={2.5} aria-hidden="true" focusable="false" />;
/** The "Other panels" button: more panels than the bar had room for (not the ⋯ of More). */
export const IconOtherPanels = icon(LayoutGrid, 18);
export const IconSidebar = icon(PanelLeft, 18);
export const IconEdit = icon(PencilLine, 18);
/** The bar's one panel button: the whole side panel, shown or hidden. */
export const IconPanel = icon(PanelRightOpen, 18);
/** The tab row's new-tab mark. */
export const IconPlus = icon(Plus, 14, "cl-tab__icon");

/** The fixed first tab's mark: the canvas (the same three blocks the canvas's own switch draws). */
export const IconStart = () => (
  <svg className="cl-tab__icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect width="7" height="5" x="2" y="4" rx="1.5" />
    <rect width="7" height="5" x="15" y="4" rx="1.5" />
    <rect width="7" height="5" x="15" y="15" rx="1.5" />
    <path d="M9 6.5h6M18.5 9v6" />
  </svg>
);
/** A tab's close mark. */
export const IconTabClose = icon(X, 12, "cl-tab__icon");

export const IconScreen = icon(Monitor, 18);
export const IconClock = icon(Clock, 18);
export const IconMemory = icon(Notebook, 18);
export function documentIcon(name: string) {
  const Glyph = /\.(xlsx?|ods|csv)$/i.test(name) ? FileSpreadsheet : /\.(pptx?|odp)$/i.test(name) ? Presentation
    : /\.(jpe?g|png|gif|webp|svg)$/i.test(name) ? FileImage : FileText;
  return <Glyph size={16} aria-hidden="true" />;
}
