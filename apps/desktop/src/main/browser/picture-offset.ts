/** How a page's picture sits in a view it must fit into whole (a page that runs in another environment's browser, at that page's own size): never larger than itself. */
export function pictureFit(view: { w: number; h: number }, page: { w: number; h: number }): { w: number; h: number; left: number; top: number } {
  const by = page.w > 0 && page.h > 0 ? Math.min(1, view.w / page.w, view.h / page.h) : 1;
  const w = Math.max(1, Math.round(page.w * by)), h = Math.max(1, Math.round(page.h * by));
  return { w, h, left: Math.max(0, Math.floor((view.w - w) / 2)), top: Math.max(0, Math.floor((view.h - h) / 2)) };
}

/** Centre a smaller picture, ignoring up to two pixels of rounding at the edges. */
export function pictureOffset(view: number, picture: number): number {
  const spare = view - picture;
  return spare > 2 ? Math.floor(spare / 2) : 0;
}
