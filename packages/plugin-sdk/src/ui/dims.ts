// What dims the window (Settings, the search, a question over it, a new project, a session's move): each such ground says so while it is there. The app draws
// its bell over the window's frame, where no ground of the window's reaches: the shell reads this and the app hands it the bell meanwhile, so the bell
// lies under the ground like everything beside it.
import { useLayoutEffect, useSyncExternalStore } from "react";

let grounds = 0;
const listeners = new Set<() => void>();
const tell = () => { for (const l of [...listeners]) l(); };
const listen = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };

/** For a ground that dims the whole window (`plugin.moss.scrim` over all of it): it is there while `on`. */
export function useDims(on = true): void {
  useLayoutEffect(() => {
    if (!on) return;
    grounds++;
    tell();
    return () => { grounds--; tell(); };
  }, [on]);
}

/** Whether something dims the window now. */
export function useDimmed(): boolean {
  return useSyncExternalStore(listen, () => grounds > 0, () => false);
}
