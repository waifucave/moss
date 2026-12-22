/** Centre a smaller picture, ignoring up to two pixels of rounding at the edges. */
export function pictureOffset(view: number, picture: number): number {
  const spare = view - picture;
  return spare > 2 ? Math.floor(spare / 2) : 0;
}
