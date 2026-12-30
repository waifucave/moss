import { homedir, tmpdir } from "node:os";
import { readdirSync, realpathSync } from "node:fs";
import { sessionScratchDir } from "../bots/paths";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pluginLoadFoldersOf } from "./plugin-load-folders";
import { scriptWorkerAvailable } from "./script-worker";
import { agentConfigPaths, pluginLoadDenies } from "../contracts/fence";
import { autoRunEntriesNow, runLaterExtras } from "../fence/run-later";
import { passOnSlow } from "../platform/git-ask";
import { linksOnTheWay } from "../fence/canonical";
import { linkHoldGlob } from "../fence/sandbox-settings";
import { makeAllowedHomeFolders } from "../fence/home-record";
import { underTest } from "../auth/test-isolation";
import type {
  AgentDefinition, CanUseTool, CredentialRef, EffortLevel, McpServerConfig, Options, PermissionMode, ProviderConnectionConfig,
  SandboxSettingsConfig, SdkPluginConfig, SpawnClaudeCodeProcess, WebFetchConfig, WebToolsConfig,
} from "@waifucave/clover-agent-sdk";
import {
  disableCronEnvName, envName, pluginCacheDirEnvName, providerManagedByHostEnvName, storeHomeEnvName,
} from "@waifucave/clover-agent-sdk";
import { escapeRulePath, escapeSandboxGlobPath, PROTECTED_ITEM_DIRS, RESUME_STAGING_PREFIX, type CredentialPresence } from "./host";
import { EXA_API_KEY_SECRET } from "../agent/exa-key";
import { approvedProjectRulesDir, homeCacheDir, sdkHomeFor, storeHomeFor, storeProjectsDir, trustRecordFile } from "../agent/paths";
import { repoRootFor, sanitizeProjectKey } from "../agent/memory-dir";
import { keptProjectKeys } from "./project-keys";
import { projectWalk } from "./project-walk";
import { CONFIG_COPY_FILES, configCopyDenies, homeDenyRead, homeLinuxWriteDenies, homeNamedDenials, homeWriteExcept, ownHomeConfigDenies, strictlyInside, type HomeReadSandbox } from "./turn-loop/home-deny";
import { linuxAllowBindModeHere } from "@waifucave/clover-agent-runtime/sandbox";
import { projectScopeRootFor, projectScopeTrusted } from "./run-home-input";
import { parseRule } from "../agent/permission-rules";
import { keychainService } from "../profile";
import { CORE_BRAND } from "./brand";
import type { SessionApprovalPolicy } from "../agent/gate";
import type { Settings } from "../settings";
import type { Mode as SessionMode } from "../agent/tools/registry";
import { CONTROL_PLANE_FILENAMES } from "./control-plane";
import { hostStorageReadPatterns, hostStorageWriteRoots, type HostStorageFenceOptions } from "./host-storage-fence";
import { providerFor, testProviderNameFor } from "./provider-selection";
import { installedModelPlugins } from "./model-plugins";
import { tenantRoute } from "./model-plugins/tenant";
import { isLocalServerProvider } from "./model-plugins/local-servers";
import { activeCatalog } from "./model-plugins/catalog-source";
import { runtimeModelId, splitTag, MOSS_TEST_PREFIX, type ModelTag } from "./model-tag";
import { MOSS_ADVERTISED_TOOLS_0_0_4, MOSS_OWN_TOOL_NAMES } from "./tool-names";
import type { CapabilityServerKey } from "../capabilities/names";
import { PROJECT_DIR_NAMES } from "../old-names";
import { coworkOfferedTools, coworkProfileWithheldTools, type CoworkGuestProfile, type CoworkGuestProfileTool, type CoworkToolInputs } from "../cowork/session-profile";

/**
 * **The six MOSS policies → MOSS's `PermissionMode`** (P8b-7, AMENDED by the whole-branch
 * review's F1).
 *
 * Two mappings are not renames. `ask → "default"` (surface map §5.2), and **`auto → "default"`**:
 * MOSS's `auto` means "the HOST gate decides everything without a card" (`gate.evaluate`'s own
 * `auto` column — allow MUTATING, deny nothing a card would have asked about), and MOSS's `auto`
 * mode means something else entirely — its MODEL-BACKED classifier runs ahead of `canUseTool`, a
 * model call per tool use MOSS never configured, and with an ineligible model or a test double it
 * FAILS CLOSED ("Blocked by classifier") before the gate is ever asked. Dispatch is created with
 * `approvalPolicy: "auto"`, so `auto → auto` put the shipped default behind that classifier. Under
 * `"default"` every call reaches `canUseTool`, where the gate's `auto` verdict is the live policy —
 * which is what `auto` has always meant on the engine. The mode-matrix test pins both.
 *
 * **The seventh value.** `gate.ts`'s `SessionApprovalPolicy` has a seventh member, `"chat"`, and
 * `ipc/server.ts:1096` persists it on EVERY chat session — so it reaches this function in
 * production even though the wire `ApprovalPolicy` enum is six-valued and the Interfaces block says
 * `ApprovalPolicy`. It maps to `"default"`, deliberately, and NOT to `dontAsk`: under `dontAsk`
 * MOSS's own `AskUserQuestion` descriptor says the tool is DENIED (surface map §5.6), which would
 * silently kill chat's only question surface. `"default"` routes every call through `canUseTool`,
 * where `gate.evaluate`'s own `"chat"` branch — allow READ_ONLY/NETWORK, deny everything else,
 * never ask — is the live policy. Chat's card-free guarantee therefore comes from the bridge, which
 * is where it already lives, rather than from a permission mode that would also take the questions
 * away. **Flagged for a controller ruling in the task report.**
 */
/**
 * **May a child spawned for `policy` ever be in `bypassPermissions`?** The ONE rule behind both of the
 * MOSS leg's spawn-time bypass facts (`buildMossOptions`): `allowDangerouslySkipPermissions` is set
 * iff this is true, and `permissions.disableBypassPermissionsMode` (the clamp against an agent
 * DEFINITION minting its own bypass) is set iff it is false.
 *
 * Both are fixed when the child is SPAWNED, and the runtime refuses a live `setPermissionMode(
 * "bypassPermissions")` on a clamped child. So a live policy change whose two ends disagree here
 * cannot be told to the running child — it needs a new one. `session.setPolicy` (`ipc/server.ts`)
 * reads this same function to decide that, so the rule that sets the clamp and the rule that decides
 * a replacement can never drift apart.
 */
export function bypassAllowedAtSpawn(policy: SessionApprovalPolicy): boolean {
  return policy === "bypass";
}

export function permissionModeFor(policy: SessionApprovalPolicy): PermissionMode {
  switch (policy) {
    case "plan": return "plan";
    case "dont-ask": return "dontAsk";
    case "ask": return "default";
    case "accept-edits": return "acceptEdits";
    case "auto": return "default";   // the gate decides, never MOSS's classifier (review F1)
    case "bypass": return "bypassPermissions";
    case "chat": return "default";
  }
}

/** Every capability tool the daemon owns, the modes it is exposed to (P8b-27 ruling 8), and — since the
 *  2026-10-01 tool-surface ruling — the PLAIN name the child advertises it under when it has one. Keyed
 *  by the canonical `mcp__moss__<serverKey>__<tool>` names Task 7's `capabilityToolName` mints (the
 *  spelling old rules and transcripts carry; the runtime still honours it as an equivalent identity).
 *
 *  **This table, not `MOSS_CAPABILITY_TOOLS`, is what `disallowedTools` is built from** — this module
 *  keeps no import edge into `capabilities/`, and the integration parity test diffs the two so a
 *  capability that exists in one and not the other is a loud failure rather than a silently unexposed
 *  tool.
 *
 *  `Computer` is code+dispatch; office and LSP are code-only; the `sessions` pair is dispatch-only
 *  (ManageSession was removed 2026-10-02). The Browser tool was the only all-three entry until it left
 *  with the Browser tool plugin (2026-12-22): OpenSky's js tool is the browser door now, as a plugin tool. */
export const CAPABILITY_TOOL_MODES: Readonly<Record<string, { modes: readonly SessionMode[]; plainName?: string }>> = {
  "mcp__moss__sessions__session_spawn": { modes: ["dispatch"], plainName: "SpawnSession" },
  "mcp__moss__sessions__list_sessions": { modes: ["dispatch"], plainName: "ListSessions" },
  "mcp__moss__computer__computer": { modes: ["code", "dispatch"], plainName: "Computer" },
  // ComputerV2 (2026-10-08): code + dispatch, never chat (R14) — built instead of `Computer`.
  "mcp__moss__computer_v2__script": { modes: ["code", "dispatch"], plainName: "ComputerV2" },
  "mcp__moss__office__docs": { modes: ["code"] },
  "mcp__moss__office__sheets": { modes: ["code"] },
  "mcp__moss__office__slides": { modes: ["code"] },
  // `mcp__moss__research__Search` was here until 2026-10-01: `Search` (Exa ANSWER mode) is the agent
  // SDK's built-in now, named in chat's and dispatch's `Options.tools` when an Exa key is stored (`toolsFor`).
  // `mcp__moss__research__ReadPage` and the `mcp__moss__web__*` pair left with the 2026-09-18
  // web-tools ruling (the child's own `WebFetch`/`WebSearch` carry the key and the floor through
  // `Options.web`).
  // Fix wave (review F7): the `lsp` capability server — code-only, as the registry door was.
  "mcp__moss__lsp__lsp": { modes: ["code"] },
};

/**
 * **CHAT's allowed built-ins** (the 2026-10-01 ruling: allowed lists replace restricted lists) — chat's
 * `Options.tools`, less its search tool, which `toolsFor` adds by whether an Exa key is stored.
 *
 * Chat is "conversation-with-a-memory": no filesystem, no shell, no repo (the shipped Chat Slice A
 * design): `AskUserQuestion`, `WebFetch` (the only way chat reads a page — the SDK's own, with the
 * daemon's domain floor and a `privateAddressPolicy` of `deny`), `ToolSearch` (deferral needs it: every MCP tool starts deferred) and `advisor`. **NOT the messaging trio** — `SendMessage`,
 * `ListAgents`, `ReadNotifications` (user ruling 2026-10-02: whoever has SendMessage can message and resume
 * sessions, and chat must not have it). Being outside this list they land in chat's fail-closed
 * `disallowedTools` too (`KNOWN_RUNTIME_BUILTINS`), and the standing server's alias twins with them.
 * No capability tool is named here: MCP tools are never filtered by `tools`, and the capability
 * servers decide exposure by mode themselves (the Browser tool's server left with the tool).
 */
export const CHAT_BUILTIN_TOOLS: readonly string[] = ["AskUserQuestion", "ToolSearch", "WebFetch", "advisor"];

/**
 * **DISPATCH's allowed built-ins** — EXACTLY the ruling's list (2026-10-01), less its search tool, which
 * `toolsFor` adds: `Bash`, `Read`, `WebFetch`, `SendMessage`, `TaskStop`, the three cron tools,
 * `AskUserQuestion`, `PushNotification`, `ScheduleWakeup`, plus `ToolSearch` so the deferred tools load.
 * (`TaskStop` also stops a code SESSION by its `s_…` id since agent SDK 0.0.39 — `host_session_stop`;
 * the host predicate reserves future Cowork participation, but Cowork is not available today.)
 * `SpawnSession`/`ListSessions`/`Computer` are the daemon's capability tools (ManageSession was
 * removed from dispatch 2026-10-02)
 * (MCP, never filtered by `tools`); a user/plugin MCP server's tools arrive the same way, deferred.
 *
 * Deliberately NOT here, because the ruling's list is exact: `Agent`, `Edit`/`Write`/`Glob`/`Grep`, the
 * plan/worktree/task-graph/notebook/workflow/skill tools, `Monitor`, `TaskOutput`, `ReportFindings`, the
 * MCP-resource bookkeeping tools, and MOSS's own `ListAgents`/`ReadNotifications`/`advisor` (only
 * `SendMessage` of the four is listed). No office tool reaches dispatch at all.
 */
export const DISPATCH_BUILTIN_TOOLS: readonly string[] = [
  "AskUserQuestion", "Bash", "CronCreate", "CronDelete", "CronList", "PushNotification", "Read", "ScheduleWakeup",
  "SendMessage", "TaskStop", "ToolSearch", "WebFetch",
];

/**
 * **`Options.tools` for a mode** — the built-in set as an ALLOWED list (claude's own `tools` option).
 * `undefined` for code, which keeps its full built-in set.
 *
 * The search tool is the one runtime-state member: `Search` (Exa ANSWER mode — the agent SDK's opt-in
 * built-in, which needs a key: `/answer` has no anonymous tier) when an Exa key is stored, else
 * `WebSearch`, whose backend has an anonymous tier. Exactly one of the two, never both and never neither.
 * ABSENT reads as "a key is stored", as it does at every door that reads this fact.
 */
export function toolsFor(mode: SessionMode, exposure: ToolExposure): string[] | undefined {
  if (mode === "code") return undefined;
  const search = (exposure.exaKeyPresent ?? true) ? SEARCH_BUILTIN : "WebSearch";
  return [...new Set([...(mode === "chat" ? CHAT_BUILTIN_TOOLS : DISPATCH_BUILTIN_TOOLS), search])].sort();
}

/** The agent SDK's own `Search` built-in (Exa ANSWER mode), by name — opt-in, so only a `tools` list that
 *  names it carries it. */
export const SEARCH_BUILTIN = "Search";

/** `Options.legacyToolNames`: the daemon's own tools that became runtime built-ins, old name → new. Until
 *  2026-10-01 `Search` was the `research` capability server's `mcp__moss__research__Search`. */
export const LEGACY_TOOL_NAMES: Readonly<Record<string, string>> = { mcp__moss__research__Search: SEARCH_BUILTIN };

/**
 * **The built-ins that start DEFERRED** (`Options.deferTools`; the 2026-10-01 ruling): `CronList`, in
 * every mode that has it. Every MCP tool already starts deferred by itself (the capability tools the
 * ruling keeps up front carry `alwaysLoad`), so this names built-ins only.
 */
export function deferToolsFor(mode: SessionMode): string[] {
  return mode === "chat" ? [] : ["CronList"];
}

/**
 * **The two web built-ins the MOSS runtime ships**: `WebFetch`/`WebSearch` (agent SDK 0.0.17), on by
 * default in every session's `init.tools`. So the blanket per-mode disallow P8b-33 imposed (they had
 * no Exa key and no dangerous-domain floor, both of which were daemon state a built-in could not
 * reach) is retired: `Options.web` now carries the key as an `authRef` the child resolves itself and
 * the floor as `blockedDomains`.
 *
 * **The rule is per MODE** (user ruling, 2026-09-18; carried by `toolsFor` since 2026-10-01):
 *
 *   code           both tools.
 *   chat,          `WebFetch`, plus `WebSearch` ONLY when no Exa key is stored — with a key, the
 *   dispatch       SDK's `Search` built-in (Exa answer mode) is the search surface instead, and
 *                  exposing two searches to one model is a choice nobody asked it to make.
 *
 * (Until WS-23 the rule was also per LEG: the retired official `claude` leg kept claude's native pair
 * in every mode.)
 */
export const SDK_WEB_BUILTINS: readonly string[] = ["WebFetch", "WebSearch"];

/**
 * The runtime state a tool list depends on beyond the mode. WS-23: it used to carry a REQUIRED `leg`
 * as well — the retired official leg's web surface was claude's, decided by a different owner — and
 * with one runtime left there is nothing for a caller to forget.
 */
export interface ToolExposure {
  /**
   * Is an Exa API key stored? Decides chat/dispatch's search surface (see `SDK_WEB_BUILTINS`).
   *
   * ABSENT READS AS `true` — the NARROWER surface (no `WebSearch` in chat/dispatch). A caller that
   * cannot answer the question must not thereby widen a mode's tool set; `session-driver.ts` probes
   * it live at every incarnation, so the real sessions always answer it.
   */
  exaKeyPresent?: boolean;
}

