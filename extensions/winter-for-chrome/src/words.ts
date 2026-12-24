// OpenSky for Chrome — what the person reads about the connection, in the toolbar menu, on the button and on the page that opens after
// adding it. MOSS is who works in the browser; OpenSky is this extension's own name. A second app that still connects (an earlier app
// of the same publisher) is served as before and never spoken of by name.
import { PRODUCT_NAME } from "./product";
import type { ExtensionStatus } from "./status";

/** The browser this runs in, as the person calls it (`Connect <browser>` in MOSS's settings), from the names it gives itself. */
export function browserCalled(brands: readonly { brand: string }[] | undefined, brave = false): string {
  if (PRODUCT_NAME.endsWith(" Edge")) return "Edge";
  if (brave) return "Brave";
  const has = (name: string): boolean => (brands ?? []).some((b) => b.brand === name);
  return has("Microsoft Edge") ? "Edge" : has("Vivaldi") ? "Vivaldi" : has("Google Chrome") ? "Chrome" : has("Chromium") ? "Chromium" : "browser";
}

export interface Words {
  title: string;
  line: string;
}

/** `undefined`: the person hasn't said yes in this browser, so nothing connects. */
export function wordsOf(s: ExtensionStatus | undefined, browser: string): Words {
  switch (s?.state) {
    case undefined: return { title: "Let agents in MOSS work in this browser?", line: "They work in tabs of their own, signed in wherever you are signed in, and leave your tabs alone." };
    case "connecting": return { title: "Connecting…", line: "This takes a moment." };
    case "connected": return { title: "Connected", line: "Agents in MOSS can work in this browser, in tabs of their own." };
    case "host-missing": return { title: "Connect it in MOSS", line: `In MOSS on this computer, open Settings, then OpenSky, and turn on “Connect ${browser}”.` };
    case "no-daemon": return { title: "Open MOSS", line: "MOSS isn't open on this computer. This browser connects by itself once it is." };
    case "unverified": return { title: "Not connected", line: "The MOSS on this computer couldn't be verified, so nothing was connected. Update MOSS, then try again." };
    case "mismatch": return { title: "Update needed", line: `MOSS and ${PRODUCT_NAME} no longer fit together. Update the older one.` };
    case "refused": case "unavailable": return { title: "Not connected", line: "MOSS didn't take the connection. This browser tries again by itself." };
  }
}

/** Whether only the person can put it right, so that the button says so. MOSS being closed is nothing wrong. */
export const needsPerson = (s: ExtensionStatus | undefined): boolean => s?.state === "unverified" || s?.state === "mismatch";
