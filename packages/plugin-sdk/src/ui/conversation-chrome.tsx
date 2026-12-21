import { useLayoutEffect, useRef, type CSSProperties } from "react";

// A single choice for both apps. The comparison gallery supplies the same tokens explicitly.
// The owner picked ultra-thin on 2026-12-20 after seeing both.
export const conversationBar = "ultra-thin";
export function conversationChrome(weight: "thin" | "ultra-thin" = conversationBar): CSSProperties {
  return {
    "--cl-reading-width": "728px",
    "--cl-input-width": "768px",
    // The title filter keeps the trace within eight levels even over dark bubbles.
    "--cl-bar-cover": weight === "thin" ? "97%" : "90%",
    "--cl-bar-softness": weight === "thin" ? "20px" : "26px",
    "--cl-bar-edge": weight === "thin" ? "16px" : "9px",
    "--cl-control-weight": weight === "thin" ? "74%" : "52%",
  } as CSSProperties;
}

/** The outer composer includes attachments, errors and model controls. Reserve its real
 * height at the end of the log, even when the editor wraps. No scroll listener or render. */
export function useConversationDock(enabled = true, onResize?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dock = ref.current;
    const pane = dock?.parentElement;
    if (!enabled || !dock || !pane || typeof ResizeObserver !== "function") return;
    let last = -1;
    let lastBottom = -1;
    const measure = () => {
      const height = dock.offsetHeight;
      // Stop inside the glass. The model row and bottom gutter must never
      // have a second line of text behind them at the viewport boundary.
      const box = dock.querySelector(".composer__box, .cl-composer__box");
      const bottom = box ? box.getBoundingClientRect().bottom - dock.getBoundingClientRect().top : height;
      if (height === last && bottom === lastBottom) return;
      lastBottom = bottom;
      pane.style.setProperty("--cl-input-bottom", bottom + "px");
      last = height;
      pane.style.setProperty("--cl-dock-height", height + "px");
      onResize?.();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock, { box: "border-box" });
    return () => {
      observer.disconnect();
      pane.style.removeProperty("--cl-dock-height");
      pane.style.removeProperty("--cl-input-bottom");
    };
  }, [enabled, onResize]);
  return ref;
}

/** Soften the transcript itself at the dock. The mask varies the blur only,
 * leaving the message colours intact and the jump button clear of the edge. */
export function ConversationEdge() {
  return <div aria-hidden="true" className="cl-conversation-edge" style={{
    display: "var(--cl-edge-display, none)", flex: "none", pointerEvents: "none", position: "relative",
    height: "calc(var(--cl-dock-height, 0px) + 8px)", marginTop: "-8px", marginBottom: "calc(0px - var(--cl-dock-height, 0px))",
    backdropFilter: "blur(14px)",
    maskImage: "linear-gradient(transparent, black 18px)",
  }} />;
}
