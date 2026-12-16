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
  /** A selector (or selectors) for what the story is ABOUT, inside it. The picture-taker fails the run when an element is missing, has no size, or draws nothing (the same test for every story); every screen story names one. */
  subject?: string | readonly string[];
  render: () => ReactNode;
}
