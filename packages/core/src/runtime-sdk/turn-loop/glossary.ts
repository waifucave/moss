// `Glossary` (spec §6.8 [D]): the one tool for finding and loading anything a bot might want, replacing `Skill` and
// `ToolSearch`. Owner: lane A.
//
// * **`Glossary(query?, load?)`,** each one value or many, several searches and loads in one call.
// * **`query`** searches the index and answers each match's name, what it is and a short description: tools (the
//   on-demand ones as well as the rest), skills, agent definitions, plugins (with the add-ons a plugin takes) and
//   extension points (their shape, who fills them, and whether filling one replaces shipped UI).
// * **`load`:** a tool becomes callable (the runtime loads it through its own `select:` path, `hostToolSearch` in the
//   agent SDK: the same pool and refusals as `ToolSearch`), a skill's instructions are returned, an agent definition is
//   described for `Agent`, a point is described. A plugin is the way into what it offers a bot (the coordinator's ruling
//   of try 14e): its state, its MCP servers' instructions, an index of its tools (each with its one line), skills,
//   agent definitions and points, its children by their own ids; and its own tools become callable in the same call,
//   up to `PLUGIN_LOAD_MAX_TOOLS` (each call still judged as that tool), past which it says to load the ones needed. Its
//   search line says what loading it gives. A plugin a bot built that is stopped or waits for the user's OK is listed to
//   that bot alone, with its state and where its log is. Loading changes nothing about a plugin: it starts, installs
//   and grants nothing.
// * **The index** holds names, descriptions, tool schemas and every `SKILL.md`'s full text, rebuilt from the plugin
//   registry at each call (it is small, and a plugin installed, changed or removed shows at once).
// * **Search** is keyword search over names, descriptions and the skills' text. The spec's semantic half (a small
//   local embedding model) is not here yet; keyword search is its stated fallback.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { skillItem } from "@waifucave/moss-plugin-sdk";
import type { PluginRegistry } from "../../contracts/plugin-registry";
import type { BotMcpServer, CoreToolDef } from "./servers";
import { pluginText, textsWithLoad } from "./plugin-texts";
import { RUN_TOOL_NAME } from "../../tree/run-tool-call";
import { SUGGEST_NAME } from "../../registry/suggest";
import { heldIn, heldWords, type HeldTools } from "../../agents/held-tools";
import { connectorList, foundBy, partList, setUpList } from "../../registry/connector-list";
import { fitting } from "../../registry/word-match";

export const GLOSSARY_TOOL_NAME = "Glossary";

/** One thing the index knows. */
export interface GlossaryItem {
  /** `environment tool`: a tool only another of the person's environments has (`tree/run-tool.ts`): found, never loaded; its
   *  `body` is its name, environment, description and input schema, to run with `run_tool`.
   *  `connector`: a service or an app of the person's that isn't connected, from MOSS's own list: shown, never loaded; `Suggest` proposes it. */
  kind: "tool" | "skill" | "agent" | "plugin" | "point" | "environment tool" | "connector";
  name: string;
  description: string;
  /** What `load` answers for a skill (its instructions), an agent definition, a plugin or a point. */
  body?: string;
  /** The tools loading it makes callable (a plugin's own, at most `PLUGIN_LOAD_MAX_TOOLS`). */
  loads?: readonly string[];
  /** Extra text the search reads but never shows (a tool's schema). */
  searchText?: string;
  /** A tool that waits to be loaded: a search it plainly fits loads it, again too: what a conversation had is gone once it starts over. */
  held?: true;
}

export interface GlossaryDeps {
  /** Whether a search loads what plainly fits (`addsToolsAtEnd` of the model in use now); absent: it does. */
  searchLoads?(): boolean;
  modelName?(name: string): string;
  /** The session's tools, loaded or on-demand: `name`, its description and schema. */
  tools(): readonly { name: string; description?: string; inputSchema?: unknown; held?: boolean }[];
  /** The plugin registry, for skills, agent definitions, plugins and points; the session's own scope applies. */
  registry?: Pick<PluginRegistry, "entries" | "get" | "list" | "points">;
  /** Whether a plugin's entries reach this session (its `scope`, or the entry's own `entryScope`, and `onlyBackends`);
   *  every one by default. */
  serves?(pluginId: string, entryScope?: unknown): boolean;
  /** The plugins' MCP servers this session has (each with its plugin, its instructions and its tools), for what a
   *  plugin offers. */
  servers?(): readonly Pick<BotMcpServer, "server" | "plugin" | "instructions" | "tools">[];
  /** The session's bot: a plugin it built that is stopped or waits for the OK is listed to it. */
  bot?: string;
  /** The tools only other environments have, found before attaching (`otherToolItems`): found by a
   *  search with their schema, never loaded (they run with `run_tool`). */
  others?(): readonly { name: string; description: string; body: string; searchText: string; /** One of the person's own apps, on an environment that is on: connected there. */ plugin?: string }[];
  /** The plugin texts the conversation has had (`plugin-texts.ts`), kept by the session: `change` runs on it and says what it answers. */
  told?<T>(change: (told: Set<string>) => T): T;
  /** The tools a load made callable, by the names they were asked for with. */
  loaded?(tools: readonly string[]): void;
  /** The plugins of this session whose tools aren't listed yet, after waiting a moment for them (`stillAfterWait`): named in the answer, never taken for
   *  nothing found. */
  starting?(): Promise<readonly { id: string; name: string }[]>;
  /** What to say of a name that was a tool once (`gone-tools.ts`). */
  gone?: Readonly<Record<string, string>>;
  /** What a plugin that is on still waits for, in words (`registry/waits.ts`). `ask`: it is being loaded, so the person is shown the sign-in here. */
  waiting?(pluginId: string, ask: boolean): string | undefined;
}

