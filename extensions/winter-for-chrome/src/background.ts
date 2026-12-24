// OpenSky for Chrome — the service worker. It binds the real `chrome.*` to the extension's pieces, once for each of the two apps it
// serves: a controller (the app's requests and the browser's events) and a native port to that app's own host; and the toolbar status.
//  - OpenSky, which MOSS brings: its port opens only after the person's yes (consent.ts).
//  - The app the extension was first made for, over `winter-browser-host`: served as before, and spoken of only while it is connected.
import type { ChromeApi, ChromePort, MessageSender } from "./chrome-api";
import { HostConnection } from "./connection";
import { ExtensionController, OPENSKY_CLIENT, WINTER_CLIENT } from "./controller";
import { SECOND_CLIENT_FEATURES } from "./protocol";
import { ASKED_KEY, begin, CONSENT_KEY, type Began } from "./consent";
import { StatusBoard } from "./status";
import { browserCalled, wordsOf } from "./words";

/** The native-messaging host this build talks to: `com.winter.browser` (store) or `com.winter.browser.dev` (dev). Set by
 *  scripts/build.ts. */
declare const __WINTER_HOST_NAME__: string;
/** opensky's host: `com.opensky.browser` (store) or `com.opensky.browser.dev` (dev). Set by scripts/build.ts. */
declare const __OPENSKY_HOST_NAME__: string;
// The real extension API, typed only as far as `ChromeApi` needs.
declare const chrome: any;

const api: ChromeApi = {
  runtimeId: chrome.runtime.id as string,
  extensionVersion: chrome.runtime.getManifest().version as string,
  lastError: () => chrome.runtime.lastError?.message as string | undefined,
  tabs: {
    get: (tabId) => chrome.tabs.get(tabId),
    query: (q) => chrome.tabs.query(q),
    create: (p) => chrome.tabs.create(p),
    remove: (tabId) => chrome.tabs.remove(tabId),
    discard: (tabId) => chrome.tabs.discard(tabId),
    group: (p) => chrome.tabs.group(p),
    ungroup: (tabIds) => chrome.tabs.ungroup(tabIds),
    // The one property `tabs.update` is ever given here (it can't activate or move anything with only this).
    setMuted: async (tabId, muted) => { await chrome.tabs.update(tabId, { muted }); },
    // The sign-in hand-off's one door (the only activation of a tab an app works in; `tabs.present` alone).
    bringForward: async (tabId, windowId) => {
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(windowId, { focused: true });
    },
    onRemoved: chrome.tabs.onRemoved,
    onActivated: chrome.tabs.onActivated,
    onUpdated: chrome.tabs.onUpdated,
  },
  tabGroups: {
    get: (groupId) => chrome.tabGroups.get(groupId),
    update: (groupId, p) => chrome.tabGroups.update(groupId, p),
    query: (q) => chrome.tabGroups.query(q),
    onRemoved: chrome.tabGroups.onRemoved,
  },
  windows: {
    getLastFocused: (q) => chrome.windows.getLastFocused(q),
    getAll: (q) => chrome.windows.getAll(q),
  },
  debugger: {
    attach: (target, version) => chrome.debugger.attach(target, version),
    detach: (target) => chrome.debugger.detach(target),
    sendCommand: (target, method, params) => chrome.debugger.sendCommand(target, method, params),
    onEvent: chrome.debugger.onEvent,
    onDetach: chrome.debugger.onDetach,
  },
  scripting: {
    executeScript: (i) => chrome.scripting.executeScript(i),
  },
  storage: {
    local: { get: (keys) => chrome.storage.local.get(keys), set: (items) => chrome.storage.local.set(items) },
    session: { get: (keys) => chrome.storage.session.get(keys), set: (items) => chrome.storage.session.set(items) },
  },
  action: {
    setBadgeText: (p) => chrome.action.setBadgeText(p),
    setBadgeBackgroundColor: (p) => chrome.action.setBadgeBackgroundColor(p),
    setTitle: (p) => chrome.action.setTitle(p),
    setPopup: (p) => chrome.action.setPopup(p),
    onClicked: chrome.action.onClicked,
  },
  runtime: {
    connectNative: (application) => chrome.runtime.connectNative(application) as ChromePort,
    onMessage: chrome.runtime.onMessage,
  },
  permissions: {
    contains: (p) => chrome.permissions.contains(p),
    onAdded: chrome.permissions.onAdded,
    onRemoved: chrome.permissions.onRemoved,
  },
  // Read when needed: each API exists only while its optional permission is granted. History and bookmarks are bound
  // to their read-only members alone.
  optional: () => ({
    ...(chrome.history === undefined ? {} : { history: { search: (q: unknown) => chrome.history.search(q) } }),
    ...(chrome.bookmarks === undefined ? {} : {
      bookmarks: {
        search: (q: string) => chrome.bookmarks.search(q),
        getRecent: (n: number) => chrome.bookmarks.getRecent(n),
        get: (id: string) => chrome.bookmarks.get(id),
      },
    }),
    ...(chrome.downloads === undefined ? {} : {
      downloads: {
        search: (q: unknown) => chrome.downloads.search(q),
        erase: (q: unknown) => chrome.downloads.erase(q),
        cancel: (id: number) => chrome.downloads.cancel(id),
        onCreated: chrome.downloads.onCreated,
        onDeterminingFilename: chrome.downloads.onDeterminingFilename,
        onChanged: chrome.downloads.onChanged,
      },
    }),
  }),
  randomUUID: () => crypto.randomUUID(),
  openPage: async () => { await chrome.tabs.create({ url: chrome.runtime.getURL("page.html") }); },
};