/**
 * The bare allow rules the two web built-ins need in code and dispatch (which respects its policy like code
 * since the user ruling of 2026-10-17), and never in chat, whose policy is fixed.
 *
 * WHY THEY ARE NEEDED (measured in the pinned SDK's `permissions/evaluator.ts`): neither tool is in
 * `isBuiltInReadOnly` or `TASK_MODE_CLASS_SILENT_ALLOW`, so the mode stage answers `unresolved` for
 * them — and under `dontAsk` the post-allow-stage fallback DENIES an unresolved call outright and
 * `canUseTool` is never called (§6.3, "every would-prompt outcome becomes a denial"). MOSS's
 * `dont-ask` policy maps to that mode, and MOSS's own gate has always answered `allow` for the web
 * class under EVERY policy (`agent/gate.ts`'s `NETWORK`, "web tools free at this gate"). Without
 * these rules a `dont-ask` code session would silently lose both tools — a behaviour change the
 * ruling did not ask for, invisible except as a refusal in the transcript.
 *
 * THEY CANNOT WIDEN ANYTHING. Both runtimes evaluate deny rules (stage 2) and ask rules (stage 3)
 * BEFORE allow rules (stage 5), so a PreToolUse hook's deny (lane B3's floor) and every deny rule
 * still win. The private-address ask is deliberately ahead of stage 5 too — the SDK's own evaluator
 * says so in as many words ("neither a permissive mode nor a broad allow (`WebFetch`, …)") — so a
 * loopback or private target still prompts in code mode under this rule. And a BARE name is not an
 * exact-host `WebFetch(domain:<host>)` rule, so it grants none of the standing DNS-rebinding consent
 * that naming a host does.
 */
export const WEB_BUILTIN_ALLOW_RULES: readonly string[] = [...SDK_WEB_BUILTINS];

/**
 * Anchor a rule specifier to the FILESYSTEM ROOT — see `controlPlaneDenyRules`.
 *
 * The grammar has three anchors and only one of them binds the way this fence needs (measured; see
 * `controlPlaneDenyRules`' own comment): a **single leading `/`** is "relative to the rule's own
 * settings-file directory" and is INERT for an SDK-seeded rule; a **bare** pattern anchors to cwd;
 * **`//`** is the filesystem root.
 *
 * So an already-absolute path gets ONE more slash (`/h/x` → `//h/x`) and a bare pattern gets two
 * (`**{}/.moss/x` → `//**{}/.moss/x`). Doing this by concatenating a single constant is exactly
 * the bug this helper exists to prevent — it produced `/**{}/…`, the inert form, and the resulting
 * rules denied nothing.
 */
export function fsRootAnchored(pathOrPattern: string): string {
  return pathOrPattern.startsWith("/") ? `/${pathOrPattern}` : `//${pathOrPattern}`;
}



export interface MossOptionsInput {
  mode: SessionMode;
  /** Seven-valued in practice — chat sessions persist the internal `"chat"` policy. */
  policy: SessionApprovalPolicy;
  /** `SessionMeta.origin` (`"dispatch-child"` for a code session Dispatch spawned). Its private-address
   *  `WebFetch` is `"ask"` like any code session's since the user ruling of 2026-10-17 — the card is
   *  relayed to its coordinator and bounded, like the child's other cards. */
  origin?: string;
  /** The pre-allocated BACKEND uuid from 8a's creation transaction (surface map §6.1) — not
   *  MOSS's own `s_<hex>` session id. */
  sessionId: string;
  /** MOSS_HOME for this daemon. The child resolves its own home from the brand's env, so this is
   *  what keeps a test session's transcript out of `~/.moss`. */
  home: string;
  profile?: string;
  cwd: string;
  /** R.3 I-4: the session's OTHER working directories (every `dirs` row but the primary) — each gets the
   *  sandbox's any-depth `.moss/<kind>` fence (`childSandboxConfigFor`), as the cwd does. */
  extraDirs?: readonly string[];
  /** The session's `$OUTDIR` (`<home>/outputs/<sessionId>`, already created). Sent as
   *  `Options.outputsDir`, which the agent SDK makes writable for the Bash sandbox and carves out of
   *  its protected moss-home floor; absent ⇒ no outputs directory is named. */
  outputsDir?: string;
  /** WS-20: always a provider-qualified tag (or a `winter-test/<name>` double). */
  model?: ModelTag;
  /** WS-20: NOT consumed by this file any more — `providerFor` names a provider's credential
   *  LOCATOR unconditionally (a tag always resolves to exactly its provider), never gated on
   *  presence. Presence-based refusal is `session-driver.ts`'s `beforeTurn`'s own job. Kept on the
   *  interface for callers that still pass it. */
  credentials: CredentialPresence;
  effort?: EffortLevel;
  systemPrompt?: string;
  outputStyle?: string;
  spawn: { pathToClaudeCodeExecutable: string; spawnClaudeCodeProcess?: SpawnClaudeCodeProcess };
  canUseTool: CanUseTool;
  abort: AbortController;
  /** Task 7's `MOSS_CAPABILITY_TOOLS`, or `CAPABILITY_TOOL_MODES` until it lands. */
  capabilityTools?: Readonly<Record<string, { modes: readonly SessionMode[] }>>;
  /**
   * Every server name the daemon's capability servers own or have owned (`capabilities/names.ts`'s
   * `reservedMcpServerNames()`, `computer` included when computer use is off, the retired `research`/`web`
   * too) — `Options.reservedMcpServerNames`: the runtime refuses any other server under one of them, from
   * every origin (a settings scope, a plugin's `.mcp.json`, an agent definition's inline server).
   */
  reservedMcpServerNames?: readonly string[];
  /**
   * P8b-36 (Task 16): THIS session's daemon-owned capability servers, already keyed by server name
   * (`buildSessionCapabilities(session)` — `capabilities/index.ts`'s `CapabilityServerRecord`).
   * SPREAD into `Options.mcpServers` verbatim: the child derives each tool's wire name
   * (`mcp__moss__<key>__<tool>`) from the RECORD KEY, so the record is not re-keyed here. Any other
   * server merged into the same record goes through `assertNoCapabilityCollision` first — the
   * driver's job, not this builder's. Absent ⇒ no `mcpServers` at all (the matrix test pins that).
   */
  capabilities?: Readonly<Record<string, McpServerConfig>>;
  /**
   * P8b-30 / Task 9 concern 6 (Task 16 obligation): the BYO endpoint for an `openai-compatible`
   * provider. Threaded into `Options.provider.connection` so a session pointed at a non-OpenAI
   * compatible endpoint is not silently routed to the catalog's `api.openai.com`. `endpointOrigin`
   * is always `"user"` here — a host-entered endpoint, the conservative reading the SDK documents.
   * Ignored when no provider is selected (a `winter-test/*` model, or a model MOSS cannot name).
   */
  connection?: ProviderConnectionConfig;
  /**
   * P8b-24 / surface map §6.2: resume the backend transcript named by `sessionId` instead of
   * starting a new one. When set, `Options.resume` carries the uuid and `Options.sessionId` is
   * OMITTED — the id comes from the transcript. The driver sets it only when that transcript
   * exists (measured: a resume of a transcript that was never written hangs and dies before init).
   */
  resume?: boolean;
  /** Extra child env, merged LAST. Never a channel for secrets. */
  env?: Record<string, string>;
  /** The environment PATH/HOME/TMPDIR are read from. Defaults to `process.env`; a test pins it. */
  baseEnv?: Record<string, string | undefined>;
  /**
   * P8c-7 (measured = YES, `test/runtime-sdk/hooks-measure.e2e.test.ts`): `hooks.ts`'s
   * `sessionHooksFor(...).moss` — plugin manifest hooks, the bash safety reviewer,
   * diagnostics-after-edit, and the `fileDiff` producer, wired verbatim onto `Options.hooks`.
   * Absent ⇒ no hooks at all (byte-identical to every pre-8c-Lane-3 session) — the driver decides
   * whether to build one; this builder never constructs `SessionHooksDeps` itself.
   */
  hooks?: Options["hooks"];
  /** The shell the runtime's command hooks run in (`hook-shell.ts`: Windows, from runtime 0.0.105). */
  hookShellPath?: string;
  /** The git the runtime runs for its own questions (`platform/git-program.ts`); left out, the PATH's. */
  gitProgram?: string;
  /**
   * P8d-8 (D30): the MOSS leg's own advisor target model, ALREADY RESOLVED by the caller
   * (`session-driver.ts`'s `optionsFor`, from `mossOptionsFromSettings(settings()).advisorModel ??
   * d30DefaultModel(model)` — a LIVE read at every incarnation, never a boot snapshot). Set verbatim
   * onto `Options.advisor.model`, which the SDK's own doc says "wins over its own settings.advisor.model"
   * — so this is MOSS's deterministic 8d workaround for the M5 gap (`advisor-reviewer.ts`'s own
   * header), never conditional on whether `runtimes.advisorModel` itself is set. Absent only when the
   * session has no model at all yet (`d30DefaultModel` falls through to the caller's `model`, itself
   * possibly `undefined`) — in which case no `advisor` key is set and the child's own default applies.
   */
  /** WS-20: always a provider-qualified tag. */
  advisorModel?: ModelTag;
  /** WS-20: the "anthropic" vs "console" arm is the tag's own prefix (`providerFor`,
   *  provider-selection.ts), not a settings-driven decision `credentialRefFor` used to make — this
   *  field is NOT consumed for that anymore. (WS-21: `permissions.deny` moved to `sdk/settings.json`,
   *  so the deny rules now arrive as `userDeny` below, never off this object.) Still just an input the
   *  caller passes in — `buildMossOptions` never reads a file itself. */
  settings?: Settings | null;
  /**
   * WS-21 (spec §6.1, L3.4): the router APPLIES a run home to this incarnation (`options.runtime.runHome`,
   * set by `session-driver.ts` when the linked router builds them). Then the child reads its inputs from
   * the per-run folder, and this builder stops building them: no `agents`, no `plugins`/`skills`, no saved
   * allow rules (`userAllow`/`persistedAllow` — MOSS's FIXED allow rules stay), no `MOSS_HOME` (the
   * router sets it to the run folder) and `settingSources: ["user"]` (the one value the router accepts
   * beside a run home, and never the SDK's absent-means-every-tier default). Deny rules, the sandbox, the
   * capability servers and the hooks are the daemon's floor and stay. Absent/false: exactly as before.
   */
  runHomeApplied?: boolean;
  /** WS-21: the user's `sdk/settings.json` `permissions.deny` (`sdkDenyRules`), claude grammar,
   *  verbatim — read live by the caller and layered onto the fixed control-plane fence
   *  (`permissionDenyRulesFor`). Absent ⇒ none. */
  userDeny?: readonly string[];
  /** WS-21: the user's `sdk/settings.json` `permissions.allow` (`sdkAllowRules`) — ALREADY claude
   *  grammar, so forwarded verbatim (never through `sdkAllowRulesFor`, which would re-translate a
   *  claude `Edit` into `Edit` + `Write`, wider than what was saved). Code mode only, like
   *  `persistedAllow`. Absent ⇒ none. */
  userAllow?: readonly string[];
  /**
   * Daemon settings surface (2026-09-17 plan, item 3): `<home>/agents/*.md`, ALREADY PARSED by the
   * caller (`session-driver.ts`'s `optionsFor`, `loadUserAgentDefinitions(home).definitions`) —
   * this builder stays pure/no-I/O (the doc comment on `buildMossOptions` below, and the 3×6
   * matrix test that relies on it), so it never reads the directory itself. Absent or empty ⇒ no
   * `agents` key at all, byte-identical to a pre-item-3 session. Read fresh at EVERY incarnation by
   * the caller (never cached here or there), so a new/edited/removed file reaches the session's
   * next incarnation with no daemon restart.
   */
  agents?: Readonly<Record<string, AgentDefinition>>;
  /**
   * 2026-09-18 (agent SDK 0.0.17): is an Exa API key stored?
   *
   * TWO consumers, and they pull in opposite directions, which is why it is one input and not two:
   * `disallowedToolsFor` withholds `WebSearch` from chat/dispatch when a key exists (the daemon's
   * `Search` covers it), and `Options.web.search.authRef` NAMES that key for the child when it does.
   *
   * A PURE boolean, probed by the caller (`session-driver.ts`'s `optionsFor`, live at every
   * incarnation beside the provider credential probe) — this builder never reads a secret store, and
   * the VALUE never reaches it: the daemon names the credential and the child resolves it.
   *
   * Absent reads as "a key is stored" — the narrower tool surface; see `ToolExposure`.
   */
  exaKeyPresent?: boolean;
  /**
   * The dangerous-domain FLOOR, as hostnames, for `Options.web.blockedDomains` (0.0.17).
   *
   * `SHIPPED_DANGEROUS_DOMAINS ∪ settings.permissions.dangerousDomains.added` for THIS session's
   * project, already resolved by the caller (the daemon's own `dangerousDomainsAdded(cwd)` getter,
   * which is project-settings aware) — this builder stays pure and reads no settings tree itself.
   *
   * The two match rules agree: MOSS's own `dangerousDomainMatch` is "equal, or a `.`-anchored
   * suffix", and the SDK documents `blockedDomains` as suffix matching on a label boundary with a
   * leading `*.`/`.` ignored. So the list travels verbatim, with no translation.
   */
  dangerousDomains?: readonly string[];
  /**
   * `pins.research` — `WebFetch`'s PAGE-DIGEST model (user ruling 2026-09-18), already resolved by
   * the caller through `pinsFor(settings)`.
   *
   * Passed as the QUALIFIED tag (not the bare id the session's own `Options.model` carries): the SDK
   * resolves it through the same selection path as a session model, and a qualified key is the one
   * form that names its provider unambiguously. `Options.web.fetch.authRef` is set alongside it from
   * that provider's own Keychain locator — always, even for the session's own provider, for the same
   * reason `Options.advisor.authRef` is set explicitly: the child's own fallback would resolve
   * `<providerId>:default` under the BRAND's Keychain service, which is the DIST service even for a
   * dev-profile daemon.
   *
   * ABSENT means "the session's own model", the SDK's documented default — which is also what the
   * caller passes when the pin resolves to the session's own tag, or to a provider with no stored
   * credential (a stated-but-unresolvable digest model is a typed refusal on every `WebFetch` call,
   * and a tool that cannot work is worse than one that costs a little more).
   */
  digestModel?: ModelTag;
  /**
   * B1 (2026-09-22): the skills THIS session's child may load — `SkillStore.childSkillSurface`'s
   * answer, computed by the caller (`session-driver.ts`'s `optionsFor`, live at every incarnation, code
   * mode only) because building it touches the filesystem and this builder stays pure.
   *
   * `plugins` are skills-only local-plugin views (see `childSkillSurface` for why never a plugin's own
   * directory); `skills` is the invocable subset (the daemon's plugin-tier names minus `Skill(<name>)`
   * deny rules). BOTH ARE OMITTED FROM `Options` WHEN `plugins` IS EMPTY — byte-identical to every
   * session before this field existed, and a filter over an empty index would only add a warning.
   * With plugins present, `skills` is always stated, `[]` included (the SDK reads `[]` as "none").
   */
  plugins?: readonly SdkPluginConfig[];
  skills?: readonly string[];
  /**
   * The user's SAVED allow rules for this session's PROJECT, in MOSS's own grammar —
   * `persistedAllowRulesFor`'s answer, read live by the caller (`session-driver.ts`'s `optionsFor`).
   * (WS-21: the user-scope "everywhere" rules are `userAllow`, already in claude's grammar.)
   * Translated here by `sdkAllowRulesFor` and appended to `permissions.allow` AFTER MOSS's fixed
   * rules, in CODE mode only (see the allow assembly in `buildMossOptions`). Absent or empty ⇒
   * byte-identical to a session before this field existed.
   */
  persistedAllow?: readonly string[];
}

/**
 * **The child's environment, BUILT rather than inherited.**
 *
 * `process.env` is never spread in. The child resolves its own home from the brand's env prefix
 * (`resolveMossHome` under `CORE_BRAND` reads `MOSS_HOME`), so a child that inherited the
 * daemon's ambient environment would write a real transcript under `~/.moss` the moment a test ran
 * on a machine with a real install — the exact thing CLAUDE.md's hard rule forbids. Passing
 * `MOSS_HOME` explicitly from `input.home` is what pins it to the temp home a test built.
 *
 * Only four ambient variables are forwarded, each for a concrete reason: `PATH` (the child spawns
 * tools), `HOME` (git and countless CLIs are broken without it), `TMPDIR`, and `LANG` for encoding.
 * Nothing else — no `ANTHROPIC_API_KEY`, no `OPENAI_API_KEY`, no proxy vars. Credentials reach the
 * child as a NAMED `CredentialRef` through `Options.provider`, never as environment material
 * (surface map §7.1: "an `ANTHROPIC_API_KEY` sitting in the environment does not become a
 * credential by existing" — and this is the host half of that promise).
 */