/** The most tools loading a plugin makes callable at once; past it, the bot loads the ones it needs by name. */
export const PLUGIN_LOAD_MAX_TOOLS = 50;
/** The registry states a bot's own plugin is listed in, to it alone, while it doesn't run. */
const BUILDER_STATES: ReadonlySet<string> = new Set(["stopped", "found", "off"]);

/** How many matches one query answers. */
const MAX_MATCHES = 12;
/** How much of one skill's instructions `load` returns. */
export const SKILL_BODY_MAX_CHARS = 60_000;
const SKILL_FILE_MAX_BYTES = 256 * 1024;

function asList(v: unknown): string[] {
  if (typeof v === "string") return v.trim() === "" ? [] : [v.trim()];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  return [];
}

function textOf(t: unknown): string {
  if (typeof t === "string") return t;
  if (t !== null && typeof t === "object" && typeof (t as { en?: unknown }).en === "string") return (t as { en: string }).en;
  return "";
}

/** `---` frontmatter's `name` and `description`, and the text after it. */
export function parseFrontmatter(text: string): { name?: string; description?: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (m === null) return { body: text };
  const out: { name?: string; description?: string; body: string } = { body: text.slice(m[0].length) };
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (kv === null) continue;
    const value = kv[2]!.trim().replace(/^["']|["']$/g, "");
    if (kv[1] === "name") out.name = value;
    else out.description = value;
  }
  return out;
}

/** A file inside a plugin's folder, read only as a regular file of its own there (never through a link). */
function readInside(folder: string, rel: string): string | undefined {
  try {
    const root = realpathSync(folder);
    const path = resolve(root, rel);
    const r = relative(root, path);
    if (r.startsWith("..") || isAbsolute(r)) return undefined;
    const real = realpathSync(path);
    const rr = relative(root, real);
    if (rr.startsWith("..") || isAbsolute(rr)) return undefined;
    const st = lstatSync(real);
    if (!st.isFile() || st.size > SKILL_FILE_MAX_BYTES) return undefined;
    return readFileSync(real, "utf8");
  } catch {
    return undefined;
  }
}

/** A plugin's agent definition, as the Agent tool takes it (`agent: "<plugin>:<id>"`): its words only. It names a
 *  backend, a model and an effort the bot could pass itself; its folder, computer and plugin lists are never taken. */
export interface AgentDefinition {
  pluginId: string;
  id: string;
  name: string;
  /** The definition's instructions, which go before the bot's own brief. */
  prompt: string;
  backend?: string;
  model?: string;
  effort?: string;
  /** The tools its file holds it to (agents/held-tools.ts). */
  held?: HeldTools;
}

/** A definition's display name: plain text on one line, no control or direction marks, at most 80 characters. */
export function plainName(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
}
/** A backend's or a model's id as a definition may name one; anything else is left for the bot to give. */
const ID_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:\/@-]{0,127}$/;
/** An agent definition's own scope (`own-bot`: inside its plugin's bot), where it has one. */
const entryScopeOf = (v: unknown): unknown => (typeof v === "object" && v !== null ? (v as { scope?: unknown }).scope : undefined);

/** An effort level: a word, as the backends name theirs (low, medium, high, xhigh, max). */
const EFFORT = /^[a-z][a-z0-9_-]{0,31}$/;

const heldOf = (raw: string | undefined): { held?: HeldTools } => { const held = raw === undefined ? undefined : heldIn(raw); return held === undefined ? {} : { held }; };
/** What a listing says of a definition's list. */
const heldSaid = (raw: string | undefined): string => { const { held } = heldOf(raw); return held === undefined ? "" : ` Its tools: ${heldWords(held)} (start it with moss-code, on this environment).`; };

/** The agent definition `name` names (`<plugin>:<id>`, as Glossary lists it), from a plugin whose entries reach this
 *  session; undefined for any other name. */
