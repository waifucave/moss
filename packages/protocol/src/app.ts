// MOSS protocol area: the app and the pair (spec §3.1, §5.5, §5.8, §6.6). Owners: lane E (the app's side, the UI
// settings the app reads), lane C (the daemon's side of the pair, C-M1), lane D (voice), lane G (desktop
// notifications), lane M (updates). Pinned by lane B at M0; spike S7 (lane L) measured the pair on all three OSes,
// and spike S9 (lane E, layers) is still running, so the UI settings here are the least the spec needs.
//
// On desktops the app and the daemon are one always-on pair: starting either starts the other, the daemon restarts
// a crashed app (safe mode after three crashes in two minutes), and Quit stops both, first offering Hand over and
// quit on a computer running bots, routines or agents. A side that exits on purpose tells the other first.
import { CODE_FONT, CODE_THEME_IDS } from "./code-look";
import { z } from "zod";
import { utf16 } from "./strings";
import { AnyPluginId, BotId, CardId, ChangeResult, Empty, Ok, SessionId, Text, Timestamp } from "./common";
import { NOT_A_SETTING } from "./chat-reach";
import { MessageId, MessageReplyOn } from "./messages";
import { USER_SEND_PICTURES_MAX } from "./raster-picture";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { WindowProgram } from "./surfaces";

/** The hello feature the engine announces when it serves `app.unsavedHold`: the app calls only when it sees it, so an older
 *  engine is never sent the call. */
export const UNSAVED_HOLD_FEATURE = "unsaved-hold";
/** The most panels one app can report (more is the same answer: some work is unsaved). */
export const UNSAVED_HOLD_MAX = 10_000;

/** What stops if this computer quits now (§3.1). */
export const PairStatus = z.object({
  bots: z.array(BotId),
  routines: z.number().int().nonnegative(),
  agents: z.number().int().nonnegative(),
  /** Another computer could take the bots (else they stay offline until this one is back). */
  canHandOver: z.boolean(),
  safeMode: z.boolean(),
  /** An update is downloaded and waits for an idle moment (§3.1). */
  updateReady: utf16(64).optional(),
});
export type PairStatus = z.infer<typeof PairStatus>;

/** Files one message to a bot may carry (`user.send`'s `files`), and the most one of them may weigh: past either, a plain refusal. */
export const BOT_FILES_MAX = 10;
export const BOT_FILE_MAX_BYTES = 50 * 1024 * 1024;

/** The most notices the engine keeps (the newest), and the most one event or list carries. */
export const NOTICES_MAX = 200;

/** One of the engine's own sentences by its key in the apps' lists (`said.twoRelaysAreOnSoMoss`) and the names in it: the app that shows it says it in the person's
 *  language. The English sentence always goes with it, for an app that doesn't know the key. */
export const Told = z.object({ key: utf16(100, 1).regex(/^[a-z]+\.[A-Za-z0-9]+$/), names: z.record(utf16(40, 1), utf16(400)).optional() });
export type Told = z.infer<typeof Told>;

/** A notification's words by their keys: its title, and its body line by line. Each only where every word of it is one of the lists'. */
export const AlertTold = z.object({ title: Told.optional(), body: z.array(Told).max(16).optional() });
export type AlertTold = z.infer<typeof AlertTold>;

/** One engine notice (spec: things the engine has to tell the person that are neither a card nor a message): a plain
 *  sentence already written for a person, with where it is about. The same kind and where, said again, is the same
 *  notice (`count` goes up, `at` moves), never a flood. */
export const EngineNotice = z.object({
  id: utf16(64, 1),
  /** A short stable string per source (`peer-folder-unchecked`, `two-relays`): never shown, only grouped on. */
  kind: utf16(64, 1).regex(/^[a-z][a-z0-9._-]*$/),
  /** The sentence for the person: MOSS's own fixed words for the kind, with no name of a computer, folder or file inside it
   *  (those are chosen by another computer or a command, and go only in `where`). */
  text: utf16(400, 1),
  /** What it is about, as values: shown as names, apart from the sentence. `file` is a file a command chose. */
  where: z.object({ computer: utf16(200).optional(), folder: utf16(300).optional(), file: utf16(300).optional(), bot: utf16(128).optional() }).strict().optional(),
  /** How many more of the same kind from the same computer were folded into this one (the newest few are kept apart). */
  more: z.number().int().min(1).optional(),
  /** When it was first said, and last said. */
  first: Timestamp,
  at: Timestamp,
  /** How many times it was said (1 for once). */
  count: z.number().int().min(1),
  seen: z.boolean(),
  /** What a bot can't say itself, which its conversation shows as a card too: `text` is its few words, `said` the sentence under them. */
  warning: z.enum(["waiting_for_internet", "local_model", "waiting_for_allowance", "plan", "model_ended"]).optional(),
  said: utf16(500, 1).optional(),
  /** The same words by their keys: `text`'s and `said`'s. */
  told: z.object({ text: Told.optional(), said: Told.optional() }).optional(),
}).strict();
export type EngineNotice = z.infer<typeof EngineNotice>;

