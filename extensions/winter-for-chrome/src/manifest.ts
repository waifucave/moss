// OpenSky for Chrome (the folder has the name it had until 1.2.0) — its MV3 manifest, built per flavor by scripts/build.ts.
//  - store: what goes to the Chrome Web Store (publisher yanlingLabs), to the listing it has had since 1.0.0; no `key` (the
//    store assigns the id).
//  - edge: what goes to Edge Add-ons (publisher yanlingLabs) — the store build under the name "OpenSky for Edge" and
//    nothing else (a test holds the two to that); its own store-assigned id, the same hosts.
//  - dev: the unpacked build; its `key` (keys/dev.pub, a public key) fixes its id, and it talks to the dev hosts.
//
// `minimum_chrome_version` is the later of the two browser facts the extension relies on (stated in
// apple/ComputerUse/WinterBrowserHost/PROTOCOL.md): `chrome.debugger` flat child sessions (a `sessionId` in the
// debuggee, for out-of-process iframes) since Chrome 125, and an open native-messaging port keeping an MV3 service
// worker alive since Chrome 105.

export const EXTENSION_VERSION = "1.3.0";
export const MINIMUM_CHROME_VERSION = "125";

/** Exactly these (spine §6.5); a test pins the list. No `cookies`, no content scripts. */
export const PERMISSIONS = ["debugger", "tabs", "tabGroups", "nativeMessaging", "scripting", "storage"] as const;
/** 1.1.0: asked for only from the toolbar popup, on the user's own click, and given back there — never at install, so
 *  an update from 1.0.0 carries no new warning (a new REQUIRED permission with one would disable the extension for
 *  every user until they re-approved it). History and bookmarks are searched read-only; `downloads` saves a file a
 *  page makes itself. A test pins the list. */
export const OPTIONAL_PERMISSIONS = ["history", "bookmarks", "downloads"] as const;
export const HOST_PERMISSIONS = ["<all_urls>"] as const;

export type Flavor = "dev" | "store" | "edge";

export const FLAVORS: readonly Flavor[] = ["dev", "store", "edge"];

/** The app the extension was first made for: its connection goes on as it was. */
export const HOST_NAME: Readonly<Record<Flavor, string>> = { dev: "com.winter.browser.dev", store: "com.winter.browser", edge: "com.winter.browser" };

/** OpenSky's native host, which MOSS puts in place when the person connects this browser there; the port to it opens only after
 *  their yes here (consent.ts). Its manifest lists this extension's ids in `allowed_origins`. */
export const OPENSKY_HOST_NAME: Readonly<Record<Flavor, string>> = { dev: "com.opensky.browser.dev", store: "com.opensky.browser", edge: "com.opensky.browser" };

/** The name the user sees (the manifest, the toolbar, the popup and the status sentences; src/product.ts at run time). */
export const PRODUCT_NAMES: Readonly<Record<Flavor, string>> = { dev: "OpenSky for Chrome", store: "OpenSky for Chrome", edge: "OpenSky for Edge" };

export function extensionManifest(flavor: Flavor, devKey?: string): Record<string, unknown> {
  if (flavor === "dev" && (devKey === undefined || devKey === "")) throw new Error("the dev build needs its manifest key (keys/dev.pub)");
  const icons = { "16": "icons/16.png", "32": "icons/32.png", "48": "icons/48.png", "128": "icons/128.png" };
  return {
    manifest_version: 3,
    name: flavor === "dev" ? `${PRODUCT_NAMES.dev} (Dev)` : PRODUCT_NAMES[flavor],
    short_name: "OpenSky",
    description: "Agents in MOSS work in this browser, in tabs of their own, while you go on in yours. Needs the MOSS app on this computer.",
    version: EXTENSION_VERSION,
    minimum_chrome_version: MINIMUM_CHROME_VERSION,
    permissions: [...PERMISSIONS],
    optional_permissions: [...OPTIONAL_PERMISSIONS],
    host_permissions: [...HOST_PERMISSIONS],
    // Never in private windows: it cannot be enabled there.
    incognito: "not_allowed",
    background: { service_worker: "background.js", type: "module" },
    action: { default_title: PRODUCT_NAMES[flavor], default_popup: "popup.html", default_icon: icons },
    icons,
    ...(flavor === "dev" ? { key: devKey } : {}),
  };
}
