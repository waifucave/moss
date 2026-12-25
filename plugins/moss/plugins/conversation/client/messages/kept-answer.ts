// What the person has picked or written on a question or a plan that still waits. Opening another session takes its card off the page, and it comes
// back as they left it. In this window's memory only: gone once it is answered or no longer waits, and when the window goes.
import { useCallback, useEffect, useRef, useState } from "react";
import type { QuestionItem } from "../types";

const kept = new Map<string, unknown>();
/** More questions than ever wait at once; one that ended while its session was closed makes room in the end. */
const MOST = 64;

/** State like `useState`'s, kept for the question `item` of `session` (a call's id is unique only within it). `done`: it is answered. */
export function useKeptAnswer<T>(session: string, item: QuestionItem, initial: () => T): [T, (next: T) => void, done: () => void] {
  const key = `${session}\u0000${item.callId}`;
  const waits = item.state === "pending";
  const over = useRef(false);
  const [now, setNow] = useState<T>(() => (waits && kept.has(key) ? kept.get(key) as T : initial()));
  const done = useCallback(() => { over.current = true; kept.delete(key); }, [key]);
  useEffect(() => { if (!waits) done(); }, [waits, done]);
  const set = (next: T): void => {
    setNow(next);
    if (over.current) return;
    kept.delete(key);
    kept.set(key, next);
    if (kept.size > MOST) kept.delete(kept.keys().next().value!);
  };
  return [now, set, done];
}
