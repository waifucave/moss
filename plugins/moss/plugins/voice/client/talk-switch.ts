// Whether the person can talk with a session aloud here: the engine's own switch (`talk.list`, `talks_changed`), and their press on it (`talk.allow`).
import { useCore } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState } from "react";

/** `on` is undefined until the engine said, and for one without talks. `failed`: the last press wasn't kept. */
export function useTalkSwitch(): { on: boolean | undefined; failed: boolean; turn(): void } {
  const core = useCore();
  const [on, setOn] = useState<boolean | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (core === undefined) return;
    let live = true, heard = false;
    const off = core.on("talks_changed", (e) => { heard = true; if (live) setOn(e.on === true); });
    void Promise.resolve(core.call("talk.list", {})).then((r: { on?: unknown } | undefined) => { if (live && !heard && typeof r?.on === "boolean") setOn(r.on); }, () => undefined);
    return () => { live = false; off(); };
  }, [core]);
  const turn = (): void => {
    if (core === undefined || on === undefined) return;
    setFailed(false);
    setOn(!on);
    void Promise.resolve(core.call("talk.allow", { on: !on })).catch(() => { setOn(on); setFailed(true); });
  };
  return { on, failed, turn };
}
