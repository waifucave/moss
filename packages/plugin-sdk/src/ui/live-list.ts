// A list of the person's things on every environment, live: read at first, again whenever the engine says it changed, and, while a page shows how
// those of other environments stand, every so often.
import { useEffect, useRef, useState } from "react";
import { useCore } from "./index";

const LOOK_MS = 15_000;

export function useLiveList<T>(method: string, key: string, event: string, looking = false): readonly T[] | undefined {
  const core = useCore();
  const [list, setList] = useState<readonly T[] | undefined>();
  const asking = useRef(false);
  const again = useRef(false);
  useEffect(() => {
    if (!core) return;
    let live = true;
    const read = () => {
      if (asking.current) { again.current = true; return; }
      asking.current = true;
      void ((core.call as (m: string, p: unknown) => Promise<unknown>)(method, {}) as Promise<Record<string, unknown> | undefined>)
        .then((r) => { const got = r?.[key]; if (live) setList(Array.isArray(got) ? (got as T[]) : []); }, () => { if (live) setList((was) => was ?? []); })
        .finally(() => { asking.current = false; if (live && again.current) { again.current = false; read(); } });
    };
    read();
    const off = (core.on as ((e: string, fn: () => void) => () => void) | undefined)?.(event, read);
    const t = looking ? setInterval(() => { if (document.visibilityState !== "hidden") read(); }, LOOK_MS) : undefined;
    return () => { live = false; off?.(); clearInterval(t); };
  }, [core, looking, method, key, event]);
  return list;
}
