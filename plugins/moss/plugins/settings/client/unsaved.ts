// Something typed and not kept: Settings stays open for it when the person presses Escape or beside the window, and the field gets the
// focus back. The window itself looks for the same mark (the shell's dialog layer), since Escape may reach it first.

import { useEffect, type RefObject } from "react";

/** Marks a field whose text isn't kept yet. */
export const unsaved = (typed: boolean): { "data-unsaved"?: true } => (typed ? { "data-unsaved": true } : {});

/** In MOSS Code's window a list hangs from its row, and is put away by a press anywhere else (`data-pick-open`: its own button does it itself). */
export function usePressBeside(open: boolean, list: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const press = (e: MouseEvent): void => {
      const on = e.target as Element | null;
      if (on === null || list.current === null || list.current.closest("[data-code-settings]") === null || list.current.contains(on) || on.closest?.('[data-pick-open][aria-expanded="true"]')) return;
      close();
    };
    document.addEventListener("mousedown", press);
    return () => document.removeEventListener("mousedown", press);
  }, [open, list, close]);
}

/** Whether something in `root` is still to be kept; its field then has the focus. */
export function keptOpen(root: HTMLElement | null): boolean {
  const field = root?.querySelector<HTMLElement>("[data-unsaved]") ?? null;
  field?.focus();
  return field !== null;
}