const log = (line: string): void => console.log(`[opensky] ${line}`);
const brands = (navigator as unknown as { userAgentData?: { brands?: { brand: string }[] }; brave?: unknown });
const browser = browserCalled(brands.userAgentData?.brands, brands.brave !== undefined);
const status = new StatusBoard(api, browser);
let connection: HostConnection | undefined;
let openskyConnection: HostConnection | undefined;
// Each controller refuses, and leaves out of what it lists, the tabs the other one holds.
const controller: ExtensionController = new ExtensionController(api, {
  notify: (method, params) => connection?.notify(method, params),
  onDriven: (count) => status.setDriven(count, WINTER_CLIENT.id),
  onWaiting: (count) => status.setWaiting(count),
  onNeeds: (needs) => status.setNeeds(needs.length),
  foreignTab: (tabId) => opensky.heldTab(tabId),
  foreignGroup: (groupId) => opensky.ownsGroup(groupId),
  log: (line) => log(`the other app: ${line}`),
});
const opensky: ExtensionController = new ExtensionController(api, {
  client: OPENSKY_CLIENT,
  notify: (method, params) => openskyConnection?.notify(method, params),
  onDriven: (count) => status.setDriven(count, OPENSKY_CLIENT.id),
  foreignTab: (tabId) => controller.heldTab(tabId),
  foreignGroup: (groupId) => controller.ownsGroup(groupId),
  log,
});
connection = new HostConnection(api, controller, status.other, { hostName: __WINTER_HOST_NAME__, log: (line) => log(`the other app: ${line}`) });
openskyConnection = new HostConnection(api, opensky, status.moss, {
  hostName: __OPENSKY_HOST_NAME__, instanceKey: "openskyInstanceId", peer: OPENSKY_CLIENT.name, features: SECOND_CLIENT_FEATURES, browser, log,
});

/** The person's yes: what they said in this worker's life, else what was kept. */
let allowed: boolean | undefined;
/** OpenSky's controller failed to start (its record may not be loaded, leftover debuggers not detached): its port is
 *  never opened in this worker, whatever was said. */
let openskyBroken = false;

const consentRead = api.storage.local.get([CONSENT_KEY]).then((kept) => { allowed ??= kept[CONSENT_KEY] === true; }, () => undefined);

// Both controllers start (each one's listeners, its record of its tabs, and the debuggers a previous worker left attached
// for it detached). The other app's port opens once its controller has started and OpenSky's RECORD is loaded (so it can tell
// OpenSky's tabs from the user's; tabs OpenSky is still detaching count as OpenSky's) — never waiting on OpenSky's
// detaching. Every change to OpenSky's port — the start-up connect, the yes and its end — runs in one chain
// that begins only after BOTH have fully started, in order, so a no can never lose to a connect already
// on its way, and OpenSky never connects before either record is loaded.
const winterStarted = controller.start();
const openskyStarted = opensky.start();
let openskyQueue: Promise<void> = Promise.allSettled([winterStarted, openskyStarted]).then(([, o]) => {
  if (o.status === "rejected") openskyBroken = true;
});
function openskyStep(step: () => Promise<void>): Promise<void> {
  const next = openskyQueue.then(step);
  openskyQueue = next.catch((err: unknown) => log(err instanceof Error ? err.message : String(err)));
  return next;
}

