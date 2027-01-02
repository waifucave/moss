// MOSS protocol area: the MOSS Browser (spec §12.1). Owner: lane L. Pinned by lane B at M0, from spike S7 (lane
// L's report of November 5).
//
// Each computer runs its own browser. On desktops it lives in the app's Electron: a tab is a `WebContentsView` in
// its bot's own partition (the user's tabs in another), headless in a host window the user never sees, shown in the
// browser view, or resting in a window that is never shown, and it moves between them without reloading (S7 §1–§2;
// the host window is the owner's decision, S7 edit 1). Where no app runs, the daemon drives Chrome for Testing's
// headless shell over the DevTools pipe. Plugins with `browser` drive it through this API, which passes only
// allowlisted DevTools domains; while the user holds a tab, an agent's commands on it are refused.
import { z } from "zod";
import { utf16 } from "./strings";
import { AnyPluginId, BotId, ComputerName, Ok, SCREEN_BOT_PICTURE_MAX, SessionId, Timestamp, ViewerRelayed, Whose } from "./common";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";

/** DevTools domains the API never passes (§12.1). */
export const CDP_DENIED_DOMAINS = ["Target", "Browser", "Storage", "SystemInfo", "Tethering", "ServiceWorker"] as const;
/** DevTools domains the API passes, method by method within lane L's allow list (from the inherited `cdp-allowlist.ts`,
 *  less `Target`). A method outside these domains is refused before it reaches a tab. */
export const CDP_ALLOWED_DOMAINS = [
  "Page", "Runtime", "DOM", "Input", "Network", "Emulation", "Log", "Fetch", "IO", "Accessibility", "CSS",
  "DOMSnapshot", "Overlay", "Inspector",
] as const;
export function cdpDomainOf(method: string): string {
  const dot = method.indexOf(".");
  return dot < 0 ? method : method.slice(0, dot);
}
export function isCdpMethodAllowed(method: string): boolean {
  const domain = cdpDomainOf(method);
  return (CDP_ALLOWED_DOMAINS as readonly string[]).includes(domain) && !(CDP_DENIED_DOMAINS as readonly string[]).includes(domain);
}

/** Schemes no browser partition loads, for any request or navigation however it starts: `browser.open` or
 *  `browser.navigate`, a page's link or redirect, a frame, or `Page.navigate` through DevTools (review S17). Lane L
 *  enforces them in each partition's own session (Electron's session handlers, the headless shell's request
 *  interception), never by reading DevTools parameters. `file:` would read what the fence keeps from Bash, a headless
 *  computer's key file included. */
export const BROWSER_REFUSED_SCHEMES = [
  "file:", "filesystem:", "chrome:", "chrome-extension:", "chrome-untrusted:", "devtools:", "view-source:",
] as const;
/** The app's and core's own schemes all start with `moss` (plugin assets, layers' origins, sealed frames), so no
 *  scheme with this prefix serves a browser partition (§12.1). */
export const MOSS_SCHEME_PREFIX = "moss";

/** Whether a browser partition may load a URL: not a refused scheme, not one of MOSS's own, and of `about:` only
 *  `about:blank` and `about:srcdoc` (the others are the browser's own pages). */
export function isBrowserUrlAllowed(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const scheme = u.protocol.toLowerCase();
  if ((BROWSER_REFUSED_SCHEMES as readonly string[]).includes(scheme) || scheme.startsWith(MOSS_SCHEME_PREFIX)) return false;
  if (scheme === "about:") return u.href === "about:blank" || u.href === "about:srcdoc";
  return true;
}

/** A bot's tabs live in its own partition, the user's in another; never per site (§12.1). */
/** Whose tab it is. A session without a bot (a coding session) has a partition of its own (ruling R10); the
 *  person's own logged-in partition (`user`) needs an explicit card per session, and is never the default. A plugin
 *  acting as itself opens tabs only in its own partition, `plugin-<id>` (#179's review, S1). */
export const TabOwner = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bot"), bot: BotId }),
  z.object({ kind: z.literal("session"), session: SessionId }),
  z.object({ kind: z.literal("plugin"), plugin: AnyPluginId }),
  z.object({ kind: z.literal("user") }),
]);
export type TabOwner = z.infer<typeof TabOwner>;

/** Where a tab is (S7): `headless` in the host window at the agent's 1280×800, `shown` in the browser view at the
 *  view's size, `resting` in the never-shown window, throttled, until a bot's next command. */
