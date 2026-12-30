// Testing a plugin's parts (`@waifucave/moss-plugin-sdk/ui/testing`): the SDK's own UI runtime, set up on a fake layer
// bridge that answers from a description the test gives (which spots exist, which entries fill them, what the core and the
// plugin API answer), so a part renders and behaves as it does in MOSS: its `<Spot>`s resolve and mount their entries
// inline, `useCore`, `usePluginApi`, `useUserSend`, `useComposerHost`, `useApprovals`, `useT` and `useTokens` are the
// SDK's, and what reaches the bridge is what would reach the app. Any plugin's tests and galleries may use it; it names
// no plugin. Rendering is the test's own (`@testing-library/react` or a gallery's root).
import { useEffect, useMemo, type ReactNode } from "react";
import { foldSessionEvents, isSecondaryApprove, type SessionSceneStep } from "@waifucave/moss-protocol";
// The protocol's sample session scene and its fold, for a plugin's tests and gallery (no copy of them in a plugin).
export { SAMPLE_SESSION_SCENE, foldSessionEvents, sceneAt } from "@waifucave/moss-protocol";
export type { SessionSceneStep, SessionGraphState } from "@waifucave/moss-protocol";
// In-memory streams (a host half and component frames), and a connected channel pair, for a plugin's channel tests.
// A connector of 25 tools in its two groups, for the pages that draw `tool.permissions`.
export { connectorAnswer, type ConnectorAnswer } from "./tool-groups/sample";
export { channelPair, fakeStreams, type FakeFrameStreams, type FakeStreams } from "../channel/testing";
import type { BotView, CardMeta, ComputerView, DeviceView, PluginDetail, PluginSummary, SessionView } from "../views";
import type { TokenValue } from "../catalogs/tokens";
import { spotInfo, STOCK_KEYS } from "../catalogs/spots";
import type { EntryProps, UiComponent } from "../api/ui-api";
import type { OpenTalk, PluginApi, PointEntry, Unsubscribe } from "../api/plugin-api";
import { configureLayer, LayerRoot, type ClientModule } from "./index";
import { pairCardOf } from "@waifucave/moss-protocol";
import { cardMarks } from "./icons/art";
import { sealedButtonHtml, shellLinesHtml, CUT_LOOK, QUESTION_STYLE, ROWS_STYLE, TITLED_STYLE, PAIR_WORDS_CSS, pairWordsHtml, ACCESS_CARD_CSS, accessCardHtml, accessCardOf, esc, sealedEscape, SIZE_SCRIPT, sealedPage } from "../sealed-look";
import type { KeptHere, LayerBridge, LayerMessage, MountContext, MountInfo, SpotEntryView, SpotItem, SpotView, UserSendTarget } from "./bridge";
import type { StringTable } from "./strings";

// ---- What a test describes ----------------------------------------------------------------------------------------

export type SpotShape = "single" | "list" | "keyed";

/** A spot's declaration: its shape, and the keys it keeps (a pick of nothing doesn't hide them). */
export interface TestSpot {
  shape: SpotShape;
  keep?: readonly string[];
}

/** A `ui` entry as a manifest declares it, with where it came from (for the one-at-a-time rules). */
export interface TestEntry {
  pluginId: string;
  /** The entry's `id` (its spot when the manifest gives none). */
  id: string;
  spot: string;
  key?: string;
  order?: number;
  when?: { bot?: string | readonly string[]; session?: string | readonly string[]; os?: readonly string[]; surface?: string | readonly string[] };
  hide?: boolean;
  component?: string;
  fields?: Record<string, unknown>;
  /** Shipped with the app, or installed by the user (an installed one wins a tie). */
  source?: "bundled" | "installed";
  /** When its plugin was last switched on (the later wins a tie). */
  enabledAt?: number;
  /** The bot whose plugin this entry comes from: it counts as limited to that bot. */
  botPlugin?: string;
  pluginName?: string;
}

/** The user's picks and list orders (MOSS's `ui.settings`), for the one-at-a-time and list spots. */
export interface TestUiSettings {
  picks: readonly { spot: string; key?: string | null; bot?: string; entry: string | null }[];
  lists: readonly { spot: string; bot?: string; order?: readonly string[]; hidden?: readonly string[] }[];
}

/** A core client as a part sees it (`useCore`): a fake answers from a table (`fakeCore`). */
export interface TestCore {
  call(method: string, params?: unknown): Promise<unknown>;
}

/** The composer spot's host (`useComposerHost`), each member optional. */
export type TestComposerHost = Partial<Record<"models" | "setModel" | "setOption" | "setLevel" | "interrupt" | "stop" | "commands" | "runCommand" | "listenStatus" | "listenStart" | "listenStop", (...args: any[]) => Promise<unknown>>>;

/** Everything the fake layer answers from. Every member but `spot`, `entries` and `component` is optional. */
export interface TestRuntime {
  spot(name: string): TestSpot | undefined;
  readonly entries: readonly TestEntry[];
  /** The component an entry names, by its plugin and name. */
  component(pluginId: string, name: string): UiComponent<EntryProps<any>> | undefined;
  uiSettings?(): TestUiSettings;
  /** Whether the app refuses this spot for good. */
  refuses?(spot: string, key?: string): boolean;
  /** A session's kind, for `when.session`. */
  sessionKind?(session: string): string | undefined;
  /** The plugin API of a plugin's parts (`usePluginApi`): its members, called by path (`files.list`, `settings.get`…). */
  api?(pluginId: string): object | undefined;
  /** The core as a plugin's parts reach it (`useCore`, and the wire calls `usePluginApi` makes by name). */
  core?(pluginId: string): TestCore | undefined;
  /** The user's own words (`useUserSend`). */
  /** Opens a talk (`useTalk`), or refuses it by throwing. */
  talk?(pluginId: string): ((session: string, environment?: string) => Promise<OpenTalk> | OpenTalk) | undefined;
  /** What the app keeps of the window and its boxes on this computer (`useKeptHere`); none: nothing. */
  kept?: {
    here(): KeptHere | undefined;
    sent?(session: string, words: string, files: readonly string[]): void;
    keep?(what: { window: unknown } | { box: string; words: string; files: readonly string[]; folder?: string | null }): void;
    file?(file: File | string): string | undefined;
    files?(box: string): { id: string; file: { name: string; data: Uint8Array } }[];
  };
  userSend?(pluginId: string): ((to: UserSendTarget, message: { text: string }) => Promise<unknown> | unknown) | undefined;
  /** Whether the app takes what the person wrote on a card (`useCardAnswer().note`); it does unless this says otherwise. */
  cardNote?(cardId: string, text: string): boolean;
  composerHost?(pluginId: string): TestComposerHost | undefined;
  tokens?(): Readonly<Record<string, TokenValue>>;
  /** A plugin's strings (`useT`): the text for a key, before `{name}` placeholders are filled. */
  t?(pluginId: string, key: string, params?: Record<string, string | number>): string;
  /** The pending cards (`useApprovals`): read now, and told when they change. */
  approvals?: { cards(): readonly CardMeta[]; subscribe(listener: () => void): Unsubscribe };
  /** What a card's sealed element says (a field's words, a button's label), as the app's sealed page would: each sealed
   *  frame then shows a page with that text (a `data:` URL; `sealedTextOf` reads it back). Undefined: an empty page. */
  sealedText?(cardId: string, element: string): string | undefined;
  /** The cards that ask with their title (in the app every card but a tool's). */
  titledCards?: readonly string[];
  /** The app's icon on a card that asks whether it may be used (a small PNG, base64); its first letter without one. */
  /** "browser": the person's own browser, whose app the system hasn't named yet. */
  sealedIcon?(cardId: string): string | undefined;
  /** The host's OS, for `when.os` and the mount context. */
  os?: string;
  /** The rest of the mount context a part reads (`useMountContext`): the bot, the surface… */
  context?: Partial<MountContext>;
  /** What the person picks from a menu a part opens (an item's id, null for nothing). Without it every menu closes unpicked. */
  menu?(items: readonly { id: string }[]): string | null;
}