/** The person's yes opens OpenSky's port; their no closes it and gives its tabs back to them. It is kept, and shown, at once; the port
 *  follows what they said last. */
async function allow(yes: boolean): Promise<void> {
  allowed = yes;
  await api.storage.local.set({ [CONSENT_KEY]: yes, [ASKED_KEY]: true });
  return openskyStep(async () => {
    if (allowed) {
      if (openskyBroken) throw new Error("OpenSky could not start in this browser: reload the extension");
      opensky.reopen();
      openskyConnection?.start();
    } else {
      await openskyConnection?.stop();
      await opensky.disown();
      status.moss.clear();
    }
  });
}

/** A message from the extension's own menu or page: the only two places that carry the person's yes. (A content script's `url` is the web
 *  page's, never one of these.) */
const fromOwnPage = (sender: MessageSender): boolean =>
  typeof sender.url === "string" && ["popup.html", "page.html"].some((page) => sender.url!.split(/[?#]/)[0] === `chrome-extension://${api.runtimeId}/${page}`);

// Listeners are registered synchronously at the top level (an MV3 worker woken by an event must find them).
// The worker must also START with the browser — an MV3 worker runs only for an event it listens to, so without these a
// browser restart would leave the extension asleep (and MOSS unable to reach it) until some tab closed. They also
// tell the controllers WHY it started: after a browser start the agent-tab record is stale and is cleared; after an
// update of the extension it still describes open tabs and is kept. And they are when the person's yes is given or asked for.
function began(kind: "install" | "update" | "startup", asks: Began | undefined): void {
  controller.noteLaunch(kind);
  opensky.noteLaunch(kind);
  if (asks !== undefined) void begin(api, asks, () => allow(true)).catch((err: unknown) => log(`its page didn't open: ${err instanceof Error ? err.message : String(err)}`));
}
chrome.runtime.onStartup.addListener(() => began("startup", "startup"));
chrome.runtime.onInstalled.addListener((details: { reason?: string }) => {
  if (details.reason === "update") began("update", "update");
  else if (details.reason === "chrome_update") began("startup", undefined);
  else began("install", details.reason === "install" ? "install" : undefined);
});
api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (typeof message !== "object" || message === null || sender.id !== api.runtimeId) return undefined;
  // A wake watcher in a tab's top frame (the extension's own isolated world): an event to relay, or its heartbeat.
  if (controller.watchMessage(message, sender, sendResponse)) return undefined;
  if (!fromOwnPage(sender)) return undefined;
  const m = message as { type?: unknown; tabId?: unknown; done?: unknown; allowed?: unknown };
  if (m.type === "status") {
    void consentRead.then(() => {
      const s = allowed ? status.moss.get() ?? { state: "connecting" as const } : undefined;
      sendResponse({
        state: s?.state ?? "off", ...wordsOf(s, browser), waiting: controller.waitingTabs(), driven: status.drivenTabs(),
        needs: controller.neededPermissions(), other: status.other.get()?.state === "connected",
      });
    });
    return true;
  }
  if (m.type === "userDone" && typeof m.tabId === "number" && typeof m.done === "boolean") {
    // The menu's Done / Stop waiting for a tab an agent handed to the user.
    sendResponse({ ok: controller.userDone(m.tabId, m.done) });
  } else if (m.type === "stopDriven") {
    // The menu's Stop, while a hand-off keeps the button a menu: every client's driven tabs.
    const one = controller.stopDriven();
    const other = opensky.stopDriven();
    sendResponse({ ok: one || other });
  } else if (m.type === "allow" && typeof m.allowed === "boolean") {
    void allow(m.allowed).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  return undefined;
});

// OpenSky's record failing to load (its start rejecting) must not keep the other app from connecting.
const openskyRecord = Promise.race([opensky.recordLoaded(), openskyStarted]);
void Promise.allSettled([winterStarted, openskyRecord]).then(([w]) => {
  if (w.status === "rejected") log(`the other app: could not start: ${w.reason instanceof Error ? w.reason.message : String(w.reason)}`);
  connection?.start();
});
void openskyStarted.then(
  () => openskyStep(async () => { await consentRead; if (allowed) openskyConnection?.start(); }),
  (err: unknown) => log(`could not start: ${err instanceof Error ? err.message : String(err)}`),
);