export const TabPlace = z.enum(["headless", "shown", "resting"]);
export type TabPlace = z.infer<typeof TabPlace>;

/** The most pixels one viewport may have (8K UHD, 7680x4320). One picture or frame of a 16384x16384 view would be about
 *  1 GiB, so a viewport is capped by its area as well as its sides. */
export const MAX_VIEWPORT_PIXELS = 7680 * 4320;
export const Viewport = z.object({ width: z.number().int().positive().max(16_384), height: z.number().int().positive().max(16_384) })
  .refine((v) => v.width * v.height <= MAX_VIEWPORT_PIXELS, { message: `a viewport is at most ${MAX_VIEWPORT_PIXELS} pixels (7680x4320)` });
export type Viewport = z.infer<typeof Viewport>;
/** The agent's own size, which a tab returns to when it leaves the view (§12.1). */
export const AGENT_VIEWPORT: Viewport = { width: 1280, height: 800 };

/** The most UTF-16 code units a tab's site icon may take: a `data:` URL of at most 16 KB. */
export const TAB_ICON_MAX = 16 * 1024;
/** The image types a tab's site icon may be. An SVG one is only ever drawn as an image (`<img src>`), where it runs nothing. */
export const TAB_ICON_TYPES = ["png", "x-icon", "vnd.microsoft.icon", "svg+xml", "gif", "webp", "jpeg"] as const;
const TAB_ICON_RE = new RegExp(`^data:image/(?:${TAB_ICON_TYPES.map((t) => t.replace(/[.+]/g, "\\$&")).join("|")});base64,[A-Za-z0-9+/]+={0,2}$`);
/** Whether a value may be a tab's `icon`: a base64 `data:` URL of one of the image types, within the cap. */
export function isTabIcon(value: unknown): value is string {
  return typeof value === "string" && value.length <= TAB_ICON_MAX && TAB_ICON_RE.test(value);
}
/** A tab's site icon: the one its page declares, fetched once by the app through the tab's own session, as a `data:` URL. */
export const TabIcon = utf16(TAB_ICON_MAX).refine(isTabIcon, { message: "a tab's icon is a base64 data: URL of an image, at most 16 KB" });

export const TabView = z.object({
  id: utf16(128, 1),
  computer: ComputerName,
  owner: TabOwner,
  partition: utf16(256),
  url: utf16(8192),
  title: utf16(1024),
  place: TabPlace,
  viewport: Viewport,
  loading: z.boolean(),
  /** The user holds it in the view; an agent's commands are refused meanwhile (the inherited control lease). */
  heldByUser: z.boolean(),
  /** The view showing it live, when it is `shown`. Two panels showing one tab: the one the person used last has the
   *  live view, and any other shows its last still frame, marked paused (ruling R8). */
  view: utf16(256).optional(),
  /** The site's own icon, once the page has declared one and it loaded (`TabIcon`); absent until then, after a navigation
   *  to another document, and for a site with none. A client draws the tab's type icon meanwhile. */
  icon: TabIcon.optional(),
  /** Why the page the tab was sent to didn't load (`ERR_CONNECTION_REFUSED`), while it stands on that failure; absent once a page loads. */
  failed: utf16(200).optional(),
});
export type TabView = z.infer<typeof TabView>;

/** An area of a page, in its own pixels. */
export const BrowserPointArea = z.strictObject({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative() });
export type BrowserPointArea = z.infer<typeof BrowserPointArea>;
/** One part of a page the person can point at: where it stands, what it is and its label (never a field's value). */
export const BrowserPagePart = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number(), kind: z.string(), name: z.string() });
export type BrowserPagePart = z.infer<typeof BrowserPagePart>;
/** The most a phone's picture of a page may take, in base64: with the parts it goes in one frame of the link (`IROH_MAX_FRAME_BYTES`). */
export const BROWSER_POINT_PICTURE_B64_MAX = 560_000;
export const BrowserPageReading = z.object({
  title: z.string(), url: z.string(), width: z.number(), height: z.number(), parts: z.array(BrowserPagePart),
  /** For a phone alone: the page as it stood when its parts were read, which the person points in. */
  picture: z.object({ format: z.literal("jpeg"), data: utf16(BROWSER_POINT_PICTURE_B64_MAX) }).optional(),
});
export type BrowserPageReading = z.infer<typeof BrowserPageReading>;
/** What a chosen part or area says, and where in the page it stands. */
export const BrowserPartWords = z.object({ words: z.string(), place: z.string() });
export type BrowserPartWords = z.infer<typeof BrowserPartWords>;

