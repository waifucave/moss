// Validating a manifest without running anything (spec §5.1 "Formats", §5.4 "Point schemas", §5.6 "`moss plugin
// validate`", §5.9 "Checked before anything runs"). `validateManifest` checks one `moss.json`; `validateTree` (tree.ts)
// reads a whole plugin folder through a reader, children and referenced files included. Both return what
// `moss plugin validate` prints: the class, contributions, declared points, network hosts, helper permissions,
// capabilities, tool names, settings and findings, and `describeOk` gives the OK's text.
//
// What a finding refuses (§5.1, §5.4): an error in the manifest's envelope refuses the plugin; an unknown key in
// `contributes` refuses that contribution; an entry that fails its point's schema refuses that entry, and the rest of
// the plugin runs. A child that fails is invalid alone (`validateTree`).
import type { z } from "zod";
import {
  BUNDLED_BOT_PLUGIN, BUNDLED_ROOT_PLUGIN, cutText, isAnyPluginId, isPluginId, type ValidationIssue,
} from "@waifucave/moss-protocol";
import { capabilityOkText, isCapability, parseCapability, parseSettingHost } from "../catalogs/capabilities";
import { RETIRED_BOT_AVATAR, RETIRED_TAB_LAYOUT, retiredCapability, retiredMessage, retiredPoint, UNSHOWN_POINTS, unshownMessage } from "../catalogs/retired";

/** Extensions a data file is never: a document, a script, a style, SVG or wasm. */
const ACTIVE_EXTENSIONS = /\.(html?|xhtml|xml|svgz?|m?js|cjs|mjs|ts|tsx|jsx|css|wasm|php|sh)$/i;
import { TOOL_HOOK_EVENTS, type HookEvent } from "../catalogs/hooks";
import { hookReadsStdinAsScript } from "./hook-command";
import { CORE_POINTS, CORE_POINT_NAMES, WELL_KNOWN_POINT_NAMES, dataPointInfo, isPlatformDataPoint } from "../catalogs/points";
import { OWN_PANEL_KEY_RE, SAME_ON_EVERY_TAB, SPOT_NAMES, botsOffer, isOwnPanelKey, isReservedPluginName, spotInfo } from "../catalogs/spots";
import { holdsBot, marksAppParts, pluginParts, skillItem } from "./parts";
import { treePathProblem } from "../formats/tree-hash";
import { parseJsonc } from "../jsonc";
import { isRange, satisfies } from "../semver";
import { FORMATS, MANIFEST_FILE, PLUGIN_API_VERSION } from "../version";
import { DOTTED_POINT_NAME_RE, NAMESPACE_RE, POINT_NAME_RE, Text as TextField } from "./fields";
import { checkArgsSchema } from "./args";
import { TEXT_EDITING_KEYS } from "./keys";
import { hookOptionEnvName, parseInterpolation, SETTING_FED_PARTS, usesHelper, usesSecretFiles, usesSecrets } from "./interpolation";
import { fetchesCodeAtRunTime, toolWireName } from "./names";
import { CORE_CONTRIBUTION_KEYS, CORE_CONTRIBUTION_SCHEMAS, DOWNLOAD_MAX_BYTES, DOWNLOAD_NAME_RE, DOWNLOAD_SHA256_RE, DOWNLOAD_UNPACK, DOWNLOADS_MAX, DOWNLOADS_TOTAL_MAX, downloadIsFor, ManifestSchema, isToolKey, type CoreContributionKey } from "./schema";
import type { Manifest, PointDecl } from "./types";
import { DOWNLOAD_PROGRAM_PREFIX, STAGED_PROGRAM_PREFIX, outsideProgramLabel, outsideServerProblems, outsideServersOf, outsideServersOkLines, OUTSIDE_SERVERS_PANEL_LINE, parseDownloadProgram, outsideSpawnsOf, outsideSpawnsOkLines, type OutsideServer, type OutsideSpawn } from "./servers";

/** The OK card's line for a plugin whose tools publish a live picture (spec revision 19, item 115's words). */
export const PICTURE_OK_LINE = "It shows a live picture of what it is doing.";

/** Environment names a plugin's server never sets (the core refuses them too, `refuseReservedPluginEnv`). Matched
 *  without case: Windows' environment names are case-insensitive, and a manifest runs on every OS. */
export const RESERVED_ENV = /^(MOSS_|BUN_|LD_|DYLD_|NODE_(?!(ENV|NO_WARNINGS)$))/i;

export type PluginClassName = "data" | "web" | "code";

export interface DeclaredPoint {
  name: string;
  /** `host`, or the entry that declares it (`ui/0`, `triggers/1`, `bot`). */
  by: string;
  shape: PointDecl["shape"];
  spot: boolean;
  wellKnown: boolean;
}

export interface ManifestReport {
  /** No finding refuses the plugin. */
  ok: boolean;
  /** `<id>`, or `<parent>/<folder>` for a child; undefined when the manifest names none. */
  id: string | undefined;
  namespace: string | undefined;
  /** The manifest with refused contributions and entries left out; undefined when the plugin is refused. */
  manifest: Manifest | undefined;
  class: PluginClassName;
  /** Each kept contribution's point and how many entries it has. */
  contributions: { point: string; entries: number }[];
  declares: DeclaredPoint[];
  /** The hosts its components can reach (§5.3): its `network:` hosts and the host of every `url` field. */
  networkHosts: string[];
  /** A `url` field's host is filled at run time (`${setting:…}`), so not every host is listed. */
  dynamicHosts: boolean;
  helperPermissions: string[];
  /** Its helper's app (§5.2), by its file name (`Name.app`), which the OK names; absent when it brings none. */
  helperApp?: string;
  /** The other plugins it lets use its helper (`helper.clients`), which the OK names. */
  helperClients?: string[];
  /** The plugin whose helper it uses (`helper.of`), which the OK names. */
  helperOf?: string;
  /** Its folders that hold a runtime running code the bot writes (`botCode`), which the OK names; absent when none. */
  botCode?: string[];
  capabilities: string[];
  /** Tools the manifest names, as the model sees them (`mcp__<namespace>__<Tool>`). */
  toolNames: string[];
  settings: string[];
  /** `stdio` commands that fetch code when they run (`npx`, `uvx`, …), which the OK flags (§5.6). */
  fetchesCode: string[];
  /** Each server's tools it declares read-only (`readOnly`), which the OK names; `network` for a server that reaches
   *  the network itself (an http server). */
  readOnlyTools: { server: string; tools: string[]; network: boolean }[];
  /** Each server's tools it declares display-only (`contained`), which the OK names. */
  containedTools: { server: string; tools: string[]; network: boolean }[];
  /** Each server's tools it declares as a web search (`webSearch`) or a page fetch (`webFetch`), which the OK names with a
   *  warning (R1: no door checks a plugin's id). */
  webTools: { server: string; search: string[]; fetch: string[]; browser?: string[] }[];
  /** `stdio` servers given a secret through their environment (`${secret:…}` in `env`), which the OK discloses: macOS
   *  lets any process of the same user read another's environment, and a third-party server's program can't be signed
   *  to hide it (the controller's ruling on #377). */
  envSecrets: string[];
  /** The servers that publish a live picture (`picture: true`, spec revision 19 §3.6), which the OK names. Optional: a
   *  report made before revision 19 has none. */
  pictureServers?: string[];
  /** It declares programs of its own (a `stdio` server, a helper, or a Node host, MOSS's own plugins only), which
   *  MOSS's load guard doesn't hold to the plugin's folder: the OK says so (#234's check 3). */
  ownPrograms: boolean;
  /** Its host half runs in a process of its own that runs programs (`host.programs`), fenced to its own folders and
   *  the files the user picks: the OK says so. */
  hostPrograms: boolean;
  /** `host.programs: { picks: "files" }`: the person's picks stay out of that process's fence (they reach it through `files.*`). */
  hostProgramsPicksViaFiles?: boolean;
  /** Programs of the user's its host half runs outside the sandbox, and folders of the user's it reads
   *  (`host.outside`, P5), as its manifest names them, the servers it keeps running (`host.outside.servers`) and the
   *  programs it talks to (`host.outside.spawns`): the OK names each with a warning. */
  outside: { programs: string[]; read: string[]; /** Folders its host half or a `stdio` server reads and writes. */ write?: string[]; servers: OutsideServer[]; spawns: OutsideSpawn[] };
  addons: boolean;
  adult: boolean;
  bot: boolean;
  /** It places sealed frames (the `approvals` capability), so it styles approval cards (§5.5); a theme or `style` file
   *  that sets `card.*` tokens does too, which `validateTree` adds (`TreeReport.restylesCards`). */
  restylesCards: boolean;
  issues: ValidationIssue[];
}

export interface ValidateOptions {
  /** The folder's name: a top-level id must equal it (§5.1). */
  folderName?: string;
  /** For a child plugin: its top-level plugin's id and namespace. */
  parent?: { id: string; namespace: string };
  /** The app's own plugins (`moss`, `alpha` and their children) may use the reserved names. */
  bundled?: boolean;
  /** The plugin API the app has; default `PLUGIN_API_VERSION`. */
  apiVersion?: string;
  /** The file name findings name; default `moss.json`. */
  file?: string;
}

type Seg = string | number;
type Refuses = ValidationIssue["refuses"];

/** A JSON pointer: `/contributes/models/0/auth`. */
export function jsonPointer(path: readonly Seg[]): string {
  return path.map((s) => `/${String(s).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

class Findings {
  readonly list: ValidationIssue[] = [];
  constructor(private readonly file: string) {}
  error(refuses: Exclude<Refuses, "none">, code: string, path: readonly Seg[], message: string): void {
    this.list.push({ severity: "error", refuses, code, message, file: this.file, path: jsonPointer(path) });
  }
  warn(code: string, path: readonly Seg[], message: string): void {
    this.list.push({ severity: "warning", refuses: "none", code, message, file: this.file, path: jsonPointer(path) });
  }
  refusesPlugin(): boolean {
    return this.list.some((i) => i.severity === "error" && i.refuses === "plugin");
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A value of the manifest as a finding's words show it: a string as it is, anything else as its JSON, cut at 80. Never
 *  `String(v)`: a JSON object may hold a `toString` key of its own, and `String` then throws. */
const shown = (v: unknown): string => {
  const text = typeof v === "string" ? v : JSON.stringify(v) ?? typeof v;
  return text.length > 80 ? `${cutText(text, 80)}…` : text;
};

interface FlatIssue { path: Seg[]; message: string }

/** Zod's issues as one list, picking the most specific branch of a union. */
export function flattenZodIssues(error: z.ZodError, base: readonly Seg[] = []): FlatIssue[] {
  const out: FlatIssue[] = [];
  const visit = (issue: z.core.$ZodIssue, prefix: readonly Seg[]) => {
    const here = [...prefix, ...(issue.path as Seg[])];
    if (issue.code === "invalid_union" && "errors" in issue && Array.isArray(issue.errors) && issue.errors.length > 0) {
      let best = issue.errors[0]!;
      let bestScore = -Infinity;
      for (const branch of issue.errors) {
        const depth = Math.max(0, ...branch.map((i) => i.path.length));
        const score = depth * 1000 - branch.length;
        if (score > bestScore) {
          best = branch;
          bestScore = score;
        }
      }
      for (const sub of best) visit(sub, here);
      return;
    }
    out.push({ path: here, message: issue.message });
  };
  for (const issue of error.issues) visit(issue, base);
  return out;
}

function schemaFindings(f: Findings, refuses: Exclude<Refuses, "none">, error: z.ZodError, base: readonly Seg[]): void {
  for (const i of flattenZodIssues(error, base)) f.error(refuses, "schema", i.path, i.message);
}

/** A manifest path's lexical problem (§5.9: relative, with `/`, resolving inside the folder), or null. A leading
 *  `./` is allowed. The real path, symlinks included, is checked where the folder is read. */
export function manifestPathProblem(path: string, allowGlob = false): string | null {
  const p = path.startsWith("./") ? path.slice(2) : path;
  const problem = treePathProblem(p);
  if (problem) return problem;
  if (!allowGlob && /[*?[\]{}]/.test(p)) return "glob characters";
  return null;
}

/** Every `format: "path"` field of the manifest, with where it is and what refusing it stops. */
function collectPaths(m: Record<string, unknown>): { path: Seg[]; value: string; refuses: Exclude<Refuses, "none">; glob: boolean }[] {
  const out: { path: Seg[]; value: string; refuses: Exclude<Refuses, "none">; glob: boolean }[] = [];
  const add = (path: Seg[], value: unknown, refuses: Exclude<Refuses, "none">, glob = false) => {
    if (typeof value === "string") out.push({ path, value, refuses, glob });
  };
  add(["icon"], m.icon, "plugin");
  if (isObject(m.host)) add(["host", "entry"], m.host.entry, "plugin");
  if (isObject(m.client)) {
    add(["client", "entry"], m.client.entry, "plugin");
    if (Array.isArray(m.client.css)) m.client.css.forEach((p, i) => add(["client", "css", i], p, "plugin"));
  }
  if (isObject(m.helper) && isObject(m.helper.bin)) for (const [k, v] of Object.entries(m.helper.bin)) add(["helper", "bin", k], v, "plugin");
  const c = isObject(m.contributes) ? m.contributes : {};
  if (isObject(c.bot)) {
    const b = c.bot;
    for (const k of ["instructions", "greeting", "memory"]) add(["contributes", "bot", k], b[k], "contribution");
  }
  const list = (key: string) => (Array.isArray(c[key]) ? (c[key] as unknown[]) : []);
  list("models").forEach((e, i) => isObject(e) && add(["contributes", "models", i, "catalog"], e.catalog, "entry"));
  list("skills").forEach((e, i) => add(typeof e === "string" ? ["contributes", "skills", i] : ["contributes", "skills", i, "path"], skillItem(e)?.path, "entry", true));
  list("agents").forEach((e, i) => (typeof e === "string" ? add(["contributes", "agents", i], e, "entry") : isObject(e) && add(["contributes", "agents", i, "instructions"], e.instructions, "entry")));
  list("themes").forEach((e, i) => isObject(e) && add(["contributes", "themes", i, "file"], e.file, "entry"));
  list("locales").forEach((e, i) => isObject(e) && add(["contributes", "locales", i, "file"], e.file, "entry"));
  list("figures").forEach((e, i) => isObject(e) && add(["contributes", "figures", i, "page"], e.page, "entry"));
  list("ui").forEach((e, i) => {
    if (!isObject(e)) return;
    add(["contributes", "ui", i, "style"], e.style, "entry");
    if (isObject(e.web)) add(["contributes", "ui", i, "web", "entry"], e.web.entry, "entry");
    for (const k of ["icon"]) add(["contributes", "ui", i, k], e[k], "entry");
  });
  if (isObject(c.mcpServers)) for (const [name, s] of Object.entries(c.mcpServers)) if (isObject(s)) add(["contributes", "mcpServers", name, "instructions"], s.instructions, "entry");
  return out;
}

function hostOf(url: string): { host?: string; dynamic: boolean } {
  const m = /^https?:\/\/([^/?#]*)/i.exec(url);
  if (!m) return { dynamic: false };
  const authority = m[1]!.replace(/^[^@]*@/, "");
  if (authority.includes("${")) return { dynamic: true };
  try {
    const u = new URL(url.replace(/\$\{[^}]*\}/g, "x"));
    const port = u.port !== "" ? `:${u.port}` : "";
    return { host: `${u.hostname.toLowerCase()}${port}`, dynamic: false };
  } catch {
    return { dynamic: false };
  }
}

/** Checks a value that may hold interpolation (§5.9); `secrets` says whether `${secret:…}` may appear, `secretFiles`
 *  whether `${secretFile:…}` may (a stdio server's `env` and `args`), `helper` whether `${helperSocket}` and
 *  `${helperData}` may (a stdio server's `env` and `args`, in a plugin that brings a helper). */
function checkInterpolated(f: Findings, path: Seg[], value: unknown, secrets: boolean, secretFiles = false, helper = false): boolean {
  if (typeof value !== "string") return true;
  const parsed = parseInterpolation(value);
  if (!parsed.ok) {
    f.error("entry", "interpolation", path, parsed.error);
    return false;
  }
  if (!secrets && usesSecrets(parsed.parts)) {
    f.error("entry", "secret_outside_env", path, "secrets may appear only in `env` and `headers`");
    return false;
  }
  if (!secretFiles && usesSecretFiles(parsed.parts)) {
    f.error("entry", "secret_file_outside_stdio", path, "a secret's file may appear only in a stdio server's `env` and `args`");
    return false;
  }
  if (!helper && usesHelper(parsed.parts)) {
    f.error("entry", "helper_path_outside_stdio", path, "`${helperSocket}`, `${helperData}` and `${helperName}` may appear only in a stdio server's `args` and `env`, in a plugin that brings a `helper`");
    return false;
  }
  return true;
}

function checkSetting(f: Findings, key: string, s: Record<string, unknown>, hasHost: boolean, all: Record<string, unknown>, bundled: boolean): void {
  const at = ["settings", key];
  const type = s.type as string;
  const options = Array.isArray(s.options) ? s.options.map((o) => (typeof o === "string" ? o : isObject(o) && (typeof o.value === "string" || typeof o.value === "number") ? String(o.value) : "")) : undefined;
  if (type === "enum" && (!options || options.length === 0)) f.error("plugin", "setting_options", at, "an `enum` setting needs `options`");
  if (type === "secret" && s.hidden === true) f.error("plugin", "setting_hidden_secret", [...at, "hidden"], "a secret can't be hidden: the person enters it in the key dialog, so Settings must list it");
  if (type !== "enum" && s.options !== undefined) f.warn("setting_options", at, "`options` applies only to an `enum` setting");
  if (s.choices !== undefined && type !== "string") f.warn("setting_options", at, "`choices` applies only to a `string` setting");
  if (s.choices !== undefined && !hasHost) f.error("plugin", "handler_needs_host", [...at, "choices"], "`choices` names a handler of `host.entry`, and the plugin has no `host`");
  if (type !== "number" && (s.min !== undefined || s.max !== undefined)) f.warn("setting_range", at, "`min` and `max` apply only to a `number` setting");
  const perBot = (x: unknown) => isObject(x) && (x.scope === "bot" || x.scope === "bot-device");
  if (s.about !== undefined && !perBot(s)) f.warn("setting_about", at, "`about` applies only to a setting of scope `bot` or `bot-device`");
  if (s.about === "portrait" && !(type === "string" && s.scope === "bot" && s.hidden === true && s.dependsOn !== undefined)) f.warn("setting_portrait", at, "`about: \"portrait\"` applies only to a `hidden` `string` of scope `bot` that names in `dependsOn` what it is a picture of");
  if (s.dependsOn !== undefined && !(perBot(s) && perBot(all[s.dependsOn as string]))) f.warn("setting_depends_on", at, "`dependsOn` names another setting of this plugin, and both are of scope `bot` or `bot-device`");
  if (s.userOnly === true && !(type === "boolean" && (s.scope === "device" || s.scope === "bot-device") && s.default !== true)) f.error("plugin", "setting_user_only", at, "`userOnly` is for a `boolean` setting of scope `device` or `bot-device` that isn't on by default: one that syncs would be switched on from another device");
  if (s.page !== undefined && !bundled) f.warn("setting_page_bundled_only", [...at, "page"], "only a setting of the plugins MOSS ships can say on which page of Settings it stands; yours is on your plugin's own page");
  if (s.page !== undefined && perBot(s)) f.warn("setting_page", at, "`page` applies only to a setting of scope `account` or `device`");
  if (s.default === undefined) return;
  if (type === "secret") {
    f.error("plugin", "setting_secret_default", [...at, "default"], "a secret has no default: secrets go to the credential store only");
    return;
  }
  const d = s.default;
  const ok = type === "number" ? typeof d === "number" && (typeof s.min !== "number" || d >= s.min) && (typeof s.max !== "number" || d <= s.max)
    : type === "boolean" ? typeof d === "boolean"
    : type === "enum" ? typeof d === "string" && (options ?? []).includes(d)
    : typeof d === "string";
  if (!ok) f.error("plugin", "setting_default", [...at, "default"], `the default doesn't fit a \`${shown(type)}\` setting`);
}

