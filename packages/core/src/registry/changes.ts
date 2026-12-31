// When the app asks again (spec §5.6): what a folder change since the tree last OK'd does. The registry keeps, with
// each OK, the tree's files and a fingerprint of what it runs and reaches (`OkSnapshot`); a change then
// * asks again (`asks-again`) when it hits a trigger (data turned into web or code; more capabilities, network
//   hosts, helper permissions, hook events, add-ons, `stdio` commands that fetch code, code children; adult content),
//   or changes what runs: any file that isn't data, a `stdio` server's `command`, `args` or `env`, a hook's or agent
//   backend's `command` or `args`, the `host`, `client` or `helper` fields, a field whose format is `program` or
//   `code`, a setting's `default`, or a download (`downloads`) added or changed in any field;
// * waits alone (`card-styling`) when it changes only how the tree styles approval cards (§5.5);
// * applies at once (`applies`) otherwise: themes, layouts, CSS, Markdown, assets.
import { posix } from "node:path";
import { MANIFEST_FILE, pluginParts, type Manifest, type ManifestReport, type TreeEntry, type TreeReport } from "@waifucave/moss-plugin-sdk";
import { canonicalJson } from "@waifucave/moss-protocol";

/** What a change since the OK does (the fake's `FakePluginInput.change`). */
export type ChangeKind = "asks-again" | "applies" | "card-styling";

/** One plugin of the tree, as the OK saw it. */
export interface PluginFingerprint {
  class: "data" | "web" | "code";
  capabilities: string[];
  networkHosts: string[];
  helperPermissions: string[];
  /** Its folders that hold a runtime running code the bot writes (`botCode`): adding one asks again, like a helper
   *  permission. Absent in older snapshots: read as none. */
  botCode?: string[];
  hookEvents: string[];
  fetchesCode: string[];
  addons: boolean;
  adult: boolean;
  /** What runs, as canonical JSON: changed at all is a code change. */
  runs: string;
  /** The settings' defaults, as canonical JSON. */
  defaults: string;
  /** Where its keys and calls go, as canonical JSON: model endpoints, http servers' `url` and `headers`, web UI URLs. */
  reaches: string;
  /** Some host comes from its settings. */
  dynamicHosts: boolean;
  /** How it is named to the user, as canonical JSON: its display name and its author (the publisher). An update that
   *  changes either asks again (the controller's ruling), so it can't rename itself to look like another plugin.
   *  Absent in snapshots kept before it: read as changed. */
  label?: string;
  /** Its agent backends, each with what it starts (id, protocol, command, args, handler), as canonical JSON: adding or
   *  changing one asks again on an update. Absent in older snapshots: read as changed. */
  agentBackends?: string;
  /** Its agent definitions (`agents`), each with what steers the agent (its id, name, backend, model, effort and its
   *  instructions file's hash), as canonical JSON: words an agent follows with the bot's reach, so adding or changing
   *  one asks again, on an edit and on an update. Absent in older snapshots: read as none. */
  agentDefinitions?: string;
  /** For a plugin with a bot (§5.5, the owner's rule of November 14): its parts inside the bot and beside it, by keys
   *  that stay when its lists are reordered (`pluginParts`). A part that moves from inside to beside reaches more (every
   *  bot, every tab), so it asks again. Absent in snapshots kept before it: not compared. */
  parts?: { inside: string[]; beside: string[] };
  /** The `fills` lines of the points it declares (each with its title), as canonical JSON: its fillers' OK cards show
   *  them, so changing one is the declarer's own trigger (`updateAddsTrigger`), before its fillers are asked again.
   *  Absent in older snapshots: read as none. */
  fillsDecl?: string;
}

/** The tree as its OK saw it, kept beside the OK (`plugins-state/oks/<id>.json`). */
export interface OkSnapshot {
  okHash: string;
  files: TreeEntry[];
  /** By plugin: `""` for the top-level plugin, the child's folder for a child. */
  plugins: Record<string, PluginFingerprint>;
  /** The files that style approval cards, and whether the tree places sealed frames. */
  cards: string;
  /** The `shell` blocks of the tree's themes (`TreeReport.windowSkin`): a change to one asks again, like a card-styling
   *  change but not held, since a skin has no held layer. Absent in an older snapshot. */
  skin?: string;
  /** The tree's paths that a field of what runs names (a `stdio` server's script, a hook's file, an entry): code
   *  whatever their extension (#197's review). A folder counts with everything under it. */
  codePaths: string[];
  /** The OK card's lines that come from the tree itself (not from where it came from, or this computer), as they read
   *  at the OK: an update that adds or alters one asks again (the controller's principle: every line the card shows is
   *  covered). Absent in older snapshots: read as changed. */
  okLines?: string[];
  /** The OK card's `fills` lines (`fillsOkLines`): what the points it fills give it, in their declarers' words, as they
   *  read at the OK. A line it didn't show then asks again, whatever changed: an edit that adds an entry to such a point,
   *  an update, or the declarer's change of its words (the fillers are read again, `PluginFolders.#fillsMoved`).
   *  Absent in older snapshots: none were shown. */
  fills?: string[];
}

/** The fields of a plugin point whose format is `program` or `code`, from its declaration (the catalog's for a
 *  well-known name, else its declarer's); undefined for a point with no declaration, whose entries count as code
 *  whole (#197's review). */
