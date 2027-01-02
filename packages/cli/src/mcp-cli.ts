// Pure/isolatable logic behind `moss mcp add|add-json|remove|get` — CLI parity with
// `claude mcp add|add-json|remove|get` (reference clone: `src/commands/mcp/addCommand.ts`,
// `src/cli/handlers/mcp.tsx`, `src/services/mcp/utils.ts`). Split out of main.ts the same way
// `model-cli.ts`/`plugin-cli.ts` are: main.ts owns argv slicing + printing + `process.exit`; this
// file owns parsing, scope/transport validation, and the actual read-modify-write.
//
// WS-21 (spec §4.4, `moss mcp add` = `claude mcp add`): all three of claude's scopes, claude's
// names and claude's default —
//   local    (the DEFAULT, as in claude)  sdk/.moss.json -> projects[<abs project root>].mcpServers
//   user                                  sdk/.moss.json -> mcpServers
//   project                               <project root>/.moss/mcp.json (claude's .mcp.json
//                                         format; loaded only when the project is trusted; the
//                                         repo-root .mcp.json is no longer read at all)
//
// DOOR VS. DIRECT: `user` scope's write goes through the daemon when it's live (`mcp.add`/
// `mcp.remove` RPC, already wired to sdk/.moss.json — protocol/methods.ts's own header) and
// directly through Contract C's `addSdkUserMcpServer`/`removeSdkUserMcpServer` when it's not — the
// SAME validated-write functions the daemon's own RPC handler calls, so the two paths can never
// accept a write the other would refuse.
//
// `local` and `project` are ALWAYS direct, never routed through the door, on THIS branch:
//   - `local`'s daemon-side RPC handler still refuses the scope typed (protocol/methods.ts's own
//     doc: "Local and project MCP scopes are refused typed until L3.5" — a FUTURE daemon-side task,
//     not this lane's). `sdk/.moss.json` is a plain, atomically-written file the daemon's own
//     SdkFilesWatcher picks up live regardless of who writes it (the "no daemon restart for
//     settings" hard rule) — writing it directly works today and needs no daemon coordination, the
//     same reasoning `user` scope's own no-daemon fallback already relies on.
//   - `local`-scope servers are, unlike `user`-scope ones, never a live in-daemon connection to
//     begin with — they're folded into a run folder's `.moss.json` at spawn time by the ROUTER
//     (spec §3.4.5), not started/managed by the daemon's own `McpManager` the way `user` servers
//     are. There is no "hot-start" a door call could buy that a direct write doesn't already give.
//   - `project` has always been direct (this file's own precedent, pre-WS-21): `.moss/mcp.json`
//     isn't daemon state either — no watcher, no settings-schema validation, just a project file the
//     router reads live off disk when trusted (spec §3.4.5).
//
// WS-27: `remove` and the new `rename` also carry the name's CONNECTOR SETTINGS (`settings.json` →
// `mcp.toolPermissions` and `mcp.disabled`), keyed by name across every scope; claude-grammar rules are never
// edited, only listed (`rulesNotFollowed`). So with a live daemon they go through `mcp.remove`/`mcp.rename` for EVERY scope (scope + cwd,
// as `permissions` does) — only the daemon knows which servers its live sessions still have connected. With
// no daemon, the same core doors run in-process (`removeMcpServerForgettingPermissions`,
// `renameMcpServerCarryingSettings`).
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  addSdkUserMcpServer, sdkUserMcpServers, sdkLocalMcpServers,
  readSdkGlobalConfig, updateSdkGlobalConfig, sdkGlobalConfigPath, validateMcpServerEntryForWrite, validateMcpServerName,
  parseProjectMcpServers, TrustStore,
  stripCredentialShapedMcpHeaders, readRawSettings,
  localScopeKeyFor, projectScopeRootFor, projectScopeTrusted,
  loadSettings, saveSettings, setConnectorToolPermission, connectorPermissionTable,
  removeMcpServerForgettingPermissions, renameMcpServerCarryingSettings, McpRenameRefusal,
  type McpServerSettingsEntry, type ProjectMcpServerEntry,
} from "@waifucave/moss-core";
import { McpAddEntrySchema } from "@waifucave/moss-protocol";
import { t, usage as usageLine } from "./words";

export type McpScope = "local" | "user" | "project";
export type McpTransport = "stdio" | "http" | "sse";

/** Structural — matches exactly the three `MossClient` methods this file calls, so a test can
 *  hand in a plain fake instead of a real socket connection. USER scope only (see this file's own
 *  header for why `local`/`project` never reach this door on this branch). */
export interface McpDoor {
  mcpAdd(name: string, entry: McpServerSettingsEntry): Promise<{ ok: true; name: string; transport: McpTransport; started: boolean }>;
  /** WS-27: every scope (`cwd` for local/project) — the daemon decides whether the permissions may go. */
  mcpRemove(name: string, scope?: McpScope, cwd?: string): Promise<{ ok: true; name: string; removed: boolean; permissionsCleared?: boolean; rulesNotFollowed?: string[]; nameStillInUse?: boolean; permissionsNote?: string }>;
  /** WS-27: `mcp.rename`, every scope (optional, so a door built before it still fits). */
  mcpRename?(name: string, newName: string, scope?: McpScope, cwd?: string): Promise<McpRenameDoorResult>;
  mcpGet(name: string): Promise<{
    ok: true; name: string; found: boolean; transport?: McpTransport;
    command?: string; args?: string[]; env?: Record<string, string>;
    url?: string; headers?: Record<string, string>; disabled?: boolean; strippedHeaders?: string[];
  }>;
}

export interface McpRouteDeps {
  cwd: string;
  mossHome: string;
  /** `undefined` when no daemon answered — the USER-scope route falls back to a direct, in-process
   *  write; `local`/`project` never use this at all (see this file's own header). */
  door?: McpDoor;
}

// ------------------------------------------------------------------------------------------------
// Scope / transport / header / env parsing (pure, no I/O)
// ------------------------------------------------------------------------------------------------

export type ScopeResolution = { kind: "ok"; scope: McpScope } | { kind: "invalid"; message: string };

/** Default scope is "local" (claude's own default, WS-21). */
export function ensureMcpScope(raw?: string): ScopeResolution {
  if (!raw) return { kind: "ok", scope: "local" };
  if (raw === "local" || raw === "user" || raw === "project") return { kind: "ok", scope: raw };
  return { kind: "invalid", message: t("cli.mcp.scope", { scope: raw }) };
}

export function ensureMcpTransport(raw?: string): { kind: "ok"; transport: McpTransport } | { kind: "invalid"; message: string } {
  if (!raw) return { kind: "ok", transport: "stdio" };
  if (raw === "stdio" || raw === "http" || raw === "sse") return { kind: "ok", transport: raw };
  return { kind: "invalid", message: t("cli.mcp.transport", { type: raw }) };
}

/** Mirrors claude's own `-H "Name: value"` parsing (`services/mcp/utils.ts`'s `parseHeaders`). */
export function parseMcpHeaders(headerArgs: string[]): { kind: "ok"; headers: Record<string, string> } | { kind: "invalid"; message: string } {
  const headers: Record<string, string> = {};
  for (const header of headerArgs) {
    const colonIndex = header.indexOf(":");
    if (colonIndex === -1) return { kind: "invalid", message: t("cli.mcp.headerFormat", { header }) };
    const key = header.slice(0, colonIndex).trim();
    const value = header.slice(colonIndex + 1).trim();
    if (!key) return { kind: "invalid", message: t("cli.mcp.headerName", { header }) };
    headers[key] = value;
  }
  return { kind: "ok", headers };
}

/** Mirrors claude's own `-e KEY=value` parsing (`utils/envUtils.ts`'s `parseEnvVars`) — the value
 *  half may itself contain `=` (only the FIRST `=` splits). */
export function parseMcpEnv(envArgs: string[]): { kind: "ok"; env: Record<string, string> } | { kind: "invalid"; message: string } {
  const env: Record<string, string> = {};
  for (const raw of envArgs) {
    const eq = raw.indexOf("=");
    if (eq <= 0) return { kind: "invalid", message: t("cli.mcp.envFormat", { value: raw }) };
    env[raw.slice(0, eq)] = raw.slice(eq + 1);
  }
  return { kind: "ok", env };
}

/** Mirrors claude's own "did you mean --transport http/sse" heuristic (`addCommand.ts`). */
export function looksLikeMcpUrl(commandOrUrl: string): boolean {
  return commandOrUrl.startsWith("http://") || commandOrUrl.startsWith("https://") || commandOrUrl.startsWith("localhost")
    || commandOrUrl.endsWith("/sse") || commandOrUrl.endsWith("/mcp");
}

// ------------------------------------------------------------------------------------------------
// `moss mcp add` argv parsing
// ------------------------------------------------------------------------------------------------

export interface McpAddParsed {
  name: string;
  commandOrUrl: string;
  trailingArgs: string[];
  scopeRaw?: string;
  transportRaw?: string;
  envArgs: string[];
  headerArgs: string[];
  /** WS-24: `--version-negotiation legacy|auto|<revision>` — MOSS-only (claude has no such flag). */
  versionNegotiationRaw?: string;
}
export type McpAddParseResult = { kind: "ok"; parsed: McpAddParsed } | { kind: "usageError"; message: string };

const ADD_USAGE = usageLine("moss mcp add [-s local|user|project] [-t stdio|sse|http] [-e KEY=value...] [-H \"Name: value\"...] [--version-negotiation legacy|auto|<revision>] <name> <commandOrUrl> [-- args...]");

/** Flags may appear anywhere before the positionals; a bare `--` (commander's own convention, kept
 *  identical here) stops FLAG parsing only — positional consumption continues across it exactly as
 *  commander's `<name> <commandOrUrl> [args...]` would (`claude mcp add -e API_KEY=xxx my-server --
 *  npx my-mcp-server`: `npx` still fills `commandOrUrl`, only `my-mcp-server` is left over as an
 *  arg). Every token after `--` is a positional verbatim, even one that is flag-shaped
 *  (`--some-flag`) — that is the ENTIRE reason `--` exists: to stop THIS command's own flags from
 *  swallowing a token meant for the child command. `-e`/`-H` are repeatable single-value flags
 *  (`-e A=1 -e B=2`), matching every example in claude's own `addCommand.ts` doc comment — never a
 *  variadic `-e A=1 B=2`. */
export function parseMcpAddArgs(args: string[]): McpAddParseResult {
  let scopeRaw: string | undefined;
  let transportRaw: string | undefined;
  let versionNegotiationRaw: string | undefined;
  const envArgs: string[] = [];
  const headerArgs: string[] = [];
  const positionals: string[] = [];
  let afterSeparator = false;

  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (!afterSeparator && tok === "--") { afterSeparator = true; continue; }
    if (!afterSeparator) {
      if (tok === "-s" || tok === "--scope") { scopeRaw = args[++i]; continue; }
      if (tok === "-t" || tok === "--transport") { transportRaw = args[++i]; continue; }
      if (tok === "-e" || tok === "--env") { const v = args[++i]; if (v !== undefined) envArgs.push(v); continue; }
      if (tok === "-H" || tok === "--header") { const v = args[++i]; if (v !== undefined) headerArgs.push(v); continue; }
      if (tok === "--version-negotiation") { versionNegotiationRaw = args[++i] ?? ""; continue; }
    }
    positionals.push(tok);
  }

  const name = positionals[0];
  const commandOrUrl = positionals[1];
  if (!name) return { kind: "usageError", message: `${t("cli.mcp.needsName")}\n${ADD_USAGE}` };
  if (!commandOrUrl) return { kind: "usageError", message: `${t("cli.mcp.needsCommand")}\n${ADD_USAGE}` };
  // A server's name never starts with a hyphen: this is a flag this command doesn't have, and the words after it would become the server.
  if (name.startsWith("-")) return { kind: "usageError", message: `${t("cli.mcp.unknownOption", { flag: name })}\n${ADD_USAGE}` };
  const trailingArgs = positionals.slice(2);
  return { kind: "ok", parsed: { name, commandOrUrl, trailingArgs, scopeRaw, transportRaw, envArgs, headerArgs, ...(versionNegotiationRaw === undefined ? {} : { versionNegotiationRaw }) } };
}

