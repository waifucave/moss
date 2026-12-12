// What makes the page act like the device the person picked: touch, the mouse acting as touch, and a mobile user agent,
// switched on for the tab this panel's live view shows, and off again when the person goes back to Fit.
//
// Only the tab shown here is ever touched: the app lets these three calls through on that tab alone, and undoes them
// itself when the tab leaves the view (hidden, another tab, the panel gone). So the panel forgets what it sent as soon
// as the tab is not shown here, and sends again when it is. A failed call is said once and never retried.
import { useEffect, useRef } from "react";
import { chromeMajor, deviceUserAgent, type DeviceKind } from "./device";
import type { BrowserApi } from "./types";

type Call = [method: string, params: Record<string, unknown>];

interface Brand {
  brand: string;
  version: string;
}

/** What the panel's own browser says of itself, as far as the client hints need it. */
export interface OwnBrowser {
  userAgent: string;
  brands?: readonly Brand[];
}

/** The panel's own browser, read once from `navigator`. */
export function ownBrowser(): OwnBrowser {
  if (typeof navigator === "undefined") return { userAgent: "" };
  const data = (navigator as { userAgentData?: { brands?: readonly Brand[] } }).userAgentData;
  return { userAgent: navigator.userAgent, ...(data?.brands ? { brands: data.brands } : {}) };
}

/** The client hints a device sends (`Sec-CH-UA-*` and `navigator.userAgentData`): the panel's own brands when it has
 *  them, else a Chromium-style list at the same major; Android; mobile only for a phone, since an Android tablet's
 *  Chrome sends `?0` and has no "Mobile" in its user agent. */
export function deviceMetadata(kind: Exclude<DeviceKind, "fit">, own: OwnBrowser): Record<string, unknown> {
  const major = chromeMajor(own.userAgent);
  const brands: Brand[] = own.brands?.length
    ? own.brands.map((b) => ({ brand: b.brand, version: b.version }))
    : [
        { brand: "Not.A/Brand", version: "99" },
        { brand: "Chromium", version: major },
        { brand: "Google Chrome", version: major },
      ];
  return {
    brands,
    fullVersionList: brands.map((b) => ({ brand: b.brand, version: `${b.version}.0.0.0` })),
    fullVersion: `${major}.0.0.0`,
    platform: "Android",
    platformVersion: "14.0.0",
    architecture: "",
    model: "",
    mobile: kind === "phone",
  };
}

/** The three calls that put a device on a page, in the order they go out. The user agent override carries the client
 *  hints too: there is no fourth call, and the app's undo (an empty user agent) takes both away. */
export function presentCalls(kind: Exclude<DeviceKind, "fit">, own: OwnBrowser): Call[] {
  return [
    ["Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }],
    ["Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" }],
    ["Emulation.setUserAgentOverride", { userAgent: deviceUserAgent(kind, own.userAgent), userAgentMetadata: deviceMetadata(kind, own) }],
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
    const calls = presentCalls(kind, ownBrowser());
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
