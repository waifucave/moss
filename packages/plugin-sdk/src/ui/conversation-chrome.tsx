import { useLayoutEffect, useRef, type CSSProperties } from "react";

// A single choice for both apps. The comparison gallery supplies the same tokens explicitly.
// The owner picked ultra-thin on 2026-12-20 after seeing both.
export const conversationBar = "ultra-thin";
export function conversationChrome(weight: "thin" | "ultra-thin" = conversationBar): CSSProperties {
  return {
    "--cl-input-width": "768px",
    // The live bar and the centre of the input share one tint. Only the
    // input's narrow rim needs the heavier cover at its clipped boundary.
    "--cl-control-weight": "74%",
    "--cl-bar-cover": weight === "thin" ? "97%" : "var(--cl-control-weight)",
    "--cl-bar-softness": weight === "thin" ? "20px" : "38px",
    "--cl-bar-edge": weight === "thin" ? "16px" : "9px",
    "--cl-input-rim-weight": weight === "thin" ? "97%" : "96%",
    "--cl-input-softness": weight === "thin" ? "20px" : "26px",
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
      const top = log.scrollTop;
      pane.toggleAttribute("data-title-clear", top <= 0);
      dock.toggleAttribute("data-dock-clear", log.scrollHeight - log.clientHeight - top <= 1);
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(viewport)) updateEdge(event.target);
    };
    pane.addEventListener("scroll", onScroll, { capture: true, passive: true });
    let observed: Element | null = null;
    let previous = "";
    const clearBox = () => {
      for (const key of ["dock-measured", "edge-left", "edge-right", "edge-top", "box-radius", "box-width", "log-right"]) {
        pane.style.removeProperty("--cl-" + key);
      }
    };
    // One measurement for the transcript and its blurred lower edge. Keep
    // the scrollport full width (including its scrollbar and hit area).
    const measure = () => {
      const log = pane.querySelector(viewport);
      if (observed !== log) {
        if (observed) observer.unobserve(observed);
        observed = log;
        if (log) observer.observe(log);
      }
      const box = dock.querySelector('[data-moss-material="composer"]');
      const input = box?.getBoundingClientRect();
      const radius = box ? getComputedStyle(box).borderTopLeftRadius : "0px";
      const bounds = dock.getBoundingClientRect();
      const area = pane.getBoundingClientRect();
      const left = input ? input.left - area.left : 0;
      const right = input ? area.right - input.right : 0;
      const scrollbar = log instanceof HTMLElement ? log.offsetWidth - log.clientWidth : 0;
      const geometry = [bounds.height, input?.width, input?.height, radius, input ? input.top - bounds.top : 0, left, right, scrollbar].join("/");
      if (geometry !== previous) {
        previous = geometry;
        // End the log at the input, before the model and permission row.
        pane.style.setProperty("--cl-input-bottom", (input ? input.bottom - bounds.top : 0) + "px");
        if (input) {
          pane.style.setProperty("--cl-dock-measured", "yes");
          pane.style.setProperty("--cl-edge-left", left + "px");
          pane.style.setProperty("--cl-edge-right", right + "px");
          pane.style.setProperty("--cl-edge-top", input.top - bounds.top + "px");
          pane.style.setProperty("--cl-box-radius", radius);
          pane.style.setProperty("--cl-box-width", input.width + "px");
          pane.style.setProperty("--cl-log-right", Math.max(0, right - scrollbar) + "px");
        } else clearBox();
        onResize?.();
      }
      if (log) updateEdge(log);
    };
    const observer = new ResizeObserver(measure);
    // The pane can grow while the input is capped, and Code can change
    // padding to shift the conversation towards the centre of the window.
    observer.observe(pane);
    observer.observe(dock);
    measure();
    return () => {
      observer.disconnect();
      pane.removeEventListener("scroll", onScroll, true);
      pane.removeAttribute("data-title-clear");
      dock.removeAttribute("data-dock-clear");
      pane.style.removeProperty("--cl-input-bottom");
      clearBox();
    };
  }, [enabled, onResize]);
  return ref;
}

/** An empty, non-interactive layer at the edge of a floating input. */
export function ConversationEdge() {
  return <div aria-hidden="true" className="cl-conversation-edge" />;
}
