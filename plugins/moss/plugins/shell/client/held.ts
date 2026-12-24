// What the person holds with the pointer stays under it: a layout the window would change by itself (a card that brings the split back while the
// panel fills the window, its answer that ends that) waits for the release. The app tells the shell of a press anywhere in the window, a plugin's
// frame and the browser's page included (`panel-held`): the shell's own document hears only its own.
import { useEffect, useReducer, useRef } from "react";

export class Held {
  now = false;
  readonly #free = new Set<() => void>();
  set(on: boolean): void {
    if (this.now === on) return;
    this.now = on;
    if (!on) for (const f of [...this.#free]) f();
  }
  /** Calls `f` at each release until the returned function is called. */
  onFree(f: () => void): () => void {
    this.#free.add(f);
    return () => { this.#free.delete(f); };
  }
}

/** `value` as it was when the person took hold, until they let go; at once for another `key` (another session's tab came to the front). */
export function useStill<T>(value: T, held: Held | undefined, key: string): T {
  const shown = useRef({ value, key });
  const [, again] = useReducer((n: number) => n + 1, 0);
  if (held?.now !== true || shown.current.key !== key) shown.current = { value, key };
  const behind = shown.current.value !== value;
  useEffect(() => {
    if (!behind || held === undefined) return;
    if (!held.now) { again(); return; }
    return held.onFree(again);
  }, [behind, held]);
  return shown.current.value;
}
