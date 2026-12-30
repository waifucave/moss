// The app's plugin runtime in the main process (spec §5.5, §5.8): the registry the daemon hands over, the user's
// choices, and every mount — one entry in one place. Decision 77: one origin and process per plugin layer, one frame
// per place a part appears, state held by the core, each frame themed by its tab.
//
// A mount is a document (the window's core root, or a frame from a plugin's layer) or a part inline in its parent's
// document. A frame is loaded only with a single-use token the core issued for that place: the protocol handler serves
// the document once for it, and the document then binds itself to the mount from the very frame the URL was loaded
// in, whose parent must be the document that placed it. A reload after a crash takes a fresh token (S9 review).
//
// Electron-free: the Electron glue (ipc.ts) hands frames in as `FrameRef`s and delivers what `send` produces, so the
// tests drive the whole runtime under Bun.
import { randomBytes } from "node:crypto";
import { accessCardOf, AccessIcons, isUnlockCard, shortAccessCardOf, type CardSay, dataKindOfSession, isSecondaryApprove, kindCapability, type SessionKind } from "@waifucave/moss-protocol";
import type { LayerMessage, LocaleValue, MountContext, MountInfo, PendingQuestion, SpotEntryView, SpotItem, SpotView, StringTable, ThemeSheet } from "@waifucave/moss-plugin-sdk/ui/bridge";
import type { Appearance, TokenValue } from "@waifucave/moss-plugin-sdk";
import { STOCK_KEYS, spotInfo } from "@waifucave/moss-plugin-sdk";
import { SAFE_MODE_PLUGINS, type UiEntry, type UiPlugin } from "./model";
import { displayText } from "@waifucave/moss-plugin-sdk/plain";
import { NO_CHOICES, OWN_PANELS_KEY, SpotTree, addedCandidates, botScope, entryRef, refNames, resolveCell, type CellContext, type Candidate, type Os, type UiChoices } from "./spots";
import { DRAG_GRANT_TTL_MS, checkDragOffer, mayClaim, type DragOffer } from "./brokers";
import { botTheme, defaultFrameMetrics, partSelector, partTokens, shellTokens, stackThemes, ThemeStore, type FrameMetrics, type ThemeChoices } from "./theme";
import { cleanCss } from "./css";
import { builtClientUrl } from "./files";
import { StringStore, stringTable } from "./strings";
import { CORE_STRINGS } from "./core-strings";
import { isSealedLookAllowed, SEALED_LOOKS, type SealedLook } from "@waifucave/moss-plugin-sdk";
import { cardSentence } from "../../../../../packages/app-release/src/card-language";
import { accessFieldPage, fieldPage, pairFieldPage, buttonPage, ownCardPage, placeholderPage, questionFieldPage, summaryFieldPage, labelOf, REVIEW_IN_MOSS_TEXT } from "../sealed-pages";
import { alwaysSentence, summarize as summarizeCard } from "../card-summary";
import type { NextLevel } from "../card-extras";

/** The one-time yes says so where it stands beside its menu or as the only yes on show: "Allow once". */
const onceOf = (label: string, look: SealedLook | undefined, option: { id?: string; kind: string; remember?: string }): string =>
  (label === "Approve" || (label === "Allow" && option.id === "approve")) && option.kind === "approve" && option.remember === undefined && (look === "compact" || look === "split" || look === "key") ? "Allow once" : label;

/** The cards with a plugin's files to read: a new plugin's OK and an update's. A connector's OK names no plugin: it is an address, with no files. */
const reviewable = (card: Pick<SealedCard, "kind" | "pluginId" | "change">): boolean =>
  (card.kind === "plugin-ok" && card.pluginId !== undefined) || (card.kind === "change" && card.change === "plugin-update");

const isLook = (look: string | undefined): look is SealedLook => (SEALED_LOOKS as readonly (string | undefined)[]).includes(look);
import { homedir } from "node:os";
import { sealHeaders } from "./documents";
import type { SealedCard, SealedFrames, SealedValue } from "../sealed";

/** A frame as Electron describes it. */
export interface FrameRef {
  processId: number;
  routingId: number;
  url: string;
  /** The frame's OS process id, for the crash census. */
  osPid?: number;
  parent?: FrameRef | null;
}

export type Material = MountContext["material"];
/** What came of a part's ask for one of a card's sealed frames (the app's timing lines). */
export type SealedAskOutcome = "made" | "not yet" | "absent" | "refused";

export const MOUNT_TOKEN_TTL_MS = 60_000;

/** Most places (children, in any state: an asleep one still costs its record) one part may hold. Every `<Spot>` instance a part
 *  draws places its own children, so a long transcript holds a few for each message, each tool result and each add-on; the
 *  conversation reads 500 events a page and a reader may open several, so this is far above what reading one reaches.
 *  A part at the cap places no more: the instance that asked shows the spot's fallback (`resolve`). */
export const MAX_PART_CHILDREN = 4096;

/** A spot instance's name (`hints.instance`): the id a `<Spot>` mints once and keeps for its life, so each drawing of a spot has its
 *  own places. It comes from a page: short, and only these characters, so it can say nothing but which of the calling part's own
 *  places it means (places are looked up under the part the document placed, never across parts or documents). */
const INSTANCE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isInstanceId = (v: unknown): v is string => typeof v === "string" && INSTANCE_ID.test(v);

/** A field's words: plain, or by language (that language's, else its base's, else the English ones). */
export const wordsOf = (v: unknown, lang = "en"): string | undefined => {
  const by = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const said = typeof v === "string" ? v : by[lang] ?? by[lang.split("-")[0]!] ?? by.en;
  return typeof said === "string" && said.trim() !== "" ? displayText(said, 64) : undefined;
};

/** A place under a part: which `<Spot>` instance drew it (none: a caller that sends no instance, the core's root and a client built
 *  before instances, all of whom share one place per entry as before), the spot, its key and the entry. JSON, so a spot, key or entry
 *  that holds any character can never read as another place's (page-given text sits in all three). */
const placeOf = (instance: string | undefined, spot: string, key: string | undefined, ref: string): string => JSON.stringify([instance ?? null, spot, key ?? "", ref]);
/** What every place of one instance, spot and key starts with: the places `resolve` may drop. An instance never matches another's
 *  (nor the no-instance callers'), since the instance is the first element and the array closes the key. */
const placesOf = (instance: string | undefined, spot: string, key: string | undefined): string => `${JSON.stringify([instance ?? null, spot, key ?? ""]).slice(0, -1)},`;

const frameKey = (f: Pick<FrameRef, "processId" | "routingId">) => `${f.processId}:${f.routingId}`;

/** The window's own spots that offer `when.bot` (and a bot's own plugin's panel for its tab): the `moss` shell says which bot's tab shows (`forBot`). */
const BOT_FROM_SHELL = new Set(["sidebar", "bar", "bot.side", "panel"]);

/** How long a window keeps showing the old document while the new one draws. */
export const DRAWN_WITHIN_MS = 5_000;

/** Why a part has no page any more, in the log's own words. What ended a process Electron says of a window's own page alone (`exit`); of a frame inside
 *  it, it says nothing (S9), so that line has what the app saw: that the process is not there any more, and how much memory it had a moment before. */
export type PartEnd =
  | { why: "ended"; memoryMb?: number; exit?: { reason: string; code: number } }
  /** The app ended its process: the page in it answered nothing. */
  | { why: "stopped" }
  /** It never answered since it was loaded. */
  | { why: "silent" }
  /** The process is there, the page isn't: its frame was taken out, or shows another page. */
  | { why: "left" };

function endWords(end: PartEnd): string {
  if (end.why === "stopped") return "it answered nothing, so its process was ended";
  if (end.why === "silent") return "it never answered after its start";
  if (end.why === "left") return "its page went, its process runs";
  const exit = end.exit === undefined ? [] : [`${end.exit.reason}, exit code ${end.exit.code}`];
  return ["its process ended", ...exit, ...(end.memoryMb === undefined ? [] : [`${end.memoryMb} MB a moment before`])].join("; ");
}

/** How often one of MOSS's own parts that stops is loaded again by itself; after that its place says so, with a button. */
export const COMES_BACK = 3;
/** A part that stayed up this long starts at the first try again. */
export const STAYED_UP_MS = 10 * 60_000;
/** How many looks in a row a page that was just loaded has to answer: then its start is over. */
const STARTED_LOOKS = 3;

/** One page that is still starting (`starting`): `load` is this load of it alone. */
export interface Starting {
  mount: string;
  load: string;
  layer: string;
  windowId: number;
  frame?: { processId: number; routingId: number; osPid?: number };
  /** The process its last page ran in, for one that hasn't said a word yet. */
  before?: number;
}

interface Mount {
  id: string;
  kind: "root" | "frame" | "inline" | "web";
  parent?: string;
  windowId: number;
  /** The layer whose document holds it ("core" for a window's root). */
  layer: string;
  plugin?: UiPlugin;
  entryId: string;
  component?: string;
  spot: string;
  key?: string;
  ctx: CellContext;
  /** The style-only entries that dress it. */
  styles: Candidate[];
  tokens: Record<string, TokenValue>;
  tokensKey: string;
  props: unknown;
  /** A window's root: the spots it declares. A surface window's root shows one entry. */
  rootSpots?: readonly string[];
  surfaceRef?: string;
  // A frame's document.
  token?: string;
  /** The document that placed it has said its props. */
  propsTold?: true;
  tokenState?: "issued" | "served" | "bound" | "gone" | "asleep";
  issuedAt?: number;
  frame?: { key: string; processId: number; routingId: number; osPid?: number };
  /** A frame's document says it holds unsaved work (`useHoldAwake`): it isn't put to sleep while it, or a frame under it, does. */
  held?: true;
  /** Somebody is typing in it (the SDK's typing.ts). */
  typing?: true;
  /** A part of a layer installed after it was served waits to be placed: the document is kept meanwhile (`keepsDocument`). */
  layersWait?: true;
  /** A window's document loading again, whose root keeps the old one on the screen until this one has drawn (`awaitDrawn`): the wait's own mark. */
  drawing?: object;
  /** The engine its document was drawn with is gone, and another one answers. */
  outlived?: true;
  /** How often it stopped without staying up in between, and when last. */
  stops?: { n: number; at: number };
  /** Its newest address went to its parent, whose frame loads it at once (a first one may wait until the part is drawn). */
  sent?: true;
  /** The looks at its start (`looked`): how many it answered, and how many it left unanswered since the last one it did. */
  looks?: { answered: number; quiet: number };
  /** The process its last document ran in. */
  before?: number;
  /** A window's page: how often it was loaded anew. */
  loads?: number;
  /** Its hold is one whose work comes back by itself (`useHoldAwake(held, { survivesQuit: true })`): it keeps the frame awake
   *  but is nothing to ask about before a quit, a restart or a close. */
  heldSurvivesQuit?: true;
  /** A copy of what it holds is on this environment (`kept`): it is asked about, but it isn't lost with the page. `older`: the copy is behind it, and what was done since is. */
  heldKept?: true | "older";
  /** What its parent document was last told about that (`child-hold`): none, a hold to ask about, or only holds that survive a quit. */
  heldTold?: "none" | "asks" | "older" | "kept" | "survives";
  /** Children by place (`placeOf`: the `<Spot>` instance, the spot, its key, the entry ref). */
  children: Map<string, string>;
  /** Placed by the moss layer with a session kind (`when.session`). */
  session?: string;
  /** A frame's document: the layers its `Connection-Allowlist` names, as it was served (B1: each installed layer by
   *  name, never a `*` host, since Chromium matches a document's DNS lookups against the list by host only). */
  allowedLayers?: readonly string[];
  /** A frame's document: the module it was served to load (its plugin's client, `assets`). */
  servedModule?: string;
  /** A document: its themes' sheets as last sent. */
  sheetsKey?: string;
  /** A document: its strings as last sent. */
  stringsKey?: string;
}

/** The shell's own narrow rule: a window narrower than this many CSS pixels folds (`MountContext.window.narrow`). */
export const NARROW_BELOW = 900;

export interface WindowInfo {
  material: Material;
  frame: FrameMetrics;
  narrow: boolean;
  /** The text size's factor (text-size.ts); none at Default. */
  textFactor?: number;
  /** A render window (`app.window.render`, render.ts): a hidden offscreen copy of the main window a bot's AppScreenshot
   *  draws a place in. It never gets a live sealed frame: each card element it would place is a plain placeholder of
   *  the same size, and no card's mint, timing or visibility hears of it. */
  render?: true;
  /** A session window (session-windows.ts): the session it is given to, handed to its `app.root` part as the `session` prop. */
  session?: string;
  /** With `session`: one panel of it (`<plugin id>#<key>`) and nothing else, drawn out of sight for another of the person's devices
   *  (`app.panel.open`); handed to the same part as `onlyPanel`. */
  onlyPanel?: string;
}

export interface RuntimeOptions {
  onThemeChange?: () => void;
  os: Os;
  platform?: NodeJS.Platform;
  safeMode?: boolean;
  log?: (line: string) => void;
  now?: () => number;
  token?: () => string;
  /** A window's documents are gone (it closed), or one of its documents is loaded again (a layer or module changed): what its
   *  frames last said (a card's buttons showing) no longer holds. The app places a pending card again. */
  windowChanged?: (windowId: number, closed: boolean, document?: { processId: number; routingId: number }) => void;
  /** Runs `fn` after `ms` (a test's own clock); a timer that doesn't hold the process open by default. */
  later?: (fn: () => void, ms: number) => void;
  /** The most children one part may hold (`MAX_PART_CHILDREN` by default; a test lowers it). */
  maxPartChildren?: number;
  /** Delivers a message to a bound document. */
  send?: (frame: { processId: number; routingId: number }, message: LayerMessage) => void;
  themes?: ThemeStore;
  /** A mount's document, or the mount itself, is gone (its native views go with it). */
  onGone?: (mount: string) => void;
  /** Which frames hold unsaved work changed (a frame held or let go, or one that held went away): the app's main process
   *  tells the engine the new count (`unsaved-report.ts`). Called after the change, with no argument: read `heldTitles()`. */
  onHoldChange?: () => void;
  /** Work that was not saved went with a page that stopped: what each part that held it is called. */
  onWorkLost?: (titles: string[]) => void;
  /** One of MOSS's own surfaces or background parts keeps stopping: it has no place that could say so. */
  onSurfaceStopped?: (windowId: number) => void;
  /** The system's language, until the user picks one in Settings. */
  systemLanguage?: string;
  /** The sealed frames' store (E-M3): the cards' own book, its mint and its serves. */
  sealed?: SealedFrames;
  /** The core's own string tables, by language (`core-strings.ts` by default). */
  builtInStrings?: Readonly<Record<string, Readonly<Record<string, LocaleValue>>>>;
  /** How long a frame stays away from the screen before it sleeps, told to every document (a test or acceptance
   *  build's seam: the acceptance's tab-flash row waits just past it, not a minute). Unset: the layer's own minute. */
  sleepAfterMs?: number;
}

/** The most lines one plugin adds to the tray menu, and all plugins together. */
export const TRAY_LINES_PER_PLUGIN = 3;
export const TRAY_LINES_MAX = 12;

/** A surface to open (see `surfaceEntries`). */
export interface SurfaceEntry { id: string; ref: string; pluginId: string; /** What it is called, in the app's language. */ title: string; window: NonNullable<UiEntry["window"]>; floats: boolean; cards: boolean; stepsAside: boolean; /** The person moves it (`window.moves`). */ moves: boolean; /** It shows only while MOSS or MOSS Code runs (`window.with`). */ withApps: boolean; tap: boolean; /** Its `when.setting`: the surface is opened only while its plugin's settings hold these values. */ setting?: Readonly<Record<string, unknown>>; /** Its `when.anySetting`: opened only while one of these is on. */ anySetting?: readonly string[] }
/** A line a plugin adds to the tray menu (see `trayEntries`): `surface` is the ref of the surface it hides and shows. */
export interface TrayEntry { ref: string; pluginId: string; /** Its plugin's name (a command's line says whose it is). */ pluginName: string; title: string; surface?: string; command?: string }

/** Whether a surface's `when.setting` holds now (undefined: not known yet). */
export function surfaceSettingHolds(want: Readonly<Record<string, unknown>> | undefined, have: ReadonlyMap<string, unknown> | undefined, any?: readonly string[]): boolean | undefined {
  if (want === undefined && any === undefined) return true;
  if (have === undefined) return undefined;
  if (any !== undefined && !any.some((k) => have.get(k) === true)) return false;
  return Object.entries(want ?? {}).every(([k, v]) => JSON.stringify(have.get(k) ?? null) === JSON.stringify(v ?? null));
}

export class LayerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LayerError";
  }
}

export interface UiSettingsLike extends UiChoices, ThemeChoices {
  /** The user's language (Settings); the system's until then. */
  language?: string;
  /** The pack the user chose for a language, by language, when two translate the same keys. */
  packs?: Readonly<Record<string, string>>;
}