/**
 * The variables the ROUTER sets on the MOSS leg when it applies a run home (its `apply.ts`; the router
 * exports no list of them, so this is the host's side of that contract, spelled through the agent SDK's
 * own host-env names). Beside a run home each is REFUSED from the host's `Options.env`
 * (`router_owned_variable`), not overwritten — so the daemon must never state one then.
 */
export const MOSS_ROUTER_OWNED_ENV: readonly string[] = [
  envName(CORE_BRAND, "HOME"),
  storeHomeEnvName(CORE_BRAND),
  pluginCacheDirEnvName(CORE_BRAND),
  providerManagedByHostEnvName(CORE_BRAND),
  disableCronEnvName(CORE_BRAND),
];

/**
 * The options a run home DECIDES (router L2 fix round 1, M1; its `apply.ts`, not exported): beside a run
 * home, both legs refuse a caller's `plugins`, `skills`, `agents`, `outputStyle` or `brand`
 * (`run_home_option_refused`) — they come from the run folder's items and effective settings, or from
 * the router itself (the brand).
 */
export const RUN_HOME_DECIDED_OPTIONS = ["plugins", "skills", "agents", "outputStyle", "brand"] as const;

export function buildChildEnv(input: MossOptionsInput): Record<string, string> {
  const base = input.baseEnv ?? process.env;
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG"] as const) {
    const v = base[key];
    if (typeof v === "string" && v !== "") env[key] = v;
  }
  Object.assign(env, input.env);
  // **The pinned keys are applied LAST, so they always win** (review F11). They were merged first,
  // which let a caller-supplied `input.env.MOSS_HOME` silently override the one value CLAUDE.md's
  // hard rule depends on — a test session would then have written a real transcript under
  // `~/.moss`. `input.env` is for extras; the home and profile are not negotiable.
  //
  // WS-21: on a run-home incarnation the ROUTER pins the home — `MOSS_HOME = runHome.dir` (and the
  // store, plugin-cache, provider-managed and cron variables), laid over this env — so none may come
  // from here, a caller's `input.env` included (the env allowlist refuses them anyway).
  // Beside a run home the router REFUSES any of them in `Options.env` (`router_owned_variable`) rather
  // than overwriting it — so every one is removed, whatever a caller put there.
  if (input.runHomeApplied === true) for (const key of MOSS_ROUTER_OWNED_ENV) delete env[key];
  else env.MOSS_HOME = input.home;
  env.MOSS_PROFILE = input.profile ?? "";
  // The scripted in-process double (MOSS map §11.6): selection is BY NAME, because a spawned or
  // compiled child shares no module state with the test process. Set ONLY for a `winter-test/*`
  // model, so a real session can never accidentally carry it — and after `input.env` for the same
  // reason as the two above.
  const testProvider = testProviderNameFor(input.model);
  if (testProvider) env.WINTER_TEST_PROVIDER = testProvider;
  return env;
}

/**
 * **The control-plane paths no MOSS child may write** (P8b-27a), as `Options.permissions.deny`
 * rules in the SDK's `Tool(specifier)` grammar.
 *
 * **This is NARROWER than the ruling's literal `<home>/**`, deliberately, and the difference is a
 * shipped feature.** Two directories under MOSS_HOME are agent-writable BY DESIGN:
 *
 *  - the MEMDIR, `<home>/projects/<key>/memory/` (`agent/memory-dir.ts`) — CLAUDE.md's tool surface
 *    is "file-based memory (a MEMDIR of markdown files written with normal write/edit — no
 *    dedicated memory tools)". A blanket `<home>/**` deny deletes file-based memory outright.
 *  - `$OUTDIR`, `<home>/outputs/<sessionId>` (`sessions/outdir.ts`) — "a blessed, agent-writable
 *    exception under `~/.moss`", folded into the session's own write fence.
 *
 * So the fence is drawn exactly where today's is: today's `controlPlaneFileTarget` matches **by
 * FILENAME, never by directory** ("`.moss/` itself stays writable … `.moss/memory/` is the MEMDIR
 * by design"), and today's seatbelt does the same with a `(deny file-write* …)` line placed AFTER
 * the writable-subpath allow so it carves out those exact files and nothing else. These rules are
 * the same shape: the three control-plane filenames under any `.moss` directory at any depth, plus
 * `<home>/run/**` (the socket/pid control plane, already the sole READ denial too).
 *
 * **EVERY rule is `//`-anchored, and that is load-bearing** (review F2, measured). In WS-07 §3.1's
 * grammar (`permissions/paths.ts:60-78` at `v0.0.3`):
 *  - a **single leading `/`** means "relative to the rule's own settings-file directory", and
 *    `sourceDir` is `undefined` for every SDK-seeded rule — which makes such a rule **INERT, and
 *    silently so**. The SDK hit this itself and left the comment at `engine.ts:1370-1375`: *"Found
 *    by the fixture: the rule list was right and nothing was denied."*
 *  - a **bare** pattern anchors to **cwd**, so a bare `**{}/.moss/<f>` covers only `<cwd>` and below — not
 *    the project-INDEPENDENT surface this fence exists to enforce.
 *  - `//` is the filesystem-root anchor and is what actually binds.
 *
 * Measured against the real matcher (the pinned checkout's `evaluate()` + `buildBaselineDenyRules`,
 * the same harness `baseline-projects-deny.test.ts` uses): bare `**{}/.moss/<f>` denied an in-cwd
 * target and did **not** deny an out-of-cwd one; a single-`/` absolute denied nothing at all; and
 * both `//`-anchored forms denied every target. The matcher is not exported from the installed
 * package, so `mode-matrix.test.ts` pins the anchor FORM and resolves each rule to its absolute
 * target instead — see its own comment.
 */
/** The generated config files of a run folder (and of a claude staging root) that no tool reads —
 *  spec §7.1's read row. */
export const RUN_FOLDER_CONFIG_FILES = CONFIG_COPY_FILES;

export function controlPlaneDenyRules(home: string): string[] {
  const writeTools = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
  // Round 4, minor 4: every literal PATH below is spelled with `escapeRulePath` (`lit`); glob parts are not.
  // R.1 ruling 2: `escapeRulePath` is the ROUTER's (one source for both legs' rule spelling) — the daemon's
  // character-for-character copy is gone.
  const lit = escapeRulePath;
  // P8d-12 (WS-16 §10); Winter Phase 10b (D1-3, W18-9): the retired official leg's own SDK-parent
  // staging root — `claude-resume-<uuid>` directories the Claude Agent SDK staged a cross-generation
  // resume payload under (WS-23: none is created any more, but boot recovery still reconciles a crashed
  // one, so the fence stays until it has), directly in the SYSTEM temp dir (never under `home`, which is why this rule
  // anchors at `tmpdir()` rather than joining `home` the way every other rule here does). Nothing on
  // either leg may WRITE a staged resume payload: the official SDK's own process boundary does not fence
  // that off from a child it spawns. READS (round 6): every resumed official generation runs IN a staging
  // root and claude points the model at its own large tool outputs there, so only the generated config
  // files and `backups/` are read-denied (`readTargets` below), as for a run folder. As of 10b the prefix
  // is IMPORTED from the router's own
  // `RESUME_STAGING_PREFIX` (`@yanlinglabs/winter-runtime-sdk`, exported since 0.0.4) rather than
  // hand-rolled here — this is the same literal `isResumeStagingRoot`/`resumeStagingRoot` build
  // staging roots FROM, so a future rename on the router's side fails this rule at compile/test time
  // instead of silently drifting. `runtime-state/recovery.ts`'s step 8 scan still repeats its OWN
  // copy of the prefix (a different subsystem this phase does not bridge) and names this file in its
  // own comment, so a rename there is still a manual sweep.
  //
  // The mid-segment `*` is a real glob wildcard on the pinned SDK's own matcher, not a literal
  // asterisk: `packages/runtime/src/permissions/paths.ts`'s `globSegmentToRegexBody` compiles a
  // mid-segment `*` to `[^/]*`, so `<prefix>*` matches every `claude-resume-<uuid>` name and nothing
  // else — recorded so this form is not re-investigated.
  const claudeResumeStaging = fsRootAnchored([join(lit(tmpdir()), `${RESUME_STAGING_PREFIX}*`), "**"].join("/"));
  const targets = [
    ...hostStorageWriteRoots(home).flatMap((root) => [fsRootAnchored(lit(root)), fsRootAnchored(`${lit(root)}/**`)]),
    // Any project's control-plane files, at any depth — the project-INDEPENDENT invariant
    // (`controlPlaneFileTarget`'s own doc: "the agent must NEVER write ANY
    // `<any>/.moss/permissions.local.json`, whichever project owns it").
    ...PROJECT_DIR_NAMES.flatMap((dir) => [...CONTROL_PLANE_FILENAMES].sort().map((f) => fsRootAnchored(["**", dir, f].join("/")))),
    // The user's own global copies, whose parent is literally `<home>` rather than `<x>/.moss`.
    ...[...CONTROL_PLANE_FILENAMES].sort().map((f) => fsRootAnchored(lit(join(home, f)))),
    // The daemon's control plane: sockets, pid files, the runtime state db.
    fsRootAnchored([lit(join(home, "run")), "**"].join("/")),
    claudeResumeStaging,
    // HIGH (fix wave, pre-merge review, finding 2c): an agent DEFINITION file is itself a
    // permission-bearing surface (`agent-definitions.ts`'s own header: "an agent definition's
    // `permissionMode`/`tools`/`disallowedTools` fields are themselves a permission grant") — same
    // class of self-grant the three control-plane filenames above exist to fence, just a directory
    // of them rather than three fixed names. Both tiers, same "project-INDEPENDENT, any depth"
    // treatment as the control-plane filenames: the user's own `<home>/agents/**` and any project's
    // `**/.moss/agents/**`, whichever project owns it. `permissionMode` is ALSO stripped at parse
    // time (`parseAgentDefinitionFile`) — this write fence and that strip are independent layers over
    // the same invariant, the same "two layers over one self-grant" posture `controlPlaneFileTarget`'s
    // own doc states for the host-side fence vs. the deny-rule fence.
    fsRootAnchored([lit(join(home, "agents")), "**"].join("/")),
    ...PROJECT_DIR_NAMES.map((dir) => fsRootAnchored(["**", dir, "agents", "**"].join("/"))),
    // WS-21 (spec §7.1): the shared runtime home's self-grant files, on EVERY build — `sdk/settings.json`
    // (permissions, since L3.2) and `sdk/.moss.json` (the user's MCP servers: commands the next child
    // runs) live there whether or not the router applies run homes; `sdk/agents` is the user agent tier on
    // a run-home build (and fenced on the other too, where it is merely unused); `sdk/plugins` holds every
    // installed plugin (hooks, manifests) the runtimes load.
    fsRootAnchored(lit(join(sdkHomeFor(home), "settings.json"))),
    fsRootAnchored(lit(join(sdkHomeFor(home), ".moss.json"))),
    fsRootAnchored([lit(join(sdkHomeFor(home), "agents")), "**"].join("/")),
    fsRootAnchored([lit(join(sdkHomeFor(home), "plugins")), "**"].join("/")),
    // …and a project's own MCP server list and ANY settings tier (the spec's `settings*.json`), at any
    // depth, whichever project owns them — the same project-INDEPENDENT shape as the control-plane files.
    ...PROJECT_DIR_NAMES.flatMap((dir) => [fsRootAnchored(["**", dir, "mcp.json"].join("/")), fsRootAnchored(["**", dir, "settings*.json"].join("/"))]),
    // The WHOLE `<home>/cache` (re-review M-a): WS-21's per-run folders — a run home's items, settings
    // and generated config, which the next child LOADS — and the router's quarantine. (It first held the
    // retired skills-only plugin views.) Write-fenced only; the run folders' generated config files are
    // read-denied separately below.
    fsRootAnchored([lit(homeCacheDir(home)), "**"].join("/")),
    // Review M6 (2026-09-23): the runtime store, write-denied to the write TOOLS too. It was read-denied
    // (below) and in the Bash sandbox's `denyWrite`, but `Write(<home>/runtimes/bin/winter)` — rung 4
    // of `resolveWinterExecutable`'s ladder, code the NEXT spawn runs — had no rule against it, and a
    // saved `Edit` (→ `Edit` + `Write` in the child, `sdkAllowRulesFor`) would allow it natively.
    fsRootAnchored([lit(join(home, "runtimes")), "**"].join("/")),
    // …and every INSTALLED plugin: a session must not plant a SKILL.md, a hook or a manifest into one.
    // Plugins are installed by the daemon's own lifecycle verbs, never by a tool.
    fsRootAnchored([lit(join(home, "plugins")), "**"].join("/")),
    // Review I2: the daemon's own record of rules approved "in this project" — applied to a child
    // WITHOUT a trust check (it cannot come from a repository), so writing it would be a self-grant.
    fsRootAnchored([lit(approvedProjectRulesDir(home)), "**"].join("/")),
    // Whole-branch review: the trust record (`TrustStore`, daemon.ts). Writing it trusts any project,
    // and a trusted project's in-repo allow rules and overlay then reach the child.
    fsRootAnchored(lit(trustRecordFile(home))),
  ];
  // Task 17: the engine's read tool denied `<home>/run` and `<home>/runtimes` (the runtime store,
  // 8a's model-denied directory); the MOSS leg's read-class tools carry the same two denials.
  const readTools = ["Read", "Glob", "Grep"];
  // Round 6: a claude staging root is NO LONGER read-denied whole — every resumed official generation runs
  // in one, and claude tells the model to `Read` its own large tool outputs there
  // (`projects/<key>/<sid>/tool-results/<id>.txt`). Like a run folder, only what needs protecting is: the
  // generated config files and `backups/` (claude's `.claude.json.backup.*` copies). The WRITE fence above
  // keeps the whole root.
  const stagingRoot = join(lit(tmpdir()), `${RESUME_STAGING_PREFIX}*`);
  const runFolders = [lit(homeCacheDir(home)), "runs", "*"].join("/");
  const readTargets = [
    ...hostStorageReadPatterns(home).map(({ root, tail }) => fsRootAnchored(`${lit(root)}/${tail}`)),
    fsRootAnchored([lit(join(home, "run")), "**"].join("/")),
    fsRootAnchored([lit(join(home, "runtimes")), "**"].join("/")),
    // WS-21 (spec §7.1, reads): the user's MCP servers (a stdio server's `env` may carry a key) and the
    // generated config of every run folder and staging root — its `.moss.json` copy of them, and the
    // official child's `.claude.json`/`.credentials.json` — plus (round 6) the `backups/` claude keeps of
    // `.claude.json`. A mid-segment `*` is a real wildcard on both matchers (see `claudeResumeStaging`).
    fsRootAnchored(lit(join(sdkHomeFor(home), ".moss.json"))),
    ...RUN_FOLDER_CONFIG_FILES.map((f) => fsRootAnchored([runFolders, f].join("/"))),
    fsRootAnchored([runFolders, "backups", "**"].join("/")),
    ...RUN_FOLDER_CONFIG_FILES.map((f) => fsRootAnchored([stagingRoot, f].join("/"))),
    fsRootAnchored([stagingRoot, "backups", "**"].join("/")),
  ];
  return [...new Set([...writeTools.flatMap((t) => targets.map((p) => `${t}(${p})`)), ...readTools.flatMap((t) => readTargets.map((p) => `${t}(${p})`))])];
}

/**
 * Daemon settings surface batch 3 (item 2): `controlPlaneDenyRules(home)` (the FIXED control-plane
 * fence above) PLUS whatever the user's deny rules name — WS-21: `sdk/settings.json`
 * `permissions.deny` (`sdkDenyRules`), passed in by the caller (user/daemon-authored SDK-grammar
 * rules — today only `Skill(<name>)`, written by `settings.setSkillDenied`, but a hand-written entry
 * of any other shape rides along unchanged). This is the ONE place `Options.permissions.deny` is
 * assembled from, so `buildMossOptions` (below) never concatenates the two lists its own way. `settings` is read from the ALREADY-RESOLVED input a caller
 * passes in (never a file read here) — this function stays as pure as `controlPlaneDenyRules`
 * itself, just with one more input.
 */
export function permissionDenyRulesFor(home: string, userDeny: readonly string[] | undefined): string[] {
  return [...controlPlaneDenyRules(home), ...(userDeny ?? [])];
}

