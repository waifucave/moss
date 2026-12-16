import type { ReactNode } from "react";

/** One gallery entry: a component in one state. The gallery draws it in a frame `width` wide (880 by
 *  default) and `height` tall (its own height when absent), once per theme. */
export interface Story {
  /** `<part>/<state>`, also the screenshot's file name. */
  id: string;
  title: string;
  /** What to look at. */
  notes?: string;
  width?: number;
  height?: number;
  /** A whole window: drawn on a desktop wallpaper, with the macOS window controls over its corner. */
  desktop?: boolean;
  /** A screen's subject: the selector (or selectors) of what the screen is about, inside the story. shoot.mjs fails the screen when an element is missing,
   *  has no size, or draws nothing (the same test for every screen). */
  subject?: string | readonly string[];
  render: () => ReactNode;
}