/** The device a page is shown as: its kind (touch and a mobile user agent) and the size it lays out at, in CSS pixels. */
export const BrowserDevice = z.strictObject({ kind: z.enum(["phone", "tablet"]), width: z.number().int().min(200).max(2_000), height: z.number().int().min(200).max(2_000) });
export type BrowserDevice = z.infer<typeof BrowserDevice>;
/** The sizes a device is offered at, portrait, in CSS pixels: the desktop's panel and the phones offer the same. */
export const BROWSER_DEVICE_SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 } } as const;

export const Screenshot = z.object({
  format: z.enum(["png", "jpeg", "webp"]),
  /** base64. */
  data: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** When the picture was asked for and how old its content was; a host that stopped drawing gives an error, never
   *  a stale picture (S7, "What M1 should start with" item 4). */
  takenAt: Timestamp,
  contentAgeMs: z.number().nonnegative().optional(),
});
export type Screenshot = z.infer<typeof Screenshot>;

/** The largest frame of the link stream's format (`packages/core/src/browser/stream.ts`, `STREAM_MAX_PAYLOAD`: 16 MiB),
 *  as base64. */
export const STREAM_CHUNK_B64_MAX_LENGTH = Math.ceil((16 * 1024 * 1024) / 3) * 4;

/** One piece of an encoded tab stream, as the program that runs the pages hands it to the engine
 *  (`browser.stream.data`): the same three kinds as the link stream's frames, the frame's bytes in base64. */
export const StreamChunkWire = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("config"), codec: z.enum(["h264", "vp8", "jpeg"]), width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384), codecString: utf16(64) }),
  z.object({ kind: z.literal("frame"), key: z.boolean(), /** Microseconds. */ timestamp: z.number().int().min(-(2 ** 53)).max(2 ** 53), data: utf16(STREAM_CHUNK_B64_MAX_LENGTH) }),
  z.object({ kind: z.literal("ended"), reason: z.enum(["stopped", "closed", "failed"]), message: utf16(1024).optional() }),
]);
export type StreamChunkWire = z.infer<typeof StreamChunkWire>;

// -------------------------------------------------------------------------------------------------
// The person's phone as a place for tabs (`browser.phone`)
// -------------------------------------------------------------------------------------------------
//
// The engine opens a link stream labelled `browser.phone` (priority `control`) to a paired phone and asks it to run tabs
// in the phone's own browser view; the phone serves it while MOSS is open on it. One JSON message per stream write; a
// message larger than `PHONE_BROWSER_FRAME_BYTES` is cut into consecutive parts (`PhoneBrowserPart`, never interleaved
// with another message) and one over `PHONE_BROWSER_MESSAGE_BYTES` is a broken stream. The phone says first
// `{ ev: "ready", v: 1 }`; with no ready in a few seconds, or no stream at all, the phone is asleep to the engine.
//
//   engine -> phone   { id, method, params }          method: tab.open | tab.command | tab.list
//   phone -> engine   { id, ok: true, value }  or  { id, ok: false, error: { code, message } }
//   phone -> engine   { ev: "tab.changed", tab } | { ev: "tab.closed", id, by } | { ev: "tab.held", id, held } | { ev: "tab.stalled", id, sinceMs }
//
// `tab.open` takes `{ id, owner, url? }` and answers the tab; `tab.command` takes `{ id, command }` where `command` is one of
// `close`, `navigate`, `screenshot` and `cdp` of `app.tab.command`, the `cdp` ones being the Browser tool's nine DevTools
// methods only (`Input.dispatchKeyEvent`, `Input.dispatchMouseEvent`, `Input.insertText`, `Page.createIsolatedWorld`,
// `Page.getFrameTree`, `Page.getNavigationHistory`, `Page.navigateToHistoryEntry`, `Page.reload`, `Runtime.evaluate`), which
// the phone carries out with its own web view; `tab.list` answers `{ tabs }`. `tab.held` is the person taking a tab on the
// phone (`held: true`) or leaving it (`false`): while held, the bot's commands are refused as on a desktop.
export const PHONE_BROWSER_LABEL = "browser.phone";
export const PHONE_BROWSER_FRAME_BYTES = 512 * 1024;
export const PHONE_BROWSER_MESSAGE_BYTES = 8 * 1024 * 1024;
/** What a bot is told about a click in a tab on the phone, plainly. */
export const PHONE_BROWSER_CLICKS = "Clicks and typing there are JavaScript events, so pages see them as untrusted, and a few pages refuse them.";
/** The same with where the tab runs. */
export const PHONE_BROWSER_LIMITS =
  `A tab on the phone runs in the phone's own web view, only while MOSS is open on the phone. ${PHONE_BROWSER_CLICKS}`;
