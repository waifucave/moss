// The three agents' settings files, read into what MOSS can take over and what it can't. Only the fields named here are looked at; whatever else a
// file holds (an account, a provider's key, a project's state) is dropped with the parsed text, and is never in an answer, an error or a log.
import type { Level, NotTakenOver } from "@waifucave/moss-protocol";
import { parseJsonc } from "@waifucave/moss-plugin-sdk";
import { looksSecret } from "../computer-use/browser/page-runtime/redact";
import { ASK } from "../registry/wrap";
import { addressHoldsKey, commandHoldsKey } from "./keys";
import { actionWords, commandWords, ruleWords } from "./words";

/** A connector as MOSS's own way of adding one takes it: every value of `env` and `headers` is asked for (`ASK`), never the one found. */
export interface Connector {
  name: string;
  server: { type: "stdio"; command: string; args: string[]; env?: Record<string, string> } | { type: "http"; url: string; headers?: Record<string, string> };
}
export interface Mode { was: string; near?: Level }
export interface Parts { connectors: Connector[]; reads: string[]; not: NotTakenOver[]; mode?: Mode }

const none = (): Parts => ({ connectors: [], reads: [], not: [] });
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : undefined);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const has = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : obj(v) !== undefined ? Object.keys(v as Obj).length > 0 : v !== undefined && v !== null && v !== false && v !== "");

/** Words of a file as they may be shown: short, one line, and none that hold a key. */
export function shown(text: string, max = 200): string {
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ").trim();
  return looksSecret(line) ? "One with a key in it" : line.length > max ? `${line.slice(0, max - 1)}\u2026` : line || "One without a name";
}

/** The JSON object of a file; undefined: it isn't one. */
export function jsonOf(text: string): Obj | undefined {
  const r = parseJsonc(text);
  return r.ok ? obj(r.value) : undefined;
}
export function tomlOf(text: string): Obj | undefined {
  try { return obj(Bun.TOML.parse(text)); } catch { return undefined; }
}

// ---- connectors -----------------------------------------------------------------------------------------------------

const WHY = {
  key: "Its command or address holds a key. Add it by hand.",
  variable: "It is filled in from that agent's own environment. Add it by hand.",
  folder: "It runs in a folder of its own. Add it by hand.",
  helper: "It gets its key from a command of that agent.",
  kind: "MOSS doesn't speak its kind of connection.",
  odd: "MOSS can't read how it is started.",
};
/** `${VAR}`, `$VAR` and OpenCode's `{env:VAR}` and `{file:…}`. */
const VARIABLE = /\$\{[^}]*\}|\$[A-Za-z_]\w*|\{(?:env|file):[^}]*\}/;

interface Raw { command?: unknown; args?: unknown; url?: unknown; env?: string[]; headers?: Record<string, string>; helper?: unknown; cwd?: unknown; kind?: string }

function connector(name: string, r: Raw, into: Parts): void {
  const no = (why: string) => { into.not.push({ kind: "other", what: shown(name), why }); };
  if (name === "" || name.length > 200 || looksSecret(name)) return no(WHY.odd);
  if (has(r.helper)) return no(WHY.helper);
  if (typeof r.url === "string") {
    if (r.kind !== undefined && !["http", "streamable-http", "remote"].includes(r.kind)) return no(WHY.kind);
    if (VARIABLE.test(r.url)) return no(WHY.variable);
    if (addressHoldsKey(r.url)) return no(WHY.key);
    into.connectors.push({ name, server: { type: "http", url: r.url, ...(has(r.headers) ? { headers: r.headers! } : {}) } });
    return;
  }
  if (typeof r.command !== "string" || r.command === "" || (r.args !== undefined && strings(r.args).length !== (r.args as unknown[]).length)) return no(WHY.odd);
  if (r.kind !== undefined && !["stdio", "local"].includes(r.kind)) return no(WHY.kind);
  if (has(r.cwd)) return no(WHY.folder);
  const args = strings(r.args);
  if ([r.command, ...args].some((w) => VARIABLE.test(w))) return no(WHY.variable);
  if (commandHoldsKey([r.command, ...args])) return no(WHY.key);
  into.connectors.push({ name, server: { type: "stdio", command: r.command, args, ...(r.env?.length ? { env: Object.fromEntries(r.env.map((k) => [k, ASK])) } : {}) } });
}