export function agentDefinitionOf(reg: Pick<PluginRegistry, "entries" | "get">, name: string, serves: (pluginId: string, entryScope?: unknown) => boolean = () => true): AgentDefinition | undefined {
  for (const c of reg.entries("agents")) {
    if (c.state !== "active" || !serves(c.pluginId, entryScopeOf(c.value))) continue;
    const record = reg.get(c.pluginId);
    if (record === undefined) continue;
    if (typeof c.value === "string") {
      const raw = readInside(record.folder, c.value);
      if (raw === undefined) continue;
      const fm = parseFrontmatter(raw);
      const id = fm.name ?? c.value.split("/").pop()!.replace(/\.md$/i, "");
      if (`${c.pluginId}:${id}` === name) return { pluginId: c.pluginId, id, name: plainName(id) || id, prompt: fm.body.trim().slice(0, 20_000), ...heldOf(raw) };
    } else if (c.value !== null && typeof c.value === "object") {
      const v = c.value as { id?: string; name?: unknown; backend?: unknown; model?: unknown; effort?: unknown; instructions?: string };
      const id = v.id ?? "agent";
      if (`${c.pluginId}:${id}` !== name) continue;
      const text = v.instructions === undefined ? undefined : readInside(record.folder, v.instructions);
      const body = text === undefined ? "" : parseFrontmatter(text).body.trim();
      return {
        pluginId: c.pluginId, id, name: plainName(textOf(v.name)) || id, prompt: body.slice(0, 20_000), ...heldOf(text),
        ...(typeof v.backend === "string" && ID_TOKEN.test(v.backend) ? { backend: v.backend } : {}),
        ...(typeof v.model === "string" && ID_TOKEN.test(v.model) ? { model: v.model } : {}),
        ...(typeof v.effort === "string" && EFFORT.test(v.effort) ? { effort: v.effort } : {}),
      };
    }
  }
  return undefined;
}

/** The skill files a `skills` entry names: Markdown files (a glob of SKILL.md files, the usual entry), or the skill
 *  folders that hold them (`skills/pdf-tools`, as a wrapped skill folder's generated manifest names its one skill; a
 *  glob of folders), each folder's `SKILL.md`. A folder entry used to match no file at all, so a wrapped skill never reached the index (the acceptance's
 *  arrivals row, 2026-11-13). */
