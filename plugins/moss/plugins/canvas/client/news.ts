// "What's new" on the new session page: there after an update, until the person has looked. The version this device last showed is kept in a
// setting of the canvas's; the first start only notes it. An update comes from the release named after its version, whose page says what changed.
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState } from "react";

export const NEWS_SETTING = "newsVersion";
export const releasePage = (version: string): string => `https://github.com/waifucave/moss/releases/tag/v${version}`;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{1,40})?$/;

/** Opens what the new version changed, and is gone then; undefined while there is nothing new. */
export function useNews(call: (method: string, params: unknown) => Promise<unknown>, openLink: (url: string) => Promise<boolean>, on: boolean): (() => void) | undefined {
  const { settings } = usePluginApi();
  const at = useRef({ settings, call });
  at.current = { settings, call };
  const [version, setVersion] = useState<string | undefined>();
  useEffect(() => {
    if (!on) return;
    let live = true;
    void (async () => {
      const [kept, status] = await Promise.all([at.current.settings.get(NEWS_SETTING), at.current.call("update.status", {}) as Promise<{ current?: unknown } | undefined>]);
      const now = status?.current;
      if (!live || typeof now !== "string" || !VERSION.test(now) || kept === now) return;
      if (typeof kept !== "string" || kept === "") await at.current.settings.set(NEWS_SETTING, now);
      else setVersion(now);
    })().catch(() => undefined);
    return () => { live = false; };
  }, [on]);
  const look = useCallback(() => {
    if (version === undefined) return;
    void openLink(releasePage(version)).then((opened) => {
      if (!opened) return;
      setVersion(undefined);
      return at.current.settings.set(NEWS_SETTING, version);
    }).catch(() => undefined);
  }, [version, openLink]);
  return version === undefined ? undefined : look;
}
