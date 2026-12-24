// OpenSky for Chrome — the person's yes. Nothing connects to MOSS in this browser before it.
//  - Adding the extension is that yes: whoever adds it adds it for this, and its page opens at once and says how it stands.
//  - Someone who has had it since before 1.3.0 added it for another app. They are asked once, on the same page, and nothing connects
//    until they say yes there or in the toolbar menu. Who already chose (the switch of 1.2.0, on or off) is not asked again.
import type { ChromeApi } from "./chrome-api";

/** storage.local: true once the person said yes, false once they said no. */
export const CONSENT_KEY = "openskyConsent";
/** storage.local: the page has asked someone who had the extension before. */
export const ASKED_KEY = "openskyAsked";

/** Why the worker starts: added now, updated, or the browser started. */
export type Began = "install" | "update" | "startup";

/** What a beginning asks for: the yes that adding it is, or the page that asks. `allow` keeps the yes. A page that can't open (no
 *  window yet) asks at the next start. */
export async function begin(chrome: Pick<ChromeApi, "storage" | "openPage">, why: Began, allow: () => Promise<void>): Promise<void> {
  const kept = await chrome.storage.local.get([CONSENT_KEY, ASKED_KEY]);
  if (typeof kept[CONSENT_KEY] === "boolean") return;
  if (why === "install") {
    const yes = allow();
    await chrome.openPage();
    await yes;
    return;
  }
  if (kept[ASKED_KEY] === true) return;
  await chrome.openPage();
  await chrome.storage.local.set({ [ASKED_KEY]: true });
}
