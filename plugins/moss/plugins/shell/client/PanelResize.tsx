// The side panel's width: its inner edge is a drag handle (a vertical `separator`). The width is ONE app-wide value the person
// sets (the shell's `panelWidth` setting, a device setting kept across a restart), written once when a drag or a key press ends.
// With none kept, the panel is as the stylesheet draws it (half of what the sidebar leaves, or a layout's `panel.width`); the handle then starts
// from the drawn width. A kept width is clamped to what the window leaves room for and is never changed by the clamp: when the
// window grows again, the kept width returns.
//
// Limits: the panel is at least 320 px wide; in the column it is at most 60% of the area right of the sidebar, and the
// conversation keeps at least 360 px. Where the two don't fit beside the sidebar, and under 720 px whatever stands there, the window shows
// the panel as an overlay drawer (it covers the conversation), whose limits are 320 px up to 92% of the window; where that leaves no room to move (a window under about 350 px),
// the handle is not drawn.
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Divider, DIVIDER_STEP, DIVIDER_STEP_BIG } from "./Divider";
import { S } from "./strings";

/** The plugin setting that keeps the width (a hidden device setting in moss.json). */
export const PANEL_WIDTH_KEY = "panelWidth";
/** The least and the most a kept width may be (moss.json holds the same range). */
export const PANEL_MIN = 320;
export const PANEL_STORE_MAX = 4000;
/** An arrow key moves the edge this far, and with Shift this far. */
export const PANEL_STEP = DIVIDER_STEP;
export const PANEL_STEP_BIG = DIVIDER_STEP_BIG;
/** The conversation never goes below this, and the panel never takes more than this share of the area right of the sidebar. */
export const CONVERSATION_MIN = 360;
export const PANEL_MAX_SHARE = 0.6;
/** The same at another text size: with larger text it is as much of the window as ever, so a panel that stands beside the conversation goes on
 *  standing there; its lines hold fewer words. Smaller text takes nothing off. */
export const conversationMin = (textFactor = 1): number => Math.round(CONVERSATION_MIN / Math.max(1, textFactor));

/** Under this window width, or where the room beside the sidebar can't hold the conversation and the panel at their least, the panel is an overlay
 *  drawer, which may take up to this share of the window. */
export const NARROW_WINDOW = 720;
export const DRAWER_MAX_SHARE = 0.92;

export type PanelMode = "column" | "drawer" | "float" | "sheet";

/** A stored value as a width, or undefined when it is none (absent, not a number, outside the range). */
export function keptWidthOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= PANEL_MIN && value <= PANEL_STORE_MAX ? Math.round(value) : undefined;
}

export interface PanelLimits {
  min: number;
  max: number;
}

/** What the window leaves for the panel: `win` is the window's width and `side` the sidebar's; an overlay (a drawer or a float) is not
 *  held to the conversation's room. */
export function panelLimits(win: number, side: number, overlay: boolean, textFactor = 1): PanelLimits {
  if (overlay) {
    const max = Math.floor(win * DRAWER_MAX_SHARE);
    return { min: Math.min(PANEL_MIN, max), max };
  }
  const area = Math.max(0, win - side);
  return { min: PANEL_MIN, max: Math.max(PANEL_MIN, Math.floor(Math.min(area * PANEL_MAX_SHARE, area - conversationMin(textFactor)))) };
}

export const clampPanelWidth = (px: number, l: PanelLimits): number => Math.round(Math.min(l.max, Math.max(l.min, px)));

interface Options {
  /** The mode the layout asks for (`shape.panel`). */
  shapePanel: PanelMode;
  /** The panel's own element is drawn (a layout that places the panels itself has none). */
  asideShown: boolean;
  /** The kept width, or undefined for the drawn default. */
  kept: number | undefined;
  /** Told the width once a drag or a key press ends (undefined: back to the default). */
  onKeep?: (px: number | undefined) => void;
  root: RefObject<HTMLElement | null>;
  sidebar: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  /** Changes when the sidebar's element comes or goes (the sidebar is hidden or shown): the geometry is read again. */
  rev?: unknown;
  /** How much larger than usual the window's pages are drawn (its text size). */
  textFactor?: number | undefined;
}

export interface PanelResize {
  /** The mode the window draws the panel in: a narrow window turns the column into a drawer. */
  mode: PanelMode;
  /** The width the panel is drawn at when one is kept (clamped), else undefined. */
  width: number | undefined;
  resizing: boolean;
  /** The handle, or null where there is none to draw. */
  handle: ReactNode;
}

export function usePanelResize({ shapePanel, asideShown, kept, onKeep, root, sidebar, panel, rev, textFactor }: Options): PanelResize {
  const [geo, setGeo] = useState({ win: 0, side: 0, panel: 0 });
  useLayoutEffect(() => {
    const els = [root.current, sidebar.current, panel.current];
    const wide = (el: HTMLElement | null) => (el ? Math.round(el.getBoundingClientRect().width) : 0);
    const measure = () => {
      const next = { win: wide(els[0]!), side: wide(els[1]!), panel: wide(els[2]!) };
      setGeo((g) => (g.win === next.win && g.side === next.side && g.panel === next.panel ? g : next));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    for (const el of els) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [asideShown, root, sidebar, panel, rev]);

  // The kept width as this window shows it: a drag or key press changes it at once, and it is told on release.
  const [width, setWidth] = useState<number | undefined>(kept);
  const latest = useRef<number | undefined>(kept);
  const busy = useRef(false);
  const set = (px: number | undefined) => {
    latest.current = px;
    setWidth(px);
  };
  const [lastKept, setLastKept] = useState(kept);
  if (lastKept !== kept) {
    // Changed elsewhere (another window of the same app, or the setting read back after a start): follow it, unless a drag is on.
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
    onKeep?.(px === undefined ? undefined : Math.min(PANEL_STORE_MAX, px));
  };

  const narrow = geo.win > 0 && (geo.win < NARROW_WINDOW || geo.win - geo.side < conversationMin(textFactor) + PANEL_MIN);
  const mode: PanelMode = narrow && shapePanel === "column" ? "drawer" : shapePanel;
  const room = geo.win > 0 && mode !== "sheet" && asideShown ? panelLimits(geo.win, geo.side, mode !== "column", textFactor) : undefined;
  // No room to move (a window about as narrow as the panel's least): no handle, and the width is the drawn default.
  const limits = room !== undefined && room.max > room.min ? room : undefined;
  const drawn = limits !== undefined && width !== undefined ? clampPanelWidth(width, limits) : undefined;

  const current = (): number => {
    if (drawn !== undefined) return drawn;
    const measured = panel.current ? Math.round(panel.current.getBoundingClientRect().width) : 0;
    return limits ? clampPanelWidth(measured || geo.panel, limits) : measured;
  };

  const handle: ReactNode = limits ? (
    <Divider
      which="panel"
      className="cl-panel-resizer"
      label={S.resizePanel}
      now={drawn ?? geo.panel}
      min={limits.min}
      max={limits.max}
      // The panel is on the right: the edge moving left makes it wider.
      grows={-1}
      from={current}
      onStart={() => { busy.current = true; setResizing(true); }}
      onMove={set}
      onEnd={(moved) => {
        if (moved) keep(latest.current);
        else { busy.current = false; setResizing(false); }
      }}
      onReset={() => { set(undefined); keep(undefined); }}
    />
  ) : null;
  return { mode, width: drawn, resizing, handle };
}