/** The names alone; a header that says who is signed in keeps the word before its key. */
const headersOf = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(obj(v) ?? {}).map(([k, value]) => [k, typeof value === "string" && /^bearer\s/i.test(value) ? `Bearer ${ASK}` : ASK]));

/** Claude Code's `~/.claude.json`: its top-level `mcpServers`, and nothing else of it. */
export function claudeConnectors(text: string): Parts | undefined {
  const root = jsonOf(text);
  if (root === undefined) return undefined;
  const out = none();
  for (const [name, v] of Object.entries(obj(root["mcpServers"]) ?? {})) {
    const s = obj(v) ?? {};
    connector(name, { command: s["command"], args: s["args"], url: s["url"], env: Object.keys(obj(s["env"]) ?? {}), headers: headersOf(s["headers"]), helper: s["headersHelper"], ...(typeof s["type"] === "string" ? { kind: s["type"] } : {}) }, out);
  }
  return out;
}

// ---- Claude Code's rules ------------------------------------------------------------------------------------------------

const NO_COMMAND_RULES = "MOSS has no such rule.";
/** `~/x` and `//x` name one place wherever they are read; any other form depends on where Claude Code runs. */
const PLACED = /^Read\((?:~\/|\/\/)[^)]*\)$/;

function allowing(count: number, into: Parts): void {
  if (count > 0) into.not.push({ kind: "other", what: count === 1 ? "1 rule that allows" : `${count} rules that allow`, why: NO_COMMAND_RULES });
}