/** A well-known spot's declaration, from the SDK's spot catalog (its shape and the keys it keeps); undefined for a name
 *  the catalog doesn't know (a plugin's own spot is the test's to declare). */
export function catalogSpot(name: string): TestSpot | undefined {
  const info = spotInfo(name);
  return info === undefined ? undefined : { shape: info.shape, ...(info.keep !== undefined ? { keep: info.keep } : {}) };
}

/** A runtime with only some members: no spots, no entries, no components, unless given. */
export function runtimeWith(partial: Partial<TestRuntime>): TestRuntime {
  return { spot: () => undefined, entries: [], component: () => undefined, ...partial };
}

// ---- Fakes --------------------------------------------------------------------------------------------------------

export interface FakeCore extends TestCore {
  /** Every call, in order. */
  readonly calls: { method: string; params: unknown }[];
  /** A core event (`card_pending`, `session_changed`…) to every part listening with `useCore().on`. */
  emit(event: string, payload: Record<string, unknown>): void;
  on(event: string, listener: (e: Record<string, unknown>) => void): Unsubscribe;
}

/** A core client answering from `handlers`; a method with no handler fails as the core does for an unknown one. Its
 *  `emit` reaches the parts of the test layer it serves, as the core's events do. */
export function fakeCore(handlers: Record<string, (params: any) => unknown> = {}): FakeCore {
  const calls: { method: string; params: unknown }[] = [];
  const listeners = new Map<string, Set<(e: Record<string, unknown>) => void>>();
  return {
    calls,
    async call(method, params) {
      calls.push({ method, params });
      const handler = handlers[method];
      if (handler === undefined) throw new Error(`no such method: ${method}`);
      return handler(params);
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (set === undefined) listeners.set(event, (set = new Set()));
      set.add(listener);
      return () => void set!.delete(listener);
    },
    emit(event, payload) {
      for (const l of listeners.get(event) ?? []) l({ type: event, ...payload });
      emitCoreEvent({ type: event, ...payload });
    },
  };
}

/** The pending cards, changed by the test (`set` the whole list, `raise` one, `resolve` one). */
export function fakeApprovals(initial: readonly CardMeta[] = []) {
  let cards = [...initial];
  const listeners = new Set<() => void>();
  const tell = () => { for (const l of listeners) l(); };
  return {
    cards: () => cards,
    subscribe(listener: () => void): Unsubscribe { listeners.add(listener); return () => void listeners.delete(listener); },
    set(next: readonly CardMeta[]) { cards = [...next]; tell(); },
    raise(card: CardMeta) { cards = [...cards.filter((c) => c.id !== card.id), card]; tell(); },
    resolve(id: string) { cards = cards.filter((c) => c.id !== id); tell(); },
  };
}

/** A plugin API with the members given, settings in memory (`stored`), points from a table, and every other member a
 *  stub that fails, naming what it lacks. `pluginId` names the plugin it answers as. */
export function fakeApi(
  members: Partial<Omit<PluginApi, "plugin" | "t" | "settings" | "points">> & { pluginId?: string; computer?: string; settings?: Record<string, unknown>; points?: Record<string, PointEntry[]> } = {},
): PluginApi & FakePointMessages & { readonly stored: Map<string, unknown> } {
  const { pluginId = "test.plugin", computer = "Studio", settings = {}, points = {}, ...rest } = members;
  const stored = new Map<string, unknown>(Object.entries(settings));
  // Point messages: what the part sends is kept (`sent`), and the test hands it what it hears (`deliver`).
  const sent: { point: string; value: unknown; to?: string }[] = [];
  const listening = new Map<string, Set<(m: { from: string; value: unknown }) => void>>();
  const none = (what: string) => async () => {
    throw new Error(`the fake API has no ${what}`);
  };
  const api = {
    plugin: { id: pluginId, namespace: pluginId.split(/[/.]/)[0]!, version: "0.0.0", computer },
    t: (key: string) => key,
    settings: {
      get: async <T,>(key: string | null) => (key === null ? Object.fromEntries(stored) : stored.get(key)) as T | undefined,
      set: async (key: string, value: unknown) => void stored.set(key, value),
      watch: () => () => undefined,
    },
    commands: { run: none("commands.run"), list: async () => [] },
    memory: { list: none("memory.list"), read: none("memory.read") },
    routines: { list: none("routines.list"), runs: none("routines.runs"), fire: none("routines.fire"), say: none("routines.say") },
    logs: { read: none("logs.read"), follow: () => () => undefined },
    turns: { take: none("turns.take"), done: none("turns.done"), extend: none("turns.extend"), state: none("turns.state"), watch: () => () => undefined },
    // A plugin's downloads: absent until a test hands its own (`fakeApi({ downloads: { … } })`), so fetching names what it lacks.
    downloads: { list: async () => [], status: async () => ({ state: "absent", size: 0 }), fetch: none("downloads.fetch"), read: none("downloads.read"), program: none("downloads.program"), import: none("downloads.import") },
    streams: { open: none("streams.open"), accept: () => Object.assign(() => undefined, { opened: Promise.resolve() }), write: none("streams.write"), end: none("streams.end"), cancel: none("streams.cancel"), ack: none("streams.ack") },
    points: {
      entries: async <T,>(point: string) => (points[point] ?? []) as PointEntry<T>[],
      watch: () => () => undefined,
      call: none("point handlers"),
      stream: none("point handlers' streams"),
      active: async () => undefined,
      onActive: () => () => undefined,
      send: async (point: string, value: unknown, opts?: { to?: string }) => void sent.push({ point, value: structuredClone(value), ...(opts?.to !== undefined ? { to: opts.to } : {}) }),
      onMessage: (point: string, listener: (m: { from: string; value: unknown }) => void) => {
        const set = listening.get(point) ?? new Set();
        set.add(listener);
        listening.set(point, set);
        return () => set.delete(listener);
      },
    },
    host: { call: none("host half"), on: () => () => undefined },
    ui: { send: () => undefined },
    storage: { synced: { get: async () => undefined, set: async () => undefined, delete: async () => undefined, keys: async () => [], watch: () => () => undefined } },
    net: { fetch: none("network") },
    confirm: async () => false,
    stored,
    sent,
    deliver: (point: string, from: string, value: unknown) => { for (const l of [...(listening.get(point) ?? [])]) l({ from, value: structuredClone(value) }); },
    listeners: (point: string) => listening.get(point)?.size ?? 0,
    ...rest,
  };
  return api as unknown as PluginApi & FakePointMessages & { readonly stored: Map<string, unknown> };
}

