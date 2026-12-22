// Where a pointer is on the remote display, in the display's own POINTS from its top-left corner: the computer adds the display's origin, so
// a viewer never needs the desktop's layout. The scale is the display's `width` and `height` in points, never the canvas's pixels (a still
// is half size, a Retina display's picture has two pixels a point).

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A point of the page as a point of the display, brought to the display's edge. A box with no size has no point. */
export function displayPoint(box: Box, display: { width: number; height: number }, clientX: number, clientY: number): { x: number; y: number } | undefined {
  if (!(box.width > 0) || !(box.height > 0) || !(display.width > 0) || !(display.height > 0)) return undefined;
  const x = ((clientX - box.left) / box.width) * display.width;
  const y = ((clientY - box.top) / box.height) * display.height;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  return { x: Math.round(clamp(x, display.width) * 100) / 100, y: Math.round(clamp(y, display.height) * 100) / 100 };
}

/** A DOM wheel turn as the input's pixels. The DOM's positive `deltaY` scrolls down and the computer's wheel scrolls up for a positive
 *  value (the same turn the browser take-over sends), so both are negated; lines and pages become pixels. */
export function wheelPixels(e: { deltaX: number; deltaY: number; deltaMode: number }): { dx: number; dy: number } {
  const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
  const clamp = (v: number) => Math.max(-100_000, Math.min(100_000, v));
  return { dx: clamp(0 - e.deltaX * k) || 0, dy: clamp(0 - e.deltaY * k) || 0 };
}

/** Where the cursor picture goes: it is as large as on the computer, scaled like the view (its width in CSS pixels over the display's width in points),
 *  whatever number of pixels the picture has to a point (`scale`), and its hot spot, in points, lands on the pointer. The transform is applied with its
 *  origin at the picture's top-left corner. A view with no size is unscaled. */
export function cursorTransform(viewCssWidth: number | undefined, displayWidth: number, shape: { hotspot: { x: number; y: number }; scale: number }): string {
  const r = viewCssWidth !== undefined && viewCssWidth > 0 && displayWidth > 0 ? viewCssWidth / displayWidth : 1;
  const n = (v: number) => Math.round(v * 100) / 100;
  return `translate(${n(-shape.hotspot.x * r)}px, ${n(-shape.hotspot.y * r)}px) scale(${n((r / shape.scale) * 1000) / 1000})`;
}