/** What a call on a phone that isn't serving says. */
export const PHONE_BROWSER_ASLEEP = "the phone's browser is asleep: MOSS isn't open on it";

export const PhoneBrowserRequest = z.object({
  id: z.number().int().nonnegative(),
  method: z.enum(["tab.open", "tab.command", "tab.list"]),
  params: z.record(z.string(), z.unknown()),
});
export type PhoneBrowserRequest = z.infer<typeof PhoneBrowserRequest>;

export const PhoneBrowserReply = z.discriminatedUnion("ok", [
  z.object({ id: z.number().int().nonnegative(), ok: z.literal(true), value: z.unknown() }),
  z.object({ id: z.number().int().nonnegative(), ok: z.literal(false), error: z.object({ code: utf16(64, 1), message: utf16(2048) }) }),
]);
export type PhoneBrowserReply = z.infer<typeof PhoneBrowserReply>;

export const PhoneBrowserEvent = z.discriminatedUnion("ev", [
  z.object({ ev: z.literal("ready"), v: z.literal(1) }),
  z.object({ ev: z.literal("tab.changed"), tab: z.unknown() }),
  z.object({ ev: z.literal("tab.closed"), id: utf16(128, 1), by: z.enum(["user", "page", "crash"]).optional() }),
  z.object({ ev: z.literal("tab.held"), id: utf16(128, 1), held: z.boolean() }),
  z.object({ ev: z.literal("tab.stalled"), id: utf16(128, 1), sinceMs: z.number().nonnegative() }),
]);
export type PhoneBrowserEvent = z.infer<typeof PhoneBrowserEvent>;

/** One piece of a message too large for one write. */
export const PhoneBrowserPart = z.object({ part: z.number().int().nonnegative(), of: z.number().int().positive().max(64), data: z.string() });
export type PhoneBrowserPart = z.infer<typeof PhoneBrowserPart>;

const Tab = z.object({ id: utf16(128, 1) });
const API = { roles: ["app", "layer"] as const, capability: "browser" };

/** How the id of a tab begins that runs in another environment's browser and is shown here as its live picture. */
export const AWAY_TAB_PREFIX = "away_";

/** The link stream a device that took a tab (`browser.take`) sends its input on, and its meta. */
export const BROWSER_INPUT_LABEL = "browser.input";
export const BrowserInputMeta = z.object({ stream: utf16(128, 1) });
export type BrowserInputMeta = z.infer<typeof BrowserInputMeta>;
/** The most bytes one line of input (one `TabInputEvent` as JSON) may be. */
export const BROWSER_INPUT_LINE_MAX = 4096;
/** The one reply line the engine may write back on the `browser.input` stream (the other direction, UTF-8 JSON plus `\n`):
 *  the page isn't taking the device's input (the host that runs it failed or timed out). Sent once for a run of failures, so a
 *  viewer shows it once and drops it when its next input is taken (nothing says so: the next failure says it again). */
export const BrowserInputReply = z.object({ error: utf16(200), code: z.literal("input_failed") });
export type BrowserInputReply = z.infer<typeof BrowserInputReply>;

