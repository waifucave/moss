// What a panel's part says its tab shows (`useTabTitle` in the plugin SDK, through the `setTitle` the shell hands each panel
// part): "Budget.xlsx" in place of "Sheets", the folder a terminal is in. The shell keeps one title per tab and draws it
// as plain text. Anything else a part sends is ignored, and a part that says nothing (or goes) leaves its tab the
// entry's manifest `title`. The icon is never the part's to set: it stays the entry's.
import { useCallback, useRef, useState } from "react";

/** The most UTF-16 code units of a title the tab keeps. */
export const TAB_TITLE_MAX = 256;

/** C0 and C1 controls, line and paragraph separators, and the bidi embeddings, overrides and isolates: a title is
 *  one line of text that reads in its own order. */
const FOLDED = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** A title as the tab draws it: a string's controls folded to spaces, its runs of space made one, trimmed, and cut
 *  to `TAB_TITLE_MAX` (never inside a surrogate pair). Undefined for anything that isn't a string or is blank: the
 *  tab then shows the entry's own title. */
export function cleanTabTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let t = raw.replace(FOLDED, " ").replace(/\s+/g, " ").trim();
  if (t.length > TAB_TITLE_MAX) {
    let end = TAB_TITLE_MAX;
    const last = t.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    t = t.slice(0, end).trimEnd();
  }
  return t === "" ? undefined : t;
}

export interface TabTitles {
  /** The title the part in this view said, if it said one. */
  titleOf(view: string): string | undefined;
  /** The `setTitle` handed to the part in this view: the same function for as long as the view lives, so a part in a frame
   *  is not handed a new callback on every render. */
  setterFor(view: string): (title: unknown) => void;
}

/** The titles the panel's parts said, by view id. */
export function useTabTitles(): TabTitles {
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({});
  const setters = useRef(new Map<string, (title: unknown) => void>());
  const setterFor = useCallback((view: string) => {
    let set = setters.current.get(view);
    if (set === undefined) {
      set = (raw: unknown) => {
        const t = cleanTabTitle(raw);
        setTitles((cur) => {
          if (cur[view] === t) return cur;
          if (t === undefined) {
            const { [view]: _gone, ...rest } = cur;
            return rest;
          }
          return { ...cur, [view]: t };
        });
      };
      setters.current.set(view, set);
    }
    return set;
  }, []);
  return { titleOf: (view) => titles[view], setterFor };
}
