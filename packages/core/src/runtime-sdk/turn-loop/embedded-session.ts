// The seam every in-process session of the embedded runtime shares (lane A): a bot's conversation (driver.ts), an
// in-process subagent (subagent-backend.ts), and lane K's in-process coding agent (moss-code). Each one is a `query()`
// over the embedded host's spawn hook, with the core's brand on the MOSS home, an environment from an allow-list,
// and, for a real model, the daemon's provider fill (the provider, the credential broker, the model plugins' adapters).
// Owner: lane A; lane K builds on it.
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeHomeFor } from "../../agent/paths";
import { buildCoreBrand } from "../brand";
import { GONE_TWINS, goneToolsHook } from "./gone-tools";
import { testProviderNameFor } from "../provider-selection";
import type { PersonReadRules } from "../../fence/person-reads";

/** What the daemon hands every in-process session. */
export interface EmbeddedSessionDeps {
  /** The MOSS home: the runtime's own home (`MOSS_HOME`), its transcripts. */
  home: string;
  profile?: string;
  /** The embedded runtime's spawn hook (`createEmbeddedSessionHost().spawn`). */
  spawn: SpawnClaudeCodeProcess;
  /** Fills what a real model needs (the daemon's); a `winter-test/*` model needs nothing. It is handed a view, not the
   *  session's options: only the model's keys come back (`fillProvider`, `PROVIDER_FILL_KEYS`). */
  provider?(model: string, options: Options): void | Promise<void>;
  /** Extra environment for the runtime (never secrets). */
  env?: Record<string, string>;
  /** macOS: the process holder (agent SDK 0.0.70's `native/process-holder.c`, built and signed by lane M's packaging
   *  under its own identity). Every command of the session runs as its child, so what a command leaves running,
   *  setsid'd and double-forked processes included, is adopted as a background task the pause stops. Default: the
   *  `moss-process-holder` beside the daemon's executable, when it is there; without one, the command's process group
   *  stands for what it leaves. */
  processHolder?: string;
  /** The read rules the person wrote, as they bind every session of the bot side (`fence/person-reads.ts`), read when a
   *  session opens. They go to the runtime as its managed tier, so they are the person's, never MOSS's own deny: nothing
   *  MOSS allows (a mount point, a scratch folder, a per-command answer) re-opens a place inside one. A reader that throws
   *  fails the open; `livePersonReads` never does: a file that can't be read keeps the last good rules, and with none says
   *  so (`PersonReadRules.unreadable`), never "no rules" in silence. */
  readRules?(): PersonReadRules | undefined;
}

/** The file name of the process holder beside the daemon (lane M's layout). */
export const PROCESS_HOLDER_FILE = "moss-process-holder";

/** Paths already said to have no holder (one log line each, not one per session). */
const missingHolderLogged = new Set<string>();

/** The process holder the session's commands run under: the one named, else the one beside the daemon (macOS). On
 *  macOS without one it says so once (what a command leaves is then stood for by its process group: a setsid'd one is
 *  out of the pause's reach). */
export function processHolderFor(deps: Pick<EmbeddedSessionDeps, "processHolder">, log: (line: string) => void = (l) => console.error(l)): string | undefined {
  if (process.platform !== "darwin") return undefined;
  const path = deps.processHolder ?? join(dirname(process.execPath), PROCESS_HOLDER_FILE);
  if (existsSync(path)) return path;
  if (!missingHolderLogged.has(path)) {
    missingHolderLogged.add(path);
    log(`moss: no process holder at ${path}: what a command leaves running is stood for by its process group, so one that starts a session of its own is out of the pause's reach`);
  }
  return undefined;
}

/** The environment variables a session's runtime inherits from the daemon; nothing else does. `MOSS_TMPDIR`: where the runtime keeps the session's temp
 *  folder. The engine names that folder too (`runtimeSessionTemp`: its sandbox root, and what goes when the session is deleted), so both read the same. */
export const EMBEDDED_ENV_ALLOW = ["PATH", "HOME", "TMPDIR", "LANG", "MOSS_TMPDIR"] as const;

/** The runtime's own second pair for messaging (`mcp__moss__send_message`, `mcp__moss__list_agents`) is not offered: a session has MOSS's `SendMessage` and
 *  `ListAgents`, held to MOSS's rule about who may be written to. The runtime takes each pair for one tool under two names, and a denial of one hides both
 *  (agent SDK `toolsearch/aliases.ts`), so the plain names are first said to stand for something else: a name no tool has (a name that stands for itself
 *  would count as a double and not be loaded). The runtime then judges a call under the name a hook asks for, which is the plain one. */
const MESSAGING = ["SendMessage", "ListAgents"] as const;
function messagingToolsOnce(brand: { mcpServerName: string }): Pick<Options, "toolAliases" | "disallowedTools" | "hooks"> {
  return {
    toolAliases: Object.fromEntries(MESSAGING.map((name) => [name, `${name}-of-moss`])),
    disallowedTools: ["send_message", "list_agents"].map((name) => `mcp__${brand.mcpServerName}__${name}`),
    hooks: { PreToolUse: [goneToolsHook(GONE_TWINS), { matcher: MESSAGING.join("|"), hooks: [async () => ({})] }] },
  };
}