/**
 * The Bash sandbox (P8b-27c). `SandboxSettingsConfig` (`protocol/config.d.ts:83-101`) exposes
 * `filesystem.denyWrite`/`denyRead`, which is the same axis today's seatbelt profile uses
 * (`agent/sandbox.ts`: deny-by-default, read anywhere, write only under the given roots, plus an
 * explicit per-root and any-depth deny for the three control-plane filenames).
 *
 * (`allowUnsandboxedCommands` is NOT set — see the note at the end of `sandboxConfigFor` for what that leaves a
 * `dangerouslyDisableSandbox` call: unset, the flag can take a command out of the sandbox through claude's rule;
 * `false` would make the runtime ignore the flag.)
 *
 * **What is NOT verifiable from here:** the d.ts declares the shape, and the runtime that enforces
 * it is the private `winter-agent-runtime` package. Whether `denyWrite` actually fences a `bash`
 * child the way `sandbox-exec` does — and in particular whether it survives
 * `permissionMode: "bypassPermissions"` — can only be measured against a spawned `winter` binary.
 * Recorded as a Code-mode carry; Task 17's code e2e includes a self-grant attempt that must be
 * denied.
 */
/**
 * USER RULING 2026-09-18: reads are GLOBALLY allowed, on BOTH legs, stated the same way on both.
 *
 * MOSS's position has always been that `Read`/`Glob`/`Grep` are unfenced apart from the daemon's
 * own state (CLAUDE.md: "Reads are deliberately unfenced"). Until this constant that was true only
 * INDIRECTLY: no allow rule was carried, so a read outside the working directory made the runtime
 * ask, the ask reached `canUseTool`, the approval bridge normalised the tool name and
 * `PermissionGate.evaluate` allowed it as read-only. Correct, but a host round trip per call, and
 * invisible in the `Options` the child is handed.
 *
 * Stating it as an allow rule makes it native. It cannot
 * widen the fence: both runtimes evaluate DENY before ALLOW — claude's own order, and the MOSS
 * SDK's `permissions/evaluator.ts` header ("1 PreToolUse hooks -> 2 deny rules -> 3 ask rules -> 4
 * permission mode -> 5 allow rules -> 6 canUseTool") — so `controlPlaneDenyRules`'s `<home>/run`,
 * `<home>/runtimes` and the resume-staging denials still win, exactly as before.
 *
 * Bare tool names, deliberately: `Read` means every use of the tool. A path-scoped form
 * (`Read(//**)`) would say the same thing less clearly and tie this to one runtime's glob dialect.
 * Only ever attached where these tools EXIST — chat's toolset excludes them all and dispatch's keeps only
 * `Read` (`DISPATCH_READ_ALLOW_RULES`), through `disallowedToolsFor`; a rule for an absent tool is noise.
 */
export const GLOBAL_READ_ALLOW_RULES: readonly string[] = ["Read", "Glob", "Grep"];

/** Dispatch's slice of `GLOBAL_READ_ALLOW_RULES`: the one read tool its allowed list names (`Read`). */
export const DISPATCH_READ_ALLOW_RULES: readonly string[] = ["Read"];

/**
 * **The user's SAVED allow rules, as the runtimes read them** (lane B, 2026-09-22, lane C's finding).
 *
 * A card's "Allow … everywhere" / "in this project" answer is written by `approval.respond`'s
 * `PermissionRules.append` in MOSS's own rule grammar (`agent/permission-rules.ts`'s `parseRule`).
 * Both runtimes' permission evaluators read claude's grammar, which is the same for the common shapes
 * and different for a few MOSS-only ones — this is the ONE translation:
 *
 *   `Bash` / `Bash(x)` / `Bash(x:*)`   unchanged (claude's exact and prefix forms).
 *   `BashUnsandboxed(…)`               → `Bash(…)`. claude has no separate rule: `dangerouslyDisableSandbox`
 *                                       only removes the sandbox's auto-allow, and rules then decide
 *                                       (lane C's parity ruling — see `sandboxConfigFor`'s last note).
 *                                       Agent SDK 0.0.20 replaced RULING P3-J (every escape a
 *                                       mandatory interaction) with claude's rule, behind claude's
 *                                       own write-target checks (`checkPathConstraints`).
 *   `Edit`                             → `Edit` + `Write` (MOSS's rule covered both; the agent SDK
 *                                       matches a bare rule's tool name literally).
 *   `Edit(<abs dir>)`                  NOT forwarded: MOSS's writable-DIRECTORY declaration, which never
 *                                       silenced a card — as an allow rule it would. (Its runtime
 *                                       counterpart is `additionalDirectories`, a separate door.)
 *   `Computer`                         → `mcp__moss__computer__computer` (the capability's MCP spelling —
 *                                       still what is SAVED since the tool became the plain-named
 *                                       `Computer` (2026-10-01): the runtime honours that spelling as an
 *                                       equivalent identity, so the rule works on runtimes before and after,
 *                                       and a bare `Computer` would collide with MOSS's own rule head).
 *   `Worktree`                         → `EnterWorktree` + `ExitWorktree`.
 *   `WebFetch(domain:h)`               unchanged.
 *
 * NEVER WIDER THAN WHAT WAS SAVED:
 *  - a value containing `*` is dropped. MOSS compares it literally; the runtimes read `*` as a glob
 *    (`Tool(*)` is even the bare tool), so forwarding it would allow more than the user approved.
 *  - a string whose TOOL MOSS's grammar knows but which MOSS's own parser REFUSES (bare `WebFetch`,
 *    `Computer(x)`, a relative `Edit(…)`, an empty value) stays refused — those refusals are deliberate
 *    (`parseRule`'s own doc), and the runtimes would accept several of them as broad rules.
 *  - any OTHER string is not MOSS's grammar at all — a rule the user wrote in claude's (`WebSearch`,
 *    `mcp__server__tool`, `Write(//dir/**)`, …) — and is forwarded VERBATIM, which is claude's own
 *    behaviour for its settings files' `permissions.allow`. The runtime validates it; a malformed one
 *    is its warning to give.
 *
 * Deny-before-allow still holds in both runtimes (`GLOBAL_READ_ALLOW_RULES`' doc has the order), so no
 * saved rule can open the control-plane fence, a `Skill(<name>)` deny or the dangerous-domain hooks.
 */
export function sdkAllowRulesFor(mossRules: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of mossRules) {
    if (typeof raw !== "string") continue;
    const parsed = parseRule(raw);
    if (parsed === null) {
      if (!MOSS_RULE_HEAD.test(raw)) out.push(raw);   // foreign grammar: verbatim (claude parity)
      continue;                                          // MOSS's grammar, refused by MOSS: stays refused
    }
    if (parsed.value?.includes("*")) continue;           // a literal `*` would become a glob
    switch (parsed.tool) {
      case "bash":
      case "bash_unsandboxed":
        out.push(parsed.kind === "any" ? "Bash" : parsed.kind === "prefix" ? `Bash(${parsed.value}:*)` : `Bash(${parsed.value})`);
        break;
      case "edit":
        // `Edit(<abs dir>)` is NOT an allow rule in MOSS's grammar: it declares a WRITABLE DIRECTORY
        // and never silences a card (`ruleMatches` returns false for kind "path"). Turning it into
        // `Edit(//dir/**)` would let every write there land card-free — wider than what was saved.
        // Its runtime equivalent is `additionalDirectories`, a separate door; nothing is forwarded here.
        if (parsed.kind === "path") break;
        // BOTH tools: MOSS's `Edit` rule has always covered `write` and `edit` alike
        // (`permission-rules.ts`'s `toolForCallName`), while the agent SDK matches a rule's tool name
        // literally — measured on the 0.0.17 binary, a saved `Edit` alone still sent a `Write` to
        // `canUseTool` (`persisted-allow-measure.e2e.test.ts`).
        out.push("Edit", "Write");
        break;
      case "computer":
        out.push("mcp__moss__computer__computer");
        break;
      case "worktree":
        out.push("EnterWorktree", "ExitWorktree");
        break;
      case "web_fetch":
        out.push(`WebFetch(domain:${parsed.value})`);
        break;
    }
  }
  return [...new Set(out)];
}

/**
 * **The user's "everywhere" rules, as MOSS's OWN gate reads them** (WS-21).
 *
 * Those rules now live in `sdk/settings.json` in claude's grammar (the settings split translates them
 * once, through `sdkAllowRulesFor`), and the children apply them natively. MOSS's gate
 * (`agent/permission-rules.ts`'s `PermissionRules`) still evaluates the calls a child DOES send to
 * `canUseTool`, in MOSS's grammar — so this is `sdkAllowRulesFor`'s inverse, and like it, NEVER WIDER
 * than what was saved:
 *
 *   `Bash` / `Bash(x)` / `Bash(x:*)`        unchanged (one spelling in both grammars; a `*` inside a
 *                                          value is compared literally by the gate — narrower, never wider)
 *   `WebFetch(domain:h)`                   unchanged
 *   `mcp__moss__computer__computer`      → `Computer`
 *   `EnterWorktree` + `ExitWorktree`       → `Worktree` (only when BOTH are present)
 *   `Edit` + `Write`                       → `Edit` (MOSS's `Edit` covers both tools; one alone would widen)
 *   anything else                          not the gate's (the child applies it natively)
 */
export function mossGateRulesFromSdk(rules: readonly string[]): string[] {
  const set = new Set(rules.filter((r): r is string => typeof r === "string"));
  const out: string[] = [];
  for (const raw of set) {
    const parsed = parseRule(raw);
    if (parsed !== null && (parsed.tool === "bash" || parsed.tool === "web_fetch")) out.push(raw);
  }
  if (set.has("mcp__moss__computer__computer")) out.push("Computer");
  if (set.has("EnterWorktree") && set.has("ExitWorktree")) out.push("Worktree");
  if (set.has("Edit") && set.has("Write")) out.push("Edit");
  return [...new Set(out)];
}

/** A string whose head is one of MOSS's own rule tools (`agent/permission-rules.ts`'s `KNOWN_TOOLS`),
 *  i.e. one `parseRule` had the say over. */
const MOSS_RULE_HEAD = /^(?:BashUnsandboxed|Bash|Edit|Computer|Worktree|WebFetch)(?:\(|$)/;

/**
 * **Which saved PROJECT allow rules apply to a session at `cwd`** — MOSS's raw rule strings, for
 * `sdkAllowRulesFor`. Read LIVE per incarnation (every input is a live getter), so a rule saved from
 * a card reaches the next child with no restart.
 *
 * WS-21: the "everywhere" scope is no longer here. It moved to `sdk/settings.json` in claude's grammar
 * (`sdkAllowRules`) and reaches the child verbatim as `userAllow`; `effectiveSettings`' base is the
 * live settings holder, which no longer carries `permissions.allow` (`withoutMovedKeys`), so only a
 * trusted overlay contributes through it.
 *
 *  - a project's `.moss/settings.json` `permissions.allow` — only when the project is TRUSTED:
 *    `effectiveSettings` is `ProjectSettingsResolver.effective`, which unions the overlay in for a
 *    trusted root and returns the base verbatim otherwise.
 *  - the daemon's own record of rules approved "in this project" (`approvedProjectRules`) — always:
 *    it lives under `<home>`, write-fenced, and only `approval.respond` writes it.
 *  - the project's `.moss/permissions.local.json` (the in-repo copy of that scope) — only when
 *    TRUSTED too. The rules store itself never gated this file on trust (the retired engine consulted
 *    it card-by-card); a child that acts on it without asking needs the same gate as the overlay,
 *    because a cloned repository can ship one (`git add -f`, the fix-wave A1 finding for
 *    `settings.local.json`).
 *
 * The engine-era `["Computer"]` fallback the rules store's own getter applies is deliberately NOT here
 * — it is a default, not a saved rule, and the approval bridge already answers computer calls.
 */
export function persistedAllowRulesFor(cwd: string, deps: {
  projectRootOf: (cwd: string) => string | null;
  effectiveSettings: (projectRoot: string | null) => Settings | null;
  projectRules?: (projectRoot: string) => readonly string[];
  /** The daemon's OWN record of rules the user approved "in this project" from a card
   *  (`agent/approved-project-rules.ts`, under `<home>`, written only by `approval.respond`). Applied
   *  REGARDLESS of trust (review I2): a repository cannot forge it, and the Mac app never marks a
   *  project trusted, so gating it would make every Mac project's "in this project" answer a no-op. */
  approvedProjectRules?: (projectRoot: string) => readonly string[];
  /** R.3 residual: the key the approved-rules record is looked up by, when it is not the project root —
   *  that record keeps its `repoRootFor` key while the project scope moved to the cwd's own git top.
   *  Absent: the project root. */
  approvedRulesKeyOf?: (cwd: string) => string | null;
  isTrusted: (dir: string) => boolean;
}): string[] {
  const root = deps.projectRootOf(cwd);
  const settingsAllow = deps.effectiveSettings(root)?.permissions?.allow ?? [];
  const approvedKey = deps.approvedRulesKeyOf === undefined ? root : deps.approvedRulesKeyOf(cwd);
  const approved = approvedKey !== null && deps.approvedProjectRules !== undefined ? deps.approvedProjectRules(approvedKey) : [];
  const projectAllow = root !== null && deps.projectRules !== undefined && deps.isTrusted(root) ? deps.projectRules(root) : [];
  return [...new Set([...settingsAllow, ...approved, ...projectAllow])];
}

/**
 * R.3 residual (controller ruling): the daemon's saved allow rules for a session cwd — `persistedAllowRulesFor`
 * wired the way the project scope reads (`run-home-input.ts`'s scope helpers): the project overlay and
 * `permissions.local.json` at `projectScopeRootFor(cwd)` (a linked worktree's own top), trusted per
 * `projectScopeTrusted` (keyed on the repository), and the retired approved-rules record at its own
 * `repoRootFor(cwd)` key (the ruling keeps that key).
 */
export function projectScopeAllowRulesFor(cwd: string, deps: {
  effectiveSettings: (projectRoot: string | null) => Settings | null;
  projectRules?: (projectRoot: string) => readonly string[];
  approvedProjectRules?: (projectRoot: string) => readonly string[];
  trust: { isTrusted(dir: string): boolean };
}): string[] {
  return persistedAllowRulesFor(cwd, {
    projectRootOf: (c) => projectScopeRootFor(c),
    approvedRulesKeyOf: (c) => repoRootFor(c),
    effectiveSettings: deps.effectiveSettings,
    ...(deps.projectRules === undefined ? {} : { projectRules: deps.projectRules }),
    ...(deps.approvedProjectRules === undefined ? {} : { approvedProjectRules: deps.approvedProjectRules }),
    isTrusted: (dir) => projectScopeTrusted(dir, deps.trust),
  });
}

/**
 * The SELF-GRANT paths under the home (every write-fence derives from this one list — the sandbox's
 * `denyWrite`, the escape floor and the write-tool fence through `home-fence.ts`'s `homeFencedDirs`): the
 * daemon's control plane, the runtime store, the cache, installed plugins, the approved-rules record, the
 * trust record, agent definitions, the user's three control-plane files and the shared runtime home's
 * settings, MCP servers, agents and plugins.
 */
export function selfGrantDenyWrite(home: string, options?: HostStorageFenceOptions): string[] {
  return [
    join(home, "run"), join(home, "runtimes"), homeCacheDir(home), join(home, "plugins"), approvedProjectRulesDir(home),
    // The dev profile's plugin Bun and its recorded digest (#234's check 6, L2), and a server's core and plugin Bun.
    join(home, "bin"),
    trustRecordFile(home), join(home, "agents"),
    join(sdkHomeFor(home), "settings.json"), join(sdkHomeFor(home), ".moss.json"),
    join(sdkHomeFor(home), "agents"), join(sdkHomeFor(home), "plugins"),
    // ComputerV2's own records (`computer-use/`): the wake triggers' restart file (`wakes/persist.ts` — a forged record
    // would put daemon-worded text into another session's turn) and the recently-used apps.
    join(home, "computer-use"),
    // M-M2: a server's self-update (packages/cli/src/self-update.ts): the daemon's own binary and the checked one waiting
    // to replace it (`bin/`, with a package's marker beside it), the boot count and the rolled-back versions after a
    // swap (`update/`), and the install marker that decides whether the daemon updates itself. A planted binary or
    // `.old` + boot count would run unsandboxed as the daemon; a planted marker or rolled-back list stops its updates.
    join(home, "bin"), join(home, "update"), join(home, "install.json"),
    ...[...CONTROL_PLANE_FILENAMES].sort().map((f) => join(home, f)),
    ...hostStorageWriteRoots(home, options),
    // #234's check 4, H1: `node_modules` above every folder plugin code loads from (`~/node_modules` among them), by
    // real path: a bare import a plugin doesn't ship walks those, and a file there without an extension skips MOSS's
    // load guard.
    // The development folders and the bundled plugins too (#234's check 5, K3), read live: a folder added now is in the
    // next call's list, for the write tools, the escape floor and every runner started after it.
    ...pluginLoadDenies([join(home, "plugins"), join(sdkHomeFor(home), "plugins"), ...pluginLoadFoldersOf(home)].map((p) => realOrNearest(p))),
  ];
}

/** The places under the user's home where a write runs later outside any sandbox (`autoRunPaths`), and the coding
 *  agents' sandbox settings (`agentConfigPaths`), for this OS: protected in a code session the user drives (a card,
 *  never an "always"; a typed deny in chat) and write-denied to its sandboxed Bash (`protectedHomeDenyWrite`). Bots and
 *  agents meet them as the fence's `login-start` and `agent-installs` items, refused outright. */
export function persistencePaths(userHome: string = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const os = platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux";
  const listed = [...autoRunEntriesNow(os, userHome, platform === process.platform ? runLaterExtras(os, userHome) : {}).map((e) => e.path), ...agentConfigPaths(os, userHome)];
  if (platform !== process.platform) return listed; // another OS's list: strings only, nothing on this disk is read
  // Each by its real path too: a sandbox judges a write where it lands, so a dotfiles manager's linked `~/.gitconfig`
  // or `~/.gitconfig.local` is denied at its target as well (#392's review).
  // Read anew every time (a link made now counts at the next call), a shared parent folder once per list: most entries aren't there, and
  // every tool call of a session asks for this list.
  const folders = new Map<string, string>();
  return [...new Set(listed.flatMap((p) => { const r = realOrNearest(p, folders); return r === p ? [p] : [p, r]; }))];
}

/** The links on the way to each `persistencePaths` entry inside the user's home (a stow-style `~/.config/git`, each
 *  hop of a `~/.gitconfig` chain), held under their own names for a sandboxed Bash (#392's review). The runtime
 *  resolves a plain deny before it judges it, which would turn a link's deny into its target's; a glob's fixed folder
 *  alone is resolved, so each link is written as a glob of its resolved folder and its own name, its last character a
 *  `?` (a sibling of the same length is held too: fails closed). A link loop on the way is skipped here: the entry's
 *  own deny stands, and the fence holds it under its own name. */
export function persistenceLinkHolds(userHome: string = homedir()): string[] {
  if (process.platform === "win32") return [];
  const real = realOrNearest(userHome);
  const home = real.endsWith("/") ? real : `${real}/`;
  const out = new Set<string>();
  for (const p of persistencePaths(userHome)) {
    let links: string[];
    try { links = linksOnTheWay(p); } catch { continue; }
    for (const l of links) {
      if (!l.startsWith(home)) continue; // outside the home (a /nix/store link): nothing to hold
      out.add(linkHoldGlob(l));
    }
  }
  return [...out];
}

/** A session's sandbox, its missing holder folders made first (#392's review): the runtime's ancestor fence refuses
 *  making a folder above a denied path, so in a fresh home a first `mkdir -p ~/.config/gh` would fail. The daemon
 *  makes them as the user, outside the sandbox (`makeHolderFolders`: the folders between the home and each protected
 *  folder, never the item's folder). Not under a test: its list is the real user's home. */
function sessionSandbox(input: MossOptionsInput): SandboxSettingsConfig {
  if (!underTest()) {
    const userHome = homedir();
    const os = process.platform === "darwin" ? "macos" : "linux";
    try { makeAllowedHomeFolders(userHome, input.home); } catch { /* best effort: the deny stands either way */ } // mq-18: only `~/.config`, `~/.local`, `~/.local/share`, recorded in the MOSS home
  }
  return childSandboxConfigFor(input.home, input.cwd, input.extraDirs, input.outputsDir === undefined ? {} : { outputsDir: input.outputsDir });
}

/** A path's real path, or its nearest existing ancestor's real path with the rest appended. `folders`: the folders one list has read. */
function realOrNearest(path: string, folders?: Map<string, string>): string {
  const known = folders?.get(path);
  if (known !== undefined) return known;
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return path;
    const real = realOrNearest(parent, folders);
    folders?.set(parent, real);
    return join(real, basename(path));
  }
}