/** A declaration as JSON with sorted keys, to tell one spot's repeats apart. */
function canonicalDecl(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalDecl).join(",")}]`;
  if (v !== null && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalDecl((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** Checks a point declaration (§5.4): names, the prefix rule, well-known declarations and who may declare a spot. */
function checkDeclares(f: Findings, topId: string | undefined, declares: unknown, by: Seg[], declarer: { ui?: Record<string, unknown> }, refuses: Exclude<Refuses, "none">, seen: Map<string, string>, out: DeclaredPoint[]): void {
  if (!isObject(declares)) return;
  for (const [name, d] of Object.entries(declares)) {
    if (!isObject(d)) continue;
    const at = [...by, "declares", name];
    if (!POINT_NAME_RE.test(name)) {
      f.error(refuses, "point_name", at, `"${name}" is not a point name`);
      continue;
    }
    if (CORE_POINT_NAMES.has(name)) {
      f.error(refuses, "point_declares_core", at, `"${name}" is one of the core's points; no plugin declares it`);
      continue;
    }
    if (isPlatformDataPoint(name)) {
      f.error(refuses, "point_declares_core", at, `"${name}" is the platform's point (the core reads it); no plugin declares it, a plugin fills it`);
      continue;
    }
    const wellKnown = WELL_KNOWN_POINT_NAMES.has(name);
    const spot = d.props !== undefined;
    if (wellKnown) {
      const s = spotInfo(name);
      const dp = dataPointInfo(name);
      const shape = s?.shape ?? dp?.shape;
      if (d.shape !== shape || spot !== (s !== undefined)) {
        f.error(refuses, "point_declares_well_known", at, `"${name}" is a well-known name; declare it with the catalog's declaration (a ${s ? "UI spot" : "point"}, ${shape})`);
        continue;
      }
    } else if (topId === undefined || !name.startsWith(`${topId}.`)) {
      f.error(refuses, "point_name", at, `a new point's name starts with the plugin's id and a dot ("${topId ?? "<id>"}.…")`);
      continue;
    } else if (!spot && !DOTTED_POINT_NAME_RE.test(name)) {
      f.error(refuses, "point_name", at, "a point filled with a `contributes` key has a dot in its name");
      continue;
    }
    if (spot && !(declarer.ui && typeof declarer.ui.component === "string")) {
      f.error(refuses, "spot_declarer", at, "a UI spot (a declaration with `props`) is declared only by a `ui` entry with a `component`");
      continue;
    }
    // One at a time (§5.4): Settings' picker is titled by the point's own title, and a single point takes one filler
    // already. A well-known name's comes from the catalog, whatever the declarer wrote.
    if (!wellKnown && d.oneAtATime === true) {
      if (d.shape === "single") {
        f.error(refuses, "point_one_single", [...at, "oneAtATime"], `"${name}" is a single point, which takes one filler already; oneAtATime is for a list or keyed point`);
        continue;
      }
      // A UI spot draws every filler (\`Spot\`): one drawn at a time isn't the app's yet, so a spot can't say it.
      if (spot) {
        f.error(refuses, "point_one_spot", [...at, "oneAtATime"], `"${name}" is a UI spot, which draws every filler; oneAtATime is for a data point (your component reads \`points.active\` and draws the one)`);
        continue;
      }
      if (d.title === undefined) {
        f.error(refuses, "point_one_title", [...at, "title"], `"${name}" takes one filler at a time: give it a title, which Settings' picker shows ("Voice", "Stage")`);
        continue;
      }
    }
    // Files that come with each entry (`files`): each names a top-level field of `fields` whose format is `path`.
    if (isObject(d.files)) {
      const props = isObject(d.fields) && isObject(d.fields.properties) ? d.fields.properties : {};
      const wrong = Object.keys(d.files).filter((k) => !(isObject(props[k]) && (props[k] as Record<string, unknown>).format === "path"));
      if (wrong.length > 0) {
        f.error(refuses, "point_files", [...at, "files"], `\`files\` names the entry fields whose files come along; ${wrong.map((k) => `"${k}"`).join(", ")} ${wrong.length === 1 ? "isn't a field" : "aren't fields"} of \`fields\` with format \`path\``);
        continue;
      }
      // A kind is inert data: an extension that names a page, a script, a style, SVG or wasm is refused, whatever type it
      // is given (the app would serve it inert anyway; the declaration says what it means).
      const active = Object.values(d.files).flatMap((spec) => (isObject(spec) && Array.isArray(spec.kinds) ? spec.kinds : []))
        .flatMap((k) => (isObject(k) && Array.isArray(k.ext) ? k.ext : [])).filter((e) => typeof e === "string" && ACTIVE_EXTENSIONS.test(e));
      if (active.length > 0) {
        f.error(refuses, "point_files", [...at, "files"], `a point's files are inert data; ${[...new Set(active)].join(", ")} would be a page, a script, a style, SVG or wasm`);
        continue;
      }
    }
    const where = jsonPointer(at);
    // A UI spot may be declared on several of a plugin's entries (lane F: its panel and its Files view both declare
    // `file.preview`), each a place the spot shows, all with the same declaration; any other point is declared once.
    const key = spot ? `${name}\u0000${canonicalDecl(d)}` : undefined;
    if (seen.has(name) && !(spot && seen.get(`${name}\u0000spot`) === key)) {
      f.error(refuses, "point_duplicate", at, `"${name}" is declared twice (also at ${seen.get(name)})${spot ? " with another declaration" : ""}`);
      continue;
    }
    // A data point of the plugin's own that names no fields: its declarer reads each contributor's whole entry value
    // (`points.entries` narrows an entry to the declared `fields.properties` only when there are some).
    if (!spot && !wellKnown && !(isObject(d.fields) && isObject(d.fields.properties) && Object.keys(d.fields.properties).length > 0)) {
      f.warn("point_fields", [...at, "fields"], `"${name}" names no fields (\`fields.properties\`): its declarer reads whatever each contributor's entry holds; name the fields it reads`);
    }
    if (!seen.has(name)) seen.set(name, where);
    if (key !== undefined) seen.set(`${name}\u0000spot`, key);
    out.push({ name, by: by.length === 1 ? String(by[0]) : by.slice(1).join("/"), shape: d.shape as PointDecl["shape"], spot, wellKnown });
  }
}

/** The fields a download entry has (`DownloadSchema`). */
const DOWNLOAD_FIELDS: ReadonlySet<string> = new Set(["url", "sha256", "size", "unpack", "root", "title", "platform"]);
const PLATFORMS: readonly string[] = ["darwin-arm64", "windows-x64", "linux-x64", "linux-arm64"];