/** The fake API's point messages: what the part sent, and a way to hand it a message (`points.onMessage`'s listeners). */
export interface FakePointMessages {
  readonly sent: { point: string; value: unknown; to?: string }[];
  deliver(point: string, from: string, value: unknown): void;
  listeners(point: string): number;
}

/** The `files` member from the calls a test gives; the rest fail. */
export function fakeFiles(members: Partial<NonNullable<PluginApi["files"]>>): NonNullable<PluginApi["files"]> {
  const no = async () => {
    throw new Error("the fake files API has no such call");
  };
  return { stat: no, readText: no, readBytes: no, write: no, writeBegin: no, writePiece: no, writeEnd: no, list: no, remove: no, move: no, glob: no, grep: no, ...members } as NonNullable<PluginApi["files"]>;
}

/** The pieced write (`writeBegin`, `writePiece`, `writeEnd`) over an in-memory disk, as the engine does it: a file
 *  appears in `disk` only at a commit, whole; a gap or another's handle is refused; `fail` (a test's) makes a call
 *  throw. Spread it into `fakeFiles` to test a plugin's `writeLarge`. */
export function fakePiecedWrites(disk: Map<string, Uint8Array> = new Map(), fail?: (call: "writeBegin" | "writePiece" | "writeEnd", n: number) => boolean) {
  const open = new Map<string, { path: string; bytes: Uint8Array; written: number }>();
  const calls = { writeBegin: 0, writePiece: 0, writeEnd: 0 };
  let next = 0;
  const check = (call: keyof typeof calls) => {
    const n = ++calls[call];
    if (fail?.(call, n)) throw new Error(`the fake disk failed ${call} #${n}`);
  };
  return {
    disk,
    /** Handles not yet ended: a temp the engine would still hold. */
    open,
    calls,
    async writeBegin(path: string): Promise<{ handle: string }> {
      check("writeBegin");
      const handle = `pw_fake_${++next}`;
      open.set(handle, { path, bytes: new Uint8Array(0), written: 0 });
      return { handle };
    },
    async writePiece(handle: string, data: Uint8Array, offset: number): Promise<{ written: number }> {
      const w = open.get(handle);
      if (w === undefined) throw new Error(`no pieced write ${handle}`);
      check("writePiece");
      if (offset > w.written) throw new Error(`a piece at ${offset} leaves a gap`);
      const end = offset + data.length;
      if (end > w.bytes.length) {
        const grown = new Uint8Array(Math.max(end, w.bytes.length * 2));
        grown.set(w.bytes.subarray(0, w.written));
        w.bytes = grown;
      }
      w.bytes.set(data, offset);
      w.written = Math.max(w.written, end);
      return { written: w.written };
    },
    async writeEnd(handle: string, opts: { commit: boolean }): Promise<void> {
      const w = open.get(handle);
      if (w === undefined) throw new Error(`no pieced write ${handle}`);
      open.delete(handle);
      check("writeEnd");
      if (opts.commit) disk.set(w.path, w.bytes.slice(0, w.written));
    },
  };
}

// The core's views with every field, for fixtures: what a test cares about, over plain defaults.
export const botView = (id: string, name: string, extra: Partial<BotView> = {}): BotView => ({ id, name, model: "openai/gpt-6", userLayer: [], state: "idle", mainSession: `s_${id}`, ...extra });
export const sessionView = (id: string, extra: Partial<SessionView> = {}): SessionView =>
  ({ id, kind: "agent", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra }) as SessionView;
export const computerView = (name: string, extra: Partial<ComputerView> = {}): ComputerView =>
  ({ name, aliases: [], device: `d-${name}`, os: "macos", hasDisplay: true, agents: [], level: "ask", state: "online", isMain: false, ...extra }) as ComputerView;
export const deviceView = (id: string, name: string, extra: Partial<DeviceView> = {}): DeviceView =>
  ({ id, name, kind: "desktop", runsCore: true, online: true, isThis: false, isMain: false, addedAt: 0, ...extra }) as DeviceView;
export const pluginSummary = (id: string, name: string, extra: Partial<PluginSummary> = {}): PluginSummary =>
  ({ id, name, version: "1.0.0", state: "running", enabled: true, source: "bundled", class: "code", namespace: id.split("/")[0]!, scope: "both", adult: false, children: [], dev: false, ...extra }) as PluginSummary;
export const pluginDetail = (summary: PluginSummary, extra: Partial<PluginDetail> = {}): PluginDetail =>
  ({ ...summary, manifest: {}, provenance: { by: "user-app", at: 0 }, capabilities: [], networkHosts: [], helperPermissions: [], issues: [], logTail: [], pinned: false, ...extra }) as PluginDetail;
/** A card as a plugin hears of it. */
export const card = (id: string, extra: Partial<CardMeta> = {}): CardMeta => ({
  id, kind: "change", computer: "Studio", origin: "user", issuedAt: 0, expiresAt: null,
  options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }], ...extra,
} as CardMeta);

/** The text a test layer's sealed frame shows (its `sealedText`), read back from the frame's address; undefined for a
 *  frame with none. */
