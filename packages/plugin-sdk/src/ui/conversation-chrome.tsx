import { useLayoutEffect, useRef, type CSSProperties } from "react";

// A single choice for both apps. The comparison gallery supplies the same tokens explicitly.
// The owner picked ultra-thin on 2026-12-20 after seeing both.
export const conversationBar = "ultra-thin";
export function conversationChrome(weight: "thin" | "ultra-thin" = conversationBar): CSSProperties {
  return {
    "--cl-reading-width": "728px",
    "--cl-input-width": "768px",
    // The title filter keeps the trace within eight levels even over dark bubbles.
    "--cl-bar-cover": weight === "thin" ? "97%" : "96%",
    "--cl-bar-softness": weight === "thin" ? "20px" : "26px",
    "--cl-bar-edge": weight === "thin" ? "16px" : "9px",
    "--cl-control-weight": "74%",
    // Equal neutral lift on the shared plane: (1 - cover) × (1 - contrast).
    "--cl-input-contrast": weight === "thin" ? ".905" : ".874",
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
      const box = dock.querySelector('[data-moss-material="composer"]');
      const input = box?.getBoundingClientRect();
      const bounds = dock.getBoundingClientRect();
      const bottom = input ? input.bottom - bounds.top : height;
      // The input can be narrower than its scrollport, off centre beside a
      // panel, or below attachments. Match the empty blur layer to the box,
      // never to the full dock. Its margins must net to zero in the column.
      const edge = dock.previousElementSibling;
      if (box && input && edge instanceof HTMLElement && edge.classList.contains("cl-conversation-edge")) {
        const area = pane.getBoundingClientRect();
        edge.style.setProperty("--cl-edge-left", input.left - area.left + "px");
        edge.style.setProperty("--cl-edge-right", area.right - input.right + "px");
        edge.style.setProperty("--cl-edge-top", input.top - bounds.top + "px");
        edge.style.setProperty("--cl-edge-radius", getComputedStyle(box).borderBottomLeftRadius);
      }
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
    // Observe the available width too. The centred dock stops growing at
    // its maximum width, and Code can change its padding to shift the axis.
    observer.observe(pane);
    observer.observe(dock);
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
