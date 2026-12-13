// Small hooks for reading the plugin API and the core: a value loaded once (and again when its inputs change), and a
// list kept live by a watch. Each part keeps its own copy, so parts stay independent packages.
import { useEffect, useState } from "react";

/** Loads a value, and again whenever `deps` change; `undefined` until it arrives. A failed load stays `undefined`. */
export function useLoad<T>(load: (() => Promise<T>) | undefined, deps: readonly unknown[]): T | undefined {
  const [value, setValue] = useState<T | undefined>(undefined);
  useEffect(() => {
    let live = true;
    load?.().then(
      (v) => live && setValue(v),
      () => live && setValue(undefined),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}

/** How a failed listing, and a watch that ended or could not open, are asked again: the tries in all, the wait before each,
 *  and how long a watch must have stayed open for its failures to be counted afresh (a seam for the unit). */
export const LISTING = { tries: 5, delayMs: (attempt: number): number => 1_000 * 2 ** attempt, stableMs: 60_000 };

/** A list read once, then kept current by a watch that hands over one changed item at a time. A listing that fails is asked
 *  again (the list stays `undefined`, loading, until one answers; after the last failure it is empty); a watch that ends or
 *  could not open is opened again and the list is read once more after each reopen. What the watch delivered wins over an
 *  older listing. */
export function useLiveList<T>(
  load: (() => Promise<T[]>) | undefined,
  watch: ((listener: (item: T) => void, onRemoved?: (id: string) => void) => () => void) | undefined,
  same: (a: T, b: T) => boolean,
  deps: readonly unknown[] = [],
  /** The id an item goes by: with it, the watch's removals (`onRemoved`) drop the item from the list. */
  idOf?: (item: T) => string,
): T[] | undefined {
  const [items, setItems] = useState<T[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, run: () => void): void => {
      const t = setTimeout(() => { timers.delete(t); if (live) run(); }, ms);
      timers.add(t);
    };
    const watched: T[] = [];
    const merge = (listed: T[]): T[] => [...listed.map((x) => watched.find((w) => same(w, x)) ?? x), ...watched.filter((w) => !listed.some((x) => same(x, w)))];
    // `retry`: the first listing is asked again when it fails; one after a reopen is asked once.
    const list = (attempt: number, retry: boolean): void => {
      load?.().then(
        (v) => live && setItems(merge(v)),
        () => {
          if (!live) return;
          if (retry && attempt + 1 < LISTING.tries) later(LISTING.delayMs(attempt), () => list(attempt + 1, true));
          else if (retry) setItems((cur) => cur ?? merge([]));
        },
      );
    };
    list(0, true);
    let stop: (() => void) | undefined;
    let failures = 0;
    const open = (): void => {
      if (!watch) return;
      const mine = watch(
        (item) => {
          const at = watched.findIndex((w) => same(w, item));
          if (at >= 0) watched[at] = item; else watched.push(item);
          setItems((list) => (list ? (list.some((x) => same(x, item)) ? list.map((x) => (same(x, item) ? item : x)) : [...list, item]) : list));
        },
        idOf === undefined ? undefined : (id) => {
          for (let i = watched.length - 1; i >= 0; i--) if (idOf(watched[i]!) === id) watched.splice(i, 1);
          setItems((list) => list?.filter((x) => idOf(x) !== id));
        },
      );
      stop = mine;
      // The core's watch carries `ended` (a test's plain function has none): it settles when the watch ends or could not open.
      const ended = (mine as { ended?: Promise<string> }).ended;
      const openedAt = Date.now();
      void ended?.then(() => {
        if (!live || stop !== mine) return;
        if (Date.now() - openedAt >= LISTING.stableMs) failures = 0;
        if (failures >= LISTING.tries) return;
        later(LISTING.delayMs(failures++), () => { open(); list(0, false); });
      });
    };
    open();
    return () => {
      live = false;
      for (const t of timers) clearTimeout(t);
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return items;
}