export function sealedTextOf(frame: Element): string | undefined {
  const src = frame.getAttribute("src") ?? "";
  if (!src.startsWith("data:text/html")) return undefined;
  const html = decodeURIComponent(src.slice(src.indexOf(",") + 1));
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  // The page is the app's own (`sealed-look.ts`): a field's words are in its text paragraph, a button's in its label, a card's about an app in its question and its lines.
  const command = /<div class="codeblock">([\s\S]*)<\/div>/.exec(body)?.[1]?.replace(/<[^>]*>/g, "");
  const rows = [...body.matchAll(/<dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g)].map((m) => `${m[1]}: ${m[2]}`).join("\n") || undefined;
  const words = command ?? rows ?? /<p class="(?:text|ask|always)">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? ([...body.matchAll(/<p class="access-(?:ask|note)">([\s\S]*?)<\/p>/g)].map((m) => m[1]).join(" ") || undefined) ?? /<span class="label">([\s\S]*?)<\/span>/.exec(body)?.[1] ?? (/<[a-z]/i.test(body) ? "" : body);
  return words.replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n))).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

/** Lets the promises a render started settle (a few rounds of the microtask queue). */
export async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
}

// ---- Resolution (the app's rules for a spot, on the test's entries) ----------------------------------------------

interface Ctx { bot?: string; sessionKind?: string; os?: string; surface?: string }

const asList = <T,>(v: T | readonly T[] | undefined): readonly T[] | undefined => (v === undefined ? undefined : Array.isArray(v) ? (v as readonly T[]) : [v as T]);
export const entryRef = (e: Pick<TestEntry, "pluginId" | "id">) => `${e.pluginId}#${e.id}`;

/** Whether an entry's `when` holds in a context. A condition the context can't answer doesn't hold. */
export function applies(e: TestEntry, ctx: Ctx): boolean {
  const bots = asList(e.when?.bot) ?? (e.botPlugin !== undefined ? [e.botPlugin] : undefined);
  if (bots && (ctx.bot === undefined || !bots.includes(ctx.bot))) return false;
  const sessions = asList(e.when?.session);
  if (sessions && (ctx.sessionKind === undefined || !sessions.includes(ctx.sessionKind))) return false;
  if (e.when?.os && (ctx.os === undefined || !e.when.os.includes(ctx.os))) return false;
  const surfaces = asList(e.when?.surface);
  if (surfaces && (ctx.surface === undefined || !surfaces.includes(ctx.surface))) return false;
  return true;
}

/** How well an entry's key covers a key: 3 exact, 2 a `*` pattern, 1 no key, 0 not at all. */
export function keyFit(entryKey: string | undefined, key: string): number {
  if (entryKey === undefined) return 1;
  if (entryKey.endsWith("*")) return key.startsWith(entryKey.slice(0, -1)) ? 2 : 0;
  return entryKey === key ? 3 : 0;
}

function botSpecificity(e: TestEntry): number {
  const bots = asList(e.when?.bot) ?? (e.botPlugin !== undefined ? [e.botPlugin] : undefined);
  return bots === undefined ? 1 : bots.length === 1 ? 3 : 2;
}

/** The entries a spot shows in a context, by the app's rules (a list's order and hiding; one-at-a-time picks, then the
 *  most specific, an installed one, the latest switched on), and whether a tie was left (a conflict). */
export function resolveSpot(spot: string, decl: TestSpot, all: readonly TestEntry[], ctx: Ctx, key?: string, settings?: TestUiSettings): { entries: TestEntry[]; conflict: boolean } {
  const here = all.filter((e) => e.spot === spot && applies(e, ctx));
  const order = (a: TestEntry, b: TestEntry) => (a.order ?? 500) - (b.order ?? 500) || a.pluginId.localeCompare(b.pluginId) || a.id.localeCompare(b.id);
  if (decl.shape === "list") {
    const list = settings?.lists.find((l) => l.spot === spot && l.bot === ctx.bot) ?? settings?.lists.find((l) => l.spot === spot && l.bot === undefined);
    const hidden = new Set(list?.hidden ?? []);
    const shown = here.filter((e) => !e.hide && !hidden.has(entryRef(e)));
    const placed = new Map((list?.order ?? []).map((ref, i) => [ref, i] as const));
    shown.sort((a, b) => {
      const pa = placed.get(entryRef(a));
      const pb = placed.get(entryRef(b));
      if (pa !== undefined || pb !== undefined) return (pa ?? Number.MAX_SAFE_INTEGER) - (pb ?? Number.MAX_SAFE_INTEGER);
      return order(a, b);
    });
    return { entries: shown, conflict: false };
  }
  // What plugins add (the spot's `*`: the panels, the composer's buttons): every entry whose key isn't a stock one.
  const stock = STOCK_KEYS[spot];
  if (stock !== undefined && key === "*") {
    return { entries: here.filter((e) => !e.hide && e.key !== undefined && !stock.includes(e.key) && !e.key.endsWith("*")).sort(order), conflict: false };
  }
  const kept = key !== undefined && (decl.keep ?? []).includes(key);
  let candidates = here.filter((e) => !(kept && e.hide));
  if (decl.shape === "keyed") {
    if (key === undefined) return { entries: [], conflict: false };
    const best = Math.max(0, ...candidates.map((e) => keyFit(e.key, key)));
    candidates = best === 0 ? [] : candidates.filter((e) => keyFit(e.key, key) === best);
  }
  if (candidates.length === 0) return { entries: [], conflict: false };
  const pickFor = (bot: string | undefined) => settings?.picks.find((p) => p.spot === spot && (p.key ?? undefined) === key && p.bot === bot);
  const pick = (ctx.bot !== undefined ? pickFor(ctx.bot) : undefined) ?? pickFor(undefined);
  if (pick) {
    if (pick.entry === null && !kept) return { entries: [], conflict: false };
    const picked = candidates.find((e) => entryRef(e) === pick.entry);
    if (picked) return { entries: picked.hide ? [] : [picked], conflict: false };
  }
  const ranked = [...candidates].sort((a, b) => botSpecificity(b) - botSpecificity(a) || Number(b.source === "installed") - Number(a.source === "installed") || (b.enabledAt ?? 0) - (a.enabledAt ?? 0));
  const [first, second] = ranked;
  const conflict = second !== undefined && botSpecificity(first!) === botSpecificity(second) && (first!.source ?? "bundled") === (second.source ?? "bundled");
  return { entries: first!.hide ? [] : [first!], conflict };
}

// ---- The fake layer bridge ----------------------------------------------------------------------------------------

/** What a test can see of the bridge: each call that reached it, in order, by kind. */
export interface TestLayerLog {
  readonly calls: { kind: string; mount: string; pluginId: string; args: unknown[] }[];
}

