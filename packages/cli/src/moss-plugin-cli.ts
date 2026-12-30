// `moss plugin` (spec §5.6): MOSS's plugin registry from the user's own terminal. Every command but `new` and
// `validate` asks the running daemon, as the `cli` role with this run's harness token; none starts MOSS.
//
//   moss plugin list                          the registry's plugins (`plugin.list`)
//   moss plugin dev <folder>                  adds a development folder (`plugin.dev.add`): from the user's own
//   moss plugin dev add <folder>              terminal it applies at once, no card (the daemon's caller check makes a
//                                               bot's or agent's shell a session, which it refuses)
//   moss plugin dev list | remove <folder> | renew <folder>
//   moss plugin logs <id> [-n <lines>]        a plugin's log, newest last (`plugin.logs`)
//   moss plugin install <folder|id|npm:name[@version]> [--index <url>] [--version <v>]
//                                               installs one; it waits for its OK on a card in the app
//   moss plugin wrap <mcp-config|mcp-url|skill-folder|agent-file|claude-plugin> <file|folder|url|json>
//   moss plugin enable|disable <id>          switches one on or off
//   moss plugin remove <id> [--delete-data] [--yes]   asks y/N first (`--yes` doesn't); `--delete-data` deletes its data too
//   moss plugin update [<id>]                checks the indexes and applies updates (all, or the one named)
//   moss plugin pin|unpin <id>               holds an index or npm plugin at its version, or lets it update
//   moss plugin restart <id>
//   moss plugin index list | add <url> | remove <url>
//   moss plugin info <id>                    one plugin: where from, what it may do, its tools and settings
//   moss plugin new <template> [<folder>]     writes a plugin folder from the plugin SDK's templates
//   moss plugin validate [<folder>] [--json] [--upgrade]   (plugin-validate-cli.ts)
//
// The old Claude-plugin manager (WS-21: install, marketplace, …) is now `moss plugin claude …`.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { PLUGIN_TEMPLATES, templateFiles, templateIdProblem } from "@waifucave/moss-plugin-sdk/templates";
import { t, usage as usageLine, type WordKey } from "./words";

/** One request to the daemon's MOSS server, as the CLI. Rejects with the JSON-RPC error (`code`, `message`). */
export type MossPluginCall = (method: string, params: unknown) => Promise<unknown>;

export interface CliRun {
  code: number;
  output: string;
}

/** The old manager's verbs, now under `moss plugin claude`. */
export const CLAUDE_PLUGIN_VERBS = ["install", "uninstall", "remove", "enable", "disable", "update", "marketplace", "restart"] as const;

const fail = (output: string, code = 1): CliRun => ({ code, output });
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);

export const PLUGIN_USAGE = [
  usageLine("moss plugin list [--json] | info <id>"),
  "       moss plugin install <folder|id|npm:name[@version]> [--index <url>] [--version <v>]",
  "       moss plugin wrap <mcp-config|mcp-url|skill-folder|agent-file|claude-plugin> <file|folder|url|json>",
  "       moss plugin enable <id> | disable <id> | restart <id> | remove <id> [--delete-data] [--yes]",
  "       moss plugin update [<id>] | pin <id> | unpin <id>",
  "       moss plugin index list | index add <url> | index remove <url>",
  "       moss plugin review <card id>",
  "       moss plugin dev <folder> | dev add <folder> | dev list | dev remove <folder> | dev renew <folder>",
  "       moss plugin logs <id> [-n <lines>]",
  `       moss plugin new <${Object.keys(PLUGIN_TEMPLATES).join("|")}> [<folder>] [--name <name>]`,
  "       moss plugin validate [<folder>] [--json] [--upgrade]",
  `       moss plugin claude <list|install|uninstall|enable|disable|update|marketplace|restart> …  ${t("cli.plugin.claudeOnes")}`,
].join("\n");

/** The old manager's verbs that are now MOSS's own (`install`, `remove`…): only the rest point at `claude`. */
export const MOSS_PLUGIN_VERBS = ["install", "wrap", "remove", "enable", "disable", "update", "pin", "unpin", "restart", "index", "info", "review"] as const;