/**
 * Review I7: the user tier's PROTECTED item directories and instructions file (spec §7.2) — for the shared
 * runtime home and, when it differs (router 0.0.11), the store home the build actually loads them from.
 * The sandbox's `denyWrite` only: a write TOOL gets the card (`protected-paths.ts`), never a hard deny.
 */
export function protectedHomeDenyWrite(home: string, userHome?: string): string[] {
  const out: string[] = [];
  for (const base of new Set([sdkHomeFor(home), storeHomeFor(home)])) {
    for (const kind of PROTECTED_ITEM_DIRS) out.push(join(base, kind));
    out.push(join(base, "MOSS.md"));
    // The controller's ruling on lane XC's inventory: what the runtime keeps in its home and loads later, which a
    // session's Bash has no business writing (reachable when a working directory holds the MOSS home): the workflows
    // (code the runtime runs later, under the workflow worker's profile), and its tasks and teams state. The memories
    // (`agent-memory`, `projects/<key>/memory`) stay writable, as designed.
    out.push(...HOME_RUNTIME_STATE_DIRS.map((d) => join(base, d)));
  }
  // The #301 review's ruling: shell start files, login items, SSH's rc and keys, and the coding agents' sandbox
  // settings: a sandboxed Bash never writes them; a write tool gets the protected card (`persistencePaths`).
  out.push(...persistencePaths(userHome), ...persistenceLinkHolds(userHome));
  return out;
}

/** The runtime's own state in its home that a session's Bash never writes (`protectedHomeDenyWrite`; the escape floor
 *  refuses them in a write-shaped position too, `HOME_WRITE_ONLY_FENCED`). */
export const HOME_RUNTIME_STATE_DIRS = ["workflows", "tasks", "teams"] as const;

/** The project half of the sandbox's `denyWrite` (WS-21 §7.1/§7.2): for the cwd and — when they differ —
 *  its project roots, the `.moss/` MCP list, claude's two settings tiers, the agent definitions and the
 *  four protected item directories. Two roots: `repoRootFor` (the daemon-side project readers' root — for
 *  a linked worktree, the main checkout) and `projectScopeRootFor` (R.3 I-1: the root a run home loads the
 *  project tier from — for a linked worktree, the worktree's own top). */
function projectSandboxDenyWrite(cwd: string): string[] {
  let root = cwd;
  try { root = repoRootFor(cwd); } catch (err) { passOnSlow(err); /* an unresolvable cwd: its own spelling is the only base */ }
  // R.3 residual: `repoRootFor`'s root stays on this FENCE (a superset — a linked worktree's session keeps the
  // main checkout's `.moss/` fenced too); every project-scope READER resolves `projectScopeRootFor` alone.
  let tierRoot = root;
  try { tierRoot = projectScopeRootFor(cwd); } catch (err) { passOnSlow(err); /* as above */ }
  const out: string[] = [];
  for (const base of new Set([cwd, root, tierRoot])) {
    for (const name of PROJECT_DIR_NAMES) for (const f of ["mcp.json", "settings.json", "settings.local.json", "agents", ...PROTECTED_ITEM_DIRS]) out.push(join(base, name, f));
  }
  // …and the protected item directories of every directory BETWEEN the cwd and the run home's root (L2 fix
  // round 1, I2: a run home loads a nested project dir's items, so its protection covers the same walk —
  // R.3 I-1: the walk the run home makes, up to `projectScopeRootFor`). `$HOME` and above never.
  for (const dir of projectWalk(cwd, tierRoot, homedir())) {
    for (const name of PROJECT_DIR_NAMES) for (const kind of PROTECTED_ITEM_DIRS) out.push(join(dir, name, kind));
  }
  return [...new Set(out)];
}

export function sandboxConfigFor(home: string, cwd?: string | null, options?: HostStorageFenceOptions): SandboxSettingsConfig {
  return {
    enabled: true,
    filesystem: {
      // REAL PATHS, never globs (review F8) — this list is LITERAL, and is never handed to a child
      // as-is: a spawn gets `childSandboxConfigFor`'s spelling of it (below). A plain entry is
      // rendered as a seatbelt **subpath** — `(deny file-write* (subpath "<canon(p)>"))` — which
      // denies a real directory and everything under it. Since agent SDK round 11 (`2a118c6`,
      // `splitDenyPathsByGlobShape`) an entry holding `* ? [ ]` is rendered as a REGEX instead, on
      // the MOSS leg as on claude — so a real path that merely CONTAINS `[` (a `[wip] app`
      // project) must be spelled for that grammar before it reaches either runtime.
      //
      // What that means for the three control-plane FILENAMES: they cannot be expressed here at all
      // (a subpath is a directory, and denying `<x>/.moss` wholesale would take the MEMDIR with
      // it). MOSS's own profile already carries exactly those three filenames, case-folded and
      // brand-aware (`sandbox/profile.ts:151-158`), and states that a user's own `denyWrite` cannot
      // defeat them — that is the protection that actually holds for the bash-redirect path, and it
      // is MOSS's, not ours. MOSS's contribution here is the daemon control plane.
      // `runtimes` joined `run` here (2026-09-18) because the read list already had it and the write
      // list did not — measured reachable on the retired official leg, which had no path-independent
      // out-of-cwd fence for Bash. `echo … > <home>/runtimes/bin/winter` would plant rung 4 of
      // `resolveWinterExecutable`'s ladder (`runtime-sdk/executable.ts`) — code the NEXT spawn would
      // run — and `<home>/runtimes/anthropic-config` holds the Console profile. The MOSS runtime's
      // seatbelt already fences Bash to the working directory; this entry states the fence anyway.
      //
      // Nothing legitimate writes here through a TOOL: the runtime store is the daemon's own.
      // …and the skills-only plugin views (B1 follow-up): a Bash redirect planting a manifest with
      // command hooks there would be run by the next child — see `controlPlaneDenyRules`' matching
      // entry. Write only; the views stay readable (a skill reads its own supporting files). The whole
      // `<home>/cache` since re-review M-a — the directories above the views included.
      // …and every installed plugin (review M6) — same reason as the write-tool rule.
      // …and the daemon's approved-project-rules record (review I2) — a self-grant if writable.
      //
      // EVERY SELF-GRANT PATH belongs on this list (whole-branch review): lane C's escape floor — what
      // an unsandboxed command may not touch — is derived from it. So also: the trust record, the
      // user's agent definitions, and the user's three global control-plane files (a FILE is a valid
      // entry: a subpath of a file path is that file; MOSS's profile covers these three only under
      // a home NAMED `.moss`, and claude's not at all). And, when the session's cwd is known, the
      // project agent definitions the daemon loads for it (`loadProjectAgentDefinitions(cwd)` reads
      // exactly `<cwd>/.moss/agents`): sandboxed Bash on the MOSS leg could write that directory,
      // which the write TOOLS were already denied (`**/.moss/agents/**`). This literal list names only that
      // real path; the ANY-DEPTH form (`<cwd>/**/.moss/{skills,commands,rules,output-styles,agents}`, for
      // every working directory) is glob-shaped, so it rides `childSandboxConfigFor` alone (R.3 I-4) — both
      // runtimes render a glob-shaped deny as a recursive regex.
      //
      // WS-21 (spec §7.1): the shared runtime home's self-grant files and stores — `sdk/settings.json`,
      // `sdk/.moss.json` (files: a subpath of a file path is that file), `sdk/agents`, `sdk/plugins` —
      // and, for the session's cwd AND its project root, the project's `.moss/` MCP list, both claude
      // settings tiers and agent definitions, plus (spec §7.2) the four PROTECTED item directories, so a
      // Bash write to one has to go through a tool and its card. `<root>/MOSS.md` stays ordinary.
      // `sdk/projects` is deliberately absent: a subpath deny there would take the memory directories
      // (which stay allowlisted) with it — its fence is the escape floor's and the path fence hook's.
      denyWrite: [...new Set([
        ...selfGrantDenyWrite(home, options),
        // Review I7: the PROTECTED paths (spec §7.2) — a write has to go through a tool and its card, so
        // Bash may not write them at all. A separate list, never part of `selfGrantDenyWrite`: that one
        // feeds the write-tool fence's HARD deny (`homeFencedDirs`), which would swallow the card.
        ...protectedHomeDenyWrite(home),
        ...(cwd ? projectSandboxDenyWrite(cwd) : []),
      ])],
      // The sole read denial MOSS has ever had (CLAUDE.md: "the sole read denial is
      // `~/.moss/run`") — reads are otherwise deliberately unrestricted.
      // …plus `runtimes/` (8a: the runtime store is never model-readable — the engine's read tool
      // carried this denial; on the MOSS leg the sandbox and the Read/Glob/Grep deny rules do).
      // …plus (WS-21 §7.1) `sdk/.moss.json`. The run folders' generated config files are a
      // regex row in the spec, which this LITERAL real-path list does not express (a glob-shaped entry
      // would be expressible in `childSandboxConfigFor`'s form since both runtimes read the glob grammar —
      // R.3 I-4 — but that row is not added there): the deny rules and the path fence hook carry them
      // (DECISION 12).
      // …and, in what the spawn is sent only (`childSandboxConfigFor`), the MOSS home's default-deny (the owner's
      // November 6 ruling): this literal list stays what the real-path fences compare against.
      denyRead: [...new Set([join(home, "run"), join(home, "runtimes"), join(sdkHomeFor(home), ".moss.json"),
        ...hostStorageReadPatterns(home, options).filter(({ tail }) => tail === "**").map(({ root }) => root),
        // Cowork backing/control/socket trees belong in this ONE ordinary Bash profile.
        // File tools separately retain their narrow shared-artifact read exception.
        ...hostStorageWriteRoots(home, options)])],
    },
    // `allowUnsandboxedCommands` is deliberately NOT set, so a `dangerouslyDisableSandbox: true` call CAN run outside the
    // sandbox here. What the runtime does (agent SDK `sandbox/spawn.ts`'s `resolveExecutionPath`, since the dist-session
    // fixes, lane C C3): the flag takes a command out only while `allowUnsandboxedCommands !== false`; set to `false`, the
    // flag is ignored on its own (the command runs sandboxed, the request is recorded), for every tool. Unset, as here,
    // the call goes through claude's rule (lane C, 2026-09-22, retiring P8b-31's always-card): deny/ask rules, the
    // permission mode, allow rules (the persisted ones included, `persistedAllowRulesFor`), then the approval bridge. A
    // matching allow rule, `bypassPermissions` or a PreToolUse hook's allow runs it with no `canUseTool`; anything else is
    // asked ("Run outside of the sandbox"). `excludedCommands` (not set here) is a separate door, open only with
    // `allowUnsandboxedCommands: true`. This is the user's own coding session; whether it should say `false` is an open
    // question for the owner (the controller's backlog). Bots and in-process agents set it `false` (`BOT_SANDBOX`).
  };
}

/** What a coding session owns in the MOSS home, beside its working directories: its `$OUTDIR` and, once the run
 *  home is built, its run folder (`<home>/cache/runs/<id>`). */
export interface CodeSessionOwnFolders {
  outputsDir?: string;
  runDir?: string;
  /** Who the session is, for the one place inside the MOSS home it may work in: its own scratch folder
   *  (`sessionScratchDir`: a bot's session its bot's, any other `scratch/_/<id>`). */
  session?: { id: string; bot?: string };
}

/** The project keys a coding session's store entries are under (`<store>/projects/<key>`): its transcripts' (the cwd's)
 *  and its memory's (the repository's), as the agent SDK derives them and as the daemon files its MEMDIR
 *  (`memoryProjectKeyFor`), and the shared `_global` and `_assistant` memory buckets. */
export function codeSessionProjectKeys(cwd?: string | null, home?: string, sessionId?: string): string[] {
  const keys = new Set(["_global", "_assistant"]);
  if (cwd) {
    // The keys the session's runtime child started with (`project-keys.ts`): worked out off the loop at its start and
    // kept for its life, as the runtime keeps its own.
    try {
      const k = keptProjectKeys(cwd, sessionId);
      keys.add(k.transcriptProjectKey);
      keys.add(k.memoryProjectKey);
      if (home !== undefined) keys.add(sanitizeProjectKey(k.mossMemoryRoot));
    } catch { /* a cwd that can't be resolved has no entry of its own */ }
  }
  return [...keys];
}