let current: { emit(m: LayerMessage): void; pluginIds(): readonly string[]; log: TestLayerLog } | undefined;

/** What reached the current test layer's bridge, in order (of one `kind` when given: `viewFrame`, `open`, `menu`,
 *  `windowDrag`, `userSend`, `api`…), each with the part's mount and plugin and the call's arguments. */
export function bridgeCalls(kind?: string): TestLayerLog["calls"] {
  const all = current?.log.calls ?? [];
  return kind === undefined ? all : all.filter((c) => c.kind === kind);
}

/** A layer message to the current test layer's parts (an app command, `respot`, a core event as `api-event`). */
export function emitLayerMessage(m: LayerMessage): void {
  current?.emit(m);
}

function emitCoreEvent(e: Record<string, unknown>): void {
  if (current === undefined) return;
  for (const pluginId of current.pluginIds()) current.emit({ type: "api-event", pluginId, method: "core.event", params: e });
}

/** One test layer's own answers, routed by the mounts it made (a gallery shows several in one document). */
interface Layer {
  owns(mount: string): boolean;
  /** Its room in the session storage (`useKept`). */
  scope: string;
  /** Whether a pending card is one of its own (its test's `approvals`). */
  ownsCard(cardId: string): boolean;
  bridge: LayerBridge;
  componentOf(pluginId: string, name: string): unknown;
  pluginIds(): readonly string[];
  api(pluginId: string): PluginApi | undefined;
  listeners: Set<(m: LayerMessage) => void>;
  log: TestLayerLog;
  emit(m: LayerMessage): void;
}

let layerSeq = 0;
/** The document's runtime listens here: what any of its layers says reaches it. */
const docListeners = new Set<(m: LayerMessage) => void>();
/** The layers in this document, the latest last. */
const layers: Layer[] = [];
/** The document's client modules, shared by its layers: a plugin's component is the latest layer's that names it. */
const modules = new Map<string, ClientModule>();
const moduleOf = (pluginId: string): ClientModule =>
  new Proxy({}, { get: (_t, name) => {
    if (typeof name !== "string") return undefined;
    for (let i = layers.length - 1; i >= 0; i--) {
      const c = layers[i]!.componentOf(pluginId, name);
      if (c !== undefined) return c;
    }
    return undefined;
  } }) as ClientModule;

const ownerOf = (mount: string): Layer | undefined => layers.find((l) => l.owns(mount)) ?? layers.at(-1);
/** Routes each bridge call to the layer whose mount it names (one with no mount, to the latest). */
const router: LayerBridge = new Proxy({} as LayerBridge, {
  get: (_t, key) => {
    if (key === "token") return undefined;
    if (key === "onMessage") return (listener: (m: LayerMessage) => void) => {
      docListeners.add(listener);
      return () => void docListeners.delete(listener);
    };
    return (...args: unknown[]) => {
      const first = args[0];
      const layer = typeof first === "string" ? ownerOf(first) : key === "release" && Array.isArray(first) ? ownerOf(String(first[0])) : layers.at(-1);
      const fn = (layer?.bridge as unknown as Record<string, unknown> | undefined)?.[key as string];
      if (typeof fn === "function") return (fn as (...a: unknown[]) => unknown).apply(layer!.bridge, args);
      // No layer left (a part's call after its test unmounted it): an asking call fails as a gone layer's does.
      return ASKS.has(key as string) ? Promise.reject(new Error("the test layer is gone")) : undefined;
    };
  },
});

/** The bridge's calls that answer (a promise). */
const ASKS = new Set(["describe", "resolve", "entries", "reload", "wake", "menu", "surfaceEnvironment", "open", "composer", "shell", "api", "terminalInput", "userSend", "dragOffer", "dragClaim", "sealedFrame", "cardPage", "cardKey", "cardNote", "appView"]);

function attach(layer: Layer): void {
  if (layers.length === 0) {
    // The first layer of a document: the SDK's runtime starts afresh (no cards, no listeners from a test before).
    modules.clear();
    docListeners.clear();
    configureLayer({
      bridge: router, modules,
      testApi: (pluginId: string, mount?: string) => (mount !== undefined ? ownerOf(mount) : layers.at(-1))?.api(pluginId),
      // Each layer its own room in the session storage, but the first (a test's one layer keeps the app's keys).
      testKeptScope: (mount: string) => { const l = ownerOf(mount); return l === undefined || l === layers[0] ? "" : `${l.scope}:`; },
      testOwnsCard: (mount: string, cardId: string) => ownerOf(mount)?.ownsCard(cardId) ?? true,
    });
  }
  layers.push(layer);
  for (const id of layer.pluginIds()) if (!modules.has(id)) modules.set(id, moduleOf(id));
}

function detach(layer: Layer): void {
  const i = layers.indexOf(layer);
  if (i >= 0) layers.splice(i, 1);
}

/** The look a card's page is made in here, and told of when it changes, as the app does it: a framed page can't read the window's own. */
const darkNow = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined);
const lookNow = (): "dark" | "light" => (darkNow()?.matches === true ? "dark" : "light");
const HEAR_THE_LOOK = `addEventListener("message", (e) => { const look = e.data && e.data.mossTestLook; if (look === "dark" || look === "light") document.documentElement.setAttribute("data-scheme", look); });`;
const testPage = (input: Parameters<typeof sealedPage>[0], body: string, extraClass: string, script: true, extra: string): string => sealedPage(input, body, extraClass, script, `${extra}\n${HEAR_THE_LOOK}`);
let telling = false;
function tellFramesTheLook(): void {
  if (telling) return;
  telling = true;
  darkNow()?.addEventListener?.("change", () => {
    for (const f of document.querySelectorAll<HTMLIFrameElement>("iframe[data-moss-sealed]")) f.contentWindow?.postMessage({ mossTestLook: lookNow() }, "*");
  });
}

const OS = (os: string | undefined): MountContext["os"] => (os === "windows" || os === "linux" ? os : "macos");

/** Sets up the SDK's runtime on a fake bridge answering from `runtime`. `TestLayer` does this for its children; a gallery
 *  that renders several roots calls it once. */