/** A hint for a verb the old manager had, which moved under `moss plugin claude`. */
export function movedVerbHint(verb: string): string | undefined {
  return (CLAUDE_PLUGIN_VERBS as readonly string[]).includes(verb) && !(MOSS_PLUGIN_VERBS as readonly string[]).includes(verb)
    ? t("cli.plugin.moved", { verb })
    : undefined;
}

// ---- list ----

interface Summary {
  id: string;
  name: string;
  version: string;
  state: string;
  reason?: string;
  enabled: boolean;
  source: string;
  dev: boolean;
}

export async function runPluginList(args: readonly string[], call: MossPluginCall): Promise<CliRun> {
  const json = args.includes("--json");
  if (args.some((a) => a !== "--json")) return fail(usageLine("moss plugin list [--json]"), 2);
  let r: { plugins: Summary[] };
  try {
    r = (await call("plugin.list", {})) as { plugins: Summary[] };
  } catch (err) {
    return fail(t("cli.plugin.cantList", { reason: message(err) }));
  }
  if (json) return { code: 0, output: JSON.stringify(r.plugins, null, 2) };
  if (r.plugins.length === 0) return { code: 0, output: t("cli.plugin.none") };
  const rows = r.plugins.map((p) => `${p.id}  ${p.version || "-"}  ${p.enabled ? p.state : t("cli.off")}${p.dev ? `  ${t("cli.plugin.devMark")}` : ""}${p.reason ? `  ${p.reason}` : ""}`);
  return { code: 0, output: rows.join("\n") };
}

// ---- dev ----

interface DevFolder {
  path: string;
  pluginId?: string;
  addedAt: number;
  expiresAt: number;
}

/** A folder the daemon is told about: absolute, and one that exists here as a folder. */
function devPath(raw: string | undefined, cwd: string): { path: string } | { error: string } {
  if (raw === undefined || raw === "") return { error: t("cli.plugin.whichFolder") };
  const path = resolve(cwd, raw);
  let isDir = false;
  try {
    isDir = statSync(path).isDirectory();
  } catch {
    return { error: t("cli.folderMissing", { path }) };
  }
  if (!isDir) return { error: t("cli.notAFolder", { path }) };
  return { path };
}

const untilText = (expiresAt: number, now: number): string => {
  const h = Math.max(0, Math.round((expiresAt - now) / 3_600_000));
  return h === 1 ? t("cli.plugin.devHour") : h > 1 ? t("cli.plugin.devHours", { count: h }) : t("cli.plugin.devSoon");
};

export async function runPluginDev(args: readonly string[], call: MossPluginCall, cwd = process.cwd(), now = Date.now()): Promise<CliRun> {
  const [first, ...rest] = args;
  const usage = usageLine("moss plugin dev <folder> | dev add <folder> | dev list | dev remove <folder> | dev renew <folder>");
  if (first === undefined) return fail(usage, 2);
  if (first === "list") {
    if (rest.length > 0) return fail(usage, 2);
    try {
      const { folders } = (await call("plugin.dev.list", {})) as { folders: DevFolder[] };
      if (folders.length === 0) return { code: 0, output: t("cli.plugin.devNone") };
      return { code: 0, output: folders.map((f) => `${f.path}  ${f.pluginId ?? t("cli.plugin.devNoPlugin")}  ${untilText(f.expiresAt, now)}`).join("\n") };
    } catch (err) {
      return fail(t("cli.plugin.devCantList", { reason: message(err) }));
    }
  }
  if (first === "remove" || first === "renew") {
    if (rest.length !== 1) return fail(usage, 2);
    // A folder already gone from disk can still be removed: the daemon matches what it holds.
    const path = resolve(cwd, rest[0]!);
    try {
      if (first === "remove") {
        await call("plugin.dev.remove", { path });
        return { code: 0, output: t("cli.plugin.devRemoved", { path }) };
      }
      const { expiresAt } = (await call("plugin.dev.renew", { path })) as { expiresAt: number };
      return { code: 0, output: t("cli.plugin.devRenewed", { path, until: untilText(expiresAt, now) }) };
    } catch (err) {
      return fail(t(first === "remove" ? "cli.plugin.cantRemove" : "cli.plugin.devCantRenew", { id: path, reason: message(err) }));
    }
  }
  const target = first === "add" ? rest : [first, ...rest];
  if (target.length !== 1) return fail(usage, 2);
  const p = devPath(target[0], cwd);
  if ("error" in p) return fail(p.error);
  try {
    const r = (await call("plugin.dev.add", { path: p.path })) as { applied: boolean; card?: string };
    if (!r.applied) return { code: 0, output: t("cli.plugin.devWaits", { path: p.path }) };
    return {
      code: 0,
      output: t("cli.plugin.devAdded", { path: p.path }),
    };
  } catch (err) {
    return fail(t("cli.plugin.devCantAdd", { path: p.path, reason: message(err) }));
  }
}