export type CodeFieldsOf = (point: string) => readonly string[] | undefined;

/** The code fields of a point's declaration: each top-level field whose schema holds a `program` or `code` format,
 *  at any depth. Undefined for no declaration (its entries count as code whole). */
export function codeFieldsFrom(decl: { fields?: unknown } | undefined): readonly string[] | undefined {
  if (decl === undefined) return undefined;
  const props = (decl.fields as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  const holdsCode = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(holdsCode);
    if (v === null || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    return o.format === "program" || o.format === "code" || Object.values(o).some(holdsCode);
  };
  return Object.entries(props).filter(([, v]) => holdsCode(v)).map(([k]) => k);
}

/** Extensions of files that are data wherever they are (§5.6 "other data edits"); anything else is code. */
const DATA_EXTENSIONS = new Set([
  "json", "jsonc", "md", "markdown", "txt", "css", "csv", "yaml", "yml", "toml",
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "bmp", "heic",
  "woff", "woff2", "ttf", "otf",
  "vrm", "glb", "gltf", "bin", "moc3", "motion3", "exp3", "physics3", "pose3", "cdi3", "model3",
  "mp3", "wav", "ogg", "m4a", "flac", "opus", "mp4", "webm", "mov",
]);

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.indexOf(".", 1);
  return dot < 0 ? "" : name.slice(name.lastIndexOf(".") + 1).toLowerCase();
}

/** A tree path as a disk could read it, for matching what a run field names against the tree's files (#197's check 4):
 *  each name in Unicode NFC, without the trailing dots and spaces Windows drops or a `:stream`, case folded. */
export function treeKey(path: string): string {
  return path.normalize("NFC").split("/").map((seg) => seg.replace(/:.*$/, "").replace(/[. ]+$/, "").toLowerCase()).join("/");
}

/** A name that may be another file's on Windows: an 8.3 short name (`SERVER~1.TXT`) or a stream (`a.txt:x`). */
function aliasName(path: string): boolean {
  return path.split("/").some((seg) => /~\d/.test(seg) || seg.includes(":") || /[. ]$/.test(seg));
}

/** File names that steer how code is resolved, loaded or run (#234's review, F2), compared folded: the runtime reads
 *  them by name. */
const LOADER_CONFIG = [
  /^package\.json$/, /^tsconfig(\..+)?\.json$/, /^jsconfig(\..+)?\.json$/, /^bunfig\.toml$/, /^\.npmrc$/, /^\.env(\..*)?$/,
  /^deno\.jsonc?$/, /^import_map\.json$/, /^\.yarnrc(\.yml)?$/, /^\.pnpmfile\.cjs$/, /^\.babelrc(\.json)?$/, /^\.swcrc$/,
];

/** Whether a tree path names a file that steers how code loads, whatever folder it sits in. */
export function isLoaderConfig(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return LOADER_CONFIG.some((re) => re.test(name));
}

/** Whether a file is data: by its extension, and never with its executable bit set. Live2D's `*.motion3.json` and
 *  the like end in `json`, so they count by their last extension. */
export function isDataFile(entry: Pick<TreeEntry, "path" | "executable">): boolean {
  return !entry.executable && DATA_EXTENSIONS.has(extensionOf(entry.path));
}

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();

/** What a manifest runs (§5.6): every field whose change is a code change. */
function runsOf(m: Manifest | undefined, codeFieldsOf: CodeFieldsOf): string {
  if (!m) return "";
  const c = m.contributes ?? {};
  const mcp = Object.entries(c.mcpServers ?? {})
    .filter(([, s]) => s.type === "stdio")
    // (Only a server that writes folders of the person's carries the key, so every other plugin's snapshot reads as before.)
    .map(([name, s]) => ({ name, command: s.command, args: s.args ?? [], env: s.env ?? {}, ...(s.outside === undefined ? {} : { outside: s.outside }) }));
  // A hook's scope is what it sees (an own-bot hook sees no other bot): a change to it asks again. Only a hook that
  // names one carries the key, so every other plugin's snapshot reads as before.
  const hooks = (c.hooks ?? []).map((h) => ({ id: h.id, command: h.command, args: h.args, handler: h.handler, ...(h.scope === undefined ? {} : { scope: h.scope }) }));
  // An agent backend runs what its whole entry says (lane K's ask): its command and args, its handler, its protocol
  // and its quirks file, which names the command and the env it gets. Only its display name and its look (the mark file's
  // name and its colours; the file is read as an image only) are data.
  const backends = (c.agentBackends ?? []).map(({ name: _name, icon: _icon, iconDark: _iconDark, color: _color, color2: _color2, ...run }) => run);
  const dotted: Record<string, unknown> = {};
  for (const [point, raw] of Object.entries(c as Record<string, unknown>)) {
    if (!point.includes(".")) continue;
    const fields = codeFieldsOf(point);
    const list = Array.isArray(raw) ? raw : [raw];
    if (fields === undefined) dotted[point] = list; // no declaration: the whole entry counts as code
    else if (fields.length > 0) dotted[point] = list.map((e) => Object.fromEntries(fields.map((f) => [f, (e as Record<string, unknown> | null)?.[f]])));
  }
  // The tools a server declares read-only run without a card (lane C's ask): any change to that list asks again. Only a
  // manifest that has one carries the key, so every other plugin's snapshot reads as before.
  const readOnly = Object.entries(c.mcpServers ?? {}).filter(([, s]) => (s.readOnly ?? []).length > 0).map(([name, s]) => ({ name, tools: [...new Set(s.readOnly)].sort() }));
  // The same for the display-only tools (`contained`), which run without a card too.
  const contained = Object.entries(c.mcpServers ?? {}).filter(([, s]) => (s.contained ?? []).length > 0).map(([name, s]) => ({ name, tools: [...new Set(s.contained)].sort() }));
  // The same for the web tools (`webSearch`, `webFetch`), which the approvals judge as a search or a page fetch.
  const web = Object.entries(c.mcpServers ?? {}).filter(([, s]) => (s.webSearch ?? []).length > 0 || (s.webFetch ?? []).length > 0 || (s.browserTools ?? []).length > 0)
    .map(([name, s]) => ({ name, search: [...new Set(s.webSearch ?? [])].sort(), fetch: [...new Set(s.webFetch ?? [])].sort(), ...((s.browserTools ?? []).length > 0 ? { browser: [...new Set(s.browserTools ?? [])].sort() } : {}) }));
  // The archives it downloads (`downloads`) are code it runs in its pages: adding one, or changing any field of one, asks
  // again. Only a manifest that names one carries the key, so every other plugin's snapshot reads as before.
  const downloads = m.downloads !== undefined && Object.keys(m.downloads).length > 0 ? m.downloads : undefined;
  return canonicalJson({ host: m.host, client: m.client, helper: m.helper, mcp, hooks, backends, dotted, ...(readOnly.length > 0 ? { readOnly } : {}), ...(contained.length > 0 ? { contained } : {}), ...(web.length > 0 ? { web } : {}), ...(downloads !== undefined ? { downloads } : {}) });
}

