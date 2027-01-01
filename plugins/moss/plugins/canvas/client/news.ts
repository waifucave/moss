// "What's new" on the new session page: there after MOSS updated itself, until the person has looked. The app knows which release it was and
// opens that one's page (`app.news`, `app.openNews`); a MOSS with no release behind it has nothing new.
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { S } from "./strings";
import { useCallback, useEffect, useRef, useState } from "react";

/** Opens what the new version changed, and is gone then; undefined while there is nothing new. */
export function useNews(call: (method: string, params: unknown) => Promise<unknown>, on: boolean): (() => Promise<void>) | undefined {
  const ask = useRef(call);
  ask.current = call;
  const [any, setAny] = useState(false);
  useEffect(() => {
    if (!on) return;
    let live = true;
    ask.current("app.news", {}).then((r) => { if (live) setAny((r as { any?: unknown } | undefined)?.any === true); }, () => undefined);
    return () => { live = false; };
  }, [on]);
  const look = useCallback(async () => {
    try {
      await ask.current("app.openNews", {});
      setAny(false);
    } catch (e) {
      const why = errorWords(e);
      throw new Error(/^\p{Lu}.*\.$/u.test(why) ? why : S.newsFailed);
    }
  }, []);
  return any ? look : undefined;
}
