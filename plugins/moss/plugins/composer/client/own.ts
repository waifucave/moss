// What the box holds belongs to one session: the window goes from one to another in the same box (it stays, with its cursor and the buttons plugins add), and
// nothing of the last session's may stand in it, or go with a press.
import { useCallback, useReducer, useRef } from "react";

/** `useState` for the session `of`. Another session has its own; what is set for one that is no longer shown never reaches the one that is: it is dropped, or
 *  with `keep` it is there when the person comes back to it. `first`: what the first session begins with. */
export function useOwn<T>(of: string, initial: T, o: { keep?: true; first?: () => T } = {}): [T, (next: T | ((was: T) => T)) => void] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const all = useRef<Map<string, T> | undefined>(undefined);
  all.current ??= new Map(o.first === undefined ? [] : [[of, o.first()]]);
  const now = useRef(of);
  if (now.current !== of) {
    if (o.keep !== true) all.current.clear();
    now.current = of;
  }
  const keep = o.keep === true;
  const begin = useRef(initial);
  const set = useCallback((next: T | ((was: T) => T)) => {
    if (!keep && now.current !== of) return;
    const was = all.current!.has(of) ? all.current!.get(of)! : begin.current;
    const is = typeof next === "function" ? (next as (was: T) => T)(was) : next;
    if (Object.is(was, is)) return;
    all.current!.set(of, is);
    if (now.current === of) redraw();
  }, [of, keep]);
  return [all.current.has(of) ? all.current.get(of)! : begin.current, set];
}
