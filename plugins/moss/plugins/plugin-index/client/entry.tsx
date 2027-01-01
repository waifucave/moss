import { knownWords } from "./known-words";
import { saidWords, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "./window-text";
// The plugin index browser on the runtime: the `main` entry keyed `plugins`. It reads the indexes the user added
// (`plugin.index.list`) and searches them (`plugin.index.search`) through the core, and installs from one
// (`plugin.install`, user-only: the `moss` layer's call is the user's, §5.5). An install starts with the plugin's
// OK, a sealed card the core raises; the page says the plugin waits on it. Opened from a placeholder, `params.spot`
// and `params.key` say what the user is looking for, and the first search is for the key.
import { useCore, useKept, useOpenLink } from "@waifucave/moss-plugin-sdk/ui";
import { type CoreAnswers, type TypedCore, typedCore } from "./core-answers";
import type { IndexEntryView, IndexView, PluginDetail, PluginSummary } from "@waifucave/moss-plugin-sdk";
import { plain } from "./local";
import type { ToolsOfPlugins } from "@waifucave/moss-plugin-sdk/tool-groups";
import { useCallback, useEffect, useRef, useState } from "react";
import { Add } from "./Add";
import { WithMenu } from "./controls";
import { guideSteps } from "@waifucave/moss-plugin-sdk/guide-steps";
import { IconBack, IconMore } from "./icons";
import { Page, PageIconButton } from "@waifucave/moss-plugin-sdk/page";
import { AddMenu, Detail, Installed } from "./Installed";
import { Indexes, Updates } from "./Manage";
import { PluginIndex } from "./PluginIndex";
import { S } from "./strings";
import type { AddedSignIn, AddPart, AddSource, AddWay, DetailSetting, DevRow, GrantRow, DetailStatus, IndexResult, IndexRow, InstalledPlugin, InstallState, PickKind, PluginDetailView, PluginsTab, PopularPlugin, SettingControl, UpdateRow } from "./types";

export interface PluginIndexEntryProps {
  route?: string;
  /** `spot` and `key`: opened from a placeholder (the Find tab, searching for it); `id`: that plugin opened; `tab`. */
  params?: { spot?: string; key?: string; id?: string; tab?: string };
  navigate?: (route: { route: string; params: Record<string, string> }) => void;
  /** The clock, for "checked 5 min ago"; the device's when absent. */
  now?: number;
}

const LIMIT = 50;

/** The newest version an entry lists (the index lists them oldest first). */
const newest = (e: IndexEntryView) => e.versions[e.versions.length - 1]?.version;

export function toResults(entries: IndexEntryView[], indexes: IndexView[]): IndexResult[] {
  return entries.map((e) => {
    const index = indexes.find((i) => i.url === e.index);
    const version = newest(e);
    return {
      id: e.id,
      index: e.index,
      indexName: index?.name ?? e.index,
      name: plain(e.name, windowLanguage()) || e.id,
      ...(e.description ? { description: plain(e.description, windowLanguage()) } : {}),
      ...(version ? { version } : {}),
      ...(e.installed ? { installed: e.installed } : {}),
      ...(e.adult ? { adult: true } : {}),
    };
  });
}

async function search(core: TypedCore, query: string) {
  const [list, found] = await Promise.all([core.call("plugin.index.list", {}), core.call("plugin.index.search", { ...(query ? { query } : {}), limit: LIMIT })]);
  return { indexes: list.indexes, results: toResults(found.entries, list.indexes) };
}

/** Where a plugin came from, in words (the Settings page's). */
export const SOURCES: Record<PluginSummary["source"], string> = {
  get bundled() { return windowText("moss.plugin-index.dynamic.bundled"); },
  get index() { return windowText("moss.plugin-index.dynamic.index"); },
  get npm() { return windowText("moss.plugin-index.dynamic.npm"); },
  get local() { return windowText("moss.plugin-index.dynamic.local"); },
  get wrapped() { return windowText("moss.plugin-index.dynamic.wrapped"); },
  get dev() { return windowText("moss.plugin-index.dynamic.dev"); },
};

/** What each capability lets a plugin do, in plain words, as its OK says (the Settings page's words). */
const OK_WORDS: Record<string, string> = {
  get "conversation.read"() { return windowText("moss.ok.plugin-index.read"); },
  get "conversation.post"() { return windowText("moss.ok.plugin-index.post"); },
  get "memory.read"() { return windowText("moss.ok.plugin-index.memory"); },
  get "bots.read"() { return windowText("moss.ok.plugin-index.bots"); },
  get "routines.read"() { return windowText("moss.ok.plugin-index.routines"); },
  get "computers.read"() { return windowText("moss.ok.plugin-index.environments"); },
  get "computers.control"() { return windowText("moss.ok.plugin-index.control"); },
  get approvals() { return windowText("moss.ok.plugin-index.approvals"); },
  get files() { return windowText("moss.ok.plugin-index.files"); },
  get terminal() { return windowText("moss.ok.plugin-index.terminal"); },
  get browser() { return windowText("moss.ok.plugin-index.browser"); },
  get "usage.read"() { return windowText("moss.ok.plugin-index.usage"); },
  get "logs.read"() { return windowText("moss.ok.plugin-index.logs"); },
  get "tools.permissions"() { return windowText("moss.ok.plugin-index.permissions"); },
  get notify() { return windowText("moss.ok.plugin-index.notify"); },
  get audio() { return windowText("moss.ok.plugin-index.audio"); },
  get "devices.read"() { return windowText("moss.ok.plugin-index.devices"); },
};

const PROVENANCE: Record<PluginDetail["provenance"]["by"], string> = {
  get "user-app"() { return windowText("moss.plugin-index.dynamic.byApp"); },
  get "user-terminal"() { return windowText("moss.plugin-index.dynamic.byTerminal"); },
  get bot() { return windowText("moss.plugin-index.dynamic.byBot"); },
  get migration() { return windowText("moss.plugin-index.dynamic.byMigration"); },
  get found() { return windowText("moss.plugin-index.dynamic.byFound"); },
  get bundled() { return windowText("moss.plugin-index.dynamic.byMoss"); },
  get plugin() { return windowText("moss.plugin-index.dynamic.byPlugin"); },
};

/** MOSS's own tree, whose notices are the app's: never muted (a bundled bot such as `alpha` is, like any plugin). */
const MOSS_TREE = "moss";

/** A connector's own small picture, as the engine sends it. */
const pictureOf = (png: string | undefined): { icon?: string } => (png === undefined ? {} : { icon: `data:image/png;base64,${png}` });

/** A picture's URL on the app's image-only route (`/_t/<id>/<path>`): a file of the plugin's own, never a remote one. */
export function iconUrl(id: string, path: string): string | undefined {
  if (path === "" || path.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.split("/").some((p) => p === ".." || p === "")) return undefined;
  return `/_t/${encodeURIComponent(id)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The installed list: top plugins, each with its children's names (a child isn't a row of its own); `icons` from
 *  `plugin.ui` (each plugin's own picture, by id). */
/** The registry's reason for MOSS's own plugin this build can't run yet (the protocol's `NOT_AVAILABLE_YET`; the
 *  page's test checks the two are one). */
export const NOT_AVAILABLE_YET = "not available in this build yet";
const isNotYet = (p: Pick<PluginSummary, "state" | "reason">) => p.state === "off" && p.reason === NOT_AVAILABLE_YET;

export function toInstalled(plugins: readonly PluginSummary[], lang = windowLanguage(), icons: Readonly<Record<string, string>> = {}): InstalledPlugin[] {
  const named = new Map(plugins.map((p) => [p.id, plain(p.name, lang) || p.id]));
  return plugins.filter((p) => p.parent === undefined).map((p) => {
    const url = icons[p.id] !== undefined ? iconUrl(p.id, icons[p.id]!) : undefined;
    const description = p.source === "bundled" ? knownWords(plain(p.description as never, lang)) : plain(p.description as never, lang);
    return {
    id: p.id,
    name: named.get(p.id)!,
    // A wrapper with no version of its own shows none (not "0.0.0").
    ...(p.source === "wrapped" && p.version === "0.0.0" ? {} : { version: p.version }),
    ...(description ? { description } : {}),
    // MOSS's mark for the app's tree; the picture `plugin.ui` names for a plugin it shows; else, for one off, waiting
    // for its OK or with no UI, its manifest's icon on the app's picture-only route (`/_icon/<id>`: a raster image or
    // nothing, the puzzle then). The tree's hash rides along, so a new tree is a new URL: a load that failed (and the
    // puzzle it left) or a cached picture never outlives the tree it was for.
    ...(p.id === "moss" && p.source === "bundled" ? { icon: "moss" as const }
      : url !== undefined ? { icon: { url } }
      : typeof (p as { icon?: unknown }).icon === "string" ? { icon: { url: `/_icon/${encodeURIComponent(p.id)}${p.treeHash !== undefined ? `?v=${encodeURIComponent(p.treeHash)}` : ""}`, mayFail: true as const } } : {}),
    source: SOURCES[p.source] ?? p.source,
    ...(p.source === "bundled" ? { bundled: true as const } : {}),
    state: p.state,
    ...(p.reason ? { reason: p.reason } : {}),
    enabled: p.enabled,
    dev: p.dev,
    children: p.children.map((c) => named.get(c) ?? c),
    ...(p.labels !== undefined && p.labels.length > 0 ? { labels: p.labels } : {}),
    ...(p.parts?.app !== undefined ? { appParts: { enabled: p.parts.app.enabled, has: p.parts.app.has, ...(p.parts.app.bot !== undefined ? { bot: plain(p.parts.app.bot as never, lang) || p.parts.app.bot } : {}) } } : {}),
    ...(() => {
      const parts = plugins.filter((c) => c.parent === p.id).map((c) => ({ name: named.get(c.id) ?? c.id, labels: c.labels ?? [] }));
      return parts.length > 0 ? { parts } : {};
    })(),
    ...(isNotYet(p) ? { notYet: true as const } : {}),
    ...(p.partlyRemoved === true ? { partlyRemoved: true as const } : {}),
    ...((() => {
      const parts = plugins.filter((c) => c.parent === p.id && isNotYet(c)).map((c) => named.get(c.id) ?? c.id);
      return parts.length > 0 ? { notYetParts: parts } : {};
    })()),
    };
  });
}

/** One of a plugin's settings as `plugin.settings.get` gives it. */
export interface SettingRow {
  key: string;
  type: string;
  title: unknown;
  description?: unknown;
  scope?: string;
  /** The plugin's own state: not listed. */
  hidden?: boolean;
  options?: (string | { value: string; title: unknown })[];
  min?: number;
  max?: number;
  value?: unknown;
  set?: boolean;
  asks?: boolean;
}

/** A setting as the detail shows it: a key only as saved or not; a plain one's value in words, and its control when
 *  the page can change it (not a bot's: one value per bot, set in that bot's settings). `ours`: a bundled plugin's, whose English is known. */
export function toDetailSetting(s: SettingRow, lang = windowLanguage(), ours = false): DetailSetting {
  const word = (t: string): string => (ours ? knownWords(t) : t);
  const title = word(plain(s.title as never, lang) || s.key);
  if (s.type === "secret") return { key: s.key, title, secret: true, set: s.set === true };
  const value = s.value === undefined || s.value === null ? "" : typeof s.value === "string" ? s.value : JSON.stringify(s.value);
  const control: SettingControl | undefined = s.scope === "bot" ? undefined
    : s.type === "string" ? { kind: "text", value: typeof s.value === "string" ? s.value : "" }
    : s.type === "color" ? { kind: "text", value: typeof s.value === "string" ? s.value : "", color: true }
    : s.type === "number" ? { kind: "number", value: typeof s.value === "number" ? s.value : undefined, ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}) }
    : s.type === "boolean" ? { kind: "switch", value: s.value === true }
    : s.type === "enum" ? {
      kind: "select", value: typeof s.value === "string" ? s.value : "",
      options: (s.options ?? []).map((o) => (typeof o === "string" ? { value: o, title: word(o) } : { value: o.value, title: word(plain(o.title as never, lang) || o.value) })),
    }
    : undefined;
  // An enum's value in words is its choice's title.
  const words = control?.kind === "select" ? control.options.find((o) => o.value === control.value)?.title ?? value : control?.kind === "switch" ? (control.value ? windowText("moss.plugin-index.dynamic.on") : windowText("moss.plugin-index.dynamic.off")) : value;
  return { key: s.key, title, secret: false, value: words, ...(control ? { control } : {}), ...(s.asks === true ? { asks: true } : {}) };
}

/** The keys of a plugin's commands (its manifest's `key`s) and what the core made of each (`command.list`'s `keyState`). */
export function commandKeys(d: PluginDetail, listed: readonly { name: string; pluginId: string; keyState?: { state: string; what?: string; with?: string[] } }[] | undefined): { name: string; key: string; bound: boolean; note: string }[] {
  const cmds = ((d.manifest as { contributes?: { commands?: { name?: unknown; key?: unknown }[] } }).contributes?.commands ?? []);
  const out: { name: string; key: string; bound: boolean; note: string }[] = [];
  for (const c of cmds) {
    if (typeof c.name !== "string" || typeof c.key !== "string") continue;
    const st = listed?.find((l) => l.pluginId === d.id && l.name.endsWith(`.${c.name}`))?.keyState;
    const note = st === undefined ? S.keyOff : st.state === "bound" ? S.keyBound : st.state === "app" ? S.keyApp(st.what ?? windowText("moss.plugin-index.dynamic.app")) : st.state === "clash" ? S.keyClash(st.with ?? []) : S.keyBare;
    out.push({ name: c.name, key: c.key, bound: st?.state === "bound", note });
  }
  return out;
}

/** What a plugin's tools may do, its children's as its own (MOSS's own tree aside, whose parts have pages of their own). A kept rule names its bot
 *  by its id: this window reads none of the bots' data. */
function toolGroupsOf(id: string, raw: CoreAnswers["tool.permissions"]): ToolsOfPlugins {
  const own = <T extends { pluginId: string }>(rows: readonly T[]): T[] => rows.filter((p) => p.pluginId === id || (id !== MOSS_TREE && p.pluginId.startsWith(`${id}/`))).map((p) => ({ ...p, pluginId: id }));
  const named = (bot: string): string => { const last = bot.split("/").pop() ?? bot; return last.charAt(0).toUpperCase() + last.slice(1); };
  return {
    plugins: own(raw.plugins).map((p) => ({ ...p, tools: p.tools.map((t) => ({ ...t, cardRules: t.cardRules.map((r) => ({ ...r, botName: r.bot === undefined ? "" : named(r.bot) })) })) })),
    unconnected: own(raw.unconnected ?? []),
  };
}

/** One plugin opened, from `plugin.get`, its settings, its sign-ins and its log. */
export function toDetail(
  d: PluginDetail,
  more: { childTools?: string[]; parts?: { name: string; labels: string[] }[]; settings?: SettingRow[]; auth?: { index: number; method: string; state: string; name?: string; account?: string }[]; local?: { running: boolean; models: number }; log?: string[]; muted?: boolean; grants?: GrantRow[]; tools?: CoreAnswers["tool.permissions"]; commands?: { name: string; pluginId: string; keyState?: { state: string; what?: string; with?: string[] } }[] },
  lang = windowLanguage(),
  icons: Readonly<Record<string, string>> = {},
): PluginDetailView {
  const [base] = toInstalled([{ ...d, parent: undefined } as PluginSummary], lang, icons);
  const m = d.manifest as { description?: unknown; guide?: unknown; contributes?: { mcpServers?: Record<string, { tools?: Record<string, unknown> }>; agents?: unknown[] } };
  // Its agent definitions (the manifest's `agents`: an entry with its name, or a file by its path), as its OK says.
  const agents = (m.contributes?.agents ?? []).flatMap((a) => {
    if (typeof a === "string") return [a.replace(/^.*\//, "").replace(/\.md$/, "").slice(0, 80)];
    const e = a as { id?: unknown; name?: unknown };
    const n = plain(e.name as never, lang) || (typeof e.id === "string" ? e.id : "");
    return n ? [n.slice(0, 80)] : [];
  });
  const servers = Object.entries(m.contributes?.mcpServers ?? {});
  const oks: string[] = [];
  for (const c of d.capabilities) {
    if (c.startsWith("network:")) continue;
    oks.push(c.startsWith("call:") ? windowText("moss.ok.plugin-index.commands", { plugin: c.slice(5) }) : OK_WORDS[c] ?? c);
  }
  for (const h of d.networkHosts) oks.push(windowText("moss.ok.plugin-index.reaches", { host: h }));
  if (d.provenance.wrapped?.network === "any") oks.push(windowText("moss.ok.plugin-index.anyHost"));
  for (const r of d.provenance.wrapped?.reads ?? []) oks.push(windowText("moss.ok.plugin-index.reads", { path: r }));
  const said = plain(m.description as never, lang);
  const description = base!.description ?? ((base!.bundled === true ? knownWords(said) : said) || undefined);
  return {
    ...base!,
    ...(description ? { description } : {}),
    provenance: d.provenance.wanted === undefined ? PROVENANCE[d.provenance.by] ?? "" : d.provenance.wanted.asked === true ? windowText("moss.plugin-index.dynamic.requested", { by: d.provenance.wanted.by }) : windowText("moss.plugin-index.dynamic.wanted", { by: d.provenance.wanted.by }),
    ...(d.okFrom !== undefined ? { okFrom: d.okFrom } : {}),
    oks,
    // Its own tools and its child plugins' (a child's server is a tool the bots get like any other).
    ...(more.parts !== undefined && more.parts.length > 0 ? { parts: more.parts } : {}),
    tools: [...servers.flatMap(([, s]) => Object.keys(s.tools ?? {})), ...(more.childTools ?? [])],
    servers: servers.filter(([, s]) => Object.keys(s.tools ?? {}).length === 0).map(([name]) => name),
    ...(m.guide === undefined ? {} : { guide: guideSteps(m.guide, (t) => knownWords(plain(t as never, lang))) }),
    settings: (more.settings ?? []).filter((s) => s.hidden !== true).map((s) => toDetailSetting(s, lang, base!.bundled === true)),
    signIns: (more.auth ?? []).filter((a) => a.method !== "core").map((a) => ({
      index: a.index,
      ...(a.name !== undefined ? { name: a.name } : {}),
      method: a.method as "api-key" | "oauth-pkce" | "custom",
      signedIn: a.state === "signed-in",
      state: a.state,
      ...(a.account ? { account: a.account } : {}),
    })),
    ...(more.local !== undefined ? { local: more.local } : {}),
    log: more.log ?? [],
    pinned: d.pinned,
    ...(d.place === undefined ? {} : { place: d.place }),
    updates: d.provenance.index !== undefined || d.provenance.npm !== undefined,
    agents,
    notifies: d.capabilities.includes("notify") && d.id.split("/")[0] !== MOSS_TREE,
    muted: more.muted === true,
    adult: d.adult,
    grants: more.grants ?? [],
    ...(more.tools !== undefined ? { toolGroups: toolGroupsOf(d.id, more.tools) } : {}),
    commandKeys: commandKeys(d, more.commands),
  };
}

/** "12 min ago" (the Find tab's words). */
function whenAgo(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return windowText("moss.plugin-index.dynamic.justNow");
  if (minutes < 60) return windowText("moss.plugin-index.dynamic.minutesAgo", { minutes });
  const hours = Math.round(minutes / 60);
  return hours < 24 ? windowText("moss.plugin-index.dynamic.hoursAgo", { hours }) : windowText("moss.plugin-index.dynamic.daysAgo", { days: Math.round(hours / 24) });
}

/** Whether `notify.mutes` lists a plugin as muted (a refused read means not). */
function mutedIn(mutes: { muted: string[] } | undefined, id: string): boolean {
  return mutes?.muted.includes(id) ?? false;
}

/** A call's failure in the page's words. */
const why = (err: unknown) => saidWords(err instanceof Error ? err.message.replace(/^[a-z_]+: /, "") : String(err));

/** How long an extra of the detail (its log, its mutes, its grants) may take before the detail shows without it. */
const EXTRA_MS = 6_000;

export function PluginIndexEntry({ props }: { props: PluginIndexEntryProps }) {
  const core = typedCore(useCore());
  const lang = windowLanguage();
  const openLink = useOpenLink();
  const TABS: PluginsTab[] = ["installed", "add", "updates", "find", "indexes"];
  // The tab and the open plugin are the user's place: kept across a reload of the window's document (installing,
  // turning on or updating a plugin with its own layer loads it again). Kept per route, so a link that names its own
  // tab or plugin starts there, and the same route after a reload is where the user left it.
  const place = JSON.stringify(props.params ?? {});
  const [tab, setTab] = useKept<PluginsTab>(`plugins.tab:${place}`, () => (props.params?.spot ? "find" : TABS.find((t) => t === props.params?.tab) ?? "installed"));
  const [addWay, setAddWay] = useKept<AddWay>(`plugins.add.way:${place}`, "folder");
  // A view the menus lead to, or the front page again: each reads what it shows when it is opened.
  const view = (to: PluginsTab) => {
    setTab(to);
    setStatus(undefined);
    setRevision((n) => n + 1);
  };
  const addFrom = (part: AddPart) => {
    if (part === "index") return view("find");
    setAddWay(part);
    setAddStatus(undefined);
    view("add");
  };
  const [updates, setUpdates] = useState<UpdateRow[]>([]);
  const [checking, setChecking] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<DetailStatus | undefined>(undefined);
  const [indexError, setIndexError] = useState<DetailStatus>();
  const [indexRows, setIndexRows] = useState<IndexRow[]>([]);
  const [indexStatus, setIndexStatus] = useState<DetailStatus | undefined>(undefined);
  // A folder the user chose (a token and a name, never the path) is kept like the tab: the window's document loads again when
  // a plugin with a layer of its own is installed, and the user's choice stands in the new one (the token is the plugin's
  // own, not the document's, and lasts five minutes).
  const [picked, setPicked] = useKept<{ kind: PickKind; token: string; name: string } | undefined>(`plugins.picked:${place}`, undefined);
  const [adding, setAdding] = useState(false);
  const [addStatus, setAddStatus] = useState<DetailStatus | undefined>(undefined);
  const [installed, setInstalled] = useState<InstalledPlugin[] | undefined>(undefined);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [mine, setMine] = useKept<string>(`plugins.mine:${place}`, "");
  const [keptOpen, setOpen] = useKept<string | null>(`plugins.open:${place}`, () => props.params?.id ?? null);
  const open: string | undefined = keptOpen ?? undefined;
  const [detail, setDetail] = useState<PluginDetailView | undefined>(undefined);
  /** Why the opened plugin's detail could not be read (the plugin is still there): the page says so and offers Try again. */
  const [openFailed, setOpenFailed] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<DetailStatus | undefined>(undefined);
  const [revision, setRevision] = useState(0);
  const [devFolders, setDevFolders] = useState<DevRow[] | undefined>(undefined);
  const [devPicked, setDevPicked] = useKept<{ token: string; name: string } | undefined>(`plugins.devPicked:${place}`, undefined);
  const [adultConfirmed, setAdultConfirmed] = useState<boolean | undefined>(undefined);

  // The connectors MOSS knows by itself, each with the plugin it is added as; and those connected here, whose sign-in the page offers once their
  // maker asks for it. A list this core doesn't have is no list, never an error.
  const [known, setKnown] = useState<CoreAnswers["plugin.connector.list"]["connectors"]>([]);
  const [parts, setParts] = useState<NonNullable<CoreAnswers["plugin.connector.list"]["parts"]>>([]);
  const [connected, setConnected] = useKept<string[]>("plugins.connected", () => []);
  const [connecting, setConnecting] = useState<Record<string, "asking" | "sent">>({});
  const [connectFailed, setConnectFailed] = useState<Record<string, string>>({});
  /** The OK card of each "Connect" pressed here: what its yes couldn't do is said at that connector. */
  const pressedCards = useRef(new Map<string, string>());
  const [signIns, setSignIns] = useState<Record<string, { index: number; state: string }>>({});

  // What is installed: `plugin.list` alone, never a call per plugin.
  useEffect(() => {
    if (!core) return;
    let live = true;
    void Promise.all([core.call("plugin.list", {}), core.call("plugin.ui", {}).catch(() => ({ plugins: [] })), core.call("plugin.connector.list", {}).catch((): CoreAnswers["plugin.connector.list"] => ({ connectors: [] }))]).then(
      ([r, ui, connectors]) => {
        if (!live) return;
        setKnown(connectors.connectors);
        setParts(connectors.parts ?? []);
        setConnecting((all) => Object.fromEntries(Object.entries(all).filter(([, step]) => step === "asking")));
        const next: Record<string, string> = {};
        for (const v of ui.plugins) if (typeof (v as { icon?: unknown }).icon === "string") next[v.pluginId] = (v as { icon: string }).icon;
        setIcons(next);
        setInstalled(toInstalled(r.plugins, lang, next));
        setAdultConfirmed(r.adultConfirmed === true);
      },
      () => live && setInstalled([]),
    );
    return () => {
      live = false;
    };
  }, [core, revision, lang]);

  // The sign-ins of those connected here, and of no other.
  useEffect(() => {
    if (!core || tab !== "installed" || connected.length === 0) return;
    let live = true;
    void Promise.all(connected.map((of) => core.call("plugin.auth.list", { id: of }).then((r) => {
      const a = r.auth.find((x) => x.method === "oauth-pkce");
      return a === undefined ? [] : [[of, { index: a.index, state: a.state }] as const];
    }, () => []))).then((all) => { if (live) setSignIns(Object.fromEntries(all.flat())); });
    return () => { live = false; };
  }, [core, tab, connected, revision]);

  // The one opened: its record, settings, sign-ins and log (each may be refused: what's there is shown).
  useEffect(() => {
    if (!core || open === undefined) {
      setOpenFailed(undefined);
      return setDetail(undefined);
    }
    let live = true;
    // An extra the detail shows (its log, its mutes) that does not answer in a few seconds is left out, so one slow call
    // never keeps the whole detail from showing.
    const quiet = <T,>(p: Promise<T>) => Promise.race([p.catch(() => undefined), new Promise<undefined>((done) => setTimeout(() => done(undefined), EXTRA_MS))]);
    void Promise.all([
      core.call("plugin.get", { id: open }).then(async (d) => {
        // Its children's tools too: each child is a plugin of its own, with its own servers.
        const kids = await Promise.all(d.plugin.children.map((c) => quiet(core.call("plugin.get", { id: c }))));
        const childTools = kids.flatMap((k) => Object.values((k?.plugin.manifest as { contributes?: { mcpServers?: Record<string, { tools?: Record<string, unknown> }> } } | undefined)?.contributes?.mcpServers ?? {}).flatMap((s) => Object.keys(s.tools ?? {})));
        const parts = d.plugin.children.flatMap((c, i) => (kids[i] === undefined ? [] : [{ name: plain(kids[i]!.plugin.name as never, lang) || c, labels: kids[i]!.plugin.labels ?? [] }]));
        return { d, childTools, parts };
      }),
      quiet(core.call("plugin.settings.get", { id: open })),
      quiet(core.call("plugin.auth.list", { id: open })),
      quiet(core.call("plugin.logs", { id: open, lines: 200 })),
      quiet(core.call("notify.mutes", {})),
      quiet(core.call("plugin.grant.list", { pluginId: open })),
      quiet(core.call("command.list", {})),
      quiet(core.call("tool.permissions", {})),
    ]).then(
      ([{ d, childTools, parts }, settings, auth, logs, mutes, grants, cmds, tools]) => { if (!live) return; setOpenFailed(undefined); setDetail(toDetail(d.plugin, { childTools, parts, ...(settings ? { settings: settings.settings } : {}), ...(auth ? { auth: auth.auth, ...(auth.local !== undefined ? { local: auth.local } : {}) } : {}), ...(logs ? { log: logs.lines } : {}), muted: mutedIn(mutes, open), ...(grants ? { grants: grants.grants.map((g) => ({ token: g.token, path: g.path, kind: g.kind, access: g.access })) } : {}), ...(cmds ? { commands: cmds.commands } : {}), ...(tools ? { tools } : {}) }, lang, icons)); },
      (err: unknown) => {
        if (!live) return;
        // The plugin went (removed meanwhile): back to the list. Any other failure (a call refused while the window's
        // document was being replaced, a slow core) keeps what the user pressed: the page says so and offers Try again.
        void core.call("plugin.list", {}).then(
          (r) => { if (live) { if (r.plugins.some((p) => p.id === open)) setOpenFailed(why(err)); else { setOpen(null); setStatus((s) => s?.tone === "info" ? undefined : s); } } },
          () => live && setOpenFailed(why(err)),
        );
      },
    );
    return () => {
      live = false;
    };
  }, [core, open, revision, lang]);

  // A browser sign-in: the app opens its page in the person's own browser on this press (or says why not), and the engine finishes it there.
  const signIn = (of: string, index: number) => core!.call("plugin.auth.signIn", { id: of, index });
  // What was added here and asks for a sign-in once its card had the yes: offered on this tab at once.
  const [added, setAdded] = useState<string[]>([]);
  const [addedSignIns, setAddedSignIns] = useState<AddedSignIn[]>([]);
  useEffect(() => {
    if (!core || tab !== "add" || added.length === 0) return;
    let live = true;
    void Promise.all(added.map((of) => core.call("plugin.auth.list", { id: of }).then(
      (r) => r.auth.filter((a) => a.method === "oauth-pkce").map((a): AddedSignIn => ({ id: of, index: a.index, name: of, state: a.state })),
      () => [] as AddedSignIn[],
    ))).then((all) => { if (live) setAddedSignIns(all.flat()); });
    return () => { live = false; };
  }, [core, tab, added, revision]);

  // The development folders, read when the Add tab shows and again after each change.
  useEffect(() => {
    if (!core || tab !== "add") return;
    let live = true;
    core.call("plugin.dev.list", {}).then((r) => live && setDevFolders(r.folders.map((f) => ({ path: f.path, addedAt: f.addedAt, expiresAt: f.expiresAt, ...(f.pluginId ? { pluginId: f.pluginId } : {}), ...(f.lastReloadAt ? { lastReloadAt: f.lastReloadAt } : {}) }))), () => live && setDevFolders([]));
    return () => { live = false; };
  }, [core, tab, revision]);

  // A change: done (the page reads again), or asked on a sealed card (the page says so; it reads again when answered).
  const act = useCallback((run: () => Promise<unknown>, asked?: string) => {
    setStatus(undefined);
    run().then(
      (r) => {
        const pending = typeof r === "object" && r !== null && (r as { applied?: unknown }).applied === false;
        if (pending && asked) setStatus({ tone: "info", text: asked });
        setRevision((n) => n + 1);
      },
      // Refused: why, and the page reads again, so a control shows what the core holds (a setting's edit goes back).
      (err: unknown) => {
        setStatus({ tone: "danger", text: S.failed(why(err)) });
        setRevision((n) => n + 1);
      },
    );
  }, []);
  useEffect(() => {
    if (!core) return;
    // A plugin appeared, changed or went (the registry's events, `plugins.watch`: ids and states only), or a setting beside them
    // changed elsewhere (an index, a pin, a picked folder MOSS was asked about in a chat): read again.
    const again = () => setRevision((n) => n + 1);
    const offs = ["plugin_changed", "plugin_found", "tool_settings_changed", "moss.settings.invalidate"].map((e) => core.on(e, again));
    // The engine has answered the card. Do not leave the old detail and its unanswered prompt
    // on screen while the next listing and the removed plugin's detail race one another.
    offs.push(core.on("plugin_removed", (e) => {
      if (typeof e.id === "string") {
        setInstalled((rows) => rows?.filter((p) => p.id !== e.id));
        if (e.id === open) {
          setOpen(null);
          setStatus((s) => s?.tone === "info" ? undefined : s);
        }
      }
      again();
    }));
    // A yes that couldn't do what its card asked: why, where that card's result shows (its tab's status line).
    offs.push(core.on("plugin_card_note", (e) => {
      const note = typeof e.note === "string" ? e.note : undefined;
      if (note === undefined) return;
      const shown: DetailStatus = { tone: "danger", text: note };
      const change = String(e.change ?? "");
      const connector = pressedCards.current.get(String(e.card ?? ""));
      if (connector !== undefined) setConnectFailed((all) => ({ ...all, [connector]: S.failed(note) }));
      else if (change === "plugin-update") setUpdateStatus(shown);
      else if (change === "plugin-index-remove") setIndexStatus(shown);
      else if (change === "dev-folder") {
        setAddStatus(shown);
        setStatus(shown);
      } else setStatus(shown);
      again();
    }));
    return () => {
      for (const off of offs) off();
    };
  }, [core, open, setOpen]);

  const looking = props.params?.spot ? { spot: props.params.spot, ...(props.params.key ? { key: props.params.key } : {}) } : undefined;
  const [query, setQuery] = useKept<string>(`plugins.query:${place}`, props.params?.key ?? "");
  const [asked, setAsked] = useKept<string>(`plugins.asked:${place}`, props.params?.key ?? "");
  const [searching, setSearching] = useState(true);
  const [indexes, setIndexes] = useState<IndexView[]>([]);
  const [results, setResults] = useState<IndexResult[]>([]);
  const [searchFailed, setSearchFailed] = useState<string | undefined>(undefined);
  // A press on Search asks again, with the same words too.
  const [presses, setPresses] = useState(0);
  const [installs, setInstalls] = useState<Record<string, InstallState>>({});

  useEffect(() => {
    // The indexes are searched when the Find tab is open, not before.
    if (!core || tab !== "find") return;
    let live = true;
    setSearching(true);
    setSearchFailed(undefined);
    search(core, asked).then(
      (r) => {
        if (!live) return;
        setIndexes(r.indexes);
        setResults(r.results);
        setSearching(false);
      },
      (err: unknown) => {
        if (!live) return;
        // What an earlier search found is no answer to this one.
        setResults([]);
        setSearchFailed(why(err));
        setSearching(false);
      },
    );
    return () => {
      live = false;
    };
  }, [core, asked, tab, lang, presses]);

  const install = (r: IndexResult) => {
    if (!core) return;
    setInstalls((s) => ({ ...s, [r.id]: "asking" }));
    core.call("plugin.install", { source: { from: "index", id: r.id, index: r.index } }).then(
      (done) => setInstalls((s) => ({ ...s, [r.id]: done.state === "found" ? "waiting" : "installed" })),
      () => setInstalls((s) => ({ ...s, [r.id]: "failed" })),
    );
  };

  const failedAt = (id: string) => (connectFailed[id] !== undefined ? { failed: connectFailed[id]! } : {});
  // The person's own apps on a Mac: calendar, mail and messages stand first, the rest after the makers' services.
  const own = parts.map((p): PopularPlugin => ({ id: p.id, name: p.name, about: knownWords(p.about), site: p.setUp === true ? S.popularSetUp : S.popularPart, limit: knownWords(p.asks), plugin: p.plugin, ...pictureOf(p.picture), ...(connecting[p.id] !== undefined ? { step: "asking" } : p.on ? { step: "added" } : p.setUp === true ? { step: "set-up" } : {}), ...failedAt(p.id) }));
  const services = known.map((c): PopularPlugin => {
    const plugin = c.plugin;
    const row = plugin === undefined ? undefined : installed?.find((p) => p.id === plugin);
    const at = row?.state;
    const sign = plugin === undefined ? undefined : signIns[plugin]?.state;
    const step = connecting[c.id] !== undefined ? "asking" : plugin === undefined ? undefined : at === "found" ? "ok"
      : sign === undefined || sign === "signed-in" || at !== "running" ? "added" : sign === "refreshing" ? "signing-in" : "sign-in";
    return {
      id: c.id, name: c.name, about: knownWords(c.about), site: `${S.popularKind}\u2002·\u2002${new URL(c.address).host}`,
      ...(c.limit !== undefined ? { limit: knownWords(c.limit) } : {}), ...(plugin !== undefined ? { plugin } : {}), ...(typeof row?.icon === "object" ? { icon: row.icon.url } : pictureOf(c.picture)), ...(step !== undefined ? { step } : {}),
      ...failedAt(c.id),
    };
  });
  const popular = [...own.slice(0, 3), ...services, ...own.slice(3)];
  /** A press on one: what went wrong the last time goes, and what goes wrong now stands there. */
  const onKnown = (id: string, run: () => Promise<unknown>, after?: () => void) => {
    const say = (text?: string) => setConnectFailed(({ [id]: _, ...others }) => (text === undefined ? others : { ...others, [id]: S.failed(text) }));
    say();
    run().then(undefined, (err: unknown) => { after?.(); say(why(err)); }).then(() => setRevision((n) => n + 1));
  };
  const connect = (id: string) => {
    const c = known.find((x) => x.id === id), part = parts.find((x) => x.id === id);
    if (!core || (c === undefined && part === undefined)) return;
    const step = (to?: "asking" | "sent") => setConnecting(({ [id]: _, ...others }) => (to === undefined ? others : { ...others, [id]: to }));
    step("asking");
    if (part !== undefined) return onKnown(id, () => core.call("plugin.install", { source: { from: "part", id: part.plugin } }).then((r) => { if (r.card !== undefined) pressedCards.current.set(r.card, id); step("sent"); }), step);
    if (c === undefined) return;
    onKnown(id, () => core.call("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: c.address }, ...(c.access === "sign-in" ? { connect: true } : {}) }).then((r) => {
      if (r.card !== undefined) pressedCards.current.set(r.card, id);
      setConnected((all) => [...all.filter((x) => x !== r.id), r.id]);
      step("sent");
    }), step);
  };
  const signInTo = (id: string) => {
    const plugin = known.find((x) => x.id === id)?.plugin;
    const at = plugin === undefined ? undefined : signIns[plugin];
    if (core && at !== undefined) onKnown(id, () => core.call("plugin.auth.signIn", { id: plugin, index: at.index }));
  };

  // The Updates tab: what is newer (a read), each with why; Apply one at a time; Hold back (a pin).
  const check = useCallback(() => {
    if (!core) return;
    setChecking(true);
    void Promise.all([core.call("plugin.update", { list: true }), core.call("plugin.list", {})]).then(
      ([r, list]) => {
        setChecking(false);
        const name = new Map(list.plugins.map((p) => [p.id, plain(p.name, windowLanguage()) || p.id]));
        setUpdates((r.offered ?? []).map((u) => ({ id: u.id, name: name.get(u.id) ?? u.id, from: u.from, to: u.to, why: u.why, pinned: /pinned|held back/i.test(u.why) })));
      },
      (err: unknown) => {
        setChecking(false);
        setUpdateStatus({ tone: "danger", text: S.failed(why(err)) });
      },
    );
  }, [core]);
  useEffect(() => {
    if (tab === "updates") check();
  }, [tab, check, revision]);
  const apply = (id: string) => {
    if (!core) return;
    setUpdateStatus(undefined);
    const name = updates.find((u) => u.id === id)?.name ?? id;
    core.call("plugin.update", { id }).then(
      (r) => {
        const done = r.updated.find((u) => u.id === id);
        const offered = r.offered?.find((u) => u.id === id);
        const failed = r.failed?.find((u) => u.id === id);
        if (failed) setUpdateStatus({ tone: "danger", text: S.failed(failed.why) });
        else if (offered) setUpdateStatus({ tone: "info", text: /waiting for your yes/.test(offered.why) ? S.updateWaiting : offered.why });
        else if (done) setUpdateStatus({ tone: "info", text: S.updateApplied(name, done.to) });
        setRevision((n) => n + 1);
      },
      (err: unknown) => setUpdateStatus({ tone: "danger", text: S.failed(why(err)) }),
    );
  };
  const pin = (id: string, pinned: boolean) => {
    if (!core) return;
    setUpdateStatus(undefined);
    core.call("plugin.pin", { id, pinned }).then(() => setRevision((n) => n + 1), (err: unknown) => setUpdateStatus({ tone: "danger", text: S.failed(why(err)) }));
  };

  // The Indexes tab: each index with its health; add by address (no card: each install asks), remove (a card when plugins came from it).
  useEffect(() => {
    if (!core || tab !== "indexes") return;
    let live = true;
    setIndexError(undefined);
    core.call("plugin.index.list", {}).then((r) => live && setIndexRows(r.indexes.map((i) => ({
      url: i.url,
      ...(i.name ? { name: i.name } : {}), ...(i.lastCheckedAt ? { lastCheckedAt: i.lastCheckedAt } : {}), ...(i.error ? { error: i.error } : {}),
    }))), (e: unknown) => { if (live) setIndexError({ tone: "danger", text: S.failed(why(e)) }); });
    return () => {
      live = false;
    };
  }, [core, tab, revision]);
  const now = props.now ?? Date.now();
  const health = (i: IndexRow) => {
    return i.error ? S.health.failed(i.error) : i.lastCheckedAt ? S.checked(whenAgo(i.lastCheckedAt, now)) : S.health.never;
  };
  const indexChange = (run: () => Promise<unknown>) => {
    setIndexStatus(undefined);
    run().then(
      (r) => {
        setIndexStatus({ tone: "info", text: typeof r === "object" && r !== null && (r as { applied?: unknown }).applied === false ? S.indexAsked : S.indexDone });
        setRevision((n) => n + 1);
      },
      (err: unknown) => setIndexStatus({ tone: "danger", text: S.failed(why(err)) }),
    );
  };

  // The Add tab: main's picker gives a token (never a path), which the install hands back once.
  const pick = (kind: PickKind, what: "folder" | "file") => {
    if (!core) return;
    setAddStatus(undefined);
    core.call("ui.pick", { kind: what, use: "plugin.install", ...(kind === "agent-file" ? { filters: [{ name: "Agent", extensions: ["md"] }] } : {}) }).then(
      (r) => {
        if ("cancelled" in r) {
          setPicked(undefined);
          setAddStatus({ tone: "info", text: S.pickCancelled });
        } else setPicked({ kind, token: r.token, name: r.name });
      },
      (err: unknown) => setAddStatus({ tone: "danger", text: S.failed(why(err)) }),
    );
  };
  const add = (source: AddSource) => {
    if (!core) return;
    setAdding(true);
    setAddStatus(undefined);
    const src = source.from === "picked"
      ? (source.kind === "folder" ? { from: "folder" as const, path: source.token } : { from: "wrap" as const, kind: source.kind, value: source.token })
      : source;
    core.call("plugin.install", { source: src }).then(
      (r) => {
        setAdding(false);
        setPicked(undefined);
        const waiting = [r, ...(r.more ?? [])].filter((x) => x.state === "found").length;
        setAddStatus({ tone: "info", text: waiting > 0 ? S.addAsked(waiting) : S.addInstalled });
        setAdded([r, ...(r.more ?? [])].map((x) => x.id));
        setRevision((n) => n + 1);
      },
      (err: unknown) => {
        setAdding(false);
        // A token is spent by its one use: a failed install asks for the folder again.
        if (source.from === "picked") setPicked(undefined);
        setAddStatus({ tone: "danger", text: S.failed(why(err)) });
      },
    );
  };

  const devPick = () => {
    if (!core) return;
    setAddStatus(undefined);
    core.call("ui.pick", { kind: "folder", use: "plugin.dev.add" }).then(
      (r) => {
        if ("cancelled" in r) {
          setDevPicked(undefined);
          setAddStatus({ tone: "info", text: S.pickCancelled });
        } else setDevPicked({ token: r.token, name: r.name });
      },
      (err: unknown) => setAddStatus({ tone: "danger", text: S.failed(why(err)) }),
    );
  };
  const devChange = (run: () => Promise<unknown>, asked: string, done?: string) => {
    setAddStatus(undefined);
    run().then(
      (r) => {
        const pending = typeof r === "object" && r !== null && (r as { applied?: unknown }).applied === false;
        setAddStatus({ tone: "info", text: pending ? asked : (done ?? "") });
        setRevision((n) => n + 1);
      },
      (err: unknown) => {
        setAddStatus({ tone: "danger", text: S.failed(why(err)) });
        setRevision((n) => n + 1);
      },
    );
  };
  const devAdd = (token: string) => {
    if (!core) return;
    setDevPicked(undefined);
    devChange(() => core.call("plugin.dev.add", { path: token }), S.devAsked, S.devAdded);
  };

  const find = (
    <PluginIndex
      bare
      query={query}
      onQuery={setQuery}
      onSearch={(q) => { setAsked(q); setPresses((n) => n + 1); }}
      results={results}
      searching={searching}
      {...(searchFailed !== undefined ? { failed: searchFailed } : {})}
      indexes={indexes.map((i) => ({ url: i.url, ...(i.name ? { name: i.name } : {}), ...(i.lastCheckedAt ? { lastCheckedAt: i.lastCheckedAt } : {}) }))}
      {...(looking ? { looking } : {})}
      installs={installs}
      onInstall={install}
      onOpenInstalled={() => view("installed")}
      now={props.now ?? Date.now()}
    />
  );

  const id = open;
  return (
    <Page
      className="cl-plugin-index"
      {...(id !== undefined && core ? {} : {
        title: tab === "add" ? S.addFrom[addWay] : S.tabs[tab],
        ...(tab === "installed" ? {
          actions: (
            <WithMenu label={S.moreViews} sections={[{ items: (["updates", "find", "indexes"] as const).map((t) => ({ id: t, label: S.tabs[t], action: true, onPick: () => view(t) })) }]}>
              {(opener) => <PageIconButton {...opener} label={S.moreViews} icon={<IconMore />} />}
            </WithMenu>
          ),
        } : {
          mark: <PageIconButton label={S.back} icon={<IconBack />} onClick={() => view("installed")} />,
          // The other ways stay a press away.
          ...(tab === "add" ? { actions: <AddMenu onAdd={addFrom} /> } : {}),
        }),
      })}
    >
      {id !== undefined && detail === undefined && core ? (
        // The plugin the user pressed Open on: the page shows that the press took (it is opening, or why it could not),
        // never the list as if nothing was pressed.
        <div className="cl-plugin-index__opening" role="status" aria-live="polite">
          <button type="button" className="cl-plugin-index__back" onClick={() => { setOpen(null); setStatus(undefined); }}><IconBack />{S.back}</button>
          <p className="cl-plugin-index__opening-text">{openFailed === undefined ? S.opening : S.openFailed(openFailed)}</p>
          {openFailed !== undefined ? <button type="button" className="cl-plugin-index__retry" onClick={() => { setOpenFailed(undefined); setRevision((n) => n + 1); }}>{S.tryAgain}</button> : null}
        </div>
      ) : id !== undefined && detail !== undefined && core ? (
        <Detail
          // Its picture may come after its record (plugin.ui answers on its own).
          plugin={{
            ...(detail.icon === undefined && icons[detail.id] !== undefined && iconUrl(detail.id, icons[detail.id]!) !== undefined ? { ...detail, icon: { url: iconUrl(detail.id, icons[detail.id]!)! } } : detail),
            // Its parts this build can't run yet, as the list read them.
            ...(installed?.find((i) => i.id === detail.id)?.notYetParts !== undefined ? { notYetParts: installed.find((i) => i.id === detail.id)!.notYetParts! } : {}),
          }}
          onBack={() => {
            setOpen(null);
            setStatus(undefined);
          }}
          onSwitch={(on) => act(() => core.call("plugin.setEnabled", { id, enabled: on }))}
          onAppParts={(on) => act(() => core.call("plugin.setEnabled", { id, enabled: on, part: "app" }))}
          onRestart={() => act(() => core.call("plugin.restart", { id }))}
          onRemove={() => act(async () => {
            const r = await core.call("plugin.remove", { id });
            if ((r as { applied?: unknown }).applied !== false) setOpen(null);
            return r;
          }, S.removeAsked)}
          onRemoveWithData={() => act(async () => {
            const r = await core.call("plugin.remove", { id, deleteData: true });
            if ((r as { applied?: unknown }).applied !== false) setOpen(null);
            return r;
          }, S.removeAsked)}
          onOpenLink={(url) => void openLink(url)}
          onKey={(target) => act(() => core.call("ui.secret", { id, ...target } as never))}
          onSignIn={(index) => act(() => signIn(id, index))}
          onSignOut={(index) => act(() => core.call("plugin.auth.signOut", { id, index }), S.signOutAsked)}
          onPin={(pinned) => act(() => core.call("plugin.pin", { id, pinned }))}
          onPlace={(place) => act(() => core.call("plugin.setPlace", { id, place }))}
          onMute={(muted) => act(() => core.call("notify.setMuted", { pluginId: id, muted }))}
          onSetting={(key, value, asks) => act(() => core.call("plugin.settings.set", { id, key, value }), asks ? S.settingAsked : undefined)}
          {...(adultConfirmed !== undefined ? { adultConfirmed } : {})}
          onConfirmAdult={() => act(() => core.call("plugin.confirmAdult", {}))}
          onSetTools={(server, tools, permission) => act(() => core.call("tool.setPermission", { server, ...(tools.length === 1 ? { tool: tools[0]! } : { tools: [...tools] }), permission }))}
          onTakeBackRule={(server, tool, bot) => act(() => core.call("tool.takeBackRule", { server, tool, ...(bot === undefined ? {} : { bot }) }))}
          onGrantRemove={(token) => act(() => core.call("plugin.grant.remove", { pluginId: id, token }))}
          {...(status ? { status } : {})}
        />
      ) : (
        <div className="cl-plugin-index__view" data-plugins-view={tab === "add" && addWay !== "folder" ? `add:${addWay}` : tab}>
          {tab === "installed" ? (
            <Installed
              plugins={installed ?? []}
              {...(installed === undefined ? { loading: true } : {})}
              query={mine}
              onQuery={setMine}
              onOpen={(p) => { setStatus(undefined); setOpen(p); }}
              onSwitch={(pid, on) => act(() => core!.call("plugin.setEnabled", { id: pid, enabled: on }))}
              onAppParts={(pid, on) => act(() => core!.call("plugin.setEnabled", { id: pid, enabled: on, part: "app" }))}
              onRemove={(pid) => act(() => core!.call("plugin.remove", { id: pid }), S.removeAsked)}
              onAdd={addFrom}
              popular={popular}
              onConnect={connect}
              onSignIn={signInTo}
              {...(status ? { status } : {})}
            />
          ) : tab === "updates" ? (
            <Updates updates={updates} checking={checking} onCheck={() => { setUpdateStatus(undefined); check(); }} onApply={apply} onPin={pin} {...(updateStatus ? { status: updateStatus } : {})} />
          ) : tab === "indexes" ? (
            <Indexes indexes={indexRows} health={health} onAdd={(url) => indexChange(() => core!.call("plugin.index.add", { url }))} onRemove={(url) => indexChange(() => core!.call("plugin.index.remove", { url }))} {...(indexError || indexStatus ? { status: (indexError ?? indexStatus)! } : {})} />
          ) : tab === "add" ? (
            <Add way={addWay} signIns={addedSignIns.map((s) => ({ ...s, name: installed?.find((i) => i.id === s.id)?.name ?? s.name }))} onSignIn={(s) => void signIn(s.id, s.index).then(() => setRevision((n) => n + 1), (err: unknown) => setAddStatus({ tone: "danger", text: S.failed(why(err)) }))} {...(picked ? { picked } : {})} onPick={pick} onInstall={add} busy={adding} {...(addStatus ? { status: addStatus } : {})} {...(devFolders ? { devFolders } : {})} {...(devPicked ? { devPicked } : {})} onDevPick={devPick} onDevAdd={devAdd} onDevRemove={(path) => devChange(() => core!.call("plugin.dev.remove", { path }), "", "")} onDevRenew={(path) => devChange(() => core!.call("plugin.dev.renew", { path }), S.devRenewAsked)} now={props.now ?? Date.now()} />
          ) : (
            find
          )}
        </div>
      )}
    </Page>
  );
}