/** A part of MOSS Code itself, drawn in its own layer. */
const isOwn = (p: UiPlugin | undefined): p is UiPlugin => p !== undefined && p.source === "bundled" && p.topId === "moss" && p.layer === "moss";

export class UiRuntime {
  private plugins: UiPlugin[] = [];
  private choices: UiSettingsLike = { ...NO_CHOICES };
  private tree = new SpotTree([]);
  private readonly mounts = new Map<string, Mount>();
  private readonly byToken = new Map<string, string>();
  /** Tokens a frame mount has spent (loaded once, or replaced), by the mount: a load of one again is the mount's own frame loading
   *  its address a second time (re-created, moved in its document, or a stale address its parent still holds), never a way in. */
  private readonly spentTokens = new Map<string, string>();
  /** When each mount's frame was last sent a fresh address for a load it couldn't get (one per second at most). */
  private readonly reloadedAt = new Map<string, number>();
  /** Mounts with a fresh address waiting for the end of the second (a refused load of their current address), and how many such
   *  waits each has had lately: a frame that loads every address twice is given a few chances, never a loop. */
  private readonly retrying = new Set<string>();
  private readonly retries = new Map<string, number[]>();
  private readonly byFrame = new Map<string, string>();
  private readonly windows = new Map<number, WindowInfo>();
  private appearance: Appearance = "light";
  private systemAccent: string | undefined;
  private safeModeValue: boolean;
  private nextId = 1;
  private readonly grants = new Map<string, { offer: DragOffer; windowId: number; at: number }>();
  private readonly themes: ThemeStore;
  private readonly strings: StringStore;
  private readonly tables = new Map<string, StringTable>();
  private questions: readonly PendingQuestion[] = [];
  private readonly now: () => number;
  private readonly token: () => string;
  private readonly log: (line: string) => void;
  send: (frame: { processId: number; routingId: number }, message: LayerMessage) => void;

  constructor(private readonly opts: RuntimeOptions) {
    this.safeModeValue = opts.safeMode ?? false;
    this.now = opts.now ?? Date.now;
    this.token = opts.token ?? (() => randomBytes(24).toString("hex"));
    this.log = opts.log ?? (() => {});
    this.send = opts.send ?? (() => {});
    this.themes = opts.themes ?? new ThemeStore(this.log);
    this.strings = new StringStore(this.log);
    this.sealed = opts.sealed;
  }

  get safeMode(): boolean {
    return this.safeModeValue;
  }

  get registry(): readonly UiPlugin[] {
    return this.plugins;
  }

  // ----------------------------------------------------------------------------------------------
  // State from the daemon and the OS
  // ----------------------------------------------------------------------------------------------

  setRegistry(plugins: readonly UiPlugin[]): void {
    this.plugins = [...plugins];
    this.tree = new SpotTree(this.plugins);
    this.themes.clear();
    this.strings.clear();
    this.changed(true);
    this.syncFrames();
  }

  /** A frame's document served to load another module than its plugin has now (a client the core built at load that
   *  landed after the frame was served, or built again): it loads again, so its boot loads the module there is now.
   *  A frame loading again already (its token issued, not yet served) isn't reloaded again: it takes the plugin as it
   *  is now, and is served the module there is then.
   *  A frame that holds unsaved work (`holdAwake`), or has a frame under it that does, is NOT loaded again: that would drop
   *  what the person has not saved. It keeps its document, and takes the new version when it lets go (`holdAwake(false)`
   *  looks again) or the next time it is opened. */
  private syncFrames(): void {
    for (const m of [...this.mounts.values()]) {
      if (m.kind !== "frame" || m.plugin === undefined) continue;
      const now = this.plugins.find((p) => p.id === m.plugin!.id);
      if (now === undefined) continue;
      // The microphone follows the capability for a stream already open: its document's policy was fixed when it was served, and a
      // MediaStream in it would keep recording after the OK was withdrawn (or never get the grant after it was given), so a live
      // frame whose plugin's hold on `microphone` changed loads again (a sleeping one has no document; it wakes with the new flag).
      const micChanged = m.plugin.capabilities.has("microphone") !== now.capabilities.has("microphone");
      if (m.tokenState === "issued") {
        m.plugin = now;
        continue;
      }
      if (m.tokenState !== "served" && m.tokenState !== "bound") {
        if (micChanged) m.plugin = now;
        continue;
      }
      if (micChanged) {
        if (this.heldDeep(m) || this.typingDeep(m)) continue;
        m.plugin = now;
        m.servedModule = this.assets({ ...m, plugin: now }).module;
        this.refreshDocument(m, "its plugin's hold on the microphone changed");
        continue;
      }
      const module = this.assets({ ...m, plugin: now }).module;
      if (module === m.servedModule) {
        // What it followed ended with the engine it had (`engineBack`): a draft comes back by itself, unsaved work waits.
        if (m.outlived === true && !this.asksDeep(m) && !this.typingDeep(m)) this.refreshDocument(m, "the engine it had is gone, another one is here");
        continue;
      }
      if (this.heldDeep(m)) {
        this.log(`layers: ${m.id} (${m.plugin.id}): its client changed, but it holds unsaved work; it keeps its document until it lets go`);
        continue;
      }
      if (this.typingDeep(m)) continue;
      const first = m.servedModule === undefined;
      m.plugin = now;
      m.servedModule = module;
      this.refreshDocument(m, first ? "its plugin's client is built" : "its plugin's client changed", first);
    }
  }

  /** Another engine answers than the one the windows were drawn with (it stopped and started again): everything a document followed (its sessions, the
   *  conversation on screen, its lists) ended with the old one, and it would show what was for good. Each window's document loads again unseen and takes
   *  the place once it has drawn; one with work that isn't saved keeps its document until it lets go. */
  engineBack(): void {
    for (const m of this.mounts.values()) {
      if (m.kind !== "frame" || m.parent === undefined || (m.tokenState !== "served" && m.tokenState !== "bound")) continue;
      if (this.docOf(this.mounts.get(m.parent)!)?.kind === "root") m.outlived = true;
    }
    this.syncFrames();
  }

  setChoices(choices: UiSettingsLike): void {
    this.choices = { ...choices, picks: choices.picks ?? [], lists: choices.lists ?? [] };
    this.changed(true);
  }

  /** Safe mode, when the daemon says the app started in it (§5.8). */
  setSafeMode(on: boolean): void {
    if (on === this.safeModeValue) return;
    this.safeModeValue = on;
    for (const m of this.mounts.values()) m.ctx = { ...m.ctx, safeMode: on };
    this.changed(true);
  }

  setAppearance(appearance: Appearance, systemAccent: string | undefined): void {
    if (appearance === this.appearance && systemAccent === this.systemAccent) return;
    this.appearance = appearance;
    this.systemAccent = systemAccent;
    this.changed(false);
  }

  /** A window's text size (text-size.ts): told to every frame of it, whose shell measures the window by it. */
  setTextFactor(windowId: number, factor: number): void {
    const w = this.windows.get(windowId);
    if (w === undefined || (w.textFactor ?? 1) === factor) return;
    if (factor === 1) delete w.textFactor;
    else w.textFactor = factor;
    this.tellWindow(windowId, w.narrow);
  }

  /** A window's content width, in CSS pixels: the shell's 900px rule, told to every frame of the window when it flips. */
  setWindowWidth(windowId: number, width: number): void {
    const w = this.windows.get(windowId);
    if (w === undefined) return;
    const narrow = width < NARROW_BELOW;
    if (narrow === w.narrow) return;
    w.narrow = narrow;
    this.tellWindow(windowId, narrow);
  }

  private opaque = false;
  /** The app draws without graphics now, or with them again (`MountContext.opaque`): told to every frame. */
  setOpaque(opaque: boolean): void {
    if (opaque === this.opaque) return;
    this.opaque = opaque;
    for (const [id, w] of this.windows) this.tellWindow(id, w.narrow);
  }

  private tellWindow(windowId: number, narrow: boolean): void {
    const textFactor = this.windows.get(windowId)?.textFactor;
    for (const m of this.mounts.values()) if (m.windowId === windowId && m.frame !== undefined) this.post(m.id, { type: "window", narrow, ...(this.opaque ? { opaque: true } : {}), ...(textFactor !== undefined ? { textFactor } : {}) });
  }

  setFrameMetrics(windowId: number, frame: FrameMetrics): void {
    const w = this.windows.get(windowId);
    if (w === undefined) return;
    w.frame = frame;
    this.changed(false);
  }

  tokensOf(mount: string): Readonly<Record<string, TokenValue>> | undefined {
    return this.mounts.get(mount)?.tokens;
  }

  /** Recomputes every mount's tokens and tells each document what changed; with `respot`, every spot resolves again. */
  private changed(respot: boolean): void {
    this.tables.clear();
    const updates = new Map<string, Record<string, Record<string, TokenValue>>>();
    for (const m of this.mounts.values()) {
      if (m.kind === "web") continue;
      const before = m.tokensKey;
      this.retheme(m);
      if (m.tokensKey === before) continue;
      const doc = this.docOf(m);
      if (doc?.frame === undefined) continue;
      const u = updates.get(doc.id) ?? {};
      u[m.id] = m.tokens;
      updates.set(doc.id, u);
    }
    for (const [docId, tokens] of updates) this.post(docId, { type: "tokens", tokens });
    if (updates.size) this.opts.onThemeChange?.();
    for (const m of this.mounts.values()) if (m.frame !== undefined) {
      this.restyle(m);
      this.restring(m);
    }
    if (respot) for (const m of this.mounts.values()) if (m.frame !== undefined) this.post(m.id, { type: "respot" });
  }

  // ----------------------------------------------------------------------------------------------
  // The themes' CSS (E-M2): one sheet per place a theme dresses, in the stack's order, after the part's own CSS
  // ----------------------------------------------------------------------------------------------

  /** A part that starts a bot's tab in its document: its bot. A frame inside a tab is its own document's tab root. */
  private tabOf(m: Mount): string | undefined {
    if (m.ctx.bot === undefined) return undefined;
    if (m.kind !== "inline") return m.ctx.bot;
    const parent = m.parent === undefined ? undefined : this.mounts.get(m.parent);
    return parent?.ctx.bot === m.ctx.bot ? undefined : m.ctx.bot;
  }

  private entryOf(m: Mount): UiEntry | undefined {
    return m.plugin?.entries.find((e) => e.id === m.entryId);
  }

  private styledOf(m: Mount): boolean {
    return m.styles.some((c) => c.entry.style !== undefined);
  }

  /** A document's sheets (§5.5's stack): the base and global themes over the whole document, the style entries for all
   *  bots, each bot's theme in its tab (stopping at another tab), the style entries limited to the
   *  tab's bot (each in its part, stopping at a smaller part another dresses, the would-be winner last), then the user's own
   *  CSS. More scoped wins: a bot's own look comes after a plugin that styles all bots' tabs. The core root takes none (its
   *  CSP allows no inline style). */
  sheetsFor(doc: Mount): ThemeSheet[] {
    if (doc.kind !== "frame") return [];
    const inDoc = [...this.mounts.values()].filter((m) => this.docOf(m)?.id === doc.id);
    const out: ThemeSheet[] = [];
    const whole = { root: partSelector(doc.id) };
    const theme = stackThemes(this.themes, { plugins: this.plugins, choices: this.choices, styles: [], appearance: this.appearance, frame: defaultFrameMetrics("darwin") });
    for (const t of theme) {
      const css = this.themes.themeSheet(t.plugin, t.theme, whole);
      if (css !== "") out.push({ id: `${t.kind}:${t.plugin.id}`, css });
    }
    const styleSheets = (limited: boolean) => {
      for (const m of inDoc) {
        for (const c of m.styles) {
          if (c.entry.style === undefined || (botScope(c.plugin, c.entry) !== "all") !== limited) continue;
          const t = this.themes.read(c.plugin, c.entry.style);
          if (t === null) continue;
          const css = this.themes.themeSheet(c.plugin, t, { root: partSelector(m.id), limit: "[data-moss-styled]:not(:scope)" });
          if (css !== "") out.push({ id: `style:${c.plugin.id}#${c.entry.id}:${m.id}`, css });
        }
      }
    };
    styleSheets(false);
    for (const m of inDoc) {
      const bot = this.tabOf(m);
      if (bot === undefined) continue;
      const b = botTheme(this.themes, this.plugins, bot);
      if (b === undefined) continue;
      const css = this.themes.themeSheet(b.plugin, b.theme, { root: partSelector(m.id), limit: "[data-moss-tab]:not(:scope)" });
      if (css !== "") out.push({ id: `bot:${bot}:${m.id}`, css });
    }
    styleSheets(true);
    // The part a style entry dresses is contained, as a tab's root is (a frame's root; an inline part has no box).
    for (const m of inDoc) if (m.id === doc.id && this.styledOf(m)) out.push({ id: `contain:${m.id}`, css: `${partSelector(m.id)}{contain:layout paint}` });
    const own = this.choices.overrides?.css;
    if (own !== undefined && own !== "") {
      const cleaned = cleanCss(own, { pluginId: "user", scope: whole });
      if (cleaned.css !== "") out.push({ id: "user", css: cleaned.css });
    }
    return out;
  }

  /** The language the app speaks: the user's pick, else the system's. */
  get language(): string {
    return this.choices.language ?? this.opts.systemLanguage ?? "en";
  }

  /** A document's strings: its plugin's keys (the core root and the `moss` layer: `moss.…`). */
  stringsFor(doc: Mount): StringTable {
    return this.tableFor(doc.plugin?.topId ?? "moss");
  }

  private tableFor(owner: string): StringTable {
    let t = this.tables.get(owner);
    if (t === undefined) {
      t = stringTable(this.strings, { plugins: this.plugins, lang: this.language, ...(this.choices.packs !== undefined ? { packs: this.choices.packs } : {}), builtIn: this.opts.builtInStrings ?? CORE_STRINGS }, owner);
      this.tables.set(owner, t);
    }
    return t;
  }

  /** The core's own strings in the app's language, for the main process's menus and dialogs. */
  coreStrings(): StringTable {
    return this.tableFor("moss");
  }

  /** Sends a document its strings when they changed. */
  private restring(doc: Mount): void {
    if (doc.frame === undefined || (doc.kind !== "frame" && doc.kind !== "root")) return;
    const strings = this.stringsFor(doc);
    const key = JSON.stringify(strings);
    if (key === doc.stringsKey) return;
    doc.stringsKey = key;
    this.post(doc.id, { type: "strings", strings });
  }

  /** Sends a document its sheets when they changed. */
  private restyle(doc: Mount): void {
    if (doc.frame === undefined || doc.kind !== "frame") return;
    const sheets = this.sheetsFor(doc);
    const key = JSON.stringify(sheets);
    if (key === doc.sheetsKey) return;
    doc.sheetsKey = key;
    this.post(doc.id, { type: "sheets", sheets });
  }

  private retheme(m: Mount): void {
    const w = this.windows.get(m.windowId);
    const styles = m.styles.filter((c) => c.entry.style !== undefined).map((c) => ({ plugin: c.plugin, file: c.entry.style!, limited: botScope(c.plugin, c.entry) !== "all" }));
    m.tokens = partTokens(this.themes, {
      plugins: this.plugins,
      choices: this.choices,
      ...(m.ctx.bot !== undefined ? { bot: m.ctx.bot } : {}),
      styles,
      appearance: this.appearance,
      ...(this.systemAccent !== undefined ? { systemAccent: this.systemAccent } : {}),
      frame: w?.frame ?? defaultFrameMetrics(this.opts.platform ?? "darwin"),
    });
    // A part outside a bot's tab (the shell's window) also gets each bot's shell skin, for the one whose tab shows.
    if (m.ctx.bot === undefined && m.kind !== "web") Object.assign(m.tokens, shellTokens(this.themes, this.plugins, this.appearance, this.log));
    m.tokensKey = JSON.stringify(m.tokens);
  }

  // ----------------------------------------------------------------------------------------------
  // Windows and their roots
  // ----------------------------------------------------------------------------------------------

  /** A window's core root: `app.root` for the main window, one `app.surface` entry for a surface window. */
  openWindow(windowId: number, input: { material: Material; surface?: { id: string; ref: string; spot?: "app.surface" | "app.background" }; render?: boolean; session?: string; onlyPanel?: string }): string {
    this.windows.set(windowId, { material: input.material, frame: defaultFrameMetrics(this.opts.platform ?? "darwin"), narrow: false, ...(input.render === true ? { render: true as const } : {}), ...(input.session !== undefined && input.surface === undefined ? { session: input.session, ...(input.onlyPanel !== undefined ? { onlyPanel: input.onlyPanel } : {}) } : {}) });
    const id = this.mountId();
    const m: Mount = {
      id,
      kind: "root",
      windowId,
      layer: "core",
      entryId: "root",
      spot: input.surface === undefined ? "app.root" : (input.surface.spot ?? "app.surface"),
      ctx: { os: this.opts.os, safeMode: this.safeModeValue, ...(input.surface !== undefined ? { surface: input.surface.id } : {}) },
      styles: [],
      tokens: {},
      tokensKey: "",
      // The core's own page knows a session window too: its first row has no buttons to other places.
      props: input.session !== undefined && input.surface === undefined ? { session: input.session } : {},
      rootSpots: [input.surface === undefined ? "app.root" : (input.surface.spot ?? "app.surface")],
      ...(input.surface !== undefined ? { surfaceRef: input.surface.ref } : {}),
      children: new Map(),
    };
    this.retheme(m);
    this.mounts.set(id, m);
    return id;
  }

