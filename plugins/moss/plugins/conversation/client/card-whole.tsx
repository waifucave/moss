// A card is shown once it is whole. Its words and buttons are frames of the app's own that arrive one by one, each with its size, so a card drawn
// at once stood empty with a blank button and grew under the reader (every time they came back to a session with a card). Until all of them are
// in, nothing of it is seen; it keeps the room it took when it was last here, so nothing around it moves when it comes.
import { CardReadiness } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

/** A card whose frames don't say they are in is shown as it is after this long: someone waits for its answer. */
export const WHOLE_MS = 1_500;
/** What each card took when it was last drawn, the latest ones. */
const rooms = new Map<string, number>();
const ROOMS_KEPT = 50;

export function useWholeCard(cardId: string, waiting: boolean): { section: RefObject<HTMLElement | null>; arriving: boolean; room: number; hold(children: ReactNode): ReactNode } {
  const section = useRef<HTMLElement | null>(null);
  const [whole, setWhole] = useState(false);
  const parts = useRef(new Map<string, boolean>());
  const settle = useCallback(() => {
    const all = [...parts.current.values()];
    // Shown once, it stays: what is opened in it later comes in as it always did.
    if (all.length > 0 && all.every(Boolean)) setWhole(true);
  }, []);
  const readiness = useMemo(() => ({ report: (key: string, ready: boolean) => { parts.current.set(key, ready); queueMicrotask(settle); } }), [settle]);
  useLayoutEffect(() => {
    if (!waiting || whole) return;
    const t = setTimeout(() => setWhole(true), WHOLE_MS);
    return () => clearTimeout(t);
  }, [waiting, whole]);
  // The room it takes is read as it goes.
  useLayoutEffect(() => {
    const el = section.current;
    if (!waiting || !whole || el === null) return;
    return () => {
      const height = el.offsetHeight;
      rooms.delete(cardId);
      if (height > 0) rooms.set(cardId, height);
      for (const old of rooms.keys()) { if (rooms.size <= ROOMS_KEPT) break; rooms.delete(old); }
    };
  }, [cardId, waiting, whole]);
  return { section, arriving: waiting && !whole, room: rooms.get(cardId) ?? 0, hold: (children) => <CardReadiness.Provider value={readiness}>{children}</CardReadiness.Provider> };
}