// ------------------------------------------------------------------------------------------------
// `moss mcp add-json` argv parsing
// ------------------------------------------------------------------------------------------------

export interface McpAddJsonParsed { name: string; json: string; scopeRaw?: string }
export type McpAddJsonParseResult = { kind: "ok"; parsed: McpAddJsonParsed } | { kind: "usageError"; message: string };

const ADD_JSON_USAGE = usageLine("moss mcp add-json [-s local|user|project] <name> <json>");

export function parseMcpAddJsonArgs(args: string[]): McpAddJsonParseResult {
  let scopeRaw: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "-s" || tok === "--scope") { scopeRaw = args[++i]; continue; }
    positionals.push(tok);
  }
  const name = positionals[0];
  const json = positionals[1];
  if (!name || json === undefined || name.startsWith("-") || positionals.length > 2) return { kind: "usageError", message: ADD_JSON_USAGE };
  return { kind: "ok", parsed: { name, json, scopeRaw } };
}

// ------------------------------------------------------------------------------------------------
// `moss mcp remove` / `moss mcp get` argv parsing
// ------------------------------------------------------------------------------------------------

export interface McpRemoveParsed { name: string; scopeRaw?: string }
export type McpRemoveParseResult = { kind: "ok"; parsed: McpRemoveParsed } | { kind: "usageError"; message: string };

export function parseMcpRemoveArgs(args: string[]): McpRemoveParseResult {
  let scopeRaw: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "-s" || tok === "--scope") { scopeRaw = args[++i]; continue; }
    positionals.push(tok);
  }
  const name = positionals[0];
  // `remove x --scop user` must not take x out of the default scope.
  if (!name || name.startsWith("-") || positionals.length > 1) return { kind: "usageError", message: usageLine("moss mcp remove <name> [-s local|user|project]") };
  return { kind: "ok", parsed: { name, scopeRaw } };
}

export function parseMcpGetArgs(args: string[]): { kind: "ok"; name: string } | { kind: "usageError"; message: string } {
  const name = args[0];
  if (!name) return { kind: "usageError", message: usageLine("moss mcp get <name>") };
  return { kind: "ok", name };
}

// ------------------------------------------------------------------------------------------------
// Entry-building (pure)
// ------------------------------------------------------------------------------------------------

export type McpEntryBuildResult = { kind: "ok"; entry: McpServerSettingsEntry } | { kind: "error"; message: string };

/** Builds the entry `moss mcp add`'s flags describe, validating just enough to give a specific
 *  error (a URL required for http/sse, `-e`/`-H` used on the wrong transport) — mirrors
 *  `addCommand.ts`'s own per-transport branching. Does NOT check project scope's stdio-only WRITE
 *  rule (a narrower choice of the write door, not of what the file format accepts — see this file's
 *  own header); that's the route's job (it knows the scope, this function doesn't need to). */
export function buildMcpEntry(parsed: McpAddParsed, transport: McpTransport): McpEntryBuildResult {
  const negotiationR = parseMcpVersionNegotiation(parsed.versionNegotiationRaw);
  if (negotiationR.kind === "invalid") return { kind: "error", message: negotiationR.message };
  const negotiation = negotiationR.value === undefined ? {} : { versionNegotiation: negotiationR.value };
  if (transport === "http" || transport === "sse") {
    const headersR = parseMcpHeaders(parsed.headerArgs);
    if (headersR.kind === "invalid") return { kind: "error", message: headersR.message };
    return { kind: "ok", entry: { type: transport, url: parsed.commandOrUrl, ...(Object.keys(headersR.headers).length > 0 ? { headers: headersR.headers } : {}), ...negotiation } };
  }
  const envR = parseMcpEnv(parsed.envArgs);
  if (envR.kind === "invalid") return { kind: "error", message: envR.message };
  return {
    kind: "ok",
    entry: {
      type: "stdio", command: parsed.commandOrUrl,
      ...(parsed.trailingArgs.length > 0 ? { args: parsed.trailingArgs } : {}),
      ...(Object.keys(envR.env).length > 0 ? { env: envR.env } : {}),
      ...negotiation,
    },
  };
}

type McpVersionNegotiationValue = NonNullable<McpServerSettingsEntry["versionNegotiation"]>;

/**
 * WS-24: `--version-negotiation legacy|auto|<revision>` → the entry's `versionNegotiation` (the agent
 * SDK's own per-server choice; `settings.ts`'s `McpVersionNegotiationSetting`). `legacy` and `auto` are
 * the two named modes; any other value is a revision to PIN (`{ pin: "2026-07-28" }`). A MOSS-only flag
 * — claude has no protocol-era choice to make, so there is nothing of its to mirror. Absent → no key
 * (the runtime's per-transport default). An empty value is refused rather than guessed at.
 */
export function parseMcpVersionNegotiation(raw: string | undefined): { kind: "ok"; value?: McpVersionNegotiationValue } | { kind: "invalid"; message: string } {
  if (raw === undefined) return { kind: "ok" };
  const v = raw.trim();
  if (v === "") return { kind: "invalid", message: t("cli.mcp.negotiation") };
  if (v === "legacy" || v === "auto") return { kind: "ok", value: v };
  return { kind: "ok", value: { pin: v } };
}

/** claude's own stdio branch warns (never refuses) when an OAuth-only flag was given on stdio
 *  (`addCommand.ts:240-249`, reference clone) — same idea here for `-H`/`-e` on the WRONG
 *  transport: `buildMcpEntry` only ever reads `headerArgs` for http/sse and `envArgs` for stdio, so
 *  the other one is silently dropped with NO signal at all otherwise — a user who typed `-H
 *  "Authorization: …"` on a stdio add would have no way to know it never reached the entry. */
function wrongTransportFlagWarnings(parsed: McpAddParsed, transport: McpTransport): string[] {
  const warnings: string[] = [];
  if (transport === "stdio" && parsed.headerArgs.length > 0) {
    warnings.push(t("cli.mcp.headerIgnored"));
  }
  if (transport !== "stdio" && parsed.envArgs.length > 0) {
    warnings.push(t("cli.mcp.envIgnored", { transport }));
  }
  return warnings;
}

// ------------------------------------------------------------------------------------------------
// sdk/.moss.json LOCAL scope (projects[<root>].mcpServers) — always direct, see this file's own
// header. No Contract C writer exists for this yet (only the `user`-scope one, `mcp-write.ts`'s
// `addSdkUserMcpServer`/`removeSdkUserMcpServer`), so this file carries its own — the SAME
// validation (`validateMcpServerName`/`validateMcpServerEntryForWrite`) and the SAME
// read-modify-write door (`updateSdkGlobalConfig`) Contract C's own writer uses.
// ------------------------------------------------------------------------------------------------

function addSdkLocalMcpServer(home: string, root: string, name: string, entry: unknown): McpServerSettingsEntry {
  const nameErr = validateMcpServerName(name);
  if (nameErr) throw new Error(nameErr);
  const valid = validateMcpServerEntryForWrite(entry);
  updateSdkGlobalConfig(home, (config) => {
    const projects = { ...(config.projects ?? {}) };
    const existing = projects[root] ?? {};
    const servers = (existing.mcpServers as Record<string, unknown> | undefined) ?? {};
    if (Object.hasOwn(servers, name)) {
      throw new Error(t("cli.mcp.existsLocal", { name, root }));
    }
    projects[root] = { ...existing, mcpServers: { ...servers, [name]: valid } };
    return { ...config, projects };
  });
  return valid;
}

function sdkLocalServer(home: string, root: string, name: string): McpServerSettingsEntry | undefined {
  const servers = readSdkGlobalConfig(home).projects?.[root]?.mcpServers as Record<string, McpServerSettingsEntry> | undefined;
  return servers?.[name];
}

// ------------------------------------------------------------------------------------------------
// <root>/.moss/mcp.json PROJECT scope — claude's `.mcp.json` shape, at the MOSS-named path
// (spec §4.4: "the repo-root .mcp.json is no longer read at all"). Reuses `parseProjectMcpServers`
// (the per-entry validator — a pure function of the parsed JSON, not tied to any path) but never
// `agent/mcp/project-file.ts`'s own path/read/write helpers, which are hardcoded to `.mcp.json`.
// ------------------------------------------------------------------------------------------------

export function mossMcpConfigPath(root: string): string {
  return join(root, ".moss", "mcp.json");
}

type RawMossMcpConfig =
  | { kind: "absent" }
  | { kind: "malformed" }
  | { kind: "ok"; raw: Record<string, unknown>; servers: Record<string, unknown> };

