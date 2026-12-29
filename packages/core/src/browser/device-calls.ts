// What puts a phone or a tablet on a page of the MOSS Browser, and takes it off again (`browser.device`, `device-view.ts`).
import type { BrowserDevice } from "@waifucave/moss-protocol";

/** The Chrome a tab says it is, as a number: read from its own user agent. */
const FALLBACK_MAJOR = "140";
export const majorOf = (userAgent: unknown): string => /Chrome\/(\d+)/.exec(typeof userAgent === "string" ? userAgent : "")?.[1] ?? FALLBACK_MAJOR;

/** The three calls that put a device on a page, in order: the desktop panel's `presentCalls`, held to it by a test. */
export function deviceCalls(kind: BrowserDevice["kind"], major: string): [method: string, params: Record<string, unknown>][] {
  const brands = [{ brand: "Not.A/Brand", version: "99" }, { brand: "Chromium", version: major }, { brand: "Google Chrome", version: major }];
  return [
    ["Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }],
    ["Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" }],
    ["Emulation.setUserAgentOverride", {
      userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 ${kind === "phone" ? "Mobile " : ""}Safari/537.36`,
      userAgentMetadata: {
        brands, fullVersionList: brands.map((b) => ({ brand: b.brand, version: `${b.version}.0.0.0` })), fullVersion: `${major}.0.0.0`,
        platform: "Android", platformVersion: "14.0.0", architecture: "", model: "", mobile: kind === "phone",
      },
    }],
  ];
}

/** The calls that take the device off again, for a program that doesn't undo them itself (the headless shell). */
export const DEVICE_RESETS: readonly [string, Record<string, unknown>][] = [
  ["Emulation.setTouchEmulationEnabled", { enabled: false }],
  ["Emulation.setEmitTouchEventsForMouse", { enabled: false }],
  ["Emulation.setUserAgentOverride", { userAgent: "" }],
];