/**
 * The MOSS home's default-deny for a coding session's Bash (the owner's November 6 ruling, the #347 review): it
 * reads the runtime's store (`<home>/sdk`: the skills and plugins a skill's scripts run from) but of its `projects/`
 * only its own entries (`codeSessionProjectKeys`), the plugin views in `<home>/cache` but of its `runs/` only its own run
 * folder, the installed plugins, its own `outputs/<id>`, and its working directories where they are in the home.
 * Never the bots' folders, scratch or conversations, the sessions' logs, another session's outputs, transcript or run
 * folder, the secrets file, or the config copies that carry keys: its own run folder's (`ownHomeConfigDenies`, the top
 * ones spelled exactly so the runtime still loads its own MCP list) and every staging root's (`configCopyDenies`). The
 * home is denied whole and these folders allowed inside it (`homeDenyRead`): a sibling made later, during a command
 * too, is denied from the start.
 */
export function codeSessionHomeDenyRead(home: string, cwd?: string | null, extraDirs: readonly string[] = [], own: CodeSessionOwnFolders = {}, platform: NodeJS.Platform = process.platform): HomeReadSandbox {
  const store = storeHomeFor(home);
  // Linux (the controller's ruling A on lane XC's run 46682368566): an allowed folder is bound back REAL, and inside a
  // write root (a session started in the person's home) writable but for the write denies, which there hold only the
  // names that exist when a command starts, so a name made in it during a command reached disk (`sdk/new-sdk`). So on
  // Linux no folder on the way to the session's own places is allowed whole: `sdk/` is allowed entry by entry as it is
  // at spawn (not `projects/`), and of `projects/` only each own key's `memory/` (its transcripts stay unread by
  // Bash). Every folder on the way stays under the read mask, where a name made later lands in the throwaway tmpfs.
  // The cost: a folder the runtime makes in `sdk/` during a session isn't readable by that session's Bash until its next
  // spawn (the file tools read it). macOS: unchanged (its patterns hold names made later).
  const linux = platform === "linux";
  const sdkKeep = (dir: string): string[] => {
    if (!linux) return [dir];
    // A store that IS the home (a router without run homes): its entries would be the whole home's top. None.
    if (resolve(dir) === resolve(home)) return [];
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { /* not there yet */ }
    return names.filter((n) => n !== "projects").map((n) => join(dir, n));
  };
  const keys = codeSessionProjectKeys(cwd, home, own.session?.id);
  return homeDenyRead({
    home,
    platform,
    keep: [...new Set([...sdkKeep(sdkHomeFor(home)), ...sdkKeep(store)]), homeCacheDir(home), join(home, "plugins"), ...(own.outputsDir ? [own.outputsDir] : []), ...(cwd ? [cwd] : []), ...extraDirs,
      ...(linux && store !== home ? keys.map((k) => join(store, "projects", k, "memory")) : [])],
    only: [
      ...(store === home || linux ? [] : [{ parent: join(store, "projects"), names: keys }]),
      { parent: join(homeCacheDir(home), "runs"), names: own.runDir ? [basename(own.runDir)] : [] },
    ],
    // Every other run folder is denied whole above; its own run folder's config copies, and every staging root's.
    deny: [...configCopyDenies({ base: tmpdir(), prefix: RESUME_STAGING_PREFIX }), ...(own.runDir ? ownHomeConfigDenies(own.runDir) : [])],
  });
}

/**
 * The SAME sandbox fence, spelled for the sandbox glob grammar the runtime reads — what a child is sent
 * (the MOSS spawn below).
 *
 * Why both legs (C-1, the R.3 SDK review): both runtimes read a `sandbox.filesystem` entry holding any of
 * `* ? [ ]` as a GLOB and render it as a seatbelt REGEX, not a `(subpath …)` — claude always has,
 * and the MOSS runtime since agent SDK round 11 (`2a118c6`, `splitDenyPathsByGlobShape`). So under a home or project whose path holds a `[` (a directory named `[wip] app`), a raw deny
 * entry is a character class that misses the literal path and fences NOTHING: measured on both real
 * binaries (`sandbox-glob-escape-measure.e2e.darwin.test.ts`) — a sandboxed write into the raw-denied directory
 * lands, into the spelled one it does not. The router's `escapeSandboxGlobPath` spells the one escape that
 * grammar honours (`[` → `[[]`); `*`/`?` have no spelling there and stay raw, which for a DENY is the
 * wider, stricter form. Only the deny lists are spelled: this fence has no allow entries.
 *
 * `sandboxConfigFor` stays the LITERAL list: every consumer that compares real paths derives from it
 * (`home-fence.ts` → the escape floor's static text match and the write-tool fence), never from this form.
 */
export function childSandboxConfigFor(home: string, cwd?: string | null, extraDirs: readonly string[] = [], own: CodeSessionOwnFolders = {}): SandboxSettingsConfig {
  const literal = sandboxConfigFor(home, cwd);
  const fs = literal.filesystem ?? {};
  // The home's default-deny (`codeSessionHomeDenyRead`): one deny, already in the glob grammar, and the session's own
  // folders allowed inside it (plain paths: the runtime takes an allow only as one).
  const homeRead = codeSessionHomeDenyRead(home, cwd, extraDirs, own);
  // R.3 I-4: the ANY-DEPTH project fence — `<dir>/**/.moss/<kind>` for the five kinds a later session
  // loads (the protected item dirs and the agent definitions), for the cwd and each extra working
  // directory. A glob-shaped deny renders as a recursive regex on both runtimes (`**/` matches zero or
  // more directories, so it covers `<dir>/.moss/<kind>` itself too), which the literal real-path list
  // cannot say: without it a sandboxed Bash at a repo root could plant `pkg/.moss/rules/x.md` through a
  // path the Bash detector cannot see (an assembled path, `git … --output=`), and a later session in
  // `pkg` loads it. The directory is spelled for the glob grammar (`escapeSandboxGlobPath`); the tail is
  // the glob's own. Child-only: the literal list feeds the fences that compare real paths.
  const anyDepth = [...new Set([...(cwd ? [cwd] : []), ...extraDirs])]
    .flatMap((dir) => ANY_DEPTH_PROJECT_KINDS.map((kind) => `${escapeSandboxGlobPath(dir)}/**/.moss/${kind}`));
  // Every session's transcripts in the project store (the controller's ruling: a Bash whose working directory holds the
  // MOSS home could forge ANOTHER session's history, loaded as real conversation on resume). By pattern, so each key's
  // `memory/` stays writable; the runtime writes its own transcript outside the sandbox. macOS matches it live; Linux's
  // runtime holds the transcripts there when the command starts (one made during the command isn't held: a new
  // session's, never one a session already has).
  const transcripts = [`${escapeSandboxGlobPath(storeProjectsDir(home))}/**/*.jsonl`];
  // A working directory that HOLDS the MOSS home (the person's home, `/`) puts the whole home in the shell's write roots.
  // Taken out as a bot's is (`homeWriteExcept`): every entry denied but the way to the session's own places (its outputs
  // folder, its own project keys' memory, its working directories inside the home). Release blocker (lane XC's trace):
  // before this, such a shell could write levels/, plugins-state/, trust/, connectors/, devices/, credentials/, every
  // bot's files. A working directory elsewhere never had the home in its roots: nothing changes there.
  // Computed for every coding session whatever its working directories and settings say (the security review of
  // d230d57a7: a write root MOSS doesn't see, a settings tier's `additionalDirectories`, must find the home denied too);
  // unused where no write root holds the home. The fenced set by name is always in it.
  const homeOut = codeSessionHomeWriteDenies(home, cwd, extraDirs, own);
  return {
    ...literal,
    filesystem: {
      ...fs,
      ...(fs.denyWrite === undefined ? {} : { denyWrite: [...new Set([...fs.denyWrite.map(escapeSandboxGlobPath), ...anyDepth, ...transcripts, ...homeOut])] }),
      ...(fs.denyRead === undefined ? {} : { denyRead: [...new Set([...fs.denyRead.map(escapeSandboxGlobPath),
        ...hostStorageReadPatterns(home).filter(({ tail }) => tail !== "**").map(({ root, tail }) => `${escapeSandboxGlobPath(root)}/${tail}`),
        // The home's default-deny, child-only like the any-depth fence: the literal list above feeds the fences that
        // compare real paths.
        ...homeRead.denyRead])] }),
      ...(fs.denyRead === undefined || homeRead.allowRead.length === 0 ? {} : { allowRead: [...new Set([...(fs.allowRead ?? []), ...homeRead.allowRead])] }),
    },
  };
}

/** What a coding session's shell may still write in the MOSS home when a working directory holds it
 *  (`homeWriteExcept`): its own outputs folder, its own project keys' `memory` folders (its transcripts' and its
 *  memory's key; never the shared buckets), and its working directories that lie inside the home. */
export function codeSessionOwnWritePlaces(home: string, cwd?: string | null, extraDirs: readonly string[] = [], own: CodeSessionOwnFolders = {}): string[] {
  const keys = codeSessionProjectKeys(cwd, home, own.session?.id).filter((k) => k !== "_global" && k !== "_assistant");
  // A working directory inside the home counts only where work is meant to happen (`workDirInHomeRefusal`); never a
  // fenced item, or a folder holding one (`homeWriteExcept` and `homeWriteDenial` filter those again).
  const inHome = [...(cwd ? [cwd] : []), ...extraDirs].filter((d) => strictlyInside(resolve(d), resolve(home)) && workDirInHomeRefusal(home, [d], own.session) === undefined);
  const named = homeNamedDenials(home);
  return [...(own.outputsDir ? [own.outputsDir] : []), ...keys.map((k) => join(storeProjectsDir(home), k, "memory")), ...inHome]
    .filter((p) => !named.some((n) => resolve(n) === resolve(p) || strictlyInside(resolve(p), resolve(n)) || strictlyInside(resolve(n), resolve(p))));
}

/**
 * The MOSS home's write denies for a coding session's shell (drawn for every session: unused where no write root holds
 * the home). macOS: every name but the way to the own places, as live patterns (`homeWriteExcept`). Linux: every folder
 * on the way is under the read mask (`codeSessionHomeDenyRead`), so only what is bound back real and isn't an own place
 * needs a write deny, literally (`homeLinuxWriteDenies`): no complement patterns for the per-command walk.
 */
export function codeSessionHomeWriteDenies(home: string, cwd?: string | null, extraDirs: readonly string[] = [], own: CodeSessionOwnFolders = {}, platform: NodeJS.Platform = process.platform): string[] {
  const ownPlaces = codeSessionOwnWritePlaces(home, cwd, extraDirs, own);
  return platform === "linux"
    ? homeLinuxWriteDenies(home, codeSessionHomeDenyRead(home, cwd, extraDirs, own, platform).allowRead, ownPlaces)
    : homeWriteExcept(home, ownPlaces, platform);
}

/**
 * A coding session's working directory or extra directory at or inside the MOSS home is refused (the security review
 * of d230d57a7), except the one place there meant for its work: its OWN scratch folder (`sessionScratchDir`: a bot's
 * session its bot's `scratch/<bot>`, any other session `scratch/_/<id>`; never another bot's or session's). Whose
 * session it is comes from the caller (`session`: the store's id, and its bot where it has one); without it nothing in
 * the home is a place to work. A directory HOLDING the home is fine (its commands get `homeWriteExcept`). Judged on the
 * literal and the real spelling. Returns the refusal, or undefined.
 */
export function workDirInHomeRefusal(home: string, dirs: readonly string[], session?: { id: string; bot?: string }): string | undefined {
  const h = resolve(home);
  const mine = session === undefined ? undefined : resolve(sessionScratchDir(h, session));
  for (const d of dirs) {
    const spellings = [resolve(d)];
    try { spellings.push(realpathSync(d)); } catch { /* not there yet */ }
    for (const s of spellings) {
      if (s !== h && !strictlyInside(s, h)) continue;
      if (mine !== undefined && (s === mine || strictlyInside(s, mine))) continue;
      return `${d} is MOSS's own folder (${home}), not a place to work in: a coding session works in a folder of yours${mine === undefined ? "" : `, or in its own scratch folder ${mine}`}`;
    }
  }
  return undefined;
}

/** The allows the runtime leaves out of a coding session's shell on this machine (agent runtime 0.0.97: on a bubblewrap
 *  that binds by path, `path-recheck`, an allowed folder with ANY ancestor in a write root under no write deny is not
 *  mounted; the runtime names it per command, `allowReadLeftOut`): the folders its Bash can't read here, said to the
 *  daemon's log at the spawn. Its working directories are its write roots; an ancestor write-denied whole is skipped
 *  (the runtime's own test). The file tools and the source reads still read them. */
let bindModeForTests: "descriptor" | "path-recheck" | null | undefined;
/** @internal Test seam, not for callers: the bind mode `homeAllowsLeftOut` takes for this machine (undefined: as the
 *  runtime probes it). */
export function setAllowBindModeForTests(mode: "descriptor" | "path-recheck" | null | undefined): void { bindModeForTests = mode; }
const allowBindModeHere = (): "descriptor" | "path-recheck" | null | undefined => bindModeForTests !== undefined ? bindModeForTests : linuxAllowBindModeHere();