/** A reference to one UI entry: `<plugin-id>` or `<plugin-id>#<entry-id>` (§5.5 `prefer`). */
export const EntryRef = utf16(300, 2).regex(/^[a-z][a-z0-9/-]*(#[A-Za-z0-9._-]+)?$/);
/** A theme, `<plugin-id>#<theme-id>` (§5.1 "Entry ids"). */
export const ThemeRef = utf16(300, 3).regex(/^[a-z][a-z0-9/-]*#[A-Za-z0-9._-]+$/);

/** The user's UI choices (§5.5), kept on each computer in `<home>/settings/ui.json` (`ui.settings`, `ui.set`). Nothing syncs
 *  them between computers: each computer has its own. */
export const UiSettings = z.object({
  /** The user's pick in a single spot or keyed cell, for one bot or globally; `null` shows nothing there (a hide). */
  picks: z.array(z.object({ spot: utf16(128), key: utf16(256).optional(), bot: BotId.optional(), entry: EntryRef.nullable() })).max(10_000),
  /** Order and hidden entries of list spots; `shown`, entries the user keeps though a plugin's `hide` names them. On
   *  `bot.tab` (for one bot, or every bot), `hidden` is the layout patches the user switched off there (`<plugin>#<entry>`). */
  lists: z.array(z.object({ spot: utf16(128), bot: BotId.optional(), order: z.array(EntryRef).max(1000), hidden: z.array(EntryRef).max(1000), shown: z.array(EntryRef).max(1000).optional() })).max(1000),
  /** The base theme for bot tabs and the global theme; unset means `moss`'s base theme (§5.5). */
  baseTheme: ThemeRef.optional(),
  globalTheme: ThemeRef.optional(),
  /** The user's own overrides, the top of the theme stack. They pass the same checks as any theme (review minor):
   *  each token value fits its token's type (the plugin SDK's `isValueForToken`), and the CSS goes through the
   *  cleaner, so the user's layer can't load a remote file either; `ui.set` refuses what fails. */
  overrides: z.object({ tokens: z.record(z.string(), z.union([utf16(300), z.number().finite()])).optional(), css: utf16(200_000).optional() }).optional(),
  language: utf16(35).optional(),
  /** Light, dark or the OS's choice (lane F's Appearance section); unset is `system`. */
  appearance: z.enum(["light", "dark", "system"]).optional(),
  /** The colours of code in MOSS Code (`code-look.ts`); unset is the theme's. */
  codeTheme: z.enum(CODE_THEME_IDS).optional(),
  /** The font of code there, by its name; empty is the app's own. */
  codeFont: utf16(60).regex(CODE_FONT).optional(),
  /** The letter that begins a new session from anywhere on this environment, with Cmd+Option+Shift (Ctrl+Alt+Shift); unset is N. */
  newSessionKey: z.union([z.literal("off"), z.string().regex(/^[A-Z]$/)]).optional(),
  /** The app's text size; unset is `default`. */
  textSize: z.enum(["small", "default", "large"]).optional(),
  /** A pack chosen for a language when two translate the same keys (§5.5). */
  packs: z.record(z.string(), AnyPluginId).optional(),
});
export type UiSettings = z.infer<typeof UiSettings>;

/** A rectangle in screen points (a window's bounds, a view's within its window). */
const Bounds = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative() });

/** What `app.capture` asks for: one window by name (`main`, or a surface's own name such as `pill`), or
 *  `all` for the list of windows with no picture (the CLI then asks for each). `image: false` leaves the picture out;
 *  `frames` adds each window's frame list. */
export const AppCaptureParams = z.object({
  window: utf16(128, 1).regex(/^[A-Za-z0-9._#/-]+$/),
  image: z.boolean().optional(),
  frames: z.boolean().optional(),
}).strict();
export type AppCaptureParams = z.infer<typeof AppCaptureParams>;

/** One document of a window: its origin, the part's mount id, its size in CSS pixels and whether it is visible. Ids
 *  and sizes only, never a page's text. */
export const CapturedFrame = z.object({
  origin: utf16(512),
  mount: utf16(128).optional(),
  surface: utf16(128).optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  visibility: utf16(32).optional(),
  /** The frame didn't answer within a second (a hung or loading page): its sizes are missing. */
  silent: z.boolean().optional(),
  pid: z.number().int().nonnegative().optional(),
  /** A card's sealed frame: `card` (a live one, from the sealed scheme's card host) or `placeholder` (a render window's
   *  stand-in). Its origin reads `null` either way; its address, which holds its token, is never sent. */
  sealed: z.enum(["card", "placeholder"]).optional(),
});

/** One window as the app drew it. `drawn: false` (hidden, minimised, or never painted): no picture, and `note` says
 *  why. The picture is the window's page with the views it holds (web parts, the browser's view) composited over it
 *  where they are placed. */
export const CapturedWindow = z.object({
  name: utf16(128),
  bounds: Bounds,
  /** The display's scale factor (2 on a Retina display). */
  scale: z.number().finite().positive(),
  visible: z.boolean(),
  drawn: z.boolean(),
  note: utf16(300).optional(),
  /** The PNG, base64, and its size in pixels; `reduced` when it was drawn at a smaller scale to fit a message. */
  png: utf16(7_000_000).optional(),
  pixels: z.object({ width: z.number().int().nonnegative(), height: z.number().int().nonnegative() }).optional(),
  reduced: z.boolean().optional(),
  /** The views laid over the window's page, in their order, and whether each made it into the picture. */
  views: z.array(z.object({ bounds: Bounds, visible: z.boolean(), composited: z.boolean() })).max(64),
  frames: z.array(CapturedFrame).max(256).optional(),
});
export type CapturedWindow = z.infer<typeof CapturedWindow>;
export const AppCaptureResult = z.object({ windows: z.array(CapturedWindow).max(32) });
export type AppCaptureResult = z.infer<typeof AppCaptureResult>;

/** Where `app.open` goes: `bot:<id>`, `app:<key>` or a `main` spot key (a plugin's page), `settings` or
 *  `settings:<section>`, `plugins`, `archive`, `code`. */
export const AppOpenTarget = utf16(200, 1).regex(/^[A-Za-z0-9._:#/-]+$/);
export const AppOpenParams = z.object({ target: AppOpenTarget, frames: z.boolean().optional() }).strict();
export const AppWhereParams = z.object({ frames: z.boolean().optional() }).strict();
/** The window's place as its shell reports it: the tab showing (`kind`, and the bot's id, a session's, or an app's key)
 *  and the bot whose tab shows. */
export const AppPlace = z.object({
  tab: z.object({ kind: utf16(32), id: utf16(256).optional() }),
  bot: utf16(256).optional(),
  side: utf16(16).optional(),
  /** `settings` while Settings shows over the tab. */
  dialog: utf16(16).optional(),
});
/** `app.open`'s and `app.where`'s answer: whether the target shows (`shown`, with why not), the window's place, whether
 *  it is drawn, and its frames (ids and sizes only). */
export const AppOpenResult = z.object({
  target: AppOpenTarget.optional(),
  shown: z.boolean(),
  reason: utf16(500).optional(),
  drawn: z.boolean(),
  where: AppPlace.optional(),
  frames: z.array(CapturedFrame).max(256).optional(),
});
export type AppOpenResult = z.infer<typeof AppOpenResult>;
/** What the daemon asks the app: a target to open, or none for where it is. */
export const AppWindowOpenParams = z.object({ target: AppOpenTarget.optional(), frames: z.boolean().optional() }).strict();
/** What a bot's `AppScreenshot` asks this computer's app (`app.window.render`): a place drawn in a render window at a
 *  content size, or `window` (the user's main window as it is). */
export const AppWindowRenderParams = z.object({
  target: AppOpenTarget,
  size: z.object({ width: z.number().int().min(320).max(2560), height: z.number().int().min(240).max(1640) }).strict(),
  frames: z.boolean().optional(),
}).strict();
export type AppWindowRenderParams = z.infer<typeof AppWindowRenderParams>;
/** A console line a page wrote while it drew (an error or a warning), with the plugin whose frame wrote it. */
export const RenderConsoleLine = z.object({ plugin: utf16(256), level: z.enum(["error", "warning"]), message: utf16(500) });
/** `app.window.render`'s answer: whether the place showed and drew, its picture (PNG, base64) and a smaller copy for a
 *  model when it is large, the place, its frames (ids and sizes) and its pages' console lines. */
export const AppRenderResult = z.object({
  target: AppOpenTarget,
  size: z.object({ width: z.number().int().nonnegative(), height: z.number().int().nonnegative() }),
  shown: z.boolean(),
  reason: utf16(500).optional(),
  drawn: z.boolean(),
  note: utf16(300).optional(),
  png: utf16(7_000_000).optional(),
  pixels: z.object({ width: z.number().int().nonnegative(), height: z.number().int().nonnegative() }).optional(),
  preview: z.object({ png: utf16(7_000_000), width: z.number().int().nonnegative(), height: z.number().int().nonnegative() }).optional(),
  where: AppPlace.optional(),
  frames: z.array(CapturedFrame).max(256).optional(),
  console: z.array(RenderConsoleLine).max(50).optional(),
});
export type AppRenderResult = z.infer<typeof AppRenderResult>;

/** A place `app.show` opens in a program's window. */
export const AppShowWhat = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("window") }),
  z.object({ kind: z.literal("bot"), bot: BotId }),
  z.object({ kind: z.literal("session"), session: SessionId }),
  z.object({ kind: z.literal("card"), card: CardId }),
  /** Settings at a section, and an item in it (a device, a plugin; lane E's ask). */
  z.object({ kind: z.literal("settings"), section: utf16(128).optional(), item: utf16(256).optional() }),
  z.object({ kind: z.literal("url"), url: z.string().url() }),
]);
export type AppShowWhat = z.infer<typeof AppShowWhat>;

/** What each program's window opens from another program (`app.openIn`, spec revision 20, §9.5): MOSS a bot's
 *  conversation (its window shows bots), MOSS Code a session's tab. Anything else is refused there, never guessed. */
export const OPEN_IN_PLACES: Readonly<Record<WindowProgram, readonly AppShowWhat["kind"][]>> = {
  moss: ["window", "bot"],
  code: ["window", "session"],
};

/** `app.openIn`'s answer: `opened` once the program's window took it; `started` when the engine had to start the program
 *  first (it was not running); `refused` with why (a place that program doesn't open, one the caller may not read). */
export const AppOpenInResult = z.union([
  z.object({ opened: z.literal(true), started: z.boolean() }),
  z.object({ opened: z.literal(false), refused: utf16(300) }),
]);
export type AppOpenInResult = z.infer<typeof AppOpenInResult>;

/** The app's own folder dialog (`ui.pick`, its door for parts; spec §9.4, revision 20 §9.5). `use` names the one call that
 *  may redeem the token; `recent: true` answers the folders the person started in last (the engine's `agent.recent`) as
 *  tokens too, with no dialog when `dialog: false`. A path never reaches the page: only a token and the folder's name. */
export const UiPickParams = z.strictObject({
  kind: z.enum(["folder", "file"]),
  use: utf16(64, 1),
  recent: z.boolean().optional(),
  dialog: z.boolean().optional(),
});
export type UiPickParams = z.infer<typeof UiPickParams>;
export const UiPickToken = z.object({ token: utf16(128, 1), name: utf16(255) });
export const UiPickResult = z.object({
  /** The folder the person chose in the dialog; absent when they cancelled it or none was opened. */
  picked: UiPickToken.optional(),
  /** With `recent`: the folders started in last, newest first, each a token for the same `use`. */
  recent: z.array(UiPickToken).max(8).optional(),
});
export type UiPickResult = z.infer<typeof UiPickResult>;

// MCP Apps (spec §5.5; the extension `io.modelcontextprotocol/ui`, 2026-01-26): the app's main process asks the engine
// for the page a tool's result names and relays what the page's frame says; the engine decides everything (`mcp-apps/`).
/** The page's HTML, in UTF-16 units: a bigger resource is refused when read. */
export const MCP_APP_HTML_MAX = 1_000_000;
/** One JSON-RPC message from a page, in UTF-16 units once serialised; bigger is refused by the app and the engine. */
export const MCP_APP_MESSAGE_MAX = 1_000_000;
/** How tall a page's view may grow, in CSS pixels. */
export const MCP_APP_HEIGHT_MAX = 1_200;
export const McpAppOpen = z.strictObject({
  /** The `Content-Security-Policy` header value for the page's document, built from its declared domains. */
  csp: utf16(8_000, 1),
  html: utf16(MCP_APP_HTML_MAX, 1),
  prefersBorder: z.boolean().optional(),
  /** The ways the page says it can be shown; it is in no other. Absent: it didn't say it here (it may as it starts). */
  modes: z.array(z.enum(["inline", "fullscreen", "pip"])).max(3).optional(),
  maxHeight: z.number().int().positive().max(MCP_APP_HEIGHT_MAX),
  /** Whose page it is: its connector's name (absent from an older MOSS). */
  from: utf16(255, 1).optional(),
});
export type McpAppOpen = z.infer<typeof McpAppOpen>;
export const McpAppReply = z.strictObject({
  /** JSON-RPC messages for the page, in order: the answer to its request, then any the host sends at this moment. */
  messages: z.array(z.record(z.string(), z.unknown())).max(8),
  /** The page's latest size, from its `ui/notifications/size-changed` (height clamped to `MCP_APP_HEIGHT_MAX`). */
  size: z.strictObject({ width: z.number().int().nonnegative().max(10_000), height: z.number().int().nonnegative().max(MCP_APP_HEIGHT_MAX) }).optional(),
  /** An address the page asked to open (`ui/open-link`, http or https): the app opens it for the user, once per press in the page. */
  openLink: utf16(2_048, 1).optional(),
});
export type McpAppReply = z.infer<typeof McpAppReply>;

export const APP_METHODS = {
  mcpAppOpen: defineMethod({
    name: "mcpApp.open", owner: "E", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.opens,
    params: z.strictObject({ session: SessionId, callId: utf16(128, 1) }),
    result: McpAppOpen,
    doc: "The page an MCP tool's result names (its `ui://` resource, read from its own server), with the content policy its declared domains allow, for the window's isolated view.",
  }),
  mcpAppRequest: defineMethod({
    name: "mcpApp.request", owner: "E", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.strictObject({
      session: SessionId, callId: utf16(128, 1), message: z.unknown(),
      /** Set by the app's main process alone, never taken from the page: the person's own press (a click or a key) landed in
       *  THIS view just before, and this message is the one that press pays for. A page's `ui/message` and `ui/open-link` are
       *  refused without it. */
      pressed: z.boolean().optional(),
    }),
    result: McpAppReply,
    doc: "One JSON-RPC message from the page's frame (the MCP Apps bridge): the engine answers it, or refuses it, under the approvals every tool call gets.",
  }),
  mcpAppRead: defineMethod({
    name: "mcpApp.read", owner: "E", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.opens,
    params: z.strictObject({ environment: utf16(128, 1), server: utf16(64, 1), tool: utf16(128, 1), uri: utf16(2_048, 6).regex(/^ui:\/\/[!-~]+$/) }),
    result: z.object({ contents: z.array(z.object({ uri: z.string(), mimeType: z.string().optional(), text: z.string().optional(), blobBase64: z.string().optional(), _meta: z.unknown().optional() })).max(8) }),
    doc: "A connector's page (`ui://`) as its own server on that environment gives it: what a session kept elsewhere shows of a tool that ran there. It reads and changes nothing.",
  }),
  homeErase: defineMethod({
    /** The person only (the deletion lane, item 5), from an app's Settings: the engine raises its sealed card naming
     *  what goes and what stays, and only its yes erases. Never a bot, an agent, a plugin, a phone, the web page or
     *  another computer; the person's own terminal uses `moss-core erase` with MOSS quit instead. On the yes the engine
     *  tells the apps to quit (`app.quit`), stops, and erases last. */
    name: "home.erase", owner: "M", roles: ["app"], userOnly: true, change: "sensitive",
    chat: { action: "home.erase" },
    params: Empty, result: ChangeResult,
    doc: "Erases everything MOSS keeps on this computer, after the person's yes on the engine's card: the home's conversations, bots, memory, settings, plugins and logs, MOSS's saved keys, and the login item. The apps themselves, projects and files written elsewhere stay.",
  }),
  appOpen: defineMethod({
    name: "app.open", owner: "D", roles: ["cli"], userOnly: true,
    chat: NOT_A_SETTING.opens,
    params: AppOpenParams, result: AppOpenResult,
    doc: "The user's own navigation of this computer's app from a terminal: shows a bot's tab, a plugin's page, Settings, Plugins, Archive or the coding side in the main window by the route its own sidebar uses, waits until it shows, and says where the window is and its frames; never shows, raises, focuses, moves or resizes a window, and never clicks or types in a page. A local user's CLI only.",
  }),
  appWhere: defineMethod({
    name: "app.where", owner: "D", roles: ["cli"], userOnly: true,
    chat: "reads",
    params: AppWhereParams, result: AppOpenResult,
    doc: "Where this computer's app's main window is (the tab showing) and its frames, changing nothing. A local user's CLI only.",
  }),
  appWindowOpen: defineMethod({
    name: "app.window.open", owner: "D", roles: ["app"], direction: "from-daemon",
    params: AppWindowOpenParams, result: AppOpenResult,
    doc: "The daemon asks the app's main process for `app.open`'s answer (with a target) or `app.where`'s (without).",
  }),
  appWindowRender: defineMethod({
    name: "app.window.render", owner: "D", roles: ["app"], direction: "from-daemon",
    params: AppWindowRenderParams, result: AppRenderResult,
    doc: "The daemon asks the app's main process to draw a place for a bot's AppScreenshot in a render window the user never sees (hidden, offscreen, no input, no sound, a card there a plain placeholder), or to capture the main window as it is (`window`, never while Settings shows), and answers with the picture.",
  }),
  appCapture: defineMethod({
    name: "app.capture", owner: "D", roles: ["cli"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: AppCaptureParams, result: AppCaptureResult,
    doc: "The user's own look at what this computer's app draws: a window's picture (Electron's own capture of its page, never the screen) with its bounds, its display's scale and its frame list; never shows, raises or resizes a window. A local user's CLI only.",
  }),
  appWindowCapture: defineMethod({
    name: "app.window.capture", owner: "D", roles: ["app"], direction: "from-daemon",
    params: AppCaptureParams, result: AppCaptureResult,
    doc: "The daemon asks the app's main process for `app.capture`'s answer, one window's picture at a time.",
  }),
  appWindowAside: defineMethod({
    name: "app.window.aside", owner: "D", roles: ["app"], direction: "from-daemon",
    params: z.strictObject({ points: z.array(z.tuple([z.number().finite(), z.number().finite()])).max(4) }),
    result: z.object({ small: z.boolean(), window: z.number().int().positive().optional() }),
    doc: "The daemon asks whether a window of the app is small in a corner while an agent works with the screen; it goes off `points` (the desktop's own), and says its number for a picture to leave it out.",
  }),
  // `pair.*` is the always-on pair of app and daemon (C2), retired by spec revision 19 (§3.1, items 98 and 112: the engine
  // and the background host are the always-on part, quitting an app stops nothing, "Hand over and quit" goes): lane HS
  // replaces it with `host.*` (host.ts).
  pairStatus: defineMethod({
    name: "pair.status", owner: "C", roles: ["app", "cli"],
    params: Empty, result: PairStatus,
    doc: "What would stop if this computer quit, for Quit's question (§3.1).",
  }),
  pairQuit: defineMethod({
    name: "pair.quit", owner: "C", roles: ["app", "cli"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ handOver: z.boolean(), /** Its last window was closed, which ends it here: not the person's Quit. */ closed: z.literal(true).optional() }), result: Ok,
    doc: "Quits the app and the daemon; with `handOver`, releases the lease first so another computer takes the bots.",
  }),
  pairExiting: defineMethod({
    name: "pair.exiting", owner: "C", roles: ["app"],
    params: z.object({ reason: z.enum(["quit", "update", "restart"]) }), result: Ok,
    doc: "The app says it is leaving on purpose, so the daemon doesn't restart it (§3.1).",
  }),
  appShow: defineMethod({
    name: "app.show", owner: "E", roles: ["app"], direction: "from-daemon",
    params: z.object({ what: AppShowWhat, newSession: z.boolean().optional() }),
    result: Ok,
    doc: "The daemon asks the app to open a window or a place in it (a sign-in page, a card from the CLI's `moss open`, a place another program asked for with `app.openIn`).",
  }),
  appOpenIn: defineMethod({
    /** From a window's main process on the person's own press in a part (its door: `shell.control`, and the read of what
     *  it names: a bot needs `bots.read`, a session its kind's read). Never the host, never a layer by itself. */
    name: "app.openIn", owner: "CA", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.opens,
    params: z.strictObject({ program: WindowProgram, what: AppShowWhat }),
    result: AppOpenInResult,
    doc: "Opens a place in the other program of the pair (\"Open in MOSS\": a bot's conversation; \"Open in MOSS Code\": a session): the engine sends that program's window `app.show`, starting the program first when it isn't running (§9.5).",
  }),
  appPing: defineMethod({
    name: "app.ping", owner: "E", roles: ["app"], direction: "from-daemon",
    params: Empty, result: Ok,
    doc: "The pair's heartbeat (ruling R9): the app answers at once from its main process; a daemon that hears nothing for a while restarts it in safe mode (lane C).",
  }),
  appQuit: defineMethod({
    name: "app.quit", owner: "E", roles: ["app"], direction: "from-daemon",
    params: z.object({ reason: z.enum(["quit", "update"]) }),
    /** `kept`: the person chose to keep the window open (unsaved work); a flag only, never a name. An older app answers plain `ok` and leaves. */
    result: z.object({ ok: z.literal(true), kept: z.literal(true).optional() }),
    doc: "The daemon tells the app it is stopping the pair (a Quit from the CLI, an update). For an update (a newer copy of the program took over) a window that holds unsaved work asks its person first; one kept open answers `kept`, and stays.",
  }),
  layerToken: defineMethod({
    name: "layer.token", owner: "C", roles: ["app"],
    params: z.object({ pluginId: AnyPluginId }), result: z.object({ token: utf16(4096, 1) }),
    doc: "A token for one plugin layer's connection (role `layer`), which the app's main process opens for it.",
  }),
  uiSettings: defineMethod({
    name: "ui.settings", owner: "E", roles: ["app"],
    params: Empty, result: UiSettings,
    doc: "The user's UI choices, which the app's plugin runtime applies.",
  }),
  uiSet: defineMethod({
    name: "ui.set", owner: "E", roles: ["app", "layer"], userOnly: true, change: "core",
    chat: { setting: "ui.*" },
    params: z.object({ patch: UiSettings.partial() }), result: ChangeResult,
    doc: "Changes the user's UI choices; from a layer other than `moss`'s it becomes a card (§5.5).",
  }),
  userSend: defineMethod({
    /** From the app's main process only, never a layer (#179's review, S2): the runtime calls it for a part's `useUserSend`
     *  (a composer entry's own session, or any part whose plugin holds the `user.send` capability) inside the key press or click
     *  that sends (its transient user activation), so a script can't speak as the user. A layer's own sends are `conversation.send`, whose turns are the plugin's. */
    name: "user.send", owner: "G", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({
      /** A bot's main conversation, a session, or a `pill.target` entry by its ref (`<plugin-id>#<entry-id>`). */
      to: z.union([
        z.strictObject({ bot: BotId }),
        z.strictObject({ session: SessionId }),
        z.strictObject({ target: EntryRef }),
      ]),
      text: utf16(1_000_000),
      /** To a coding session: it waits for the running turn's end (`UserMessageInput.wait`). */
      wait: z.literal(true).optional(),
      /** To a bot: the message this one answers (`UserMessageInput.replyTo`). */
      replyTo: MessageId.optional(),
      /** With `replyTo`: the bubble of it that was held (`UserMessageInput.replyOn`). */
      replyOn: MessageReplyOn.optional(),
      /** Pictures the user made or chose (an annotated screenshot from the browser view's strip), base64. */
      images: z.array(z.object({ mediaType: z.enum(["image/png", "image/jpeg", "image/webp"]), data: utf16(10_000_000, 1) })).max(USER_SEND_PICTURES_MAX).optional(),
      /** Files the user chose or dropped, for a BOT's conversation only (§6, §8.5 "other attachments are passed as folder-tree
       *  paths"): each is an absolute path on the computer the app runs on, picked by the app's own dialog or drop, never
       *  by a script. The file stays where it is and the bot is given its folder-tree path; one outside the user's home
       *  folder, which the tree doesn't name, is copied into the bot's scratch folder first. A refusal (typed
       *  `file_reference_invalid`, `INVALID_PARAMS`) carries a plain sentence in `message` for the window to show as it is:
       *  more than `BOT_FILES_MAX`, a file over `BOT_FILE_MAX_BYTES`, a folder, a file that can't be read, a file inside
       *  MOSS's own folder, or a target that isn't a bot. (A coding session's files go by `session.putFile`.) */
      files: z.array(z.strictObject({ path: utf16(4096, 1) })).max(100).optional(),
      /** The client's id for this message, so a resend is not a second message. */
      clientMessageId: utf16(128, 1),
    }),
    /** `seq`: where the words landed in the bot's or the session's transcript; a `pill.target` entry gets them through
     *  its handler (`PillTargetHandler.send`), with no seq. */
    result: z.object({ seq: z.number().int().nonnegative().optional() }),
    doc: "The user's own words from the Dispatch pill: to a bot or a session as the user's message, or to a `pill.target` entry's handler.",
  }),
  notifySend: defineMethod({
    name: "notify.send", owner: "G", roles: ["layer"], capability: "notify",
    params: z.object({ title: Text, body: Text.optional(), session: SessionId.optional() }), result: Ok,
    doc: "A plugin sends the user a notification through the `notifiers` (§10).",
  }),
  /** The plugins whose notifications the user turned off (Settings): the core drops a muted plugin's `notify.send`
   *  before any notifier sees it. Only the user (the app, the CLI, a paired phone) reads or changes the list; a plugin never does. */
  notifyMutes: defineMethod({
    name: "notify.mutes", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ muted: z.array(AnyPluginId).max(1024) }),
    doc: "The plugins whose notifications the user muted.",
  }),
  notifySetMuted: defineMethod({
    name: "notify.setMuted", owner: "D", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "notify.setMuted" },
    params: z.object({ pluginId: AnyPluginId, muted: z.boolean() }), result: Ok,
    doc: "Mutes or unmutes a plugin's notifications (`notify.send`); the user's own choice, never a plugin's.",
  }),
  appNotify: defineMethod({
    name: "app.notify", owner: "G", roles: ["app"], direction: "from-daemon",
    /** No buttons: a banner's click only brings the app forward (at `session`, when given). `silent`: no sound. */
    params: z.object({ id: utf16(128, 1), title: utf16(256), body: utf16(4000).optional(), session: SessionId.optional(), urgent: z.boolean().optional(), silent: z.boolean().optional(), told: AlertTold.optional() }).strict(),
    /** `shown: false` when the app showed nothing because it is in front showing that session already. */
    result: z.object({ shown: z.boolean() }),
    doc: "A desktop notification for the bundled desktop notifier on this computer (`NotifierContext.desktop`); the same `id` replaces it.",
  }),
  appNotifyClose: defineMethod({
    name: "app.notify.close", owner: "G", roles: ["app"], direction: "from-daemon",
    params: z.object({ id: utf16(128, 1).optional() }), result: Ok,
    doc: "Closes one desktop notification, or every one the notifier showed.",
  }),
  appAtDesk: defineMethod({
    name: "app.atDesk", owner: "G", roles: ["app"], direction: "from-daemon",
    params: Empty, result: z.object({ active: z.boolean() }),
    doc: "Whether somebody uses this computer now, by the system's own idle time and lock: a notification its desktop shows then isn't pushed to the person's phones as well.",
  }),
  noticesList: defineMethod({
    name: "notices.list", owner: "E", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ notices: z.array(EngineNotice).max(NOTICES_MAX), unseen: z.number().int().nonnegative() }),
    doc: "The engine's notices for the person, newest first. The person's own window and paired phone only: never a plugin, a bot, the web companion or another computer.",
  }),
  noticesSeen: defineMethod({
    name: "notices.seen", owner: "E", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.window,
    params: z.object({ id: utf16(64, 1).optional() }), result: z.object({ changed: z.number().int().nonnegative() }),
    doc: "Marks one notice seen, or every notice when `id` is left out. A seen notice stays in the list. The person's own window and paired phone only (seen is the engine's one list, shared by both).",
  }),
  noticesDismiss: defineMethod({
    name: "notices.dismiss", owner: "E", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.window,
    params: z.object({ id: utf16(64, 1).optional() }), result: z.object({ changed: z.number().int().nonnegative() }),
    doc: "Removes one notice, or every notice when `id` is left out. The same thing said again later is a new notice. The person's own window and paired phone only (the list is the engine's one list, shared by both).",
  }),
  updateStatus: defineMethod({
    name: "update.status", owner: "M", roles: ["app", "cli"],
    params: Empty,
    result: z.object({
      current: utf16(64), available: utf16(64).optional(), channel: utf16(32), ready: z.boolean(),
      /** The idle gate (§3.1): nothing runs that an update's restart would cut. */
      idle: z.boolean(),
      /** What keeps it from idle, `name:count` per kind of work (`turns:1`, `approvals:2`, a lane's own). */
      busy: z.array(utf16(64)).max(32),
    }),
    doc: "The app's and the daemon's version, the update waiting, if any, and whether the daemon is idle enough to install it (no turn in flight, no live runner, no pending approval).",
  }),
  appUnsavedHold: defineMethod({
    /** From the app's MAIN process only (never a window's page: `windowOnly` keeps the background host out), on every change
     *  of the count, at once on every (re)connect, and again every `renewEveryMs` with the same value. Only the COUNT is on
     *  the wire: the app keeps the names of the files and draws its one question itself, so a name is in no engine log, no
     *  crash report and on no other computer. The hold belongs to the connection that sent it. */
    name: "app.unsavedHold", owner: "M", roles: ["app"], windowOnly: true,
    params: z.strictObject({ held: z.number().int().min(0).max(UNSAVED_HOLD_MAX) }),
    result: z.object({ renewEveryMs: z.number().int().min(1000).max(600_000) }),
    doc: "The app says how many of its panels hold unsaved work (0: none) and is told how often to say it again. While it is more than 0 the update gate counts one more busy reason (`unsaved`), so no planned restart (an update, the engine's own update, a settings or plugin restart) cuts the work. The hold ends when the connection closes, and lapses after three renewals missed; time asleep doesn't count.",
  }),
  updateApply: defineMethod({
    name: "update.apply", owner: "M", roles: ["app", "cli"], userOnly: true,
    chat: { not: "An update installs when the person presses it, or by itself." },
    params: Empty, result: z.object({ at: z.enum(["now", "when-idle"]) }),
    doc: "Installs the update once the daemon is between turns and no agent runs (§3.1): `now` when it is idle, else `when-idle`.",
  }),
} as const;