// ---- logs ----

export async function runPluginLogs(args: readonly string[], call: MossPluginCall): Promise<CliRun> {
  const usage = usageLine("moss plugin logs <id> [-n <lines>]");
  let id: string | undefined;
  let lines: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-n" || a === "--lines") {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 5000) return fail(t("cli.plugin.logLines"), 2);
      lines = n;
    } else if (a.startsWith("-")) return fail(`${t("cli.unknownOption", { flag: a })}\n${usage}`, 2);
    else if (id === undefined) id = a;
    else return fail(usage, 2);
  }
  if (id === undefined) return fail(usage, 2);
  try {
    const r = (await call("plugin.logs", { id, ...(lines === undefined ? {} : { lines }) })) as { lines: string[] };
    return { code: 0, output: r.lines.length === 0 ? t("cli.plugin.logNone", { id }) : r.lines.join("\n") };
  } catch (err) {
    return fail(t("cli.plugin.logCant", { id, reason: message(err) }));
  }
}

// ---- new ----

/** `new`'s file writer; a test passes one that fails part-way. */
export type NewFileWriter = (file: string, text: string) => void;
const writeNew: NewFileWriter = (file, text) => writeFileSync(file, text, { flag: "wx" });

export function runPluginNew(args: readonly string[], cwd = process.cwd(), write: NewFileWriter = writeNew): CliRun {
  const usage = usageLine(`moss plugin new <${Object.keys(PLUGIN_TEMPLATES).join("|")}> [<folder>] [--name <name>]`);
  const positionals: string[] = [];
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--name") {
      name = args[++i];
      if (name === undefined || name.trim() === "") return fail(t("cli.plugin.nameTakes"), 2);
    } else if (a.startsWith("-")) return fail(`${t("cli.unknownOption", { flag: a })}\n${usage}`, 2);
    else positionals.push(a);
  }
  const [template, folderArg, ...extra] = positionals;
  if (template === undefined || extra.length > 0) {
    const list = Object.entries(PLUGIN_TEMPLATES).map(([k, made]) => `  ${k.padEnd(8)} ${made.description}`).join("\n");
    return fail(`${usage}\n\n${t("cli.plugin.templates")}\n${list}`, 2);
  }
  if (!(template in PLUGIN_TEMPLATES)) return fail(t("cli.plugin.noTemplate", { name: template, names: Object.keys(PLUGIN_TEMPLATES).join(", ") }), 2);
  const folder = resolve(cwd, folderArg ?? `my-${template}`);
  const id = basename(folder);
  const idProblem = templateIdProblem(id);
  if (idProblem) return fail(t("cli.plugin.folderName", { reason: idProblem }), 2);
  // Never over anything: a folder that exists must be empty.
  if (existsSync(folder) && (!statSync(folder).isDirectory() || readdirSync(folder).length > 0)) return fail(t("cli.plugin.folderTaken", { path: folder }));
  const made = templateFiles(template, { id, name: name ?? titleOf(id) });
  if ("error" in made) return fail(made.error, 2);
  // All or nothing: a write that fails part-way takes back what this run made, the folder too when this run made it
  // (and any parent it made), and only this run's entries when the folder was there and empty.
  let firstMade: string | undefined;
  const madeEntries = new Set<string>();
  try {
    firstMade = mkdirSync(folder, { recursive: true });
    for (const [rel, text] of Object.entries(made.files)) {
      const file = join(folder, ...rel.split("/"));
      const dirMade = mkdirSync(dirname(file), { recursive: true });
      if (dirMade !== undefined) madeEntries.add(dirMade);
      write(file, text);
      madeEntries.add(file);
    }
  } catch (err) {
    let cleaned = true;
    try {
      if (firstMade !== undefined) rmSync(firstMade, { recursive: true, force: true });
      else for (const entry of madeEntries) rmSync(entry, { recursive: true, force: true });
    } catch {
      cleaned = false;
    }
    const why = err instanceof Error ? err.message : String(err);
    return fail(t(cleaned ? "cli.plugin.cantMakeClean" : "cli.plugin.cantMakeLeft", { path: folder, reason: why }));
  }
  return {
    code: 0,
    output: [
      t("cli.plugin.made", { path: folder, template }),
      ...Object.keys(made.files).sort().map((f) => `  ${f}`),
      "",
      t("cli.plugin.madeNext", { path: folder }),
    ].join("\n"),
  };
}