/** The options every in-process session starts from: brand, model, folder, environment and spawn hook. The caller
 *  adds its prompt, tools, servers, permissions and transcript (`resume` or `sessionId`). */
export function embeddedSessionOptions(deps: Pick<EmbeddedSessionDeps, "home" | "profile" | "spawn" | "env" | "processHolder" | "readRules">, s: { model: string; effort?: string; cwd: string }): Options {
  const env: Record<string, string> = {};
  for (const key of EMBEDDED_ENV_ALLOW) {
    const v = process.env[key];
    if (typeof v === "string" && v !== "") env[key] = v;
  }
  Object.assign(env, deps.env);
  // Pinned last, so nothing a caller passes moves the home or the profile. The runtime's home is the session store's
  // (`storeHomeFor`: `<home>/sdk` in Migration C's layout), never the MOSS home itself: the runtime writes its
  // transcripts (`projects/`), backups and the rest under its home, which is where the core reads them back
  // (`mossSessions`, a resume) and where Migration C put them. A runtime on the MOSS home wrote the old layout,
  // which the next boot refused (or migrated again) and the core never found to resume.
  env.MOSS_HOME = storeHomeFor(deps.home);
  env.MOSS_PROFILE = deps.profile ?? "";
  // The runtime reads `<PREFIX>PROCESS_HOLDER` at each command (F8); set here, after the caller's, so only the seam names it.
  const holder = processHolderFor(deps);
  if (holder !== undefined) env.MOSS_PROCESS_HOLDER = holder;
  else delete env.MOSS_PROCESS_HOLDER;
  const testProvider = testProviderNameFor(s.model);
  if (testProvider !== undefined) env.WINTER_TEST_PROVIDER = testProvider;
  const managed = deps.readRules?.()?.managedSettings;
  const brand = buildCoreBrand(undefined, deps.home);
  return {
    brand,
    ...messagingToolsOnce(brand),
    model: s.model,
    ...(s.effort === undefined ? {} : { effort: s.effort as Options["effort"] }),
    cwd: s.cwd,
    env,
    spawnClaudeCodeProcess: deps.spawn,
    settingSources: [],
    // The person's own read rules (the runtime's managed tier): see `EmbeddedSessionDeps.readRules`.
    ...(managed === undefined ? {} : { managedSettings: managed }),
  };
}

/** The keys a provider fill may set: the model's own (which model, where it's served and how it's signed in), nothing
 *  that changes what the session may do. */
export const PROVIDER_FILL_KEYS = [
  "model", "fallbackModel", "provider", "modelProviders", "onCredentialResolve",
  "contextWindowTokens", "maxOutputTokens", "thinking", "maxThinkingTokens", "providerStallTimeoutMs",
] as const satisfies readonly (keyof Options)[];

type FillKey = (typeof PROVIDER_FILL_KEYS)[number];

/** What a provider fill is handed: the model's keys (`PROVIDER_FILL_KEYS`) to set, and the session's folder and
 *  environment to read (frozen). */
export type ProviderFillView = Pick<Options, FillKey> & { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> };

/** The daemon's provider fill, after the caller's options are complete; a `winter-test/*` model skips it. The fill never
 *  sees the rest of the options: it gets a view with the model's keys (`PROVIDER_FILL_KEYS`) and a frozen copy of the
 *  folder and environment, and only those keys come back. A fill that sets anything else on the view (the hooks, the
 *  approval check, the permission mode, the sandbox, tools, MCP servers, plugins, folders, host messaging), or changes
 *  the environment, is refused, and the session doesn't start. */
export async function fillProvider(deps: Pick<EmbeddedSessionDeps, "provider">, options: Options): Promise<void> {
  const model = options.model;
  if (model === undefined || testProviderNameFor(model) !== undefined || deps.provider === undefined) return;
  const view: Record<string, unknown> = {};
  for (const k of PROVIDER_FILL_KEYS) if (options[k] !== undefined) view[k] = options[k];
  const env = Object.freeze({ ...(options.env ?? {}) });
  if (options.cwd !== undefined) view.cwd = options.cwd;
  view.env = env;
  await deps.provider(model, view as Options);
  const allowed = new Set<string>(PROVIDER_FILL_KEYS);
  const refused = Object.keys(view).filter((k) => !allowed.has(k) && !(k === "cwd" && view.cwd === options.cwd) && !(k === "env" && view.env === env));
  if (refused.length > 0) throw new Error(`the provider fill for ${model} tried to set ${refused.join(", ")}; it may only set the model's own keys (${PROVIDER_FILL_KEYS.join(", ")})`);
  const o = options as Record<string, unknown>;
  for (const k of PROVIDER_FILL_KEYS) {
    if (view[k] === undefined) delete o[k];
    else o[k] = view[k];
  }
}
