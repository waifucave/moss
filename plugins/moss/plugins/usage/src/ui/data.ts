// Reads `usage.read` for a view, and reads again whenever `usage.watch` says new rows arrived and, while the view stays
// open, once a minute: a plan's window ends, a slow program answers and a day turns with nobody saying so. A read that
// answers after a newer one started is dropped, so a slow answer never overwrites a fresh one, and one that fails takes
// away nothing that was read.

import { useEffect, useRef, useState } from "react";
import type { UsageApi } from "../model/usage";

/** How often a page that stays open reads again. A seam for the tests. */
export const REREAD = { ms: 60_000 };

export interface UsageState<T> {
  data?: T;
  error?: boolean;
}

export function useUsageRead<T>(api: UsageApi, read: (api: UsageApi, opened: boolean) => Promise<T>, key: string): UsageState<T> {
  // A different range or grouping gives the same numbers a different meaning.
  const [state, setState] = useState<UsageState<T> & { key: string; api: UsageApi }>();
  const readRef = useRef(read);
  readRef.current = read;
  /** The first read is the person's opening of the page; every later one is the page's own. */
  const opening = useRef(true);
  useEffect(() => {
    let alive = true;
    let latest = 0;
    const load = () => {
      const n = ++latest;
      const opened = opening.current;
      opening.current = false;
      readRef.current(api, opened).then(
        (data) => alive && n === latest && setState({ key, api, data }),
        () => alive && n === latest && setState((was) => (was?.data !== undefined && was.key === key && was.api === api ? { ...was, error: true } : { key, api, error: true })),
      );
    };
    load();
    const stop = api.watch(load);
    const timer = setInterval(() => { if (!document.hidden) load(); }, REREAD.ms);
    const back = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", back);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      stop();
    };
  }, [api, key]);
  return state?.key === key && state.api === api ? state : {};
}