/** A name from an id: `my-tool` becomes `My tool`. */
const titleOf = (id: string): string => {
  const words = id.split("-").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// ---- install, wrap, enable, disable, remove, update, pin, restart, index, info ----

/** What the user's terminal can do for a command: its folder, and a y/N question (false when it can't ask). */
export interface CliIo {
  cwd: string;
  /** Asks a yes/no question; resolves false for anything but yes, and when there's no terminal to ask in. */
  confirm(question: string): Promise<boolean>;
  /** Reads a file the user named (a pasted config's JSON). */
  readText?(path: string): string;
}

const WRAP_KINDS = ["mcp-config", "mcp-url", "skill-folder", "agent-file", "claude-plugin"] as const;

interface Installed {
  id: string;
  state: string;
  more?: { id: string; state: string }[];
}

const okWait = (r: Installed): string =>
  [r, ...(r.more ?? [])].map((x) => (x.state === "found" ? t("cli.plugin.installedWaits", { id: x.id }) : t("cli.plugin.installed", { id: x.id, state: x.state }))).join("\n");

function existsAt(cwd: string, raw: string): string | undefined {
  const p = resolve(cwd, raw);
  return existsSync(p) ? p : undefined;
}

async function runInstall(args: readonly string[], call: MossPluginCall, io: CliIo): Promise<CliRun> {
  const usage = usageLine("moss plugin install <folder|id|npm:name[@version]> [--index <url>] [--version <v>]");
  let index: string | undefined;
  let version: string | undefined;
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--index" || a === "--version") {
      const v = args[++i];
      if (v === undefined || v === "" || v.startsWith("-")) return fail(`${t("cli.needsValue", { flag: a })}\n${usage}`, 2);
      if (a === "--index") index = v;
      else version = v;
    }
    else if (a.startsWith("-")) return fail(`${t("cli.unknownOption", { flag: a })}\n${usage}`, 2);
    else pos.push(a);
  }
  if (pos.length !== 1) return fail(usage, 2);
  const what = pos[0]!;
  let source: Record<string, unknown>;
  if (what.startsWith("npm:")) {
    const spec = what.slice(4);
    // `@scope/name@1.2.3`: the version is after the last @ that isn't the first character.
    const at = spec.lastIndexOf("@");
    const name = at > 0 ? spec.slice(0, at) : spec;
    const v = at > 0 ? spec.slice(at + 1) : version;
    if (name === "") return fail(usage, 2);
    source = { from: "npm", name, ...(v ? { version: v } : {}) };
  } else if (existsAt(io.cwd, what) !== undefined && (what.includes("/") || what.startsWith(".") || (process.platform === "win32" && (what.includes("\\") || /^[A-Za-z]:/.test(what))))) {
    source = { from: "folder", path: existsAt(io.cwd, what) };
  } else if (what.startsWith(".") || isAbsolute(what)) {
    // Written as a path, so never an id: an index would answer that it has no such plugin.
    return fail(t("cli.folderMissing", { path: resolve(io.cwd, what) }));
  } else {
    source = { from: "index", id: what, ...(index ? { index } : {}), ...(version ? { version } : {}) };
  }
  try {
    return { code: 0, output: okWait((await call("plugin.install", { source })) as Installed) };
  } catch (err) {
    return fail(t("cli.plugin.cantInstall", { id: what, reason: message(err) }));
  }
}

