// How many files a session made, beside "Outputs" on the panel's options page: asked while that page shows, from the library.
import type { useCore } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState } from "react";

const MOST = 100;
const AGAIN_MS = 1_000;

/** As the row says it ("8", "100+"); undefined while it isn't known, or there is none. */
export function useMadeCount(core: ReturnType<typeof useCore>, session: string | undefined): string | undefined {
  const [made, setMade] = useState<{ of: string; count: string | undefined } | undefined>();
  useEffect(() => {
    if (core === undefined || session === undefined) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      (core.call("library.list", { session, limit: MOST }) as Promise<{ items: unknown[]; more: boolean; asking: boolean }>).then((r) => {
        if (!live) return;
        setMade({ of: session, count: r.items.length === 0 ? undefined : `${r.items.length}${r.more ? "+" : ""}` });
        if (r.asking) timer = setTimeout(ask, AGAIN_MS);
      }, () => undefined);
    };
    ask();
    return () => { live = false; clearTimeout(timer); };
  }, [core, session]);
  return made !== undefined && made.of === session ? made.count : undefined;
}
