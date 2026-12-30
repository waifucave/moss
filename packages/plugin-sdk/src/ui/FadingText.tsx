import { useLayoutEffect, useRef } from "react";

/** A text leaf only. The mask never surrounds another component or a sealed
 * field. Keep the whole label available when the display has a shorter cap. */
export function FadingText({ text, className, full, cut, lines, color, alert }: {
  text: string;
  className?: string;
  full?: string;
  cut?: boolean;
  lines?: number;
  color?: string;
  alert?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const rtl = node.ownerDocument.defaultView?.getComputedStyle(node).direction === "rtl";
      const overflow = lines ? node.scrollHeight > node.clientHeight : node.scrollWidth > node.clientWidth;
      node.style.maskImage = !overflow && !cut ? "" : lines
        ? "linear-gradient(to bottom, black calc(100% - 1lh), transparent)"
        : `linear-gradient(to ${rtl ? "left" : "right"}, black calc(100% - min(50%, 24px)), transparent)`;
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(node);
    const fonts = node.ownerDocument.fonts;
    fonts?.addEventListener?.("loadingdone", measure);
    return () => { observer?.disconnect(); fonts?.removeEventListener?.("loadingdone", measure); };
  }, [text, cut, lines]);
  return <span ref={ref} dir="auto" className={className} title={full ?? text} role={alert ? "alert" : undefined}
    style={{ color, ...(lines ? { display: "block", overflow: "hidden", maxBlockSize: lines + "lh" } : {}) }}>{text}</span>;
}