async function runWrap(args: readonly string[], call: MossPluginCall, io: CliIo): Promise<CliRun> {
  const usage = usageLine(`moss plugin wrap <${WRAP_KINDS.join("|")}> <file|folder|url|json>`);
  const [kind, value, ...extra] = args;
  if (kind === undefined || value === undefined || extra.length > 0 || !(WRAP_KINDS as readonly string[]).includes(kind)) return fail(usage, 2);
  let v = value;
  if (kind === "mcp-config") {
    // A file holding the config, or the JSON itself.
    const file = existsAt(io.cwd, value);
    if (file !== undefined) {
      try {
        v = (io.readText ?? ((p: string) => readFileSync(p, "utf8")))(file);
      } catch (err) {
        return fail(t("cli.cantRead", { id: file, reason: message(err) }));
      }
    }
  } else if (kind !== "mcp-url") {
    const p = existsAt(io.cwd, value);
    if (p === undefined) return fail(t("cli.folderMissing", { path: resolve(io.cwd, value) }));
    v = p;
  }
  try {
    return { code: 0, output: okWait((await call("plugin.install", { source: { from: "wrap", kind, value: v } })) as Installed) };
  } catch (err) {
    return fail(t("cli.plugin.cantWrap", { reason: message(err) }));
  }
}

const oneId = (args: readonly string[], usage: string): string | CliRun => (args.length === 1 && !args[0]!.startsWith("-") ? args[0]! : fail(usage, 2));

async function plainName(call: MossPluginCall, id: string): Promise<string> {
  try {
    const { plugin } = (await call("plugin.get", { id })) as { plugin: { name: unknown } };
    const n = plugin.name;
    return typeof n === "string" ? n : (n as { en?: string } | undefined)?.en ?? id;
  } catch {
    return id;
  }
}

async function runRemove(args: readonly string[], call: MossPluginCall, io: CliIo): Promise<CliRun> {
  const usage = usageLine("moss plugin remove <id> [--delete-data] [--yes]");
  const yes = args.includes("--yes") || args.includes("-y");
  const deleteData = args.includes("--delete-data");
  const id = oneId(args.filter((a) => a !== "--yes" && a !== "-y" && a !== "--delete-data"), usage);
  if (typeof id !== "string") return id;
  const name = await plainName(call, id);
  const what = deleteData ? t("cli.plugin.removeAll") : t("cli.plugin.removeKeep");
  if (!yes && !(await io.confirm(t("cli.plugin.askRemove", { name, id, what })))) {
    return fail(t("cli.plugin.notRemoved", { id }));
  }
  try {
    await call("plugin.remove", { id, ...(deleteData ? { deleteData: true } : {}) });
    return { code: 0, output: deleteData ? t("cli.plugin.removedAll", { id }) : t("cli.plugin.removed", { id }) };
  } catch (err) {
    return fail(t("cli.plugin.cantRemove", { id, reason: message(err) }));
  }
}

async function runUpdate(args: readonly string[], call: MossPluginCall): Promise<CliRun> {
  if (args.length > 1 || args.some((a) => a.startsWith("-"))) return fail(usageLine("moss plugin update [<id>]"), 2);
  try {
    const r = (await call("plugin.update", args[0] !== undefined ? { id: args[0] } : {})) as {
      updated: { id: string; from: string; to: string }[];
      offered?: { id: string; from: string; to: string; why: string }[];
      failed?: { id: string; from: string; to: string; why: string }[];
    };
    const lines = [
      ...r.updated.map((u) => t("cli.plugin.updated", { id: u.id, from: u.from, to: u.to })),
      ...(r.offered ?? []).map((u) => t("cli.plugin.offered", { id: u.id, from: u.from, to: u.to, reason: u.why })),
      ...(r.failed ?? []).map((u) => t("cli.plugin.updateFailed", { id: u.id, from: u.from, to: u.to, reason: u.why })),
    ];
    return { code: (r.failed ?? []).length > 0 ? 1 : 0, output: lines.length > 0 ? lines.join("\n") : t("cli.plugin.upToDate") };
  } catch (err) {
    return fail(t("cli.plugin.cantUpdate", { reason: message(err) }));
  }
}

