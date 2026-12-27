import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// Account's last line: which MOSS this is. The engine's release, and when it is known the time it was built and the commit a dev copy
// runs (`release.status`), so a person can say which one is on this environment. The phones' Settings shows the same.
import { useEffect, useRef, useState } from "react";
import { S } from "./strings";

interface EngineAbout { release: string; builtAt?: number; mark?: string }

/** "Built 23 Dec 2026, 00:48 · lane/x · abc1234"; undefined when neither is known. */
export function builtLine(e: Pick<EngineAbout, "builtAt" | "mark">, locale?: string): string | undefined {
  const at = e.builtAt === undefined ? undefined : new Date(e.builtAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const parts = [at === undefined ? undefined : S.builtAt(at), e.mark].filter((x) => x !== undefined);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function VersionRow({ call }: { call: (() => Promise<unknown>) | undefined }) {
  const latest = useRef(call);
  latest.current = call;
  const [engine, setEngine] = useState<EngineAbout | undefined>(undefined);
  useEffect(() => {
    void latest.current?.().then((r) => { const e = (r as { engine?: EngineAbout } | undefined)?.engine; if (typeof e?.release === "string") setEngine(e); }, () => undefined);
  }, [call !== undefined]);
  if (engine === undefined) return null;
  const built = builtLine(engine, windowLanguage());
  return (
    <div className="cl-settings__row" role="group" aria-label={S.version} data-item="version">
      <div className="cl-settings__text">
        <span className="cl-settings__label">{S.version}</span>
        {built !== undefined ? <span className="cl-settings__detail" data-version-built>{built}</span> : null}
      </div>
      <div className="cl-settings__control"><span className="cl-settings__value" data-version>{engine.release}</span></div>
    </div>
  );
}