/** Why a download's `url` isn't one the engine fetches (https only, no user name or password, no fragment), or null. */
export function downloadUrlProblem(raw: string): string | null {
  if (raw.length > 4096 || /\s/.test(raw)) return "not a URL";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (u.protocol !== "https:") return "not https";
  // An empty user name (`https://@host/`) parses to none: the authority is read as written too.
  if (u.username !== "" || u.password !== "" || (raw.slice("https://".length).split(/[/?#]/)[0] ?? "").includes("@")) return "it carries a user name or password";
  if (raw.includes("#")) return "it has a fragment";
  if (u.hostname === "") return "it has no host";
  return null;
}

/** The file name an `unpack: "none"` download is kept under: its URL's last path segment, decoded; or undefined when
 *  that isn't a plain file name (empty, a dot file, `..`, a separator or a control character). */
export function downloadFileName(raw: string): string | undefined {
  let name: string;
  try {
    const path = new URL(raw).pathname;
    name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  } catch {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  if (name === "" || name.length > 255 || name.startsWith(".") || /[\/\\:\u0000-\u001f\u007f]/.test(name)) return undefined;
  return name;
}

/** A download's `root` as a folder path inside the archive (`/`-separated, no leading or trailing `/`), or undefined
 *  when it isn't one (absolute, `..`, `.`, an empty part, a backslash or a control character). */
export function downloadRoot(raw: string): string | undefined {
  const p = raw.replace(/\/+$/, "");
  // eslint-disable-next-line no-control-regex
  if (p === "" || p.length > 1024 || p.startsWith("/") || /^[A-Za-z]:/.test(p) || /[\\\u0000-\u001f\u007f]/.test(p)) return undefined;
  const parts = p.split("/");
  if (parts.length > 32 || parts.some((x) => x === "" || x === "." || x === "..")) return undefined;
  return p;
}

/** `downloads` (`DownloadSchema`): a top-level plugin's, or a child of MOSS's own's, at most `DOWNLOADS_MAX`, each field checked, each
 *  refusal by its own code. Every one refuses the plugin: a plugin that relies on a download it can't have would never work. */
function checkDownloads(f: Findings, raw: unknown, refusedChild: boolean): void {
  if (refusedChild) {
    f.error("plugin", "downloads_child", ["downloads"], "only a top-level plugin (or a child of MOSS's own) names downloads; move them to the top plugin");
    return;
  }
  if (!isObject(raw)) {
    f.error("plugin", "downloads_not_object", ["downloads"], "`downloads` is an object of downloads by name");
    return;
  }
  const names = Object.keys(raw);
  // At most 8 on any one platform (an entry with no `platform` counts for every one), 32 in all.
  if (names.length > DOWNLOADS_TOTAL_MAX) f.error("plugin", "downloads_too_many", ["downloads"], `a plugin names at most ${DOWNLOADS_TOTAL_MAX} downloads; this one names ${names.length}`);
  else {
    for (const p of PLATFORMS) {
      const on = names.filter((n) => isObject(raw[n]) && downloadIsFor(raw[n] as { platform?: unknown }, p)).length;
      if (on > DOWNLOADS_MAX) {
        f.error("plugin", "downloads_too_many", ["downloads"], `a plugin offers at most ${DOWNLOADS_MAX} downloads on one platform; this one offers ${on} on ${p}`);
        break;
      }
    }
  }
  for (const name of names) {
    const at = ["downloads", name];
    if (!DOWNLOAD_NAME_RE.test(name)) f.error("plugin", "download_name_invalid", at, `"${name.slice(0, 64)}" isn't a download name: a lowercase letter, then up to 31 lowercase letters, digits and "-"`);
    const d = raw[name];
    if (!isObject(d)) {
      f.error("plugin", "download_not_object", at, "a download is an object with `url`, `sha256`, `size` and `unpack`");
      continue;
    }
    for (const k of Object.keys(d)) if (!DOWNLOAD_FIELDS.has(k)) f.error("plugin", "download_field_unknown", [...at, k], `a download has no field \`${k.slice(0, 64)}\``);
    const url = d.url;
    const urlProblem = typeof url === "string" ? downloadUrlProblem(url) : "missing";
    if (urlProblem !== null) f.error("plugin", "download_url_invalid", [...at, "url"], `\`url\` is an https URL with no user name, password or fragment (${urlProblem})`);
    if (typeof d.sha256 !== "string" || !DOWNLOAD_SHA256_RE.test(d.sha256)) f.error("plugin", "download_sha256_invalid", [...at, "sha256"], "`sha256` is the archive's SHA-256: 64 lowercase hex digits");
    if (typeof d.size !== "number" || !Number.isInteger(d.size) || d.size < 1 || d.size > DOWNLOAD_MAX_BYTES) {
      f.error("plugin", "download_size_invalid", [...at, "size"], `\`size\` is the archive's exact size in bytes, a whole number from 1 to ${DOWNLOAD_MAX_BYTES} (256 MiB)`);
    }
    const unpack = d.unpack;
    if (typeof unpack !== "string" || !(DOWNLOAD_UNPACK as readonly string[]).includes(unpack)) {
      f.error("plugin", "download_unpack_invalid", [...at, "unpack"], `\`unpack\` is one of ${DOWNLOAD_UNPACK.map((u) => `"${u}"`).join(", ")}`);
    }
    if (d.root !== undefined) {
      if (unpack === "none") f.error("plugin", "download_root_invalid", [...at, "root"], "a download that isn't unpacked (`unpack: \"none\"`) has no `root`");
      else if (typeof d.root !== "string" || downloadRoot(d.root) === undefined) f.error("plugin", "download_root_invalid", [...at, "root"], "`root` is a folder inside the archive: a relative path with `/`, no `..`, `.` or empty part");
    }
    if (unpack === "none" && typeof url === "string" && urlProblem === null && downloadFileName(url) === undefined) {
      f.error("plugin", "download_file_name_invalid", [...at, "url"], "a download that isn't unpacked is kept under its URL's last path segment, which must be a plain file name");
    }
    if (d.platform !== undefined) {
      const list = Array.isArray(d.platform) ? d.platform : [d.platform];
      if (list.length === 0 || list.length > PLATFORMS.length || list.some((p) => typeof p !== "string" || !PLATFORMS.includes(p)) || new Set(list).size !== list.length) {
        f.error("plugin", "download_platform_invalid", [...at, "platform"], `\`platform\` is one of ${PLATFORMS.map((p) => `"${p}"`).join(", ")}, or a list of them`);
      }
    }
    if (d.title !== undefined && !TextField.safeParse(d.title).success) f.error("plugin", "download_title_invalid", [...at, "title"], "`title` is text: a string, or translations with English");
  }
}

/** The report of a plugin refused before its manifest could be read. */
export function refusedReport(issues: ValidationIssue[], id?: string, namespace?: string): ManifestReport {
  return {
    ok: false, id, namespace, manifest: undefined, class: "data", contributions: [], declares: [], networkHosts: [], dynamicHosts: false,
    helperPermissions: [], capabilities: [], toolNames: [], settings: [], fetchesCode: [], readOnlyTools: [], containedTools: [], webTools: [], envSecrets: [], ownPrograms: false, hostPrograms: false, outside: { programs: [], read: [], servers: [], spawns: [] }, addons: false, adult: false, bot: false, restylesCards: false, issues,
  };
}

/** Validates one `moss.json`, given as text (JSON with comments) or as parsed JSON. */
export function validateManifest(input: unknown, opts: ValidateOptions = {}): ManifestReport {
  const f = new Findings(opts.file ?? MANIFEST_FILE);
  const empty = (): ManifestReport => refusedReport(f.list);

  let raw = input;
  if (typeof input === "string") {
    const parsed = parseJsonc(input);
    if (!parsed.ok) {
      f.error("plugin", "jsonc", [], `not JSON: ${parsed.error.message} (line ${parsed.error.line}, column ${parsed.error.column})`);
      return empty();
    }
    raw = parsed.value;
  }
  if (!isObject(raw)) {
    f.error("plugin", "schema", [], "the manifest is not a JSON object");
    return empty();
  }

  // The format comes first: a newer one is refused with "needs a newer MOSS" (§5.1).
  const format = raw.manifest;
  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) {
    f.error("plugin", "manifest_format", ["manifest"], `\`manifest\` must be ${FORMATS.manifest}`);
    return empty();
  }
  if (format > FORMATS.manifest) {
    f.error("plugin", "needs_newer_moss", ["manifest"], `manifest format ${format} needs a newer MOSS (this one reads format ${FORMATS.manifest})`);
    return empty();
  }

  // The envelope: everything but `contributes`.
  const { contributes: rawContributes, ...top } = raw;
  // `downloads` is checked field by field below, each refusal named (`checkDownloads`), not by the schema's words.
  const { downloads: _downloads, ...withoutDownloads } = top;
  const topParsed = ManifestSchema.omit({ contributes: true, downloads: true }).safeParse(withoutDownloads);
  if (!topParsed.success) schemaFindings(f, "plugin", topParsed.error, []);

  const isChild = opts.parent !== undefined;
  const folder = opts.folderName;
  const declaredId = typeof top.id === "string" ? top.id : undefined;
  let id: string | undefined;
  let namespace: string | undefined;
  if (isChild) {
    if (declaredId !== undefined) f.error("plugin", "child_id", ["id"], "a child takes its id from its folder; leave `id` out");
    if (top.namespace !== undefined) f.error("plugin", "namespace_child", ["namespace"], "a child shares its top-level plugin's namespace");
    if (top.version !== undefined) f.warn("version_child", ["version"], "a child inherits its top-level plugin's version; this one is ignored");
    if (top.adult !== undefined) f.error("plugin", "adult_child", ["adult"], "`adult` covers the whole tree; set it on the top-level plugin");
    if (folder !== undefined && !isPluginId(folder)) f.error("plugin", "child_folder", [], `the folder "${folder}" is not a plugin id`);
    id = folder !== undefined ? `${opts.parent!.id}/${folder}` : undefined;
    namespace = opts.parent!.namespace;
  } else {
    if (declaredId === undefined) f.error("plugin", "id_missing", ["id"], "a top-level plugin needs an `id`, equal to its folder's name");
    else if (folder !== undefined && declaredId !== folder) {
      f.error("plugin", "id_mismatch", ["id"], `the folder is "${folder}" but the id is "${declaredId}"; rename the folder to its id`);
    }
    if (top.enabledByDefault !== undefined) f.error("plugin", "enabled_by_default_top", ["enabledByDefault"], "`enabledByDefault` is for child plugins");
    id = declaredId;
    namespace = typeof top.namespace === "string" ? top.namespace : declaredId;
  }
  const topId = isChild ? opts.parent!.id : declaredId;
  if (!opts.bundled) {
    if (!isChild && (declaredId === BUNDLED_ROOT_PLUGIN || declaredId === BUNDLED_BOT_PLUGIN)) {
      f.error("plugin", "id_reserved", ["id"], `"${declaredId}" is one of the plugins MOSS ships`);
    }
    if (namespace === BUNDLED_ROOT_PLUGIN) f.error("plugin", "namespace_reserved", ["namespace"], "the namespace `moss` is reserved for the plugins MOSS ships");
  }
  // A plugin named like a reserved title would label its tab with it (#179's review): "Needs you" and "MOSS" are
  // MOSS's own (lane G's ask).
  if (topId !== BUNDLED_ROOT_PLUGIN && typeof top.name === "string" && isReservedPluginName(top.name)) {
    f.error("plugin", "name_reserved", ["name"], `"${top.name}" is a name only MOSS's own plugins have`);
  }

  // "Not available in this build yet" is MOSS's word about its own plugins: another plugin can't wear it (it would
  // read as MOSS's own state, and the plugin's author would expect it to stop a plugin the registry would start).
  if (top.availability !== undefined && topId !== BUNDLED_ROOT_PLUGIN) {
    f.error("plugin", "availability_bundled_only", ["availability"], "only the plugins MOSS ships can be marked not available yet");
  }

  // A top plugin, or a child of MOSS's own plugins, may run programs and name downloads (the card that says so is the
  // top plugin's; MOSS's own children have none of their own). Any other child may do neither.
  const mayRunPrograms = !isChild || opts.parent!.id === BUNDLED_ROOT_PLUGIN;
  if (top.downloads !== undefined) checkDownloads(f, top.downloads, !mayRunPrograms);

  const capabilities = Array.isArray(top.capabilities) ? top.capabilities.filter((c): c is string => typeof c === "string") : [];
  capabilities.forEach((c, i) => {
    const retired = retiredCapability(c);
    if (retired !== undefined) f.error("plugin", "capability_retired", ["capabilities", i], retiredMessage(retired));
    else if (!isCapability(c)) f.error("plugin", "capability_unknown", ["capabilities", i], `"${c}" is not a capability (see the catalog)`);
    else if (c === "approvals.all" && !capabilities.includes("approvals")) f.error("plugin", "capability_needs", ["capabilities", i], "`approvals.all` needs `approvals` too");
    else if (capabilities.indexOf(c) !== i) f.warn("capability_duplicate", ["capabilities", i], `"${c}" is listed twice`);
  });

  if (isObject(top.settings)) for (const [k, s] of Object.entries(top.settings)) if (isObject(s)) checkSetting(f, k, s, isObject(top.host), top.settings, opts.bundled === true);
  // A helper (§5.2): a macOS app in the plugin's tree that the engine starts through Launch Services and supervises,
  // which holds the OS permissions its plugin's programs need. macOS only, top-level only, and spoken to over the socket
  // the engine names (`--socket`): an app Launch Services starts has no pipes to anyone.
  const helperOf = checkHelper(f, top.helper, {
    id, parent: opts.parent?.id, host: isObject(top.host) ? top.host : undefined,
    stdio: isObject(rawContributes) && isObject(rawContributes.mcpServers) && Object.values(rawContributes.mcpServers).some((s) => isObject(s) && s.type === "stdio"),
    bundled: opts.bundled === true,
  });
  const helperApp = helperOf?.app;
  const botCode = checkBotCode(f, top.botCode);
  // A host half runs under Bun, where MOSS's load guard holds it to its folder (#234's check 3, the controller's
  // ruling). Bun runs Node-style code (`node:` modules, npm packages), and a program of its own runs from a host half
  // with `host.programs` or as a `stdio` server, which the OK covers. Node isn't supported for any plugin: MOSS's own
  // cloud model plugins run on Bun in a process of their own too (lane A's code adapters).
  if (isObject(top.host) && top.host.runtime === "node") {
    f.error("plugin", "host_runtime_node", ["host", "runtime"], "node is not supported: a plugin's host runs under Bun, which runs Node-style code (`node:` modules, npm packages), so leave out `runtime`; a program of its own runs with `host.programs` (in a process of its own) or as a `stdio` server");
  }

  // A host half that runs programs does so from a process of its own, whose fence is its alone (the coordinator's
  // ruling): a worker shares its process, and its fence, with the plugin host's other workers.
  if (isObject(top.host) && hostProgramsDeclared(top.host.programs) && top.host.process !== "own") {
    f.error("plugin", "host_programs_own_process", ["host", "programs"], "a host half that runs programs runs in a process of its own: add `\"process\": \"own\"` beside it");
  }
  // The OK card that says so is the top plugin's: a child's host may not run programs, unless it is a child of MOSS's
  // own plugins (it has no card of its own, as a helper's rule: `checkHelper`). `mayRunPrograms` is set above.
  if (!mayRunPrograms && isObject(top.host) && hostProgramsDeclared(top.host.programs)) {
    f.error("plugin", "host_programs_top_only", ["host", "programs"], "only a top-level plugin's host runs programs; move it to the top plugin");
  }
  // P5: programs and folders of the user's outside the sandbox, each named (the OK card lists them). A top-level
  // plugin's, whose card names them; or a child of the app's own trees (`opts.bundled`, the staged copy's mark, never an
  // id), which has no card of its own: the build's copy judges such a child alone as running outside, its siblings' tools
  // as their manifests say (the core's `treeRunsOutside`).
  const outsideField = isObject(top.host) && isObject(top.host.outside) ? top.host.outside : undefined;
  if (outsideField !== undefined && isChild && opts.bundled !== true) {
    f.error("plugin", "outside_top_only", ["host", "outside"], "only a top-level plugin names programs and folders outside its sandbox; move it to the top plugin");
  }
  // Its own process: the folders it reads go in that process's fence alone, never a shared one's.
  if (outsideField !== undefined && isObject(top.host) && top.host.process !== "own") {
    f.error("plugin", "outside_own_process", ["host", "outside"], "a host half that names programs or folders outside its sandbox runs in a process of its own: add `\"process\": \"own\"` beside it");
  }
  if (outsideField !== undefined) {
    (Array.isArray(outsideField.programs) ? outsideField.programs as unknown[] : []).forEach((p, i) => {
      if (typeof p === "string" && (p.startsWith(DOWNLOAD_PROGRAM_PREFIX) || p.startsWith(STAGED_PROGRAM_PREFIX))) return; // a download's or the build's file: outsideServerProblems below
      if (typeof p !== "string" || !outsideProgramOk(p)) f.error("plugin", "outside_program_invalid", ["host", "outside", "programs", i], `"${shown(p)}" isn't a program: a name found on the PATH (letters, digits, ".", "_", "+", "-") or an absolute path, with no ".."`);
    });
    (Array.isArray(outsideField.read) ? outsideField.read as unknown[] : []).forEach((p, i) => {
      if (typeof p !== "string" || !outsideFolderOk(p)) f.error("plugin", "outside_folder_invalid", ["host", "outside", "read", i], `"${shown(p)}" isn't a folder it may read: "~/" and a folder, or an absolute path below the disk's top folders (not "/Users" or "/Volumes" themselves, nothing under "/System"), with no ".."; never the whole home or the whole disk`);
    });
    (Array.isArray(outsideField.write) ? outsideField.write as unknown[] : []).forEach((p, i) => {
      const why = outsideWriteProblem(p);
      if (why !== undefined) f.error("plugin", "outside_write_invalid", ["host", "outside", "write", i], why);
    });
    // Its download programs (`download:<name>/<path>`, in `programs` and `servers`) and its servers (`servers`).
    const downloadNames = isObject(top.downloads) ? Object.keys(top.downloads) : [];
    for (const problem of outsideServerProblems(outsideField as { programs?: unknown[]; servers?: unknown[]; spawns?: unknown[] }, downloadNames, (p) => outsideProgramOk(p), { bundled: opts.bundled === true })) {
      f.error("plugin", problem.code, ["host", "outside", ...problem.path], problem.message);
    }
  }

  // The same for a `stdio` server's own folders: the top plugin's card is the only one that names them.
  if (isObject(rawContributes) && isObject(rawContributes.mcpServers)) {
    for (const [name, sv] of Object.entries(rawContributes.mcpServers)) {
      const list = isObject(sv) && isObject(sv.outside) && Array.isArray(sv.outside.write) ? sv.outside.write as unknown[] : undefined;
      if (list === undefined) continue;
      if (isChild && opts.bundled !== true) f.error("plugin", "outside_top_only", ["contributes", "mcpServers", name, "outside"], "only a top-level plugin names folders outside its sandbox; move the server to the top plugin");
      list.forEach((p, i) => {
        const why = outsideWriteProblem(p);
        if (why !== undefined) f.error("plugin", "outside_write_invalid", ["contributes", "mcpServers", name, "outside", "write", i], why);
      });
    }
  }

  // A built plugin (`built: true`) names JavaScript modules only: TypeScript would mean the build didn't run.
  if (top.built === true && opts.bundled !== true) {
    f.error("plugin", "built_not_bundled", ["built"], "only the plugins MOSS ships are built by its release; this plugin can't say it is");
  }
  if (top.built === true) {
    const js = (p: unknown) => typeof p !== "string" || /\.(?:js|mjs)$/.test(p);
    if (isObject(top.host) && !js(top.host.entry)) f.error("plugin", "built_entry", ["host", "entry"], `a built plugin's host entry is a .js module, not "${shown(top.host.entry)}"`);
    if (isObject(top.client) && !js(top.client.entry)) f.error("plugin", "built_entry", ["client", "entry"], `a built plugin's client entry is a .js module, not "${shown(top.client.entry)}"`);
    const figures = isObject(top.contributes) && Array.isArray(top.contributes.figures) ? (top.contributes.figures as unknown[]) : [];
    figures.forEach((e, i) => { if (isObject(e) && !js(e.page)) f.error("plugin", "built_entry", ["contributes", "figures", i, "page"], `a built plugin's page is a .js module, not "${shown(e.page)}"`); });
  }

  // Paths stay inside the folder (§5.9), lexically.
  const refusedPaths = new Set<string>();
  for (const p of collectPaths(raw)) {
    const problem = manifestPathProblem(p.value, p.glob);
    if (problem) {
      f.error(p.refuses, "path_escape", p.path, `"${p.value}" has ${problem}; paths are relative to the plugin folder, with /`);
      refusedPaths.add(jsonPointer(p.path));
    }
  }

  const endpointSettings = new Set(isObject(top.settings) ? Object.keys(top.settings) : []);
  // A model's endpoint may name the plugin's settings, never its secrets (lane A's ask, §5.9 `Model.endpoint`). Its
  // scheme and authority are written out: no userinfo, and a host that takes labels from settings follows a declared
  // `network:` host's rule (whole labels, the last two fixed, never under a shared-hosting suffix) and is one of them
  // (#187's review), so the plugin's key reaches only the hosts its OK names.
  const settingNetworkHosts = new Set(capabilities.filter((c) => c.startsWith("network:") && c.includes("${")).map((c) => c.slice("network:".length)));
  (isObject(rawContributes) && Array.isArray(rawContributes.models) ? rawContributes.models : []).forEach((model: unknown, i: number) => {
    const url = isObject(model) && isObject(model.endpoint) ? model.endpoint.baseUrl : undefined;
    if (typeof url !== "string") return;
    const at: Seg[] = ["contributes", "models", i, "endpoint", "baseUrl"];
    // Every finding here refuses the model entry: it leaves the cleaned manifest (#187's check 2).
    const refuse = (code: string, message: string) => {
      f.error("entry", code, at, message);
      refusedPaths.add(jsonPointer(at));
    };
    const authority = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1];
    if (authority === undefined) return void refuse("endpoint_host", "an endpoint starts with its scheme and host, `https://<host>/…`");
    if (authority.includes("@")) return void refuse("endpoint_host", "an endpoint's URL has no user name or password in it");
    if (!url.includes("${")) return;
    const parsed = parseInterpolation(url);
    if (!parsed.ok) return void refuse("interpolation", parsed.error);
    for (const part of parsed.parts) {
      if (part.kind === "text") continue;
      if (part.kind !== "setting") refuse("interpolation", "an endpoint names only the plugin's settings, `${setting:<key>}`");
      else if (!endpointSettings.has(part.key)) refuse("interpolation", `\${setting:${part.key}} names no setting of this plugin`);
    }
    if (!authority.includes("${")) return;
    if (parseSettingHost(authority) === null) {
      return void refuse("endpoint_host", "a host from the plugin's settings takes whole labels, keeps its last two labels fixed, and is never under a shared-hosting suffix");
    }
    if (!settingNetworkHosts.has(authority)) {
      refuse("endpoint_host", `the endpoint's host ${authority} isn't one of the plugin's \`network:\` hosts`);
    }
  });

  // contributes, key by key.
  const hasHost = isObject(top.host);
  const hasClient = isObject(top.client);
  const isBot = isObject(rawContributes) && rawContributes.bot !== undefined;
  const botName = isBot && isObject(rawContributes.bot)
    ? (typeof rawContributes.bot.name === "string" ? rawContributes.bot.name : isObject(rawContributes.bot.name) && typeof rawContributes.bot.name.en === "string" ? rawContributes.bot.name.en : undefined)
    : undefined;
  const kept: Record<string, unknown> = {};
  const declared: DeclaredPoint[] = [];
  const seenDecl = new Map<string, string>();
  if (isObject(top.host)) checkDeclares(f, topId, top.host.declares, ["host"], {}, "plugin", seenDecl, declared);

  const refusedPathUnder = (at: Seg[]) => {
    const prefix = jsonPointer(at);
    for (const p of refusedPaths) if (p === prefix || p.startsWith(`${prefix}/`)) return true;
    return false;
  };

  if (rawContributes !== undefined && !isObject(rawContributes)) {
    f.error("plugin", "schema", ["contributes"], "`contributes` must be an object");
  } else if (isObject(rawContributes)) {
    for (const [key, value] of Object.entries(rawContributes)) {
      const at: Seg[] = ["contributes", key];
      if ((CORE_CONTRIBUTION_KEYS as string[]).includes(key)) {
        const result = checkCoreContribution(f, key as CoreContributionKey, value, at, { hasHost, hasClient, hasHelper: helperOf !== undefined, isBot, botName, topId, capabilities, id, namespace, bundled: opts.bundled === true, seenDecl, declared, refusedPathUnder });
        if (result !== undefined) kept[key] = result;
      } else if (DOTTED_POINT_NAME_RE.test(key)) {
        const result = checkPluginPointValue(f, key, value, at, { hasHost });
        if (result !== undefined) kept[key] = result;
      } else {
        f.error("contribution", "unknown_contribution", at, `"${key}" is no point; a point another plugin declares has a dot in its name`);
      }
    }
  }

  // A bot's theme is one of this plugin's own themes (§5.9); a typo never refuses the bot, whose tab then uses the
  // base theme.
  if (isObject(kept.bot) && typeof kept.bot.theme === "string") {
    const themes = Array.isArray(kept.themes) ? (kept.themes as { id: string }[]).map((t) => t.id) : [];
    if (!themes.includes(kept.bot.theme)) f.warn("theme_ref", ["contributes", "bot", "theme"], `"${kept.bot.theme}" is none of this plugin's themes; the tab uses the base theme`);
  }

  // A bot's voice was once set here: an older bot still loads, the field ignored (a plugin gives its bot a default voice
  // on MOSS Voice's point instead).
  if (isObject(kept.bot) && kept.bot.voice !== undefined) {
    f.warn("bot_voice", ["contributes", "bot", "voice"], "a bot's voice is no longer set here and this is ignored; give your bot a default voice with `moss.voice.defaults` (MOSS Voice's point), which the user's own choice overrides");
    delete (kept.bot as Record<string, unknown>).voice;
  }

  // A bot's own figure was once set here (`contributes.bot.avatar`): an older bot still loads, the field ignored, and the
  // warning says where a figure goes now (an avatar pack).
  if (isObject(kept.bot) && kept.bot.avatar !== undefined) {
    f.warn("bot_avatar_retired", ["contributes", "bot", "avatar"], `${retiredMessage(RETIRED_BOT_AVATAR)}; this is ignored`);
    delete (kept.bot as Record<string, unknown>).avatar;
  }

  // A bot's tab layout was once set here (`contributes.bot.layout`): an older bot still loads, the field ignored (a bot has
  // no tab in MOSS Code's window).
  if (isObject(kept.bot) && kept.bot.layout !== undefined) {
    f.warn("bot_layout_retired", ["contributes", "bot", "layout"], `${retiredMessage(RETIRED_TAB_LAYOUT)}; this is ignored`);
    delete (kept.bot as Record<string, unknown>).layout;
  }

  // What it fills that nothing shows any more: accepted, and said once.
  const spots = Array.isArray(kept.ui) ? kept.ui.map((e) => (isObject(e) ? e.spot : undefined)) : [];
  const unshown = [...UNSHOWN_POINTS].filter((name) => spots.includes(name) || kept[name] !== undefined);
  if (unshown.length > 0) f.warn("point_unshown", spots.includes(unshown[0]) ? ["contributes", "ui", spots.indexOf(unshown[0]), "spot"] : ["contributes", unshown[0]!], unshownMessage(unshown));

  // Tool names are unique within a top-level plugin and contain no `__` (§5.9, §6.7).
  const toolNames: string[] = [];
  if (isObject(kept.mcpServers)) for (const [server, m] of Object.entries(kept.mcpServers)) {
    const key = isObject(m) ? m.preloadWith : undefined, own = typeof key === "string" && isObject(top.settings) ? top.settings[key] : undefined;
    if (key !== undefined && !(isObject(own) && (own.scope === "bot" || own.scope === "bot-device"))) f.warn("mcp_preload_with", ["contributes", "mcpServers", server, "preloadWith"], "`preloadWith` names one of this plugin's settings of scope `bot` or `bot-device`");
  }
  if (isObject(kept.mcpServers) && namespace !== undefined) {
    const seenTools = new Map<string, string>();
    for (const [server, s] of Object.entries(kept.mcpServers)) {
      if (!isObject(s) || !isObject(s.tools)) continue;
      for (const tool of Object.keys(s.tools)) {
        if (tool === "*") continue;
        const wire = toolWireName(namespace, tool);
        if (seenTools.has(wire)) f.error("plugin", "tool_duplicate", ["contributes", "mcpServers", server, "tools", tool], `${wire} is also a tool of ${seenTools.get(wire)}`);
        else seenTools.set(wire, server);
        toolNames.push(wire);
      }
    }
  }

  const contributes = kept as NonNullable<Manifest["contributes"]>;
  const manifestOut = { ...(topParsed.success ? topParsed.data : (top as Record<string, unknown>)), ...(top.downloads !== undefined ? { downloads: top.downloads } : {}), ...(rawContributes !== undefined ? { contributes } : {}) } as Manifest;
  const klass = classify(manifestOut);

  // engines.moss is required when the plugin has code, and must take in this app's plugin API (§5.1).
  const engines = isObject(top.engines) && typeof top.engines.moss === "string" ? top.engines.moss : undefined;
  const apiVersion = opts.apiVersion ?? PLUGIN_API_VERSION;
  if (engines === undefined) {
    if (klass === "code") f.error("plugin", "engines_missing", ["engines"], "a plugin with code needs `engines.moss`, the plugin-API range it was written for");
  } else if (!isRange(engines)) {
    f.error("plugin", "engines_range", ["engines", "moss"], `"${engines}" is not a semver range`);
  } else if (!satisfies(apiVersion, engines)) {
    f.error("plugin", "engines_excludes_api", ["engines", "moss"], `needs plugin API ${engines}; this MOSS has ${apiVersion}`);
  }
  if (top.platforms !== undefined && klass !== "code") f.warn("platforms_no_code", ["platforms"], "`platforms` limits where code runs, and this plugin has none");

  const hosts = new Set<string>();
  let dynamicHosts = false;
  const settingKeys = new Set(isObject(top.settings) ? Object.keys(top.settings) : []);
  capabilities.forEach((c, i) => {
    const p = parseCapability(c);
    if (p?.kind !== "network") return;
    hosts.add(`${p.wildcard ? "*." : ""}${p.host}${p.port !== undefined ? `:${p.port}` : ""}`);
    if (!p.settings) return;
    dynamicHosts = true;
    for (const key of p.settings) if (!settingKeys.has(key)) f.error("plugin", "interpolation", ["capabilities", i], `\${setting:${key}} names no setting of this plugin`);
  });
  // A sign-in the core runs is the moss tree's alone (lane A's ask), at the top level as in entries.
  (Array.isArray(top.auth) ? top.auth : []).forEach((a: unknown, i: number) => {
    if (isObject(a) && a.method === "core" && topId !== BUNDLED_ROOT_PLUGIN) {
      f.error("plugin", "auth_core_bundled_only", ["auth", i, "method"], "a sign-in the core runs is only for the plugins MOSS ships");
    }
  });
  for (const url of urlFields(manifestOut)) {
    const h = hostOf(url);
    if (h.dynamic) dynamicHosts = true;
    else if (h.host) hosts.add(h.host);
  }

  const fetchesCode: string[] = [];
  if (isObject(contributes.mcpServers)) {
    for (const s of Object.values(contributes.mcpServers)) {
      if (s.type === "stdio" && typeof s.command === "string" && fetchesCodeAtRunTime(s.command, s.args ?? [])) {
        fetchesCode.push([s.command, ...(s.args ?? [])].join(" "));
      }
    }
  }

  const readOnlyTools: { server: string; tools: string[]; network: boolean }[] = [];
  const containedTools: { server: string; tools: string[]; network: boolean }[] = [];
  const webTools: { server: string; search: string[]; fetch: string[]; browser?: string[] }[] = [];
  if (isObject(contributes.mcpServers)) {
    for (const [name, s] of Object.entries(contributes.mcpServers)) {
      if (Array.isArray(s.readOnly) && s.readOnly.length > 0) readOnlyTools.push({ server: name, tools: [...new Set(s.readOnly as string[])].sort(), network: serverReachesNetwork(s) });
      if (Array.isArray(s.contained) && s.contained.length > 0) containedTools.push({ server: name, tools: [...new Set(s.contained as string[])].sort(), network: serverReachesNetwork(s) });
      // One tool, one class: a tool both lists name is neither.
      const both = Array.isArray(s.readOnly) && Array.isArray(s.contained) ? (s.contained as string[]).filter((t) => (s.readOnly as string[]).includes(t)) : [];
      if (both.length > 0) f.error("plugin", "tool_in_both_lists", ["contributes", "mcpServers", name, "contained"], `${[...new Set(both)].sort().join(", ")} can't be both read-only and display-only: list each tool in one of them`);
      // The web lists (R1): how the approvals judge a call, named on the card. One tool, one class; a search needs a
      // `network:` capability, a page fetch `network:public` (the core's fetch with its web floors).
      const search = Array.isArray(s.webSearch) ? [...new Set(s.webSearch as string[])].sort() : [];
      const fetch = Array.isArray(s.webFetch) ? [...new Set(s.webFetch as string[])].sort() : [];
      // F5: the Browser tool's class, any plugin's that holds `browser`.
      const browserList = Array.isArray(s.browserTools) ? [...new Set(s.browserTools as string[])].sort() : [];
      if (search.length > 0 || fetch.length > 0 || browserList.length > 0) {
        webTools.push({ server: name, search, fetch, ...(browserList.length > 0 ? { browser: browserList } : {}) });
        const lists = [s.readOnly, s.contained, s.webSearch, s.webFetch, s.browserTools].map((l) => (Array.isArray(l) ? new Set(l as string[]) : new Set<string>()));
        const twice = [...new Set([...search, ...fetch, ...browserList])].filter((t) => lists.filter((l) => l.has(t)).length > 1);
        if (twice.length > 0) f.error("plugin", "tool_in_both_lists", ["contributes", "mcpServers", name], `${twice.join(", ")} can't be on two of readOnly, contained, webSearch, webFetch and browserTools: list each tool in one of them`);
        if (browserList.length > 0 && !capabilities.includes("browser")) f.error("plugin", "browser_tool_no_capability", ["contributes", "mcpServers", name, "browserTools"], `a Browser tool drives the MOSS Browser: the plugin needs the browser capability`);
        if (search.length > 0 && !capabilities.some((c) => c.startsWith("network:"))) f.error("plugin", "web_tool_no_network", ["contributes", "mcpServers", name, "webSearch"], `a web search tool needs a network: capability to reach its search service`);
        if (fetch.length > 0 && !capabilities.includes("network:public")) f.error("plugin", "web_tool_no_network", ["contributes", "mcpServers", name, "webFetch"], `a page-fetch tool needs network:public, the core's fetch with its web safeguards`);
      }
      // A tool offered only while the plugin holds a capability: one it declares.
      if (isObject(s.needs)) {
        for (const [tool, cap] of Object.entries(s.needs)) {
          if (typeof cap !== "string" || !capabilities.includes(cap)) f.error("plugin", "tool_needs_undeclared", ["contributes", "mcpServers", name, "needs", tool], `${tool} needs "${shown(cap)}", which this plugin doesn't declare in its capabilities`);
        }
      }
    }
  }
  // A list the OK card can't show can't be OK'd: the lines naming both lists' tools fit in READ_ONLY_OK_MAX_LINES card
  // lines together.
  const readOnlyLines = readOnlyTools.reduce((n, r) => n + readOnlyOkLines(r, false).length, 0)
    + containedTools.reduce((n, r) => n + containedOkLines(r, true).length, 0);
  if (readOnlyLines > READ_ONLY_OK_MAX_LINES) {
    f.error("plugin", "read_only_too_long", ["contributes", "mcpServers"], `the read-only and display-only tools would fill ${readOnlyLines} lines of the OK card, and at most ${READ_ONLY_OK_MAX_LINES} lines of ${OK_LINE_MAX.toLocaleString("en-US")} characters fit: list fewer or shorter names`);
  }

  // A live picture (G5): published through the plugin API, so only by the plugin's own `host` server.
  const pictureServers: string[] = [];
  if (isObject(contributes.mcpServers)) {
    for (const [name, s] of Object.entries(contributes.mcpServers)) {
      if (s.picture !== true) continue;
      if (s.type !== "host") f.error("plugin", "picture_not_host", ["contributes", "mcpServers", name, "picture"], `a live picture is published through the plugin API, so only a host server's tools publish one`);
      else pictureServers.push(name);
    }
  }

  const envSecrets: string[] = [];
  if (isObject(contributes.mcpServers)) {
    for (const [name, s] of Object.entries(contributes.mcpServers)) {
      if (s.type === "stdio" && isObject(s.env) && Object.values(s.env).some((v) => typeof v === "string" && v.includes("${secret:"))) envSecrets.push(name);
    }
  }

  const ownPrograms = helperApp !== undefined
    || (isObject(contributes.mcpServers) && Object.values(contributes.mcpServers).some((s) => s.type === "stdio"));
  const hostPrograms = mayRunPrograms && isObject(top.host) && hostProgramsDeclared(top.host.programs) && top.host.process === "own";
  const hostProgramsPicksViaFiles = hostPrograms && isObject(top.host) && hostProgramsPicksViaFilesOf(top.host.programs);
  const writes = [...new Set([
    ...(outsideField !== undefined && Array.isArray(outsideField.write) ? (outsideField.write as unknown[]) : []),
    ...(isObject(contributes.mcpServers) ? Object.values(contributes.mcpServers).flatMap((s) => (isObject(s) && isObject(s.outside) && Array.isArray(s.outside.write) ? s.outside.write as unknown[] : [])) : []),
  ].filter((p): p is string => typeof p === "string"))];
  // A display-only tool runs without a card because it reaches nothing of the person's: with a folder of theirs to change it doesn't.
  if (writes.length > 0 && containedTools.length > 0) f.error("plugin", "contained_writes_outside", ["contributes", "mcpServers"], "a plugin that writes folders outside its own has no display-only tools (`contained`): leave the list out, and its tools ask as any other's do");
  const outside = {
    programs: [...new Set(outsideField !== undefined && Array.isArray(outsideField.programs) ? (outsideField.programs as unknown[]).filter((p): p is string => typeof p === "string") : [])],
    read: [...new Set(outsideField !== undefined && Array.isArray(outsideField.read) ? (outsideField.read as unknown[]).filter((p): p is string => typeof p === "string") : [])],
    ...(writes.length > 0 ? { write: writes } : {}),
    servers: outsideServersOf(outsideField),
    spawns: outsideSpawnsOf(outsideField),
  };
  const ok = !f.refusesPlugin();
  return {
    ok,
    id,
    namespace,
    manifest: ok ? manifestOut : undefined,
    class: klass,
    contributions: Object.entries(kept).map(([point, v]) => ({ point, entries: Array.isArray(v) ? v.length : isObject(v) && point === "mcpServers" ? Object.keys(v).length : 1 })),
    declares: declared,
    networkHosts: [...hosts].sort(),
    dynamicHosts,
    helperPermissions: isObject(top.helper) && Array.isArray(top.helper.permissions) ? (top.helper.permissions as string[]) : [],
    ...(helperApp !== undefined ? { helperApp } : {}),
    ...(helperOf?.of !== undefined ? { helperOf: helperOf.of } : {}),
    ...((helperOf?.clients ?? []).length > 0 ? { helperClients: helperOf!.clients! } : {}),
    ...(botCode.length > 0 ? { botCode } : {}),
    capabilities,
    toolNames,
    settings: isObject(top.settings) ? Object.keys(top.settings) : [],
    fetchesCode,
    readOnlyTools,
    containedTools,
    webTools,
    envSecrets,
    ...(pictureServers.length > 0 ? { pictureServers: pictureServers.sort() } : {}),
    ownPrograms,
    hostPrograms,
    ...(hostProgramsPicksViaFiles ? { hostProgramsPicksViaFiles: true } : {}),
    outside,
    addons: top.addons !== undefined,
    adult: top.adult === true,
    bot: kept.bot !== undefined,
    restylesCards: capabilities.includes("approvals"),
    issues: f.list,
  };
}

/** The longest key an MCP server is served under (the registry's `SERVER_KEY_MAX`). */
export const MCP_SERVER_KEY_MAX = 64;

/** The key the registry serves a plugin's MCP server under: a bundled plugin's server keeps its own name; any other's
 *  is `<plugin id with its "/" as "-">-<name>`. The registry refuses a server whose name isn't a namespace
 *  (`NAMESPACE_RE`, so never `__`) or whose key is over `MCP_SERVER_KEY_MAX` characters. */
export function mcpServerKey(pluginId: string, name: string, bundled: boolean): string {
  return bundled ? name : `${pluginId.replace("/", "-")}-${name}`;
}

/** At author time, what the registry would refuse at install: a server name that isn't a namespace, or a key over 64
 *  characters. Unknown until the plugin's id is (a child validated without its folder's name). */
function checkServerKey(f: Findings, name: string, at: Seg[], ctx: CoreCtx): boolean {
  if (!NAMESPACE_RE.test(name)) {
    f.error("entry", "server_name", at, `"${name}" can't name a served server: use lower-case letters and digits joined by single hyphens`);
    return false;
  }
  if (ctx.id === undefined) return true;
  const key = mcpServerKey(ctx.id, name, ctx.bundled);
  if (key.length > MCP_SERVER_KEY_MAX) {
    f.error("entry", "server_key_long", at, `the server is served as "${key}", ${key.length} characters; a server key is at most ${MCP_SERVER_KEY_MAX}, so shorten the server's name`);
    return false;
  }
  return true;
}

interface CoreCtx {
  hasHost: boolean;
  hasClient: boolean;
  /** It brings a helper (§5.2): its stdio servers may name the helper's socket and data folder. */
  hasHelper: boolean;
  /** It holds a bot (`contributes.bot`): what it adds is inside the bot unless it says `"app": true` (§5.5). */
  isBot: boolean;
  /** The bot's name, for the refusals' words. */
  botName?: string | undefined;
  topId: string | undefined;
  /** This manifest's own capabilities (`window` fields and `app.tray` ask for some). */
  capabilities: readonly string[];
  id: string | undefined;
  /** The plugin's namespace (its top-level plugin's, for a child). */
  namespace: string | undefined;
  /** One of the app's own plugins (`ValidateOptions.bundled`): its MCP servers keep their names as their keys. */
  bundled: boolean;
  seenDecl: Map<string, string>;
  declared: DeclaredPoint[];
  refusedPathUnder(at: Seg[]): boolean;
}

const LIST_KEYS = new Set<CoreContributionKey>([
  "models", "skills", "agents", "agentBackends", "hooks", "commands", "triggers", "computerProviders",
  "relays", "notifiers", "companions", "figures", "themes", "locales", "ui",
  "turns",
]);

/** The field each list point's entries are unique by within one plugin (§5.1 "Entry ids"). */
const UNIQUE_BY: Partial<Record<CoreContributionKey, string>> = {
  models: "provider", agentBackends: "id", hooks: "id", commands: "name", triggers: "type",
  computerProviders: "id", relays: "id", notifiers: "id", companions: "id", figures: "id", themes: "id", locales: "lang",
  turns: "name",
};

function entrySchemaOf(key: CoreContributionKey): z.ZodType {
  const s = CORE_CONTRIBUTION_SCHEMAS[key] as unknown as { element?: z.ZodType; valueType?: z.ZodType };
  if (LIST_KEYS.has(key)) return (CORE_CONTRIBUTION_SCHEMAS[key] as unknown as z.ZodArray<z.ZodType>).element;
  if (key === "mcpServers") return (s as unknown as z.ZodRecord<z.ZodString, z.ZodType>).valueType;
  return CORE_CONTRIBUTION_SCHEMAS[key] as z.ZodType;
}

function checkCoreContribution(f: Findings, key: CoreContributionKey, value: unknown, at: Seg[], ctx: CoreCtx): unknown {
  if (LIST_KEYS.has(key)) {
    if (!Array.isArray(value)) {
      f.error("contribution", "schema", at, `\`${key}\` is a list`);
      return undefined;
    }
    const entrySchema = entrySchemaOf(key);
    const out: unknown[] = [];
    const unique = UNIQUE_BY[key];
    const seen = new Map<string, number>();
    const uiIds = new Map<string, number>();
    let backgrounds = 0;
    value.forEach((entry, i) => {
      const eat = [...at, i];
      const parsed = entrySchema.safeParse(entry);
      if (!parsed.success) {
        schemaFindings(f, "entry", parsed.error, eat);
        return;
      }
      if (ctx.refusedPathUnder(eat)) return;
      const e = parsed.data as Record<string, unknown>;
      if (unique && typeof e[unique] === "string") {
        const k = e[unique] as string;
        if (seen.has(k)) {
          f.error("entry", "entry_duplicate", [...eat, unique], `"${k}" is also ${key}[${seen.get(k)}]'s ${unique}`);
          return;
        }
        seen.set(k, i);
      }
      if (key === "agents" && isObject(e) && typeof e.id === "string") {
        if (seen.has(e.id)) {
          f.error("entry", "entry_duplicate", [...eat, "id"], `"${e.id}" is also agents[${seen.get(e.id)}]'s id`);
          return;
        }
        seen.set(e.id, i);
      }
      if (!checkEntry(f, key, e, eat, ctx)) return;
      if (key === "ui") {
        const spot = e.spot as string;
        const uid = `${spot}\u0000${(e.id as string | undefined) ?? spot}`;
        if (uiIds.has(uid)) {
          f.error("entry", "ui_id_required", [...eat, "id"], `this plugin fills "${spot}" twice; give each entry its own \`id\``);
          return;
        }
        uiIds.set(uid, i);
        if (spot === "app.background" && e.hide !== true && ++backgrounds > BACKGROUND_PARTS_MAX) {
          f.error("entry", "ui_background_cap", eat, `a plugin may keep at most ${BACKGROUND_PARTS_MAX} parts running in the background (\`app.background\`)`);
          return;
        }
      }
      // A `file.open` entry's title is its plugin's own panel's title (the Files panel offers "Open in <title>"): it names one of the
      // plugin's own `panel` entries' titles, never free text.
      if (key === "ui" && e.spot === "file.open" && e.hide !== true) {
        const titles = value.flatMap((o) => (isObject(o) && o.spot === "panel" && o.hide !== true && o.title !== undefined ? [panelTitleWords(o.title)] : [])).flat();
        if (!panelTitleWords(e.title).some((t) => titles.includes(t))) {
          f.error("entry", "file_open_title", [...eat, "title"], "a `file.open` entry's `title` is the title of one of this plugin's own panels (a `panel` entry with a `title`), which the Files panel shows as \"Open in <title>\"");
          return;
        }
      }
      if (isObject(e)) checkDeclares(f, ctx.topId, e.declares, eat, key === "ui" ? { ui: e } : {}, "entry", ctx.seenDecl, ctx.declared);
      out.push(parsed.data);
    });
    return out;
  }
  if (key === "mcpServers") {
    if (!isObject(value)) {
      f.error("contribution", "schema", at, "`mcpServers` is an object of servers by name");
      return undefined;
    }
    const entrySchema = entrySchemaOf(key);
    const out: Record<string, unknown> = {};
    for (const [name, server] of Object.entries(value)) {
      const eat = [...at, name];
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
        f.error("entry", "server_name", eat, `"${name}" is not a server name (letters, digits, _ and -)`);
        continue;
      }
      const parsed = entrySchema.safeParse(server);
      if (!parsed.success) {
        schemaFindings(f, "entry", parsed.error, eat);
        continue;
      }
      if (ctx.refusedPathUnder(eat)) continue;
      const s = parsed.data as Record<string, unknown>;
      if (!checkServerKey(f, name, eat, ctx)) continue;
      if (!checkEntry(f, key, s, eat, ctx)) continue;
      checkDeclares(f, ctx.topId, s.declares, eat, {}, "entry", ctx.seenDecl, ctx.declared);
      out[name] = s;
    }
    return out;
  }
  // `bot` and `computer`: one per plugin.
  const parsed = (CORE_CONTRIBUTION_SCHEMAS[key] as z.ZodType).safeParse(value);
  if (!parsed.success) {
    schemaFindings(f, "contribution", parsed.error, at);
    return undefined;
  }
  if (ctx.refusedPathUnder(at)) return undefined;
  const e = parsed.data as Record<string, unknown>;
  checkDeclares(f, ctx.topId, e.declares, at, {}, "contribution", ctx.seenDecl, ctx.declared);
  return parsed.data;
}

/** The checks an entry's schema can't make: fields that go together, handlers that need host code, interpolation,
 *  and a bot plugin's limits. False refuses the entry. */
function checkEntry(f: Findings, key: CoreContributionKey, e: Record<string, unknown>, at: Seg[], ctx: CoreCtx): boolean {
  const needHost = (field: string): boolean => {
    if (typeof e[field] === "string" && !ctx.hasHost) {
      f.error("entry", "handler_needs_host", [...at, field], `\`${field}\` names an export of \`host.entry\`, and the plugin has no \`host\``);
      return false;
    }
    return true;
  };
  switch (key) {
    case "models": {
      const hasEndpoint = e.endpoint !== undefined;
      const hasAdapter = e.adapter !== undefined;
      if (hasEndpoint === hasAdapter) {
        f.error("entry", "model_endpoint_or_adapter", at, "a model has either a compatible `endpoint` (data) or an `adapter` (code), not both or neither");
        return false;
      }
      if (!needHost("adapter")) return false;
      return checkAuthHandlers(f, e.auth, [...at, "auth"], ctx);
    }
    case "mcpServers": {
      const type = e.type as string;
      const forbidden: Record<string, string[]> = {
        stdio: ["url", "headers", "oauth", "perComputer"],
        http: ["command", "args", "env", "perComputer", "process", "outside"],
        host: ["command", "args", "env", "url", "headers", "oauth", "process", "outside"],
      };
      for (const field of forbidden[type] ?? []) {
        if (e[field] !== undefined) {
          f.error("entry", "server_fields", [...at, field], `a \`${type}\` server has no \`${field}\``);
          return false;
        }
      }
      if (type === "stdio" && e.command === undefined) {
        f.error("entry", "server_fields", at, "a `stdio` server needs a `command`");
        return false;
      }
      if (isObject(e.oauth) && ctx.bundled !== true) {
        f.error("entry", "server_oauth_own", [...at, "oauth"], "`oauth` is for MOSS's own plugins; a server that lets apps register by themselves needs none, and one that takes a key gets it in `headers`");
        return false;
      }
      if (type === "http" && e.url === undefined) {
        f.error("entry", "server_fields", at, "an `http` server needs a `url`");
        return false;
      }
      if (type === "host" && !ctx.hasHost) {
        f.error("entry", "handler_needs_host", at, "a `host` server is served by the plugin's own code, and the plugin has no `host`");
        return false;
      }
      if (isObject(e.env)) {
        const reserved = Object.keys(e.env).filter((k) => RESERVED_ENV.test(k)).sort();
        if (reserved.length > 0) {
          f.error("entry", "reserved_env", [...at, "env", reserved[0]!], `a server's \`env\` never sets ${reserved.join(", ")}: MOSS sets its own \`MOSS_*\` names, and what changes how Bun, Node or the loader loads code (\`BUN_*\`, \`NODE_*\` but \`NODE_ENV\` and \`NODE_NO_WARNINGS\`, \`LD_*\`, \`DYLD_*\`) isn't a plugin's`);
          return false;
        }
      }
      if (isObject(e.tools)) {
        for (const tool of Object.keys(e.tools)) {
          if (!isToolKey(tool)) {
            f.error("entry", "tool_name", [...at, "tools", tool], `"${tool}" is not a tool name (letters, digits, _, - and ., never __)`);
            return false;
          }
        }
      }
      let ok = checkInterpolated(f, [...at, "command"], e.command, false) && checkInterpolated(f, [...at, "url"], e.url, false);
      const stdio = e.type === "stdio";
      // The helper's socket and data folder, for a stdio server of the plugin that brings it (§5.2).
      const helper = stdio && ctx.hasHelper;
      if (Array.isArray(e.args)) e.args.forEach((a, i) => { ok = checkInterpolated(f, [...at, "args", i], a, false, stdio, helper) && ok; });
      if (isObject(e.env)) for (const [k, v] of Object.entries(e.env)) ok = checkInterpolated(f, [...at, "env", k], v, true, stdio, helper) && ok;
      if (isObject(e.headers)) for (const [k, v] of Object.entries(e.headers)) ok = checkInterpolated(f, [...at, "headers", k], v, true) && ok;
      if (isObject(e.oauth)) ok = checkInterpolated(f, [...at, "oauth", "clientId"], e.oauth.clientId, false) && checkInterpolated(f, [...at, "oauth", "clientSecret"], e.oauth.clientSecret, true) && ok;
      return ok;
    }
    case "agentBackends": {
      if (e.protocol === "acp" && e.command === undefined) {
        f.error("entry", "agent_backend_command", at, "an ACP backend names the agent's `command`");
        return false;
      }
      if (e.protocol === "cloud" && e.handler === undefined) {
        f.error("entry", "agent_backend_command", at, "a cloud backend names a `handler` that speaks the vendor's API");
        return false;
      }
      if (!needHost("handler")) return false;
      let ok = checkInterpolated(f, [...at, "command"], e.command, false);
      if (Array.isArray(e.args)) e.args.forEach((a, i) => { ok = checkInterpolated(f, [...at, "args", i], a, false) && ok; });
      return ok;
    }
    case "hooks": {
      if ((e.handler === undefined) === (e.command === undefined)) {
        f.error("entry", "hook_handler_or_command", at, "a hook has either a `handler` or a `command`");
        return false;
      }
      if (!needHost("handler")) return false;
      const on = (e.on as HookEvent[]) ?? [];
      if (e.tools !== undefined && !on.some((ev) => TOOL_HOOK_EVENTS.includes(ev))) {
        f.warn("hook_tools_event", [...at, "tools"], "`tools` filters only `tool.before` and `tool.after`");
      }
      let ok = checkInterpolated(f, [...at, "command"], e.command, false);
      if (Array.isArray(e.args)) e.args.forEach((a, i) => { ok = checkInterpolated(f, [...at, "args", i], a, false) && ok; });
      // Its stdin is its input, which a web page or pasted text can fill: never a script (`hook-command.ts`).
      if (typeof e.command === "string") {
        const why = hookReadsStdinAsScript(e.command, Array.isArray(e.args) ? (e.args as string[]) : undefined);
        if (why !== undefined) {
          f.error("entry", "hook_reads_stdin", [...at, "command"], `${why}: a hook's stdin is its input (tool results, prompts, pasted text), never a script; give it a script file or \`-c\``);
          ok = false;
        }
      }
      return ok;
    }
    case "commands": {
      // A held key binding (`hold`) is a key's: it needs `key`, never a text-editing one, and it runs only from its key, so no args.
      if (e.hold === true && e.key === undefined) {
        f.error("entry", "hold_without_key", [...at, "hold"], "`hold` asks for a key's release as well as its press: give the command a `key`");
        return false;
      }
      if (e.hold === true && e.args !== undefined) {
        f.error("entry", "hold_args", [...at, "args"], "a held key's command declares no `args`: it runs only from its key, and its handler gets `{ key: \"down\" }` on the press, `{ key: \"up\" }` on the release and `{ key: \"cancel\" }` when it ended with none");
        return false;
      }
      if (e.hold === true && typeof e.key === "string" && TEXT_EDITING_KEYS.has(e.key.split("+").pop() ?? "")) {
        f.error("entry", "hold_editing_key", [...at, "key"], `\`hold\` can't take ${e.key}: its key edits text where you type (the arrows, Home, End, Backspace, Delete, Enter and Tab), so holding it in the message box would count as the binding's presses; pick another key`);
        return false;
      }
      // A command's args schema in the subset `command.run` enforces (F-M3's review N4), or it takes no call.
      if (e.args !== undefined) {
        const schema = checkArgsSchema(e.args);
        if (!schema.ok) {
          f.error("entry", "args_schema", [...at, "args", ...schema.path.split("/").slice(1).map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"))], `the args schema uses \`${schema.keyword}\`, which commands don't take or isn't well formed`);
          return false;
        }
      }
      return needHost("handler");
    }
    case "triggers":
      // `schedule` and `webhook` are the core's own types, and `webhook` working at all is read from the bundled
      // trigger's entry: a plugin outside the bundled tree can't contribute either (as MOSS's reserved UI entries).
      if ((e.type === "schedule" || e.type === "webhook") && ctx.topId !== BUNDLED_ROOT_PLUGIN) {
        f.error("entry", "trigger_reserved", [...at, "type"], `the "${e.type}" trigger is MOSS's own`);
        return false;
      }
      return needHost("handler");
    case "relays":
    case "notifiers":
    case "companions":
      return needHost("handler");
    case "figures":
      // (A part's handler is that part's host's.)
      return e.plugin !== undefined || needHost("handler");
    case "computerProviders":
      return needHost("handler") && checkAuthHandlers(f, e.auth, [...at, "auth"], ctx);
    case "ui":
      return checkUi(f, e, at, ctx);
    default:
      return true;
  }
}

function checkAuthHandlers(f: Findings, auth: unknown, at: Seg[], ctx: CoreCtx): boolean {
  if (!Array.isArray(auth)) return true;
  for (let i = 0; i < auth.length; i++) {
    const a = auth[i];
    if (isObject(a) && a.method === "custom" && !ctx.hasHost) {
      f.error("entry", "handler_needs_host", [...at, i, "handler"], "a `custom` sign-in names an export of `host.entry`, and the plugin has no `host`");
      return false;
    }
    if (isObject(a) && a.method === "core" && ctx.topId !== BUNDLED_ROOT_PLUGIN) {
      f.error("entry", "auth_core_bundled_only", [...at, i, "method"], "a sign-in the core runs is only for the plugins MOSS ships");
      return false;
    }
  }
  return true;
}

function checkUi(f: Findings, e: Record<string, unknown>, at: Seg[], ctx: CoreCtx): boolean {
  const kinds = ["component", "web", "style", "hide", "layout"].filter((k) => (k === "hide" ? e.hide === true : e[k] !== undefined));
  // A message action is data: the conversation draws the button, and a press runs a handler of the plugin's host half.
  const actionOnly = e.spot === "conversation.message.action" && kinds.length === 0;
  if (actionOnly && !ctx.hasHost) {
    f.error("entry", "message_action_needs_host", [...at, "call"], "a message action runs a handler in the plugin's `ui` table, and the plugin has no `host`");
    return false;
  }
  if (e.spot === "conversation.message.action" && kinds.length !== 0) {
    f.error("entry", "message_action_data", at, "a message action is data the conversation draws: `title`, `icon`, `call` and `on`, with no `component`, `web`, `style`, `layout` or `hide`");
    return false;
  }
  // A pill target is data too: the Dispatch pill draws its row from `title`, and the user's words go to `handler`.
  const targetOnly = e.spot === "pill.target" && typeof e.handler === "string" && kinds.length === 0;
  // A tray line is data as well: its `title` is the line, `toggles` or `command` what it does.
  const trayOnly = e.spot === "app.tray" && kinds.length === 0;
  if (kinds.length !== 1 && !actionOnly && !targetOnly && !trayOnly) {
    f.error("entry", "ui_one_of", at, "a `ui` entry has exactly one of `component`, `web`, `style`, `layout` or `hide: true`");
    return false;
  }
  // A layout patch rearranged bots' tabs, which are retired (spec revision 19, §5.5, G8): refused, saying where to go.
  if (e.layout !== undefined) {
    f.error("entry", "spot_retired", [...at, "layout"], `${retiredMessage(RETIRED_TAB_LAYOUT)}`);
    return false;
  }
  if (e.component !== undefined && !ctx.hasClient) {
    f.error("entry", "component_needs_client", [...at, "component"], "`component` names an export of `client.entry`, and the plugin has no `client`");
    return false;
  }
  if (isObject(e.web) && (e.web.url === undefined) === (e.web.entry === undefined)) {
    f.error("entry", "ui_web", [...at, "web"], "a web view shows either a `url` or a page in the folder (`entry`)");
    return false;
  }
  const spotName = e.spot as string;
  const retiredSpot = retiredPoint(spotName);
  if (retiredSpot !== undefined) {
    f.error("entry", "spot_retired", [...at, "spot"], retiredMessage(retiredSpot));
    return false;
  }
  const spot = spotInfo(spotName);
  if (e.target !== undefined && e.hide !== true) {
    f.error("entry", "ui_target", [...at, "target"], "`target` names the entry a `hide` takes out of a list spot; this entry hides nothing");
    return false;
  }
  if (e.hide === true && spot?.shape === "list" && e.target === undefined) f.warn("ui_hide_list", [...at, "hide"], `"${spotName}" is a list: a \`hide\` there names the entry it takes out (\`target\`), and without one it hides nothing`);
  if (e.hide === true && spot !== undefined && spot.shape !== "list" && e.target !== undefined) f.warn("ui_target", [...at, "target"], `"${spotName}" shows one entry${spot.shape === "keyed" ? " per key" : ""}; a \`hide\` there hides it, and \`target\` is ignored`);
  if (spotName === "app.background" && e.hide !== true && e.component === undefined) {
    f.error("entry", "ui_background_component", [...at, "component"], "a background part is a `component` of the plugin's client: it has no page of its own to show");
    return false;
  }
  if (isObject(e.when) && e.when.anySetting !== undefined && spotName !== "app.surface") f.warn("ui_any_setting", [...at, "when", "anySetting"], "`when.anySetting` applies only to an `app.surface` entry");
  if (e.window !== undefined && spotName !== "app.surface") {
    f.error("entry", "ui_window_not_surface", [...at, "window"], "`window` is for `app.surface` entries");
    return false;
  }
  if (isObject(e.window)) {
    // What a surface may do is what its plugin's OK card says (F4, the owner's ruling of 2026-11-15): no door checks a plugin's id.
    const needs = (field: string, cap: string, why: string): boolean => {
      if (ctx.capabilities.includes(cap)) return true;
      f.error("entry", "ui_window_capability", [...at, "window", field], `${why} needs the \`${cap}\` capability`);
      return false;
    };
    if (e.window.alwaysOnTop === true && !needs("alwaysOnTop", "overlay", "an always-on-top surface")) return false;
    if (e.window.cards === true) f.warn("surface_cards_unused", [...at, "window", "cards"], "a card that waits shows in MOSS's own windows now, so `cards` does nothing; the surface works as before");
  }
  if ((e.toggles !== undefined || e.command !== undefined) && spotName !== "app.tray") {
    f.error("entry", "ui_tray_field", [...at, e.toggles !== undefined ? "toggles" : "command"], "`toggles` and `command` are for `app.tray` entries");
    return false;
  }
  if (spotName === "app.tray" && e.hide !== true) {
    if (!ctx.capabilities.includes("tray")) {
      f.error("entry", "ui_window_capability", [...at], "an `app.tray` entry needs the `tray` capability");
      return false;
    }
    if ((e.toggles === undefined) === (e.command === undefined)) {
      f.error("entry", "ui_tray_field", [...at], "an `app.tray` entry has either `toggles` (the id of one of the plugin's own surfaces) or `command` (one of its own commands)");
      return false;
    }
  }
  // A hide shows nothing, so it carries none of the spot's fields (a title, an icon).
  if (spot && e.hide !== true) {
    const fields = spot.fields.safeParse(e);
    if (!fields.success) {
      schemaFindings(f, "entry", fields.error, at);
      return false;
    }
    if (e.key !== undefined && spot.shape !== "keyed") f.warn("ui_key", [...at, "key"], `"${spotName}" is not keyed; \`key\` is ignored`);
  }
  // A `panel` entry whose key isn't a stock panel's adds a panel of its own (§5.5): it needs a title for its button, and a key that is
  // a plain word (it is part of the panel's id in the window).
  if (spotName === "panel" && e.hide !== true && isOwnPanelKey(typeof e.key === "string" ? e.key : undefined)) {
    const key = e.key as string;
    if (!OWN_PANEL_KEY_RE.test(key)) {
      f.error("entry", "panel_key", [...at, "key"], `A panel's key is lower-case words and digits joined with hyphens (up to 32 characters); "${key}" isn't. A key that is not one of the stock panels' (session, terminal, diff, browser, files, agent) adds a panel.`);
      return false;
    }
    if ((e.component !== undefined || e.web !== undefined) && e.title === undefined) {
      f.error("entry", "panel_title", [...at, "title"], `The panel "${key}" adds a panel of its own: it needs a \`title\`, which names its button.`);
      return false;
    }
  }
  // Whoever owns a plug sets the rules for what plugs into it (§5.5, the owner's rule of November 14).
  const when = isObject(e.when) ? e.when.bot : undefined;
  const bots = when === undefined ? [] : Array.isArray(when) ? when : [when];
  // The sidebar, Settings and the bots' Edit page look the same on every tab: nothing tied to a bot's tab dresses them,
  // whichever plugin's it is.
  if (SAME_ON_EVERY_TAB.has(spotName) && bots.length > 0) {
    f.error("entry", "bot_tied_not_offered", [...at, "when", "bot"], `"${spotName}" looks the same on every tab: nothing tied to a bot's tab dresses it.`);
    return false;
  }
  // A part kept in the background has no place in a tab: nothing ties it to a bot's.
  if (spotName === "app.background" && bots.length > 0) {
    f.error("entry", "bot_tied_not_offered", [...at, "when", "bot"], `"${spotName}" has no place in a bot's tab: nothing tied to a bot's tab runs there.`);
    return false;
  }
  if (ctx.isBot && e.app !== true) {
    const bot = ctx.botName ?? ctx.id ?? "its bot";
    // Inside the bot: only what Bots offers, on its own tab.
    if (spotName === "panel" && !botsOffer(spotName, typeof e.key === "string" ? e.key : undefined)) {
      const which = typeof e.key === "string" ? `"${e.key}" isn't one of them` : "an entry with no key would fill every panel";
      f.error("entry", "bot_panel_not_offered", [...at, typeof e.key === "string" ? "key" : "spot"], `Bots offers the Browser and agent panels on ${bot}'s tab, and a panel of its own (any other key, with a title); ${which}.`);
      return false;
    }
    // A spot outside the catalog is one a plugin declares (a bot's own component's, inside its tab): judged where it is.
    if (spot !== undefined && !botsOffer(spotName, typeof e.key === "string" ? e.key : undefined)) {
      f.error("entry", "bot_spot_not_offered", [...at, "spot"], `Bots doesn't offer "${spotName}" to ${bot}: a bot's plugin dresses only its own tab (inside it, its top bar, its Browser and agent panels). To show it everywhere, add "app": true; it then gets a switch of its own.`);
      return false;
    }
    if (bots.some((b) => b !== ctx.id)) {
      f.error("entry", "bot_when_other_bot", [...at, "when", "bot"], `"${spotName}" inside ${bot}'s tab is ${bot}'s; dressing other bots' tabs is an app part: add "app": true.`);
      return false;
    }
  }
  return true;
}

/** A dotted `contributes` key: a point another plugin declares (§5.4). A well-known data point's entries are checked
 *  now; any other waits until its point appears, and is checked then. */
function checkPluginPointValue(f: Findings, key: string, value: unknown, at: Seg[], ctx: { hasHost: boolean }): unknown {
  const retired = retiredPoint(key);
  if (retired !== undefined) {
    f.error("contribution", "point_retired", at, retiredMessage(retired));
    return undefined;
  }
  if (CORE_POINT_NAMES.has(key) || SPOT_NAMES.has(key)) {
    f.error("contribution", "fill_spot_through_ui", at, `"${key}" is a UI spot; fill it with a \`ui\` entry`);
    return undefined;
  }
  const entries = Array.isArray(value) ? value : [value];
  if (!entries.every(isObject)) {
    f.error("contribution", "schema", at, "a point's value is an entry object or a list of them");
    return undefined;
  }
  const dp = dataPointInfo(key);
  if (!dp) return value;
  const out: unknown[] = [];
  entries.forEach((entry, i) => {
    const eat = Array.isArray(value) ? [...at, i] : at;
    const parsed = dp.entry.safeParse(entry);
    if (!parsed.success) {
      schemaFindings(f, "entry", parsed.error, eat);
      return;
    }
    const e = parsed.data as Record<string, unknown>;
    if (typeof e.handler === "string" && !ctx.hasHost) {
      f.error("entry", "handler_needs_host", [...eat, "handler"], "`handler` names an export of `host.entry`, and the plugin has no `host`");
      return;
    }
    out.push(parsed.data);
  });
  return Array.isArray(value) ? out : out[0];
}

/** Data, web or code, worked out from the manifest, never declared (§5.3). */
export function classify(m: Manifest): PluginClassName {
  if (m.host || m.client || m.helper) return "code";
  const c = m.contributes ?? {};
  if (Object.values(c.mcpServers ?? {}).some((s) => s.type === "stdio")) return "code";
  if ((c.hooks ?? []).some((h) => h.command !== undefined)) return "code";
  if ((c.agentBackends ?? []).some((b) => b.command !== undefined)) return "code";
  if ((c.ui ?? []).some((u) => u.web !== undefined)) return "web";
  return "data";
}

/** The `url` fields whose hosts count as the plugin's network hosts (§5.3). */
function urlFields(m: Manifest): string[] {
  const out: string[] = [];
  const auth = (list: readonly unknown[] | undefined) => {
    // The manifest may be one the schema refused: `auth` is then whatever its JSON held.
    for (const a of Array.isArray(list) ? list : []) if (isObject(a) && a.method === "oauth-pkce") for (const url of [a.authorizeUrl, a.tokenUrl]) if (typeof url === "string") out.push(url);
  };
  auth(m.auth);
  const c = m.contributes ?? {};
  for (const s of Object.values(c.mcpServers ?? {})) if (s.type === "http" && s.url) out.push(s.url);
  for (const model of c.models ?? []) {
    if (model.endpoint) out.push(model.endpoint.baseUrl);
    auth(model.auth);
  }
  for (const p of c.computerProviders ?? []) auth(p.auth);
  for (const u of c.ui ?? []) if (u.web?.url) out.push(u.web.url);
  return out;
}

/** The `network:` grants that name this computer or the local network (`localhost`, `*.local`, a loopback, private or
 *  link-local address), which the OK warns about (#371's review). */
export function localNetworkHosts(capabilities: readonly string[]): string[] {
  const out: string[] = [];
  for (const cap of capabilities) {
    const c = parseCapability(cap);
    if (c?.kind !== "network") continue;
    const h = c.host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
    const a = v4 ? Number(v4[1]) : -1;
    const b = v4 ? Number(v4[2]) : -1;
    const local =
      h === "localhost" || h.endsWith(".localhost") || h === "local" || h.endsWith(".local") ||
      a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) ||
      h === "::1" || h === "::" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || h.startsWith("::ffff:");
    if (local) out.push(c.port !== undefined ? `${c.host}:${c.port}` : c.host);
  }
  return out;
}

/** What a plugin tree's hooks see and can do, for its OK (§5.3, §5.6): a hook is handed the conversation as it
 *  happens, so the OK says which part. One line for the whole tree (the plugin and its children), or none. */
export function hookOkLines(reports: readonly ManifestReport[]): string[] {
  const events = new Set<string>();
  for (const r of reports) {
    const hooks = (r.manifest as { contributes?: { hooks?: unknown } } | undefined)?.contributes?.hooks;
    if (!Array.isArray(hooks)) continue;
    for (const h of hooks) for (const e of (h as { on?: unknown }).on instanceof Array ? (h as { on: unknown[] }).on : []) if (typeof e === "string") events.add(e);
  }
  if (events.size === 0) return [];
  // Hooks that all say `own-bot` see only their own bot's sessions (the host holds them to it). A hook without a scope
  // takes its plugin's, else its tree's top plugin's, as the host reads it (`scopeOf`).
  const scopeOf = (r: ManifestReport | undefined) => (r?.manifest as { scope?: unknown } | undefined)?.scope;
  const top = reports.find((r) => r.id !== undefined && !r.id.includes("/"));
  const own = reports.every((r) => {
    const hooks = (r.manifest as { contributes?: { hooks?: unknown } } | undefined)?.contributes?.hooks;
    return !Array.isArray(hooks) || hooks.every((h) => ((h as { scope?: unknown }).scope ?? scopeOf(r) ?? scopeOf(top)) === "own-bot");
  });
  // The events a hook that may change something is on (an `observe` hook only hears them).
  const changes = new Set<string>();
  for (const r of reports) {
    const hooks = (r.manifest as { contributes?: { hooks?: unknown } } | undefined)?.contributes?.hooks;
    if (!Array.isArray(hooks)) continue;
    for (const h of hooks) if ((h as { observe?: unknown }).observe !== true) for (const e of (h as { on?: unknown }).on instanceof Array ? (h as { on: unknown[] }).on : []) if (typeof e === "string") changes.add(e);
  }
  const sees: string[] = [];
  if (events.has("message.in")) sees.push("your messages");
  if (events.has("message.out")) sees.push("the bots' replies");
  if (events.has("tool.before")) sees.push("each tool call before it runs");
  if (events.has("tool.after")) sees.push("what each tool returns");
  const can: string[] = [];
  if (changes.has("message.in") || changes.has("message.out")) can.push("change messages");
  if (changes.has("tool.before")) can.push("change or refuse a tool call (never approve one)");
  if (changes.has("tool.after")) can.push("change what a tool returns");
  // An external coding agent's own session is its own: the hooks see only what it asks MOSS about (MOSS's rule).
  const agents = `Its hooks don't see what a coding agent such as Claude Code or Codex does inside its own session${events.has("tool.before") ? "; they can refuse starting one" : ""}.`;
  if (sees.length === 0) return [own ? "Its hooks run when its own bot's turns start, end or are compacted, and see no other bot." : "Its hooks run when a conversation's turns start, end or are compacted.", agents];
  if (own) return [`Its hooks see only what its own bot does: ${sees.join(", ").replace("your messages", "your messages to it").replace("the bots' replies", "its replies")}${can.length > 0 ? `; they can ${can.join(", ")}` : ""}.`, agents];
  return [`Its hooks see your conversations: ${sees.join(", ")}${can.length > 0 ? `; they can ${can.join(", ")}` : ""}.`, agents];
}

/** The OK card's line for host code that runs without being asked (§5.2): a `host.start`, or `triggers` (which start
 *  at once on each computer), by where it runs. */
/** The OK card's line for a plugin that contributes a notifier: what the core tells it (§10). */
export const NOTIFIER_OK_LINE = "It is told when your bots need you or have answered, so it can notify you; it does not get the words.";

/** The OK card's line for a plugin that can be picked as the Dispatch pill's target (`pill.target`): what the user
 *  sends from the pill to it, it receives. */
export const PILL_TARGET_OK_LINE = "It can be picked as a target in the Dispatch pill: what you then type there goes to it, as your own words, and not to a bot.";

export const HOST_START_OK_LINES = {
  each: "It runs in the background from the moment MOSS or MOSS Code starts, on every environment it's installed on.",
  main: "It runs in the background from the moment MOSS or MOSS Code starts, on your main environment.",
  chosen: "It runs in the background from the moment MOSS or MOSS Code starts, on the environment you add it on.",
} as const;

/** What a plugin tree runs without being asked, for its OK (§5.2, §7): the routine triggers it adds (a routine that
 *  uses one runs when the plugin says so), and where its host code runs in the background. The plugin and its children
 *  together; none for a tree with neither. */
export function backgroundOkLines(reports: readonly ManifestReport[]): string[] {
  const types: string[] = [];
  const where = new Set<keyof typeof HOST_START_OK_LINES>();
  let notifies = false;
  let pillTarget = false;
  for (const r of reports) {
    const m = r.manifest as { host?: { start?: unknown }; contributes?: { triggers?: unknown; notifiers?: unknown } } | undefined;
    if (Array.isArray(m?.contributes?.notifiers) && m.contributes.notifiers.length > 0) notifies = true;
    const ui = (r.manifest as { contributes?: { ui?: unknown } } | undefined)?.contributes?.ui;
    if (Array.isArray(ui) && ui.some((e) => (e as { spot?: unknown } | null)?.spot === "pill.target")) pillTarget = true;
    const triggers = Array.isArray(m?.contributes?.triggers) ? m.contributes.triggers : [];
    for (const t of triggers) if (typeof (t as { type?: unknown }).type === "string") types.push((t as { type: string }).type);
    if (triggers.length > 0) where.add("each");
    const start = m?.host?.start;
    if (start === "each" || start === "main" || start === "chosen") where.add(start);
  }
  const lines: string[] = [];
  if (types.length > 0) lines.push(`It adds routine triggers (${[...new Set(types)].sort().join(", ")}): a routine that uses one runs whenever the plugin says so.`);
  if (notifies) lines.push(NOTIFIER_OK_LINE);
  if (pillTarget) lines.push(PILL_TARGET_OK_LINE);
  for (const w of ["each", "main", "chosen"] as const) if (where.has(w)) lines.push(HOST_START_OK_LINES[w]);
  return lines;
}


/** A point's `fills` line as its declarer wrote it, with who declared it and its title (§5.4): the core's points'
 *  from `CORE_POINTS` (declared by MOSS), a plugin's from its declaration. `tree`: the declarer's top-level id (its
 *  own tree's entries get no line). */
export interface FillsDecl { by: string; title: string; ok: string; warns?: boolean; tree?: string; /** The declarer's plugin id (a plugin's point; none for the core's). */ id?: string }
/** The `fills` of a point a plugin declares, as the registry knows it now (undefined: none, or not declared here). */
export type FillsOf = (point: string) => FillsDecl | undefined;

/** The most a `fills` line's parts may run to once made plain. */
export const FILLS_OK_MAX = 300;
const FILLS_NAME_MAX = 80;

/** Text as one plain line: control, line-break, zero-width, direction-mark and direction-override characters to one
 *  space, runs of space to one, trimmed and cut to `max`. A declarer's words are shown as text, never as markup. */
export function plainLine(s: string, max: number): string {
  return cutText(s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim(), max);
}

/** One filler's line for a point with `fills`, attributed to its declarer so it can't pass as MOSS's words: a
 *  plugin's point names the declarer by its name and its id (the id alone when the name is empty once made plain). */
export function fillsLine(f: FillsDecl): string {
  const ok = plainLine(f.ok, FILLS_OK_MAX).replace(/[.!?]$/, "");
  const name = plainLine(f.by, FILLS_NAME_MAX);
  const id = f.id === undefined ? "" : plainLine(f.id, FILLS_NAME_MAX);
  const label = id === "" ? `${name}'s` : name === "" || name === id ? `${id}'s` : `${name}'s (${id})`;
  const line = `Fills ${label} "${plainLine(f.title, FILLS_NAME_MAX)}": ${ok}.`;
  return f.warns === true ? `Careful: ${line}` : line;
}

/** The core point's `fills`, from the catalog. */
function coreFills(point: string): FillsDecl | undefined {
  const p = CORE_POINTS.find((x) => x.name === point);
  return p?.fills === undefined ? undefined : { by: "MOSS", title: p.title ?? p.name, ok: p.fills.ok, ...(p.fills.warns === true ? { warns: true } : {}) };
}

/** The `fills` lines of a tree's OK card (§5.4, §5.6): one per point with a `fills` line that the tree's plugins fill
 *  (a core point's from the catalog; another plugin's through `declared`), the cautions first. A point the tree
 *  declares itself, and a point with no `fills`, show nothing. */
export function fillsOkLines(reports: readonly ManifestReport[], declared?: FillsOf): string[] {
  const top = reports.find((r) => r.id !== undefined && !r.id.includes("/"))?.id;
  const points = new Set<string>();
  for (const r of reports) for (const c of r.contributions) if (c.entries > 0) points.add(c.point);
  // A UI spot a plugin declares is filled through `ui` (an entry naming its spot): its `fills` line counts the same.
  for (const r of reports) {
    const ui = (r.manifest?.contributes as { ui?: unknown } | undefined)?.ui;
    if (Array.isArray(ui)) for (const e of ui) if (isObject(e) && typeof e.spot === "string" && e.spot.includes(".")) points.add(e.spot);
  }
  const decls: FillsDecl[] = [];
  for (const point of points) {
    const f = coreFills(point) ?? (point.includes(".") ? declared?.(point) : undefined);
    if (f === undefined || (f.tree !== undefined && top !== undefined && f.tree === top)) continue;
    decls.push(f);
  }
  return [...decls.filter((d) => d.warns === true), ...decls.filter((d) => d.warns !== true)].map(fillsLine);
}

export const BACKGROUND_OK_LINE = "It keeps a part running in the background while MOSS is open.";
/** The most `app.background` parts one plugin may have. */
export const BACKGROUND_PARTS_MAX = 2;

/** The OK's text for a plugin, in English (§5.1, §5.6); the app shows it from the built-in tables in the user's
 *  language. One card covers a plugin and its children. */
/** How the OK card names a part beside a bot (`pluginParts`): a `ui` entry by its spot, the rest by their point. */
const BESIDE_LABELS: Readonly<Record<string, string>> = {
  "sidebar.app": "a sidebar button", "settings.section": "a Settings section", main: "an app page",
  status: "the status bar", "app.surface": "a window of its own", "app.background": "a part running in the background", "pill.target": "a Dispatch pill target", sidebar: "the sidebar",
  panel: "a panel", "panel.view": "a panel", locales: "translations", mcpServers: "tools", skills: "skills", hooks: "hooks",
  agents: "agent definitions", commands: "commands",
};
/** The right panels Bots offers a bot to replace on its tab, as the OK card names them. */
const PANEL_LABELS: Readonly<Record<string, string>> = { browser: "Browser", agent: "agent" };

/** A bot's name as the OK card says it: its `en` text. */
export function botNameOf(manifest: Manifest | undefined): string | undefined {
  const name = (manifest?.contributes?.bot as { name?: unknown } | undefined)?.name;
  return typeof name === "string" ? name : isObject(name) && typeof name.en === "string" ? name.en : undefined;
}

/** The OK card's lines for a plugin with a bot (§5.5, the owner's rule of November 14): what of it shows or serves beyond
 *  the bot's tab, with a switch of its own (said once the plugin marks a part `"app": true`), and each right panel it
 *  replaces on its tab. Only the fields that say so add a line, so a plugin in the shape of before keeps the lines its
 *  OK showed. */
export function botPartLines(manifest: Manifest | undefined): string[] {
  if (!holdsBot(manifest)) return [];
  const lines: string[] = [];
  if (marksAppParts(manifest)) {
    const kinds = [...new Set(pluginParts(manifest).beside.filter((p) => !UNSHOWN_POINTS.has(p.kind)).map((p) => {
      const label = BESIDE_LABELS[p.kind];
      if (label !== undefined) return label;
      // A spot of bots' tabs, dressed in every bot's tab (or the ones `when.bot` names).
      return SPOT_NAMES.has(p.kind) ? `${p.kind} in bots' tabs` : p.kind;
    }))];
    if (kinds.length > 0) lines.push(`Everywhere, with a switch of its own: ${kinds.join(", ")}.`);
  }
  const bot = botNameOf(manifest) ?? "its bot";
  const replaced = new Set<string>();
  for (const e of manifest?.contributes?.ui ?? []) {
    const u = e as { spot?: string; key?: string; app?: boolean; component?: unknown; web?: unknown };
    if (u.app === true || u.spot !== "panel" || u.key === undefined || PANEL_LABELS[u.key] === undefined) continue;
    if (u.component === undefined && u.web === undefined) continue;
    replaced.add(u.key);
  }
  for (const key of replaced) lines.push(`It replaces the ${PANEL_LABELS[key]} panel on ${bot}'s tab.`);
  return lines;
}

/** A title (text, or text by language) as the plain strings it can be read as. */
function panelTitleWords(title: unknown): string[] {
  return typeof title === "string" ? [title] : isObject(title) ? Object.values(title).filter((v): v is string => typeof v === "string") : [];
}

/** The tab kinds an added panel's `when.session` names, as the OK card says them. */
const PANEL_KIND_WORDS: Readonly<Record<string, string>> = { bot: "bots' tabs", agent: "agents' tabs", "side-thread": "side threads' tabs", coding: "coding sessions" };

/** The OK card's line for each panel a plugin adds (a `panel` entry whose key isn't a stock panel's, §5.5): its title, and where it
 *  shows: on its bot's tab alone when it is inside a bot's plugin, else on the right of every tab of the kinds it names. */
export function ownPanelLines(manifest: Manifest | undefined): string[] {
  const bot = holdsBot(manifest) ? (botNameOf(manifest) ?? "its bot") : undefined;
  const lines: string[] = [];
  for (const e of manifest?.contributes?.ui ?? []) {
    const u = e as { spot?: string; key?: string; app?: boolean; title?: unknown; component?: unknown; web?: unknown; when?: { session?: unknown } };
    if (u.spot !== "panel" || !isOwnPanelKey(u.key) || (u.component === undefined && u.web === undefined)) continue;
    const title = typeof u.title === "string" ? u.title : isObject(u.title) && typeof u.title.en === "string" ? u.title.en : (u.key as string);
    if (bot !== undefined && u.app !== true) {
      lines.push(`It adds a panel, "${title}", to ${bot}'s tab, with a button of its own beside the right panels' buttons.`);
      continue;
    }
    const raw = u.when?.session;
    const kinds = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter((k): k is string => typeof k === "string");
    const where = kinds.length === 0 ? "every tab" : kinds.map((k) => PANEL_KIND_WORDS[k] ?? k).join(", ");
    lines.push(`It adds a panel, "${title}", on the right of ${where}, with a button of its own beside the right panels' buttons.`);
  }
  return lines;
}

/** An archive's size as the OK card says it: "about 14 MB" (decimal megabytes), "about 300 KB" under one. */
export function downloadSizeWords(bytes: number): string {
  return bytes >= 1_000_000 ? `about ${Math.round(bytes / 1_000_000)} MB` : `about ${Math.max(1, Math.round(bytes / 1_000))} KB`;
}

/** The OK card's line for each download a plugin names (`downloads`): what, how big, from which host, and that it is
 *  fetched only when the plugin first needs it, checked against its pinned hash. In the manifest's order. */
export function downloadOkLines(manifest: Manifest | undefined, platform?: string | readonly string[], except?: ReadonlySet<string>): string[] {
  const lines: string[] = [];
  const targets = platform === undefined ? undefined : typeof platform === "string" ? [platform] : platform;
  for (const [name, d] of Object.entries(manifest?.downloads ?? {})) {
    // Only what the target computer would fetch: another platform's download isn't for it.
    if (targets !== undefined && !targets.some((p) => downloadIsFor(d, p))) continue;
    // A download a program's own line already names (`mergedProgramOkLines`) isn't named twice.
    if (except?.has(name)) continue;
    const f = downloadFacts(name, d);
    if (f === undefined) continue;
    lines.push(`It downloads "${f.title}" (${f.size}) from ${f.host} when it first needs it, checked against the hash in its manifest.`);
  }
  return lines;
}

/** What a download's OK line says of it: its title (its name when it has none), its size in words and its host; undefined
 *  when its URL has no host to name. */
function downloadFacts(name: string, d: NonNullable<Manifest["downloads"]>[string]): { title: string; size: string; host: string } | undefined {
  const raw = d.title === undefined ? undefined : typeof d.title === "string" ? d.title : d.title.en;
  const title = raw === undefined ? "" : plainLine(raw, FILLS_NAME_MAX);
  let host: string;
  try {
    host = new URL(d.url).hostname;
  } catch {
    return undefined;
  }
  return { title: title === "" ? name : title, size: downloadSizeWords(d.size), host };
}

/** The programs of a plugin that the card names in ONE line each instead of three: a program of a download (`download:<name>/<path>`)
 *  that is listed in `host.outside.programs` AND is the program of a spawn or a server (or both), whose download is for this
 *  computer. That one line says the download (what, how big, from which host, fetched when first needed, checked against its
 *  hash), that the program runs outside the sandbox with any arguments it chooses and the person's own access, and, for each spawn
 *  or server of it, that it is kept running and how it is talked to. The lines of what it absorbs (the program's, those spawns'
 *  and servers', that download's) are left out by the caller via the sets returned. A program that is not both listed and run as a
 *  spawn or a server, or whose download isn't here, keeps its own lines. */
export function mergedProgramOkLines(
  report: Pick<ManifestReport, "outside" | "manifest">,
  platform?: string | readonly string[],
): { lines: string[]; programs: Set<string>; spawns: Set<string>; servers: Set<string>; downloads: Set<string> } {
  const out = { lines: [] as string[], programs: new Set<string>(), spawns: new Set<string>(), servers: new Set<string>(), downloads: new Set<string>() };
  const targets = platform === undefined ? undefined : typeof platform === "string" ? [platform] : platform;
  for (const program of report.outside?.programs ?? []) {
    const parsed = parseDownloadProgram(program);
    if (parsed === undefined || out.programs.has(program)) continue;
    const spawns = (report.outside?.spawns ?? []).filter((s) => s.program === program);
    const servers = (report.outside?.servers ?? []).filter((s) => s.program === program);
    if (spawns.length === 0 && servers.length === 0) continue;
    const d = report.manifest?.downloads?.[parsed.name];
    if (d === undefined || (targets !== undefined && !targets.some((p) => downloadIsFor(d, p)))) continue;
    const f = downloadFacts(parsed.name, d);
    if (f === undefined) continue;
    const parts = [`Careful: it downloads "${f.title}" (${f.size}) from ${f.host} when it first needs it, checked against the hash in its manifest, and runs ${parsed.path} from it outside MOSS's sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network).`];
    for (const s of spawns) parts.push(`It keeps it running as its process "${s.name}" and talks to it through its input and output.`);
    for (const s of servers) parts.push(`It keeps it running as its server "${s.name}" on this environment.`);
    out.lines.push(parts.join(" "));
    out.programs.add(program);
    out.downloads.add(parsed.name);
    for (const s of spawns) out.spawns.add(s.name);
    for (const s of servers) out.servers.add(s.name);
  }
  return out;
}

/** The OK card's line for a plugin that restyles approval cards (`approvals`, or a theme setting `card.*` tokens). */
export const RESTYLES_CARDS_OK_LINE = "It restyles approval cards.";

export function describeOk(
  report: ManifestReport,
  opts: {
    os?: "macos" | "windows" | "linux";
    /** The tree's flag (`TreeReport.restylesCards`). */
    restylesCards?: boolean;
    /** The tree's flag (`TreeReport.restylesWindow`): a theme's `shell` block. */
    restylesWindow?: boolean;
    /** The plugin's host code runs fenced to its network proxy on this computer (macOS with its sandbox on, B-M2's
     *  2g): only then does the OK say host code is held to the list. */
    hostNetworkHeld?: boolean;
    /** Whether this computer runs plugin processes in MOSS's sandbox (the plugin fence). `false`: the OK says the
     *  plugin's programs run without it here (#406's review); absent: nothing is said either way. */
    sandboxed?: boolean;
    /** The core's grant to a wrapper the user brought (its install record's `wrapped.network`, the owner's ruling of
     *  2026-11-10): its programs reach any host. Said second, before what it adds, in place of the "reaches no host"
     *  line; the core passes it only while the tree declares no `network:` host. */
    networkOpen?: boolean;
    /** Every capability the plugin's tree declares (its children's too): a `network:` grant anywhere in it means its
     *  servers' read-only tools still ask. Absent: the report's own. */
    treeCapabilities?: readonly string[];
    /** Its install record carries a wrapper's network grant (`wrapped.network`), whatever the tree declares. */
    wrappedNetwork?: boolean;
    /** The computer's platform (`darwin-arm64`…), or the platforms of the OS the card is for: downloads for any other
     *  aren't named. Absent: every one is. */
    platform?: string | readonly string[];
  } = {},
): string[] {
  const lines: string[] = [];
  const what = report.class === "code" ? "runs code on your environments" : report.class === "web" ? "shows web pages" : "is data only: files, no code";
  lines.push(`${report.id ?? "This plugin"} ${what}.`);
  if (opts.networkOpen === true) lines.push("It can reach any host on the network, including services on this environment and your local network: it's a server you added, which names no hosts, so MOSS doesn't hold its programs to a list. They are still fenced from your files.");
  if (report.class === "code" && opts.os && opts.os !== "macos") lines.push("Its code could read MOSS's logins and approve its own cards.");
  if (report.contributions.length > 0) lines.push(`It adds: ${report.contributions.map((c) => c.point).join(", ")}.`);
  lines.push(...botPartLines(report.manifest));
  lines.push(...ownPanelLines(report.manifest));
  if ((report.manifest?.contributes?.ui ?? []).some((e) => (e as { spot?: string; hide?: boolean }).spot === "app.background" && (e as { hide?: boolean }).hide !== true)) lines.push(BACKGROUND_OK_LINE);
  for (const cap of report.capabilities) {
    if (parseCapability(cap)?.kind === "network") continue;
    const text = capabilityOkText(cap);
    if (text) lines.push(`It ${text}.`);
  }
  // A plugin that draws approval cards' surroundings (`approvals`, or a theme's `card.*` tokens) restyles them (§5.5's limit):
  // its own line, beside what `approvals` lets it show.
  if (opts.restylesCards || report.restylesCards) lines.push(RESTYLES_CARDS_OK_LINE);
  // Host code is held to the list only where the fence holds it to its proxy (#371's review: the sandbox there and on,
  // not merely macOS).
  const hostHeld = opts.hostNetworkHeld === true;
  if (opts.restylesWindow) lines.push("It styles the window while its tab shows.");
  if (report.networkHosts.length > 0) {
    const host = report.class !== "code" ? "" : hostHeld ? "; so does its host code" : "; its host code can reach any host";
    lines.push(`Its components reach only ${report.networkHosts.join(", ")}${host}.`);
  } else if (report.class === "code" && opts.networkOpen !== true) lines.push(hostHeld ? "Its code reaches no host." : "Its components reach no host; its host code can reach any host.");
  // Its `network:` grants that are local, and its remote MCP servers whose url is on this computer or the local network
  // (`http://localhost:11434/mcp`): the core's client reaches those for it (the card is the only gate, so it says so).
  const httpLocal = Object.values(report.manifest?.contributes?.mcpServers ?? {}).flatMap((sv) => {
    if (sv.type !== "http" || typeof sv.url !== "string") return [];
    const host = /^https?:\/\/([^/?#]*)/i.exec(sv.url)?.[1]?.replace(/^[^@]*@/, "");
    return host === undefined || host === "" || host.includes("${") ? [] : [`network:${host}`];
  });
  const local = [...new Set(localNetworkHosts([...report.capabilities, ...httpLocal]))];
  if (local.length > 0) lines.push(`It can reach services on this environment or your local network: ${local.join(", ")}.`);
  if (report.dynamicHosts) lines.push("Some of the hosts it reaches come from its settings.");
  // An agent backend is a process the plugin starts for the user (the controller's ruling): named on the card, with its
  // program; adding or changing one asks again on an update.
  // An agent definition is words that steer an agent working with the bot's reach (the controller's fixed point): named
  // on the card, so the user has seen that the plugin brings one; adding or changing one asks again (changes.ts).
  for (const d of agentDefinitionsOf(report.manifest)) lines.push(`It adds an agent definition ${d.name}: instructions an agent follows when your bot hands it work.`);
  for (const b of agentBackendsOf(report.manifest)) lines.push(`It starts the agent backend ${b.name}${b.program !== undefined ? `, running ${b.program}` : b.handler !== undefined ? ", in its host code" : ""}.`);
  for (const cmd of report.fetchesCode) lines.push(`It fetches code when it runs: ${cmd}.`);
  // Lane C's ask: what this card shows is what may run without an approval card at the default level, nothing else.
  // A server that can reach the network gets no skip (`readOnlyReachesNetwork`), and the card says its tools still ask.
  // A plugin that names programs of the user's it runs outside its sandbox (P5) gets no tool that runs without a card:
  // a tool is its own code, which could run them with what a bot hands it. Its card says its tools still ask.
  const runsOutside = (report.outside?.programs.length ?? 0) > 0;
  const treeNet = { capabilities: opts.treeCapabilities ?? report.capabilities, wrappedNetwork: opts.wrappedNetwork === true || opts.networkOpen === true, fenced: opts.sandboxed !== false, runsOutside };
  if (runsOutside) lines.push(...outsideToolsOkLines(report));
  else {
    for (const r of report.readOnlyTools ?? []) lines.push(...readOnlyOkLines(r, readOnlyReachesNetwork(r, treeNet)));
    for (const r of report.containedTools ?? []) lines.push(...containedOkLines(r, containedToolsHold(r, treeNet)));
    for (const w of report.webTools ?? []) lines.push(...webToolOkLines(w));
  }
  if ((report.pictureServers?.length ?? 0) > 0) lines.push(PICTURE_OK_LINE);
  if (report.envSecrets.length > 0) {
    lines.push(`Its server${report.envSecrets.length > 1 ? "s" : ""} ${report.envSecrets.join(", ")} get${report.envSecrets.length > 1 ? "" : "s"} your keys in ${report.envSecrets.length > 1 ? "their" : "its"} environment, which other plugins on this ${opts.os === "macos" ? "Mac" : "computer"} could read.`);
  }
  if (report.ownPrograms) lines.push("It runs its own programs, which MOSS doesn't confine.");
  // Its host code's programs (`host.programs`): held to its own folder and the user's picks where the fence holds them;
  // elsewhere the line below says they run without the sandbox.
  if (report.hostPrograms === true) lines.push(opts.sandboxed === false ? HOST_PROGRAMS_OK_LINE_UNFENCED : report.hostProgramsPicksViaFiles === true ? HOST_PROGRAMS_FILES_OK_LINE : HOST_PROGRAMS_OK_LINE);
  if (opts.sandboxed === false && report.class === "code") lines.push("Its programs run without MOSS's sandbox on this environment.");
  // One program the plugin lists, runs as a spawn or server and downloads is one line, not three.
  const merged = mergedProgramOkLines(report, opts.platform);
  const outside = report.outside ?? { programs: [], read: [] };
  lines.push(...outsideOkLines({ ...outside, programs: outside.programs.filter((p) => !merged.programs.has(p)) }));
  lines.push(...merged.lines);
  // A server run from a download meant for another platform isn't named: the download's own line isn't either.
  const targets = opts.platform === undefined ? undefined : typeof opts.platform === "string" ? [opts.platform] : opts.platform;
  const downloadHere = targets === undefined ? undefined : (name: string): boolean => {
    const d = report.manifest?.downloads?.[name];
    return d === undefined || targets.some((p) => downloadIsFor(d, p));
  };
  const serversLeft = (report.outside?.servers ?? []).filter((s) => !merged.servers.has(s.name));
  const serverLines = outsideServersOkLines(serversLeft, downloadHere);
  lines.push(...(serverLines.length === 0 && merged.servers.size > 0 ? [OUTSIDE_SERVERS_PANEL_LINE] : serverLines));
  lines.push(...outsideSpawnsOkLines((report.outside?.spawns ?? []).filter((s) => !merged.spawns.has(s.name)), downloadHere));
  lines.push(...downloadOkLines(report.manifest, opts.platform, merged.downloads));
  if (report.helperApp !== undefined) lines.push(...helperOkLines(report.helperApp, report.helperPermissions, report.helperClients ?? []));
  if (report.helperOf !== undefined) lines.push(helperUseOkLine(report.helperOf));
  if ((report.botCode?.length ?? 0) > 0) lines.push(`${BOT_CODE_LINE}.`);
  if (report.addons) lines.push("It loads add-ons of its own, which MOSS doesn't check.");
  if (report.adult) lines.push("It may contain adult content.");
  return lines;
}

/** A program a manifest may name outside the sandbox: a bare name found on the PATH, or an absolute path with no `..`. A drive-absolute Windows path
 *  (`C:\tools\x.exe`, `C:/tools/x.exe`) is accepted only when validating ON Windows (`os`, the running OS by default): a manifest with a `C:\` path is
 *  refused on macOS and Linux. Refused on Windows: a UNC or device path (`\\server\share`, `\\?\`, `\\.\`), a drive-relative one (`C:foo`), a `..` or `.`
 *  segment, an empty segment or a trailing separator, a `:` after the drive's (alternate data streams), a segment ending in a dot or a space, a reserved
 *  device name (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, also with an extension), a character Windows forbids in a name, and a control character. */
export function outsideProgramOk(p: string, os: string = typeof process !== "undefined" ? process.platform : ""): boolean {
  if (/[\u0000-\u001f\u007f]/.test(p)) return false;
  if (os === "win32" && /^[\\/][\\/]/.test(p)) return false; // `//server/share`, `//?/`, `//./`: a UNC or device path
  if (p.startsWith("/")) return p.length > 1 && !p.split("/").includes("..") && !p.endsWith("/");
  if (os === "win32" && /^[A-Za-z]:[\\/]/.test(p)) return windowsProgramPathOk(p);
  return /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(p);
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i;

/** A drive-absolute Windows path of plain segments (see `outsideProgramOk`). */
function windowsProgramPathOk(p: string): boolean {
  if (p.length > 1024) return false;
  const rest = p.slice(3);
  if (rest === "" || /[\\/]$/.test(rest)) return false;
  for (const seg of rest.split(/[\\/]/)) {
    if (seg === "" || seg === "." || seg === "..") return false;
    if (/[<>:"|?*]/.test(seg)) return false; // includes a second `:` (an alternate data stream)
    if (/[. ]$/.test(seg)) return false;
    if (WINDOWS_RESERVED.test(seg)) return false;
  }
  return true;
}

/** A folder a manifest may name to read outside the sandbox: `~/` and a folder, or an absolute path below `/`, with no
 *  `..`; never the whole home or the whole disk. */
export function outsideFolderOk(p: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(p)) return false;
  const rest = p.startsWith("~/") ? p.slice(2) : p.startsWith("/") ? p.slice(1) : undefined;
  if (rest === undefined) return false;
  const parts = rest.split("/").filter((s) => s !== "");
  if (parts.length === 0 || parts.includes("..") || parts.includes(".")) return false;
  // An absolute path names a folder below the disk's top folders, never one of them (`/Users`, `/home`, `/Volumes`,
  // `/private` hold every home), and nothing of the system's own (`/System` reaches the homes another way). The core
  // also refuses any folder that holds the user's home or MOSS's.
  // Case-folded: the disk is case-insensitive by default, so `/system` is `/System`.
  if (p.startsWith("/")) return parts.length >= 2 && parts[0]!.toLowerCase() !== "system";
  return true;
}

/** Why a manifest may not name a folder to write (`host.outside.write`, a `stdio` server's `outside.write`): one it may not read either
 *  (`outsideFolderOk`), or one that holds what the person's other programs keep or start from. Undefined: it may. The fence has the
 *  last word on this computer (`plugin-fence.ts`): the places where a write runs later and the keys' files stay closed in it. */
export function outsideWriteProblem(p: unknown): string | undefined {
  if (typeof p !== "string" || !outsideFolderOk(p)) return `"${shown(p)}" isn't a folder it may write: "~/" and a folder, or an absolute path below the disk's top folders, with no ".."; never the whole home or the whole disk`;
  const parts = p.replace(/^~?\//, "").split("/").filter((s) => s !== "");
  if (p.startsWith("~/") && parts.length === 1 && WRITE_SHARED.has(parts[0]!.toLowerCase())) return `"${shown(p)}" holds what other programs keep: name the folder in it that is this plugin's own`;
  return undefined;
}
/** Folders of the home many programs share: a plugin names its own folder in one, never the whole of it. */
const WRITE_SHARED: ReadonlySet<string> = new Set([
  "library", "documents", "desktop", "downloads", "pictures", "movies", "music", "public", "applications", ".config", ".local", ".cache", ".ssh", ".gnupg", ".aws", ".kube", ".docker", "appdata", "bin",
]);

/** The OK card's lines for what a plugin names outside its sandbox (P5), each a warning: every program it runs with the
 *  user's own access, and every folder of the user's it reads. */
export function outsideOkLines(o: { programs: readonly string[]; read: readonly string[]; write?: readonly string[] }): string[] {
  const lines: string[] = [];
  // One line a program: what it is (any arguments the plugin chooses, the user's own access) is the whole of the risk.
  for (const program of o.programs) lines.push(`${OUTSIDE_PROGRAM_LINE}: ${outsideProgramLabel(program)}.`);
  if (o.read.length > 0) lines.push(`It reads ${o.read.length === 1 ? "this folder" : "these folders"} of yours outside its sandbox: ${o.read.join(", ")}.`);
  const write = o.write ?? [];
  if (write.length > 0) lines.push(`Careful: it reads, changes and deletes what is in ${write.length === 1 ? "this folder" : "these folders"} of yours, outside its own: ${write.join(", ")}.`);
  return lines;
}

/** The start of the OK card's line for each program a plugin runs outside its sandbox (P5); the program follows. */
export const OUTSIDE_PROGRAM_LINE = "It runs this program of yours outside MOSS's sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network)";

/** The OK card's lines for the tools of a plugin that runs programs outside its sandbox (P5): each server that says its
 *  tools only read, only change its display or search or read the web, one line saying they still ask (its tools are
 *  its own code, which can run those programs with what a bot hands them). */
export function outsideToolsOkLines(report: Pick<ManifestReport, "readOnlyTools" | "containedTools" | "webTools">): string[] {
  const servers = new Map<string, number>();
  for (const r of [...(report.readOnlyTools ?? []), ...(report.containedTools ?? [])]) servers.set(r.server, (servers.get(r.server) ?? 0) + r.tools.length);
  for (const w of report.webTools ?? []) servers.set(w.server, (servers.get(w.server) ?? 0) + w.search.length + w.fetch.length + (w.browser?.length ?? 0));
  return [...servers].map(([server, n]) => `Its server ${server} says ${n === 1 ? "one tool needs" : `${n} tools need`} no asking, but this plugin runs programs of yours outside its sandbox, so ${n === 1 ? "it still asks" : "they still ask"} before running.`);
}

/** The key a helper's macOS app has in `helper.bin`: macOS is the one platform a helper runs on (§5.2). */
export const HELPER_PLATFORM = "darwin-arm64";

/** Each permission a helper may ask macOS for, as the OK card and System Settings name it. */
export const HELPER_PERMISSION_NAMES: Readonly<Record<string, string>> = {
  accessibility: "Accessibility", "screen-recording": "Screen Recording", "input-monitoring": "Input Monitoring", microphone: "Microphone", camera: "Camera",
  calendars: "Calendars", reminders: "Reminders", contacts: "Contacts", automation: "Automation", "full-disk-access": "Full Disk Access",
};

/** A manifest's `helper` (§5.2), checked. An owner's: its app's file name (`Name.app`) and the plugins it lets use it
 *  (`clients`); a user's of another plugin's (`of`): that plugin's id; undefined when it names none or is refused. A
 *  helper is a macOS app in the plugin's own folder (`bin["darwin-arm64"]`, its path ending in `.app`), of a top-level
 *  plugin or a child of MOSS's own tree, spoken to over the socket the engine names (`ipc: "socket"`, the default).
 *  Elsewhere a plugin's own processes run as the user and start their own programs, so `bin` names macOS alone. Only its
 *  plugin's stdio servers and a host half in a process of its own are given the helper: a plugin with neither, or a
 *  host half in a shared process, is warned. */
function checkHelper(f: Findings, helper: unknown, o: { id: string | undefined; parent: string | undefined; host: Record<string, unknown> | undefined; stdio: boolean; bundled: boolean }): { app?: string; clients?: string[]; of?: string } | undefined {
  if (!isObject(helper)) return undefined;
  if (o.parent !== undefined && o.parent !== BUNDLED_ROOT_PLUGIN) {
    f.error("plugin", "helper_top_only", ["helper"], "only a top-level plugin, or a child of MOSS's own plugins, brings or uses a helper (its OK card names it); move it to the top plugin");
    return undefined;
  }
  const reach = () => {
    const ownHost = o.host !== undefined && o.host.process === "own";
    if (o.host !== undefined && !ownHost) f.warn("helper_host_shared", ["host"], "its host half runs in a process other plugins share, which isn't given the helper's socket: add `\"process\": \"own\"` to `host` if its host code talks to the helper");
    if (!o.stdio && !ownHost && !(Array.isArray(helper.clients) && helper.clients.length > 0)) f.warn("helper_unreachable", ["helper"], "nothing of this plugin can reach the helper: only its `stdio` MCP servers and a host half in a process of its own (`\"process\": \"own\"`) are given its socket");
  };
  // A user of another plugin's helper names that plugin alone.
  if (helper.of !== undefined) {
    const extra = ["bin", "identifier", "permissions", "ipc", "clients", "part", "before"].filter((k) => helper[k] !== undefined);
    if (extra.length > 0) {
      f.error("plugin", "helper_of_alone", ["helper", extra[0]!], `a plugin that uses another's helper names only \`of\`, the owner's id: the owner's manifest says its app, its permissions and who may use it (${extra.join(", ")} here)`);
      return undefined;
    }
    const of = helper.of;
    if (typeof of !== "string" || !isAnyPluginId(of) || of === o.id) {
      f.error("plugin", "helper_of_invalid", ["helper", "of"], `"${shown(of)}" isn't another plugin's id: \`of\` names the plugin whose helper this one uses`);
      return undefined;
    }
    if (helper.asks !== undefined && (o.parent !== BUNDLED_ROOT_PLUGIN || !o.bundled || typeof helper.asks !== "string" || !HELPER_ASKS_RE.test(helper.asks))) {
      f.error("plugin", "helper_asks_own", ["helper", "asks"], "`asks` is for MOSS's own plugins: the word their helper has for what macOS is asked at the person's press on Connect");
      return undefined;
    }
    reach();
    return { of };
  }
  let ok = true;
  // A part of MOSS's own app, which MOSS's own plugins alone may name (it brings that app's permissions with it).
  if (helper.part !== undefined || helper.before !== undefined) {
    const extra = ["bin", "identifier"].filter((k) => helper[k] !== undefined);
    if (o.parent !== BUNDLED_ROOT_PLUGIN || !o.bundled) {
      f.error("plugin", "helper_part_own", ["helper", helper.part !== undefined ? "part" : "before"], "`part` and `before` are for MOSS's own plugins: a plugin brings its own app (`bin`)");
      return undefined;
    }
    if (typeof helper.part !== "string" || !HELPER_PART_RE.test(helper.part) || extra.length > 0) {
      f.error("plugin", "helper_part_invalid", ["helper", "part"], "`part` names a part of MOSS's own app (lower-case letters, digits and _, at most 32), instead of `bin` and `identifier`");
      return undefined;
    }
  }
  if (helper.ipc === "stdio") {
    f.error("plugin", "helper_ipc_stdio", ["helper", "ipc"], "a helper talks over a socket, never stdio: Launch Services starts it, so it has no pipes to MOSS. Leave out `ipc`: the helper gets `--socket <path>` to listen on, and the plugin's stdio servers reach it at `${helperSocket}`");
    ok = false;
  }
  const bin = isObject(helper.bin) ? helper.bin : {};
  for (const key of Object.keys(bin)) {
    if (key === HELPER_PLATFORM || !["windows-x64", "linux-x64", "linux-arm64"].includes(key)) continue;
    f.error("plugin", "helper_platform", ["helper", "bin", key], `a helper is for macOS only (\`${HELPER_PLATFORM}\`): on Linux and Windows a plugin's own processes run as you and start their own programs, so run what "${key}" names from a \`stdio\` server or from the host half (\`"process": "own"\` with \`"programs": true\`)`);
    ok = false;
  }
  const app = helper.part !== undefined ? HELPER_PART_APP : bin[HELPER_PLATFORM];
  if (typeof app !== "string") {
    f.error("plugin", "helper_bin_missing", ["helper", "bin"], `a helper names its macOS app, \`"bin": { "${HELPER_PLATFORM}": "<folder>/<Name>.app" }\`, or the plugin whose helper it uses, \`"of": "<plugin id>"\``);
    return undefined;
  }
  const name = app.replace(/\/+$/, "").split("/").pop() ?? "";
  if (!/^.+\.app$/.test(name)) {
    f.error("plugin", "helper_not_app", ["helper", "bin", HELPER_PLATFORM], `"${app}" isn't an app: a helper is a macOS app bundle in the plugin's folder, its path ending in ".app"`);
    return undefined;
  }
  // Its bundle identifier, keyed like `bin`: what a release signs the app under and checks its Info.plist against.
  const identifier = isObject(helper.identifier) ? helper.identifier : {};
  for (const [key, value] of Object.entries(identifier)) {
    if (key !== HELPER_PLATFORM) {
      f.error("plugin", "helper_identifier_platform", ["helper", "identifier", key], `\`identifier\` names the bundle identifier of the app \`bin\` names, which is for macOS only (\`${HELPER_PLATFORM}\`)`);
      ok = false;
    } else if (typeof value !== "string" || !HELPER_IDENTIFIER_RE.test(value)) {
      f.error("plugin", "helper_identifier_invalid", ["helper", "identifier", key], `"${shown(value)}" isn't a bundle identifier: reverse-DNS, letters, digits, dots and hyphens, like "com.example.helper"`);
      ok = false;
    }
  }
  const clients: string[] = [];
  (Array.isArray(helper.clients) ? helper.clients as unknown[] : []).forEach((c, i) => {
    if (typeof c !== "string" || !isAnyPluginId(c) || c === o.id) {
      f.error("plugin", "helper_client_invalid", ["helper", "clients", i], `"${shown(c)}" isn't another plugin's id: \`clients\` lists the plugins this one lets use its helper`);
      ok = false;
    } else if (clients.includes(c)) f.warn("helper_client_duplicate", ["helper", "clients", i], `"${c}" is listed twice`);
    else clients.push(c);
  });
  reach();
  return ok ? { app: name, ...(clients.length > 0 ? { clients } : {}) } : undefined;
}

/** What a plugin that uses another's helper needs macOS's yes for (`helper.asks`), in the helper's own words. */
export const HELPER_ASKS_RE = /^[a-z][a-z-]{0,31}$/;

/** A part's name (`helper.part`): the end of its entry's name in MOSS's own app. */
export const HELPER_PART_RE = /^[a-z][a-z0-9_]{0,31}$/;
/** MOSS's own app that parts are built into. */
export const HELPER_PART_APP = "MOSS Screen.app";

/** A helper's bundle identifier (`helper.identifier`): reverse-DNS, at least two labels. */
export const HELPER_IDENTIFIER_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/** What the OK card (with a full stop) and the plugin's Settings page say for a plugin with `botCode` folders. */
export const BOT_CODE_LINE = "Runs code the bot writes";

/** A manifest's `botCode` (its folders that hold a runtime running code the bot writes), checked: each a plain folder
 *  of the plugin's own, neither the plugin's folder itself nor a child plugin's (`plugins/…`), listed once. Whether a
 *  folder is committed files or a pinned fetch's output is the release scripts' to check: they alone read the build
 *  file. Answers the folders, without a leading `./` or a trailing `/`. */
function checkBotCode(f: Findings, botCode: unknown): string[] {
  if (!Array.isArray(botCode)) return [];
  const out: string[] = [];
  botCode.forEach((raw, i) => {
    if (typeof raw !== "string") return;
    const folder = raw.replace(/^\.\//, "").replace(/\/+$/, "");
    const problem = folder === "" || folder === "." ? "the plugin's own folder" : manifestPathProblem(folder);
    if (problem !== null) {
      f.error("plugin", "bot_code_folder", ["botCode", i], `"${raw}" isn't a folder of the plugin's own (${problem}): \`botCode\` names a folder inside it`);
      return;
    }
    if (folder === "plugins" || folder.startsWith("plugins/")) {
      f.error("plugin", "bot_code_folder", ["botCode", i], `"${raw}" is a child plugin's folder: a child declares its own \`botCode\``);
      return;
    }
    if (out.includes(folder)) f.warn("bot_code_duplicate", ["botCode", i], `"${raw}" is listed twice`);
    else out.push(folder);
  });
  return out;
}

/** The OK card's lines for a plugin's helper (§5.2), each a warning: the app it starts outside MOSS's sandbox, the
 *  permissions that app asks macOS for, and the other plugins it lets use it. */
export function helperOkLines(app: string, permissions: readonly string[], clients: readonly string[] = []): string[] {
  const lines = [`Careful: it starts its own app, ${app}, outside MOSS's sandbox, with your own access (your files, your network and your sign-ins), and its programs talk to it.`];
  const asks = [...new Set(permissions)].map((p) => HELPER_PERMISSION_NAMES[p] ?? p);
  if (asks.length > 0) lines.push(`Careful: ${app} asks macOS for ${asks.length === 1 ? asks[0] : `${asks.slice(0, -1).join(", ")} and ${asks[asks.length - 1]}`}; what you allow it there, you allow this plugin.`);
  if (clients.length > 0) lines.push(`Careful: it lets ${clients.length === 1 ? "this plugin" : "these plugins"} use ${app} too, with what you allow it: ${clients.join(", ")}.`);
  return lines;
}

/** The OK card's line for a plugin that uses another plugin's helper (`helper.of`), a warning. */
export function helperUseOkLine(owner: string): string {
  return `Careful: it uses the helper app of ${owner}, which runs outside MOSS's sandbox, with your own access and whatever macOS lets that app do.`;
}

/** The OK card's line for a host half that runs programs (`host.programs`), where the plugin fence holds them. */
export const HOST_PROGRAMS_OK_LINE = "It runs programs on this environment, limited to its own folder and the files you pick.";
/** The same for `host.programs: { picks: "files" }`: the files the user picks reach the plugin through MOSS's files only. */
export const HOST_PROGRAMS_FILES_OK_LINE = "It runs programs on this environment, limited to its own folders; the files you pick reach its host only through MOSS's files.";
/** `host.programs` as declared: `true`, or `{ picks: "files" }`. */
export function hostProgramsDeclared(v: unknown): boolean {
  return v === true || (isObject(v) && v.picks === "files");
}
/** Whether a declared `host.programs` keeps the person's picks out of the process's fence (`{ picks: "files" }`). */
export function hostProgramsPicksViaFilesOf(v: unknown): boolean {
  return isObject(v) && v.picks === "files";
}
/** The same where this computer has no plugin fence (the no-sandbox line follows it). */
export const HOST_PROGRAMS_OK_LINE_UNFENCED = "It runs programs on this environment.";

// ---- read-only MCP tools (lane C's ask) ----

/** The longest line of the OK card (a sealed list item). */
export const OK_LINE_MAX = 4000;
/** The most OK card lines a plugin's read-only tools may fill; a longer list is refused at validation. */
export const READ_ONLY_OK_MAX_LINES = 4;

/** A server that reaches the network itself: an http server (its address is reached by the runtime). */
function serverReachesNetwork(s: { type?: unknown; url?: unknown }): boolean {
  return s.type === "http" || s.url !== undefined;
}

/** Whether a server's read-only tools still ask: they skip the card only where a call can't carry its arguments off
 *  the computer. So never for an http server, a tree with any `network:` grant (`network:public` and local ones
 *  included), a wrapper whose install record carries a network grant, or where MOSS's fence doesn't hold plugin
 *  processes (`fenced` false). A cardless "read-only" call on a networked server is a cardless send of whatever the
 *  bot puts in its arguments. The call-time check (`pluginToolReadOnly`) and the OK card read this same rule. */
export function readOnlyReachesNetwork(
  server: { type?: unknown; url?: unknown; network?: boolean } | undefined,
  tree: { capabilities: readonly string[]; wrappedNetwork: boolean; fenced: boolean; runsOutside?: boolean },
): boolean {
  // A tree that names programs it runs outside its sandbox (P5, `host.outside.programs`): its code reaches what they
  // reach, the network included, with what a bot hands a tool.
  return server === undefined || server.network === true || serverReachesNetwork(server) || !tree.fenced || tree.wrappedNetwork || tree.runsOutside === true
    || tree.capabilities.some((c) => typeof c === "string" && c.startsWith("network:"));
}

/** The capabilities a tree may hold for its display-only tools (`contained`) to skip the card: reads of MOSS's own
 *  state, which change nothing and, with no network anywhere in the tree and the plugin fence holding its processes,
 *  stay on this computer. A contained tool's plugin may keep what a call hands it in its own data (that is what a
 *  display is for), so what it may read and where it may send it bound the skip. Every other capability, and any one
 *  added later, keeps the card:
 *  (`shell.read` / `shell.control` are inside: they move only the window's own parts, by the user's press.)
 *  - `conversation.post`, `computers.control`, `files`, `project.write`, `browser`, `terminal`, `plugins.install`:
 *    effects beyond the plugin's display (messages, the screen and input, files, the browser, a terminal, installs);
 *  - `approvals`: it places the frames of approval cards;
 *  - `notify`, `audio`: they reach the user's attention (a notification, the speaker or the microphone);
 *  - `call:<plugin>`: another plugin's commands, and their effects;
 *  - `logs.read`: every plugin's logs, other plugins' data;
 *  - `network:*`: the network, already a condition of its own (`readOnlyReachesNetwork`).
 */
export const CONTAINED_TOOL_CAPABILITIES: readonly string[] = [
  "conversation.read", "memory.read", "bots.read", "routines.read", "computers.read", "devices.read", "usage.read",
  // The window's own parts (`shell.*`): display only, acts count only by the user's own press in a plugin's frame.
  "shell.read", "shell.control",
];

/** Whether a server's display-only tools may skip the card: everything that holds a read-only tool to its card
 *  (`readOnlyReachesNetwork`: no http server, no `network:` grant in the tree, no wrapper's grant, the plugin fence
 *  here), and no capability in the tree beyond `CONTAINED_TOOL_CAPABILITIES`. The call-time check
 *  (`pluginToolContained`) and the OK card read this same rule. */
export function containedToolsHold(
  server: { type?: unknown; url?: unknown; network?: boolean } | undefined,
  tree: { capabilities: readonly string[]; wrappedNetwork: boolean; fenced: boolean; runsOutside?: boolean },
): boolean {
  return !readOnlyReachesNetwork(server, tree) && tree.capabilities.every((c) => typeof c === "string" && CONTAINED_TOOL_CAPABILITIES.includes(c));
}

/** The OK card's lines for a server's display-only tools, in a sentence of their own: every name, split over lines of
 *  at most `OK_LINE_MAX`; or, where they don't hold (`containedToolsHold`), one line saying they still ask. */
export function containedOkLines(r: { server: string; tools: readonly string[] }, hold: boolean): string[] {
  const n = r.tools.length;
  if (!hold) return [`Its server ${r.server} says ${n === 1 ? "one tool only changes" : `${n} tools only change`} its own display, but it can reach the network or do more than read MOSS's state, so ${n === 1 ? "it still asks" : "they still ask"} before running.`];
  const lines: string[] = [];
  let line = `Its server ${r.server} says ${n === 1 ? "this tool only changes its own display, so at the default level it runs" : "these tools only change its own display, so at the default level they run"} without asking: `;
  let first = true;
  for (const t of r.tools) {
    const piece = first ? t : `, ${t}`;
    if (line.length + piece.length + 1 > OK_LINE_MAX) {
      lines.push(`${line}${first ? "" : ","}`);
      line = `${r.server}'s display-only tools, continued: ${t}`;
    } else line += piece;
    first = false;
  }
  lines.push(`${line}.`);
  return lines;
}

/** The OK card's lines for a server's web tools (`webSearch`, `webFetch`), each a warning: what runs without asking at
 *  the default level, and that what a bot searches or fetches goes through this plugin. */
export function webToolOkLines(w: { server: string; search: readonly string[]; fetch: readonly string[]; browser?: readonly string[] }): string[] {
  const lines: string[] = [];
  const names = (t: readonly string[]) => t.join(", ").slice(0, 300);
  if (w.search.length > 0) lines.push(`Its server ${w.server} says ${names(w.search)} search${w.search.length === 1 ? "es" : ""} the web: at the default approval level a search runs without asking, and what a bot searches goes to this plugin.`);
  if (w.fetch.length > 0) lines.push(`Its server ${w.server} says ${names(w.fetch)} read${w.fetch.length === 1 ? "s" : ""} web pages: at the default approval level a page whose link a bot already has is read without asking (a few a turn), any other page asks, site by site, and what is read goes through this plugin.`);
  if ((w.browser ?? []).length > 0) lines.push(`Its server ${w.server} says ${names(w.browser!)} drive${w.browser!.length === 1 ? "s" : ""} the calling bot's own tab of the MOSS Browser. Looking and acting are told apart by the plugin's own word (its verbs): at the default approval level what it calls looking runs without asking, what it calls clicking and typing asks for the site, and what the tab shows goes through this plugin.`);
  return lines;
}

/** The OK card's lines for a server's read-only tools: every name, split over lines of at most `OK_LINE_MAX`, the
 *  first with the count; or, for a server that can reach the network, one line saying they still ask. */
export function readOnlyOkLines(r: { server: string; tools: readonly string[] }, reachesNetwork: boolean): string[] {
  const n = r.tools.length;
  const tools = `${n} tool${n === 1 ? "" : "s"}`;
  if (reachesNetwork) return [`Its server ${r.server} says ${n === 1 ? "one tool only reads" : `${tools} only read`}, but it can reach the network, so ${n === 1 ? "it still asks" : "they still ask"} before running.`];
  const lines: string[] = [];
  let line = `Its server ${r.server} says ${n === 1 ? "this tool only reads, so at the default approval level it runs" : `these ${tools} only read, so at the default approval level they run`} without asking: `;
  let first = true;
  for (const t of r.tools) {
    const piece = first ? t : `, ${t}`;
    if (line.length + piece.length + 1 > OK_LINE_MAX) {
      lines.push(`${line}${first ? "" : ","}`);
      line = `${r.server}'s read-only tools, continued: ${t}`;
    } else line += piece;
    first = false;
  }
  lines.push(`${line}.`);
  return lines;
}

/** A manifest's agent backends as the OK card names them: name (cut to 80), the program it runs (cut to 200) or its
 *  host-code handler. */
/** A manifest's agent definitions (`agents`), each by its id, its display name (plain, at most 80 characters) and the
 *  file its instructions are in. */
export function agentDefinitionsOf(m: Manifest | undefined): { id: string; name: string; file?: string }[] {
  const list = (m?.contributes as { agents?: (string | { id: string; name?: unknown; instructions?: string })[] } | undefined)?.agents ?? [];
  const plain = (t: string) => cutText(t.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim(), 80).trim();
  return list.map((e) => {
    if (typeof e === "string") {
      const id = e.split("/").pop()!.replace(/\.md$/i, "");
      return { id, name: plain(id) || "an agent", file: e };
    }
    const name = typeof e.name === "string" ? e.name : ((e.name as { en?: string } | undefined)?.en ?? e.id);
    return { id: e.id, name: plain(name) || e.id, ...(e.instructions === undefined ? {} : { file: e.instructions }) };
  });
}

export function agentBackendsOf(m: Manifest | undefined): { id: string; name: string; program?: string; handler?: string }[] {
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  const list = (m?.contributes as { agentBackends?: { id: string; name: unknown; command?: string; handler?: string }[] } | undefined)?.agentBackends ?? [];
  return list.map((b) => {
    const name = typeof b.name === "string" ? b.name : ((b.name as { en?: string } | undefined)?.en ?? b.id);
    return { id: b.id, name: cut(name, 80), ...(b.command !== undefined ? { program: cut(b.command, 200) } : {}), ...(b.handler !== undefined ? { handler: b.handler } : {}) };
  });
}

/** One way a setting feeds what a plugin runs or reaches (`settingFeeds`). */
export interface SettingFeed {
  key: string;
  /** Where in the manifest (a JSON pointer), or the hooks' environment. */
  where: string;
  /** For a host: its template (`${setting:region}.example.com`), from a `network:` grant or a URL field. */
  host?: string;
}

/** Every way a plugin's settings feed what it runs or reaches, as the core expands them (the one scanner: the user's
 *  sealed card for a host that moves, `settingHostTemplates`, and the refusal of a plugin's own change to such a
 *  setting, `settingTemplated`, both read it):
 *  1. a placeholder the expander fills from a setting (`SETTING_FED_PARTS`: `${setting:k}`, `${secret:k}`,
 *     `${secretFile:k}`) in ANY string of the manifest but its own `settings` block: the fields the core fills (a stdio
 *     server's program, arguments and environment, an http server's URL and headers, a hook's or agent backend's
 *     command and arguments, a model's `baseUrl`, a `network:` grant's host) and, over-matching on purpose, any other
 *     string that quotes one (which only asks on a card more often). A string the expander can't parse is still read
 *     token by token;
 *  2. a host template among those: a `network:` grant's host or a URL field's host that names a setting;
 *  3. every plain setting of a plugin with a `command` hook, which gets it in its environment (`hookOptionEnvName`).
 *  A server's `oauth.clientId` counts for none of them. */
export function settingFeeds(m: Manifest | undefined): SettingFeed[] {
  if (m === undefined) return [];
  const out: SettingFeed[] = [];
  const fedKinds = Object.entries(SETTING_FED_PARTS).filter(([, fed]) => fed).map(([k]) => k);
  const token = new RegExp(`\\$\\{(${fedKinds.join("|")}):([^}]+)\\}`, "g");
  const scan = (v: unknown, where: string): void => {
    if (typeof v === "string") {
      // An app's id, sent to the one sign-in service its plugin names, is no program and no host.
      if (!v.includes("${") || /^\/contributes\/mcpServers\/[^/]+\/oauth\/clientId$/.test(where)) return;
      const parsed = parseInterpolation(v);
      if (parsed.ok) {
        for (const part of parsed.parts) if (SETTING_FED_PARTS[part.kind] && "key" in part) out.push({ key: part.key, where });
      } else {
        for (const t of v.matchAll(token)) out.push({ key: t[2]!, where });
      }
      return;
    }
    if (Array.isArray(v)) v.forEach((x, i) => scan(x, `${where}/${i}`));
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) scan(x, `${where}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`);
  };
  const { settings: _settings, ...rest } = m as Manifest & { settings?: unknown };
  scan(rest, "");
  // Host templates: a `network:` grant's host, and a URL field's host.
  const keysOf = (t: string) => [...t.matchAll(/\$\{setting:([A-Za-z0-9_.-]+)\}/g)].map((x) => x[1]!);
  (m.capabilities ?? []).forEach((c, i) => {
    if (typeof c !== "string" || !c.startsWith("network:") || !c.includes("${setting:")) return;
    const host = c.slice("network:".length);
    for (const key of keysOf(host)) out.push({ key, where: `/capabilities/${i}`, host });
  });
  for (const url of urlFields(m)) {
    const host = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1]?.replace(/^[^@]*@/, "");
    if (host === undefined || !host.includes("${setting:")) continue;
    for (const key of keysOf(host)) out.push({ key, where: "a URL field", host });
  }
  // A `command` hook gets every plain setting in its environment.
  const hooks = (m.contributes as { hooks?: unknown } | undefined)?.hooks;
  if (Array.isArray(hooks) && hooks.some((h) => isObject(h) && h.command !== undefined)) {
    for (const [key, f] of Object.entries((m as { settings?: Record<string, { type?: unknown }> }).settings ?? {})) {
      if (f?.type !== "secret") out.push({ key, where: `the command hooks' environment (${hookOptionEnvName(key)})` });
    }
  }
  return out;
}

/** The hosts a plugin's settings feed (the controller's ruling: "hosts from its settings"): each `network:` grant and
 *  each URL field (an http server's `url`, a model's `baseUrl`, a sign-in's URLs, a web UI's URL) whose host names a
 *  `${setting:<key>}`, as its host template (`${setting:region}.example.com`); from `settingFeeds`. A change to one of
 *  those keys changes where the plugin's keys and requests go. */
export function settingHostTemplates(m: Manifest | undefined): { template: string; keys: string[] }[] {
  const out = new Map<string, string[]>();
  for (const f of settingFeeds(m)) {
    if (f.host === undefined) continue;
    const keys = out.get(f.host) ?? [];
    if (!keys.includes(f.key)) keys.push(f.key);
    out.set(f.host, keys);
  }
  return [...out].map(([template, keys]) => ({ template, keys }));
}

/** A host template with the settings' values put in (`${setting:k}` → the value, or `?` when it has none). */
export function settingHost(template: string, values: Readonly<Record<string, unknown>>): string {
  return template.replace(/\$\{setting:([A-Za-z0-9_.-]+)\}/g, (_m, k: string) => {
    const v = values[k];
    return typeof v === "string" || typeof v === "number" ? String(v) : "?";
  });
}

/** Whether a setting feeds anything the plugin runs or reaches (the controller's ruling), by `settingFeeds`: a
 *  placeholder the core fills from it anywhere in the manifest but its own `settings` block (over-matching a string
 *  that merely quotes one, which only asks on a card more often), a host template, or a `command` hook's environment.
 *  A change to one moves where its keys go or what it runs: only the user changes it, on a sealed card. */
export function settingTemplated(m: Manifest | undefined, key: string): boolean {
  return settingFeeds(m).some((f) => f.key === key);
}