  /** The props the core gives the part it mounts in a window's `app.root`: the session of a session window; none otherwise. */
  private rootProps(parent: Mount, spot: string): Record<string, unknown> {
    if (parent.kind !== "root" || spot !== "app.root") return {};
    const { session, onlyPanel } = this.windows.get(parent.windowId) ?? {};
    return session === undefined ? {} : { session, ...(onlyPanel !== undefined ? { onlyPanel } : {}) };
  }

  /** The session a session window is given to (`openWindow`'s `session`); none for any other window. */
  sessionOfWindow(windowId: number): string | undefined {
    return this.windows.get(windowId)?.session;
  }

  closeWindow(windowId: number): void {
    for (const m of [...this.mounts.values()]) if (m.windowId === windowId) this.drop(m.id);
    this.windows.delete(windowId);
    this.opts.windowChanged?.(windowId, true);
    for (const [id, p] of this.#placeholders) if (p.windowId === windowId) this.#placeholders.delete(id);
  }

  /** Whether a window is a render window (`openWindow`'s `render`): its sealed-frame asks get placeholders, and what a
   *  sealed page there would say (visible, pressed, an answer) counts for nothing. */
  isRenderWindow(windowId: number | undefined): boolean {
    return windowId !== undefined && this.windows.get(windowId)?.render === true;
  }

  /** Binds a window's root document to its main frame, the first time it asks (its URL must be the core's). */
  private bindRoot(frame: FrameRef, windowId: number): Mount {
    if (!frame.url.startsWith("moss-core://app/") || (frame.parent !== undefined && frame.parent !== null)) throw new LayerError("not the core's root document");
    const root = [...this.mounts.values()].find((m) => m.kind === "root" && m.windowId === windowId);
    if (root === undefined) throw new LayerError("this window has no root");
    // It asks once for each load of it: a second time is a new page in the same window, and the parts the old one placed went with that. Each gets an
    // address that can still be loaded before the new page asks what to show, so that nothing has to find them gone.
    if (root.frame !== undefined) {
      this.byFrame.delete(root.frame.key);
      this.log(`layers: window ${windowId}'s page was loaded anew`);
      this.workLost(root);
      this.placedAnew(root);
    }
    root.frame = { key: frameKey(frame), processId: frame.processId, routingId: frame.routingId, ...(frame.osPid !== undefined ? { osPid: frame.osPid } : {}) };
    this.byFrame.set(root.frame.key, root.id);
    return root;
  }

  /** A window's page is another one now, or is about to be: what the last one placed has no frame any more. */
  private placedAnew(root: Mount): void {
    delete root.looks;
    root.loads = (root.loads ?? 0) + 1;
    for (const id of root.children.values()) {
      const m = this.mounts.get(id);
      if (m?.kind === "frame" && m.tokenState !== "issued" && m.tokenState !== "asleep") this.reissue(m);
    }
  }

  /** The process of a window's own page ended. True when the page is to be loaded again; false when it did that too often, and the person is asked. */
  pageEnded(windowId: number, end: PartEnd): boolean {
    const root = [...this.mounts.values()].find((m) => m.kind === "root" && m.windowId === windowId);
    if (root === undefined) return false;
    if (root.frame !== undefined) this.byFrame.delete(root.frame.key);
    delete root.frame;
    this.workLost(root);
    this.placedAnew(root);
    return this.comesBack(root, end);
  }

  /** A page is gone, and every page under it: what they held and had not saved is lost, but for a hold whose work comes back by itself (`survivesQuit`)
   *  or has its copy (`kept`). Called before anything of them is let go. */
  private workLost(m: Mount): void {
    const held: Mount[] = [];
    const under = (x: Mount): void => {
      if (this.holdsUnsaved(x) && x.heldKept !== true) held.push(x);
      for (const id of x.children.values()) { const child = this.mounts.get(id); if (child !== undefined) under(child); }
    };
    under(m);
    if (held.length === 0) return;
    this.log(`layers: unsaved work went with ${m.id} (${m.plugin?.id ?? "core"}): ${held.length} part(s)`);
    this.opts.onWorkLost?.(held.map((x) => this.heldTitle(x)));
  }

  /** Counts a stop and says it in the log: which part, why, and what comes of it. */
  private comesBack(m: Mount, end: PartEnd): boolean {
    const at = this.now();
    const n = m.stops !== undefined && at - m.stops.at < STAYED_UP_MS ? m.stops.n + 1 : 1;
    m.stops = { n, at };
    // A part MOSS doesn't ship says that it stopped, and waits: what it does at its start is its own.
    const own = m.kind === "root" || m.plugin?.source === "bundled";
    const again = own && n <= COMES_BACK;
    this.log(`layers: ${m.id} (${m.plugin?.id ?? "core"}) in window ${m.windowId} stopped (${endWords(end)}): ${again ? `it is loaded again, ${n} of ${COMES_BACK}` : own ? `it stopped ${n} times, its place says so` : "its place says so"}`);
    return again;
  }

  // ----------------------------------------------------------------------------------------------
  // Documents
  // ----------------------------------------------------------------------------------------------

  private mountId(): string {
    return `m${this.nextId++}`;
  }

  private docOf(m: Mount): Mount | undefined {
    let at: Mount | undefined = m;
    while (at !== undefined && at.kind === "inline") at = at.parent === undefined ? undefined : this.mounts.get(at.parent);
    return at;
  }

  private docByFrame(frame: FrameRef): Mount | undefined {
    const id = this.byFrame.get(frameKey(frame));
    return id === undefined ? undefined : this.mounts.get(id);
  }

  /** The layer of the document a frame is (a frame main bound to a mount), or undefined for any other frame. */
  layerOfFrame(frame: Pick<FrameRef, "processId" | "routingId">): string | undefined {
    const doc = this.docByFrame(frame as FrameRef);
    return doc?.kind === "frame" ? doc.layer : undefined;
  }

  /** The plugin whose OWN layer document `frame` is (a frame main bound to a mount of its layer, never an inline part of another
   *  plugin's document): its id and capabilities, or undefined for any other frame. What a drop on a page is judged by. */
  documentPlugin(frame: FrameRef): { pluginId: string; capabilities: ReadonlySet<string> } | undefined {
    const doc = this.docByFrame(frame);
    if (doc === undefined || doc.kind !== "frame" || doc.plugin === undefined || doc.plugin.layer !== doc.layer || doc.layer === "moss") return undefined;
    return { pluginId: doc.plugin.id, capabilities: doc.plugin.capabilities };
  }

  /** The document a frame is, or the error a layer gets. */
  private requireDoc(frame: FrameRef): Mount {
    const doc = this.docByFrame(frame);
    if (doc === undefined) {
      // Once per frame, ids and the document's scheme and host only (never its address, which carries a token).
      const key = `${frame.processId}:${frame.routingId}`;
      if (!this.unboundSeen.has(key) && this.unboundSeen.size < 200) {
        this.unboundSeen.add(key);
        let where = "?";
        try { const u = new URL(frame.url); where = `${u.protocol}//${u.host}`; } catch { /* not an address */ }
        this.log(`layers: a call from frame ${key} (${where}) that is bound to no mount`);
      }
      throw new LayerError("this document isn't bound to a mount");
    }
    return doc;
  }

  private post(mountId: string, message: LayerMessage): void {
    const m = this.mounts.get(mountId);
    if (m?.frame === undefined) return;
    try {
      this.send({ processId: m.frame.processId, routingId: m.frame.routingId }, message);
    } catch (err) {
      this.log(`layers: a message to ${mountId} was lost: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The protocol handler's question: may this layer serve a document for this token now? Spends the token's one
   *  load; undefined for a spent, unknown, expired or foreign token (403). */
  serveDocument(layer: string, token: string | null): Mount | undefined {
    if (token === null) return undefined;
    const id = this.byToken.get(token);
    const m = id === undefined ? undefined : this.mounts.get(id);
    if (m === undefined) {
      // Not a live address: one a mount spent. Its frame loads it again (the frame was made again, moved, or its parent never got
      // the newer address): the parent is sent a usable one, the load itself is refused.
      this.loadedAgain(layer, token);
      return undefined;
    }
    if (m.kind !== "frame" || m.layer !== layer) return undefined;
    if (m.tokenState !== "issued") {
      this.loadedAgain(layer, token);
      return undefined;
    }
    if (this.now() - (m.issuedAt ?? 0) > MOUNT_TOKEN_TTL_MS) {
      // Issued more than a minute before its frame loaded it (a part drawn late): a fresh address for its parent.
      this.sendFreshAddress(m, "its address expired before it loaded");
      return undefined;
    }
    m.tokenState = "served";
    m.allowedLayers = this.layerLabels();
    m.servedModule = this.assets(m).module;
    return m;
  }

  /** A frame mount's own address loaded a second time (`serveDocument`): its parent document gets a usable one in a
   *  `child-reload`, the same way a document loads again for a newly installed layer. The address that came is refused either
   *  way, and nothing is given to whatever loaded it: the new token goes to the mount's parent document alone. A mount whose
   *  newer address is still unspent is sent that one again (its parent never took it); one whose current address was spent
   *  gets a new one; an old address of a mount that has moved on to a newer, spent one is nothing (an old frame). */
  private loadedAgain(layer: string, token: string): void {
    const id = this.byToken.get(token) ?? this.spentTokens.get(token);
    const m = id === undefined ? undefined : this.mounts.get(id);
    if (m === undefined || m.kind !== "frame" || m.layer !== layer) {
      this.log(`layers: refused a document load (an address no mount holds)`);
      return;
    }
    if (m.token === token) this.sendFreshAddress(m, "its frame loaded its address again", true, true);
    else if (m.tokenState === "issued") this.sendFreshAddress(m, "its frame loaded an address it had replaced", false);
    else this.log(`layers: ${m.id} (${m.plugin?.id ?? "core"}): refused a load of an address it replaced (its frame has the newer one)`);
  }

  /** Sends a mount's parent the address to load now: a new one (`fresh`), or the current unspent one again. At most once a second
   *  per mount, so a parent that can't load it is never sent one in a loop. */
  private sendFreshAddress(m: Mount, why: string, fresh = true, current = false): void {
    const at = this.reloadedAt.get(m.id);
    if (at !== undefined && this.now() - at < 1_000) {
      this.log(`layers: ${m.id} (${m.plugin?.id ?? "core"}): refused a document load (${why}; a fresh address went less than a second ago)`);
      // The load that was refused is the frame's CURRENT address loaded a second time: it replaced the document the first load
      // drew, so the frame now shows a refused page and nothing else is coming (a blank window). Its parent is sent a fresh
      // address once the second is over (a few times at most), so the frame is never left without a document.
      if (current) this.retryAfterGuard(m, 1_000 - (this.now() - at) + 25, why);
      return;
    }
    this.reloadedAt.set(m.id, this.now());
    if (this.reloadedAt.size > 1024) this.reloadedAt.delete(this.reloadedAt.keys().next().value!);
    if (fresh) {
      this.refreshDocument(m, why);
      return;
    }
    if (m.kind !== "frame" || m.parent === undefined) return;
    const parent = this.mounts.get(m.parent);
    const parentDoc = parent === undefined ? undefined : this.docOf(parent);
    if (parentDoc === undefined) return;
    this.log(`layers: ${m.id} loads again (${why})`);
    this.opts.windowChanged?.(m.windowId, false, m.frame);
    if (parentDoc.kind === "root") this.post(m.id, { type: "leaving" });
    m.sent = true;
    this.post(parentDoc.id, { type: "child-reload", child: m.id, url: this.frameUrl(m), ...this.frameFlags(m) });
    this.awaitDrawn(m, parentDoc);
  }

  private retryAfterGuard(m: Mount, ms: number, why: string): void {
    if (this.retrying.has(m.id)) return;
    const recent = (this.retries.get(m.id) ?? []).filter((t) => this.now() - t < 30_000);
    if (recent.length >= 3) {
      this.log(`layers: ${m.id} (${m.plugin?.id ?? "core"}): not sent another address (its frame has loaded its address twice three times in 30 s)`);
      return;
    }
    this.retrying.add(m.id);
    const token = m.token;
    const run = () => {
      this.retrying.delete(m.id);
      // The mount may have been dropped, or given a newer address meanwhile by something else: nothing to add then.
      if (this.mounts.get(m.id) !== m || m.token !== token) return;
      recent.push(this.now());
      this.retries.set(m.id, recent);
      if (this.retries.size > 1024) this.retries.delete(this.retries.keys().next().value!);
      this.sendFreshAddress(m, `${why}, and its document was replaced by the second load`);
    };
    if (this.opts.later !== undefined) this.opts.later(run, ms);
    else { const t = setTimeout(run, ms); t.unref?.(); }
  }

  /** Every layer the registry has, by its origin label: what a document served now may frame. */
  layerLabels(): string[] {
    return [...new Set(["moss", ...this.plugins.map((p) => p.layer)])].sort();
  }

  /** A document served before a layer it now has to frame was installed: Chromium holds the frame's navigation to the
   *  document's own allowlist, so the document is loaded again (a fresh single-use token), and its parent swaps it in. */
  private refreshDocument(doc: Mount, why = "to frame a layer installed after it was served", first = false, gone = false): void {
    if (doc.kind !== "frame" || doc.parent === undefined) return;
    const parent = this.mounts.get(doc.parent);
    const parentDoc = parent === undefined ? undefined : this.docOf(parent);
    if (parentDoc === undefined) return;
    if (parentDoc.kind === "root") this.post(doc.id, { type: "leaving" });
    const url = this.reissue(doc);
    doc.sent = true;
    // The address is on its way: a load of the one it replaced that lands in the next second (the old document, still loading) must not
    // send it a second time, or the parent loads the same spent address twice and the second document can't bind (a window that "stopped
    // drawing" once the shell's frame did this: acceptance window-3 and plugin-app).
    this.reloadedAt.set(doc.id, this.now());
    this.log(`layers: ${doc.id} loads again ${why === "to frame a layer installed after it was served" ? why : `(${why})`}`);
    this.opts.windowChanged?.(doc.windowId, false, doc.frame);
    // The frame's flags go with it: a parent that builds the frame again (the core root) gives the new one the same `allow`.
    this.post(parentDoc.id, { type: "child-reload", child: doc.id, url, ...this.frameFlags(doc), ...(first ? { first: true as const } : {}), ...(gone ? { gone: true as const } : {}) });
    if (!gone) this.awaitDrawn(doc, parentDoc);
  }

  /** A window's root keeps the old document on the screen until the new one says it has drawn (`reportDrawn`), or until DRAWN_WITHIN_MS is over: then
   *  the new one takes the place as it is, and the log says so. Loaded again before it had drawn (two plugins one after the other), the first wait goes
   *  on: the window changes once, and no later than the first load would have had it. */
  private awaitDrawn(m: Mount, parentDoc: Mount): void {
    if (parentDoc.kind !== "root" || m.drawing !== undefined) return;
    const wait = {};
    m.drawing = wait;
    const over = () => {
      if (this.mounts.get(m.id) !== m || m.drawing !== wait) return;
      delete m.drawing;
      this.log(`layers: ${m.id} loaded again, but hasn't drawn all it shows after ${DRAWN_WITHIN_MS / 1_000} s: it takes the window all the same`);
      this.post(parentDoc.id, { type: "child-drawn", child: m.id, late: true });
    };
    if (this.opts.later !== undefined) this.opts.later(over, DRAWN_WITHIN_MS);
    else { const t = setTimeout(over, DRAWN_WITHIN_MS); t.unref?.(); }
  }

  /** A frame's document has drawn all it shows first. Told on only while its window's root waits for it. */
  reportDrawn(frame: FrameRef): void {
    const m = this.requireDoc(frame);
    if (m.drawing === undefined || m.parent === undefined) return;
    delete m.drawing;
    const parentDoc = this.docOf(this.mounts.get(m.parent)!);
    if (parentDoc !== undefined) this.post(parentDoc.id, { type: "child-drawn", child: m.id });
  }

  /** A document asks what it is: the root of its window, or the frame its token was issued for. */
  describe(frame: FrameRef, windowId: number, token: string | undefined): MountInfo {
    if (token === undefined || token === "") {
      const root = this.bindRoot(frame, windowId);
      const strings = this.stringsFor(root);
      root.stringsKey = JSON.stringify(strings);
      return { ...this.info(root), strings };
    }
    const id = this.byToken.get(token);
    const m = id === undefined ? undefined : this.mounts.get(id);
    if (m === undefined || m.kind !== "frame" || m.tokenState !== "served") throw new LayerError("no mount for this token");
    if (m.windowId !== windowId) throw new LayerError("the token belongs to another window");
    let url: URL;
    try {
      url = new URL(frame.url);
    } catch {
      throw new LayerError("not a layer document");
    }
    if (url.protocol !== "moss-plugin:" || url.host !== m.layer || url.searchParams.get("mount") !== token) throw new LayerError("the token was loaded elsewhere");
    const parentDoc = m.parent === undefined ? undefined : this.docOf(this.mounts.get(m.parent)!);
    if (parentDoc?.frame === undefined || frame.parent === undefined || frame.parent === null || frameKey(frame.parent) !== parentDoc.frame.key) {
      throw new LayerError("the frame isn't where the token placed it");
    }
    m.tokenState = "bound";
    m.frame = { key: frameKey(frame), processId: frame.processId, routingId: frame.routingId, ...(frame.osPid !== undefined ? { osPid: frame.osPid } : {}) };
    this.byFrame.set(m.frame.key, m.id);
    this.byToken.delete(token);
    this.spend(token, m.id);
    const sheets = this.sheetsFor(m);
    m.sheetsKey = JSON.stringify(sheets);
    const strings = this.stringsFor(m);
    m.stringsKey = JSON.stringify(strings);
    // The questions waiting, for a plugin that may read them.
    const heard = this.questionsFor(m);
    if (heard.length > 0) queueMicrotask(() => this.post(m.id, { type: "questions", questions: heard }));
    return { ...this.info(m), sheets, strings };
  }

  private context(m: Mount): MountContext {
    const w = this.windows.get(m.windowId);
    const bots = this.plugins.filter((p) => p.isBot && (!this.safeModeValue || SAFE_MODE_PLUGINS.includes(p.topId))).map((p) => ({ id: p.id, name: p.name ?? p.id }));
    return {
      ...(m.ctx.bot !== undefined ? { bot: m.ctx.bot } : {}),
      ...(m.ctx.surface !== undefined ? { surface: m.ctx.surface } : {}),
      ...(m.ctx.session !== undefined ? { session: m.ctx.session } : {}),
      os: m.ctx.os,
      material: w?.material ?? "none",
      safeMode: this.safeModeValue,
      window: { narrow: w?.narrow ?? false },
      ...(this.opaque ? { opaque: true } : {}),
      ...(w?.textFactor !== undefined ? { textFactor: w.textFactor } : {}),
      bots,
    };
  }

  /** The module and stylesheets a plugin's document loads, served from its own origin. */
  assets(m: Mount): { module?: string; css: string[] } {
    if (m.plugin === undefined) return { css: [] };
    if (m.plugin.topId === "moss") return { module: "/_moss/moss.js", css: ["/_moss/moss.css"] };
    const base = `/_p/${encodeURIComponent(m.plugin.id)}/`;
    const entry = m.plugin.clientEntry;
    const built = m.plugin.clientBuild;
    return {
      ...(entry !== undefined && /\.m?js$/.test(entry) ? { module: base + entry }
        : built !== undefined ? { module: builtClientUrl(m.plugin.id, built) } : {}),
      css: m.plugin.css.map((c) => base + c),
    };
  }

  private info(m: Mount): MountInfo {
    const a = this.assets(m);
    return {
      mount: m.id,
      pluginId: m.plugin?.id ?? "core",
      entryId: m.entryId,
      ...(m.component !== undefined ? { component: m.component } : {}),
      spot: m.spot,
      ...(m.key !== undefined ? { key: m.key } : {}),
      props: m.props,
      // A window's own part has its props from the core; any other from the document that placed it, which says them a moment after it made the frame.
      ...(m.kind === "frame" && m.propsTold !== true && m.parent !== undefined && this.mounts.get(m.parent)?.kind !== "root" ? { propsWait: true as const } : {}),
      tokens: m.tokens,
      context: this.context(m),
      // (A plugin whose build failed has no view, so no mount; an entry the core doesn't build is named, and is none a page can load.)
      ...(a.module !== undefined ? { module: a.module } : m.plugin !== undefined && m.plugin.clientEntry === undefined ? { preparing: true as const } : {}),
      css: a.css,
      ...(this.tabOf(m) !== undefined ? { tab: this.tabOf(m)! } : {}),
      ...(this.styledOf(m) ? { styled: true } : {}),
      ...(this.opts.sleepAfterMs !== undefined ? { sleepAfterMs: this.opts.sleepAfterMs } : {}),
    };
  }

  // ----------------------------------------------------------------------------------------------
  // Spots
  // ----------------------------------------------------------------------------------------------

  /** Whether a part declares a spot: its entry's `declares` or the root's own. A session's whole tab, composer included, in a
   *  frame whose size and covering a third party controls would be a clickjacking surface for the sends E-M3 counts as the
   *  user's, so only a part that declares the spot (the shell, for `main`) shows it. */
  private declares(m: Mount, spot: string): boolean {
    if (m.kind === "root") return m.rootSpots?.includes(spot) ?? false;
    // The slim column of a bot's stock tab is the shell's own (it draws it beside the tab, for the bot that shows), though the tab declares it.
    if (spot === "bot.side" && m.plugin?.topId === "moss" && m.plugin.source === "bundled") return true;
    // Where a bot's layout places `chrome.panels`, the shell's own part draws the panels the user opens: it holds the `panel` spot as the shell does.
    if (spot === "panel" && m.entryId === "chrome-panels" && m.plugin?.topId === "moss" && m.plugin.source === "bundled") return true;
    const entry = m.plugin?.entries.find((e) => e.id === m.entryId);
    return entry?.declares[spot] !== undefined;
  }

  /** The cell a part's spot is, in its context: its shape and what may show there, with the cell's context. */
  private cellOf(doc: Mount, part: Mount, spot: string, key: string | undefined, hints: { session?: string; bot?: string }) {
    const shape = spotInfo(spot)?.shape ?? part.plugin?.entries.find((e) => e.id === part.entryId)?.declares[spot]?.shape ?? "single";
    const cellKey = shape === "keyed" ? key : undefined;
    const session = doc.layer === "moss" && hints.session !== undefined ? hints.session : part.session ?? part.ctx.session;
    const ctx: CellContext = { ...part.ctx, safeMode: this.safeModeValue, ...(session !== undefined ? { session } : {}) };
    if (BOT_FROM_SHELL.has(spot) && doc.layer === "moss" && hints.bot !== undefined) ctx.bot = hints.bot;
    delete ctx.prefer;
    return { shape, cellKey, session, ctx };
  }

  /** The keys of the `main` spot's pages the running plugins offer (what a sidebar button's `opens` names). */
  mainKeys(): string[] {
    return [...new Set(this.plugins.flatMap((p) => p.entries.filter((e) => e.spot === "main" && e.kind === "component" && typeof e.key === "string").map((e) => e.key!)))].sort();
  }

  /** Entries are data in the owning plugin's language table. Leave the
   * registry and the original fields alone so a live switch is reversible. */
  private entryFields(entry: UiEntry): UiEntry["fields"] {
    const fields = entry.fields;
    if (typeof fields.title !== "string") return fields;
    const owner = entry.pluginId.split("/")[0]!;
    const key = `${entry.pluginId.replaceAll("/", ".")}.entry.${entry.id}.title`;
    const title = this.tableFor(owner).strings[key];
    return typeof title === "string" && title !== "" ? { ...fields, title } : fields;
  }

  /** The sidebar's app buttons (`sidebar.app` entries: what each opens, its title and icon), in the spot's order: for `shell.apps`, so a plugin's own
   *  sidebar can offer every button the stock one does. Only the sidebar part declares the spot; the main process reads it for the window. */
  appButtons(): { id: string; title: string; icon?: string }[] {
    const cell = resolveCell({ plugins: this.plugins, choices: this.choices, ctx: { os: this.opts.os, safeMode: this.safeModeValue }, tree: this.tree }, "sidebar.app");
    return cell.shown.flatMap((c) => {
      const f = this.entryFields(c.entry);
      const title = wordsOf(f.title, this.language);
      return typeof f.opens === "string" && title !== undefined ? [{ id: f.opens, title, ...(typeof f.icon === "string" && f.icon.length <= 512 ? { icon: f.icon } : {}) }] : [];
    });
  }

  /** A spot the part declares, as its entries (lane B's `useSpotEntries`, lane G's ask): for a part that draws them
   *  one at a time with `<Spot entry>` (the island's tabs, the pill's targets). In the spot's order; only the
   *  declaring part lists it. */
  entries(frame: FrameRef, mountId: string, spot: string, key?: string, bot?: string, session?: string): SpotEntryView[] {
    const doc = this.requireDoc(frame);
    const part = this.partIn(frame, mountId);
    if (!this.declares(part, spot)) return [];
    const { cellKey, ctx } = this.cellOf(doc, part, spot, key, { ...(bot !== undefined ? { bot } : {}), ...(session !== undefined ? { session } : {}) });
    // Every entry a plugin adds under a key of its own (the spot's `*`): the panels the shell's toggles list, the buttons the
    // composer adds to its row.
    if (key === OWN_PANELS_KEY && STOCK_KEYS[spot] !== undefined) {
      return addedCandidates({ plugins: this.plugins, ctx }, spot).map((c) => ({
        ref: entryRef(c.entry),
        id: c.entry.id,
        pluginId: c.plugin.id,
        pluginName: c.plugin.name ?? c.plugin.id,
        bundled: c.plugin.source === "bundled",
        ...(c.entry.key !== undefined ? { key: c.entry.key } : {}),
        ...(c.entry.order !== undefined ? { order: c.entry.order } : {}),
        fields: this.entryFields(c.entry),
      }));
    }
    const cell = resolveCell({ plugins: this.plugins, choices: this.choices, ctx, tree: this.tree }, spot, cellKey);
    return cell.shown.map((c) => ({
      ref: entryRef(c.entry),
      id: c.entry.id,
      pluginId: c.plugin.id,
      pluginName: c.plugin.name ?? c.plugin.id,
      bundled: c.plugin.source === "bundled",
      ...(c.entry.key !== undefined ? { key: c.entry.key } : {}),
      fields: this.entryFields(c.entry),
    }));
  }

  /** Resolves a spot that the part `mountId` declares, for the document `frame`. With `entry`, only that entry shows
   *  (`<Spot entry>`). With `instance` (the `<Spot>` asking), the answer's places are that instance's alone: two drawings of one
   *  spot and key (a message's add-on under each message) each get their own mounts, with their own address, props and size, and
   *  this resolve keeps and drops only its own instance's places, never a sibling's. */
  resolve(frame: FrameRef, mountId: string, spot: string, key?: string, hints: { session?: string; entry?: string; bot?: string; instance?: string } = {}): SpotView {
    const doc = this.requireDoc(frame);
    const part = this.mounts.get(mountId);
    if (part === undefined || this.docOf(part)?.id !== doc.id) {
      this.logRefusedPart("resolve", doc, mountId, part);
      throw new LayerError("that part isn't in this document");
    }
    if (hints.instance !== undefined && !isInstanceId(hints.instance)) throw new LayerError("bad request");
    const instance = hints.instance;
    // Only the trusted `moss` layer may say which kind of session a part shows (`when.session`).
    const { shape, cellKey, session, ctx } = this.cellOf(doc, part, spot, key, hints);
    const declared = this.declares(part, spot);
    // A part that won a cell, or declares its spot, may place the cell's runner-up inside itself (`<Spot entry>`): a bot's own Browser
    // panel around MOSS's stock one, or the shell's fallback to it. `entry="stock"` names the shipped (bundled `moss` tree's) one.
    const among = (plugins: readonly UiPlugin[]): { cell: ReturnType<typeof resolveCell>; shown: Candidate[] } | undefined => {
      if (!declared && hints.entry === undefined) return undefined;
      const cell = resolveCell({ plugins, choices: this.choices, ctx, tree: this.tree }, spot, cellKey);
      const ownWinner = hints.entry !== undefined && part.plugin !== undefined && cell.shown[0]?.plugin.id === part.plugin.id && cell.shown[0].entry.id === part.entryId;
      const runnerUp = hints.entry !== undefined && (declared || ownWinner)
        ? cell.runnersUp.find((c) => (hints.entry === "stock" ? c.plugin.topId === "moss" && c.plugin.source === "bundled" : entryRef(c.entry) === hints.entry))
        : undefined;
      if (!declared && runnerUp === undefined) return undefined;
      // A data entry is the declaring part's to draw (`entries`): nothing is mounted for it.
      let shown = cell.shown.filter((c) => c.entry.kind !== "data");
      if (runnerUp !== undefined && !(hints.entry === "stock" ? false : shown.some((c) => entryRef(c.entry) === hints.entry))) shown = [runnerUp];
      else if (hints.entry === "stock" && runnerUp === undefined) shown = shown.filter((c) => c.plugin.topId === "moss" && c.plugin.source === "bundled");
      if (part.surfaceRef !== undefined) shown = shown.filter((c) => entryRef(c.entry) === part.surfaceRef);
      if (hints.entry !== undefined) shown = shown.filter((c) => hints.entry === "stock" || entryRef(c.entry) === hints.entry);
      return { cell, shown };
    };
    let found = among(this.plugins);
    // A layer this document was served without can only be framed by one loaded again (below). While the document holds something of the
    // person's, the new part waits until it lets go (`refreshHolds`), and what shows without it stays.
    const isNew = (p: UiPlugin) => p.layer !== doc.layer && doc.allowedLayers?.includes(p.layer) === false;
    const waits = found?.shown.find((c) => c.entry.kind !== "web" && isNew(c.plugin));
    if (waits !== undefined && this.keepsDocument(doc)) {
      if (doc.layersWait !== true) this.log(`layers: ${doc.id} ${doc.held === true || this.asksDeep(doc) ? "holds unsaved work or an open dialog" : "is being typed in"}: ${waits.plugin.id} is placed once it lets go`);
      doc.layersWait = true;
      found = among(this.plugins.filter((p) => !isNew(p)));
    }
    if (found === undefined) return { spot, ...(cellKey !== undefined ? { key: cellKey } : {}), shape, items: [], hidden: false, conflict: false, undeclared: true };
    const { cell, shown } = found;
    const places = new Set<string>();
    const items: SpotItem[] = [];
    for (const c of shown) {
      const place = placeOf(instance, spot, cellKey, entryRef(c.entry));
      const existing = part.children.get(place);
      const child = existing === undefined ? undefined : this.mounts.get(existing);
      if (child === undefined && part.children.size >= (this.opts.maxPartChildren ?? MAX_PART_CHILDREN)) {
        // The cap holds a part to what it can hold: this instance gets no mount (it shows the spot's fallback, never an address
        // that would not serve), and the ones it has stay. Said once in a while, not at every respot of every instance.
        this.logChildCap(part, spot);
        continue;
      }
      places.add(place);
      const m = child ?? this.place(part, doc, c, spot, cellKey, ctx, cell.styles, session);
      if (child !== undefined) {
        m.styles = cell.styles;
        this.retheme(m);
      }
      part.children.set(place, m.id);
      items.push(this.item(m, part));
    }
    // What this resolve lets go: its own instance's places of this spot and key that no longer show. A `<Spot entry>` of a caller that
    // sends no instance holds only its own entry's place (the same spot's other `<Spot entry>`s, one per sidebar app button, hold
    // theirs, and each lets its own go when it unmounts: `release`); with an instance, the whole place set is the instance's own.
    const prefix = placesOf(instance, spot, cellKey);
    const mine = (place: string) => (hints.entry === undefined || instance !== undefined ? place.startsWith(prefix) : place === placeOf(undefined, spot, cellKey, hints.entry));
    for (const [place, id] of [...part.children]) {
      if (mine(place) && !places.has(place)) {
        part.children.delete(place);
        this.drop(id);
      }
    }
    const loadsAnew = doc.allowedLayers !== undefined && items.some((i) => i.kind === "frame" && i.layer !== doc.layer && !doc.allowedLayers!.includes(i.layer));
    if (loadsAnew) this.refreshDocument(doc);
    // A part placed or restyled inline changes the document's sheets.
    this.restyle(doc);
    return { spot, ...(cellKey !== undefined ? { key: cellKey } : {}), shape: cell.shape, items, hidden: cell.hidden, conflict: cell.conflict, ...(loadsAnew ? { loadsAnew: true as const } : {}) };
  }

  private capLoggedAt = new Map<string, number>();
  /** A part at `MAX_PART_CHILDREN` was asked to place one more: said in the log at most once a minute for each part. */
  private logChildCap(part: Mount, spot: string): void {
    const at = this.capLoggedAt.get(part.id);
    if (at !== undefined && this.now() - at < 60_000) return;
    this.capLoggedAt.set(part.id, this.now());
    if (this.capLoggedAt.size > 256) this.capLoggedAt.delete(this.capLoggedAt.keys().next().value!);
    this.log(`layers: ${part.id} (${part.plugin?.id ?? "core"}) already holds ${part.children.size} parts, the most it may: a ${spot} instance of it gets no part placed and shows its fallback`);
  }

  private place(parent: Mount, doc: Mount, c: Candidate, spot: string, key: string | undefined, ctx: CellContext, styles: Candidate[], session: string | undefined): Mount {
    const inline = c.plugin.layer === doc.layer && c.entry.kind === "component";
    const kind: Mount["kind"] = c.entry.kind === "web" ? "web" : inline ? "inline" : "frame";
    const m: Mount = {
      id: this.mountId(),
      kind,
      parent: parent.id,
      windowId: parent.windowId,
      layer: inline ? doc.layer : c.plugin.layer,
      plugin: c.plugin,
      entryId: c.entry.id,
      ...(c.entry.component !== undefined ? { component: c.entry.component } : {}),
      spot,
      ...(key !== undefined ? { key } : {}),
      ctx: { ...ctx },
      styles,
      tokens: {},
      tokensKey: "",
      // A session window's shell is told the session its window is given to, from its first frame (`app.root`'s `session`).
      props: this.rootProps(parent, spot),
      children: new Map(),
      ...(session !== undefined ? { session } : {}),
    };
    if (kind === "frame") {
      m.token = this.token();
      m.tokenState = "issued";
      m.issuedAt = this.now();
      this.byToken.set(m.token, m.id);
    }
    this.retheme(m);
    this.mounts.set(m.id, m);
    return m;
  }

  /** What a frame's `allow` carries, from main's own record of it: the same for its first load and every load again. */
  private frameFlags(m: Mount): { isolated?: true; autoplay?: true; microphone?: true } {
    return {
      ...(m.plugin?.isolated === true ? { isolated: true as const } : {}),
      // A background part's frame may play sound with no press from the user when its plugin holds `audio`.
      ...(m.spot === "app.background" && m.plugin?.capabilities.has("audio") === true ? { autoplay: true as const } : {}),
      // A frame whose own layer holds `microphone` (any plugin of it: a plugin and its children share one) may open it; main's
      // permission handlers say yes for that layer's origin only.
      ...(this.layerHolds(m.layer, "microphone") ? { microphone: true as const } : {}),
    };
  }

  /** What the person calls a part in a frame of its own: the app for its window, a panel's or a page's title, else its plugin's name. */
  private nameOf(m: Mount): string {
    if (m.spot === "app.root") return "MOSS Code";
    const entry = this.entryOf(m);
    return (entry && wordsOf(this.entryFields(entry).title, this.language)) ?? wordsOf(m.plugin?.name, this.language) ?? "Plugin";
  }

  private item(m: Mount, parent: Mount): SpotItem {
    const ref = `${m.plugin!.id}#${m.entryId}`;
    if (m.kind === "web") return { kind: "web", mount: m.id, ref, pluginId: m.plugin!.id, entryId: m.entryId };
    if (m.kind === "frame") {
      const isolated = { name: this.nameOf(m), ...this.frameFlags(m) };
      if (m.tokenState === "asleep") return { kind: "frame", mount: m.id, ref, pluginId: m.plugin!.id, entryId: m.entryId, layer: m.layer, url: "", asleep: true, ...isolated };
      return { kind: "frame", mount: m.id, ref, pluginId: m.plugin!.id, entryId: m.entryId, layer: m.layer, url: this.frameUrl(m), ...isolated };
    }
    return {
      kind: "inline",
      mount: m.id,
      ref,
      pluginId: m.plugin!.id,
      entryId: m.entryId,
      component: m.component ?? "",
      ...(m.tokensKey !== parent.tokensKey ? { tokens: m.tokens } : {}),
      context: this.context(m),
      ...(this.tabOf(m) !== undefined ? { tab: this.tabOf(m)! } : {}),
      ...(this.styledOf(m) ? { styled: true } : {}),
    };
  }

  private frameUrl(m: Mount): string {
    // A frame already loaded keeps its URL (its iframe doesn't reload); a new one carries its fresh token.
    return `moss-plugin://${m.layer}/?mount=${m.token ?? "spent"}`;
  }

  // ----------------------------------------------------------------------------------------------
  // Across a frame's edge
  // ----------------------------------------------------------------------------------------------

  private childOf(frame: FrameRef, child: string): Mount {
    const doc = this.requireDoc(frame);
    const m = this.mounts.get(child);
    const parent = m?.parent === undefined ? undefined : this.mounts.get(m.parent);
    if (m === undefined || parent === undefined || this.docOf(parent)?.id !== doc.id) throw new LayerError("not a child of this document");
    return m;
  }

  /** New props for a child frame, from the document that placed it. */
  setProps(frame: FrameRef, child: string, props: unknown): void {
    const m = this.childOf(frame, child);
    // The same props again (the holding document drew again) change nothing for the child: no message. A child that loads
    // again reads them from `describe`, not from this message.
    const same = JSON.stringify(m.props ?? null) === JSON.stringify(props ?? null);
    m.props = props;
    const first = m.propsTold !== true;
    m.propsTold = true;
    if (m.kind === "frame" && (first || !same)) this.post(m.id, { type: "props", mount: m.id, props });
  }

  /** The props a document gave a child were too large to take: a child that waits for its first ones is drawn without them. */
  propsDropped(frame: FrameRef, child: string): void {
    const m = this.childOf(frame, child);
    if (m.propsTold !== true) this.setProps(frame, child, m.props);
  }

  /** A frame calls a callback its parent handed it: the call goes to the parent's document. */
  callback(frame: FrameRef, id: string, args: unknown[]): void {
    const m = this.requireDoc(frame);
    if (m.kind !== "frame" || m.parent === undefined) return;
    const parentDoc = this.docOf(this.mounts.get(m.parent)!);
    if (parentDoc !== undefined) this.post(parentDoc.id, { type: "callback", child: m.id, id, args });
  }

  /** A frame's content height, for its parent to size it. */
  reportSize(frame: FrameRef, height: number): void {
    const m = this.requireDoc(frame);
    if (m.kind !== "frame" || m.parent === undefined || !Number.isFinite(height)) return;
    const parentDoc = this.docOf(this.mounts.get(m.parent)!);
    if (height <= 0) this.log(`layers: ${m.id} (${m.plugin?.id ?? "core"}) reported a height of ${Math.round(height)}`);
    if (parentDoc !== undefined) this.post(parentDoc.id, { type: "child-size", child: m.id, height: Math.max(0, Math.min(100_000, Math.round(height))) });
  }

  /** Parts the document no longer shows. */
  release(frame: FrameRef, mounts: readonly string[]): void {
    for (const id of mounts) {
      let m: Mount;
      try {
        m = this.childOf(frame, id);
      } catch {
        continue;
      }
      const parent = this.mounts.get(m.parent!);
      for (const [place, child] of [...(parent?.children ?? [])]) if (child === id) parent!.children.delete(place);
      this.drop(id);
    }
  }

  /** A fresh single-use URL for a child frame, after its layer stopped. */
  reload(frame: FrameRef, child: string): string | undefined {
    // A document restarting itself must not navigate to its spent URL. Its parent
    // alone receives the new address, through the usual guarded reload path.
    const doc = this.requireDoc(frame);
    if (doc.kind === "frame" && doc.id === child) {
      this.sendFreshAddress(doc, "its editor requested a restart", true, true);
      return undefined;
    }
    const m = this.childOf(frame, child);
    if (m.kind !== "frame") return undefined;
    return this.reissue(m);
  }

  /** Drops a frame's document and everything under it, and issues a fresh single-use token for its next load. */
  private reissue(m: Mount): string {
    this.opts.onGone?.(m.id);
    delete m.layersWait;
    delete m.outlived;
    delete m.typing;
    for (const id of [...m.children.values()]) this.drop(id);
    m.children.clear();
    // A new document holds nothing yet.
    if (m.held === true) {
      delete m.held;
      delete m.heldSurvivesQuit;
      delete m.heldKept;
      this.refreshHolds(m);
      this.opts.onHoldChange?.();
    }
    delete m.sent;
    delete m.looks;
    if (m.frame !== undefined) {
      this.byFrame.delete(m.frame.key);
      if (m.frame.osPid !== undefined) m.before = m.frame.osPid;
    }
    delete m.frame;
    if (m.token !== undefined) { this.byToken.delete(m.token); this.spend(m.token, m.id); }
    delete m.allowedLayers;
    m.token = this.token();
    m.tokenState = "issued";
    m.issuedAt = this.now();
    this.byToken.set(m.token, m.id);
    return this.frameUrl(m);
  }

  private spend(token: string, mountId: string): void {
    this.spentTokens.set(token, mountId);
    if (this.spentTokens.size > 2048) this.spentTokens.delete(this.spentTokens.keys().next().value!);
  }

  private drop(id: string, top = true): void {
    const m = this.mounts.get(id);
    if (m === undefined) return;
    this.opts.onGone?.(id);
    for (const child of m.children.values()) this.drop(child, false);
    if (m.token !== undefined) this.byToken.delete(m.token);
    if (m.frame !== undefined) this.byFrame.delete(m.frame.key);
    this.mounts.delete(id);
    // A held frame gone from under a parent frame: the parent holds no more for it.
    if (top && m.parent !== undefined) this.refreshHolds(this.mounts.get(m.parent));
    if (m.held === true) this.opts.onHoldChange?.();
  }

  /** Whether a frame holds itself awake, or any frame placed under it (or under its inline parts) does: a frame that sleeps
   *  takes its children with it, so a held child holds its ancestors. */
  private heldDeep(m: Mount): boolean {
    if (m.held === true) return true;
    for (const id of m.children.values()) {
      const child = this.mounts.get(id);
      if (child !== undefined && this.heldDeep(child)) return true;
    }
    return false;
  }

  /** Whether a frame, or any frame placed under it, holds work to ask about before it goes (a hold without `survivesQuit`). `unkept`: work with no copy only. */
  private asksDeep(m: Mount, unkept = false): boolean {
    if (m.held === true && m.heldSurvivesQuit !== true && !(unkept && m.heldKept === true)) return true;
    for (const id of m.children.values()) {
      const child = this.mounts.get(id);
      if (child !== undefined && this.asksDeep(child, unkept)) return true;
    }
    return false;
  }

  /** Whether a frame, or any placed under it, has a copy of what it holds, however old. */
  private copyDeep(m: Mount): boolean {
    return m.heldKept !== undefined || [...m.children.values()].some((id) => { const child = this.mounts.get(id); return child !== undefined && this.copyDeep(child); });
  }

  /** Whether somebody is typing in a frame's document, or in one under it: those go with it. */
  private typingDeep(m: Mount): boolean {
    return m.typing === true || [...m.children.values()].some((id) => { const child = this.mounts.get(id); return child !== undefined && this.typingDeep(child); });
  }

  /** Whether a document isn't to be loaded again for a new layer now: it holds itself (Settings is open in it, or something typed), a
   *  frame under it holds work that would be lost with it, or somebody is typing in either. */
  private keepsDocument(doc: Mount): boolean {
    return doc.held === true || this.asksDeep(doc) || this.typingDeep(doc);
  }

  /** Somebody types in this frame's document, or no more: what waited for that is done now. */
  typing(frame: FrameRef, on: boolean): void {
    const doc = this.requireDoc(frame);
    if (doc.kind !== "frame" || (doc.typing === true) === on) return;
    if (on) doc.typing = true;
    else {
      delete doc.typing;
      this.refreshHolds(doc);
      this.syncFrames();
    }
  }

  /** Tells each parent document, from `from` up, of a frame whose holding changed (`child-hold`): `survivesQuit` when every
   *  hold at or under it is one whose work comes back by itself. */
  private refreshHolds(from: Mount | undefined): void {
    let at = from;
    while (at !== undefined) {
      const doc = this.docOf(at);
      if (doc === undefined || doc.kind !== "frame" || doc.parent === undefined) return;
      // What waited for it to let go is asked for again.
      if (doc.layersWait === true && !this.keepsDocument(doc)) {
        delete doc.layersWait;
        this.post(doc.id, { type: "respot" });
      }
      const held = this.heldDeep(doc);
      const now = !held ? "none" : this.asksDeep(doc, true) ? (this.copyDeep(doc) ? "older" : "asks") : this.asksDeep(doc) ? "kept" : "survives";
      if ((doc.heldTold ?? "none") !== now) {
        doc.heldTold = now;
        const parent = this.mounts.get(doc.parent);
        const parentDoc = parent === undefined ? undefined : this.docOf(parent);
        if (parentDoc !== undefined) this.post(parentDoc.id, { type: "child-hold", child: doc.id, held, ...(now === "survives" ? { survivesQuit: true as const } : now === "kept" ? { kept: true as const } : now === "older" ? { kept: "older" as const } : {}) });
      }
      at = this.mounts.get(doc.parent);
    }
  }

  /** The titles of the panels that hold unsaved work now (a frame that holds itself, by its entry's title, else its plugin's name):
   *  what Quit says it would lose. One per frame, in no set order. A hold whose work comes back by itself (`survivesQuit`) is
   *  not in it: nothing is lost. */
  heldTitles(): string[] {
    return [...this.mounts.values()].filter((m) => this.holdsUnsaved(m)).map((m) => this.heldTitle(m));
  }

  /** Whether a part in this window holds unsaved work now. */
  windowHolds(windowId: number): boolean {
    return [...this.mounts.values()].some((m) => m.windowId === windowId && this.holdsUnsaved(m));
  }

  /** Which panels those are: two of one title are two. */
  heldPanelIds(): string[] {
    return [...this.mounts.entries()].filter(([, m]) => this.holdsUnsaved(m)).map(([id]) => id);
  }

  /** Those of them whose work has its copy: it comes back when the part is opened again. */
  keptTitles(): string[] {
    return [...this.mounts.values()].filter((m) => this.holdsUnsaved(m) && m.heldKept === true).map((m) => this.heldTitle(m));
  }

  private holdsUnsaved(m: Mount): boolean {
    return m.kind === "frame" && m.held === true && m.heldSurvivesQuit !== true;
  }

  private heldTitle(m: Mount): string {
    const entry = this.plugins.find((p) => p.id === m.plugin?.id)?.entries.find((e) => e.id === m.entryId);
    return String((entry && this.entryFields(entry).title) ?? m.plugin?.name ?? "");
  }

  /** A frame holds itself awake (it has unsaved work) or lets go: its parent is told, and it isn't put to sleep meanwhile.
   *  `survivesQuit`: the work comes back by itself, so the hold keeps the frame awake but is nothing to ask about before a
   *  quit, a restart or a close. The frame is the caller's own document, never a child it names: no frame holds another's. */
  holdAwake(frame: FrameRef, held: boolean, survivesQuit = false, kept: boolean | "older" = false): void {
    const doc = this.requireDoc(frame);
    if (doc.kind !== "frame" || doc.parent === undefined) return;
    const survives = held && survivesQuit, copied = held && !survives && kept !== false ? kept : undefined;
    if ((doc.held === true) === held && (doc.heldSurvivesQuit === true) === survives && doc.heldKept === copied) return;
    const wasHeld = doc.held === true;
    if (held) doc.held = true;
    else delete doc.held;
    if (survives) doc.heldSurvivesQuit = true;
    else delete doc.heldSurvivesQuit;
    if (copied !== undefined) doc.heldKept = copied;
    else delete doc.heldKept;
    this.refreshHolds(doc);
    this.opts.onHoldChange?.();
    // A change that came while it held (a plugin's new client) is taken now.
    if (!held && wasHeld) this.syncFrames();
  }

  /** A frame far from the screen for a while sleeps (§5.5): its document and everything under it go, and its process
   *  with them once no other frame of that layer is left; it wakes rebuilt from the core's state, with a fresh token. */
  sleep(frame: FrameRef, child: string): boolean {
    const m = this.childOf(frame, child);
    if (m.kind !== "frame" || m.tokenState === "asleep") return false;
    // A frame holding unsaved work, or one with a held frame under it, isn't put to sleep.
    if (this.heldDeep(m)) return false;
    this.opts.onGone?.(m.id);
    for (const id of [...m.children.values()]) this.drop(id);
    m.children.clear();
    if (m.frame !== undefined) this.byFrame.delete(m.frame.key);
    delete m.frame;
    if (m.token !== undefined) this.byToken.delete(m.token);
    delete m.token;
    m.tokenState = "asleep";
    return true;
  }

  /** Wakes a sleeping frame (or reloads one whose layer stopped): a fresh single-use URL. */
  wake(frame: FrameRef, child: string): string | undefined {
    return this.reload(frame, child);
  }

  // ----------------------------------------------------------------------------------------------
  // Surfaces (the island, the pill: `app.surface` entries with a `window`)
  // ----------------------------------------------------------------------------------------------

  /** The surfaces to open: every `app.surface` entry with a `window` that may run now. Its id is the surface's. What it may do is
   *  what its plugin's capabilities say, never its id: `floats` (`overlay`: above everything, on every Space, any size) and
   *  `cards` (`window.cards` with `approvals` and `approvals.all`: it draws the pending cards while the main window is not in front). */
  surfaceEntries(): SurfaceEntry[] {
    const out: SurfaceEntry[] = [];
    for (const p of this.plugins) {
      if (this.safeModeValue && !SAFE_MODE_PLUGINS.includes(p.topId)) continue;
      for (const e of p.entries) {
        if (e.spot !== "app.surface" || e.window === undefined || e.kind !== "component") continue;
        const os = e.when?.os;
        if (os !== undefined && !os.includes(this.opts.os)) continue;
        const caps = p.capabilities;
        out.push({
          id: e.id, ref: entryRef(e), pluginId: p.id, title: String(this.entryFields(e).title ?? p.name ?? p.id), window: e.window,
          floats: caps.has("overlay"),
          cards: e.window.cards === true && caps.has("approvals") && caps.has("approvals.all"),
          stepsAside: e.window.front === "steps-aside",
          tap: e.window.summon?.includes("tap") === true,
          moves: e.window.moves === true,
          withApps: e.window.with === "apps",
          ...(e.when?.setting !== undefined ? { setting: e.when.setting } : {}),
          ...(e.when?.anySetting !== undefined ? { anySetting: e.when.anySetting } : {}),
        });
      }
    }
    return out;
  }

  /** The lines plugins add to the tray menu (`app.tray` entries, with the `tray` capability): one that hides and shows a surface of
   *  the plugin's own (`toggles`, by that surface's ref), or runs a command of its own (`command`). */
  trayEntries(): TrayEntry[] {
    const out: TrayEntry[] = [];
    for (const p of this.plugins) {
      if (this.safeModeValue && !SAFE_MODE_PLUGINS.includes(p.topId)) continue;
      if (!p.capabilities.has("tray")) continue;
      const first = out.length;
      for (const e of p.entries) {
        if (e.spot !== "app.tray" || e.kind !== "data") continue;
        // A few lines each, so no plugin fills the menu: the menu is the user's.
        if (out.length - first >= TRAY_LINES_PER_PLUGIN || out.length >= TRAY_LINES_MAX) break;
        const title = this.entryFields(e).title;
        if (typeof title !== "string") continue;
        const os = e.when?.os;
        if (os !== undefined && !os.includes(this.opts.os)) continue;
        const toggles = typeof e.fields.toggles === "string" ? e.fields.toggles : undefined;
        const command = typeof e.fields.command === "string" ? e.fields.command : undefined;
        if (toggles !== undefined) {
          // Only a surface of the plugin's own that is there.
          const target = p.entries.find((x) => x.spot === "app.surface" && x.id === toggles && x.window !== undefined);
          if (target === undefined) continue;
          out.push({ ref: entryRef(e), pluginId: p.id, pluginName: p.name ?? p.id, title, surface: entryRef(target) });
        } else if (command !== undefined) out.push({ ref: entryRef(e), pluginId: p.id, pluginName: p.name ?? p.id, title, command });
      }
    }
    return out;
  }

  /** The parts to keep running in the background: every `app.background` component that may run now, each in a hidden window of its own.
   *  `ref` is the window's name (the entry's plugin and id, which never repeats across plugins); `audio` says whether its plugin
   *  holds the `audio` capability, the only plugin whose window may start sound with no press from the user; `microphone` says whether
   *  it holds that one (a window's open stream ends with the capability, so a change makes a new window). */
  backgroundEntries(): { ref: string; pluginId: string; audio: boolean; microphone: boolean }[] {
    const out: { ref: string; pluginId: string; audio: boolean; microphone: boolean }[] = [];
    for (const p of this.plugins) {
      if (this.safeModeValue && !SAFE_MODE_PLUGINS.includes(p.topId)) continue;
      for (const e of p.entries) {
        if (e.spot !== "app.background" || e.kind !== "component") continue;
        const os = e.when?.os;
        if (os !== undefined && !os.includes(this.opts.os)) continue;
        out.push({ ref: entryRef(e), pluginId: p.id, audio: p.capabilities.has("audio"), microphone: p.capabilities.has("microphone") });
      }
    }
    return out;
  }

  /** Whether the plugin whose layer is `layer` (its origin's host, `moss-plugin://<layer>/`) holds a capability now. Main's permission
   *  handlers judge a microphone request by it: the layer is read from the frame's own address, which only that plugin's files can have. */
  layerHolds(layer: string, capability: string): boolean {
    return this.plugins.some((p) => p.layer === layer && p.capabilities.has(capability));
  }

  /** Whether a layer is a plugin's that declares servers of its own (`host.outside.servers`): its frames may show their
   *  loopback pages (`server-frames.ts`). */
  layerServesPages(layer: string): boolean {
    return this.plugins.some((p) => p.layer === layer && p.servesPages === true);
  }

  /** The surface window a document may steer: the frame its window's root placed, and only that one. */
  surfaceOf(frame: FrameRef): number | undefined {
    const doc = this.docByFrame(frame);
    const parent = doc?.parent === undefined ? undefined : this.mounts.get(doc.parent);
    return doc !== undefined && doc.kind === "frame" && parent?.kind === "root" && parent.surfaceRef !== undefined ? doc.windowId : undefined;
  }

  // ----------------------------------------------------------------------------------------------
  // The menu and drag brokers (brokers.ts)
  // ----------------------------------------------------------------------------------------------

  /** Where a document sits in its window: each step from the root down, the document holding a frame and that frame's
   *  mount, so the core can ask each for its child's place (the menu broker). */
  placeOf(frame: FrameRef): { windowId: number; steps: { parent: { processId: number; routingId: number }; child: string }[] } {
    const doc = this.requireDoc(frame);
    const steps: { parent: { processId: number; routingId: number }; child: string }[] = [];
    let at: Mount | undefined = doc;
    while (at !== undefined && at.kind !== "root") {
      const parentDoc: Mount | undefined = at.parent === undefined ? undefined : this.docOf(this.mounts.get(at.parent)!);
      if (parentDoc?.frame === undefined) throw new LayerError("the document has no place in a window");
      steps.unshift({ parent: { processId: parentDoc.frame.processId, routingId: parentDoc.frame.routingId }, child: at.id });
      at = parentDoc;
    }
    return { windowId: doc.windowId, steps };
  }

  /** Checks that a part is in the document `frame` (throws otherwise) and gives its plugin's id. A part whose
   *  document isn't its own plugin's layer — a layout part drawn inline in another plugin's document — acts in no
   *  plugin's name: api, open and the terminal hand-over all refused for it (the review's S1). */
  partOf(frame: FrameRef, mountId: string): string {
    return this.actInThisLayer(frame, mountId).plugin?.id ?? "core";
  }

  /** Whether a part is kept in the background (`app.background`, a hidden window with no user in front of it): it or a
   *  part it is under sits in that spot. The part must be in the document `frame` (throws otherwise). */
  inBackground(frame: FrameRef, mountId: string): boolean {
    return this.#underBackground(this.partIn(frame, mountId));
  }

  /** Whether a part sits in `app.background`, or under a part that does. */
  #underBackground(part: Mount): boolean {
    let m: Mount | undefined = part;
    for (let depth = 0; m !== undefined && depth < 32; depth++) {
      if (m.spot === "app.background") return true;
      m = m.parent === undefined ? undefined : this.mounts.get(m.parent);
    }
    return false;
  }

  /** The capabilities of a part's plugin, the part being in the document `frame` (throws otherwise). A layout part in
   *  another plugin's document doesn't act for its plugin, so its capabilities count for nothing (the review's S1). */
  capabilitiesOf(frame: FrameRef, mountId: string): ReadonlySet<string> {
    return this.actInThisLayer(frame, mountId).plugin?.capabilities ?? new Set();
  }

  /** A part whose document isn't its own plugin's layer acts in no plugin's name (the review's S1): every door that
   *  would run as the plugin refuses it. Data-only reads stay on `partIn`. */
  private actInThisLayer(frame: FrameRef, mountId: string): Mount {
    const part = this.partIn(frame, mountId);
    const doc = this.docOf(part);
    if (part.kind === "inline" && part.plugin !== undefined && doc !== undefined && part.plugin.layer !== doc.layer) throw new LayerError("a layout part acts only in its own layer's document");
    return part;
  }

  /** A web page part placed by the document `frame` (throws otherwise): its plugin, its page and its window. */
  webOf(frame: FrameRef, mountId: string): { plugin: UiPlugin; web: Readonly<Record<string, unknown>>; windowId: number } {
    const doc = this.requireDoc(frame);
    const m = this.mounts.get(mountId);
    const parent = m?.parent === undefined ? undefined : this.mounts.get(m.parent);
    if (m === undefined || m.kind !== "web" || parent === undefined || this.docOf(parent)?.id !== doc.id || m.plugin === undefined) throw new LayerError("that web part isn't in this document");
    const web = this.entryOf(m)?.web;
    if (web === undefined) throw new LayerError("that part has no page");
    return { plugin: m.plugin, web, windowId: doc.windowId };
  }

  private partIn(frame: FrameRef, mountId: string): Mount {
    const doc = this.requireDoc(frame);
    const part = this.mounts.get(mountId);
    if (part === undefined || this.docOf(part)?.id !== doc.id) {
      this.logRefusedPart("part", doc, mountId, part);
      throw new LayerError("that part isn't in this document");
    }
    return part;
  }

  private refusedParts = new Set<string>();
  private unboundSeen = new Set<string>();
  /** Which document a part was asked of when it isn't that document's: once per pair, ids and states only (the row-22 diagnosis). */
  private logRefusedPart(door: string, doc: Mount, mountId: string, part: Mount | undefined): void {
    const key = `${doc.id}>${mountId}`;
    if (this.refusedParts.has(key) || this.refusedParts.size > 200) return;
    this.refusedParts.add(key);
    const holder = part === undefined ? undefined : this.docOf(part);
    this.log(`layers: ${door} ${mountId} asked of document ${doc.id} (${doc.plugin?.id ?? "core"} w${doc.windowId} ${doc.tokenState ?? "?"}): ${part === undefined ? "no such mount" : `it is a ${part.kind} of ${holder?.id ?? "no document"} (${part.plugin?.id ?? "core"} ${part.tokenState ?? "?"})`}`);
  }

  /** A part offers data for a drag: a single-use token for the drag's data, or the reason it can't. */
  dragOffer(frame: FrameRef, mountId: string, raw: unknown): { token: string } | { error: string } {
    const part = this.actInThisLayer(frame, mountId);
    const offer = checkDragOffer(raw, part.plugin?.capabilities ?? new Set());
    if ("error" in offer) return offer;
    for (const [t, g] of this.grants) if (this.now() - g.at > DRAG_GRANT_TTL_MS) this.grants.delete(t);
    const token = this.token();
    this.grants.set(token, { offer, windowId: part.windowId, at: this.now() });
    return { token };
  }

  /** The part a drag was dropped on claims its data: once, within a minute, in the same window, if its plugin may. */
  dragClaim(frame: FrameRef, mountId: string, token: string): DragOffer | { error: string } {
    const part = this.actInThisLayer(frame, mountId);
    const grant = this.grants.get(token);
    this.grants.delete(token);
    if (grant === undefined || this.now() - grant.at > DRAG_GRANT_TTL_MS || grant.windowId !== part.windowId) return { error: "no such drag" };
    if (!mayClaim(grant.offer.type, part.plugin?.capabilities ?? new Set())) return { error: "this part's plugin may not hold that" };
    return grant.offer;
  }

  // ----------------------------------------------------------------------------------------------
  // Sealed frames (spec §5.5; E-M3): the parts' holes for a card's fields and buttons, one frame each, from the
  // app's own scheme. A part with the `approvals` capability places and positions them, and sees nothing of them.
  // ----------------------------------------------------------------------------------------------

  /** A seal frame is private (the puzzle's own promise), kept by the app's own store rather than this one; the
   *  `sealed(seed)` handler fills it at boot. */
  sealed?: SealedFrames;

  /** The name a bot goes by on a card ("Alpha"), from its id; the app fills it in. */
  sessionName?: (id: string) => string | undefined;
  botName?: (id: string) => string | undefined;

  /** The icons of the apps cards ask about, from the environment whose card it is (`settings.icon`); the app fills in the call. */
  appIcon?: (computer: string, id: string) => Promise<unknown>;
  readonly appIcons = new AccessIcons(async (computer, id) => this.appIcon?.(computer, id));

  /** Waits a moment for the icon a token's card shows, where one is on its way (AccessIcons). */
  async iconReady(token: string): Promise<void> {
    const card = this.sealed?.sealedCardOf(token);
    if (card !== undefined) await Promise.all([this.appIcons.ready(card), this.sealed!.unlocks.ready(card)]);
  }

  /** A part asks for one sealed element's frame: `field:<name>` or `button:<option>` (with the look it asks the button
   *  to wear). Refused for a part whose plugin lacks `approvals` (§5.5: a component gets sealed frames only then; the OK
   *  carries it), and for a draft asked outside the plugin's own layer's document. Returns the single-use URL the part
   *  puts in the iframe's src; `""` for a field the card doesn't have (nothing to draw, so nothing is placed); and
   *  undefined while the app has not yet heard of the card (the part asks again). */
  sealedFrameOf(frame: FrameRef, mountId: string, cardId: string, element: string, look?: string, given?: Readonly<Record<string, string>>): string | undefined {
    let windowId: number | undefined;
    try {
      const part = this.actInThisLayer(frame, mountId);
      windowId = part.windowId;
      // A render window's part gets a placeholder, never a minted frame, and its ask is no step of the card's timing.
      if (this.isRenderWindow(windowId)) return this.#placeholderOf(part, cardId, element, look);
      const url = this.#sealedFrameOf(part, cardId, element, look, given);
      this.onSealedAsk?.(cardId, windowId, url === undefined ? "not yet" : url === "" ? "absent" : "made");
      return url;
    } catch (err) {
      if (!this.isRenderWindow(windowId)) this.onSealedAsk?.(cardId, windowId, "refused");
      throw err;
    }
  }

  /** Whether a card is the person's own (what they started): MOSS's own part may place its whole page (`own`) in the window, so it needs no window. */
  personsOwn?: (cardId: string) => boolean;

  /** The whole page of a card (every field, its boxes, its Review and its buttons) goes to MOSS's own part alone, and only for what the person started. */
  #wholePageFor(part: Mount, cardId: string): void {
    if (!isOwn(part.plugin) || this.personsOwn?.(cardId) !== true) throw new LayerError("a card's whole page is MOSS's own to place, for what the person started");
  }

