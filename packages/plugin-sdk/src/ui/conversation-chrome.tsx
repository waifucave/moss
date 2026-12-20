import { useLayoutEffect, useRef, type CSSProperties } from "react";

// A single choice for both apps. The comparison gallery supplies the same tokens explicitly.
// The owner picked ultra-thin on 2026-12-20 after seeing both.
export const conversationBar = "ultra-thin";
export function conversationChrome(weight: "thin" | "ultra-thin" = conversationBar): CSSProperties {
  return {
    "--cl-reading-width": "728px",
    "--cl-input-width": "768px",
    "--cl-bar-cover": weight === "thin" ? "97%" : "92%",
    "--cl-bar-softness": weight === "thin" ? "20px" : "26px",
    "--cl-bar-edge": weight === "thin" ? "16px" : "9px",
    "--cl-control-weight": "72%",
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
    const measure = () => {
      const height = dock.offsetHeight;
      if (height === last) return;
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
    };
  }, [enabled, onResize]);
  return ref;
}

/** Paint a fade, not a second backdrop over the entire dock. When the jump button
 * appears the fade starts one button earlier and reaches the surface before its text. */
export function ConversationEdge() {
  const rise = "var(--cl-edge-rise, 22px)";
  return <div aria-hidden="true" className="cl-conversation-edge" style={{
    display: "var(--cl-edge-display, none)", flex: "none", pointerEvents: "none", position: "relative",
    height: `calc(var(--cl-underlap) + ${rise})`, marginTop: `calc(0px - ${rise})`, marginBottom: "calc(0px - var(--cl-underlap))",
    background: `linear-gradient(transparent, var(--cl-ground) var(--cl-edge-stop, 22px),
      var(--cl-ground) ${rise}, color-mix(in srgb, var(--cl-ground) 96%, transparent) calc(${rise} + 32px), var(--cl-ground))`,
  }} />;
}
