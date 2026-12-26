import { windowText } from "./window-text";
// The side panel's width, and the handle on its edge: the shell's own Divider (MOSS Code's: a circle with two chevrons at the
// pointer's height, the whole line highlighted, arrows to move it, a double click for the default), drawn with MOSS's colours
// (window.css). A width a drag or a key press set is kept on this computer (the window's local storage) and the window's CSS
// variable carries it; under the narrow breakpoint the panel lies over the conversation, so no handle is drawn there (window.css).
// The strip of bots has one width, the iPhone's.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { clampWidth, Divider } from "../../../../plugins/moss/plugins/shell/client/Divider";

/** The strip's width (HostRail.swift, `--list-w`). */
export const LIST_WIDTH = 76;
export const PANEL_DEFAULT = 340;
export const PANEL_MIN = 280;
export const PANEL_MAX = 600;
/** The conversation keeps at least this much between the strip and the panel. */
export const CONVERSATION_MIN = 360;
export const PANEL_KEY = "moss.panelWidth";

const kept = (key: string, min: number, max: number): number | undefined => {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : undefined;
  } catch {
    return undefined;
  }
};
const keep = (key: string, px: number | undefined): void => {
  try {
    if (px === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(px));
  } catch {
    // No storage: the width holds until the window reloads.
  }
};

/** The most a column may be in a window this wide, the other one drawn at `other`. */
export function edgeLimits(win: number, other: number, min: number, max: number): { min: number; max: number } {
  return { min, max: Math.max(min, Math.min(max, win - other - CONVERSATION_MIN)) };
}

export interface Edges {
  style: CSSProperties;
  resizing: boolean;
  handles: (panelOpen: boolean) => ReactNode;
}

export function useEdges(): Edges {
  const [panel, setPanel] = useState<number>(() => kept(PANEL_KEY, PANEL_MIN, PANEL_MAX) ?? PANEL_DEFAULT);
  const [win, setWin] = useState<number>(() => window.innerWidth);
  const [resizing, setResizing] = useState(false);
  // What a drag ended on, read when it ends (the state's own value is a render behind).
  const now = useRef(panel);
  now.current = panel;
  useEffect(() => {
    const on = () => setWin(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const p = edgeLimits(win, LIST_WIDTH, PANEL_MIN, PANEL_MAX);
  const handles = (panelOpen: boolean) => panelOpen ? (
    <Divider
      which="panel" className="cl-panel-resizer" label={windowText("moss.bots.resizeTheSidePanel")} now={panel} min={p.min} max={p.max} grows={-1}
      from={() => clampWidth(panel, p.min, p.max)} onStart={() => setResizing(true)} onMove={(w) => { now.current = w; setPanel(w); }}
      onEnd={(moved) => { setResizing(false); if (moved) keep(PANEL_KEY, now.current); }}
      onReset={() => { setResizing(false); keep(PANEL_KEY, undefined); setPanel(PANEL_DEFAULT); }}
    />
  ) : null;
  // Drawn at what the window allows now (a kept width wider than a smaller window's room gives way, and is kept for a wider one).
  return { style: { "--panel-w": `${clampWidth(panel, p.min, p.max)}px` } as CSSProperties, resizing, handles };
}
