// A size in the page's own pixels as whole pixels of the screen, rounded up. Where a point isn't a whole number of them (another text size, Windows at 125
// or 150 per cent) the browser gives a frame the nearest whole number, which may be less than it was asked for: the frame's page then ends outside it,
// a rim is cut off, and a sealed button that doesn't show whole takes no press.
import { useEffect, useState } from "react";

const now = (): number => (typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1);

/** `size` where the ratio is whole, else the least size that covers it in whole pixels (a hair over, so that no rounding falls under it). */
export function wholePixels(size: number, ratio: number): number {
  if (size <= 0 || Math.abs(ratio - Math.round(ratio)) < 0.001) return size;
  return (Math.ceil(size * ratio - 0.01) + 0.02) / ratio;
}

/** How many of the screen's pixels a point is, followed as it changes (another text size, a window moved to another screen). */
export function usePixelRatio(): number {
  const [ratio, setRatio] = useState(now);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const read = () => setRatio(now());
    const at = matchMedia(`(resolution: ${ratio}dppx)`);
    at.addEventListener?.("change", read);
    window.addEventListener("resize", read);
    read();
    return () => { at.removeEventListener?.("change", read); window.removeEventListener("resize", read); };
  }, [ratio]);
  return ratio;
}