export function setUpTestLayer(runtime: TestRuntime, root: { pluginId: string; entryId: string; spot: string; key?: string }): { info: MountInfo; log: TestLayerLog; detach(): void } {
  const mounts = new Map<string, { pluginId: string; context: MountContext }>();
  const listeners = new Set<(m: LayerMessage) => void>();
  const log: TestLayerLog = { calls: [] };
  let n = 0;
  const seq = ++layerSeq;
  const baseContext: MountContext = { os: OS(runtime.os), material: "none", safeMode: false, window: { narrow: false }, ...runtime.context };
  const rootMount = `test-root-${seq}`;
  mounts.set(rootMount, { pluginId: root.pluginId, context: baseContext });
  const pluginOf = (mount: string) => mounts.get(mount)?.pluginId ?? root.pluginId;
  const note = (kind: string, mount: string, args: unknown[]) => log.calls.push({ kind, mount, pluginId: pluginOf(mount), args });
  const pluginIds = () => [...new Set([root.pluginId, ...runtime.entries.map((e) => e.pluginId)])];
  const componentOf = (id: string, name: string): unknown => (name === TEST_ROOT && id === root.pluginId ? RootChildren : runtime.component(id, name));
  const strings = (pluginId: string): StringTable => ({
    lang: "en",
    strings: new Proxy({} as Record<string, string>, { get: (_t, key) => (typeof key === "string" && runtime.t !== undefined ? runtime.t(pluginId, key) : undefined) }),
  } as StringTable);
  const ctxOf = (mount: string, hints?: { session?: string; bot?: string }): Ctx => {
    const c = mounts.get(mount)?.context ?? baseContext;
    const session = hints?.session ?? c.session;
    const kind = session === undefined ? undefined : runtime.sessionKind?.(session) ?? session;
    return { bot: hints?.bot ?? c.bot, sessionKind: kind, os: runtime.os ?? c.os, surface: c.surface };
  };
  let cardsSeen = new Map<string, CardMeta>();
  const emit = (m: LayerMessage) => { for (const l of [...docListeners]) l(m); };
  runtime.approvals?.subscribe(() => {
    const now = new Map(runtime.approvals!.cards().map((c) => [c.id, c] as const));
    for (const id of pluginIds()) {
      for (const [cid, c] of now) if (!cardsSeen.has(cid)) emit({ type: "api-event", pluginId: id, method: "core.event", params: { type: "card_pending", card: c } });
      for (const cid of cardsSeen.keys()) if (!now.has(cid)) emit({ type: "api-event", pluginId: id, method: "core.event", params: { type: "card_resolved", id: cid } });
    }
    cardsSeen = now;
  });
  const callPath = (target: object | undefined, path: string, args: unknown[]): unknown => {
    let host: any = target;
    const parts = path.split(".");
    for (const p of parts.slice(0, -1)) host = host?.[p];
    const fn = host?.[parts.at(-1)!];
    if (typeof fn !== "function") throw new Error(`the test's plugin API has no ${path}`);
    return fn.apply(host, args);
  };
  const bridge: LayerBridge = {
    token: undefined,
    describe: async () => info,
    async resolve(mount, spot, key, hints) {
      note("resolve", mount, [spot, key, hints]);
      if (runtime.refuses?.(spot, key) === true) throw new Error("refused");
      const decl = runtime.spot(spot);
      if (decl === undefined) return { spot, ...(key !== undefined ? { key } : {}), shape: "single", items: [], hidden: false, conflict: false, undeclared: true } satisfies SpotView;
      const ctx = ctxOf(mount, hints);
      let { entries, conflict } = resolveSpot(spot, decl, runtime.entries, ctx, key, runtime.uiSettings?.());
      if (hints?.entry !== undefined) entries = entries.filter((e) => entryRef(e) === hints.entry);
      const parent = mounts.get(mount)?.context ?? baseContext;
      const items: SpotItem[] = entries.filter((e) => e.component !== undefined && runtime.component(e.pluginId, e.component) !== undefined).map((e) => {
        const child = `test-${seq}-m${++n}`;
        const context: MountContext = { ...parent, ...(ctx.bot !== undefined ? { bot: ctx.bot } : {}), ...(hints?.session !== undefined ? { session: hints.session } : {}) };
        mounts.set(child, { pluginId: e.pluginId, context });
        return { kind: "inline", mount: child, ref: entryRef(e), pluginId: e.pluginId, entryId: e.id, component: e.component!, context, ...(runtime.tokens !== undefined ? { tokens: runtime.tokens() } : {}) };
      });
      return { spot, ...(key !== undefined ? { key } : {}), shape: decl.shape, items, hidden: false, conflict };
    },
    async entries(mount, spot, key, bot, session): Promise<readonly SpotEntryView[]> {
      note("entries", mount, [spot, key, bot, session]);
      const decl = runtime.spot(spot);
      if (decl === undefined) return [];
      const { entries } = resolveSpot(spot, decl, runtime.entries, ctxOf(mount, { ...(bot !== undefined ? { bot } : {}), ...(session !== undefined ? { session } : {}) }), key, runtime.uiSettings?.());
      return entries.map((e) => ({ ref: entryRef(e), id: e.id, pluginId: e.pluginId, pluginName: e.pluginName ?? e.pluginId, bundled: (e.source ?? "bundled") === "bundled", ...(e.key !== undefined ? { key: e.key } : {}), ...(e.order !== undefined ? { order: e.order } : {}), fields: e.fields ?? {} }));
    },
    setProps: (child, props) => note("setProps", child, [props]),
    callback: (id, args) => note("callback", rootMount, [id, args]),
    reportSize: () => undefined,
    holdAwake: (held, opts) => note("holdAwake", rootMount, opts !== undefined ? [held, opts] : [held]),
    release: (gone) => { for (const m of gone) mounts.delete(m); },
    reload: async (child) => { note("reload", child, []); return undefined; },
    sleep: () => undefined,
    wake: async () => undefined,
    rectReply: () => undefined,
    menu: async (mount, items, x, y) => { note("menu", mount, [items, x, y]); return runtime.menu?.(items as readonly { id: string }[]) ?? null; },
    surface: (request) => note("surface", rootMount, [request]),
    surfaceEnvironment: async () => undefined,
    open: async (mount, target) => void note("open", mount, [target]),
    viewFrame: (mount, name, rect, used) => note("viewFrame", mount, [name, rect, used]),
    webFrame: (mount, rect) => note("webFrame", mount, [rect]),
    activeSession: (mount, session) => note("activeSession", mount, [session]),
    windowDrag: (mount) => note("windowDrag", mount, []),
    async composer(mount, op, args) {
      note("composer", mount, [op, args]);
      const host = runtime.composerHost?.(pluginOf(mount));
      const fn = host?.[op];
      if (fn === undefined) throw new Error(`the test's composer host has no ${op}`);
      const a = args as Record<string, unknown> | undefined;
      if (op === "setModel") return fn(a?.model, a?.effort);
      if (op === "setOption") return fn(a?.option, a?.value);
      if (op === "setLevel") return fn(a?.level, ...(a?.planning === undefined ? [] : [a.planning]));
      if (op === "runCommand") return fn(a?.name, a?.args);
      return fn();
    },
    async shell(mount, method, args) {
      note("shell", mount, [method, args]);
      const answer = await runtime.core?.(pluginOf(mount))?.call(`shell.${method}`, args ?? {}).catch(() => undefined);
      return answer;
    },
    shellReport: (mount, report) => note("shellReport", mount, [report]),
    sessionWindow: (mount, ask) => note("sessionWindow", mount, [ask]),
    kept: () => runtime.kept?.here(),
    ...(runtime.kept?.sent ? { sentBox: (_mount: string, session: string, words: string, files: readonly string[]) => {
      runtime.kept!.sent!(session, words, files);
      return true as const;
    } } : {}),
    keep: (mount, what) => { note("keep", mount, [what]); runtime.kept?.keep?.(what); },
    keepFile: async (_mount, file) => runtime.kept?.file?.(file),
    keptFiles: async (_mount, box) => runtime.kept?.files?.(box) ?? [],
    async api(mount, method, params) {
      note("api", mount, [method, params]);
      const pluginId = pluginOf(mount);
      if (method === "events.subscribe") return {};
      // The pending cards are the layer's (the test's `approvals`, none when it gives none), never a core call of the part's.
      if (method === "card.pending") return { cards: runtime.approvals?.cards() ?? [] };
      if (method === "plugin.layer.call") {
        const p = params as { call: string; args?: unknown[] };
        return { result: await callPath(runtime.api?.(pluginId), p.call, p.args ?? []) };
      }
      const core = runtime.core?.(pluginId);
      if (core === undefined) throw new Error(`the test gives ${pluginId} no core (${method})`);
      return core.call(method, params);
    },
    terminalInput: async (mount, terminalId, input) => void note("terminalInput", mount, [terminalId, input]),
    async talk(mount, session, environment) {
      note("talk", mount, [session, environment]);
      const open = runtime.talk?.(pluginOf(mount));
      if (open === undefined) throw new Error("the test gives no talk");
      return { talk: await open(session, environment) };
    },
    async userSend(mount, to, message) {
      note("userSend", mount, [to, message]);
      const send = runtime.userSend?.(pluginOf(mount));
      if (send === undefined) throw new Error("the test gives no userSend");
      const sent = await send(to, { text: message.text, ...(message.wait === true ? { wait: true } : {}), ...(message.images !== undefined ? { images: message.images } : {}), ...(message.files !== undefined ? { files: message.files } : {}) });
      return typeof sent === "object" && sent !== null && "seq" in sent && typeof sent.seq === "number" ? { seq: sent.seq } : {};
    },
    dragOffer: async () => ({ error: "no drags in a test layer" }),
    dragClaim: async () => ({ error: "no drags in a test layer" }),
    appView: async (mount, call, rect, gone, larger) => {
      note("appView", mount, [call.session, call.callId, rect, ...(gone === true ? ["gone"] : []), ...(larger === true ? ["larger"] : [])]);
      return { state: "hidden" };
    },
    cardKey: async (mount, cardId) => { note("cardKey", mount, [cardId]); return true; },
    cardNote: async (mount, cardId, text) => { note("cardNote", mount, [cardId, text]); return runtime.cardNote?.(cardId, text) ?? true; },
    sealedFrame: async (mount, cardId, element, look, tokens) => {
      note("sealedFrame", mount, [cardId, element, look]);
      const given = runtime.sealedText?.(cardId, element);
      // A field the card doesn't have draws nothing, as in the app.
      if (runtime.sealedText !== undefined && given === undefined && element.startsWith("field:")) return "";
      const text = given ?? "";
      // The page the app draws (`sealed-look.ts`: its tokens, its stylesheet, the field's size script), so a test or a gallery shows a sealed frame as the app does.
      const input = { cardId, token: "test", scheme: lookNow(), ...(tokens !== undefined ? { tokens } : {}) };
      tellFramesTheLook();
      // Whether an app may be used: the app draws the icon, the question, the note and how far Always allow reaches in its one frame.
      const about = runtime.approvals?.cards().find((c) => c.id === cardId);
      if (element === "field:summary" && about?.access !== undefined) {
        const note = runtime.sealedText?.(cardId, "field:reason");
        const icon = runtime.sealedIcon?.(cardId);
        const reach = runtime.sealedText?.(cardId, "say:always");
        const said = accessCardOf({ access: about.access, ...(icon === "browser" ? { accessRow: "opensky:browser-extension" } : {}), ...(reach === undefined ? {} : { say: { always: reach } }), fields: { title: { type: "text", text }, ...(note === undefined ? {} : { reason: { type: "text", text: note } }) } });
        return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `<style>${ACCESS_CARD_CSS}</style>${accessCardHtml(said!, { escape: sealedEscape, esc, ...(icon === undefined ? {} : { icon }) })}`, "seal-summary", true, SIZE_SCRIPT))}`;
      }
      // A command stands in its own box in code's colours, as the app's preview of one does.
      if (element === "field:preview" && text !== "" && runtime.sealedText?.(cardId, "field:command")?.startsWith(text) === true) {
        return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `${CUT_LOOK}<div class="codeblock">${shellLinesHtml(text.split("\n"))}</div>`, "seal-preview", true, SIZE_SCRIPT))}`;
      }
      // The question and the line for "Always allow", in the app's own type for each.
      if (element === "field:summary") return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `${CUT_LOOK}${QUESTION_STYLE}<p class="ask">${esc(text)}</p>`, "seal-summary", true, SIZE_SCRIPT))}`;
      if (element === "field:always") return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `<p class="always">${esc(text)}</p>`, "seal-always", true, SIZE_SCRIPT))}`;
      // Labelled rows ("The device: Laptop", one to a line) stand in two columns, and a device's add card draws its words with the device's name and
      // kind in the one frame of its sentence.
      const rowsOf = (said: string | undefined) => { const lines = (said ?? "").split("\n").map((l) => /^([^:]+): (.+)$/.exec(l)); return lines.every((l) => l !== null) ? lines.map((l) => ({ label: l![1]!, value: l![2]! })) : undefined; };
      const pair = element === "field:what" && about?.subject === "device-add" ? pairCardOf({ what: { type: "text", text }, detail: { type: "rows", rows: rowsOf(runtime.sealedText?.(cardId, "field:detail")) ?? [] } }) : undefined;
      if (pair !== undefined) return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `<style>${PAIR_WORDS_CSS}</style>${pairWordsHtml({ words: pair.words, device: pair.device, escape: sealedEscape, esc })}`, "seal-what", true, SIZE_SCRIPT))}`;
      const rows = element === "field:detail" || element === "field:source" ? rowsOf(text) : undefined;
      if (rows !== undefined) return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `${ROWS_STYLE}<dl class="rows">${rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd>`).join("")}</dl>`, `seal-${element.slice(6)}`, true, SIZE_SCRIPT))}`;
      // More than one sentence stands as the list the engine gives.
      if (element === "field:detail" && text.includes("\n")) return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `<ul class="list">${text.split("\n").map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`, "seal-detail", true, SIZE_SCRIPT))}`;
      if (element.startsWith("field:")) return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, `${element === "field:reason" ? CUT_LOOK : ""}${runtime.titledCards?.includes(cardId) === true ? TITLED_STYLE : ""}<p class="text">${esc(text)}</p>`, `seal-${element.slice(6)}`, true, SIZE_SCRIPT))}`;
      // A button: the approve or deny shape of the card's own option (the app's `buttonPage` says its size to the frame as below).
      const option = element.slice(7);
      const options = runtime.approvals?.cards().find((c) => c.id === cardId)?.options ?? [];
      const offered = options.find((o) => o.id === option);
      const kind = offered?.kind === "deny" ? "deny" : "approve";
      const quiet = offered?.remember === "always" || (offered?.more === true && kind === "approve") || isSecondaryApprove(options, option);
      const says = look === "row" ? runtime.sealedText?.(cardId, "field:always") : look === "next" ? runtime.sealedText?.(cardId, "next:says") : undefined;
      const label = look === "next" ? runtime.sealedText?.(cardId, "next:label") : text;
      if (label === undefined) return "";
      const button = `${sealedButtonHtml({ option, kind, label, ...(look !== undefined ? { look } : {}), ...(look === "check" || look === "cross" || look === "open" ? { glyph: cardMarks[look] } : {}), quiet, ...(says !== undefined ? { says } : {}), mac: OS(runtime.os) === "macos" })}\n<p class="state" data-state="waiting" role="status"></p>`;
      const size = `(() => { const send = () => { const r = document.querySelector(".seal-button"); if (r === null) return; const q = r.getBoundingClientRect(); if (q.width <= 0 || q.height <= 0) return; try { parent.postMessage({ mossSealedSize: { width: Math.ceil(q.width), height: Math.ceil(q.height) } }, "*"); } catch (e) { /* no parent */ } }; addEventListener("DOMContentLoaded", () => { const r = document.querySelector(".seal-button"); if (r !== null) new ResizeObserver(send).observe(r); send(); }); })();`;
      return `data:text/html;charset=utf-8,${encodeURIComponent(testPage(input, button, `seal-${kind}`, true, size))}`;
    },
    onMessage(listener) { listeners.add(listener); return () => void listeners.delete(listener); },
  };
  const info: MountInfo = {
    mount: rootMount,
    pluginId: root.pluginId,
    entryId: root.entryId,
    component: TEST_ROOT,
    spot: root.spot,
    ...(root.key !== undefined ? { key: root.key } : {}),
    // The root's own props say which layer's children it draws (a document may hold several).
    props: { testRoot: rootMount },
    tokens: runtime.tokens?.() ?? {},
    context: baseContext,
    css: [],
    strings: strings(root.pluginId),
  };
  if (runtime.approvals !== undefined) cardsSeen = new Map(runtime.approvals.cards().map((c) => [c.id, c] as const));
  const layer: Layer = { owns: (m) => mounts.has(m), scope: `layer-${seq}`, ownsCard: (id) => runtime.approvals === undefined || runtime.approvals.cards().some((c) => c.id === id), bridge, componentOf, pluginIds, api: (pluginId) => runtime.api?.(pluginId) as PluginApi | undefined, listeners, log, emit };
  attach(layer);
  current = { emit: (m) => { for (const l of layers) l.emit(m); }, pluginIds: () => [...new Set(layers.flatMap((l) => l.pluginIds()))], log };
  return { info, log, detach: () => detach(layer) };
}

const TEST_ROOT = "__testRoot";

/** Renders `children` as a part of `pluginId` (the entry `entry`, in the spot `spot`) on a test layer set up from
 *  `runtime`: every SDK hook in them is the real one, answered by the fake bridge. */
export function TestLayer({ runtime, pluginId = "test.plugin", entry, spot = "main", spotKey, children }: { runtime: TestRuntime; pluginId?: string; entry?: string; spot?: string; spotKey?: string; children?: ReactNode }) {
  const set = useMemo(() => setUpTestLayer(runtime, { pluginId, entryId: entry ?? spot, spot, ...(spotKey !== undefined ? { key: spotKey } : {}) }), [runtime, pluginId, entry, spot, spotKey]);
  useEffect(() => () => set.detach(), [set]);
  rootChildren.set(set.info.mount, children);
  return <LayerRoot info={set.info} />;
}

/** Each layer's children, by its root mount. */
const rootChildren = new Map<string, ReactNode>();

function RootChildren({ props }: { props?: { testRoot?: string } }): ReactNode {
  return rootChildren.get(props?.testRoot ?? "") ?? null;
}

// ---- Theme lint ----------------------------------------------------------------------------------------------------
export * from "./theme-lint/index";

// ---- Sessions as a scene ------------------------------------------------------------------------------------------

/** Plays a scene of sessions (spec revision 20, §9.5; the protocol's `SAMPLE_SESSION_SCENE` or one of the test's own) into a
 *  test core (`handlers` is the object the core was made with, `fakeCore(handlers)`): each step's event reaches the parts listening with `useCore().on` at its time, and `session.list` (and
 *  `session.get`) answer the sessions as they stand. `schedule` is the clock (the default runs on timers; a test passes its
 *  own, `(ms, fn) => fn()` to play it all at once). Returns a stop. */
export function playSessionScene(
  core: FakeCore,
  scene: readonly SessionSceneStep[],
  handlers: Record<string, (params: any) => unknown>,
  schedule: (ms: number, fn: () => void) => () => void = (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
): () => void {
  let state = foldSessionEvents([]);
  handlers["session.list"] = () => ({ sessions: Object.values(state.sessions) });
  handlers["session.get"] = (p: { id: string }) => {
    const session = state.sessions[p.id];
    if (session === undefined) throw new Error(`no session ${p.id}`);
    return { session };
  };
  const stops = scene.map((step) => schedule(step.at, () => {
    state = foldSessionEvents([step.event], state);
    const { type, ...payload } = step.event;
    core.emit(type, payload as Record<string, unknown>);
  }));
  return () => { for (const s of stops) s(); };
}