export const BROWSER_METHODS = {
  // For plugins with `browser`, and the browser view.
  browserTabs: defineMethod({
    name: "browser.tabs", owner: "L", ...API,
    params: z.object({ owner: TabOwner.optional(), computer: ComputerName.optional() }),
    result: z.object({ tabs: z.array(TabView) }),
    doc: "Open tabs, a bot's or the user's.",
  }),
  browserOpen: defineMethod({
    name: "browser.open", owner: "L", ...API,
    params: z.object({
      owner: TabOwner, url: utf16(8192).optional(), computer: ComputerName.optional(),
      /** Shows it at once in that view at that size (L's question: `show` names the view); headless otherwise. */
      show: z.object({ view: utf16(256, 1), viewport: Viewport }).optional(),
    }),
    result: z.object({ tab: TabView }),
    doc: "Opens a tab in its owner's partition, headless unless `show` names a view.",
  }),
  browserClose: defineMethod({
    name: "browser.close", owner: "L", ...API, params: Tab, result: Ok,
    doc: "Closes a tab, whoever opened it.",
  }),
  browserNavigate: defineMethod({
    name: "browser.navigate", owner: "L", ...API,
    params: z.object({ id: utf16(128, 1), url: utf16(8192, 1) }),
    result: z.object({ tab: TabView }),
    doc: "Loads a URL in a tab.",
  }),
  browserShow: defineMethod({
    name: "browser.show", owner: "L", ...API,
    params: z.object({ id: utf16(128, 1), view: utf16(128, 1), viewport: Viewport }),
    result: z.object({ tab: TabView }),
    doc: "Moves a tab into a browser view without reloading; it lays out at the view's size.",
  }),
  browserHide: defineMethod({
    name: "browser.hide", owner: "L", ...API, params: Tab, result: z.object({ tab: TabView }),
    doc: "Moves a tab back to headless, at the agent's 1280×800.",
  }),
  browserHold: defineMethod({
    /** From the app only: its main process sees the user's gesture in the view (§5.5's rule for sends, applied to
     *  taking a tab). */
    name: "browser.hold", owner: "L", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({ id: utf16(128, 1), held: z.boolean() }), result: Ok,
    doc: "The user takes or gives back a tab in the view; an agent's commands on it are refused while held.",
  }),
  browserTake: defineMethod({
    /** The person takes over a computer's tab from another of their devices (the owner's ruling of 2026-12-10, "take over
     *  the browser the agent is controlling", for the phone and the person's other computers). The device is already
     *  watching the tab (`browser.stream`): `stream` is that stream's id, and it must be THIS device's own (the engine reads
     *  the device from the authenticated link, never from the params, and refuses a stream another device opened or a
     *  stream of another tab). Taking sets the tab held as the person: the agents' commands on it are refused, and the
     *  session that owns it is told in its own conversation ("The person took over the browser tab …"). Only the person's
     *  own call (`noSessions`: never a session's, a plugin's or the core's, here or on the calling computer).
     *
     *  What follows is the input, on a link stream and not a call: the viewer opens a stream labelled `browser.input`
     *  (`BROWSER_INPUT_LABEL`) at `control` priority, with meta `{ stream }` (`BrowserInputMeta`), the `stream` it took with.
     *  The engine takes it only from the device that holds the tab through that stream, and aborts it otherwise. Its body is
     *  UTF-8 JSON lines, one `TabInputEvent` (host.ts: mouse, wheel, key, ime) per line ending in `\n`, each line at most
     *  `BROWSER_INPUT_LINE_MAX` bytes with its newline (one event per link frame is the sender's usual shape, but the engine
     *  also takes several lines in one chunk and a line split across chunks), Enter and Backspace as key `down` and `up` alone
     *  (the engine adds what the page needs to submit and to delete), in the tab's own CSS pixels (the stream's config width and height). A wheel's `dx`
     *  and `dy` are in the sign MOSS Code's browser view sends them (negative `dy` scrolls the page down). A line that is
     *  not an event, or that comes after the device lost the tab, is dropped. The engine writes at most one line back on the same
     *  stream: `{"error":"<a plain sentence>","code":"input_failed"}` (`BrowserInputReply`) when the page isn't taking the input
     *  (once for a run of failures). The hold ends when the device gives the tab
     *  back (`browser.giveBack`), when its watch stream ends, its link drops or the device is revoked, and when the tab
     *  closes or leaves the view. */
    name: "browser.take", owner: "L", roles: ["remote", "peer"], capability: "browser", noSessions: true,
    params: z.object({ id: utf16(128, 1), stream: utf16(128, 1), ...Whose }),
    result: Ok,
    doc: "The person takes over a tab they are watching from another device (`id`, as the other browser verbs name it); their input follows on a `browser.input` link stream.",
  }),
  browserGiveBack: defineMethod({
    /** From a plugin's layer holding `browser` (the browser view panel's Give back button), and from the device that took a
     *  tab with `browser.take` (a phone's link, or another computer's `peer.call`; only the person's own call there, which
     *  the handler checks, since a `noSessions` flag would refuse the layer's plugin caller too). It only RELEASES a hold the
     *  person had taken (`held: false`): giving back can never take a tab, and taking stays `browser.hold`'s (the app) and
     *  `browser.take`'s (another device). A device can give back only a tab it took itself. */
    name: "browser.giveBack", owner: "L", roles: ["layer", "remote", "peer"], capability: "browser",
    params: Tab.extend(Whose), result: Ok,
    doc: "Gives a held tab back to the agents: the hold ends; it never takes a tab.",
  }),
  browserPoint: defineMethod({
    name: "browser.point", owner: "L", roles: ["layer", "remote"], capability: "browser",
    params: z.object({ id: utf16(128, 1), /** The part chosen, by its place in the reading before, or an area. */ of: z.union([z.number().int().nonnegative().max(10_000), BrowserPointArea]).optional(), ...Whose }),
    result: z.union([BrowserPageReading, BrowserPartWords]),
    doc: "What the person points at in a shown page: its parts, or the words of the one they chose. A phone gets the picture they point in with the parts. It only reads.",
  }),
  browserDevice: defineMethod({
    /** The desktop panel's device preview, for a phone: the tab it watches (`stream`, as `browser.take` names it) lays out at the size of a
     *  phone or a tablet, with touch and a mobile user agent, until the phone says none (`device` left out), stops watching, or a window of
     *  that environment shows the tab itself. Then it is a desktop's page again, so a bot's next use sees one. */
    name: "browser.device", owner: "L", roles: ["remote"], capability: "browser", noSessions: true,
    params: z.object({ id: utf16(128, 1), stream: utf16(128, 1), device: BrowserDevice.optional(), ...Whose }),
    result: Ok,
    doc: "Shows a tab the phone is watching as a phone's or a tablet's page of a chosen size, or as it was.",
  }),
  browserScreenshot: defineMethod({
    name: "browser.screenshot", owner: "L", ...API,
    params: z.object({ id: utf16(128, 1), format: z.enum(["png", "jpeg", "webp"]).optional(), quality: z.number().int().min(1).max(100).optional() }),
    result: Screenshot,
    doc: "A picture of a tab, taken without showing it.",
  }),
  browserCdp: defineMethod({
    name: "browser.cdp", owner: "L", ...API,
    params: z.object({
      id: utf16(128, 1),
      method: utf16(128, 3),
      params: z.record(z.string(), z.unknown()).optional(),
      /** The viewport a Point came from; refused if the tab's is different now (§12.1). */
      viewport: Viewport.optional(),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "One DevTools call on a tab's own debugger, if its domain is allowed.",
  }),
  browserWatchable: defineMethod({
    /** What a viewer needs to find a tab to watch: this computer's tabs, all of them (a bot's, a coding session's and the
     *  person's own), read-only. A phone, or the person at another of their computers, calls it, then `browser.stream` with
     *  a tab's `id`. A call made for another computer's session lists only that session's own tabs (the browser's own rule
     *  for a session). It changes nothing, and `browser.tabs` (the app's and layers') is not touched by it. */
    name: "browser.watchable", owner: "L", roles: ["remote", "peer"], capability: "browser",
    params: z.object({ ...Whose }),
    /** `computer`: whose they are. One whose MOSS is older doesn't say it, and knows no `computer`: then they are its own. */
    result: z.object({ tabs: z.array(TabView), computer: utf16(128).optional() }),
    doc: "The tabs of this environment, or of another one (`computer`), that another of the person's devices may watch, read-only.",
  }),
  browserPicture: defineMethod({
    /** What a viewer sees of a tab before it takes it over: the newest picture there is, the agent's own or one this environment has of the tab anyway.
     *  Nothing is streamed for it; while somebody asks, one is made every few seconds where none came by itself. `loading`: there is none yet of the page the
     *  tab is on, and what the caller has is of another one. Who may ask is who may watch it (`browser.stream`). */
    name: "browser.picture", owner: "L", roles: ["remote", "peer"], capability: "browser",
    params: z.object({ id: utf16(128, 1), /** The number of the picture the caller has: the same one isn't sent again. */ after: z.number().int().min(0).optional(), ...Whose }),
    result: z.object({
      image: z.object({ number: z.number().int().min(1), width: z.number().int().positive(), height: z.number().int().positive(), /** A JPEG, base64. */ data: utf16(Math.ceil(SCREEN_BOT_PICTURE_MAX / 3) * 4) }).optional(),
      loading: z.literal(true).optional(),
    }),
    doc: "The newest picture of a tab of this environment, or of another one (`computer`), for another of the person's devices. It starts no stream.",
  }),
  browserStream: defineMethod({
    /** Another device's view of a tab, as video. The core's wiring takes the viewer's device from the authenticated
     *  link the call came on, never from these params, and refuses the app role: the app shows its own tabs through
     *  the browser view. `codecs` says what the viewer decodes (iOS decodes H.264, never VP8; lane I's receivers):
     *  H.264 where the sending computer has a hardware encoder, VP8 otherwise, software H.264 only when the viewer
     *  names H.264 and not VP8, and whole JPEG pictures where no video encoder suits. The answer's `stream` is the
     *  link stream's `meta.stream` (the frame format: `packages/core/src/browser/stream.ts`).
     *  `window` asks for more frames in flight before the sender waits for an ack (default 2, at most 8: a longer
     *  round trip needs a larger one, as the frame rate is about window/RTT). A receiver that doesn't send it gets 2, as
     *  before; the answer's `window` and the link stream's `meta.window` say what the sender uses. It applies to the
     *  stream this call starts: a stream already running for the tab and the device keeps its window.
     *  On a link that runs through a relay (the link's path is `relay`) there is no video: whatever `codecs` and
     *  `maxKbps` say, the stream is whole JPEG pictures about once a second, scaled to at most 960 px wide, sent when the
     *  page changed and at least every 5 s, and the answer says `relayed: true, mode: "stills"` (so does the link
     *  stream's `meta`). A stream that starts on a direct link and then falls back to a relay becomes stills too, as a
     *  new jpeg config on the same link stream. The viewer says "Connected through a slow relay: video is not available". */
    name: "browser.stream", owner: "L", roles: ["remote", "peer"], capability: "browser",
    params: z.object({
      id: utf16(128, 1),
      on: z.boolean(),
      maxKbps: z.number().int().min(50).max(50_000).optional(),
      codecs: z.array(z.enum(["h264", "vp8", "jpeg"])).min(1).max(3).optional(),
      window: z.number().int().min(1).max(64).optional(),
      ...Whose, ...ViewerRelayed,
    }),
    result: z.object({
      stream: utf16(128).optional(), window: z.number().int().positive().optional(),
      /** The link to this device runs through a relay, so the stream is `mode: "stills"`, not video. Absent otherwise: an
       *  older receiver ignores both. */
      relayed: z.literal(true).optional(), mode: z.literal("stills").optional(),
    }),
    doc: "Streams a tab to another device as video on a link stream of its own (S7 edit 3).",
  }),
  browserStreamData: defineMethod({
    /** From the program that runs the browser's pages (`pagesOwner`, the connection `host.tab.frame` is taken from), one
     *  chunk of a stream the engine asked it for (`app.tab.command` `stream`) for another device: the encoder's config,
     *  a frame (H.264 in Annex B, a VP8 frame or a whole JPEG), or its end. The engine frames them onto the viewer's
     *  link stream. Chunks go in order, one request each; a chunk for a stream the engine doesn't know is dropped and
     *  answered ok, and a chunk from any other connection is refused. */
    name: "browser.stream.data", owner: "L", roles: ["app"],
    params: z.object({ stream: utf16(64, 1), chunk: StreamChunkWire }),
    result: Ok,
    doc: "One piece of a tab's encoded stream, from the program that runs the pages, for the other devices watching it.",
  }),

  // The daemon drives the app's tabs (desktops). The app reports back with `browser.report`.
  appTabOpen: defineMethod({
    name: "app.tab.open", owner: "L", roles: ["app"], direction: "from-daemon",
    params: z.object({
      id: utf16(128, 1), owner: TabOwner, url: utf16(8192).optional(), place: TabPlace,
      /** A one-use public page. The engine sends the blocked hosts and checks the temporary partition before navigating. */
      publicPage: z.array(z.string()).optional(),
    }),
    result: z.object({ tab: TabView }),
    doc: "Opens a `WebContentsView` in the owner's partition.",
  }),
  appPanelOpen: defineMethod({
    name: "app.panel.open", owner: "L", roles: ["app"], direction: "from-daemon",
    params: z.strictObject({ id: utf16(128, 1), session: SessionId, panel: utf16(256, 3), title: utf16(200, 1), viewport: Viewport }),
    result: z.object({ tab: TabView }),
    doc: "Draws a plugin's panel of a session out of sight, as a tab another of the person's devices watches (`session.openPluginPanel`).",
  }),
  appTabCommand: defineMethod({
    name: "app.tab.command", owner: "L", roles: ["app"], direction: "from-daemon",
    params: z.object({
      id: utf16(128, 1),
      command: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("close") }),
        z.object({ kind: z.literal("navigate"), url: utf16(8192, 1) }),
        z.object({ kind: z.literal("place"), place: TabPlace, view: utf16(128).optional(), viewport: Viewport.optional() }),
        z.object({ kind: z.literal("screenshot"), format: z.enum(["png", "jpeg", "webp"]), quality: z.number().int().min(1).max(100).optional() }),
        z.object({ kind: z.literal("cdp"), method: utf16(128, 3), params: z.record(z.string(), z.unknown()).optional() }),
      ]),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "One command on a tab in the app.",
  }),
  appTabList: defineMethod({
    name: "app.tab.list", owner: "L", roles: ["app"], direction: "from-daemon",
    params: z.object({}), result: z.object({ tabs: z.array(TabView) }),
    doc: "The app's tabs, after either side restarted.",
  }),
  appBrowserConfigure: defineMethod({
    name: "app.browser.configure", owner: "L", roles: ["app"], direction: "from-daemon",
    params: z.object({
      /** An explicit proxy's address holds no user and no password: the engine refuses one that does. */
      proxy: z.discriminatedUnion("mode", [
        z.object({ mode: z.literal("off") }),
        z.object({ mode: z.literal("system") }),
        z.object({ mode: z.literal("explicit"), url: utf16(2048, 1), bypass: z.array(utf16(256, 1)).max(256).optional() }),
      ]),
      /** The bots whose tabs may reach the local network. */
      lanBots: z.array(BotId).max(10_000),
    }),
    result: Ok,
    doc: "The browser's network settings, whole: told at each change and before the first tab, to an app that lists the feature `browser.network`.",
  }),
  browserReport: defineMethod({
    name: "browser.report", owner: "L", roles: ["app"],
    params: z.object({
      events: z.array(z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("changed"), tab: TabView }),
        z.object({ kind: z.literal("closed"), id: utf16(128, 1), by: z.enum(["user", "page", "crash"]) }),
        z.object({ kind: z.literal("cdp"), id: utf16(128, 1), method: utf16(128), params: z.unknown() }),
        z.object({ kind: z.literal("stalled"), id: utf16(128, 1), sinceMs: z.number().nonnegative() }),
      ])).max(1000),
    }),
    result: Ok,
    doc: "The app reports what happened to its tabs; DevTools events only for subscribed, allowlisted methods.",
  }),
} as const;

