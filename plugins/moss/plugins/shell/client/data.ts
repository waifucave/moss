// Small hooks for reading the plugin API and the core: a value loaded once (and again when its inputs change), and a
// list kept live by a watch. Each part keeps its own copy, so parts stay independent packages.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { useDrawing } from "@waifucave/moss-plugin-sdk/ui";
import { createContext, useEffect, useState } from "react";

/** Loads a value, and again whenever `deps` change; `undefined` until it arrives. A failed load stays `undefined`. */
export function useLoad<T>(load: (() => Promise<T>) | undefined, deps: readonly unknown[]): T | undefined {
  const [value, setValue] = useState<T | undefined>(undefined);
  const [first, setFirst] = useState(load !== undefined);
  useDrawing(first);
  useEffect(() => {
    let live = true;
    load?.().then(
      (v) => { if (live) { setValue(v); setFirst(false); } },
      () => { if (live) { setValue(undefined); setFirst(false); } },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}

/** A session as the window's list has it, for a tab that goes to one: it knows it before its own read is there. */
export const KnownSessions = createContext<readonly SessionView[] | undefined>(undefined);

/** How a failed listing is asked again: the tries in all and the wait before each; and how long after it was asked a watch's
 *  open must settle to count as late (a retry waits at least 1 s, a first-try open answers in milliseconds). A seam for the unit. */
export const LISTING = { tries: 5, delayMs: (attempt: number): number => 1_000 * 2 ** attempt, lateMs: 1_000 };

/** A list read once, then kept current by a watch that hands over one changed item at a time. A listing that fails is asked
 *  again (the list stays `undefined`, loading, until one answers; after the last failure it is empty). A watch the core could
 *  not open at first (its plugin's connection was not up yet) is opened again by the SDK, which hands the values after that to
 *  the same listener; what happened before it opened was not delivered, so when its open settles after a listing has answered,
 *  the list is read once more (only for a late open: one that settled a second or more after it was asked). What the watch delivered wins over an older listing. */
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
    // `retry`: the first listing is asked again when it fails; the one after a late open is asked once.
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
    const askedAt = Date.now();
    const stop = watch?.(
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
    // The core's watch carries `opened` (a test's plain function has none): it settles once the watch is open. One that took a
    // retry (late) may have missed what happened before it opened: list again then. A first-try open adds no second listing.
    void (stop as { opened?: Promise<void> } | undefined)?.opened?.then(() => { if (live && Date.now() - askedAt >= LISTING.lateMs) list(0, false); }, () => undefined);
    return () => {
      live = false;
      for (const t of timers) clearTimeout(t);
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return items;
}