async function runIndex(args: readonly string[], call: MossPluginCall): Promise<CliRun> {
  const usage = usageLine("moss plugin index list | index add <url> | index remove <url>");
  const [sub, ...rest] = args;
  try {
    if (sub === "list" && rest.length === 0) {
      const { indexes } = (await call("plugin.index.list", {})) as { indexes: { url: string; name?: string; lastCheckedAt?: number; error?: string }[] };
      if (indexes.length === 0) return { code: 0, output: t("cli.plugin.indexNone") };
      return { code: 0, output: indexes.map((i) => `${i.url}${i.name ? `  ${i.name}` : ""}${i.error ? `  ${t("cli.plugin.indexFailed", { reason: i.error })}` : ""}`).join("\n") };
    }
    if (sub === "add" && rest.length === 1) {
      const [url] = rest as [string];
      if (!URL.canParse(url)) return fail(t("cli.plugin.indexBad", { url }), 2);
      await call("plugin.index.add", { url });
      return { code: 0, output: t("cli.plugin.indexAdded", { url }) };
    }
    if (sub === "remove" && rest.length === 1) {
      await call("plugin.index.remove", { url: rest[0] });
      return { code: 0, output: t("cli.plugin.removed", { id: String(rest[0]) }) };
    }
  } catch (err) {
    return fail(t(sub === "add" ? "cli.plugin.indexCantAdd" : sub === "remove" ? "cli.plugin.indexCantRemove" : "cli.plugin.indexCantList", { reason: message(err) }));
  }
  return fail(usage, 2);
}

/** The Review on a waiting plugin card (the owner's ruling, 2026-11-13): asks for it and waits for its report. Advice
 *  only: it answers nothing. */
export async function runReview(args: readonly string[], call: MossPluginCall, o: { waitMs?: number; everyMs?: number } = {}): Promise<CliRun> {
  if (args.length !== 1) return fail(usageLine("moss plugin review <card id>"), 2);
  const card = args[0]!;
  const end = Date.now() + (o.waitMs ?? 200_000);
  try {
    for (;;) {
      const r = (await call("plugin.review", { card })) as { state: string; pluginId: string; report?: string; why?: string };
      if (r.state === "done") return { code: 0, output: `${r.pluginId}:\n${r.report ?? ""}` };
      if (r.state !== "running") return fail(r.why ?? t("cli.plugin.reviewUnfinished"));
      if (Date.now() > end) return fail(t("cli.plugin.reviewRunning"));
      await new Promise((res) => setTimeout(res, o.everyMs ?? 1500));
    }
  } catch (err) {
    return fail(t("cli.plugin.cantReview", { id: card, reason: message(err) }));
  }
}