function readRawMossMcpConfig(root: string): RawMossMcpConfig {
  const path = mossMcpConfigPath(root);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { kind: "absent" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "malformed" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { kind: "malformed" };
  const raw = parsed as Record<string, unknown>;
  const servers = typeof raw.mcpServers === "object" && raw.mcpServers !== null && !Array.isArray(raw.mcpServers)
    ? (raw.mcpServers as Record<string, unknown>)
    : {};
  return { kind: "ok", raw, servers };
}

/** Atomic write: temp file beside the target, then rename — same discipline
 *  `agent/mcp/project-file.ts`'s own `.mcp.json` writer uses, for the same reason (a team-shared
 *  file another process/editor may read mid-write). */
function writeRawMossMcpConfig(root: string, raw: Record<string, unknown>, servers: Record<string, unknown>): void {
  const path = mossMcpConfigPath(root);
  mkdirSync(dirname(path), { recursive: true });
  const next = { ...raw, mcpServers: servers };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
}

function addProjectMcpServer(servers: Record<string, unknown>, name: string, entry: ProjectMcpServerEntry): Record<string, unknown> {
  const nameErr = validateMcpServerName(name);
  if (nameErr) throw new Error(nameErr);
  if (Object.hasOwn(servers, name)) {
    throw new Error(t("cli.mcp.existsProject", { name }));
  }
  return { ...servers, [name]: entry };
}

// ------------------------------------------------------------------------------------------------
// Route functions — the full round trip (I/O via the injected door and `@waifucave/moss-core`),
// returning a plain outcome object. Nothing here prints or exits; `main.ts`'s `case "mcp"` does.
// ------------------------------------------------------------------------------------------------

export type McpAddOutcome =
  | { ok: true; scope: "user"; name: string; transport: McpTransport; via: "daemon" | "local"; started?: boolean; warning?: string }
  | { ok: true; scope: "local"; name: string; transport: McpTransport; root: string; warning?: string }
  | { ok: true; scope: "project"; name: string; transport: "stdio"; cwd: string; trusted: boolean; warning?: string }
  | { ok: false; message: string };

/** R.3 residual: the project scope's trust, keyed on the REPOSITORY (`projectScopeTrusted`) — a linked
 *  worktree of a trusted repo is trusted, as the run home and the daemon read it. */
function isTrustedDir(mossHome: string, dir: string): boolean {
  let real = dir;
  try { real = realpathSync(dir); } catch { /* the trust store falls back to the given path too */ }
  return projectScopeTrusted(real, new TrustStore(join(mossHome, "trust.json")));
}

// Post-merge round: `projectRootFor` (a plain `realpathSync(cwd)`, no git awareness — this file's own
// prior stand-in, DECISION 6 in the lane report) retired in favor of core's own `localScopeKeyFor`
// (`runtime-sdk/run-home-input.ts`) — the SAME canonical-git-root rule (F17) every daemon-side reader
// and writer of the local MCP scope already uses, so a CLI write and a daemon read of the identical
// project can never land under two different keys. Falls back to `realpathSync(cwd)` outside a git
// repository, matching this file's old behavior exactly in that case.

async function addUserScope(deps: McpRouteDeps, name: string, entry: McpServerSettingsEntry, transport: McpTransport): Promise<McpAddOutcome> {
  if (deps.door) {
    try {
      const r = await deps.door.mcpAdd(name, entry);
      return { ok: true, scope: "user", name: r.name, transport: r.transport, via: "daemon", started: r.started };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }
  try {
    addSdkUserMcpServer(deps.mossHome, name, entry);
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  return { ok: true, scope: "user", name, transport, via: "local" };
}

function addLocalScope(deps: McpRouteDeps, name: string, entry: McpServerSettingsEntry, transport: McpTransport): McpAddOutcome {
  const root = localScopeKeyFor(deps.cwd);
  try {
    addSdkLocalMcpServer(deps.mossHome, root, name, entry);
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  return { ok: true, scope: "local", name, transport, root };
}

/** A message shared by every project-scope write that finds `.moss/mcp.json` unreadable —
 *  REFUSES rather than silently replaces it: this file has no watcher/keep-last-good the way
 *  settings.json does, so "degrade to empty and write anyway" would delete every server a human or
 *  claude configured there. */
function malformedProjectFileMessage(cwd: string, verb: string): string {
  return t("cli.mcp.badFile", { path: mossMcpConfigPath(cwd), doing: verb });
}

/** A stdio entry in the project file's shape — `versionNegotiation` included (WS-24: both project-scope
 *  write paths rebuilt the entry field by field and dropped it). */
function projectStdioEntry(e: Extract<McpServerSettingsEntry, { type: "stdio" }>): ProjectMcpServerEntry {
  return {
    command: e.command,
    ...(e.args ? { args: e.args } : {}),
    ...(e.env ? { env: e.env } : {}),
    ...(e.versionNegotiation === undefined ? {} : { versionNegotiation: e.versionNegotiation }),
  };
}

function addProjectScope(deps: McpRouteDeps, name: string, entry: ProjectMcpServerEntry): McpAddOutcome {
  const root = projectScopeRootFor(deps.cwd);
  const read = readRawMossMcpConfig(root);
  if (read.kind === "malformed") return { ok: false, message: malformedProjectFileMessage(root, t("cli.mcp.doingAdding", { name })) };
  const servers = read.kind === "ok" ? read.servers : {};
  let next: Record<string, unknown>;
  try {
    next = addProjectMcpServer(servers, name, entry);
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  writeRawMossMcpConfig(root, read.kind === "ok" ? read.raw : {}, next);
  return { ok: true, scope: "project", name, transport: "stdio", cwd: root, trusted: isTrustedDir(deps.mossHome, deps.cwd) };
}

/** `moss mcp add` — the full route. Refuses `--transport http|sse` at PROJECT scope: not because
 *  the reader can't handle it any more (it accepts http/sse too, per-entry — this file's own
 *  header), but because THIS write door hasn't been asked to grow a new transport; use `-s user`
 *  or `-s local`, or hand-edit `.moss/mcp.json` directly for a project-scope http/sse entry.
 *  LOCAL scope has the same restriction, same reasoning. */
export async function runMcpAddRoute(args: string[], deps: McpRouteDeps): Promise<McpAddOutcome> {
  const parseResult = parseMcpAddArgs(args);
  if (parseResult.kind === "usageError") return { ok: false, message: parseResult.message };
  const { parsed } = parseResult;

  const scopeResult = ensureMcpScope(parsed.scopeRaw);
  if (scopeResult.kind !== "ok") return { ok: false, message: scopeResult.message };

  const transportResult = ensureMcpTransport(parsed.transportRaw);
  if (transportResult.kind !== "ok") return { ok: false, message: transportResult.message };
  const { transport } = transportResult;

  if ((scopeResult.scope === "project" || scopeResult.scope === "local") && transport !== "stdio") {
    return { ok: false, message: t("cli.mcp.stdioOnly", { scope: scopeResult.scope, file: scopeResult.scope === "project" ? ".moss/mcp.json" : "sdk/.moss.json" }) };
  }

  const entryResult = buildMcpEntry(parsed, transport);
  if (entryResult.kind === "error") return { ok: false, message: entryResult.message };

  // Mirrors claude's own "did you mean --transport http/sse" heuristic (`addCommand.ts`): only
  // when the transport was NOT given explicitly — an explicit `-t stdio` on a URL-shaped command is
  // the user's own deliberate choice, never second-guessed. Combined with the wrong-transport-flag
  // warnings above (`-H` on stdio, `-e` on http/sse) — either, both, or neither may fire.
  const warnings = [
    ...(parsed.transportRaw === undefined && looksLikeMcpUrl(parsed.commandOrUrl)
      ? [t("cli.mcp.looksUrl", { command: parsed.commandOrUrl })]
      : []),
    ...wrongTransportFlagWarnings(parsed, transport),
  ];
  const warning = warnings.length > 0 ? warnings.join("\n") : undefined;

  let outcome: McpAddOutcome;
  if (scopeResult.scope === "project") {
    const stdioEntry = entryResult.entry as Extract<McpServerSettingsEntry, { type: "stdio" }>;
    outcome = addProjectScope(deps, parsed.name, projectStdioEntry(stdioEntry));
  } else if (scopeResult.scope === "local") {
    outcome = addLocalScope(deps, parsed.name, entryResult.entry, transport);
  } else {
    outcome = await addUserScope(deps, parsed.name, entryResult.entry, transport);
  }
  return outcome.ok && warning ? { ...outcome, warning } : outcome;
}

/** `moss mcp add-json` — validates the JSON's SHAPE against the same wire schema `mcp.add`'s RPC
 *  params use (`McpAddEntrySchema`, `@waifucave/moss-protocol`) before ever reaching a scope's
 *  write door, mirroring claude's own `McpServerConfigSchema().safeParse(config)` gate. */
export async function runMcpAddJsonRoute(args: string[], deps: McpRouteDeps): Promise<McpAddOutcome> {
  const parseResult = parseMcpAddJsonArgs(args);
  if (parseResult.kind === "usageError") return { ok: false, message: parseResult.message };
  const { parsed } = parseResult;

  const scopeResult = ensureMcpScope(parsed.scopeRaw);
  if (scopeResult.kind !== "ok") return { ok: false, message: scopeResult.message };

  let json: unknown;
  try {
    json = JSON.parse(parsed.json);
  } catch (err) {
    return { ok: false, message: t("cli.mcp.badJson", { reason: (err as Error).message }) };
  }
  // A pre-item-3b entry (no `type` field at all) is stdio — the same normalization
  // `settings.ts`'s own `McpServerSettingsEntry` preprocess applies to a settings.json entry, and
  // claude's own `.mcp.json`/`add`/`add-json` shapes have never required a `type` key on a stdio
  // entry either (`addCommand.ts`'s own stdio branch never writes one). Applied BEFORE the
  // discriminated-union parse below, since that union requires an explicit literal on every branch.
  if (json && typeof json === "object" && !Array.isArray(json) && !("type" in json) && "command" in json) {
    json = { ...(json as object), type: "stdio" };
  }
  const shaped = McpAddEntrySchema.safeParse(json);
  if (!shaped.success) {
    const formatted = shaped.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ");
    return { ok: false, message: t("cli.mcp.badConfig", { reason: formatted }) };
  }

  if ((scopeResult.scope === "project" || scopeResult.scope === "local") && shaped.data.type !== "stdio") {
    return { ok: false, message: t("cli.mcp.stdioOnly", { scope: scopeResult.scope, file: scopeResult.scope === "project" ? ".moss/mcp.json" : "sdk/.moss.json" }) };
  }
  if (scopeResult.scope === "project") {
    return addProjectScope(deps, parsed.name, projectStdioEntry(shaped.data as Extract<McpServerSettingsEntry, { type: "stdio" }>));
  }
  if (scopeResult.scope === "local") {
    return addLocalScope(deps, parsed.name, shaped.data, shaped.data.type);
  }
  return addUserScope(deps, parsed.name, shaped.data, shaped.data.type);
}

/** WS-27: `permissionsCleared` is set (true) only when the removal also dropped the name's connector
 *  permissions — nothing else defined a server of that name any more. */
export type McpRemoveOutcome =
  | { ok: true; scope: "user"; name: string; removed: boolean; permissionsCleared?: true; permissionsNote?: string; rulesNotFollowed?: string[]; nameStillInUse?: true }
  | { ok: true; scope: "local"; name: string; removed: boolean; root: string; permissionsCleared?: true; permissionsNote?: string; rulesNotFollowed?: string[]; nameStillInUse?: true }
  | { ok: true; scope: "project"; name: string; removed: boolean; cwd: string; permissionsCleared?: true; permissionsNote?: string; rulesNotFollowed?: string[]; nameStillInUse?: true }
  | { ok: false; message: string }
  | { ok: false; multi: true; name: string; scopes: McpScope[] };

async function userScopeHasServer(deps: McpRouteDeps, name: string): Promise<boolean> {
  if (deps.door) {
    try { return (await deps.door.mcpGet(name)).found; } catch { return false; }
  }
  try { return Object.hasOwn(readSdkGlobalConfig(deps.mossHome).mcpServers ?? {}, name); } catch { return false; }
}

function localScopeHasServer(deps: McpRouteDeps, name: string): boolean {
  try { return sdkLocalServer(deps.mossHome, localScopeKeyFor(deps.cwd), name) !== undefined; } catch { return false; }
}

/** Tri-state, not a boolean: a malformed project `.moss/mcp.json` must never be silently read as
 *  "not there" — the ambient (no `-s`) branch surfaces the parse error instead, the same way
 *  `mcp get` already does. */
type ProjectScopeCheck = { kind: "found" } | { kind: "absent" } | { kind: "malformed"; message: string };

function projectScopeHasServer(deps: McpRouteDeps, name: string): ProjectScopeCheck {
  const root = projectScopeRootFor(deps.cwd);
  const read = readRawMossMcpConfig(root);
  if (read.kind === "malformed") return { kind: "malformed", message: malformedProjectFileMessage(root, t("cli.mcp.doingChecking", { name })) };
  if (read.kind === "absent") return { kind: "absent" };
  return { kind: Object.hasOwn(read.servers, name) ? "found" : "absent" };
}

/** WS-27: where a direct (no-daemon, or local/project) remove or rename reads trust — the same file the daemon's
 *  own `TrustStore` reads — so it can tell whether a trusted project still defines the name. */
function nameContext(deps: McpRouteDeps): { cwd: string; trust: TrustStore } {
  return { cwd: deps.cwd, trust: new TrustStore(join(deps.mossHome, "trust.json")) };
}

type ScopeRemoveResult = { ok: true; removed: boolean; permissionsCleared?: true; permissionsNote?: string; rulesNotFollowed?: string[]; nameStillInUse?: true } | { ok: false; message: string };

/**
 * WS-27 (review 6): one scope's remove. With a live daemon EVERY scope goes through `mcp.remove` (scope + cwd),
 * so the daemon's view of live sessions decides whether the name's connector permissions may go; with none,
 * the same core door runs in-process. A malformed project file is reported before either.
 */
async function removeInScope(deps: McpRouteDeps, scope: McpScope, name: string): Promise<ScopeRemoveResult> {
  if (scope === "project") {
    const root = projectScopeRootFor(deps.cwd);
    const read = readRawMossMcpConfig(root);
    if (read.kind === "malformed") return { ok: false, message: malformedProjectFileMessage(root, t("cli.mcp.doingRemoving", { name })) };
    if (read.kind === "absent") return { ok: true, removed: false };
  }
  let r: { removed: boolean; permissionsCleared?: boolean; permissionsNote?: string; rulesNotFollowed?: string[]; nameStillInUse?: boolean };
  if (deps.door) {
    r = await deps.door.mcpRemove(name, scope, scope === "user" ? undefined : deps.cwd);
  } else {
    const root = scope === "local" ? localScopeKeyFor(deps.cwd) : scope === "project" ? projectScopeRootFor(deps.cwd) : undefined;
    r = removeMcpServerForgettingPermissions({ home: deps.mossHome, scope, ...(root !== undefined ? { root } : {}) }, name, nameContext(deps));
  }
  return {
    ok: true, removed: r.removed,
    ...(r.permissionsCleared === true ? { permissionsCleared: true as const } : {}),
    ...(r.rulesNotFollowed !== undefined && r.rulesNotFollowed.length > 0 ? { rulesNotFollowed: r.rulesNotFollowed } : {}),
    ...(r.nameStillInUse === true ? { nameStillInUse: true as const } : {}),
    ...(r.permissionsNote !== undefined ? { permissionsNote: r.permissionsNote } : {}),
  };
}

async function removeOutcome(deps: McpRouteDeps, scope: McpScope, name: string): Promise<McpRemoveOutcome> {
  const r = await removeInScope(deps, scope, name);
  if (!r.ok) return r;
  const { ok: _ok, ...rest } = r;
  if (scope === "user") return { ok: true, scope, name, ...rest };
  if (scope === "local") return { ok: true, scope, name, ...rest, root: localScopeKeyFor(deps.cwd) };
  return { ok: true, scope, name, ...rest, cwd: projectScopeRootFor(deps.cwd) };
}

/** `moss mcp remove` — with an explicit `-s`, removes from just that scope (a "not found there"
 *  still reports `removed: false`, never an error, matching `mcp.remove`'s own idempotent RPC
 *  posture). With NO `-s`, mirrors claude's own ambiguity handling (`mcpRemoveHandler`): check all
 *  three scopes, remove from whichever ONE has it, refuse typed if it's in none, and hand back the
 *  "which scope did you mean" listing if it's in more than one. */
export async function runMcpRemoveRoute(args: string[], deps: McpRouteDeps): Promise<McpRemoveOutcome> {
  const parseResult = parseMcpRemoveArgs(args);
  if (parseResult.kind === "usageError") return { ok: false, message: parseResult.message };
  const { parsed } = parseResult;

  if (parsed.scopeRaw) {
    const scopeResult = ensureMcpScope(parsed.scopeRaw);
    if (scopeResult.kind !== "ok") return { ok: false, message: scopeResult.message };
    return removeOutcome(deps, scopeResult.scope, parsed.name);
  }

  const [inUser, inLocal, projectCheck] = await Promise.all([
    userScopeHasServer(deps, parsed.name),
    Promise.resolve(localScopeHasServer(deps, parsed.name)),
    Promise.resolve(projectScopeHasServer(deps, parsed.name)),
  ]);
  // A malformed project file is NEVER silently read as "not there" — this command can't tell
  // whether the name is ALSO in project scope, so it surfaces the parse error rather than guess.
  if (projectCheck.kind === "malformed") return { ok: false, message: projectCheck.message };
  const inProject = projectCheck.kind === "found";
  const foundIn: McpScope[] = [...(inLocal ? (["local"] as const) : []), ...(inUser ? (["user"] as const) : []), ...(inProject ? (["project"] as const) : [])];
  if (foundIn.length > 1) return { ok: false, multi: true, name: parsed.name, scopes: foundIn };
  if (foundIn.length === 1) return removeOutcome(deps, foundIn[0]!, parsed.name);
  return { ok: false, message: t("cli.mcp.unknown", { name: parsed.name }) };
}

// ------------------------------------------------------------------------------------------------
// WS-27: `moss mcp rename <old> <new> [-s local|user|project]`
// ------------------------------------------------------------------------------------------------

const RENAME_USAGE = usageLine("moss mcp rename <old> <new> [-s local|user|project]");

export interface McpRenameDoorResult {
  ok: true; name: string; newName: string; carried: boolean; keptOld: boolean;
  rulesNotFollowed?: string[]; protectiveRulesNotFollowed?: string[]; note?: string;
}

export type McpRenameOutcome =
  | { ok: true; scope: McpScope; name: string; newName: string; carried: boolean; keptOld: boolean; rulesNotFollowed: string[]; protectiveRulesNotFollowed?: string[]; note?: string; via: "daemon" | "local" }
  | { ok: false; message: string; code?: string }
  | { ok: false; multi: true; name: string; scopes: McpScope[] };

/**
 * `moss mcp rename` — within one scope (with no `-s`, the one scope that defines the name, as `remove`
 * finds it; several → the "which scope" listing). Routed like `remove`: the USER scope through the daemon's
 * `mcp.rename` when it is live, every other case through the same core door in-process
 * (`renameMcpServerCarryingSettings`), so the connector permissions and `mcp.disabled` follow the rename
 * either way. A sign-in is keyed by URL and follows by itself.
 */
export async function runMcpRenameRoute(args: string[], deps: McpRouteDeps): Promise<McpRenameOutcome> {
  let scopeRaw: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "-s" || tok === "--scope") { scopeRaw = args[++i]; continue; }
    positionals.push(tok);
  }
  const [name, newName] = positionals;
  if (!name || !newName || positionals.length !== 2) return { ok: false, message: RENAME_USAGE };
  let scope: McpScope;
  if (scopeRaw !== undefined) {
    const r = ensureMcpScope(scopeRaw);
    if (r.kind !== "ok") return { ok: false, message: r.message };
    scope = r.scope;
  } else {
    const [inUser, inLocal, projectCheck] = [await userScopeHasServer(deps, name), localScopeHasServer(deps, name), projectScopeHasServer(deps, name)];
    if (projectCheck.kind === "malformed") return { ok: false, message: projectCheck.message };
    const foundIn: McpScope[] = [...(inLocal ? (["local"] as const) : []), ...(inUser ? (["user"] as const) : []), ...(projectCheck.kind === "found" ? (["project"] as const) : [])];
    if (foundIn.length > 1) return { ok: false, multi: true, name, scopes: foundIn };
    if (foundIn.length === 0) return { ok: false, message: t("cli.mcp.unknown", { name }), code: "mcp_server_not_found" };
    scope = foundIn[0]!;
  }
  try {
    // Review 6: with a live daemon, every scope goes through `mcp.rename` (scope + cwd).
    if (deps.door !== undefined) {
      if (deps.door.mcpRename === undefined) return { ok: false, message: t("cli.mcp.noRename") };
      const r = await deps.door.mcpRename(name, newName, scope, scope === "user" ? undefined : deps.cwd);
      return { ok: true, scope, name, newName, carried: r.carried, keptOld: r.keptOld, rulesNotFollowed: r.rulesNotFollowed ?? [], ...(r.protectiveRulesNotFollowed !== undefined && r.protectiveRulesNotFollowed.length > 0 ? { protectiveRulesNotFollowed: r.protectiveRulesNotFollowed } : {}), ...(r.note !== undefined ? { note: r.note } : {}), via: "daemon" };
    }
    const root = scope === "local" ? localScopeKeyFor(deps.cwd) : scope === "project" ? projectScopeRootFor(deps.cwd) : undefined;
    const r = renameMcpServerCarryingSettings({ home: deps.mossHome, scope, ...(root !== undefined ? { root } : {}) }, name, newName, nameContext(deps));
    return { ok: true, scope, name, newName, carried: r.carried, keptOld: r.keptOld, rulesNotFollowed: r.rulesNotFollowed, ...(r.protectiveRulesNotFollowed.length > 0 ? { protectiveRulesNotFollowed: r.protectiveRulesNotFollowed } : {}), ...(r.note !== undefined ? { note: r.note } : {}), via: "local" };
  } catch (err) {
    if (err instanceof McpRenameRefusal) return { ok: false, message: err.message, code: err.code };
    const r = refusalOf(err);
    return { ok: false, message: r.message, ...(r.code !== undefined ? { code: r.code } : {}) };
  }
}

export function renderMcpRenameOutcome(outcome: McpRenameOutcome): string {
  if (!outcome.ok) {
    if ("multi" in outcome) {
      const lines = [t("cli.mcp.manyScopes", { name: outcome.name })];
      for (const s of outcome.scopes) lines.push(`  - ${scopeLabel(s)}`);
      lines.push("", t("cli.mcp.renameIn"));
      for (const s of outcome.scopes) lines.push(`  moss mcp rename "${outcome.name}" <new> -s ${s}`);
      return lines.join("\n");
    }
    return outcome.message;
  }
  const settings = !outcome.carried ? ""
    : outcome.keptOld ? t("cli.mcp.settingsCopied", { to: outcome.newName, name: outcome.name })
    : t("cli.mcp.settingsMoved");
  const where = outcome.via === "daemon" ? "" : t("cli.mcp.noDaemonRename");
  const lines = [`${t("cli.mcp.renamed", { name: outcome.name, to: outcome.newName, scope: scopeLabel(outcome.scope) })}${settings}${where}${t("cli.stop")}`];
  if (outcome.rulesNotFollowed.length > 0) {
    lines.push(t("cli.mcp.rulesRename", { name: outcome.name }));
    for (const r of outcome.rulesNotFollowed) lines.push(`  ${r}`);
  }
  // Called out apart: a deny or ask rule left on the old name no longer stops or cards the renamed server.
  if (outcome.protectiveRulesNotFollowed !== undefined && outcome.protectiveRulesNotFollowed.length > 0) {
    lines.push(t("cli.mcp.rulesLost", { name: outcome.newName, rules: outcome.protectiveRulesNotFollowed.join("; ") }));
  }
  if (outcome.note !== undefined) lines.push(outcome.note);
  return lines.join("\n");
}

export type McpGetOutcome =
  | { ok: true; found: false; name: string }
  | {
      ok: true; found: true; name: string; scope: McpScope; transport: McpTransport;
      command?: string; args?: string[]; env?: Record<string, string>;
      url?: string; headers?: Record<string, string>; disabled?: boolean; strippedHeaders?: string[];
      cwd?: string;
      /** Set ONLY for a project-scope entry that is PRESENT in `.moss/mcp.json` but does not
       *  validate against any recognized shape (`parseProjectMcpServers`' own skip reason). */
      unrecognized?: string;
    }
  | { ok: false; message: string };

/** `moss mcp get <name>` — no `-s` flag (claude's own `get` has none either): checks LOCAL scope
 *  first, then USER, then PROJECT — local shadows user shadows project, mirroring claude's own
 *  merge-order precedence (F17: arrays/tiers layer local-most-specific-wins). Project-scope reads
 *  go through the SAME per-entry parser (`parseProjectMcpServers`) the daemon's own readers use —
 *  a present-but-invalid entry is reported as `found: true` with `unrecognized` set, never silently
 *  treated as absent. */
export async function runMcpGetRoute(args: string[], deps: McpRouteDeps): Promise<McpGetOutcome> {
  const parseResult = parseMcpGetArgs(args);
  if (parseResult.kind === "usageError") return { ok: false, message: parseResult.message };
  const { name } = parseResult;

  // WS-21: reads through the SAME credential-shaped-header-stripping map `settings.ts`'s own
  // `sdkLocalMcpServers`/`sdkUserMcpServers` readers use (`parseMcpServerMap`), never the raw
  // `readSdkGlobalConfig` passthrough — that reader is `sdk-files.ts`'s own Contract C surface and
  // knows nothing about this header rule (it's a `settings.ts`-level concern). `strippedHeaders`
  // below is computed separately, off the RAW file, since the cleaned entry can no longer say what
  // it lost.
  const local = sdkLocalMcpServers(deps.mossHome, localScopeKeyFor(deps.cwd))[name];
  if (local) {
    return {
      ok: true, found: true, name, scope: "local", transport: local.type,
      ...(local.type === "stdio" ? { command: local.command, args: local.args, env: local.env } : { url: local.url, headers: local.headers }),
    };
  }

  if (deps.door) {
    try {
      const r = await deps.door.mcpGet(name);
      if (r.found) {
        return {
          ok: true, found: true, name, scope: "user", transport: r.transport!,
          command: r.command, args: r.args, env: r.env, url: r.url, headers: r.headers,
          disabled: r.disabled, strippedHeaders: r.strippedHeaders,
        };
      }
    } catch { /* fall through to project scope below */ }
  } else {
    try {
      const entry = sdkUserMcpServers(deps.mossHome)[name];
      if (entry) {
        // Read-door correction, matching the RPC handler's own `mcp.get` exactly: which
        // credential-shaped headers were silently stripped for THIS server, read fresh off the
        // RAW file — `entry` above, by construction, can no longer say what it lost.
        const strippedHeaders = stripCredentialShapedMcpHeaders(readRawSettings(sdkGlobalConfigPath(deps.mossHome)) ?? {})[name];
        return {
          ok: true, found: true, name, scope: "user", transport: entry.type,
          ...(entry.type === "stdio" ? { command: entry.command, args: entry.args, env: entry.env } : { url: entry.url, headers: entry.headers }),
          ...(strippedHeaders && strippedHeaders.length > 0 ? { strippedHeaders } : {}),
        };
      }
    } catch { /* no sdk/.moss.json yet — fall through */ }
  }

  const root = projectScopeRootFor(deps.cwd);
  const read = readRawMossMcpConfig(root);
  if (read.kind === "malformed") return { ok: false, message: malformedProjectFileMessage(root, t("cli.mcp.doingReading", { name })) };
  if (read.kind === "ok") {
    const { servers, skipped } = parseProjectMcpServers(read.servers);
    const entry = servers[name];
    if (entry) {
      return {
        ok: true, found: true, name, scope: "project", transport: entry.type, cwd: root,
        ...(entry.type === "stdio" ? { command: entry.command, args: entry.args, env: entry.env } : { url: entry.url, headers: entry.headers }),
      };
    }
    const skippedEntry = skipped.find((s) => s.name === name);
    if (skippedEntry) {
      return { ok: true, found: true, name, scope: "project", transport: "stdio", cwd: root, unrecognized: skippedEntry.reason };
    }
  }
  return { ok: true, found: false, name };
}

// ------------------------------------------------------------------------------------------------
// Rendering (pure) — main.ts prints exactly what these return.
// ------------------------------------------------------------------------------------------------

function scopeLabel(scope: McpScope, location?: string): string {
  if (scope === "user") return t("cli.mcp.scopeUser");
  if (scope === "local") return location ? t("cli.mcp.scopeLocalAt", { path: location }) : t("cli.mcp.scopeLocal");
  return location ? t("cli.mcp.scopeFolderAt", { path: location }) : t("cli.mcp.scopeFolder");
}

export function renderMcpAddOutcome(outcome: McpAddOutcome): string {
  if (!outcome.ok) return outcome.message;
  // `outcome.warning` may carry more than one warning, newline-joined (`runMcpAddRoute`) — each
  // gets its own "Warning: " line rather than only the first.
  const warningLine = outcome.warning ? `${outcome.warning.split("\n").map((w) => t("cli.warning", { text: w })).join("\n")}\n` : "";
  if (outcome.scope === "project") {
    const trustNote = outcome.trusted ? "" : t("cli.mcp.notTrusted", { path: outcome.cwd });
    return `${warningLine}${t("cli.mcp.added", { type: outcome.transport, name: outcome.name, scope: scopeLabel("project", outcome.cwd) })}${trustNote}`;
  }
  if (outcome.scope === "local") {
    return `${warningLine}${t("cli.mcp.added", { type: outcome.transport, name: outcome.name, scope: scopeLabel("local", outcome.root) })}`;
  }
  const effectNote = outcome.via === "daemon"
    ? (outcome.transport === "stdio"
        ? (outcome.started
            ? t("cli.mcp.started")
            : t("cli.mcp.leftStopped"))
        : t("cli.mcp.atStart"))
    : t("cli.mcp.nextDaemon");
  return `${warningLine}${t("cli.mcp.added", { type: outcome.transport, name: outcome.name, scope: scopeLabel("user") })}${effectNote}`;
}

export function renderMcpRemoveOutcome(outcome: McpRemoveOutcome): string {
  if (!outcome.ok) {
    if ("multi" in outcome) {
      const lines = [t("cli.mcp.manyScopes", { name: outcome.name })];
      for (const s of outcome.scopes) lines.push(`  - ${scopeLabel(s)}`);
      lines.push("", t("cli.mcp.removeIn"));
      for (const s of outcome.scopes) lines.push(`  moss mcp remove "${outcome.name}" -s ${s}`);
      return lines.join("\n");
    }
    return outcome.message;
  }
  const location = outcome.scope === "project" ? outcome.cwd : outcome.scope === "local" ? outcome.root : undefined;
  const cleared = outcome.permissionsCleared === true ? t("cli.mcp.cleared") : "";
  const extra: string[] = [];
  if (outcome.rulesNotFollowed !== undefined) {
    extra.push(outcome.nameStillInUse === true
      ? t("cli.mcp.rulesStillApply", { name: outcome.name })
      : t("cli.mcp.rulesRemain", { name: outcome.name }));
    for (const r of outcome.rulesNotFollowed) extra.push(`  ${r}`);
  }
  if (outcome.permissionsNote !== undefined) extra.push(outcome.permissionsNote);
  const note = extra.length > 0 ? `\n${extra.join("\n")}` : "";
  return outcome.removed
    ? `${t("cli.mcp.removed", { name: outcome.name, scope: scopeLabel(outcome.scope, location) })}${cleared}${note}`
    : t("cli.mcp.notThere", { name: outcome.name, scope: scopeLabel(outcome.scope, location) });
}

/** An environment value or a header as `mcp get` shows it: that it is set, never what it is, since most are keys and a terminal keeps
 *  what it printed. A reference to a variable (`${NAME}`) holds no key and is shown. */
const savedValue = (v: string): string => (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(v) ? v : HIDDEN);
const HIDDEN = t("cli.settings.set");

/** A server's address as it is shown: without its user:password part, and with each query value as `savedValue` has it. Cut as text, so
 *  an address no parser takes is never shown whole. */
export function shownAddress(address: string): string {
  const [, scheme = "", rest = address] = /^([a-z][a-z0-9+.-]*:\/\/)?([\s\S]*)$/i.exec(address) ?? [];
  const end = rest.search(/[/?#]/), host = end < 0 ? rest : rest.slice(0, end), after = end < 0 ? "" : rest.slice(end);
  const values = (list: string) => list.split("&").map((p) => { const at = p.indexOf("="); return p === "" ? p : at < 0 ? savedValue(p) : `${p.slice(0, at)}=${savedValue(p.slice(at + 1))}`; }).join("&");
  const [, path = "", query, fragment] = /^([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/.exec(after) ?? [];
  return `${scheme}${scheme === "" ? host : host.slice(host.lastIndexOf("@") + 1)}${path}${query === undefined ? "" : `?${values(query)}`}${fragment === undefined || fragment === "" ? "" : `#${values(fragment)}`}`;
}

/** Whether a flag or a variable is named like a key: one of its words says so (`--api-key`, `accessToken`, `GITHUB_TOKEN`). */
const KEY_WORDS = new Set(["key", "apikey", "token", "secret", "password", "passwd", "pass", "pwd", "pat", "auth", "authorization", "bearer", "credential", "credentials", "cookie"]);
const namedLikeAKey = (name: string): boolean => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).some((w) => KEY_WORDS.has(w));

/** A server's arguments as they are shown: what follows a flag named like a key is hidden, and so are a header's value, the value of
 *  `NAME=value` where the name is a key's, and what an address among them holds. */
export function shownArgs(args: readonly string[]): string[] {
  let after: "key" | "header" | undefined;
  return args.map((arg) => {
    const flag = /^--?([A-Za-z][\w.-]*)$/.exec(arg)?.[1];
    // A flag right after a flag is a flag of its own; a value that only starts with a dash is still the value.
    if (after !== undefined && !(flag !== undefined && (arg.startsWith("--") || arg.length === 2))) {
      const was = after;
      after = undefined;
      return was === "key" ? savedValue(arg) : shownHeader(arg);
    }
    after = flag === undefined ? undefined : arg === "-H" || /^--headers?$/i.test(arg) ? "header" : namedLikeAKey(flag) ? "key" : undefined;
    if (flag !== undefined) return arg;
    const named = /^((?:--?)?[A-Za-z_][\w.-]*)=([\s\S]*)$/.exec(arg);
    if (named) return `${named[1]}=${/^--headers?$/i.test(named[1]!) ? shownHeader(named[2]!) : namedLikeAKey(named[1]!) ? savedValue(named[2]!) : shownArgs([named[2]!])[0]}`;
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(arg) ? shownAddress(arg) : arg;
  });
}
const shownHeader = (line: string): string => { const at = line.indexOf(":"); return at < 0 ? savedValue(line) : `${line.slice(0, at)}: ${savedValue(line.slice(at + 1).trim())}`; };

export function renderMcpGetOutcome(outcome: McpGetOutcome): string {
  if (!outcome.ok) return outcome.message;
  if (!outcome.found) return t("cli.mcp.unknown", { name: outcome.name });
  if (outcome.unrecognized) {
    // Present in the file, but failed EVERY recognized shape (stdio/http/sse) —
    // `parseProjectMcpServers`' own reason, the same per-branch message `settings.mcpServers`
    // itself would raise for the identical malformed entry.
    return [
      `${outcome.name}:`,
      `  ${t("cli.mcp.getScope", { value: scopeLabel(outcome.scope, outcome.cwd) })}`,
      `  ${t("cli.mcp.unrecognized", { reason: outcome.unrecognized })}`,
      "",
      t("cli.mcp.toRemove", { name: outcome.name, scope: outcome.scope }),
    ].join("\n");
  }
  const lines = [`${outcome.name}:`, `  ${t("cli.mcp.getScope", { value: scopeLabel(outcome.scope, outcome.cwd) })}`, `  ${t("cli.mcp.getType", { value: outcome.transport })}`];
  if (outcome.transport === "stdio") {
    lines.push(`  ${t("cli.mcp.getCommand", { value: String(outcome.command) })}`);
    if (outcome.args?.length) lines.push(`  ${t("cli.mcp.getArgs", { value: shownArgs(outcome.args).join(" ") })}`);
    if (outcome.env && Object.keys(outcome.env).length > 0) {
      lines.push(`  ${t("cli.mcp.getEnv")}`);
      for (const [k, v] of Object.entries(outcome.env)) lines.push(`    ${k}=${savedValue(v)}`);
    }
  } else {
    lines.push(`  URL: ${shownAddress(outcome.url ?? "")}`);
    if (outcome.headers && Object.keys(outcome.headers).length > 0) {
      lines.push(`  ${t("cli.mcp.getHeaders")}`);
      for (const [k, v] of Object.entries(outcome.headers)) lines.push(`    ${k}: ${savedValue(v)}`);
    }
  }
  if (lines.some((l) => l.includes(HIDDEN)) || shownAddress(outcome.url ?? "") !== (outcome.url ?? "")) lines.push(`  ${t("cli.mcp.hidden", { shown: HIDDEN })}`);
  if (outcome.strippedHeaders?.length) lines.push(`  ${t("cli.mcp.dropped", { names: outcome.strippedHeaders.join(", ") })}`);
  if (outcome.disabled) lines.push(`  ${t("cli.mcp.disabled")}`);
  lines.push("", t("cli.mcp.toRemove", { name: outcome.name, scope: outcome.scope }));
  return lines.join("\n");
}

// ------------------------------------------------------------------------------------------------
// WS-25 (MCP OAuth): `moss mcp login <name>` / `logout <name> [--forget-client]` / `set-secret <name>`
// ------------------------------------------------------------------------------------------------
//
// THROUGH THE DAEMON WHEN IT IS LIVE (`mcp.login`/`mcp.loginStatus`/`mcp.logout`/`mcp.setClientSecret`):
// the daemon keeps the sign-in's loopback listener, owns the ONE store the sessions' refresh single-flight
// is keyed on, and reconnects the server in every live session afterwards. With no daemon the SAME code
// runs in this process (`McpOAuthDoors`, the core module behind those RPCs) against the same Keychain
// service, and a daemon that comes up later reads the result; `poke` tells a live one anyway (the
// `moss login` pattern, `notifyDaemonOfOutOfBandCredentialChange`).
//
// A CLIENT SECRET is read ONLY at the masked prompt (`readSecret`) or, where there is no terminal to prompt
// in (an agent's `!` shell), from the macOS clipboard with `--from-clipboard` — spawned `pbpaste` inside this
// process: never an argument, never a pipe, never an environment variable (an argument lands in shell
// history and `ps`, a pipe in a script). The non-interactive path replaces the y/N with an explicit
// `--issuer <issuer>` the user copies from the first run's output, and clears the clipboard after a
// successful store. The secret (and its length) is never printed.
//
// Scope: `-s local|user|project` names one scope; without it the name resolves as a session in this
// directory would see it (local > trusted project > user).

/** The daemon's JSON-RPC door, narrowed to what these verbs call (`openCredentialDaemonDoor`'s shape). */
export interface McpAuthRpcDoor {
  request(method: string, params?: unknown): Promise<any>;
  close(): void;
}

/** What `mcp.login` answers (`McpLoginResult`). The WHAT-fields (`issuer`, `name`, `scope`, `url`) are
 *  optional here only so an older daemon's reply still signs in; the confirmation then shows what it has. */
export interface McpLoginStartedView {
  loginId: string;
  authUrl: string;
  issuerOrigin: string;
  authorizeOrigin?: string;
  issuer?: string;
  name?: string;
  scope?: McpScope;
  url?: string;
}

/** The in-process doors (`McpOAuthDoors` from core) — structural, so a test can hand in a fake. */
export interface McpAuthLocalDoors {
  resolve(p: { name: string; scope?: McpScope; cwd?: string }): unknown;
  login(server: unknown, opts?: { confirmIssuerChange?: boolean }): Promise<McpLoginStartedView>;
  loginStatus(loginId: string): { state: "pending" | "done" | "failed" | "expired"; error?: string };
  logout(server: unknown, opts?: { forgetClient?: boolean }): Promise<void>;
  clientSecretIssuer(server: unknown): Promise<{ name: string; scope?: McpScope; url?: string; issuer: string; issuerOrigin: string; authorizeOrigin: string }>;
  setClientSecret(server: unknown, secret: string, expectedIssuer: string | undefined): Promise<{ issuer: string; issuerOrigin: string }>;
  dispose(): void;
}

export interface McpAuthDeps {
  cwd: string;
  door?: McpAuthRpcDoor;
  /** Builds the in-process doors (no daemon). */
  local: () => McpAuthLocalDoors;
  /** Opens a URL in the user's browser (`open` on macOS). */
  openBrowser: (url: string) => void | Promise<void>;
  /** A y/N question (a TTY); resolves false when it cannot be asked. */
  confirm: (question: string) => Promise<boolean>;
  /** The MASKED prompt — the only way a client secret comes in. */
  readSecret: (prompt: string) => Promise<string>;
  /** Whether stdin is a terminal (a secret is refused otherwise). */
  stdinIsTTY: boolean;
  /** The clipboard, for `set-secret --from-clipboard` (production: spawned `pbpaste`/`pbcopy`). */
  clipboard?: { read(): Promise<string>; clear(): Promise<void> };
  /** `process.platform`; `--from-clipboard` is macOS-only. */
  platform?: string;
  print: (line: string) => void;
  /** Tell a live daemon the Keychain moved (after an in-process change). */
  poke: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /** The command a hint names (`cliCommandName`: `moss-dev` on the dev profile); default `moss`. */
  commandName?: string;
}

export type McpAuthOutcome =
  | { ok: true; kind: "login" | "logout" | "set-secret"; name: string; via: "daemon" | "in-process"; issuerOrigin?: string; issuer?: string; clipboardCleared?: boolean }
  | { ok: false; message: string; code?: string };

interface McpAuthArgs {
  name: string;
  scope?: McpScope;
  forgetClient: boolean;
  /** login: skip the "open the browser?" y/N (the target line is still printed). Never implies `confirmIssuerChange`. */
  yes: boolean;
  /** login: accept an authorization-server change without asking (it is still printed). */
  confirmIssuerChange: boolean;
  /** set-secret: read the secret from the macOS clipboard instead of the masked prompt. */
  fromClipboard: boolean;
  /** set-secret --from-clipboard: the issuer the user confirmed (printed by a run without it). */
  issuer?: string;
}

function parseMcpAuthArgs(verb: "login" | "logout" | "set-secret", args: string[]): { kind: "ok"; parsed: McpAuthArgs } | { kind: "usageError"; message: string } {
  const usage = verb === "logout" ? usageLine("moss mcp logout <name> [--forget-client] [-s local|user|project]")
    : verb === "login" ? usageLine("moss mcp login <name> [--yes] [--confirm-issuer-change] [-s local|user|project]")
    : usageLine("moss mcp set-secret <name> [--from-clipboard [--issuer <issuer>]] [-s local|user|project]");
  let scopeRaw: string | undefined;
  let forgetClient = false;
  let yes = false;
  let confirmIssuerChange = false;
  let fromClipboard = false;
  let issuer: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "-s" || tok === "--scope") { scopeRaw = args[++i]; continue; }
    if (verb === "logout" && tok === "--forget-client") { forgetClient = true; continue; }
    if (verb === "login" && (tok === "--yes" || tok === "-y")) { yes = true; continue; }
    if (verb === "login" && tok === "--confirm-issuer-change") { confirmIssuerChange = true; continue; }
    if (verb === "set-secret" && tok === "--from-clipboard") { fromClipboard = true; continue; }
    if (verb === "set-secret" && tok === "--issuer") {
      issuer = args[++i];
      if (issuer === undefined || issuer === "") return { kind: "usageError", message: `${t("cli.mcp.issuerValue")}\n${usage}` };
      continue;
    }
    if (tok.startsWith("-")) return { kind: "usageError", message: `${t("cli.unknownOption", { flag: tok })}\n${usage}` };
    positionals.push(tok);
  }
  if (positionals.length === 0) return { kind: "usageError", message: usage };
  if (positionals.length > 1) {
    return {
      kind: "usageError",
      message: verb === "set-secret" ? `${t("cli.mcp.secretPrompt")}\n${usage}` : usage,
    };
  }
  let scope: McpScope | undefined;
  if (scopeRaw !== undefined) {
    const r = ensureMcpScope(scopeRaw);
    if (r.kind === "invalid") return { kind: "usageError", message: r.message };
    scope = r.scope;
  }
  if (issuer !== undefined && !fromClipboard) return { kind: "usageError", message: `${t("cli.mcp.issuerWith")}\n${usage}` };
  return { kind: "ok", parsed: { name: positionals[0]!, ...(scope !== undefined ? { scope } : {}), forgetClient, yes, confirmIssuerChange, fromClipboard, ...(issuer !== undefined ? { issuer } : {}) } };
}

/** A door refusal's typed code + fields, from an RPC rejection (`client.ts` attaches `rpc`) or an in-process `McpOAuthDoorRefusal`. */
function refusalOf(err: unknown): { message: string; code?: string; data: Record<string, unknown> } {
  const rpc = (err as { rpc?: { message?: string; data?: Record<string, unknown> } } | null)?.rpc;
  if (rpc !== undefined) return { message: rpc.message ?? "refused", ...(typeof rpc.data?.code === "string" ? { code: rpc.data.code } : {}), data: rpc.data ?? {} };
  const local = err as { code?: unknown; data?: Record<string, unknown>; message?: string } | null;
  if (local !== null && typeof local === "object" && typeof local.code === "string" && local.data !== undefined) {
    return { message: local.message ?? "refused", code: local.code, data: { ...local.data, code: local.code } };
  }
  return { message: err instanceof Error ? err.message : String(err), data: {} };
}

const ISSUER_CHANGE = "mcp_issuer_change_requires_confirmation";

export async function runMcpLoginRoute(args: string[], deps: McpAuthDeps): Promise<McpAuthOutcome> {
  const p = parseMcpAuthArgs("login", args);
  if (p.kind === "usageError") return { ok: false, message: p.message };
  const { name, scope, yes, confirmIssuerChange } = p.parsed;
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const pollMs = deps.pollMs ?? 1_000;
  const local = deps.door === undefined ? deps.local() : undefined;
  try {
    const start = async (confirmIssuerChange: boolean): Promise<McpLoginStartedView> => {
      if (deps.door !== undefined) {
        const { METHODS } = await import("@waifucave/moss-protocol");
        return deps.door.request(METHODS.mcpLogin, { name, ...(scope !== undefined ? { scope } : {}), cwd: deps.cwd, ...(confirmIssuerChange ? { confirmIssuerChange: true } : {}) });
      }
      return local!.login(local!.resolve({ name, ...(scope !== undefined ? { scope } : {}), cwd: deps.cwd }), confirmIssuerChange ? { confirmIssuerChange: true } : {});
    };
    let started: Awaited<ReturnType<typeof start>>;
    try {
      started = await start(false);
    } catch (err) {
      const r = refusalOf(err);
      if (r.code !== ISSUER_CHANGE) throw err;
      // Full issuers when the daemon sends them (fix round 1: one origin can host several tenants).
      const now = String(r.data.newIssuer ?? r.data.newIssuerOrigin);
      const before = String(r.data.storedIssuer ?? r.data.storedIssuerOrigin);
      const change = t("cli.mcp.issuerChanged", { name, now, before });
      // `--confirm-issuer-change` is the ONLY non-interactive answer to this: `--yes` never implies it.
      if (confirmIssuerChange) deps.print(t("cli.mcp.issuerGoOn", { change }));
      else if (!(await deps.confirm(t("cli.mcp.issuerAsk", { change })))) {
        return { ok: false, message: t("cli.mcp.issuerNo", { command: `${deps.commandName ?? "moss"} mcp login ${name} --confirm-issuer-change` }), code: ISSUER_CHANGE };
      }
      started = await start(true);
    }
    // WS-25 security review M1: say WHAT is about to be authorized and ask BEFORE the browser opens. The name
    // resolves like a session's fold, so a trusted project's (or a local) entry can shadow a user-scope server
    // of the same name -- the user sees which scope, which URL and which authorization server it is. A
    // declined flow is simply never opened; its listener closes when the daemon expires it (5 minutes).
    const target = `${started.scope ?? "?"} ${started.url === undefined ? t("cli.mcp.noUrl") : shownAddress(started.url)}`;
    deps.print(`${t("cli.mcp.route", { name, target, issuer: String(started.issuer ?? started.issuerOrigin) })}${started.authorizeOrigin !== undefined && started.authorizeOrigin !== started.issuerOrigin ? t("cli.mcp.pageOn", { origin: started.authorizeOrigin }) : ""}`);
    // `--yes` skips only this question (a non-interactive shell cannot answer it); the line above is still printed.
    if (!yes && !(await deps.confirm(t("cli.mcp.askOpen")))) {
      return { ok: false, message: t("cli.mcp.cancelled", { name }), code: "cancelled" };
    }
    deps.print(t("cli.mcp.opening", { url: started.authUrl }));
    await deps.openBrowser(started.authUrl);
    for (;;) {
      await sleep(pollMs);
      let status: { state: string; error?: string };
      if (deps.door !== undefined) {
        const { METHODS } = await import("@waifucave/moss-protocol");
        status = await deps.door.request(METHODS.mcpLoginStatus, { loginId: started.loginId });
      } else {
        status = local!.loginStatus(started.loginId);
      }
      if (status.state === "pending") continue;
      if (status.state === "done") {
        if (deps.door === undefined) await deps.poke();
        return { ok: true, kind: "login", name, via: deps.door !== undefined ? "daemon" : "in-process", issuerOrigin: started.issuerOrigin };
      }
      if (status.state === "expired") return { ok: false, message: t("cli.mcp.expired", { name, command: `${deps.commandName ?? "moss"} mcp login ${name}` }), code: "expired" };
      return { ok: false, message: status.error !== undefined ? t("cli.mcp.failedWhy", { name, reason: status.error }) : t("cli.mcp.failed", { name }), code: "failed" };
    }
  } catch (err) {
    const r = refusalOf(err);
    return { ok: false, message: r.message, ...(r.code !== undefined ? { code: r.code } : {}) };
  } finally {
    local?.dispose();
  }
}

export async function runMcpLogoutRoute(args: string[], deps: McpAuthDeps): Promise<McpAuthOutcome> {
  const p = parseMcpAuthArgs("logout", args);
  if (p.kind === "usageError") return { ok: false, message: p.message };
  const { name, scope, forgetClient } = p.parsed;
  try {
    if (deps.door !== undefined) {
      const { METHODS } = await import("@waifucave/moss-protocol");
      await deps.door.request(METHODS.mcpLogout, { name, ...(scope !== undefined ? { scope } : {}), cwd: deps.cwd, ...(forgetClient ? { forgetClient: true } : {}) });
      return { ok: true, kind: "logout", name, via: "daemon" };
    }
    const local = deps.local();
    try {
      await local.logout(local.resolve({ name, ...(scope !== undefined ? { scope } : {}), cwd: deps.cwd }), forgetClient ? { forgetClient: true } : {});
    } finally {
      local.dispose();
    }
    await deps.poke();
    return { ok: true, kind: "logout", name, via: "in-process" };
  } catch (err) {
    const r = refusalOf(err);
    return { ok: false, message: r.message, ...(r.code !== undefined ? { code: r.code } : {}) };
  }
}

/**
 * `moss mcp set-secret <name>` (fix round 1, minor 4): WHERE the secret may go is shown and confirmed
 * BEFORE the secret is asked for — `mcp.clientSecretIssuer` names the authorization server the user-scope
 * config discovers, the user answers y/N, then the masked prompt, then `mcp.setClientSecret` with that
 * confirmed `expectedIssuer` (the daemon discovers again and refuses `mcp_issuer_changed` if it moved).
 */
export async function runMcpSetSecretRoute(args: string[], deps: McpAuthDeps): Promise<McpAuthOutcome> {
  const p = parseMcpAuthArgs("set-secret", args);
  if (p.kind === "usageError") return { ok: false, message: p.message };
  const { name, scope, fromClipboard, issuer: confirmedIssuer } = p.parsed;
  if (fromClipboard) return setSecretFromClipboard(name, scope, confirmedIssuer, deps);
  if (!deps.stdinIsTTY) return { ok: false, message: t("cli.mcp.noTerminal") };
  const ref = { name, ...(scope !== undefined ? { scope } : {}), cwd: deps.cwd };
  const local = deps.door === undefined ? deps.local() : undefined;
  let secret = "";
  try {
    let target: { name: string; issuer: string; issuerOrigin: string };
    if (deps.door !== undefined) {
      const { METHODS } = await import("@waifucave/moss-protocol");
      target = await deps.door.request(METHODS.mcpClientSecretIssuer, ref);
    } else {
      target = await local!.clientSecretIssuer(local!.resolve(ref));
    }
    const ok = await deps.confirm(t("cli.mcp.askIssuer", { name: target.name, issuer: target.issuer }));
    if (!ok) return { ok: false, message: t("cli.mcp.notConfirmed"), code: "not_confirmed" };
    secret = (await deps.readSecret(t("cli.mcp.askSecret", { name: target.name }))).trim();
    if (secret === "") return { ok: false, message: t("cli.mcp.noSecret") };
    if (deps.door !== undefined) {
      const { METHODS } = await import("@waifucave/moss-protocol");
      const r = await deps.door.request(METHODS.mcpSetClientSecret, { ...ref, secret, expectedIssuer: target.issuer });
      return { ok: true, kind: "set-secret", name: target.name, via: "daemon", issuer: typeof r?.issuer === "string" ? r.issuer : target.issuer };
    }
    const r = await local!.setClientSecret(local!.resolve(ref), secret, target.issuer);
    return { ok: true, kind: "set-secret", name: target.name, via: "in-process", issuer: r.issuer };
  } catch (err) {
    const r = refusalOf(err);
    // The daemon's and the doors' messages never quote the secret; this is belt and braces.
    const message = secret === "" ? r.message : r.message.split(secret).join("<redacted>");
    return { ok: false, message, ...(r.code !== undefined ? { code: r.code } : {}) };
  } finally {
    local?.dispose();
  }
}

export function renderMcpAuthOutcome(outcome: McpAuthOutcome): string {
  if (!outcome.ok) return outcome.code !== undefined ? `${outcome.message} (${outcome.code})` : outcome.message;
  const where = outcome.via === "daemon" ? "" : t("cli.mcp.noDaemonAuth");
  if (outcome.kind === "login") return `${outcome.issuerOrigin !== undefined ? t("cli.mcp.signedInAt", { name: outcome.name, origin: outcome.issuerOrigin }) : t("cli.mcp.signedIn", { name: outcome.name })}${where}${t("cli.stop")}`;
  if (outcome.kind === "logout") return `${t("cli.mcp.signedOut", { name: outcome.name })}${where}${t("cli.stop")}`;
  const clip = outcome.clipboardCleared === true ? t("cli.mcp.clipCleared") : outcome.clipboardCleared === false ? t("cli.mcp.clipLeft") : "";
  return `${t("cli.mcp.secretStored", { name: outcome.name })}${outcome.issuer !== undefined ? t("cli.mcp.secretOnlyTo", { issuer: outcome.issuer }) : ""}${where}${t("cli.stop")}${clip}`;
}

/** `moss mcp list`'s auth note for one row (WS-25): empty when the daemon reported no auth column. */
export function mcpAuthNote(row: { auth?: string; oauthIssuerOrigin?: string; oauthPreregistered?: boolean }): string {
  if (row.auth === undefined || row.auth === "none") return "";
  const at = row.oauthIssuerOrigin !== undefined ? t("cli.mcp.authAt", { origin: row.oauthIssuerOrigin }) : "";
  return row.auth === "signed-in" ? `${t("cli.mcp.authIn")}${at}` : `${t("cli.mcp.authNeeds")}${at} (moss mcp login)`;
}

/** The longest clipboard value `--from-clipboard` accepts as a client secret: real ones are tens of
 *  characters; anything this long is a document someone copied, not a secret. */
export const MCP_CLIPBOARD_SECRET_MAX = 512;

/** Two issuers the same authorization server? Exact, or differing only by one trailing slash (the SDK's
 *  `sameIssuer` rule; the daemon applies the real one again before it writes). */
function sameIssuerLoose(a: string, b: string): boolean {
  const strip = (s: string): string => (s.endsWith("/") ? s.slice(0, -1) : s);
  return strip(a) === strip(b);
}

/**
 * `moss mcp set-secret <name> --from-clipboard [--issuer <issuer>]` — the NON-INTERACTIVE door (an agent's
 * `!` shell has no terminal for the masked prompt or the y/N).
 *   - Without `--issuer`: the read-only `mcp.clientSecretIssuer`, one line naming the server and the
 *     authorization server the secret would be bound to, and an instruction to re-run with that exact issuer.
 *     Nothing is read from the clipboard and nothing is written.
 *   - With `--issuer`: refused at once when it is not the issuer discovery names now (the clipboard is not
 *     touched); else the clipboard is read by `pbpaste` spawned HERE, one trailing newline trimmed, an empty,
 *     multi-line or implausibly long value refused typed, and `mcp.setClientSecret` is called with
 *     `expectedIssuer` = the flag (the daemon re-discovers and refuses a mismatch). On success the clipboard is
 *     cleared; on any failure it is left alone. The value and its length are never printed.
 */
async function setSecretFromClipboard(name: string, scope: McpScope | undefined, confirmedIssuer: string | undefined, deps: McpAuthDeps): Promise<McpAuthOutcome> {
  if ((deps.platform ?? process.platform) !== "darwin" || deps.clipboard === undefined) {
    return { ok: false, message: t("cli.mcp.clipMac"), code: "clipboard_unsupported" };
  }
  const clipboard = deps.clipboard;
  const ref = { name, ...(scope !== undefined ? { scope } : {}), cwd: deps.cwd };
  const local = deps.door === undefined ? deps.local() : undefined;
  let secret = "";
  try {
    let target: { name: string; scope?: string; url?: string; issuer: string };
    if (deps.door !== undefined) {
      const { METHODS } = await import("@waifucave/moss-protocol");
      target = await deps.door.request(METHODS.mcpClientSecretIssuer, ref);
    } else {
      target = await local!.clientSecretIssuer(local!.resolve(ref));
    }
    deps.print(t("cli.mcp.route", { name: target.name, target: `${target.scope ?? "?"} ${target.url === undefined ? t("cli.mcp.noUrl") : shownAddress(target.url)}`, issuer: target.issuer }));
    if (confirmedIssuer === undefined) {
      return {
        ok: false,
        message: t("cli.mcp.clipAgain", { command: `${deps.commandName ?? "moss"} mcp set-secret ${target.name} --from-clipboard --issuer ${target.issuer}` }),
        code: "issuer_confirmation_required",
      };
    }
    if (!sameIssuerLoose(confirmedIssuer, target.issuer)) {
      return { ok: false, message: t("cli.mcp.issuerOther", { name: target.name, issuer: target.issuer, given: confirmedIssuer }), code: "mcp_issuer_changed" };
    }
    let raw: string;
    try {
      raw = await clipboard.read();
    } catch {
      return { ok: false, message: t("cli.mcp.clipUnread"), code: "clipboard_unreadable" };
    }
    secret = raw.replace(/\r?\n$/, "");
    if (secret.trim() === "") return { ok: false, message: t("cli.mcp.clipEmpty"), code: "clipboard_empty" };
    if (/[\r\n]/.test(secret)) return { ok: false, message: t("cli.mcp.clipLines"), code: "clipboard_not_a_secret" };
    // eslint-disable-next-line no-control-regex
    if (secret.length > MCP_CLIPBOARD_SECRET_MAX || /[\u0000-\u001f\u007f]/.test(secret) || secret !== secret.trim()) {
      return { ok: false, message: t("cli.mcp.clipOther"), code: "clipboard_not_a_secret" };
    }
    let stored: { name: string; via: "daemon" | "in-process"; issuer: string };
    if (deps.door !== undefined) {
      const { METHODS } = await import("@waifucave/moss-protocol");
      const r = await deps.door.request(METHODS.mcpSetClientSecret, { ...ref, secret, expectedIssuer: confirmedIssuer });
      stored = { name: target.name, via: "daemon", issuer: typeof r?.issuer === "string" ? r.issuer : target.issuer };
    } else {
      const r = await local!.setClientSecret(local!.resolve(ref), secret, confirmedIssuer);
      await deps.poke();
      stored = { name: target.name, via: "in-process", issuer: r.issuer };
    }
    let clipboardCleared = true;
    try {
      await clipboard.clear();
    } catch {
      clipboardCleared = false;
    }
    return { ok: true, kind: "set-secret", ...stored, clipboardCleared };
  } catch (err) {
    const r = refusalOf(err);
    const message = secret === "" ? r.message : r.message.split(secret).join("<redacted>");
    return { ok: false, message, ...(r.code !== undefined ? { code: r.code } : {}) };
  } finally {
    secret = "";
    local?.dispose();
  }
}


// ── WS-26: `moss mcp permissions` — the connector permissions from the terminal ──────────────────────
//
// `moss mcp permissions <server> [<tool>] [allow|ask|deny|default]`:
//   - no verb: list — the server's actions with what applies and why (`mcp.tools`), or one action;
//   - a verb: store it for `<tool>`, or for EVERY action of the server when `<tool>` is `*` or omitted
//     (`moss mcp permissions cf deny` = all of cf's actions). A server-wide value also clears every
//     per-action value (`resetTools`), exactly as the Mac's "All actions" control does — so "deny" means
//     every action, and the line printed says what applies (review r1, minor 8). `default` clears the
//     value (and, server-wide, only the server-wide value).
// Non-interactive by construction (the user runs these from Claude Code's `!` shell): no prompt, no TTY.
// Through the daemon when it is live (`openCredentialDaemonDoor` — never `connect()`'s auto-launch); with no
// daemon a SET writes `settings.json` directly through the same transform the daemon's handler uses (the
// daemon's settings watcher reads it at its next start or change), and a LIST shows only the stored values:
// the action list and the read-only marks come from the daemon's probe.

export const MCP_PERMISSION_VERBS = ["allow", "ask", "deny", "default"] as const;
export type McpPermissionVerb = (typeof MCP_PERMISSION_VERBS)[number];

export interface McpPermissionsParsed { server: string; tool?: string; verb?: McpPermissionVerb }

export function parseMcpPermissionsArgs(args: string[]): { kind: "ok"; parsed: McpPermissionsParsed } | { kind: "usageError"; message: string } {
  const usage = usageLine("moss mcp permissions <server> [<tool> | '*'] [allow|ask|deny|default]");
  if (args.some((a) => a.startsWith("-"))) return { kind: "usageError", message: usage };
  if (args.length === 0 || args.length > 3) return { kind: "usageError", message: usage };
  const [server, second, third] = args as [string, string | undefined, string | undefined];
  const isVerb = (v: string | undefined): v is McpPermissionVerb => v !== undefined && (MCP_PERMISSION_VERBS as readonly string[]).includes(v);
  let tool: string | undefined;
  let verb: McpPermissionVerb | undefined;
  if (third !== undefined) {
    if (!isVerb(third)) return { kind: "usageError", message: `${t("cli.mcp.notAVerb", { word: third })}\n${usage}` };
    tool = second;
    verb = third;
  } else if (isVerb(second)) {
    tool = "*";
    verb = second;
  } else {
    tool = second;
  }
  return { kind: "ok", parsed: { server, ...(tool !== undefined ? { tool } : {}), ...(verb !== undefined ? { verb } : {}) } };
}

/** One action as `mcp.tools` reports it. */
export interface McpToolPermissionRow {
  name: string; toolName: string; description?: string; readOnly: boolean;
  setting?: "allow" | "ask" | "deny"; permission: "allow" | "ask" | "deny"; source: "tool" | "server" | "rule" | "default"; from?: string;
  rules?: Array<{ behavior: "allow" | "ask" | "deny"; rule: string }>;
}
export interface McpToolPermissionServer { name: string; status: string; allTools?: "allow" | "ask" | "deny"; listed: boolean; tools: McpToolPermissionRow[] }

export interface McpPermissionsDeps {
  /** The daemon's door, when one answered. */
  door?: McpAuthRpcDoor;
  mossHome: string;
  cwd: string;
}

export type McpPermissionsOutcome =
  | { ok: true; kind: "list"; via: "daemon" | "local"; server: McpToolPermissionServer; tool?: string }
  | { ok: true; kind: "set"; via: "daemon" | "local"; server: string; tool: string; permission: McpPermissionVerb; reset: boolean }
  | { ok: false; message: string };

export async function runMcpPermissionsRoute(args: string[], deps: McpPermissionsDeps): Promise<McpPermissionsOutcome> {
  const p = parseMcpPermissionsArgs(args);
  if (p.kind === "usageError") return { ok: false, message: p.message };
  const { server, tool, verb } = p.parsed;
  const { METHODS } = await import("@waifucave/moss-protocol");
  try {
    if (verb !== undefined) {
      const target = tool ?? "*";
      // A server-wide VALUE sets every action (per-action values cleared, as the Mac's All actions does);
      // clearing the server-wide value to the default leaves the per-action values alone.
      const reset = target === "*" && verb !== "default";
      if (deps.door !== undefined) {
        await deps.door.request(METHODS.mcpSetToolPermission, { server, tool: target, permission: verb, ...(reset ? { resetTools: true } : {}) });
        return { ok: true, kind: "set", via: "daemon", server, tool: target, permission: verb, reset };
      }
      if (/\s/.test(server) || /\s/.test(target) || server === "moss" || server.startsWith("moss__")) {
        return { ok: false, message: t("cli.mcp.badAction", { server, tool: target }) };
      }
      const path = join(deps.mossHome, "settings.json");
      saveSettings(path, setConnectorToolPermission(loadSettings(path), server, target, verb === "default" ? undefined : verb, { resetTools: reset }));
      return { ok: true, kind: "set", via: "local", server, tool: target, permission: verb, reset };
    }
    if (deps.door !== undefined) {
      const r = await deps.door.request(METHODS.mcpTools, { server, cwd: deps.cwd }) as { servers?: McpToolPermissionServer[] };
      const row = r?.servers?.find((s) => s.name === server) ?? { name: server, status: "unknown", listed: false, tools: [] };
      return { ok: true, kind: "list", via: "daemon", server: row, ...(tool !== undefined && tool !== "*" ? { tool } : {}) };
    }
    // No daemon: the stored values alone (no probe, so no action list and no read-only marks).
    const table = connectorPermissionTable(loadSettings(join(deps.mossHome, "settings.json")));
    const stored = Object.hasOwn(table, server) ? table[server]! : {};
    const tools = Object.entries(stored).filter(([t]) => t !== "*").map(([t, v]): McpToolPermissionRow => ({
      name: t, toolName: `mcp__${server}__${t}`, readOnly: false, setting: v, permission: v, source: "tool",
    }));
    return { ok: true, kind: "list", via: "local", server: { name: server, status: "unknown", listed: false, tools, ...(stored["*"] !== undefined ? { allTools: stored["*"] } : {}) }, ...(tool !== undefined && tool !== "*" ? { tool } : {}) };
  } catch (err) {
    return { ok: false, message: refusalOf(err).message };
  }
}

const PERMISSION_LABEL: Record<"allow" | "ask" | "deny", string> = { allow: t("cli.mcp.allow"), ask: t("cli.mcp.ask"), deny: t("cli.mcp.deny") };

export function renderMcpPermissionsOutcome(outcome: McpPermissionsOutcome, commandName = "moss"): string {
  if (!outcome.ok) return outcome.message;
  if (outcome.kind === "set") {
    const note = outcome.via === "daemon"
      ? t("cli.mcp.permNow")
      : t("cli.mcp.permFile");
    if (outcome.tool === "*") {
      return outcome.permission === "default"
        ? `${t("cli.mcp.permCleared", { name: outcome.server })}${note}`
        : `${t("cli.mcp.permAll", { name: outcome.server, value: PERMISSION_LABEL[outcome.permission] })}${note}`;
    }
    const value = outcome.permission === "default" ? t("cli.mcp.permDefault") : PERMISSION_LABEL[outcome.permission];
    return `mcp__${outcome.server}__${outcome.tool}: ${value}${note}`;
  }
  const s = outcome.server;
  const lines: string[] = [];
  lines.push(`${s.name}  (${s.status})${s.allTools !== undefined ? `  ${t("cli.mcp.allActions", { value: PERMISSION_LABEL[s.allTools] })}` : ""}`);
  if (!s.listed) {
    lines.push(outcome.via === "local"
      ? `  ${t("cli.mcp.permOffline")}`
      : `  ${t("cli.mcp.noActions", { command: `${commandName} mcp login ${s.name}` })}`);
  }
  const rows = outcome.tool !== undefined ? s.tools.filter((t) => t.name === outcome.tool) : s.tools;
  if (outcome.tool !== undefined && rows.length === 0) lines.push(`  ${t("cli.mcp.notListed", { tool: outcome.tool })}`);
  for (const row of rows) {
    const why = row.from !== undefined
      ? (row.source === "server" ? t("cli.mcp.whyAllOf", { name: row.from }) : t("cli.mcp.whyOf", { name: row.from, tool: row.toolName.slice(`mcp__${row.from}__`.length) }))
      : row.source === "tool" ? t("cli.mcp.whyTool")
      : row.source === "server" ? t("cli.mcp.whyAll")
      : row.source === "rule" ? t("cli.mcp.whyRule", { rule: row.rules?.find((r) => r.behavior === "deny")?.rule ?? "" })
      : t(row.readOnly ? "cli.mcp.whyReadOnly" : "cli.mcp.whyDefault");
    lines.push(`  ${row.name}  ${row.permission}  — ${why}${row.readOnly && row.source !== "default" ? t("cli.mcp.alsoReadOnly") : ""}`);
    for (const r of row.rules ?? []) {
      if (row.source === "rule" && r.behavior === "deny") continue;
      lines.push(`      sdk/settings.json ${r.behavior} rule ${r.rule}${r.behavior === "deny" ? "" : t("cli.mcp.codeOnly")}`);
    }
  }
  return lines.join("\n");
}
