/** `<CompletionMenu>` (Phase 3d Task 2) — the popup list the composer renders ABOVE its input box
 *  while slash-command mode (T3: also "@"-file mode) is active. Purely presentational: it takes the
 *  already-filtered `items` and the caller's `selected` index and renders them; ALL key handling
 *  (↑/↓ move selection, tab/enter complete-or-run, esc dismiss) lives in the composer's existing
 *  `useInput` — this component owns no stdin listener of its own (the phase's binding "single actor
 *  per key" rule).
 *
 *  Row budget: at most `maxRows` (default 6) terminal lines, EVER — `bottomBarRows` (app.tsx) bakes
 *  in `min(6, filteredCount)` as the menu's contribution to the pinned bottom bar's JS-computed
 *  height (HARD CONSTRAINT 2 from app.tsx's file doc: never lean on Yoga overflow/wrap for this
 *  region). That means every VISIBLE row here must occupy exactly one terminal line — so overlong
 *  `"{label} — {hint}"` text is hard-truncated (JS, faded at its end) rather than left to wrap.
 *  When there are more matches than `maxRows`, the render window slides to keep `selected` visible
 *  (centered when possible, clamped at the list's edges) rather than always showing the first N.
 *
 *  The selected row is rendered as accent-colored inverse video (matches the composer's own cursor
 *  cell and the theme's `accent`); the hint segment is always dim, selected or not — the same "dim
 *  secondary text" convention `task-list.tsx`/`footer.tsx` already use elsewhere in this app. */

import React from "react";
import { Box } from "ink";
import { MenuWords } from "./fading-text";
import { theme } from "./theme";

export interface CompletionMenuItem {
  label: string;
  hint?: string;
}

export interface CompletionMenuProps {
  items: CompletionMenuItem[];
  selected: number;
  /** Ever-present ceiling on visible rows (the phase's fixed "≤6 rows" contract). */
  maxRows?: number;
  /** Terminal width, for the hard JS truncation described above. Defaults to 80 (matches
   *  `app.tsx`'s own `readCols` fallback) so callers that don't yet thread a live column count
   *  still get a sane truncation point instead of an unbounded string. */
  columns?: number;
}

/** The phase's fixed "≤6 rows" contract, shared as ONE exported constant (T2 review item 4): this
 *  component's default `maxRows` AND the composer's `onMenuRowsChange` math (`min(MAX_MENU_ROWS,
 *  filteredCount)`, which feeds `bottomBarRows`' bar-height model) both read it, so the render
 *  window and the JS-computed pinned-bar height can never drift apart. */
export const MAX_MENU_ROWS = 6;
const DEFAULT_COLUMNS = 80;

/** The first visible index of a `rows`-tall window over `total` items that keeps `selected` inside
 *  it — centered on `selected` when there's room, clamped to `[0, total - rows]` at the edges so the
 *  window never runs off either end of the list. (`total <= rows`: the whole list fits, window is
 *  always 0.) */
function windowStart(selected: number, total: number, rows: number): number {
  if (total <= rows) return 0;
  const centered = selected - Math.floor(rows / 2);
  return Math.max(0, Math.min(centered, total - rows));
}

export function CompletionMenu({ items, selected, maxRows = MAX_MENU_ROWS, columns = DEFAULT_COLUMNS }: CompletionMenuProps) {
  if (items.length === 0) return null;
  const rows = Math.min(maxRows, items.length);
  const start = windowStart(selected, items.length, rows);
  const visible = items.slice(start, start + rows);

  return (
    <Box flexDirection="column">
      {visible.map((item, i) => {
        const idx = start + i;
        const isSelected = idx === selected;
        return (
          <Box key={`${idx}-${item.label}`} flexDirection="row">
            <MenuWords label={item.label} hint={item.hint} columns={columns} selected={isSelected} accent={theme.accent} />
          </Box>
        );
      })}
    </Box>
  );
}