export const TabChangedEvent = coreEvent("tab_changed", { tab: TabView });
export const TabClosedEvent = coreEvent("tab_closed", { id: utf16(128, 1), computer: ComputerName });
export const CdpEventEvent = coreEvent("cdp_event", { tab: utf16(128, 1), method: utf16(128), params: z.unknown() });

export const BROWSER_EVENTS = {
  tabChanged: defineEvent({
    type: "tab_changed", owner: "L", roles: ["app", "layer"], capability: "browser", schema: TabChangedEvent,
    fixture: { type: "tab_changed", ts: 1781270000000, tab: { id: "tab_1", computer: "Studio", owner: { kind: "bot", bot: "alpha" }, partition: "persist:bot-alpha", url: "https://example.com/", title: "Example Domain", place: "headless", viewport: { width: 1280, height: 800 }, loading: false, heldByUser: false } },
    doc: "A tab opened, loaded, moved or was taken by the user.",
  }),
  tabClosed: defineEvent({
    type: "tab_closed", owner: "L", roles: ["app", "layer"], capability: "browser", schema: TabClosedEvent,
    fixture: { type: "tab_closed", ts: 1781270000000, id: "tab_1", computer: "Studio" },
    doc: "A tab closed, by its owner, the page or a crash.",
  }),
  cdpEvent: defineEvent({
    type: "cdp_event", owner: "L", roles: ["layer"], capability: "browser", schema: CdpEventEvent, transient: true,
    fixture: { type: "cdp_event", ts: 1781270000000, tab: "tab_1", method: "Page.loadEventFired", params: { timestamp: 1234.5 } },
    doc: "An allowlisted DevTools event from a tab the plugin follows.",
  }),
} as const;