function defaultsOf(m: Manifest | undefined): string {
  const settings = (m as { settings?: Record<string, { default?: unknown }> } | undefined)?.settings ?? {};
  return canonicalJson(Object.fromEntries(Object.entries(settings).map(([k, s]) => [k, s?.default])));
}

/** Where a manifest's keys and calls go (§5.3): model endpoints, http servers' `url` and `headers`, web UI URLs. */
function reachesOf(m: Manifest | undefined): string {
  if (!m) return "";
  const c = m.contributes ?? {};
  return canonicalJson({
    models: (c.models ?? []).map((x) => ({ provider: x.provider, endpoint: x.endpoint })),
    http: Object.entries(c.mcpServers ?? {}).filter(([, x]) => x.type === "http").map(([name, x]) => ({ name, url: x.url, headers: x.headers })),
    web: (c.ui ?? []).map((u) => u.web?.url ?? null),
  });
}

/** Every string a field of what runs holds, for the paths it names. */
function runStrings(m: Manifest | undefined, codeFieldsOf: CodeFieldsOf): string[] {
  if (!m) return [];
  const out: string[] = [];
  const deep = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(deep);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(deep);
  };
  deep(m.host);
  deep(m.client);
  deep(m.helper);
  const c = m.contributes ?? {};
  for (const x of Object.values(c.mcpServers ?? {})) if (x.type === "stdio") deep([x.command, x.args, x.env]);
  for (const h of c.hooks ?? []) deep([h.command, h.args]);
  for (const { name: _name, ...run } of c.agentBackends ?? []) deep(run); // its quirks file too (lane K's ask)
  for (const [point, raw] of Object.entries(c as Record<string, unknown>)) {
    if (!point.includes(".")) continue;
    const fields = codeFieldsOf(point);
    const list = Array.isArray(raw) ? raw : [raw];
    if (fields === undefined) deep(list);
    else for (const e of list) for (const f of fields) deep((e as Record<string, unknown> | null)?.[f]);
  }
  return out;
}

/** The tree paths a string names (#197's check 2), lower-cased: each word with its wrappers taken off (`@`, `<`, `>`,
 *  brackets, quotes, `file://`, `${plugin}` and `./`), `//` collapsed and `..` resolved; a bare `${plugin}` or `.`
 *  names the whole plugin. `base` is a child's folder in the tree (`plugins/<folder>/`). */