export const UiSettingsChangedEvent = coreEvent("ui_settings_changed", { settings: UiSettings });
export const UpdateAvailableEvent = coreEvent("update_available", { version: utf16(64), ready: z.boolean(), at: Timestamp.optional() });

export const NoticeChangedEvent = coreEvent("notice_changed", { notices: z.array(EngineNotice).max(NOTICES_MAX), gone: z.boolean() });

export const APP_EVENTS = {
  uiSettingsChanged: defineEvent({
    type: "ui_settings_changed", owner: "E", roles: ["app"], schema: UiSettingsChangedEvent,
    fixture: { type: "ui_settings_changed", ts: 1781270000000, settings: { picks: [{ spot: "composer", bot: "alpha", entry: "vn-composer" }], lists: [], language: "pt-BR" } },
    doc: "The user's UI choices changed, here or on another device.",
  }),
  updateAvailable: defineEvent({
    type: "update_available", owner: "M", roles: ["app", "cli"], schema: UpdateAvailableEvent,
    fixture: { type: "update_available", ts: 1781270000000, version: "1.111.2", ready: true },
    doc: "An update was found or is ready to install.",
  }),
  noticeChanged: defineEvent({
    type: "notice_changed", owner: "E", roles: ["app", "remote"], schema: NoticeChangedEvent,
    fixture: { type: "notice_changed", ts: 1781270000000, gone: false, notices: [{ id: "n-1", kind: "two-relays", text: "Two relays are on, so MOSS keeps no mail for your computers that are off. Turn one off.", first: 1781270000000, at: 1781270000000, count: 1, seen: false }] },
    doc: "Notices were added or changed (`gone: false`, each with its fields now) or removed (`gone: true`: the dismissed ones as they were). For the person's own window and paired phone only.",
  }),
} as const;
