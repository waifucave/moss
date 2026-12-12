// What makes the page act like the device the person picked: touch, the mouse acting as touch, and a mobile user agent,
// switched on for the tab this panel's live view shows, and off again when the person goes back to Fit.
//
// Only the tab shown here is ever touched: the app lets these three calls through on that tab alone, and undoes them
// itself when the tab leaves the view (hidden, another tab, the panel gone). So the panel forgets what it sent as soon
// as the tab is not shown here, and sends again when it is. A failed call is said once and never retried.
import { useEffect, useRef } from "react";
import { deviceUserAgent, type DeviceKind } from "./device";
import type { BrowserApi } from "./types";

type Call = [method: string, params: Record<string, unknown>];

/** The three calls that put a device on a page, in the order they go out. */
export function presentCalls(kind: Exclude<DeviceKind, "fit">, userAgent: string): Call[] {
  return [
    ["Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }],
    ["Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" }],
    ["Emulation.setUserAgentOverride", { userAgent: deviceUserAgent(kind, userAgent) }],
  ];
}

/** Keeps the page of the tab shown here in step with the device chosen for it. `shown` is that tab (none: nothing is
 *  shown here, so nothing is sent). */
export function usePresenting(api: Pick<BrowserApi, "cdp"> | undefined, shown: string | null, kind: DeviceKind, onError: (e: unknown) => void): void {
  const state = useRef<{ applied: { tab: string; kind: DeviceKind } | null; chain: Promise<unknown>; now: { tab: string | null; kind: DeviceKind } }>({
    applied: null,
    chain: Promise.resolve(),
    now: { tab: null, kind: "fit" },
  });
  const errorRef = useRef(onError);
  errorRef.current = onError;

  useEffect(() => {
    const s = state.current;
    // What is true now, for calls already queued: they stop quietly once the tab or the device is another.
    s.now = { tab: shown, kind };
    // The app undid the preview of a tab that left the view, so the panel has nothing to take back for it.
    if (shown === null || (s.applied !== null && s.applied.tab !== shown)) s.applied = null;
    if (!api || shown === null) return;
    // Fit sends nothing: going back to Fit moves the tab out of the view, and the app's hide undoes the preview
    // (apps/desktop/src/main/browser/presenting.ts).
    if (kind === "fit") {
      s.applied = null;
      return;
    }
    if (s.applied?.tab === shown && s.applied.kind === kind) return;
    s.applied = { tab: shown, kind };
    const calls = presentCalls(kind, typeof navigator === "undefined" ? "" : navigator.userAgent);
    s.chain = s.chain
      .then(async () => {
        for (const [method, params] of calls) {
          if (s.now.tab !== shown || s.now.kind !== kind) return;
          await api.cdp(shown, method, params);
        }
      })
      .catch((e) => errorRef.current(e));
  }, [api, shown, kind]);
}
