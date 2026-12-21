import { useLayoutEffect, useRef, type CSSProperties } from "react";

// A single choice for both apps. The comparison gallery supplies the same tokens explicitly.
// The owner picked ultra-thin on 2026-12-20 after seeing both.
export const conversationBar = "ultra-thin";
export function conversationChrome(weight: "thin" | "ultra-thin" = conversationBar): CSSProperties {
  return {
    "--cl-reading-width": "728px",
    "--cl-input-width": "768px",
    // The title filter keeps the trace within eight levels even over dark bubbles.
    "--cl-bar-cover": weight === "thin" ? "97%" : "95%",
    "--cl-bar-softness": weight === "thin" ? "20px" : "26px",
    "--cl-bar-edge": weight === "thin" ? "16px" : "9px",
    "--cl-control-weight": weight === "thin" ? "74%" : "52%",
    // Equal neutral lift on the shared plane: (1 - cover) × (1 - contrast).
    "--cl-input-contrast": weight === "thin" ? ".905" : ".915",
  } as CSSProperties;
}

/** The outer composer includes attachments, errors and model controls. Reserve its real
 * height at the end of the log, even when the editor wraps. */
export function useConversationDock(enabled = true, onResize?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dock = ref.current;
    const pane = dock?.parentElement;
    if (!enabled || !dock || !pane || typeof ResizeObserver !== "function") return;
    // At the end the log's own padding clears the entire dock. Keep the
    // input's material but stop filtering an empty strip on every paint.
    // Only crossing the boundary changes style. No React work while scrolling.
    const viewport = ".messages, .cl-conv__viewport";
    const updateEdge = (log: Element) => {
      dock.toggleAttribute("data-dock-clear", log.scrollHeight - log.clientHeight - log.scrollTop <= 1);
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(viewport)) updateEdge(event.target);
    };
    pane.addEventListener("scroll", onScroll, { capture: true, passive: true });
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
      onResize?.();
      const log = pane.querySelector(viewport);
      if (log) updateEdge(log);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock, { box: "border-box" });
    return () => {
      observer.disconnect();
      pane.removeEventListener("scroll", onScroll, true);
      dock.removeAttribute("data-dock-clear");
      pane.style.removeProperty("--cl-input-bottom");
    };
  }, [enabled, onResize]);
  return ref;
}

/** An empty, non-interactive layer at the edge of a floating input. */
export function ConversationEdge() {
  return <div aria-hidden="true" className="cl-conversation-edge" />;
}