  /** Opens the app's own page for a card (index.ts's fallback window), for a part's Review control. */
  onCardPage?: (cardId: string) => Promise<boolean>;

  /** A part asks for the app's own page of a plugin's OK card it places (its Review): the same placing rule as its
   *  frames (the `approvals` capability; a card with no bot is the moss tree's alone), and only a plugin's OK card. */
  async cardPageOf(frame: FrameRef, mountId: string, cardId: string): Promise<boolean> {
    const part = this.actInThisLayer(frame, mountId);
    if (!part.plugin?.capabilities.has("approvals")) throw new LayerError("opening a card's page takes the approvals capability");
    const card = this.sealed?.get(cardId);
    if (card === undefined) return false;
    if (!this.#mayPlace(part.plugin, card)) throw new LayerError("opening a card's page takes a card of this plugin's own tools, or the approvals.all capability");
    if (!reviewable(card)) return false;
    return (await this.onCardPage?.(cardId)) ?? false;
  }

  /** Whether a surface that draws the cards (`window.cards`) may be given this card's frames now: only for a card the engine's
   *  router placed on the island (lane RT, §3.5). */
  cardSurfaceMayDraw?: (cardId: string) => boolean;

  /** Whether a plugin may place a card's sealed frames: any card with `approvals.all`, else a card the core says is its own
   *  (`ownedBy`, by top-level id: the card a call to its own tool raised, or its moved bot's), as the core tells it of them. */
  #mayPlace(plugin: UiPlugin, card: { ownedBy?: readonly string[] }): boolean {
    if (plugin.capabilities.has("approvals") && plugin.capabilities.has("approvals.all")) return true;
    const owner = plugin.id.split("/")[0]!;
    return (card.ownedBy ?? []).includes(owner);
  }