export function claudeSettings(text: string): Parts | undefined {
  const root = jsonOf(text);
  if (root === undefined) return undefined;
  const p = obj(root["permissions"]) ?? {};
  const out = none();
  for (const rule of strings(p["deny"])) {
    if (PLACED.test(rule) && !looksSecret(rule)) out.reads.push(rule);
    else out.not.push({ kind: "deny", what: shown(ruleWords(rule)), why: /^Read\(/.test(rule) ? "It depends on the folder Claude Code runs in. Name the place under Private files." : NO_COMMAND_RULES });
  }
  for (const rule of strings(p["ask"])) out.not.push({ kind: "ask", what: shown(ruleWords(rule)), why: NO_COMMAND_RULES });
  allowing(strings(p["allow"]).length, out);
  const mode = p["defaultMode"];
  const near: Record<string, Mode> = {
    default: { was: "Manual", near: "ask" }, manual: { was: "Manual", near: "ask" }, acceptEdits: { was: "Accept edits", near: "accept-edits" }, auto: { was: "Auto", near: "ask-risky" },
    bypassPermissions: { was: "Bypass permissions", near: "automatic" }, plan: { was: "Plan" }, dontAsk: { was: "Don't ask" },
  };
  if (typeof mode === "string" && Object.hasOwn(near, mode)) out.mode = near[mode]!;
  return out;
}

// ---- Codex ------------------------------------------------------------------------------------------------------------

export function codexSettings(text: string): Parts | undefined {
  const root = tomlOf(text);
  if (root === undefined) return undefined;
  const out = none();
  for (const [name, v] of Object.entries(obj(root["mcp_servers"]) ?? {})) {
    const s = obj(v) ?? {};
    const forwarded = (Array.isArray(s["env_vars"]) ? s["env_vars"] : []).flatMap((x) => (typeof x === "string" ? [x] : typeof obj(x)?.["name"] === "string" ? [obj(x)!["name"] as string] : []));
    const headers = { ...headersOf(s["http_headers"]), ...headersOf(s["env_http_headers"]), ...(has(s["bearer_token_env_var"]) ? { Authorization: `Bearer ${ASK}` } : {}) };
    const before = out.connectors.length;
    connector(name, { command: s["command"], args: s["args"], url: s["url"], env: [...new Set([...Object.keys(obj(s["env"]) ?? {}), ...forwarded])], headers, helper: s["http_headers_helper"], cwd: s["cwd"] }, out);
    if (out.connectors.length > before && (has(s["disabled_tools"]) || Array.isArray(s["enabled_tools"]))) {
      out.not.push({ kind: "deny", what: `${shown(name)}: the tools Codex keeps from it`, why: "Here each of its tools starts at Ask. Block them under Tools once it runs." });
    }
  }
  const sandbox = root["sandbox_mode"], asks = root["approval_policy"];
  if (typeof sandbox === "string" && ["read-only", "workspace-write", "danger-full-access"].includes(sandbox)) {
    const was = { "read-only": "Read only", "workspace-write": "Write in the project", "danger-full-access": "Full access" }[sandbox]!;
    out.mode = { was: asks === "never" ? `${was}, never asks` : was, ...(sandbox === "read-only" ? { near: "read-only" as const } : sandbox === "workspace-write" && asks !== "never" ? { near: "accept-edits" as const } : asks === "never" && sandbox === "danger-full-access" ? { near: "automatic" as const } : {}) };
  }
  return out;
}

/** Codex's `prefix_rule(...)` calls. They are lines of a small program: one that isn't written plainly is only counted. */
export function codexRules(texts: readonly string[]): NotTakenOver[] {
  const out = none();
  let allows = 0, unclear = 0;
  for (const text of texts) {
    const calls = text.replace(/^\s*#.*$/gm, "").split(/\bprefix_rule\s*\(/).slice(1);
    for (const call of calls) {
      const pattern = /\bpattern\s*=\s*(\[[\s\S]*?\])\s*(?:,\s*(?:[a-z_]+\s*=|\))|\))/.exec(call)?.[1];
      const decision = /\bdecision\s*=\s*["'](\w+)["']/.exec(call)?.[1] ?? "allow";
      if (decision === "allow") { allows++; continue; }
      if (pattern === undefined || (decision !== "forbidden" && decision !== "prompt")) { unclear++; continue; }
      const words = pattern.slice(1, -1).replace(/\[([^\]]*)\]/g, (_m, any: string) => any.replaceAll(",", " or ")).replace(/["',]+/g, " ").replace(/\s+/g, " ");
      out.not.push({ kind: decision === "forbidden" ? "deny" : "ask", what: shown(commandWords(`${words.trim()} *`)), why: NO_COMMAND_RULES });
    }
  }
  if (unclear > 0) out.not.push({ kind: "deny", what: unclear === 1 ? "1 rule of Codex" : `${unclear} rules of Codex`, why: "MOSS can't read how it is written." });
  allowing(allows, out);
  return out.not;
}

// ---- OpenCode --------------------------------------------------------------------------------------------------------------

export function openCodeSettings(text: string): Parts | undefined {
  const root = jsonOf(text);
  if (root === undefined) return undefined;
  const out = none();
  // Its version 2 has the servers under `mcp.servers`, version 1 straight under `mcp`.
  const mcp = obj(root["mcp"]) ?? {};
  const two = obj(mcp["servers"]);
  const isServer = (v: unknown) => { const s = obj(v); return s !== undefined && (has(s["command"]) || has(s["url"])); };
  for (const [name, v] of Object.entries(two !== undefined && !isServer(two) ? two : mcp)) {
    if (!isServer(v)) continue;
    const s = obj(v)!;
    const words = strings(s["command"]);
    connector(name, { ...(has(s["command"]) ? { command: words[0], args: words.slice(1) } : {}), url: s["url"], env: Object.keys(obj(s["environment"]) ?? {}), headers: headersOf(s["headers"]), cwd: s["cwd"], ...(typeof s["type"] === "string" ? { kind: s["type"] } : {}) }, out);
  }
  let allows = 0;
  const rule = (action: string, resource: string, effect: unknown) => {
    if (effect === "allow") allows++;
    else if (effect === "deny" || effect === "ask") out.not.push({ kind: effect, what: shown(actionWords(action, resource) ?? (resource === "*" ? action : `${action}: ${resource}`)), why: NO_COMMAND_RULES });
  };
  if (Array.isArray(root["permissions"])) for (const r of root["permissions"]) { const x = obj(r); if (typeof x?.["action"] === "string") rule(x["action"], typeof x["resource"] === "string" ? x["resource"] : "*", x["effect"]); }
  const one = root["permission"];
  if (typeof one === "string") rule("everything", "*", one);
  for (const [action, v] of Object.entries(obj(one) ?? {})) {
    if (typeof v === "string") rule(action, "*", v);
    else for (const [resource, effect] of Object.entries(obj(v) ?? {})) rule(action, resource, effect);
  }
  for (const [tool, on] of Object.entries(obj(root["tools"]) ?? {})) if (on === false) rule(tool, "*", "deny");
  allowing(allows, out);
  return out;
}