async function runInfo(args: readonly string[], call: MossPluginCall): Promise<CliRun> {
  const id = oneId(args, usageLine("moss plugin info <id>"));
  if (typeof id !== "string") return id;
  try {
    const { plugin: p } = (await call("plugin.get", { id })) as { plugin: { id: string; name: unknown; version: string; state: string; reason?: string; source: string; enabled: boolean; pinned: boolean; capabilities: string[]; networkHosts: string[]; manifest: { contributes?: { mcpServers?: Record<string, { tools?: Record<string, unknown> }> } }; provenance: { by: string; index?: { url: string }; npm?: { name: string }; wrapped?: { from: string; network?: string; reads?: string[] } } } };
    const settings = await call("plugin.settings.get", { id }).then((r) => (r as { settings: { key: string; type: string; value?: unknown; set?: boolean }[] }).settings, () => []);
    const name = typeof p.name === "string" ? p.name : (p.name as { en?: string } | undefined)?.en ?? p.id;
    const servers = Object.entries(p.manifest.contributes?.mcpServers ?? {});
    const from = p.provenance.index ? t("cli.plugin.fromIndex", { url: p.provenance.index.url }) : p.provenance.npm ? `npm (${p.provenance.npm.name})` : p.provenance.wrapped ? t("cli.plugin.fromWrapped", { from: p.provenance.wrapped.from }) : p.source;
    const lines = [
      `${name} (${p.id}) ${p.version}`,
      `${t("cli.plugin.state", { state: `${p.state}${p.reason ? `: ${p.reason}` : ""}` })}${p.pinned ? t("cli.plugin.pinnedNote") : ""}`,
      t("cli.plugin.from", { from, by: p.provenance.by }),
      t("cli.plugin.may", { what: [...p.capabilities, ...p.networkHosts.map((h) => t("cli.plugin.reach", { host: h })), ...(p.provenance.wrapped?.network === "any" ? [t("cli.plugin.reachAny")] : []), ...(p.provenance.wrapped?.reads ?? []).map((r) => t("cli.plugin.read", { path: r }))].join(", ") || t("cli.plugin.mayNothing") }),
      `${t("cli.plugin.tools", { names: servers.flatMap(([, s]) => Object.keys(s.tools ?? {})).join(", ") || t("cli.plugin.toolsNone") })}${servers.length > 0 ? t("cli.plugin.servers", { names: servers.map(([n]) => n).join(", ") }) : ""}`,
      ...settings.map((s) => t("cli.plugin.setting", { key: s.key, value: s.type === "secret" ? t(s.set ? "cli.plugin.keySaved" : "cli.plugin.keyNone") : JSON.stringify(s.value ?? null) })),
    ];
    return { code: 0, output: lines.join("\n") };
  } catch (err) {
    return fail(t("cli.cantRead", { id, reason: message(err) }));
  }
}

/** The registry's change commands. Each reaches the running daemon as the `cli` role (the user's own terminal):
 *  no card for a removal (it asks y/N here), an update or a development folder, as the rulings say. */
const CANT: Readonly<Record<string, WordKey>> = { enable: "cli.plugin.cantEnable", disable: "cli.plugin.cantDisable", restart: "cli.plugin.cantRestart", pin: "cli.plugin.cantPin", unpin: "cli.plugin.cantUnpin" };

export async function runPluginCommand(verb: string, args: readonly string[], call: MossPluginCall, io: CliIo): Promise<CliRun> {
  const simple = async (method: string, params: unknown, done: string): Promise<CliRun> => {
    try {
      await call(method, params);
      return { code: 0, output: done };
    } catch (err) {
      return fail(t(CANT[verb] ?? "cli.plugin.cantChange", { id: (params as { id?: string }).id ?? "", reason: message(err), verb }));
    }
  };
  switch (verb) {
    case "install":
      return runInstall(args, call, io);
    case "wrap":
      return runWrap(args, call, io);
    case "enable":
    case "disable": {
      const id = oneId(args, usageLine(`moss plugin ${verb} <id>`));
      if (typeof id !== "string") return id;
      return simple("plugin.setEnabled", { id, enabled: verb === "enable" }, t(verb === "enable" ? "cli.plugin.isOn" : "cli.plugin.isOff", { id }));
    }
    case "restart": {
      const id = oneId(args, usageLine("moss plugin restart <id>"));
      if (typeof id !== "string") return id;
      return simple("plugin.restart", { id }, t("cli.plugin.restarted", { id }));
    }
    case "pin":
    case "unpin": {
      const id = oneId(args, usageLine(`moss plugin ${verb} <id>`));
      if (typeof id !== "string") return id;
      return simple("plugin.pin", { id, pinned: verb === "pin" }, verb === "pin" ? t("cli.plugin.pinned", { id }) : t("cli.plugin.unpinned", { id }));
    }
    case "remove":
      return runRemove(args, call, io);
    case "update":
      return runUpdate(args, call);
    case "index":
      return runIndex(args, call);
    case "info":
      return runInfo(args, call);
    case "review":
      return runReview(args, call);
    default:
      return fail(PLUGIN_USAGE, 2);
  }
}