  /** The `app.surface` entry a part is in or under (a surface's document draws its one entry), or undefined. */
  #surfaceEntryOf(part: Mount): UiEntry | undefined {
    let m: Mount | undefined = part;
    for (let depth = 0; m !== undefined && depth < 32; depth++) {
      if (m.spot === "app.surface") return this.entryOf(m);
      m = m.parent === undefined ? undefined : this.mounts.get(m.parent);
    }
    return undefined;
  }

  /** The part that shows a card's own session's conversation asks for the key, or keeps a note: the same placing rule as for its frames. */
  mayAnswerWith(frame: FrameRef, mountId: string, cardId: string): { windowId: number } {
    const part = this.actInThisLayer(frame, mountId);
    const card = this.sealed?.get(cardId);
    if (card === undefined || !part.plugin?.capabilities.has("approvals") || !this.#mayPlace(part.plugin, card)) throw new LayerError("not a card this part shows");
    return { windowId: part.windowId };
  }

  /** Hears what came of each sealed frame's ask (the app's timing lines): made, not yet (the app hasn't heard of the card,
   *  or it is past), absent (a field the card lacks), or refused. */
  onSealedAsk?: (cardId: string, windowId: number | undefined, outcome: SealedAskOutcome) => void;

  /** Render windows' placeholders by id: the page each serves once (`servePlaceholder`), and its window. */
  readonly #placeholders = new Map<string, { html: string; windowId: number }>();

  /** A render window's placeholder for one card element: the same rules as a frame (the `approvals` capability, the
   *  card's own bot's plugin, a field the card lacks is ""), the same page laid out with its words hidden under a plain
   *  "approval button" or "card field" box, so it takes the room the real frame would; no token is minted, no answer
   *  bridge reaches it (preload.ts gives `mossSealed` to `moss-sealed://card/` alone), and it says nothing back. */
  #placeholderOf(part: Mount, cardId: string, element: string, look?: string): string | undefined {
    if (!part.plugin?.capabilities.has("approvals")) throw new LayerError("placing a sealed frame takes the approvals capability");
    if (this.sealed === undefined) throw new LayerError("the sealed frames aren't there");
    const card = this.sealed.get(cardId);
    if (card === undefined) return undefined;
    if (!this.#mayPlace(part.plugin, card)) throw new LayerError("placing a sealed frame takes a card of this plugin's own tools, or the approvals.all capability");
    if (element === "own") this.#wholePageFor(part, cardId);
    if (element.startsWith("field:") && !this.hasField(card, element.slice("field:".length), part)) return "";
    const tokens: Record<string, TokenValue> = {};
    for (const [name, value] of Object.entries(part.tokens)) if (name.startsWith("card.")) tokens[name] = value;
    let wears: SealedLook | undefined;
    if (element.startsWith("button:") && isLook(look)) {
      const option = card.options.find((o) => o.id === element.slice("button:".length));
      wears = option !== undefined && isSealedLookAllowed(look, option, card.kind) ? look : "label";
    }
    const real = this.#sealedHtml(card, element, "", tokens, wears);
    if (real === undefined) return "";
    const id = randomBytes(12).toString("hex");
    if (this.#placeholders.size >= 200) this.#placeholders.delete(this.#placeholders.keys().next().value!);
    this.#placeholders.set(id, { html: placeholderPage(real, element.startsWith("button:") ? "button" : "field"), windowId: part.windowId });
    return `moss-sealed://placeholder/${id}`;
  }

  /** A placeholder's page, served once (the sealed scheme's `placeholder` host). */
  servePlaceholder(id: string): { html: string; headers: Readonly<Record<string, string>> } | undefined {
    const p = this.#placeholders.get(id);
    if (p === undefined) return undefined;
    this.#placeholders.delete(id);
    return { html: p.html, headers: sealHeaders() };
  }

  /** The level a card's session would step up to, as the menu's row names it, by card: read just before that row's frame is asked for, so
   *  the row says what its press does. */
  readonly nextLevels = new Map<string, NextLevel>();

  /** What an "always" would keep, in the window's language. */
  private alwaysIn(card: Parameters<typeof this.alwaysOf>[0]): string | undefined { const always = this.alwaysOf(card); return always === undefined ? undefined : cardSentence(always, this.language); }

  /** What the agent said a card's step is for, in its own words, by card (read from its call just before the line's frame is asked for). */
  readonly steps = new Map<string, string>();

  #sealedFrameOf(part: Mount, cardId: string, element: string, look?: string, given?: Readonly<Record<string, string>>): string | undefined {
    if (!part.plugin?.capabilities.has("approvals")) throw new LayerError("placing a sealed frame takes the approvals capability");
    if (this.sealed === undefined) throw new LayerError("the sealed frames aren't there");
    const card = this.sealed.get(cardId);
    if (card === undefined) return undefined;
    if (element === "own") this.#wholePageFor(part, cardId);
    // A card is its own plugin's to place (the core sends a plugin only those, and this holds the rule where the frame is made): a
    // plugin with `approvals.all` places any card, every other plugin the cards its `ownedBy` names (a call to its own tool, in any
    // session or bot's turn; its moved bot's). Any other card (a core tool's, a plugin's OK, a change from Settings) is
    // `approvals.all`'s alone.
    if (!this.#mayPlace(part.plugin, card)) throw new LayerError("placing a sealed frame takes a card of this plugin's own tools, or the approvals.all capability");
    // One place at a time: a surface that declares `window.cards` is given no frame of a card the router placed elsewhere ("not
    // yet": it asks again when it shows the card).
    if (part.plugin.capabilities.has("approvals.all") && this.#surfaceEntryOf(part)?.window?.cards === true && this.cardSurfaceMayDraw?.(cardId) === false) return undefined;
    // A field the card lacks draws nothing: the part's holder stays empty and takes no room.
    if (element.startsWith("field:") && !this.hasField(card, element.slice("field:".length), part)) return "";
    // A glyph only on the button it fits (✓ approves, ✕ denies, ↗ opens a link); any other pairing is the label.
    let wears: SealedLook | undefined;
    if (element.startsWith("button:") && isLook(look)) {
      const option = card.options.find((o) => o.id === element.slice("button:".length));
      wears = option !== undefined && isSealedLookAllowed(look, option, card.kind) ? look : "label";
    }
    if (wears === "next" && !this.nextLevels.has(cardId)) return "";
    // The card tokens go in alone (§5.5): the part's resolved ones, clipped to `card.*` names.
    const tokens: Record<string, TokenValue> = {};
    for (const [name, value] of Object.entries(part.tokens)) if (name.startsWith("card.")) tokens[name] = value;
    // What the part resolved for this card itself (the island's own tokens, say) goes over the part's: style in, nothing out.
    // Only from a plugin with `approvals.all` (it shows every card, and its OK card says so): the sealed page keeps its own text
    // from going clear (`readable()`), and the sealed words are what the user decides by.
    if (given !== undefined && part.plugin?.capabilities.has("approvals.all")) for (const [name, value] of Object.entries(given)) if (name.startsWith("card.")) tokens[name] = value;
    // The binding: the frame whose sender's sealed page may answer is this document's own (B4's parent rule).
    const doc = this.docOf(part);
    const bind = doc?.frame !== undefined ? { parent: { processId: doc.frame.processId, routingId: doc.frame.routingId } } : undefined;
    const made = this.sealed.mint(cardId, element, bind, doc?.windowId, tokens, wears);
    if (made === undefined) return undefined;
    const url = `moss-sealed://card/${encodeURIComponent(cardId)}/${encodeURIComponent(element)}?token=${encodeURIComponent(made.token)}`;
    return url;
  }

  /** Whether the card has a field of that name: one the core sealed into it, or the two the app composes from them. */
  /** The card's line and preview: the bot's name from the daemon's list, the places under this user's home. */
  private summaryOf(card: { id: string; session?: string; kind: string; say?: CardSay; fields: Readonly<Record<string, unknown>>; bot?: string; options?: readonly { remember?: string }[] }) {
    const s = summarizeCard(card, card.bot !== undefined ? this.botName?.(card.bot) : undefined, homedir(), card.session ? this.sessionName?.(card.session) : undefined);
    const step = s?.step ?? this.steps.get(card.id);
    return s === undefined || step === undefined ? s : { ...s, step };
  }

  /** What a tool card without a line of the app's own asks (one that names no tool): the engine's sentence, else its title. */
  private sentenceOf(card: { kind: string; say?: CardSay; fields: Readonly<Record<string, unknown>> }): string | undefined {
    if (card.kind !== "tool" && card.kind !== "agent-permission") return undefined;
    const title = card.fields.title as { type?: string; text?: string } | undefined;
    return card.say?.ask ?? (title?.type === "text" ? title.text : undefined);
  }

  /** The sentence for what the card's "always" would store, from the rule the broker wrote into the card. */
  private alwaysOf(card: { say?: CardSay; fields: Readonly<Record<string, unknown>>; bot?: string; options?: readonly { remember?: string }[] }): string | undefined {
    return alwaysSentence(card, card.bot !== undefined ? this.botName?.(card.bot) : undefined, homedir());
  }

  private hasField(card: { id: string; access?: unknown; accessRow?: unknown; kind: string; say?: CardSay; fields: Readonly<Record<string, unknown>>; bot?: string; options?: readonly { remember?: string }[] }, name: string, part: Mount): boolean {
    if (name === "summary") return accessCardOf(card) !== undefined || this.summaryOf(card) !== undefined || this.sentenceOf(card) !== undefined;
    if (name === "preview") return this.summaryOf(card)?.preview !== undefined;
    if (name === "always") return this.alwaysOf(card) !== undefined;
    if (name === "step") return this.summaryOf(card)?.step !== undefined;
    const v = card.fields[name];
    // The bundled conversation keeps its summary above the expanded details. Don't repeat its exact
    // note there. A code field (the actual tool), a different sentence and every other view keep theirs.
    if (name === "what" && part.spot === "conversation" && isOwn(part.plugin)) {
      const what = v as { type?: string; text?: string } | undefined;
      if (what?.type === "text" && what.text !== undefined && what.text === this.summaryOf(card)?.note) return false;
    }
    return v !== undefined && v !== null && typeof v === "object";
  }

  /** Who a sealed token's channel belongs to, for the sender's binding check (E-M3 check 3). */
  boundOf(token: string): string | undefined {
    return this.sealed?.boundOf(token);
  }

  /** The boxes ticked on the app's own card page now: that card's next page is drawn with them. */
  keepTicks(token: string, children: readonly string[]): void {
    this.sealed?.keepTicks(token, children);
  }

  /** The scheme's serving: the page's own HTML for one token, once (the store marks it), with its own headers. */
  serveSeal(token: string): { html: string; headers: Readonly<Record<string, string>> } | undefined {
    if (this.sealed === undefined) return undefined;
    const serving = this.sealed.serve(token);
    if (serving === undefined) return undefined;
    const { card, element, tokens, look } = serving;
    const html = this.#sealedHtml(card, element, token, tokens, look);
    return html === undefined ? undefined : { html, headers: sealHeaders() };
  }

  /** One sealed element's page for a card: a field's words, a button, or the fallback's own card (`own`). */
  #sealedHtml(card: SealedCard, element: string, token: string, tokens: Readonly<Record<string, TokenValue>> | undefined, look: SealedLook | undefined): string | undefined {
    if (element === "field:always") {
      const always = this.alwaysOf(card);
      return always === undefined ? undefined : summaryFieldPage({ language: this.language, cardId: card.id, token, field: "always", always, tokens });
    }
    // Whether an app may be used: the icon, the question and its note in the one frame a part places for what a card says.
    const access = element === "field:summary" || element === "own" ? (isUnlockCard(card) ? shortAccessCardOf(card) : accessCardOf(card)) : undefined;
    const icon = access === undefined ? undefined : this.appIcons.of(card);
    if (access !== undefined && element === "field:summary") return accessFieldPage({ language: this.language, cardId: card.id, token, access, tokens, ...(icon !== undefined ? { icon } : {}) });
    if (element === "field:step") {
      const summary = this.summaryOf(card);
      return summary?.step === undefined ? undefined : summaryFieldPage({ language: this.language, cardId: card.id, token, field: "step", summary, tokens });
    }
    if (element === "field:summary" || element === "field:preview") {
      const summary = this.summaryOf(card);
      const sentence = summary === undefined && element === "field:summary" ? this.sentenceOf(card) : undefined;
      if (sentence !== undefined) return questionFieldPage({ language: this.language, cardId: card.id, token, ask: sentence, who: card.bot !== undefined ? this.botName?.(card.bot) ?? card.bot : "", tokens });
      if (summary === undefined || (element === "field:preview" && summary.preview === undefined)) return undefined;
      return summaryFieldPage({ language: this.language, cardId: card.id, token, field: element === "field:summary" ? "summary" : "preview", summary, tokens });
    }
    if (element === "field:what") {
      // A device's add card: the words block with the device's name and kind, in the one frame a part places for what the card says.
      const pair = pairFieldPage({ language: this.language, cardId: card.id, token, fields: card.fields, tokens });
      if (pair !== undefined) return pair;
    }
    if (element.startsWith("field:")) {
      const value = card.fields[element.slice("field:".length)];
      if (value === undefined || typeof value !== "object") return undefined;
      return fieldPage({ language: this.language, kind: card.kind, cardId: card.id, token, field: element.slice("field:".length), tokens, value: value as { type: "text"; text: string }, // Every card but a tool's asks with its title (a tool's asks in `summary`, and its title only names it).
        ...(card.kind !== "tool" && card.kind !== "agent-permission" ? { titled: true } : {}) });
    }
    if (element.startsWith("button:")) {
      const option = card.options.find((o) => o.id === element.slice("button:".length));
      if (option === undefined) return undefined;
      const review = option.kind === "approve" && ((card.children?.length ?? 0) > 0 || this.sealed?.unlocks.fieldOf(card.id) !== undefined);
      return buttonPage({ language: this.language, cardId: card.id, token, option: option.id, label: review ? REVIEW_IN_MOSS_TEXT : look === "next" ? this.nextLevels.get(card.id)?.label ?? labelOf(option.label) : onceOf(labelOf(option.label), look, option), kind: option.kind,
        ...(look === "row" ? { says: this.alwaysIn(card)?.replace(/^Always: *(.)/, (_, c: string) => c.toUpperCase()) } : look === "next" ? { says: this.nextLevels.get(card.id)?.says } : {}), ...(review ? { review: true, look: "open" as const } : look !== undefined ? { look } : {}), ...(option.remember === "always" ? { remember: "always" as const } : {}), ...(isSecondaryApprove(card.options, option.id) ? { secondary: true } : {}), tokens });
    }
    if (element === "own") {
      const summary = this.summaryOf(card);
      const always = this.alwaysOf(card), unlock = this.sealed?.unlocks.fieldOf(card.id);
      return ownCardPage({ language: this.language, kind: card.kind, cardId: card.id, token, origin: card.origin, issuedAt: card.issuedAt, expiresAt: card.expiresAt, fields: card.fields, tokens, options: card.options, computer: card.computer, ...(card.children !== undefined ? { children: this.sealed?.childrenOf(card) ?? card.children } : {}), ...(card.say !== undefined ? { say: card.say } : {}), ...(summary !== undefined ? { summary } : {}), ...(always !== undefined ? { always } : {}), ...(access !== undefined ? { access } : {}), ...(icon !== undefined ? { icon } : {}), ...(unlock !== undefined ? { unlock } : {}), ...(card.pluginId !== undefined ? { who: { pluginId: card.pluginId } } : {}), ...(reviewable(card) ? { reviewable: true } : {}), ...(card.kind === "change" && (card.change === "local-model" || card.change === "default-model") ? { sentence: true } : {}) });
    }
    return undefined;
  }

  // ----------------------------------------------------------------------------------------------
  // Crashes (S9: Electron 45 raises nothing when a subframe's renderer is killed; the census finds it)
  // ----------------------------------------------------------------------------------------------

  /** Finds every frame whose page is gone (`alive` says false, or why), and has it loaded again or its place say so (`lost`). Returns the mounts found. */
  census(alive: (frame: { processId: number; routingId: number; osPid?: number }) => boolean | PartEnd): string[] {
    const gone: string[] = [];
    for (const m of this.mounts.values()) {
      if (m.kind !== "frame" || m.frame === undefined || m.tokenState !== "bound") continue;
      const look = alive(m.frame);
      if (look === true) continue;
      gone.push(m.id);
      this.lost(m, look === false ? { why: "ended" } : look);
    }
    return gone;
  }

  /** A part has no page any more. One of MOSS's own gets a fresh address, sent to the document that placed it as any load again is; what the person
   *  wrote in it is with the window (`useKept`) and the app. One that keeps stopping, and any other plugin's, is told to that document as gone:
   *  its place says so, with a button that loads it. */
  private lost(m: Mount, end: PartEnd): void {
    this.workLost(m);
    if (this.comesBack(m, end)) return this.refreshDocument(m, "its page is gone", false, true);
    this.opts.onGone?.(m.id);
    m.tokenState = "gone";
    delete m.typing;
    if (m.frame !== undefined) this.byFrame.delete(m.frame.key);
    delete m.frame;
    for (const id of [...m.children.values()]) this.drop(id);
    m.children.clear();
    if (m.held === true) {
      delete m.held;
      delete m.heldSurvivesQuit;
      delete m.heldKept;
      this.refreshHolds(m);
      this.opts.onHoldChange?.();
    }
    const parentDoc = m.parent === undefined ? undefined : this.docOf(this.mounts.get(m.parent)!);
    if (parentDoc !== undefined) this.post(parentDoc.id, { type: "child-gone", child: m.id, reason: "its layer stopped" });
    if (parentDoc?.kind === "root" && parentDoc.surfaceRef !== undefined && m.plugin?.source === "bundled") this.opts.onSurfaceStopped?.(m.windowId);
  }

  /** This load of a page, and no other of the same place. */
  private loadOf(m: Mount): string {
    return m.token ?? String(m.loads ?? 0);
  }

  /** The windows' own pages and those of MOSS's own parts that were loaded and whose start isn't over: each is asked at every look whether it answers. One
   *  that holds work to ask about, or a page under it, is left alone. */
  starting(): Starting[] {
    const out: Starting[] = [];
    for (const m of this.mounts.values()) {
      if ((m.looks?.answered ?? 0) >= STARTED_LOOKS || this.isRenderWindow(m.windowId) || this.asksDeep(m)) continue;
      if (m.kind !== "root") {
        if (m.kind !== "frame" || m.plugin?.source !== "bundled") continue;
        if (m.tokenState !== "served" && m.tokenState !== "bound" && !(m.tokenState === "issued" && m.sent === true)) continue;
      }
      out.push({ mount: m.id, load: this.loadOf(m), layer: m.layer, windowId: m.windowId, ...(m.frame !== undefined ? { frame: m.frame } : {}), ...(m.before !== undefined ? { before: m.before } : {}) });
    }
    return out;
  }

  /** What a look at a starting page found. True when it has now left `quiet` looks in a row unanswered. */
  looked(p: Pick<Starting, "mount" | "load">, answered: boolean, quiet: number): boolean {
    const m = this.mounts.get(p.mount);
    if (m === undefined || this.loadOf(m) !== p.load) return false;
    const had = m.looks ?? { answered: 0, quiet: 0 };
    m.looks = answered ? { answered: had.answered + 1, quiet: 0 } : { answered: 0, quiet: had.quiet + 1 };
    return m.looks.quiet >= quiet;
  }

  /** A page that never answered after its start: loaded again, or its place says so, as one whose process is gone. */
  silent(p: Pick<Starting, "mount" | "load">): void {
    const m = this.mounts.get(p.mount);
    if (m?.kind === "frame" && m.token === p.load) this.lost(m, { why: "silent" });
  }

  /** Every bound document: for the census and for messages to all of them. */
  documents(): { mount: string; layer: string; windowId: number; frame: { processId: number; routingId: number; osPid?: number } }[] {
    return [...this.mounts.values()].filter((m) => m.frame !== undefined).map((m) => ({ mount: m.id, layer: m.layer, windowId: m.windowId, frame: m.frame! }));
  }

  /** What each frame mount is, by id and plugin and state (ids and states only). */
  frameStates(): string {
    return [...this.mounts.values()].filter((m) => m.kind === "frame").map((m) => `${m.id} ${m.plugin?.id ?? "core"} w${m.windowId} ${m.tokenState ?? "?"}${m.frame === undefined ? "" : " bound"}`).join(", ");
  }

  /** Sends an app command (a shortcut, a menu item) to every document of a window. */
  command(windowId: number, name: string, args?: Readonly<Record<string, string>>): void {
    let told = 0;
    let waiting = 0;
    for (const m of this.mounts.values()) {
      if (m.windowId !== windowId || m.kind !== "frame") continue;
      if (m.frame === undefined) waiting++;
      else {
        told++;
        this.post(m.id, { type: "command", name, ...(args !== undefined ? { args } : {}) });
      }
    }
    // Ids and counts only: a command that finds a document not bound yet (loading again) reaches nothing of it.
    this.log(`layers: command ${name} to window ${windowId}: ${told} document(s) told, ${waiting} not bound yet`);
  }

  /** A message to the part a surface window's root placed (the one `surfaceOf` lets steer it). */
  surfaceMessage(windowId: number, message: LayerMessage): void {
    for (const m of this.mounts.values()) {
      const parent = m.parent === undefined ? undefined : this.mounts.get(m.parent);
      if (m.windowId === windowId && m.kind === "frame" && m.frame !== undefined && parent?.kind === "root" && parent.surfaceRef !== undefined) this.post(m.id, message);
    }
  }

  /** The questions waiting in every session (lane D's), by kind of data (spec revision 19, §3.6): a document hears a
   *  session's questions, with their text, when its plugin holds the read of that session's kind
   *  (`kindCapability("conversation.*", kind)`: `sessions.read` for a code session, `conversation.read` for a bot's
   *  conversation); a session whose kind main doesn't know (`kindOf` gives none) needs both. No other document hears
   *  them. */
  setQuestions(questions: readonly PendingQuestion[], kindOf: (session: string) => SessionKind | undefined = () => undefined): void {
    this.questions = questions;
    this.questionKind = kindOf;
    for (const m of this.mounts.values()) {
      if (m.kind !== "frame" || m.frame === undefined) continue;
      const heard = this.questionsFor(m);
      if (heard.length > 0 || this.readsAnyQuestion(m)) this.post(m.id, { type: "questions", questions: heard });
    }
  }

  private questionKind: (session: string) => SessionKind | undefined = () => undefined;

  /** The capabilities a document reads with: the `moss` layer's document is shared by the bundled parts drawn in it, so
   *  any plugin drawn in that layer counts; any other document by its own plugin's. */
  private readsWith(doc: Mount): (cap: string) => boolean {
    if (doc.layer === "moss") return (cap) => this.plugins.some((p) => p.layer === "moss" && p.capabilities.has(cap));
    return (cap) => doc.plugin?.capabilities.has(cap) === true;
  }

  /** Whether a document reads questions of either kind (so it hears that the list emptied). */
  private readsAnyQuestion(doc: Mount): boolean {
    const has = this.readsWith(doc);
    return has(kindCapability("conversation.*", "sessions")) || has(kindCapability("conversation.*", "bots"));
  }

  /** The waiting questions a document may read, by each one's session's kind. */
  private questionsFor(doc: Mount): readonly PendingQuestion[] {
    if (this.questions.length === 0) return [];
    const has = this.readsWith(doc);
    return this.questions.filter((q) => {
      const kind = this.questionKind(q.session);
      if (kind === undefined) return has(kindCapability("conversation.*", "sessions")) && has(kindCapability("conversation.*", "bots"));
      return has(kindCapability("conversation.*", dataKindOfSession({ kind })));
    });
  }

  /** The part calling the app's door for parts (tree-calls.ts) in the document `frame` (throws if it isn't in the
   *  document): its window, its plugin and that plugin's granted capabilities, from what the main process holds, never
   *  from what the page says. Undefined for a mount that acts in no plugin's name. Whichever plugin it is: the door asks
   *  for capabilities, never for an id (F2). */
  partCaller(frame: FrameRef, mountId: string): { windowId: number; pluginId: string; capabilities: ReadonlySet<string> } | undefined {
    const part = this.actInThisLayer(frame, mountId);
    if (part.plugin === undefined) return undefined;
    return { windowId: part.windowId, pluginId: part.plugin.id, capabilities: part.plugin.capabilities };
  }

  /** The part the core mounted in `app.root` of its window, when `mountId` in `frame` is it (throws if the mount isn't
   *  in the document): the window's shell, whichever plugin fills the spot. */
  mainShell(frame: FrameRef, mountId: string): { windowId: number } | undefined {
    const part = this.actInThisLayer(frame, mountId);
    if (part.spot !== "app.root" || part.plugin === undefined) return undefined;
    return { windowId: part.windowId };
  }

  /** One of the app's own parts in the document `frame` (throws if the mount isn't in it): its window and plugin; undefined for any other plugin's. */
  ownPart(frame: FrameRef, mountId: string): { windowId: number; pluginId: string } | undefined {
    const part = this.actInThisLayer(frame, mountId);
    return isOwn(part.plugin) ? { windowId: part.windowId, pluginId: part.plugin.id } : undefined;
  }

  /** The window of the app's own document `frame` (throws if it is none of the app's documents); undefined for any other plugin's. For what is said a moment
   *  late: the part that says it may have left the page by then. */
  ownDocument(frame: FrameRef): { windowId: number } | undefined {
    const doc = this.requireDoc(frame);
    return isOwn(doc.plugin) ? { windowId: doc.windowId } : undefined;
  }

  /** The composer entry the core mounted in the document `frame` (throws if the mount isn't in it), or undefined for a
   *  mount that isn't in the `composer` spot. The session and bot are the props the declaring document gave the core
   *  for this mount, never anything the page says. */
  composerOf(frame: FrameRef, mountId: string): import("./composer-calls").ComposerMount | undefined {
    const part = this.actInThisLayer(frame, mountId);
    if (part.spot !== "composer" || part.plugin === undefined) return undefined;
    // The session and bot are the declaring document's say (props), so they count only when that document is the bundled
    // moss tree's: a third-party session tab that fills the spot (with the default composer, or any) could name any session.
    const parent = part.parent === undefined ? undefined : this.mounts.get(part.parent);
    const pp = parent?.plugin;
    if (pp === undefined || pp.topId !== "moss" || pp.layer !== "moss" || pp.source !== "bundled") return undefined;
    const props = (part.props ?? {}) as { session?: unknown; bot?: unknown };
    const session = typeof props.session === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(props.session) ? props.session : undefined;
    if (session === undefined) return undefined;
    const bot = (props.bot as { id?: unknown } | undefined)?.id;
    return { windowId: part.windowId, pluginId: part.plugin.id, session, ...(typeof bot === "string" ? { bot } : {}), capabilities: part.plugin.capabilities, own: part.plugin.source === "bundled" && part.plugin.topId === "moss" };
  }

  /** The part sending the user's own words, in the document `frame` (throws otherwise): the entry the core mounted in the
   *  `composer` spot, whichever plugin's it is (it sends only to its own session), or any other part whose plugin holds the
   *  `user.send` capability (the Dispatch pill's; its OK card says it sends as the user). Decided here from what the main process
   *  holds, never from what the page says. The key press or click is the core's to check. */
  userSender(frame: FrameRef, mountId: string): { windowId: number; pluginId: string; only?: { session: string } } {
    const composer = this.composerOf(frame, mountId);
    if (composer !== undefined) return { windowId: composer.windowId, pluginId: composer.pluginId, only: { session: composer.session } };
    const part = this.actInThisLayer(frame, mountId);
    if (part.plugin === undefined || !part.plugin.capabilities.has("user.send")) throw new LayerError("only the composer's entry and a part whose plugin has the user.send capability send the user's words");
    return { windowId: part.windowId, pluginId: part.plugin.id };
  }

  /** The part that opens a talk (`useTalk`): one whose plugin holds `user.send`, the composer's entry among them. */
  talker(frame: FrameRef, mountId: string): { windowId: number; pluginId: string } {
    const part = this.actInThisLayer(frame, mountId);
    if (part.plugin === undefined || !part.plugin.capabilities.has("user.send")) throw new LayerError("only a part whose plugin has the user.send capability opens a talk");
    return { windowId: part.windowId, pluginId: part.plugin.id };
  }

  /** A message to every document that holds a part of this plugin (its connection's events). An inline part whose
   *  document isn't its plugin's layer hears nothing: its own layer's documents do (the review's S1). */
  pluginMessage(pluginId: string, message: LayerMessage, o: { visibleOnly?: boolean } = {}): void {
    const docs = new Set<string>();
    for (const m of this.mounts.values()) {
      if (m.plugin?.id !== pluginId) continue;
      if (m.kind === "inline" && m.plugin.layer !== this.docOf(m)?.layer) continue;
      const doc = this.docOf(m);
      // `visibleOnly` (the MOSS Browser's events, browser-calls.ts): never a document kept in the background.
      if (o.visibleOnly === true && doc !== undefined && this.#underBackground(doc)) continue;
      if (doc?.frame !== undefined && doc.kind === "frame") docs.add(doc.id);
    }
    for (const id of docs) this.post(id, message);
  }

  /** The documents of one window that hold a part of this plugin (the ones its host half's messages reach there, by
   *  `pluginMessage`'s rule), as frame ids, when the plugin holds `user.send`; none otherwise. A held key binding's release
   *  gives them its send allowance (§5.4 `hold`). Decided from what the main process holds, never from what a page says. */
  heldKeyFrames(windowId: number, pluginId: string): string[] {
    const out = new Set<string>();
    for (const m of this.mounts.values()) {
      if (m.windowId !== windowId || m.plugin?.id !== pluginId || !m.plugin.capabilities.has("user.send")) continue;
      if (m.kind === "inline" && m.plugin.layer !== this.docOf(m)?.layer) continue;
      const doc = this.docOf(m);
      if (doc?.frame !== undefined && doc.kind === "frame") out.add(`${doc.frame.processId}:${doc.frame.routingId}`);
    }
    return [...out];
  }

  /** The `moss` shell document of one window (not a surface's, never a plugin's): the only frame main gives a user
   *  activation to, so its player's AudioContext may start without a click (a plugin's page keeps the gesture rule). */
  shellFrames(windowId: number): { mount: string; frame: { processId: number; routingId: number } }[] {
    const out: { mount: string; frame: { processId: number; routingId: number } }[] = [];
    for (const m of this.mounts.values()) {
      const parent = m.parent === undefined ? undefined : this.mounts.get(m.parent);
      if (m.windowId === windowId && m.kind === "frame" && m.layer === "moss" && m.plugin?.topId === "moss" && m.frame !== undefined && parent?.kind === "root" && parent.surfaceRef === undefined) out.push({ mount: m.id, frame: { processId: m.frame.processId, routingId: m.frame.routingId } });
    }
    return out;
  }

  /** A message to the `moss` shell document of one window (not a surface's), such as a piece of speech for its player. */
  /** A message to the part that fills a window's `app.root` (the window's own shell, whichever plugin's it is: F2b, no
   *  layer or plugin id decides it): the window's acts a bot's plugin asked for (`shell-act`) and what it provides. */
  rootPartMessage(windowId: number, message: LayerMessage): void {
    for (const m of this.mounts.values()) {
      const parent = m.parent === undefined ? undefined : this.mounts.get(m.parent);
      if (m.windowId === windowId && m.kind === "frame" && m.frame !== undefined && m.spot === "app.root" && parent?.kind === "root" && parent.surfaceRef === undefined) this.post(m.id, message);
    }
  }

  shellMessage(windowId: number, message: LayerMessage): void {
    for (const m of this.mounts.values()) {
      const parent = m.parent === undefined ? undefined : this.mounts.get(m.parent);
      if (m.windowId === windowId && m.kind === "frame" && m.layer === "moss" && m.frame !== undefined && parent?.kind === "root" && parent.surfaceRef === undefined) this.post(m.id, message);
    }
  }

  /** A message to the frames of a window whose plugin (never the bundled `moss` tree) satisfies `want`: the plugins that hear where the window is. */
  windowPluginMessage(windowId: number, want: (plugin: { id: string; capabilities: ReadonlySet<string> }) => boolean, message: LayerMessage): void {
    const docs = new Set<string>();
    for (const m of this.mounts.values()) {
      if (m.windowId !== windowId || m.plugin === undefined || m.plugin.topId === "moss" || !want(m.plugin)) continue;
      const doc = this.docOf(m);
      if (doc?.frame !== undefined && doc.kind === "frame" && doc.plugin?.id === m.plugin.id) docs.add(doc.id);
    }
    for (const id of docs) this.post(id, message);
  }

  /** A message to a window's core root only (the core's own pages). */
  rootMessage(windowId: number, message: LayerMessage): void {
    for (const m of this.mounts.values()) if (m.windowId === windowId && m.kind === "root" && m.frame !== undefined) this.post(m.id, message);
  }

  /** Tells a window's documents the focus came back after the core's own overlay. */
  focusReturned(windowId: number): void {
    for (const m of this.mounts.values()) if (m.windowId === windowId && m.frame !== undefined) this.post(m.id, { type: "focus-returned" });
  }

  /** For the tests and the smoke run: how many mounts of each kind exist. */
  stats(): Record<Mount["kind"], number> {
    const out = { root: 0, frame: 0, inline: 0, web: 0 };
    for (const m of this.mounts.values()) out[m.kind]++;
    return out;
  }

  /** The frame mount a document's mount token names, for the protocol handler's document. */
  mountForDocument(m: Mount): { pluginId: string; name: string; layer: string; assets: { module?: string; css: string[] }; layers: readonly string[] } {
    return { pluginId: m.plugin?.id ?? "core", name: this.nameOf(m), layer: m.layer, assets: this.assets(m), layers: m.allowedLayers ?? this.layerLabels() };
  }
}
