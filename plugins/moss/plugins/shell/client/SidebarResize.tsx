// The sidebar's width: its edge is a drag handle (`Divider`), as the side panel's is. The width is ONE app-wide value the person sets
// (the shell's `sidebarWidth` setting, a device setting kept across a restart), written once when a drag or a key press ends; with none
// kept, the sidebar is `SIDEBAR_DEFAULT` wide. A kept width is held to what the window leaves room for and never changed by that.
//
// Only the stock sidebar, shown, has the handle: a hidden one has no element, and a plugin that fills the sidebar spot sizes its
// own. Under the narrow-window line (where the panel turns into a drawer) the sidebar keeps its width and has no handle.
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { clampWidth, Divider } from "./Divider";
import { NARROW_WINDOW } from "./PanelResize";
import { S } from "./strings";

/** The plugin setting that keeps the width (a hidden device setting in moss.json). */
export const SIDEBAR_WIDTH_KEY = "sidebarWidth";
/** The sidebar's width when the person has set none (the owner judges it in the pictures: one line to change). */
export const SIDEBAR_DEFAULT = 323;
/** What the default is in a window of 1280 and under, so that the conversation, its overview and a panel's own bars still fit; from there it
 *  grows to `SIDEBAR_DEFAULT` at 1512. A width the person set is only held to the limits. */
export const SIDEBAR_DEFAULT_LEAST = 264;
export const defaultSidebarWidth = (win: number): number =>
  win > 0 ? Math.round(SIDEBAR_DEFAULT_LEAST + (SIDEBAR_DEFAULT - SIDEBAR_DEFAULT_LEAST) * Math.max(0, Math.min(1, (win - 1280) / (1512 - 1280)))) : SIDEBAR_DEFAULT;
/** The least and the most a kept width may be (moss.json holds the same range). */
const KEPT_MIN = 200;
export const SIDEBAR_MAX = 480;
/** The least it is drawn at, whatever is kept: the bell and its dot (90 to 118 after the window's own 80) stand inside its edge. */
export const SIDEBAR_MIN = 208;
/** The sidebar never takes more than this share of the window. */
export const SIDEBAR_MAX_SHARE = 0.4;

/** A stored value as a width, or undefined when it is none (absent, not a number, outside the range). */
export function keptSidebarWidthOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= KEPT_MIN && value <= SIDEBAR_MAX ? Math.round(value) : undefined;
}

/** What the window leaves for the sidebar, `win` wide. */
export function sidebarLimits(win: number): { min: number; max: number } {
  return { min: SIDEBAR_MIN, max: Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(win * SIDEBAR_MAX_SHARE))) };
}

interface Options {
  kept: number | undefined;
  onKeep?: (px: number | undefined) => void;
  root: RefObject<HTMLElement | null>;
  sidebar: RefObject<HTMLElement | null>;
  /** Changes when the sidebar's element comes or goes (the sidebar is hidden or shown): the geometry is read again. */
  rev?: unknown;
}

export interface SidebarResize {
  /** The width the stock sidebar is drawn at: the kept one held to the room, else the default. */
  width: number;
  resizing: boolean;
  handle: ReactNode;
}

export function useSidebarResize({ kept, onKeep, root, sidebar, rev }: Options): SidebarResize {
  const [geo, setGeo] = useState({ win: 0, stock: false });
  useLayoutEffect(() => {
    const els = [root.current, sidebar.current];
    const measure = () => {
      const win = els[0] ? Math.round(els[0].getBoundingClientRect().width) : 0;
      const stock = els[1]?.querySelector(".cl-sidebar") != null;
      setGeo((g) => (g.win === win && g.stock === stock ? g : { win, stock }));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    for (const el of els) if (el) ro.observe(el);
    // The stock sidebar arrives in the spot after the window drew it: watch what the spot holds too.
    const mo = typeof MutationObserver === "function" && els[1] ? new MutationObserver(measure) : undefined;
    if (mo && els[1]) mo.observe(els[1], { subtree: true, childList: true });
    return () => { ro.disconnect(); mo?.disconnect(); };
  }, [root, sidebar, rev]);

  const [width, setWidth] = useState<number | undefined>(kept);
  const latest = useRef<number | undefined>(kept);
  const busy = useRef(false);
  const set = (px: number | undefined) => {
    latest.current = px;
    setWidth(px);
  };
  const [lastKept, setLastKept] = useState(kept);
  if (lastKept !== kept) {
    // Changed elsewhere (another window, or the setting read back after a start): follow it, unless a drag is on.
    setLastKept(kept);
    if (!busy.current) {
      latest.current = kept;
      setWidth(kept);
    }
  }
  const [resizing, setResizing] = useState(false);
  const keep = (px: number | undefined) => {
    busy.current = false;
    setResizing(false);
    onKeep?.(px);
  };

  const limits = geo.win > 0 ? sidebarLimits(geo.win) : undefined;
  // The default is held to the room too: a small window keeps its conversation readable.
  const drawn = limits !== undefined ? clampWidth(width ?? defaultSidebarWidth(geo.win), limits.min, limits.max) : (width ?? SIDEBAR_DEFAULT);
  const offered = limits !== undefined && geo.stock && geo.win >= NARROW_WINDOW && limits.max > limits.min;
  const handle: ReactNode = offered && limits !== undefined ? (
    <Divider
      which="sidebar"
      className="cl-sidebar-resizer"
      label={S.resizeSidebar}
      now={drawn}
      min={limits.min}
      max={limits.max}
      // The sidebar is on the left: the edge moving right makes it wider.
      grows={1}
      from={() => drawn}
      onStart={() => { busy.current = true; setResizing(true); }}
      onMove={set}
      onEnd={(moved) => {
        if (moved) keep(latest.current);
        else { busy.current = false; setResizing(false); }
      }}
      onReset={() => { set(undefined); keep(undefined); }}
    />
  ) : null;
  return { width: drawn, resizing, handle };
}