function skillFiles(folder: string, pattern: string): string[] {
  const p = pattern.replace(/^\.\//, "").replace(/\/+$/, "");
  try {
    const glob = new Bun.Glob(/\.md$/i.test(p) ? p : `${p}/SKILL.md`);
    return [...glob.scanSync({ cwd: folder, onlyFiles: true, followSymlinks: false })].filter((p) => /(^|\/)SKILL\.md$/i.test(p) || p.toLowerCase().endsWith(".md")).slice(0, 1000);
  } catch {
    return [];
  }
}

/** Everything the index knows now. */
export function glossaryIndex(deps: GlossaryDeps): GlossaryItem[] {
  const items: GlossaryItem[] = [];
  const serves = deps.serves ?? (() => true);
  for (const t of deps.tools()) {
    let schema = "";
    try { schema = JSON.stringify(t.inputSchema ?? {}); } catch { schema = ""; }
    items.push({ kind: "tool", name: t.name, description: (t.description ?? "").split("\n")[0]!.slice(0, 300), searchText: `${t.description ?? ""} ${schema}`, ...(t.held === true ? { held: true as const } : {}) });
  }
  const others = deps.others?.() ?? [], connected = new Set(others.flatMap((o) => (o.plugin === undefined ? [] : [o.plugin])));
  for (const o of others) items.push({ kind: "environment tool", name: o.name, description: o.description, body: o.body, searchText: o.searchText });
  const reg = deps.registry;
  if (reg === undefined) return items;
  // Only where the session can propose one; in memory, and no field but these: a picture of one is up to 64 KiB.
  if (items.some((i) => i.kind === "tool" && i.name === SUGGEST_NAME)) {
    const plugins = reg.list(), open = [...partList(plugins).filter((p) => !p.on && !connected.has(p.plugin)), ...connectorList(plugins).filter((c) => c.plugin === undefined).map((c) => ({ id: c.id, name: c.name, about: c.about, finds: foundBy(c.id) })), ...setUpList(plugins).filter((p) => !p.on).map((p) => ({ ...p, finds: foundBy(p.id) }))];
    for (const { id, name, about, finds } of open) items.push({ kind: "connector", name: id, description: `${name}, not connected. ${about}`.slice(0, 300), body: `${name} isn't connected. ${about} ${CONNECT_HINT}`, searchText: `${finds} connect` });
  }
  for (const c of reg.entries("skills")) {
    const item = skillItem(c.value);
    if (c.state !== "active" || item === undefined || !serves(c.pluginId, item.scope)) continue;
    const record = reg.get(c.pluginId);
    if (record === undefined) continue;
    for (const rel of skillFiles(record.folder, item.path)) {
      const raw = readInside(record.folder, rel);
      if (raw === undefined) continue;
      const fm = parseFrontmatter(raw);
      const dirName = rel.split("/").slice(-2, -1)[0] ?? rel;
      const name = `${c.pluginId}:${fm.name ?? dirName}`;
      items.push({ kind: "skill", name, description: (fm.description ?? fm.body.trim().split("\n")[0] ?? "").slice(0, 300), body: fm.body, searchText: fm.body });
    }
  }
  for (const c of reg.entries("agents")) {
    if (c.state !== "active" || !serves(c.pluginId, entryScopeOf(c.value))) continue;
    const record = reg.get(c.pluginId);
    if (record === undefined) continue;
    if (typeof c.value === "string") {
      const raw = readInside(record.folder, c.value);
      if (raw === undefined) continue;
      const fm = parseFrontmatter(raw);
      const base = c.value.split("/").pop()!.replace(/\.md$/i, "");
      items.push({ kind: "agent", name: `${c.pluginId}:${fm.name ?? base}`, description: (fm.description ?? "").slice(0, 300), body: `An agent definition for Agent (pass it as the agent).${heldSaid(raw)}\n\n${fm.body.trim()}`, searchText: fm.body });
    } else if (c.value !== null && typeof c.value === "object") {
      const v = c.value as { id?: string; name?: unknown; backend?: string; model?: string; effort?: string; instructions?: string };
      const instructions = v.instructions === undefined ? undefined : readInside(record.folder, v.instructions);
      const facts = [v.backend && `backend ${v.backend}`, v.model && `model ${v.model}`, v.effort && `effort ${v.effort}`].filter(Boolean).join(", ");
      items.push({
        kind: "agent", name: `${c.pluginId}:${v.id ?? "agent"}`, description: `${textOf(v.name)}${facts ? ` (${facts})` : ""}`.slice(0, 300),
        body: `An agent definition for Agent (pass it as the agent): ${textOf(v.name)}${facts ? `, ${facts}` : ""}.${heldSaid(instructions)}${instructions === undefined ? "" : `\n\n${instructions.trim()}`}`,
        ...(instructions === undefined ? {} : { searchText: instructions }),
      });
    }
  }
  const servers = deps.servers?.() ?? [];
  const points = reg.points();
  const records = reg.list();
  const sentence = (t: string) => (t === "" || /[.!?:]$/.test(t) ? t : `${t}.`);
  for (const p of records) {
    // Listed where any part of it reaches the session: its scope, or one of its servers' own (a bot plugin whose
    // persona is its own bot's can still serve every bot a tool). Its builder's stopped plugin is listed below anyway.
    const running = p.state === "running" || p.state === "waiting";
    if (running && !serves(p.id) && !servers.some((sv) => sv.plugin === p.id)) continue;
    const name = textOf(p.name) || p.id;
    const manifest = p.manifest as { description?: unknown; addons?: { description?: unknown } } | undefined;
    const addons = textOf(manifest?.addons?.description);
    const description = textOf((p as { description?: unknown }).description ?? manifest?.description);
    if (!running) {
      // A bot's own plugin that doesn't run (stopped by the crash rules or the user, or waiting for the user's OK):
      // listed to its builder alone, so it finds it exactly when it has to fix it. Nothing of it is loaded.
      const top = p.parent ?? (p.id.includes("/") ? p.id.slice(0, p.id.indexOf("/")) : undefined);
      const prov = (p as { provenance?: { by?: string; bot?: string } }).provenance ?? (top !== undefined ? (reg.get(top) as { provenance?: { by?: string; bot?: string } } | undefined)?.provenance : undefined);
      if (deps.bot === undefined || !BUILDER_STATES.has(p.state) || prov?.by !== "bot" || prov.bot !== deps.bot) continue;
      const state = p.state === "found" ? "waiting for the user's OK" : p.state === "off" ? "switched off" : "stopped";
      const reason = textOf((p as { reason?: unknown }).reason);
      const why = `${state}${reason ? ` (${reason.replace(/[.\s]+$/, "")})` : ""}`;
      items.push({
        kind: "plugin", name: p.id, description: `${name}, which you built: ${why}. PluginStatus ${p.id} has the log.`.slice(0, 300),
        body: [`Plugin ${p.id} (${name}), which you built: ${why}.`, description, `PluginStatus ${p.id} has the log. Nothing of it can be loaded until it runs.`].filter(Boolean).join("\n"),
      });
      continue;
    }
    // What it offers a bot: its own MCP servers' instructions and tools, skills, agent definitions and points (its
    // children's are theirs, under their own ids).
    const own = servers.filter((sv) => sv.plugin === p.id);
    const instructions = own.map(pluginText).filter((t): t is string => t !== undefined);
    const modelName = deps.modelName ?? ((name: string) => name);
    const tools = own.flatMap((sv) => sv.tools.map((t) => ({ name: modelName(`mcp__${sv.server}__${t.name}`), line: (t.description ?? "").split("\n")[0]!.trim().slice(0, 200) })));
    const skills = items.filter((i) => i.kind === "skill" && i.name.startsWith(`${p.id}:`));
    const agents = items.filter((i) => i.kind === "agent" && i.name.startsWith(`${p.id}:`));
    const declared = points.filter((pt) => pt.declaredBy !== "core" && pt.declaredBy.pluginId === p.id);
    const children = records.filter((c) => c.parent === p.id || (c.parent === undefined && c.id.startsWith(`${p.id}/`))).filter((c) => (c.state === "running" || c.state === "waiting") && serves(c.id));
    const gives = [
      tools.length > 0 ? `${tools.length} tool${tools.length === 1 ? "" : "s"}` : undefined,
      instructions.length > 0 ? "instructions" : undefined,
      skills.length > 0 ? `${skills.length} skill${skills.length === 1 ? "" : "s"}` : undefined,
      agents.length > 0 ? `${agents.length} agent definition${agents.length === 1 ? "" : "s"}` : undefined,
      declared.length > 0 ? `${declared.length} point${declared.length === 1 ? "" : "s"}` : undefined,
      children.length > 0 ? `${children.length} child plugin${children.length === 1 ? "" : "s"}` : undefined,
    ].filter((x): x is string => x !== undefined);
    const waits = running ? deps.waiting?.(p.id, false) : undefined;
    // What it waits for stands first: it names the plugin itself.
    const headline = waits === undefined ? `${name}${description ? `: ${description}` : ""}` : `${waits}${description ? ` ${description}` : ""}`;
    if (gives.length === 0) {
      // Nothing for bots (a theme, a layout): what it is, as before.
      items.push({
        kind: "plugin", name: p.id, description: headline.slice(0, 300),
        body: [`Plugin ${p.id} (${name}), ${p.state}.`, waits, description, addons ? `It takes add-ons: ${addons}` : undefined].filter(Boolean).join("\n"),
        ...(addons ? { searchText: addons } : {}),
      });
      continue;
    }
    const loads = tools.length <= PLUGIN_LOAD_MAX_TOOLS ? tools.map((t) => t.name) : [];
    const body = [
      `Plugin ${p.id} (${name}), ${p.state}.${description ? ` ${sentence(description)}` : ""}`,
      ...(waits === undefined ? [] : [waits]),
      ...(instructions.length > 0 ? [`Its instructions:\n${instructions.join("\n\n")}`] : []),
      ...(tools.length > 0 ? [[
        tools.length <= PLUGIN_LOAD_MAX_TOOLS
          ? `Its tools, loaded now (call them by name):`
          : `Its tools (${tools.length}, more than ${PLUGIN_LOAD_MAX_TOOLS} at once: load the ones you need by name with Glossary):`,
        ...tools.map((t) => `- ${t.name}${t.line ? `: ${t.line}` : ""}`),
      ].join("\n")] : []),
      ...(skills.length > 0 ? [["Its skills (load one by name for its instructions):", ...skills.map((i) => `- ${i.name}${i.description ? `: ${i.description}` : ""}`)].join("\n")] : []),
      ...(agents.length > 0 ? [["Its agent definitions (for Agent):", ...agents.map((i) => `- ${i.name}${i.description ? `: ${i.description}` : ""}`)].join("\n")] : []),
      ...(declared.length > 0 ? [["The points it declares:", ...declared.map((pt) => `- ${pt.name} (${pt.spot ? "UI spot" : "extension point"}, shape ${String(pt.shape)})`)].join("\n")] : []),
      ...(children.length > 0 ? [["Its child plugins (load each by its id for what it offers):", ...children.map((c) => `- ${c.id} (${textOf(c.name) || c.id})`)].join("\n")] : []),
      ...(addons ? [`It takes add-ons: ${addons}`] : []),
    ].join("\n\n");
    items.push({
      kind: "plugin", name: p.id,
      description: `${headline.slice(0, 220)} (load it for ${gives.join(", ")})`.slice(0, 300),
      body,
      ...(loads.length > 0 ? { loads } : {}),
      searchText: [addons, ...tools.map((t) => `${t.name} ${t.line}`), ...instructions].filter(Boolean).join(" ").slice(0, 20_000),
    });
  }
  for (const pt of points) {
    if (!pt.active) continue;
    const occupants = reg.entries(pt.name).filter((e) => e.state === "active").map((e) => e.pluginId);
    const decl = pt.decl as { replaces?: unknown; description?: unknown; props?: unknown; fields?: unknown } | undefined;
    const by = pt.declaredBy === "core" ? "the core" : pt.declaredBy.pluginId;
    const replaces = decl?.replaces === true;
    items.push({
      kind: "point", name: pt.name, description: `${pt.spot ? "UI spot" : "extension point"} (${String(pt.shape)}), declared by ${by}`.slice(0, 300),
      body: [
        `${pt.spot ? "UI spot" : "Extension point"} ${pt.name}, shape ${String(pt.shape)}, declared by ${by}.`,
        textOf(decl?.description),
        decl?.props !== undefined || decl?.fields !== undefined ? `Fields: ${JSON.stringify(decl?.props ?? decl?.fields).slice(0, 2000)}` : undefined,
        `Filled now by: ${occupants.length > 0 ? [...new Set(occupants)].join(", ") : "nothing"}.`,
        replaces ? "Filling it replaces shipped UI." : undefined,
      ].filter(Boolean).join("\n"),
    });
  }
  return items;
}

const TOKEN = /[\p{L}\p{N}]+/gu;
function tokens(s: string): string[] {
  return (s.toLowerCase().match(TOKEN) ?? []).filter((t) => t.length > 1 || /\d/.test(t));
}

/** Words that say nothing of what is searched for; a query of nothing else is searched as it is. */
const FILLERS: ReadonlySet<string> = new Set(["an", "the", "me", "my", "to", "of", "for", "in", "on", "is", "it", "and", "or", "with", "we", "you", "please", "some"]);

/** The most tools a search loads by itself, over all of a call. */
export const SEARCH_LOADS_MAX = 5;

/** The words a query is searched by. */
function wordsOf(query: string): string[] {
  const all = tokens(query), telling = all.filter((w) => !FILLERS.has(w));
  return telling.length > 0 ? telling : all;
}

/** Whether a tool is plainly what a query asks for: every word of it is in the tool's name or description. */
const fitsPlainly = (item: GlossaryItem, query: string): boolean => {
  const words = wordsOf(query), said = `${item.name} ${item.description}`.toLowerCase();
  return words.length > 0 && words.every((w) => said.includes(w));
};

/** Keyword search: every query word must appear somewhere; a word in the name counts most. */
export function searchGlossary(items: readonly GlossaryItem[], query: string, max = MAX_MATCHES): GlossaryItem[] {
  const words = wordsOf(query);
  if (words.length === 0) return [];
  const scored: { item: GlossaryItem; score: number }[] = [];
  for (const item of items) {
    if (item.kind === "connector") continue;
    const name = item.name.toLowerCase();
    const desc = item.description.toLowerCase();
    const rest = (item.searchText ?? "").toLowerCase();
    let score = 0;
    let all = true;
    for (const w of words) {
      const s = (name.includes(w) ? 6 : 0) + (desc.includes(w) ? 3 : 0) + (rest.includes(w) ? 1 : 0);
      if (s === 0) all = false;
      score += s;
    }
    if (name === query.trim().toLowerCase()) score += 20;
    if (score > 0) scored.push({ item, score: all ? score * 2 : score });
  }
  scored.sort((a, b) => b.score - a.score || (a.item.name < b.item.name ? -1 : 1));
  // What is here comes first, then what could be connected: that goes by whole words, as `Suggest` finds it, and in its order where two fit alike.
  const open = items.filter((i) => i.kind === "connector"), fits = fitting(words, open.map((i) => ({ name: `${i.name} ${i.searchText ?? ""}`, about: i.description })));
  const could = open.map((item, i) => ({ item, score: fits[i]! + (item.name === query.trim().toLowerCase() ? 20 : 0) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return [...scored, ...could].slice(0, max).map((s) => s.item);
}

function line(item: GlossaryItem): string {
  // A tool only another environment has is answered whole (its environment and input schema): it is never loaded.
  if (item.kind === "environment tool" && item.body !== undefined) return `- ${item.body.split("\n").join("\n  ")}`;
  return `- ${item.name} (${item.kind}): ${item.description || "no description"}`;
}

/** What a `Glossary` call asks of an index, resolved: each search's matches, each load's item (a name found exactly, or
 *  in any case), and the tools the loads make callable (a tool's own name, and a plugin's tools with it, each still judged
 *  as that tool). The one place a bot's `Glossary` and an agent's bridge `Glossary` both read their index, so what a load
 *  reaches cannot drift between them; each formats its own answer. */
export function resolveGlossary(items: readonly GlossaryItem[], input: { query?: unknown; load?: unknown }, searchLoads = true): {
  empty: boolean;
  /** What to do next, when the searches found something that waits to be loaded and loaded none of it. */
  hint?: string;
  /** `more`: how many matched besides the ones given. */
  searches: { query: string; items: GlossaryItem[]; more: number }[];
  /** The tools the searches loaded by themselves: held ones that plainly fit, when they are few. */
  found: GlossaryItem[];
  loads: { name: string; item?: GlossaryItem }[];
  toolNames: string[];
} {
  const queries = asList(input.query).slice(0, 20);
  const loadNames = [...new Set(asList(input.load))].slice(0, 50);
  const searches = queries.map((query) => {
    const all = searchGlossary(items, query, items.length);
    return { query, items: all.slice(0, MAX_MATCHES), more: Math.max(0, all.length - MAX_MATCHES) };
  });
  const toolNames: string[] = [];
  // More than a few that fit are a whole service's: the model picks among them by name.
  const plain = searches.map((s) => s.items.filter((i) => i.kind === "tool" && i.held === true && fitsPlainly(i, s.query))).filter((f) => f.length <= SEARCH_LOADS_MAX).flat();
  // Nothing here: the tool that looks for what isn't here yet, and proposes it, comes with the answer.
  const suggest = searches.some((s) => s.items.every((i) => i.kind === "connector")) ? items.filter((i) => i.kind === "tool" && i.name === SUGGEST_NAME && i.held === true) : [];
  const found = searchLoads ? [...new Set([...suggest, ...plain])].slice(0, SEARCH_LOADS_MAX) : [];
  const waits = found.length === 0 && ((suggest.length > 0 && searches.some((s) => s.items.length === 0)) || searches.some((s) => s.items.some((i) => i.kind === "tool" && i.held === true)));
  // `run_tool` waits to be loaded with a bot alone; a coding agent has it from its start.
  const waitsToRun = !searchLoads && searches.some((s) => s.items.some((i) => i.kind === "environment tool")) && items.some((i) => i.kind === "tool" && i.name === RUN_TOOL_NAME && i.held === true);
  const toConnect = searches.some((s) => s.items.some((i) => i.kind === "connector"));
  const suggestWaits = !found.some((i) => i.name === SUGGEST_NAME) && items.some((i) => i.kind === "tool" && i.name === SUGGEST_NAME && i.held === true);
  const hints = [
    ...(waits ? [`${LOAD_HINT}${waitsToRun ? ` For a tool on another environment, that one is ${RUN_TOOL_NAME}.` : ""}`] : waitsToRun ? [RUN_HINT] : []),
    ...(toConnect ? [`${CONNECT_HINT}${suggestWaits ? ` Load ${SUGGEST_NAME} first.` : ""}`] : []),
  ];
  const hint = hints.length === 0 ? undefined : hints.join("\n");
  toolNames.push(...found.map((i) => i.name));
  // A tool of another environment runs with `run_tool`, which comes with loading one, and with finding one where a search loads.
  const elsewhere = (item: GlossaryItem) => { if (item.kind === "environment tool") toolNames.push(RUN_TOOL_NAME); };
  if (searchLoads) for (const s of searches) s.items.forEach(elsewhere);
  const loads = loadNames.map((name) => {
    // A name a tool here and a tool only another environment has share is this environment's tool.
    const here = items.filter((i) => i.kind !== "environment tool");
    const item = here.find((i) => i.name === name) ?? here.find((i) => i.name.toLowerCase() === name.toLowerCase())
      ?? items.find((i) => i.name === name) ?? items.find((i) => i.name.toLowerCase() === name.toLowerCase());
    if (item === undefined) return { name };
    elsewhere(item);
    if (item.kind === "tool") toolNames.push(item.name);
    else if (item.loads !== undefined) toolNames.push(...item.loads);
    return { name, item };
  });
  return { empty: queries.length === 0 && loadNames.length === 0, ...(hint === undefined ? {} : { hint }), searches, found, loads, toolNames: [...new Set(toolNames)] };
}

/** How long a search or a load waits for a plugin that is still starting. */
export const STARTING_WAIT_MS = 5_000;

/** The plugins still starting once they had `STARTING_WAIT_MS` to list their tools, of those the session gets. Returns at once when none is starting. */
export async function stillAfterWait(mcp: { stillStarting(): { id: string; name: string }[]; settled(ms: number): Promise<unknown> }, serves: (pluginId: string) => boolean): Promise<{ id: string; name: string }[]> {
  if (!mcp.stillStarting().some((p) => serves(p.id))) return [];
  await mcp.settled(STARTING_WAIT_MS).catch(() => {});
  return mcp.stillStarting().filter((p) => serves(p.id));
}

/** What an answer says of them. */
export const startingLine = (still: readonly { id: string; name: string }[]): string | undefined => still.length === 0 ? undefined
  : `Still starting: ${still.map((p) => (p.name === p.id ? p.id : `${p.name} (${p.id})`)).join(", ")}. What ${still.length === 1 ? "it brings" : "they bring"} isn't listed yet: ask again in a moment.`;

/** What a search with no match answers: where what isn't here yet is looked for. */
export const noMatches = (query: string, items: readonly GlossaryItem[]): string =>
  `No matches for ${JSON.stringify(query)}.${items.some((i) => i.kind === "tool" && i.name === SUGGEST_NAME) ? ` ${SUGGEST_NAME} finds a connector or plugin that isn't here yet.` : ""}`;
/** That more matched than are shown. */
export const moreLine = (s: { items: readonly GlossaryItem[]; more: number }): string => `(${s.items.length} of ${s.items.length + s.more} matches; more words narrow them)`;

/** What a search that loaded nothing says to do next. */
export const LOAD_HINT = "This search loaded nothing: load the one you want by its name, then call it.";
/** What is said once of the services found that aren't connected. */
export const CONNECT_HINT = `${SUGGEST_NAME} proposes a connector to the user, by its id.`;
/** The same, when all it found that waits is on another environment. */
export const RUN_HINT = `This search loaded nothing: load ${RUN_TOOL_NAME}, then call it with the tool, its environment and its arguments.`;

/** The result key the agent runtime reads as "load these tools in this turn" (its `hostToolSearch` door); the bridge's Glossary sends the same. */
export const RUNTIME_LOAD_KEY = "clover/load";

/** The `Glossary` core tool. Its result asks the runtime to load the tools it names (`_meta["clover/load"]`). */
export function glossaryTool(deps: GlossaryDeps): CoreToolDef {
  return {
    name: GLOSSARY_TOOL_NAME,
    description: [
      "Find and load anything you might want: tools (some aren't loaded until you load them), skills, agent definitions, plugins, extension points, and connectors the user could connect.",
      "query: free text, one or several (\"deploy to hetzner\", \"pdf\"); answers the matching items with their name, what they are and a short description, and says whether it loaded the tools that plainly fit.",
      "load: names to load, one or several: a tool becomes callable, a skill's instructions are returned (follow them), an agent definition becomes available to Agent, a plugin answers its instructions and what it offers and makes its tools callable, a point is described.",
      "Several searches and loads can go in one call. Load a tool before you call it.",
      "Also here, not loaded: making and changing bots, building plugins, watching a command as it runs (Monitor), and what MCP servers offer to read.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        query: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" }, maxItems: 20 }], description: "What to search for." },
        load: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" }, maxItems: 50 }], description: "Exact names to load, from a search or that you know." },
      },
    },
    async run(input) {
      const rec = (input ?? {}) as { query?: unknown; load?: unknown };
      const still = await deps.starting?.() ?? [];
      const items = glossaryIndex(deps);
      const asked = resolveGlossary(items, { query: rec.query, load: rec.load }, deps.searchLoads?.() ?? true);
      if (asked.empty) return { text: "Give a query to search, or names to load.", isError: true };
      const out: string[] = [];
      for (const s of asked.searches) out.push(s.items.length === 0 ? noMatches(s.query, items) : [`Matches for ${JSON.stringify(s.query)}:`, ...s.items.map(line), ...(s.more === 0 ? [] : [moreLine(s)])].join("\n"));
      if (asked.hint !== undefined) out.push(asked.hint);
      for (const l of asked.loads) {
        if (l.item === undefined && still.some((p) => p.id === l.name)) continue;
        if (l.item === undefined) { out.push(`${l.name}: ${deps.gone !== undefined && Object.hasOwn(deps.gone, l.name) ? deps.gone[l.name] : "nothing by that name. Search for it first."}`); continue; }
        if (l.item.kind === "tool") continue;
        // Loaded while it waits for a sign-in: the person is shown it here, and the words say so.
        const before = l.item.kind === "plugin" ? deps.waiting?.(l.item.name, false) : undefined;
        const told = before === undefined ? undefined : deps.waiting?.(l.item.name, true);
        const own = l.item.body ?? l.item.description;
        const body = before === undefined || told === undefined ? own : own.replace(before, told);
        const capped = body.length > SKILL_BODY_MAX_CHARS ? `${body.slice(0, SKILL_BODY_MAX_CHARS)}\n[cut at ${SKILL_BODY_MAX_CHARS} of ${body.length} characters]` : body;
        out.push(l.item.kind === "skill" ? `<skill name="${l.item.name}">\n${capped.trim()}\n</skill>` : `${l.item.name} (${l.item.kind}):\n${capped.trim()}`);
      }
      const starting = startingLine(still);
      if (starting !== undefined) out.push(starting);
      deps.loaded?.(asked.toolNames);
      const loading = new Set(asked.toolNames);
      const model = deps.modelName ?? ((name: string) => name);
      const given = new Set(asked.loads.flatMap((l) => (l.item?.kind === "plugin" ? [l.item.name] : [])));
      const texts = (told: Set<string>) => textsWithLoad(deps.servers?.() ?? [], (server, tool) => loading.has(model(`mcp__${server}__${tool}`)), told, given);
      out.push(...(deps.told === undefined ? texts(new Set()) : deps.told(texts)));
      return { text: out.join("\n\n"), isError: false, ...(asked.toolNames.length > 0 ? { meta: { [RUNTIME_LOAD_KEY]: asked.toolNames } } : {}) };
    },
  };
}