export function homeAllowsLeftOut(home: string, cwd?: string | null, extraDirs: readonly string[] = [], own: CodeSessionOwnFolders = {}, mode: "descriptor" | "path-recheck" | null | undefined = allowBindModeHere(), moreRoots: readonly string[] = []): string[] {
  if (mode !== "path-recheck") return [];
  const all = codeSessionHomeDenyRead(home, cwd, extraDirs, own).allowRead;
  // Its write roots: its working directories, and any the settings add (`moreRoots`: the tiers' `additionalDirectories`).
  const roots = [...(cwd ? [cwd] : []), ...extraDirs, ...moreRoots].map((r) => resolve(r));
  const denied = (childSandboxConfigFor(home, cwd, extraDirs, own).filesystem?.denyWrite ?? []).filter((d) => !/[*?[]/.test(d)).map((d) => resolve(d));
  const writable = (p: string) => roots.some((r) => p === r || strictlyInside(p, r)) && !denied.some((d) => p === d || strictlyInside(p, d));
  // Its outputs folder is a write root of its own (bound writable as a root, not as an allow): never left out.
  const outputs = own.outputsDir === undefined ? undefined : resolve(own.outputsDir);
  return all.filter((a) => {
    if (outputs !== undefined && (resolve(a) === outputs || strictlyInside(resolve(a), outputs))) return false;
    for (let p = dirname(resolve(a)); ; p = dirname(p)) {
      if (writable(p)) return true;
      if (dirname(p) === p) return false;
    }
  });
}

/** The settings tiers' `permissions.additionalDirectories` as the runtime takes them (a run folder's effective settings):
 *  absolute paths, `~` and `~/…` the user's home. */
export function settingsAdditionalDirectories(settings: Record<string, unknown> | undefined, userHome: string = homedir()): string[] {
  const perms = settings?.["permissions"];
  const dirs = perms !== null && typeof perms === "object" ? (perms as { additionalDirectories?: unknown }).additionalDirectories : undefined;
  if (!Array.isArray(dirs)) return [];
  return dirs.filter((d): d is string => typeof d === "string" && d.length > 0)
    .map((d) => (d === "~" ? userHome : d.startsWith("~/") ? join(userHome, d.slice(2)) : d))
    .filter((d) => isAbsolute(d));
}

/** What the model and the person are told when the runtime leaves a coding session's own folders out of its shell
 *  (`homeAllowsLeftOut` non-empty: a bubblewrap that binds by path, the MOSS home in a working directory): the model
 *  once, in its standing instructions; the person in one engine notice (the same notice said again is the same one).
 *  Undefined when nothing is left out. */
export function shellLeftOutNote(leftOut: readonly string[], outputsDir?: string): { model: string; notice: { kind: string; text: string } } | undefined {
  if (leftOut.length === 0) return undefined;
  return {
    model: `# The shell in this environment\nThis environment's sandbox (a bubblewrap without the 2024 security update) can't give your shell the session's own folders inside MOSS's folder while your working directory holds it: ${leftOut.join(", ")}. Your shell can't read them, and what it writes there doesn't persist (the command sees an empty folder). Use the Read tool there; write only in your outputs folder${outputsDir === undefined ? "" : ` (${outputsDir})`} and your memory, with the Write tool.`,
    notice: {
      kind: "shell-own-folders-unavailable",
      text: "On this environment a session started in your home folder can't use its own folders from the shell: start it in a folder inside your home, or update bubblewrap (this one lacks its 2024 security update).",
    },
  };
}

/** `moss doctor`'s line: how this machine binds a sandbox allow inside a denied folder (agent runtime 0.0.97). */
export function sandboxBindModeLine(mode: "descriptor" | "path-recheck" | null | undefined = linuxAllowBindModeHere(), platform: NodeJS.Platform = process.platform): string {
  if (mode === "descriptor") return "descriptor (bubblewrap binds each allowed folder by its descriptor)";
  if (mode === "path-recheck") return "path-recheck (a bubblewrap without the 2024 security update, --bind-fd: an allowed folder is bound by path and re-checked; one with any folder above it that a command may write is left out of the shell)";
  return platform === "linux" ? "none (no bubblewrap found)" : "not used here (macOS's Seatbelt matches each allow when it is read)";
}

/** R.3 I-4: the `.moss/` kinds a later session loads from ANY directory on its walk — the four protected
 *  item dirs and the agent definitions. */
const ANY_DEPTH_PROJECT_KINDS: readonly string[] = [...PROTECTED_ITEM_DIRS, "agents"];

/**
 * Every capability tool NOT exposed to this mode, by the name the child knows it under (its plain name
 * when it has one — the runtime also matches a deny on the old `mcp__moss__…` spelling). Belt and
 * braces: the capability servers already serve only their mode's tools (`capabilities/server.ts`), and a
 * structural filter cannot miss. The literal is pinned by the matrix test; the parity tripwire diffs
 * `CAPABILITY_TOOL_MODES` against Task 7's `MOSS_CAPABILITY_TOOLS`.
 *
 * The BUILT-IN half of each mode's surface is an ALLOWED list (the 2026-10-01 ruling) — `toolsFor`,
 * claude's own `tools` option, which also decides the `Search`/`WebSearch` complement. For chat and
 * dispatch this list ALSO names every KNOWN built-in that allowed list leaves out (`KNOWN_RUNTIME_BUILTINS`
 * minus `toolsFor`) — belt and braces, so a runtime that ignored `tools` would still deny them (the review's
 * fail-closed rule; `toolSurfaceViolations` is the other half, for a built-in nobody knew about yet).
 */
export function disallowedToolsFor(
  mode: SessionMode,
  exposure: ToolExposure = {},
  capabilityTools: Readonly<Record<string, { modes: readonly SessionMode[]; plainName?: string }>> = CAPABILITY_TOOL_MODES,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const out = Object.entries(capabilityTools)
    .filter(([, v]) => !v.modes.includes(mode))
    .map(([name, v]) => v.plainName ?? name);
  if (!scriptWorkerAvailable(platform)) out.push("Workflow");
  const allowed = toolsFor(mode, exposure);
  if (allowed !== undefined) out.push(...KNOWN_RUNTIME_BUILTINS.filter((name) => !allowed.includes(name)));
  return [...new Set(out)].sort();
}

/**
 * **Every built-in the MOSS runtime is known to offer** — the measured `init.tools` set
 * (`MOSS_ADVERTISED_TOOLS_0_0_4`, the MCP family included) plus the ones that arrived later: the web pair
 * and `Search`, `LSP`, and MOSS's own `advisor`. Only the deny-list half of the fail-closed rule reads
 * it; a built-in missing here is still caught at init (`toolSurfaceViolations`).
 */
export const KNOWN_RUNTIME_BUILTINS: readonly string[] = [...new Set([...MOSS_ADVERTISED_TOOLS_0_0_4, "WebFetch", "WebSearch", SEARCH_BUILTIN, "LSP", ...MOSS_OWN_TOOL_NAMES])].sort();

/**
 * **The fail-closed check on what a chat/dispatch child actually offers** (2026-10-01 review). `init.tools`
 * must be inside the incarnation's own allowed list (`Options.tools`), the daemon's plain-named capability
 * tools (`plainNames`), or an MCP tool (`mcp__…`). Anything else — a built-in the runtime offered although
 * `tools` left it out, i.e. a runtime that ignores the option — is returned, and the session refuses the
 * incarnation typed (`moss-session.ts`, `tool_surface_unenforced`). `[]` when `tools` is absent (code).
 */
export const CAPABILITY_PLAIN_NAMES: ReadonlySet<string> = new Set(Object.values(CAPABILITY_TOOL_MODES).flatMap((v) => (v.plainName === undefined ? [] : [v.plainName])));

export function toolSurfaceViolations(initTools: readonly string[], allowed: readonly string[] | undefined, plainNames: ReadonlySet<string>): string[] {
  if (allowed === undefined) return [];
  const ok = new Set(allowed);
  return initTools.filter((name) => !ok.has(name) && !plainNames.has(name) && !name.startsWith("mcp__"));
}

// ---------------------------------------------------------------------------------------------------------------
// Cowork (session door D2): the guest's tool surface. WIRED BEHIND THE REFUSAL: only the guest runtime supervisor
// (cowork/guest-runtime.ts) calls `coworkToolsFor`, nothing in src constructs a supervisor, and
// `session.create {mode: "cowork"}` still answers `unsupported_topology` in production. Cowork never enters
// `toolsFor` or CAPABILITY_TOOL_MODES, which stay typed for the three runnable modes.
// ---------------------------------------------------------------------------------------------------------------

/** No daemon capability server is built for a Cowork incarnation: session-profile lists every key as unbuilt in v1,
 *  and the host-query guest refuses a non-empty `mcpServers`. */
export const COWORK_CAPABILITY_SERVERS: readonly CapabilityServerKey[] = Object.freeze([]);

export interface CoworkGuestToolInputs extends CoworkToolInputs {
  /** The guest runtime profile the pinned image runs. Its cap is folded into `withheldTools`. */
  readonly profile: CoworkGuestProfile;
}

/**
 * **The ONE normalisation the prompt facts and the tool list both start from** (design 4.2): the profile's cap and
 * its Edit rule folded into `withheldTools`, and no MCP server (strict and empty; `COWORK_CAPABILITY_SERVERS`).
 * A prompt built from `{...coworkGuestToolInputs(input), ...}` names exactly the tools `coworkToolsFor(input)` offers.
 */
export function coworkGuestToolInputs(input: CoworkGuestToolInputs): CoworkToolInputs {
  const { profile, ...rest } = input;
  return { ...rest, exposure: { ...rest.exposure, mcpServers: false }, withheldTools: coworkProfileWithheldTools(profile, rest.withheldTools ?? []) };
}

/** The tools a Cowork guest incarnation is offered, sorted: `coworkOfferedTools` over the normalised inputs, so always
 *  within the profile's set. Empty until the host declares `guest-compartment`. */
export function coworkToolsFor(input: CoworkGuestToolInputs): CoworkGuestTool[] {
  // Within the profile's set by construction: the normalisation withholds every tool the profile does not carry.
  return coworkOfferedTools(coworkGuestToolInputs(input)) as CoworkGuestTool[];
}
/** A tool a Cowork guest launch can name (the profile's own set). `confinedToolVisibility` takes only these, so a stale
 *  caller passing ceiling classes or another tool name fails at compile time, not just at run time. */
export type CoworkGuestTool = CoworkGuestProfileTool;

/** The canonical live Code permission fields, shared by runtime launch and trusted host admission. */
export function codePermissionsFor(input: {
  home: string; policy: SessionApprovalPolicy; userAllow?: readonly string[]; userDeny?: readonly string[];
  persistedAllow?: readonly string[]; runHomeApplied?: boolean;
}): NonNullable<Options["permissions"]> {
  return {
    allow: [...new Set([...GLOBAL_READ_ALLOW_RULES, ...WEB_BUILTIN_ALLOW_RULES,
      ...(input.runHomeApplied === true ? [] : [...(input.userAllow ?? []), ...sdkAllowRulesFor(input.persistedAllow ?? [])])])],
    deny: permissionDenyRulesFor(input.home, input.userDeny),
    disableBypassPermissionsMode: !bypassAllowedAtSpawn(input.policy),
  };
}

/**
 * **The `Options` one MOSS session runs under.** Pure — no I/O, no clock, no `process.env` beyond
 * the explicit `baseEnv` seam — so the 3×6 matrix test can assert the whole object.
 *
 * `prompt` is deliberately NOT here: the caller passes the host prompt queue to `query()` itself
 * (P8b-6/G-15), and a session opened with anything else is unreachable by messaging.
 *
 * `brand` and `mcpServers` are deliberately NOT here either: the router's door injects both
 * (surface map §2.3 — `forwardableOptions` adds the brand when the query supplied none, and merges
 * the host's capability servers into `mcpServers`). Setting them here would fight the door.
 *
 * `allowDangerouslySkipPermissions` is set ONLY under `bypass`, because `bypassPermissions` cannot
 * be selected without it and startup refuses otherwise (§5.2). That combination also trips the
 * static `WINTER_SDK_CAN_USE_TOOL_SHADOWED` warning (§5.3), which is expected: under bypass the
 * approval bridge is mostly dead code by design, and the control-plane fence in `canUseTool` still
 * runs for the calls that do reach it.
 */
export function buildMossOptions(input: MossOptionsInput): Options {
  const options: Options = {
    // A resume names the transcript through `resume` and gets its id FROM it; a fresh start names
    // the id the child's transcript will be written under. Never both.
    ...(input.resume ? { resume: input.sessionId } : { sessionId: input.sessionId }),
    cwd: input.cwd,
    // The outputs folder becomes one of the shell's write roots (the agent SDK binds it writable). A root under the MOSS
    // home is bound by path: safe only while no sandboxed caller can rename a folder on the way (the home, `outputs/`):
    // row "no command renames or replaces the MOSS home or its outputs folder" (home-write-e2e, both bind modes;
    // driver.e2e for a bot's command).
    ...(input.outputsDir === undefined ? {} : { outputsDir: input.outputsDir }),
    // The session's OTHER working directories are the runtime's `additionalDirectories`: its own file tools at accept edits (and its shell) write freely in the
    // working directories and nowhere else (the owner's ruling of 2026-12-01: tie the file tools to the shell's write roots). The shell's roots are the cwd, the outputs
    // folder and these; naming them here makes the file tools' roots the same list. A working folder added to the running session (session.addDir/setDirs) is in neither the shell's roots nor this list until the session
    // starts again (the runtime has no setter for it today): its edits there ask on a card. A bot's RequestAccess grant is not this case: a bot's file tools are judged by MOSS's own check against the live sandbox.
    ...(input.extraDirs !== undefined && input.extraDirs.length > 0 ? { additionalDirectories: [...input.extraDirs] } : {}),
    permissionMode: permissionModeFor(input.policy),
    canUseTool: input.canUseTool,
    abortController: input.abort,
    pathToClaudeCodeExecutable: input.spawn.pathToClaudeCodeExecutable,
    env: buildChildEnv(input),
    // `stream_event` frames are emitted only under this gate (options.d.ts:195) — without it the
    // projector has no `assistant_delta` to produce and the stream is byte-identical to a session
    // before partial streaming existed.
    includePartialMessages: true,
    // Task 16 ruling (ledger:93): ON. The dispatch golden carries a child's own text, and with this
    // off a subagent's `assistant_message`/`assistant_delta` never reach the host at all (Task 11's
    // measurement) — child transcripts would be thinner on the MOSS leg than on the engine. The
    // cost is more frames per child turn, which the projector folds onto the child's threadId.
    forwardSubagentText: true,
    disallowedTools: disallowedToolsFor(
      input.mode,
      input.exaKeyPresent === undefined ? {} : { exaKeyPresent: input.exaKeyPresent },
      input.capabilityTools,
    ),
    // THE 2026-10-01 TOOL-SURFACE RULING, in three Options:
    //  - `tools` (claude's own option): chat's and dispatch's built-ins as an ALLOWED list (`toolsFor`),
    //    the search tool decided by whether an Exa key is stored. Code keeps every built-in (absent).
    //  - `toolSearchEnabled`: EVERY MCP tool starts deferred and loads through `ToolSearch` — the
    //    capability tools (but the `sessions` trio, which carry `alwaysLoad`) and every user/project/
    //    plugin server's. A provider that cannot search gets full injection (the SDK's contract), and
    //    the `tools` list still holds there.
    //  - `deferTools`: `CronList`, the one built-in the ruling defers.
    ...((): Pick<Options, "tools"> => {
      const tools = toolsFor(input.mode, input.exaKeyPresent === undefined ? {} : { exaKeyPresent: input.exaKeyPresent });
      return tools === undefined ? {} : { tools };
    })(),
    toolSearchEnabled: true,
    ...(deferToolsFor(input.mode).length > 0 ? { deferTools: deferToolsFor(input.mode) } : {}),
    // The daemon's own tools that became the runtime's: a resumed history's call, a saved rule or a hook
    // matcher under the old name keeps meaning the tool (`LEGACY_TOOL_NAMES`).
    legacyToolNames: { ...LEGACY_TOOL_NAMES },
    // No server but the daemon's own in-process ones may take a capability server's name — whatever its origin.
    ...(input.reservedMcpServerNames === undefined ? {} : { reservedMcpServerNames: [...input.reservedMcpServerNames].sort() }),
    // Batch 3 (item 2): the fixed control-plane fence PLUS `settings.permissions.deny` (today just
    // `Skill(<name>)` toggles) — see `permissionDenyRulesFor`'s own doc for why this reads
    // `input.settings` rather than the vestigial "no longer consumed" note this field used to carry.
    //
    // HIGH (fix wave, pre-merge review, finding 2a): `disableBypassPermissionsMode` (the pinned SDK's
    // own `Options.permissions` field, `protocol/config.d.ts`) is the ONE lever this leg has against
    // an agent DEFINITION's own `permissionMode: bypassPermissions` — the runtime honours a
    // definition's mode over the session's own whenever the session's is `default`/`dontAsk`/`plan`,
    // and self-sets `allowDangerouslySkipPermissions` for it, with nothing upstream of the spawn
    // fencing that off. `<home>/agents/*.md` and a trusted project's `.moss/agents/*.md` are both
    // plain files a session under `ask`/`auto`/`accept-edits` can write (see `controlPlaneDenyRules`
    // below, extended in the same fix, for the write fence — this is the SEPARATE, belt-and-suspenders
    // runtime-level clamp), so a self-authored definition could otherwise mint itself an uncarded
    // child. Disabled unless the SESSION's own policy is `bypass` — that is the one case where
    // `allowDangerouslySkipPermissions`/`permissionMode: "bypassPermissions"` is this session's own,
    // legitimate, daemon-decided top-level mode (set two lines below), and disabling the runtime's
    // ability to enter it would break that mode for the session itself, not just for a definition.
    //
    // A SPAWN-TIME fact, which is why a live switch across the bypass boundary replaces the child
    // (`session.setPolicy`, keyed on `bypassAllowedAtSpawn` — the same function used here) instead of
    // asking it: a clamped child refuses `setPermissionMode("bypassPermissions")`, and an unclamped one
    // would keep its `allowDangerouslySkipPermissions` after the user switched bypass off.
    permissions: {
      // Code mode only — see `GLOBAL_READ_ALLOW_RULES`' own doc (the tools do not exist elsewhere),
      // and `WEB_BUILTIN_ALLOW_RULES`' own doc for why the two web built-ins need a bare allow rule
      // on THIS leg (under `dontAsk` the runtime denies an unresolved call without ever calling
      // `canUseTool`, and MOSS's gate has always answered `allow` for the web class).
      //
      // …then the user's SAVED rules (`persistedAllowRulesFor` → `sdkAllowRulesFor`), code mode only:
      // they are answers to code-mode cards, chat's policy is fixed, and a dispatch card offers no rule
      // to remember (`approval-bridge.ts`'s `plainCard`) — a saved rule never reaches its runtime (the
      // daemon's own saved-rule checks, e.g. `site-policy.ts`'s dangerous-domain floor, still read them). Deny
      // still comes first in the runtime, so none of them can open the fence stated just below.
      //
      // Two consequences, DOCUMENTED rather than changed (whole-branch review minors a/b):
      //  - under `plan`, the MOSS SDK holds writes back whatever the allow list says (claude applies
      //    saved allow rules in plan mode; MOSS does not follow it there);
      //  - a DISPATCH session's children run in CODE mode, so they receive the saved rules too — the
      //    same as claude's headless mode applying its settings files' `permissions.allow`.
      // WS-21: on a run-home incarnation the SAVED rules reach the child through the run folder's own
      // settings tiers (user, trusted project, local), so only MOSS's fixed rules are stated here.
      ...(input.mode === "code" ? { allow: codePermissionsFor(input).allow } : {}),
      // Dispatch respects its policy like code (user ruling 2026-10-17), so its `dont-ask` must not lose the
      // reads and web reads code keeps under that mode: the same fixed rules, for the one read tool it HAS
      // (`Read`; Glob/Grep are not dispatch's) and the two web built-ins. Never the user's saved rules.
      ...(input.mode === "dispatch" ? { allow: [...DISPATCH_READ_ALLOW_RULES, ...WEB_BUILTIN_ALLOW_RULES] } : {}),
      deny: permissionDenyRulesFor(input.home, input.userDeny),
      disableBypassPermissionsMode: !bypassAllowedAtSpawn(input.policy),
    },
    // Spelled for the sandbox glob grammar (`childSandboxConfigFor`, C-1): the MOSS runtime reads an entry
    // holding `[` as a glob since agent SDK round 11, so the literal list under a `[`-named home or project
    // would fence nothing.
    sandbox: sessionSandbox(input),
    // Agent runtime 0.0.95 and later: this sandbox is the host's own (MOSS built it), so its `allowRead` re-opens inside its denies.
    sandboxFromHost: true,
    // Agent SDK 0.0.16 defaults a spawn to BACKGROUND (claude's own default), which means a finished
    // child re-enters the model on a turn NOBODY PUSHED — a second `system/init`, an assistant
    // stream and its own `result`, with no `user` frame. The projector opens a turn only from
    // `beginTurn` (the host's push), so such a turn would log `assistant_message`/`turn_completed`
    // with no `turn_started`, and `MossSession`'s own `inFlight`/idle-timer bookkeeping counts it
    // as the host's turn. Until the projector and the Mac transcript handle an unsolicited turn, the
    // daemon keeps the 0.0.15 shape: a spawn is foreground unless the model asks for background.
    // `run_in_background` STAYS advertised (unlike `MOSS_DISABLE_BACKGROUND_TASKS`, which would
    // withhold it), so nothing the model can ask for is taken away.
    backgroundByDefault: false,
    // The MOSS leg once passed nothing here, and in the agent SDK an ABSENT `settingSources` means
    // all three sources (`user`/`project`/`local`). MEASURED at 0.0.16, what that actually gated is FILE DISCOVERY, not
    // the settings document: `context/moss-md.ts` (MOSS.md), `context/output-styles.ts`,
    // `commands/resolver.ts` and the skills/agent-definition loaders each default to all three tiers
    // and walk `<home>` + `<cwd>/.moss/**` themselves. The SDK's settings-document cascade
    // (`packages/sdk/src/settings/resolve.ts`) exists, is tested and is pinned against claude's schema,
    // but has NO production call site at 0.0.16 — so the child was never parsing `<home>/settings.json`
    // as a settings file, and this line must not be described as stopping that.
    //
    // What it stops is a SECOND discovery pass that duplicates — and is weaker than — the daemon's own:
    // `ContextAssembler` already composes the instructions and the skill listing, `SkillStore` already
    // scans `<cwd>/.moss/skills` TRUST-GATED where the SDK's own loader is not, the agent definitions
    // arrive as `Options.agents` (trust-gated the same way), and `outputStyle` arrives resolved by name.
    // MOSS ships no slash-command surface at all, so `.moss/commands` has no daemon counterpart to
    // lose. The daemon's `Options` are the single source of a session's configuration on BOTH legs; this
    // is what makes that true rather than aspirational, and it keeps holding when that cascade is wired.
    //
    // B1 (2026-09-22) — AT 0.0.17 THAT CASCADE IS WIRED: `production-wiring.ts` now calls
    // `resolveSettingsDetailed` for every session, so a `"user"` source would make the child parse
    // `<home>/settings.json` — the DAEMON's own file, a different schema — as a settings tier and
    // enforce its `permissions`, connect its `mcpServers` and run its `hooks` a second time, beside
    // the daemon doing the same. So this stays `[]`, and the skills the old discovery would have found
    // reach the child through the one door `[]` leaves open instead: `plugins`/`skills` below
    // (`SkillStore.childSkillSurface`), which the SDK's index does not source-gate.
    //
    // WS-21 (spec §3.5): on a run-home incarnation the child reads the router-built folder as its user
    // tier — `["user"]`, the one value the router accepts beside a run home (it refuses `project` and
    // `local`, and `"user"` without a run folder). Stated, never left absent: absent means all three.
    settingSources: input.runHomeApplied === true ? ["user"] : [],
  };
  if (input.spawn.spawnClaudeCodeProcess) options.spawnClaudeCodeProcess = input.spawn.spawnClaudeCodeProcess;
  // Not in `Options` before runtime 0.0.105: the caller names it only for a runtime that takes it.
  if (input.hookShellPath !== undefined) (options as Options & { hookShellPath?: string }).hookShellPath = input.hookShellPath;
  if (input.gitProgram !== undefined) (options as Options & { gitProgram?: string }).gitProgram = input.gitProgram;
  // WS-20 (§0.1 Spawn boundary): the MOSS leg's `Options.model` is the BARE modelId, split from
  // the tag once, right here — the moss-test double is the one exception, passed through WHOLE
  // (it is not a tag at all, and splitting it would strip its own "winter-test/" identity).
  if (input.model !== undefined) {
    options.model = input.model.startsWith(MOSS_TEST_PREFIX) ? input.model : runtimeModelId(input.model);
  }
  if (input.effort !== undefined) options.effort = input.effort;
  if (input.systemPrompt !== undefined) options.systemPrompt = input.systemPrompt;
  // WS-21 (L2 fix round 1, M1): beside a run home the router REFUSES a caller's `outputStyle` (with
  // `plugins`, `skills`, `agents` and `brand` — `RUN_HOME_DECIDED_OPTIONS`); the run folder's effective
  // settings carry it.
  if (input.outputStyle !== undefined && input.runHomeApplied !== true) options.outputStyle = input.outputStyle;
  if (bypassAllowedAtSpawn(input.policy)) options.allowDangerouslySkipPermissions = true;
  if (input.hooks !== undefined) options.hooks = input.hooks;
  const provider = input.model !== undefined ? providerFor(input.model, input.home) : undefined;
  if (input.advisorModel !== undefined) {
    // Fix wave (M7): when the advisor's own target model resolves to the SAME provider as the
    // session's own model, thread the SESSION's already-resolved `authRef` onto `Options.advisor`
    // too. The pinned `@waifucave/clover-agent-sdk@0.0.6`'s own `AdvisorConfig`
    // (`protocol/config.d.ts`) has NO `connection` field at all — only `model`/`authRef` — so
    // `authRef` is the entire lever this door has, not a partial stand-in for a wider fix.
    //
    // Measured root cause (`advisor-moss-leg-e2e.test.ts`'s F2 case, gated on the REAL compiled
    // `dist/winter`): with no `authRef` at all, the advisor's own generation falls through to the
    // runtime's OWN independent "<providerId>:default" credential resolution — a SEPARATE keychain
    // read that knows nothing about whatever `input.connection` override the session itself is
    // using (a BYO/loopback `openai-compatible` endpoint, say), and on a real machine with real
    // credential material under the SAME keychain service name (`profile.ts`'s `keychainService()`,
    // shared with the user's own daily-driver install) that independent read can reach a DIFFERENT,
    // never-consented item and block on a macOS consent dialog no test harness can click through.
    // The SDK's own doc on `AdvisorConfig.authRef` ("uses the route's ref, else the target
    // provider's own keychain record") is exactly the escape hatch: an explicit, matching authRef
    // is the same credential (and therefore the same already-configured provider connection) the
    // session's own turn already resolved — never an independent, uninstructed lookup.
    //
    // D3 (2026-09-22) — THE PROVIDER IDENTITY IS THE TAG ITSELF. `advisor.model` is the FULL qualified
    // tag, never `splitTag(...).modelId`: the pinned SDK 0.0.17 resolves a `<providerId>/<model>`
    // advisor key to ITS OWN provider (`provider/slots.ts`'s qualified-key door — a full catalog key
    // passes unfiltered with its own providerId — then `session-provider.ts` builds the reviewer on
    // `config.advisor.authRef`, "the advisor's OWN authRef, never the session's"). That is exactly how
    // `WebFetch`'s digest model already runs cross-provider (`digestOptionsFor`, below). The BARE id
    // this door used to send is what made the SDK read the advisor under the SESSION's provider, which
    // is why WS-20 had to drop every cross-provider advisor — on every spawn, in the dist log, for a
    // session on deepseek with `runtimes.advisorModel: codex-oauth/gpt-5.6-sol`.
    //
    // `authRef` is the advisor's OWN provider's Keychain locator, stated explicitly for the M7 reason
    // above (the child's own fallback would resolve the BRAND's Keychain service, which is the dist
    // service even for a dev-profile daemon). A same-provider advisor gets the identical locator the
    // session's own provider carries, so that case is unchanged apart from the full tag.
    //
    // The reserved `winter-test/*` double travels whole and names no credential. Only a genuinely
    // UNROUTABLE tag — `providerFor` answers nothing for the `unstated/unstated` sentinel a hand-edited
    // settings file can carry — is dropped, logged once per spawn naming the setting.
    if (input.advisorModel.startsWith(MOSS_TEST_PREFIX)) {
      options.advisor = { model: input.advisorModel };
    } else {
      const advisorProvider = providerFor(input.advisorModel, input.home);
      if (advisorProvider !== undefined) {
        options.advisor = {
          model: input.advisorModel,
          ...(advisorProvider.authRef === undefined ? {} : { authRef: advisorProvider.authRef }),
        };
      } else {
        console.error(`runtimes.advisorModel: ${JSON.stringify(input.advisorModel)} names no provider — dropping the advisor rather than guessing which one it means`);
      }
    }
  }
  if (provider) {
    // A local server's own model names reach its runtime (2026-11-24: its live models are the ones listed,
    // `local-servers.ts`); the runtime takes an unlisted id only where the provider's catalog isn't authoritative.
    const local = isLocalServerProvider(activeCatalog(), provider.providerId) || provider.providerId === "siliconflow-cn" ? { allowUnlisted: true } : {};
    const route = tenantRoute(provider.providerId, options.model ?? "", installedModelPlugins()?.snapshot?.tenants?.[provider.providerId]);
    if (route && input.connection === undefined) {
      options.model = route.model;
      options.provider = { ...provider, connection: route.connection, allowUnlisted: route.allowUnlisted };
    } else options.provider = input.connection === undefined ? { ...provider, ...local } : { ...provider, ...local, connection: input.connection };
  }
  // P8b-36: the session's own servers, spread under their own names (see `capabilities` above).
  if (input.capabilities !== undefined) options.mcpServers = { ...input.capabilities };
  // `toolAliases` is deliberately absent (the R4 measurement: none needed in 8b — the capability
  // tools carry their own `mcp__moss__*` names under R-1, and MOSS's four default tools are
  // already bound under their built-in names by the router).
  // Item 3: empty is treated the same as absent — an EMPTY `agents: {}` is not "no agents"
  // byte-identically to a session before this field existed the way `undefined` is, so both are
  // normalized to "no key at all" here rather than leaving that distinction to every caller.
  // WS-21: on a run-home incarnation the agents, plugins and skills are the run folder's (`runHomeApplied`).
  if (input.runHomeApplied !== true && input.agents !== undefined && Object.keys(input.agents).length > 0) options.agents = { ...input.agents };
  // B1: the daemon's resolved plugin skills — see `MossOptionsInput.plugins` for the omission rule.
  if (input.runHomeApplied !== true && input.plugins !== undefined && input.plugins.length > 0) {
    options.plugins = input.plugins.map((p) => ({ ...p }));
    options.skills = [...(input.skills ?? [])];
  }
  options.web = webOptionsFor(input);
  return options;
}

/**
 * **`Options.web` — the MOSS leg's web-tool configuration** (agent SDK 0.0.17, user ruling
 * 2026-09-18). ALWAYS set on this leg, because every field of it is a decision this daemon has an
 * opinion about and the SDK's absent-means-default is a different opinion:
 *
 *  - `search.authRef` — the Exa key's Keychain LOCATOR, never the key. Omitted when none is stored,
 *    which is exactly the SDK's "anonymous-only" state: an exhausted free quota then comes back as a
 *    result saying so, never an error that ends the turn. `search.enabled` is deliberately NOT set —
 *    the backend's anonymous tier works without a key, so there is no session in which the daemon
 *    wants the tool advertised-but-dead. (The two per-call BOUNDS are left at the SDK's defaults:
 *    they are the backend's own economics, not a MOSS policy.)
 *  - `fetch.digestModel` / `fetch.authRef` — `pins.research` (see `MossOptionsInput.digestModel`).
 *  - `fetch.privateAddressPolicy` — `"ask"` in CODE and DISPATCH (a dispatch child included), `"deny"` in
 *    chat, which never prompts. Until the user ruling of 2026-10-17 ("Dispatch respects its approval
 *    mode") dispatch and a dispatch child were `"deny"` (P8b-26); now their card is raised like code's —
 *    a child's relayed to its coordinator — and auto-denied after 10 minutes when nobody typed the turn
 *    (`approval-bridge.ts`'s `dispatchCardTimeoutMs`). `WebFetch` is the only door a MOSS child has to a
 *    local service — its Bash sandbox has no network at all — so silent reach would ADD power claude's
 *    own design does not grant; a card is the consent.
 *
 *    **`"ask"` MEANS A CARD BECAUSE THE BRIDGE MAKES IT ONE** (whole-branch review B1, 2026-09-18).
 *    The runtime's private-address ask arrives at `canUseTool` with no machine-readable signal, and
 *    MOSS's gate answers the web class `allow` under every policy — so for one release this option
 *    resolved to a SILENT YES and the child reached `192.168.x.x`/`127.0.0.1`/`*.local` with no card
 *    at all. `approval-bridge.ts`'s `privateWebFetchTarget` is what makes the word true: it escalates
 *    such a call to a real card in code and dispatch (every policy but `dont-ask`, `bypass` and `plan`
 *    included) and to a typed deny in chat and under `dont-ask`. Do not read this field as self-enforcing — it is one
 *    half of a two-part arrangement.
 *  - `blockedDomains` — the dangerous-domain floor, verbatim (see `dangerousDomains`). This is an
 *    EXECUTOR-level refusal in the child, not an approval: a floor domain is refused even in code
 *    mode, where the retired daemon tool used to raise a card that could be approved once. That is
 *    the ruling ("dangerous domains are hard-blocked"), and it is the same answer chat and dispatch
 *    have always had.
 */
function webOptionsFor(input: MossOptionsInput): WebToolsConfig {
  const privateAddressPolicy = input.mode === "code" || input.mode === "dispatch" ? "ask" : "deny";
  const digest = digestOptionsFor(input);
  return {
    ...(input.exaKeyPresent === false ? {} : { search: { authRef: exaAuthRefFor(input.home) } }),
    fetch: { ...digest, privateAddressPolicy },
    blockedDomains: [...(input.dangerousDomains ?? [])],
  };
}

/** `fetch.digestModel` + its own `authRef`, or nothing at all — see `MossOptionsInput.digestModel`. */
function digestOptionsFor(input: MossOptionsInput): Pick<WebFetchConfig, "digestModel" | "authRef"> {
  const digest = input.digestModel;
  if (digest === undefined || digest === input.model) return {};
  // A `winter-test/*` digest model would be a reserved-namespace tag the child's own selection
  // refuses — and every moss-test session's pins default to the primary double anyway, which the
  // `=== input.model` check above has already dropped. Never stated.
  if (digest.startsWith(MOSS_TEST_PREFIX)) return {};
  const digestProvider = providerFor(digest, input.home);
  // A provider with no locator is dropped, NOT stated, so the digest runs on the session's own model —
  // the SDK's documented default — rather than becoming a typed refusal on every call. (`console` was
  // dropped here explicitly until the WS-23 live-gate fix: its bearer slot is named like any
  // provider's now, and the SDK adapter sends it for the `console` id.)
  if (digestProvider === undefined || digestProvider.authRef === undefined) return {};
  return { digestModel: digest, authRef: digestProvider.authRef };
}

/**
 * The Exa key as a `CredentialRef` — a LOCATOR, and the daemon never reads the value (the same rule
 * `Options.provider.authRef` follows). `service` is spelled explicitly, as it is for every provider
 * ref: the child would otherwise resolve the BRAND's Keychain service, which is the dist service even
 * for a dev-profile daemon. The SDK's tool-secret resolver accepts either a bare key string or
 * `{"kind":"api-key",…}` in that item, which is what lets this daemon keep storing Exa's key raw (as
 * `moss credentials set exa` and `moss login --exa-key` always have).
 */
function exaAuthRefFor(home: string): CredentialRef {
  return { kind: "keychain", account: EXA_API_KEY_SECRET, service: keychainService(undefined, home) };
}