function pathsNamed(strings: readonly string[], base: string, files: ReadonlySet<string>, folders: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  const whole = base === "" ? "" : treeKey(base.slice(0, -1));
  for (const s of strings) {
    for (const raw of s.split(/[\s=,;:"'`|&]+/)) {
      // `${plugin}` as one mark first, so taking the brackets off a word leaves it whole.
      let w = raw.replace(/\\/g, "/").replaceAll("${plugin}", "\u0000");
      for (let before = ""; before !== w;) {
        before = w;
        w = w.replace(/^(?:@|<|>|\(|\[|\{|file:\/\/)+/i, "").replace(/[)\]}>]+$/, "");
      }
      const at = w.indexOf("\u0000");
      if (at >= 0) w = w.slice(at + 1);
      w = w.replace(/^\/+/, at >= 0 ? "" : "/");
      if (w === "" || w === ".") {
        if (at >= 0 || raw === ".") out.add(whole);
        continue;
      }
      if (w.startsWith("/") || w.includes("${")) continue;
      const p = treeKey(posix.normalize(`${base}${w}`).replace(/\/+$/, ""));
      if (p === "." || p.startsWith("../") || p === "..") continue;
      // A word that looks like an 8.3 alias (`SERVER~1.TXT`, `LIB~1/x`) can name a file no listing shows by that name, so
      // the folder it sits in counts as code whole (#197's check 5).
      const segs = p.split("/");
      const alias = segs.findIndex((seg) => /~\d/.test(seg));
      if (alias >= 0) {
        const folder = segs.slice(0, alias).join("/");
        out.add(folder === "" ? whole : folder);
        continue;
      }
      if (files.has(p) || folders.has(p)) out.add(p);
    }
  }
  return [...out];
}

/** The folders of a manifest's `host`, `client` and `helper` parts (each path's folder; the plugin's own folder for
 *  an entry at its top), lower-cased: everything under them counts as code. */
function partDirs(m: Manifest | undefined, base: string): string[] {
  if (!m) return [];
  const out = new Set<string>();
  const paths: string[] = [];
  const deep = (v: unknown) => {
    if (typeof v === "string") paths.push(v);
    else if (Array.isArray(v)) v.forEach(deep);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(deep);
  };
  deep(m.host);
  deep(m.client);
  deep(m.helper);
  for (const raw of paths) {
    if (!raw.includes("/") && !raw.includes(".")) continue; // a word such as a runtime's name, not a path
    const p = treeKey(posix.normalize(`${base}${raw.replace(/\\/g, "/").replace(/^\.\//, "")}`));
    if (p.startsWith("..") || p.startsWith("/")) continue;
    const dir = posix.dirname(p);
    out.add(dir === "." ? (base === "" ? "" : treeKey(base.slice(0, -1))) : dir);
  }
  return [...out];
}

export function fingerprintOf(report: ManifestReport, codeFieldsOf: CodeFieldsOf): PluginFingerprint {
  const m = report.manifest;
  return {
    class: report.class,
    capabilities: sorted(report.capabilities),
    networkHosts: sorted(report.networkHosts),
    helperPermissions: sorted(report.helperPermissions),
    ...((report.botCode?.length ?? 0) > 0 ? { botCode: sorted(report.botCode!) } : {}),
    hookEvents: sorted((m?.contributes?.hooks ?? []).flatMap((h) => h.on)),
    fetchesCode: sorted(report.fetchesCode),
    addons: report.addons,
    adult: report.adult,
    runs: runsOf(m, codeFieldsOf),
    defaults: defaultsOf(m),
    reaches: reachesOf(m),
    dynamicHosts: report.dynamicHosts,
    label: canonicalJson({ name: m?.name ?? null, author: (m as { author?: { name?: string } } | undefined)?.author?.name ?? null }),
    agentBackends: canonicalJson((m?.contributes?.agentBackends ?? []).map((b) => ({ id: b.id, protocol: b.protocol, command: b.command ?? null, args: b.args ?? [], handler: b.handler ?? null })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))),
    parts: partsKeysOf(m),
    fillsDecl: declaredFillsOf(m),
  };
}

/** The `fills` of every point a manifest declares (its host's, its bot's and its ui entries' `declares`), by point,
 *  with each one's title, as canonical JSON; `[]` for none. */
function declaredFillsOf(m: Manifest | undefined): string {
  const found: { point: string; title: unknown; fills: unknown }[] = [];
  const take = (d: unknown) => {
    if (d === null || typeof d !== "object") return;
    for (const [point, decl] of Object.entries(d as Record<string, { fills?: unknown; title?: unknown } | undefined>)) {
      if (decl?.fills !== undefined) found.push({ point, title: decl.title ?? null, fills: decl.fills });
    }
  };
  take((m?.host as { declares?: unknown } | undefined)?.declares);
  take((m?.contributes?.bot as { declares?: unknown } | undefined)?.declares);
  for (const u of m?.contributes?.ui ?? []) take((u as { declares?: unknown }).declares);
  return canonicalJson(found.sort((a, b) => (a.point < b.point ? -1 : a.point > b.point ? 1 : 0)));
}

/** A plugin's parts inside its bot and beside it, by key (`pluginParts`), sorted. */
function partsKeysOf(m: Manifest | undefined): { inside: string[]; beside: string[] } {
  const { inside, beside } = pluginParts(m);
  return { inside: sorted(inside.map((p) => p.key)), beside: sorted(beside.map((p) => p.key)) };
}

/** Whether a part beside the bot now wasn't beside it at the OK: `moved`, one that was inside the bot (an `own-bot` scope
 *  dropped, an `"app": true` added), what it reaches grown from one bot's tab and sessions to every tab and every bot;
 *  `added`, a new one (a second sidebar button, a new server with no `own-bot`), even when the OK card's words for the parts
 *  beside it read the same. A snapshot kept before `parts` isn't compared. */
function besideGrew(before: PluginFingerprint, after: PluginFingerprint): "moved" | "added" | undefined {
  if (before.parts === undefined || after.parts === undefined) return undefined;
  const inside = new Set(before.parts.inside);
  const beside = new Set(before.parts.beside);
  const grown = after.parts.beside.filter((k) => !beside.has(k));
  if (grown.length === 0) return undefined;
  return grown.some((k) => inside.has(k)) ? "moved" : "added";
}

/** The files that style approval cards (theme and `style` files), with the tree's flag. */
function cardsOf(tree: TreeReport, files: readonly TreeEntry[]): string {
  const styleFiles = new Set<string>();
  const add = (base: string, m: Manifest | undefined) => {
    for (const t of m?.contributes?.themes ?? []) styleFiles.add(`${base}${t.file.replace(/^\.\//, "")}`);
    for (const u of m?.contributes?.ui ?? []) if (u.style) styleFiles.add(`${base}${u.style.replace(/^\.\//, "")}`);
  };
  add("", tree.top.manifest);
  for (const c of tree.children) add(`plugins/${c.folder}/`, c.report.manifest);
  const approvals = [tree.top, ...tree.children.map((c) => c.report)].some((r) => r.capabilities.includes("approvals"));
  const styled = files.filter((f) => styleFiles.has(f.path)).map((f) => `${f.path}:${f.sha256}`).sort();
  return canonicalJson({ restyles: tree.restylesCards, approvals, styled: tree.restylesCards ? styled : [] });
}

/** The snapshot an OK keeps. */
/** `loaderCode`: the files the tree's loader configs reach inside it (`loaderReach`), counted as code. */
export function okSnapshot(okHash: string, files: readonly TreeEntry[], tree: TreeReport, codeFieldsOf: CodeFieldsOf, loaderCode: readonly string[] = []): OkSnapshot {
  const plugins: Record<string, PluginFingerprint> = { "": fingerprintOf(tree.top, codeFieldsOf) };
  for (const c of tree.children) plugins[c.folder] = fingerprintOf(c.report, codeFieldsOf);
  const fileSet = new Set(files.map((f) => treeKey(f.path)));
  const folders = new Set(files.flatMap((f) => treeKey(f.path).split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const codePaths = new Set(pathsNamed(runStrings(tree.top.manifest, codeFieldsOf), "", fileSet, folders));
  for (const c of tree.children) for (const p of pathsNamed(runStrings(c.report.manifest, codeFieldsOf), `plugins/${c.folder}/`, fileSet, folders)) codePaths.add(p);
  for (const p of partDirs(tree.top.manifest, "")) codePaths.add(p);
  for (const c of tree.children) for (const p of partDirs(c.report.manifest, `plugins/${c.folder}/`)) codePaths.add(p);
  // Files that steer how code loads (#234's review, F2): a tsconfig `paths` entry, a package.json `imports` or `exports`
  // map, a bunfig preload, an .npmrc registry or a .env file can make the plugin's code run another file, without
  // their extension saying so. Wherever they sit in the tree, they are code.
  for (const k of fileSet) if (isLoaderConfig(k)) codePaths.add(k);
  // And what they reach through `extends`, `paths` and package maps (#234's review, F2).
  for (const p of loaderCode) codePaths.add(treeKey(p));
    // A plugin that brings an agent backend has every file of its folder counted as code (lane K, on #233): what the
  // agent runs with can name a file anywhere in it without a manifest field naming it (a quirks file's `envSet` value,
  // `NODE_OPTIONS=--require <file>`), so no edit there applies without a new OK.
  // The manifest itself stays out: its fields are judged one by one above (`runsOf`), so a display name still applies.
  const runsAgent = (m: Manifest | undefined) => (m?.contributes?.agentBackends?.length ?? 0) > 0;
  if (runsAgent(tree.top.manifest)) {
    const childDirs = tree.children.map((c) => treeKey(`plugins/${c.folder}`) + "/");
    for (const k of fileSet) if (k !== treeKey(MANIFEST_FILE) && !childDirs.some((d) => k.startsWith(d))) codePaths.add(k);
  }
  for (const c of tree.children) {
    if (!runsAgent(c.report.manifest)) continue;
    const dir = treeKey(`plugins/${c.folder}`) + "/";
    for (const k of fileSet) if (k.startsWith(dir) && k !== dir + treeKey(MANIFEST_FILE)) codePaths.add(k);
  }
  const sha = new Map(files.map((f) => [treeKey(f.path), f.sha256]));
  plugins[""]!.agentDefinitions = definitionsOf(tree.top.manifest, "", sha);
  for (const c of tree.children) plugins[c.folder]!.agentDefinitions = definitionsOf(c.report.manifest, `plugins/${c.folder}/`, sha);
  return { okHash, files: [...files], plugins, cards: cardsOf(tree, files), ...(tree.windowSkin ? { skin: tree.windowSkin } : {}), codePaths: [...codePaths].sort() };
}

/** A manifest's agent definitions with their instructions files' hashes (`PluginFingerprint.agentDefinitions`). */
function definitionsOf(m: Manifest | undefined, base: string, sha: ReadonlyMap<string, string>): string {
  const list = (m?.contributes?.agents ?? []) as (string | { id: string; name?: unknown; backend?: string; model?: string; effort?: string; instructions?: string })[];
  const fileHash = (p: string | undefined) => (p === undefined ? null : sha.get(treeKey(`${base}${p.replace(/^\.\//, "")}`)) ?? "missing");
  const defs = list.map((e) => (typeof e === "string"
    ? { file: e, sha: fileHash(e) }
    : { id: e.id, name: e.name ?? null, backend: e.backend ?? null, model: e.model ?? null, effort: e.effort ?? null, file: e.instructions ?? null, sha: fileHash(e.instructions) }));
  return canonicalJson(defs);
}
const NO_DEFINITIONS = canonicalJson([]);
const definitionsChanged = (before: PluginFingerprint | undefined, after: PluginFingerprint) =>
  (after.agentDefinitions ?? NO_DEFINITIONS) !== (before?.agentDefinitions ?? NO_DEFINITIONS);

const CLASS_RANK = { data: 0, web: 1, code: 2 } as const;
const adds = (before: readonly string[], after: readonly string[]) => after.some((x) => !before.includes(x));

/** Where a fingerprint's keys and calls go (`reaches`), as one set of places: each model endpoint, http server and web
 *  page URL once, a UI entry with no web page (`null`) not a place at all. Order and repeats say nothing. */
function reachPlaces(fp: PluginFingerprint): string[] {
  try {
    const r = JSON.parse(fp.reaches) as { models?: unknown[]; http?: unknown[]; web?: unknown[] };
    return [...new Set([
      ...(r.models ?? []).map((x) => `model:${canonicalJson(x)}`),
      ...(r.http ?? []).map((x) => `http:${canonicalJson(x)}`),
      ...(r.web ?? []).filter((x) => x !== null && x !== undefined).map((x) => `web:${canonicalJson(x)}`),
    ])];
  } catch {
    return [fp.reaches];
  }
}
/** Whether `after` sends its keys or calls to a place `before` didn't (two UI entries with no web page against one,
 *  or the same places in another order, add nothing). */
const reachesMore = (before: PluginFingerprint, after: PluginFingerprint) => adds(reachPlaces(before), reachPlaces(after));

/** Whether a plugin's fingerprint hits a trigger or changes what runs. A new plugin in the tree (a child) asks again
 *  when it is code; a data child applies, like any data file. */
function pluginAsksAgain(before: PluginFingerprint | undefined, after: PluginFingerprint): boolean {
  if (!before) return after.class !== "data" || after.adult || after.addons || after.capabilities.length > 0 || definitionsChanged(undefined, after)
    || after.networkHosts.length > 0 || after.helperPermissions.length > 0 || (after.botCode?.length ?? 0) > 0 || after.hookEvents.length > 0 || after.dynamicHosts;
  return CLASS_RANK[after.class] > CLASS_RANK[before.class]
    || adds(before.capabilities, after.capabilities)
    || adds(before.networkHosts, after.networkHosts)
    || adds(before.helperPermissions, after.helperPermissions)
    || adds(before.botCode ?? [], after.botCode ?? [])
    || adds(before.hookEvents, after.hookEvents)
    || adds(before.fetchesCode, after.fetchesCode)
    || (after.addons && !before.addons)
    || (after.adult && !before.adult)
    || after.runs !== before.runs
    || after.defaults !== before.defaults
    || reachesMore(before, after)
    || definitionsChanged(before, after)
    || besideGrew(before, after) !== undefined
    || (after.dynamicHosts && !before.dynamicHosts);
}

/** What the change from the OK'd tree to `now` does. */
export function classifyChange(ok: OkSnapshot, now: OkSnapshot): ChangeKind {
  // A `fills` line the OK didn't show: before the tree's own hash, since the declarer's words change with no change here.
  if (fillsAdded(ok, now) !== undefined) return "asks-again";
  if (now.okHash === ok.okHash) return "applies";
  const was = new Map(ok.files.map((f) => [f.path, f]));
  const is = new Map(now.files.map((f) => [f.path, f]));
  const touched: TreeEntry[] = [];
  for (const [path, f] of is) {
    const prior = was.get(path);
    if (!prior || prior.sha256 !== f.sha256 || prior.executable !== f.executable) touched.push(f);
  }
  for (const [path, f] of was) if (!is.has(path)) touched.push(f);
  // A file that isn't data, changed, added or removed, is a code change wherever it is (§5.6); so is one a field of
  // what runs names, whatever its extension, or one inside a folder it names or a `host`, `client` or `helper` part's
  // folder (#197's review). Other data edits apply at once, as §5.6 promises. That is safe because the plugins folder
  // is fenced (the `plugins` kind, #197's check 2): sessions, agents and plugin code can't write a plugin's files, so a
  // data file there changes only by the user's own hand or an install's OK, never by a bot slipping code past the OK.
  // The one exception is a plugin a bot built (the workshop rule, §5.6): its builder's own sessions write its folder,
  // and the registry then judges each change by `workshopAdds` (folders.ts), which lets it apply only while it asks for
  // nothing the user's last OK didn't list.
  const code = [...(ok.codePaths ?? []), ...now.codePaths];
  const named = (path: string) => {
    const p = treeKey(path);
    return code.some((c) => c === "" || p === c || p.startsWith(`${c}/`));
  };
  // A name a disk may read as another file's (an 8.3 short name, a stream, a trailing dot or space) counts as code.
  if (touched.some((f) => !isDataFile(f) || named(f.path) || aliasName(f.path))) return "asks-again";
  for (const [key, fp] of Object.entries(now.plugins)) if (pluginAsksAgain(ok.plugins[key], fp)) return "asks-again";
  // A bot's skin dresses the user's window: changing it is a plugin change like any other, and the user is asked again.
  if ((now.skin ?? "") !== (ok.skin ?? "")) return "asks-again";
  if (now.cards !== ok.cards) return "card-styling";
  return "applies";
}

/** The first `fills` line `now` shows that the OK didn't, or undefined. */
export function fillsAdded(ok: OkSnapshot, now: OkSnapshot): string | undefined {
  return (now.fills ?? []).find((l) => !(ok.fills ?? []).includes(l));
}

/** What a fingerprint's `runs` names outside the sandbox (`host.outside`, P5, and the folders its servers write), as canonical
 *  JSON: a change to any of the lists asks again, an update's too. */
function outsideListsOf(fp: PluginFingerprint): string {
  try {
    const runs = JSON.parse(fp.runs) as { host?: { outside?: unknown }; mcp?: { name: string; outside?: unknown }[] };
    const servers = (runs.mcp ?? []).filter((s) => s.outside !== undefined).map((s) => [s.name, s.outside]);
    return canonicalJson([runs.host?.outside ?? null, servers]);
  } catch {
    return fp.runs;
  }
}

/** What a fingerprint's `runs` names to download (`downloads`), as canonical JSON: adding one or changing any field of
 *  one (its pinned hash included) asks again, an update's too. */
function downloadsOf(fp: PluginFingerprint): string {
  try {
    return canonicalJson((JSON.parse(fp.runs) as { downloads?: unknown }).downloads ?? null);
  } catch {
    return fp.runs;
  }
}

/** The read-only tools in a fingerprint's `runs` (b-api's key), by server, as canonical JSON, with its web tools when it
 *  has any (they run without a card too). */
function readOnlyOf(fp: PluginFingerprint): string {
  try {
    const r = JSON.parse(fp.runs) as { readOnly?: unknown; web?: unknown };
    return canonicalJson(r.web === undefined ? r.readOnly ?? null : { readOnly: r.readOnly ?? null, web: r.web });
  } catch {
    return fp.runs;
  }
}

/** For an update from an index or npm (§5.1): the OK given covers a later version that adds none of the triggers of
 *  §5.6, its code changes included; one that adds a trigger waits for a new OK, from any source (the owner's answer
 *  E). What it adds, in a few words, or undefined for none. Besides §5.6's list (web or code where it was data, more
 *  capabilities, network hosts, helper permissions, hook events, `stdio` commands that fetch code, add-ons, adult
 *  content, a child with code or grants), a change to where its keys and calls go (`reaches`), to its read-only
 *  tools (which run without a card), or to its name or author (the controller's rulings) asks again too. */
export function updateAddsTrigger(ok: OkSnapshot, now: OkSnapshot): string | undefined {
  for (const [key, after] of Object.entries(now.plugins)) {
    const who = key === "" ? "it" : `its child ${key}`;
    const before = ok.plugins[key];
    if (!before) {
      if (pluginAsksAgain(undefined, after)) return `${who} is new, with code or grants`;
      continue;
    }
    if (CLASS_RANK[after.class] > CLASS_RANK[before.class]) return `${who} now ${after.class === "code" ? "runs code" : "shows web pages"}`;
    if (adds(before.capabilities, after.capabilities)) return `${who} asks for more capabilities`;
    if (adds(before.networkHosts, after.networkHosts) || (after.dynamicHosts && !before.dynamicHosts)) return `${who} reaches more hosts`;
    if (adds(before.helperPermissions, after.helperPermissions)) return `${who} asks for more helper permissions`;
    if (adds(before.botCode ?? [], after.botCode ?? [])) return `${who} now runs code the bot writes`;
    if (adds(before.hookEvents, after.hookEvents)) return `${who} hooks more events`;
    if (adds(before.fetchesCode, after.fetchesCode)) return `${who} fetches more code when it runs`;
    if (after.addons && !before.addons) return `${who} loads add-ons`;
    if (after.adult && !before.adult) return `${who} has adult content`;
    if (reachesMore(before, after)) return `${who} sends its keys or calls somewhere else`;
    if (readOnlyOf(after) !== readOnlyOf(before)) return `${who} changes the tools that run without asking`;
    if (outsideListsOf(after) !== outsideListsOf(before)) return `${who} changes the programs it runs or the folders it reads or writes outside its sandbox`;
    if (downloadsOf(after) !== downloadsOf(before)) return `${who} adds or changes a download`;
    if (after.label !== before.label) return `${who} changes its name or its author`;
    if (hostProgramsOf(after) && !hostProgramsOf(before)) return `${key === "" ? "its" : `its child ${key}'s`} host code now runs programs`;
    if (after.agentBackends !== before.agentBackends) return `${who} adds or changes an agent backend`;
    if (definitionsChanged(before, after)) return `${who} adds or changes an agent definition`;
    if ((after.fillsDecl ?? "[]") !== (before.fillsDecl ?? "[]")) return `${who} changes what its points' fillers are told on their OK cards`;
    const grew = besideGrew(before, after);
    if (grew === "moved") return `${who} moves a part from inside its bot to beside it, for every bot and every tab`;
    if (grew === "added") return `${who} adds a part beside its bot, for every bot and every tab`;
  }
  // Every line the OK card shows from the tree: one it didn't show, or shows differently, asks again.
  if (now.okLines !== undefined) {
    if (ok.okLines === undefined) return "its OK card can't be compared with the one you OK'd";
    const added = now.okLines.find((l) => !ok.okLines!.includes(l));
    if (added !== undefined) return `its OK card now says: ${added.length > 160 ? `${added.slice(0, 159)}…` : added}`;
  }
  return undefined;
}

/** Whether a fingerprint's host half runs programs (`host.programs`, from its own process). */
function hostProgramsOf(fp: PluginFingerprint): boolean {
  try {
    const host = (JSON.parse(fp.runs) as { host?: { programs?: unknown; process?: unknown } | null }).host;
    return host?.programs === true || (typeof host?.programs === "object" && host.programs !== null);
  } catch {
    return true; // unreadable: read as running programs, so adding it never passes unasked
  }
}

/** The programs a fingerprint's `runs` starts (each `stdio` server's and hook's `command`, the `helper` part, and every
 *  code field a plugin point declares), as canonical JSON per kind: its arguments, environment and files are code like
 *  any other, which a workshop edit may change; a different program is not. */
function programsOf(fp: PluginFingerprint): string {
  try {
    const r = JSON.parse(fp.runs) as { helper?: unknown; mcp?: { command?: unknown }[]; hooks?: { command?: unknown; scope?: unknown }[] };
    return canonicalJson({
      mcp: [...new Set((r.mcp ?? []).map((s) => canonicalJson(s.command ?? null)))].sort(),
      hooks: [...new Set((r.hooks ?? []).map((h) => canonicalJson({ command: h.command ?? null, scope: h.scope ?? null })))].sort(),
      helper: r.helper ?? null,
    });
  } catch {
    return fp.runs;
  }
}

/** Whether a fingerprint's points' code fields (`runs.dotted`) hold code its OK'd one didn't: an entry of `after` whose
 *  code fields no entry of `before` holds the same. A point whose declaration says fewer code fields than before (an OK
 *  kept from a read that counted a whole entry as code, before `ownPointsFirst`) adds nothing; nor does an entry gone. */
function dottedAdds(before: PluginFingerprint, after: PluginFingerprint): boolean {
  const read = (fp: PluginFingerprint): Record<string, unknown[]> | undefined => {
    try {
      const d = (JSON.parse(fp.runs) as { dotted?: unknown }).dotted;
      return d !== null && typeof d === "object" ? (d as Record<string, unknown[]>) : {};
    } catch {
      return undefined;
    }
  };
  const was = read(before);
  const now = read(after);
  if (was === undefined || now === undefined) return before.runs !== after.runs;
  for (const [point, entries] of Object.entries(now)) {
    const prior = was[point] ?? [];
    for (const e of Array.isArray(entries) ? entries : [entries]) {
      if (e === null || typeof e !== "object") {
        if (!prior.some((p) => canonicalJson(p) === canonicalJson(e))) return true;
        continue;
      }
      // An entry with none of the code fields set holds no code.
      const fields = Object.entries(e as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null);
      if (fields.length === 0) continue;
      const held = prior.some((p) => p !== null && typeof p === "object" && fields.every(([k, v]) => canonicalJson((p as Record<string, unknown>)[k] ?? null) === canonicalJson(v)));
      if (!held) return true;
    }
  }
  return false;
}

/** The tools a fingerprint runs without a card that aren't read-only (`contained`), as one list. */
function containedOf(fp: PluginFingerprint): string[] {
  try {
    const r = JSON.parse(fp.runs) as { contained?: { name: string; tools: string[] }[] };
    return (r.contained ?? []).flatMap((s) => s.tools.map((t) => `${s.name}/${t}`));
  } catch {
    return [];
  }
}

/** The setting defaults a fingerprint writes into what it runs (`${setting:<key>}` in a field of `runs`). */
function runDefaultsOf(fp: PluginFingerprint): string {
  try {
    const defaults = JSON.parse(fp.defaults) as Record<string, unknown>;
    return canonicalJson(Object.fromEntries(Object.entries(defaults).filter(([key]) => fp.runs.includes(`\${setting:${key}}`))));
  } catch {
    return fp.defaults;
  }
}

/** For a plugin a bot built (its install record's `by: "bot"`, the workshop rule): its builder's edits apply without a
 *  card while they ask for nothing the user's last OK didn't list. Everything an update from an index is held to
 *  (`updateAddsTrigger`: every OK-card line included), and three more: a program it runs that it didn't (a `stdio`
 *  server's or a hook's command, its helper, a point's code field, a hook's scope), a tool that runs without a card
 *  that didn't, a changed setting default it writes into what it runs, and its window skin. What it adds, in a few
 *  words, or undefined for none. An applied edit becomes the new OK snapshot, so the ceiling only goes down: a grant one
 *  edit drops, a later edit asks for again. */
export function workshopAdds(ok: OkSnapshot, now: OkSnapshot): string | undefined {
  const update = updateAddsTrigger(ok, now);
  if (update !== undefined) return update;
  for (const [key, after] of Object.entries(now.plugins)) {
    const who = key === "" ? "it" : `its child ${key}`;
    const before = ok.plugins[key];
    if (!before) continue; // a new child is judged by updateAddsTrigger above
    if (programsOf(after) !== programsOf(before) || dottedAdds(before, after)) return `${who} runs a program it didn't`;
    if (adds(containedOf(before), containedOf(after))) return `${who} has more tools that run without asking`;
    if (runDefaultsOf(after) !== runDefaultsOf(before)) return `${who} changes a setting's default that it runs with`;
  }
  if ((now.skin ?? "") !== (ok.skin ?? "")) return "it changes how it dresses your window";
  return undefined;
}
