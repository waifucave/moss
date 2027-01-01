// C0 (review S1): loading core installs MOSS's process-wide provider identity (`runtime-sdk/process-identity.ts`).
export { installMossProcessIdentity } from "./runtime-sdk/process-identity";
export { startDaemon, stopOnSignals, stopWithin, STOP_BUDGET_MS, CORE_VERSION, type RunningDaemon } from "./daemon";
export { bootstrapMossDir, resolveMossHome, isDefaultMossHome } from "./moss-dir";
export { resolveEndpoint, homePipeId, isPipe, endpointPresent, WINDOWS_PIPE_PREFIX, type DaemonPlatform, type Endpoint } from "./platform/transport";
export {
  loginEnable, loginDisable, loginRemove, loginStatus, enableWouldChangeNothing, disableWouldChangeNothing, readUnit, liveLoginOsDeps, bunRunner, startDaemonThroughOs, windowsUserSid, windowsProfilePath, parseProfileImagePath, stopDaemonCleanly, stopThroughOs,
  hostExecutable, renderLaunchdPlist, renderSystemdUnit, renderSchtasksXml, schtasksFallbackProblem, loginLabel, loginUnitPath,
  systemdUnitName, schtasksTaskName, SUPERVISE_ARGS,
  superviseLoop, backoffMs, UPDATE_RESTART_EXIT_CODE,
  type LoginSpec, type LoginOsDeps, type LoginStatus, type LoginState, type Runner, type DaemonStartResult, type CleanStopResult, type CleanStopDeps,
  type SuperviseDeps, type SuperviseResult, type DaemonRun,
} from "./platform/login";
// An uninstaller's hand-over to the app that stays (`autostart refresh --leaving`) and the host's end with the engine (`autostart stop`).
export { endHostTask, existsOutside, loginRefresh } from "./platform/login";
export { FileHeld, heldWait, type HeldWait } from "./platform/rename-retry";
export { printAndOpenUrl, openerArgv, type OpenUrlDeps } from "./platform/open-url";
export {
  DaemonPair, appRestartPlan, resolveAppLauncher, appStarter, startDaemonPairSide, PAIR_DEFAULTS,
  mintAppToken, removeAppToken, writeAppStart, appTokenPath, appStartPath, APP_TOKEN_FILE, APP_START_FILE, proveDaemon, checkDaemonProof,
  type DaemonPairDeps, type DaemonPairOptions, type DaemonPairStatus, type AppLauncher, type AppStartOutcome,
  type AppExitReason, type PairStopReason, type AppStart, type RunFileDeps, type DaemonPairSide, type DaemonPairSideInput,
} from "./platform/pair";
export { callerFloorVerdict, mayBeUser, type SandboxProbe, type FloorVerdict } from "./platform/sandbox-floor";
export { MossTokens, isRefusal, type MossBinding, type HelloRefusal } from "./auth/moss-tokens";
export { resolveMossCaller, isFencedCaller, gateMossRequest, SessionProcesses, type SessionRef } from "./auth/moss-caller";
export { mossCall, requestLine, REQUEST_CAP_BYTES, REQUEST_TOO_LONG } from "./ipc/moss-client";
export { UpdateGate, UpdateRestartingRefusal, isUpdateRestarting, UPDATE_RESTARTING_MESSAGE, type BusySource, type GateVerdict } from "./update/gate";
export { type SelfUpdate } from "./update/service";
// The login start's own check: no MOSS app installed any more retires the login item (`moss-core supervise`, login-start-check.ts).
export { appPresence, isServerHome, loginCheckApplies, retireLoginItem, repointHostUnit, SERVER_RECORD, type AppPresence, type RetireResult } from "./platform/login";
export { INSTALL_MARKER, parseInstallMarker, readInstallMarker, removeInstallMarker, updatesItself, writeInstallMarker, type InstallChannel, type InstallKind, type InstallMarker } from "./update/install-marker";
export { createMossServer, MossRpcError, bridgeMethodHandlers, laneMethodHandlers, type LaneMethodHandler, type MossConn, type MossServer, type MossServerDeps, type MossHandler, type BridgeGate, type BridgeMethods, type BridgeVerdict } from "./ipc/moss";
export { linkClientServer, mountMossRemoteClients, LINK_CONN_ID_BASE, type MossRemoteClientsOptions } from "./ipc/link-clients";
export { sendCoreEvent, OWNER_SCOPED_EVENTS, type CoreEventInput, type CoreEventOptions, type CoreEventRouting } from "./ipc/core-events";
export { approvalCoreEvents } from "./approvals/core-events";
export { probePeer, peerPid, peerUid, processImage, parentPid, ancestry, sandboxProbe, socketFd, descendsFrom, spawnedByDaemon, WindowsPipePeers, type PeerFacts } from "./platform/caller-probe";
export { checkDaemonServer, type ServerCheck } from "./platform/server-check";
export { lockPipeDacl, currentUserSid, pipeDaclSddl, pipeServerIdentity, isOurDaemon, ownerOnlyPipeSddl, type PipeServerIdentity } from "./platform/win-pipe";
export { AgentJob } from "./platform/win-job";
export {
  principalNameFromSid, SANDBOX_PRINCIPAL_PREFIX, MOSS_WFP_SUBLAYER, SRT_WIN_TAG, SRT_WIN_COMMIT, SRT_WIN_PINS, SANDBOX_EXIT,
  srtWinPath, srtWinArch, launcherDigest, launcherPinned, launcherProblem, setupArgs, removeArgs, statusArgs,
  parseSrtStatus, filtersAsExpected, filtersUnreadFromHere, statusText, setupBashRefusal, elevatedFromNetSession, NET_SESSION_PROBE, setupExitMessage,
  winCallerRules, winLaunchPlan, principalResetPlan, sessionResetPlan, setupProfileSteps,
  protectedCopyPath, isProtectedCopy, profileLaunchCheck, sandboxHomeEnv,
  setDescriptionArgs, getDescriptionArgs, descriptionMatches, principalOwner, parseWhoamiSid,
  warmUpArgs, profileQueryArgs, parseProfileImagePath as sandboxProfileImagePath, startupFolders,
  mkdirArgs, removeDirArgs, claimDirArgs, icaclsDenyArgs, isTemporaryProfile,
  installerTargetSid, psEncodedArgs, knownFolderArgs,
  sessionGrantArgs, sessionGrantInput, sessionRevokeArgs, sessionForgetArgs, sessionRestoreArgs,
  installMarkerPath, formatInstallMarker, parseInstallMarker as parseSandboxInstallMarker, markerAllowsSetup, markerAllowsRemove,
  poolLockPath, createWindowsLockStore, readLeasesDirSecurity, leasesDirAccessProblem,
  sandboxLeasesDir, acquirePoolLease,
  minimalChildEnv, userStatusArgs, deleteProfileArgs, PROFILE_IN_USE_EXIT, remakeProfileArgs, endAccountProcesses, accountPids, TASKLIST_ARGS, endAccountUntilGone, netUserState, SRT_SESSIONS_RUNNING_EXIT, retryWhileBusy, escapeMember, installedPool, poolStateDir, poolStateFiles, isFreshGeneration, poolDirAclArgs, poolFileAclArgs, setUpAccountProfile, resetTaskName, registerResetTaskArgs, endResetTask, runResetTaskArgs,
  poolPrincipalName, poolSublayerGuid, sandboxPool, SANDBOX_POOL_SIZE,
  type SrtUserStatus, type SrtWfpStatus, type SandboxStatus, type SandboxStep, type WinCallerRules, type SrtWinArch,
  type PoolLockGuard, type LeaseStore, type LeasesDirSecurity,
} from "./fence/win-sandbox";
export * from "./fence/win-dcom";
export * from "./fence/win-winfsp";
export { ensureWinFsp, winfspSetupLine, winfspStatus, WINFSP_CREDIT, WINFSP_PIN, WINFSP_REPOSITORY, type WinFspSetup } from "./mount/winfsp-setup";
export * from "./fence/win-first-run";
export * from "./fence/win-uninstall";
export { waitAtGate, windowsMarks } from "./fence/win-marks";
export { homeItemLinksWin, linkAdvice } from "./fence/win-home-registry";
export { claimDaemonChildren, spawnDisclaimed, type DisclaimedProcess } from "./platform/daemon-children";
export { runEngineInstall, runEngineReset, ENGINE_INSTALL_USAGE, ENGINE_RESET_USAGE } from "./update/engine-install-command";
export { runOneCopy, oneCopyPipe, ONE_COPY_USAGE } from "./update/one-copy";
export { ENGINE_BUILD } from "./engine-build";
export { runErase, ERASE_USAGE } from "./deletion/erase-command";
export { dropMossOsItems } from "./deletion/erase-home";
export { forgetUnlockPassword } from "./screen/unlock";
export { startUnlockHelper } from "./screen/binary";
export { tombstoneProblem } from "./deletion/tombstones";
export { acquireLock, tryFileLock, AlreadyRunningError, LockHeldNoDaemonError, LockFailedError, classifyLockFailure, endpointAnswers, type Lock, type AcquireLockOptions } from "./lock";
export { resolveMossProfile, keychainService, profileDisplayName, cliCommandName, type MossProfile } from "./profile";
export {
  LEGACY_LAUNCHD_LABEL, LEGACY_HOME_DIR, LEGACY_DEV_HOME_DIR, LEGACY_HOME_ENV, LEGACY_PROFILE_ENV,
  LEGACY_TMPDIR_ENV, LEGACY_KEYCHAIN_SERVICE, LEGACY_KEYCHAIN_SERVICE_DEV, LEGACY_CLI_LINK,
  LEGACY_DEV_WRAPPER_NAMES, LEGACY_PROJECT_DIR, LEGACY_INSTRUCTIONS_FILE,
} from "./legacy-names";
export { FileSecretStore, KeychainSecretStore, type SecretStore } from "./auth/secret-store";
export { TOKEN_NAMES } from "./auth/tokens";
export { keychainUnlocked } from "./auth/keychain-ffi";
export {
  loadSettings, saveSettings, loadPermissionDirs, addLocalDir,
  REASONING_EFFORTS, setProviderModel, setReasoningEffort, setOutputStyle, setAdvisorModel, memoryEnabledFrom,
  workflowsEnabledFrom, keywordTriggerEnabledFrom,
  setMcpServerEntry, removeMcpServerEntry,
  // `moss mcp get`'s no-daemon path (`mcp-cli.ts`) needs the SAME read-door correction the RPC
  // handler already applies (`ipc/server.ts`'s `mcp.get`/`mcp.list`): which credential-shaped
  // headers `loadSettings` silently stripped from a USER-scope entry, read fresh off the raw file
  // (never off the already-stripped `Settings` value, which can no longer say what it removed).
  stripCredentialShapedMcpHeaders, readRawSettings,
  // WS-21: the runtime-facing keys live in `sdk/` now — these are their only doors (spec §4.1).
  MOVED_SETTINGS_KEYS, withoutMovedKeys, sdkAllowRules, sdkDenyRules, sdkAdditionalDirectories, sdkOutputStyle,
  sdkAutoMemory, sdkEnabledPlugins, sdkUserMcpServers, sdkLocalMcpServers, validateMcpServerEntryForWrite,
  // WS-26: `moss mcp permissions`'s no-daemon path writes and reads the same table the daemon enforces.
  setConnectorToolPermission, connectorPermissionTable,
  type Settings, type McpServerSettingsEntry,
} from "./settings";
// WS-21 (Contract C): the shared runtime home's paths and its two claude-format files.
export {
  sdkHomeFor, sdkSettingsPath, sdkGlobalConfigPath, sdkPluginsRoot, storeHomeFor, storeProjectsDir,
  SDK_PERSISTENT_ENTRIES, SDK_COMPAT_LINKS,
} from "./agent/paths";
export {
  readSdkSettings, readSdkSettingsDetailed, updateSdkSettings, readSdkGlobalConfig, readSdkGlobalConfigDetailed,
  updateSdkGlobalConfig, liveSdkSettings, liveSdkGlobalConfig, SdkFileUnreadable,
  type SdkSettingsFile, type SdkGlobalConfigFile, type SdkFileRead,
} from "./sdk-files";
export { linkedRouterSupportsRunHome, routerSupportsRunHome } from "./runtime-sdk/run-home-support";
// `moss mcp add/remove` (CLI parity with `claude mcp add/remove`): the ONE validated write door
// for either scope (`agent/mcp/mcp-write.ts`'s own header explains the reuse), plus the project
// (`.mcp.json`) file helpers that scope needs directly — that file is never daemon state / never
// RPC-routed, so the CLI reads and writes it itself with or without a daemon running.
export {
  validateMcpServerName, addUserMcpServer, removeUserMcpServer, addProjectMcpServer, removeProjectMcpServer,
  addSdkUserMcpServer, removeSdkUserMcpServer,
  removeMcpServerForgettingPermissions, renameMcpServerCarryingSettings, McpRenameRefusal,
} from "./agent/mcp/mcp-write";
export {
  readProjectMcpConfig, writeProjectMcpConfig, projectMcpConfigPath, projectMcpConfigExists,
  readRawProjectMcpConfig, writeRawProjectMcpConfig, parseProjectMcpServers,
  type ProjectMcpConfig, type ProjectMcpServerEntry, type ProjectMcpEntry,
  type ParsedProjectMcpServers, type SkippedProjectMcpServer,
} from "./agent/mcp/project-file";
export { reservedMcpServerNames } from "./capabilities/names";
// Winter Phase 8d (Task 4.3): `moss model --advisor <slug>` validates against the SAME pinned
// catalog `session.setModel`'s handler consults — the CLI runs with no live daemon/RPC for this
// command (direct settings.json read/write, `case "model"`'s own doc comment), so the STATIC
// compiled-in catalog, not a `sync.config` round trip, is the only thing it can validate against
// without one. WS-20 L4: `catalogRowsFor`'s broad alias/upstreamId matching is deleted —
// `packages/cli/src/model-cli.ts` needs the cross-lane update to `rowForTag`/`isModelTag`.
export { rowForTag } from "./runtime-sdk/provider-selection";
// WS-20: the ONE model-tag module — a model is ALWAYS a provider-qualified tag
// ("<providerId>/<modelId>") in code; nothing else may pick a provider for a bare id.
export {
  splitTag, parseModelTag, isModelTag, modelTagIsKnown, canonicalizeModelTag, tagsForSlot, facingNameToTag, facingNameOf,
  UNSTATED_TAG, MOSS_TEST_PREFIX,
  type ModelTag,
} from "./runtime-sdk/model-tag";
export { runWorkflowSubprocess } from "./workflows/subprocess-entry";
// ComputerV2 (2026-10-08): the per-session sandboxed automation worker, reached by the CLI's positional
// `__automation-worker` route — the same static-barrel shape (a dynamic import does not resolve in $bunfs).
export { runAutomationWorker, AUTOMATION_WORKER_ARG } from "./computer-use/worker/entry";
// ComputerV2: the helper's code-signature check over bun:ffi, exercised by the release gate's `__keychain-ffi-probe`.
export { processSatisfiesRequirement } from "./computer-use/helper-verify";
// WS-23: the RUNTIME's workflow worker (an embedded chat/dispatch session's Workflow tool), reached by
// the CLI's positional `__runtime-workflow-worker` route — the same static-barrel shape as above.
export { inWindowsScriptWorker, runRuntimeWorkflowWorker } from "./runtime-sdk/runtime-workflow-worker-entry";
export { RUNTIME_WORKFLOW_WORKER_ARG } from "./runtime-sdk/embedded";
// WS-27: the child side of the one-time dev Keychain transition (`scripts/dev-daemon.ts --transition`),
// reached by the CLI's positional `__dev-keychain-adopt` route.
export { runDevKeychainAdopt, DEV_KEYCHAIN_ADOPT_ARG } from "./auth/dev-keychain-transition";
// WS-27 review: the typed boot refusal when another process holds the credential migration lock too long.
export { CredentialMigrationBusy, processStartSecondsViaSysctl } from "./auth/credential-migration-lock";
// P8b-18: reached only by the CLI's static `__runtime-state-probe` argv route, which imports it
// from THIS barrel — the same shape `runWorkflowSubprocess` above uses, and the only shape that
// survives `bun build --compile` (a dynamic import keyed on a string does not resolve in $bunfs).
export { runRuntimeStateProbe, type RuntimeStateProbeResult } from "./runtime-state/probe";
export { runRuntimesProbe, type RuntimesProbeResult } from "./runtime-sdk/runtimes-probe";
// WS-23: reached only by the CLI's static `__embedded-probe` argv route (`scripts/verify-embedded-compiled.ts`).
export { runEmbeddedProbe, type EmbeddedProbeResult } from "./runtime-sdk/embedded-probe";
export { diagnoseRuntimes, type RuntimesReport } from "./runtime-sdk/runtimes-doctor";
export { toolCallsDoctorLine } from "./usage/ledger";
export { RUNTIME_BUNDLE_LAYOUT, bundleRuntimePath, parseVersionsJson, type VersionsJson, type RuntimeBundleEntry } from "./runtime-sdk/bundle-layout";
export { WorkflowRuntime, type WorkflowRuntimeDeps, type WorkflowRuntimeEvent, type WorkflowLaunch } from "./workflows/runtime";
export { WorkflowStore, userWorkflowsDir, type ResolvedWorkflow } from "./workflows/store";
export {
  deriveInstallName,
  resolvePluginTarget,
  installPluginFromDir,
  setPluginEnabled,
  missingConsents,
  buildConsentBlock,
  enableNotice,
  grantPluginConsents,
  applyFreshPluginConsent,
  stripPluginConsents,
  removePluginFromSettings,
  removePluginDir,
  type InstallPluginResult,
  type ConsentBlockPlugin,
} from "./plugins/lifecycle";
export { createProvider, OPENAI_API_KEY_SECRET, type ActiveProvider, type LiveModelSelection } from "./providers/manager";
export {
  CREDENTIAL_MATERIAL_NAMES,
  readCredentialMaterial, writeCredentialMaterial, clearCredentialMaterial,
  readOpenAiApiKey, writeOpenAiApiKey,
  migrateLegacyCredentialMaterial,
  // Phase 8d task 2.4: relocated here from the now-deleted `providers/codex-oauth.ts` — see
  // `CodexAuthStore`'s own doc comment in `auth/credential-material.ts`.
  CodexAuthStore, CODEX_SECRET_NAMES,
  type CredentialMaterial, type ApiKeyMaterial, type OauthMaterial, type BearerMaterial, type CredentialMigrationReport,
} from "./auth/credential-material";
export { runLoginFlow } from "./providers/pkce";
// P8c-10: `moss login --anthropic-key` (cli/main.ts) writes through this door.
export { writeAnthropicApiKey, ANTHROPIC_CREDENTIAL_SECRET_NAME, ANTHROPIC_CONSOLE_CREDENTIAL_SECRET_NAME, credentialInventory } from "./runtime-sdk/keychain";
// WS-19 (W19-11): `moss credentials list/set/remove` runs IN-PROCESS against the same library the
// daemon's own `credential.*` handlers call — never a second implementation, and never an RPC (the
// daemon may not be running, exactly like `moss login`).
export {
  credentialRows, setCredential, removeCredential, credentialDisplayNameFor, credentialValueRefusal,
  CredentialStoreUnavailable,
  CREDENTIAL_VALUE_MAX_CHARS,
  type CredentialRow, type CredentialDoor, type CredentialRefusal, type CredentialRefusalCode,
} from "./runtime-sdk/credentials";
export { CODEX } from "./providers/codex-config";
// WS-20 L4: `CODEX_MODELS`/`DEFAULT_CODEX_MODEL` are deleted — `packages/cli/src/model-cli.ts`
// imports them today and needs the L4 cross-lane update to `catalogRowsFor`/`isModelTag`/tags.
export { INTERNAL_PROVIDER_IDS, pinsFor, internalEligibleProviderIds, CLAUDE_FIRST_PARTY_PROVIDER_IDS } from "./settings";
// Winter Phase 10a (O7, P10a-2/6): `moss login/logout --anthropic-console` and `moss doctor`'s
// console-profile row all run IN-PROCESS against MOSS_HOME (the CLI door inherits stdio and
// drives the SDK's login directly — see console-profile-broker.ts's own header — never an RPC), so
// they reach these through the package barrel exactly like the doctor exports just below.
export { anthropicConfigDirFor, ANTHROPIC_PROFILE_NAME } from "./runtime-sdk/anthropic-paths";
export { createConsoleProfileBroker, type ConsoleProfileBroker, type AnthropicLoginHandle } from "./auth/console-profile-broker";
// Fix wave (C2): `resolveAntExecutable`/`antExecutablePath` — the SAME ladder `daemon.ts` wires its
// broker's `antExecutable` dep from (settings.runtimes.antExecutable -> $MOSS_ANT_EXECUTABLE ->
// the bundle path -> `which ant` dev-only) — reached through this barrel by BOTH CLI doors
// (`moss login/logout --anthropic-console`) so the CLI's own broker can actually refresh the
// native-provider bearer on the very first sign-in, instead of the antExecutable-less broker that
// left the CLI stuck reporting a failed refresh after a successful login.
export { resolveAntExecutable, antExecutablePath } from "./runtime-sdk/bundle-layout";
// WS-16 §15's `moss doctor` runs IN-PROCESS against MOSS_HOME — no RPC, because the whole point
// is to work when the daemon does not — so the CLI reaches these two through the package barrel.
export {
  diagnoseRuntimeState,
  callerDoctorLine,
  repairRuntimeState,
  isDaemonLockHeld,
  DAEMON_RUNNING_REFUSAL,
  diagnoseMigration,
  formatMigrationDoctorLines,
  type Finding,
  type FindingKind,
  type RepairOp,
  type RepairResult,
  type MigrationDoctorReport,
} from "./runtime-state/doctor";
export { FakeProvider } from "./agent/fake-provider";
export { ToolRegistry, type ToolDefinition, type ToolContext, type ToolOutcome } from "./agent/tools/registry";
// `registerWebTools`/`registerReadPageTool` and the research-runner types are GONE (2026-09-18, the
// web-tools ruling) — the runtime child's own `WebFetch`/`WebSearch` are the web surface on both legs.
// `WEB_SEARCH_API_KEY_SECRET` survives its tool because the CLI still needs the literal to tell a user
// how to REMOVE a Brave key they stored before the retirement (see its own doc in `agent/tools/web.ts`).
export { WEB_SEARCH_API_KEY_SECRET } from "./agent/tools/web";
export { EXA_API_KEY_SECRET } from "./agent/exa-key";
export { notifyHeadless, type OsascriptSpawnFn } from "./agent/notify-fallback";
export { TaskStore } from "./agent/task-store";
export { buildSeatbeltProfile, sandboxAvailable } from "./agent/sandbox";
export { PermissionGate, type GateDecision, type SessionApprovalPolicy } from "./agent/gate";
export { ApprovalBroker, type ApprovalOutcome } from "./agent/approvals";
export { QuestionBroker, type AskOutcome } from "./agent/questions";
export { PlanBroker, type PlanOutcome } from "./agent/plans";
export { SessionDirectories } from "./agent/dirs";
export { sessionTmpDir } from "./agent/session-tmp";
export { IMAGE_SNIFF_BYTES, imageDimensions, sniffImageMediaType } from "./agent/stage-image";
export { imageTokenNumbers, modelTextOf, substituteImageTokens } from "./sessions/model-text";
export { TrustStore } from "./agent/trust";
export { ContextAssembler, BASE_PROMPT } from "./agent/context";
export { SkillStore, type SkillMeta, type SkillResult } from "./agent/skills";
export { OutputStyleStore, BUILTIN_STYLE_NAMES } from "./agent/output-styles";
export {
  MemoryStore,
  type MemoryScope,
  type MemoryType,
  type MemoryFactMeta,
  type MemoryFact,
  type MemoryAuditLine,
  type MemoryResult,
} from "./agent/memory";
export {
  repoRootFor,
  sanitizeProjectKey,
  memoryDirFor,
  memoryDirForRecord,
  memoryProjectKeyFor,
  type MemoryDirOptions,
} from "./agent/memory-dir";
export { PluginStore, PluginManifest, type PluginInfo } from "./agent/plugins";
// WS-21 lane L4 DECISION (spec §5.2): `packages/core/src/index.ts` is nominally L3-owned
// (file-ownership table, WS-21 lane brief), but the CLI's `moss plugin`/`moss mcp` surface can
// only reach `packages/core/src/plugins/` through this one barrel — `package.json`'s own `exports`
// map is `{".": "./src/index.ts"}`, no subpath. This block is purely ADDITIVE (no existing line
// touched) and mirrors the exact pattern every other "WS-21 (Contract C):" block in this file
// already uses for the same reason. `setPluginEnabled` collides by NAME with the pre-WS-21
// `plugins/lifecycle.ts` export two lines above (a different signature, `Settings -> Settings`) —
// aliased here to keep both importable. Flagged in the lane report for L3/controller awareness.
export {
  PluginManagerError,
  addMarketplace, installPlugin, listMarketplaces, listPlugins, removeMarketplace,
  setPluginEnabled as setPluginEnabledScoped, uninstallPlugin, updateMarketplace, updatePlugin,
  type PluginManagerOptions, type PluginScope as PluginManagerScope,
  type MarketplaceInfo, type InstalledPlugin, type PluginListing,
} from "./plugins/plugin-manager";
export { installPluginFromDirectory, directoryMarketplacePluginNames } from "./plugins/lifecycle";
export { convertLegacyPlugins, convertLegacyPluginsForMigration, type ConvertLegacyPluginsResult } from "./plugins/convert-legacy";
export { BackgroundTaskRegistry, type BgDeps } from "./agent/bg-registry";
export { Compactor, SUMMARIZE_INSTRUCTION } from "./agent/compactor";
export { bashLooksSafe, BashReviewer, REVIEW_INSTRUCTION, type ReviewVerdict } from "./agent/reviewer";
export { McpManager, type McpServerStatus, type McpServerConfig } from "./agent/mcp/manager";
// WS-25 (MCP OAuth): the sign-in doors, for `moss mcp login|logout|set-secret`'s no-daemon path — the
// SAME code the daemon's `mcp.*` handlers run — and the daemon's one MCP OAuth store per Keychain service.
export { McpOAuthDoors, McpOAuthDoorRefusal, type McpOAuthDoorDeps, type ResolvedMcpServer } from "./agent/mcp/oauth-doors";
export { daemonMcpOAuthStore } from "./runtime-sdk/mcp-oauth-store";
export { WorktreeManager, type ActiveWorktree } from "./agent/worktree";
// Phase 9c Migration B (WS-16 §18) — the `moss migrate`/`moss migrate-project` CLI commands'
// only door into the migrator; see `migration/migrate-b.ts`'s own header for the module layout.
export {
  MIGRATION_B_SECRET_NAMES,
  MigrationRefused,
  isPristineHome,
  describeHomePristineness,
  legacyHomeFor,
  planMigrationB,
  readMigrationManifest,
  manifestFileState,
  manifestPath,
  resumeMigrationB,
  rollbackMigrationB,
  runMigrationB,
  type MigrationDeps,
  type MigrationEntryStatus,
  type MigrationFileEntry,
  type MigrationKeychainEntry,
  type MigrationManifest,
  type PristineCheck,
  type MigrationPlan,
  type MigrationPlanFileEntry,
} from "./migration/migrate-b";
export { LegacyKeychainSecretStore, legacyKeychainPresence, legacyKeychainServiceFor } from "./migration/legacy-keychain-store";
export {
  assertNotOtherInstallHome, otherInstallHome, OtherInstallHomeRefused, OTHER_INSTALL_HOMES, OTHER_INSTALL_KEYCHAIN_SERVICES, realPathOf,
} from "./other-installs";
export { LEGACY_IMPORTS, LEGACY_IMPORTS_OFF, legacyImportOn, type LegacyImport } from "./migration/legacy-imports";
export { DEAD_LEGACY_TOP_LEVEL_FILES, findDeadLegacyFiles, describeDeadLegacyFiles, type DeadLegacyFile } from "./migration/dead-legacy-files";
export { rekeySettings, type RekeyChange, type RekeyResult } from "./migration/rekey-settings";
// WS-21 (spec §8): Migration C and the settings split — the CLI's `moss migrate --sdk-home` and
// `moss doctor` read these; the daemon's boot hook is the other caller.
export {
  MIGRATION_C_PHASE1, MIGRATION_C_PHASE2, MigrationCRefused, finishMigrationC, isOldLayout,
  migrationCCompletePath, migrationCManifestPath, migrationCRolledBackPath, migrationCState,
  markCurrentLayout, migrationCCurrentLayoutPath, oldLayoutMarkers, ranOnRunHomeBuild, repairAgentsLink,
  planMigrationC, rollbackMigrationC, runMigrationC,
  type MigrationCManifest, type MigrationCState, type MigrationCStep,
} from "./migration/migrate-c";
export { splitSettingsToSdk, settingsSplitMarkerPath, SPLIT_KEYS, type SettingsSplitReport } from "./migration/settings-split";
export { sdkHomeDoctorLines } from "./migration/sdk-home-doctor";
export { downgradeRuntimeStateToV6, downgradeCoworkRuntimeStateToV7, CoworkDowngradeRefused, openRuntimeStateDb } from "./runtime-state/db";
// Review I5: THE local MCP/settings scope key — the CLI's `moss mcp` uses it too (lane L4).
export { localScopeKeyFor, projectScopeRootFor, projectScopeTrusted } from "./runtime-sdk/run-home-input";
export {
  ProjectMigrationRefused,
  planProjectMigration,
  runProjectMigration,
  MOSS_INSTRUCTIONS_FILE,
  MOSS_PROJECT_DIR,
  type ProjectMigrationPlan,
  type ProjectMigrationStep,
} from "./migration/project-files";

export { sandboxBindModeLine } from "./runtime-sdk/mode-options";
export { installUnhandledRejectionGuard, uninstallUnhandledRejectionGuard, unhandledErrorCount, describeUnhandledRejection } from "./unhandled-rejections";
export { installDaemonLogFile, daemonLogPathFor, DAEMON_LOG_FILE, DAEMON_LOG_MAX_BYTES, type DaemonLogFileHandle } from "./daemon-log-file";
export { MossSecretStore, openMossSecretStore, secretStoreWarning, probeSystemdCreds, systemdCredsKey, KeychainValues, EncryptedFileValues, bunVault, memoryVault, vaultKey, keyFileKey, type Vault, type ValueBackend } from "./secrets/moss-secret-store";
export * as registry from "./registry/index";
// C-M3: the real approval broker, its saved rules on disk, and the bots' approval check (INT wires them:
// `canUseTool: botApprovalCheck(broker)`, `openCard: brokerCardOpener(broker)`).
export { MossApprovalBroker, RESOLVED_KEEP_MS, RESOLVED_KEEP_MAX, type MossApprovalBrokerOptions, type RuleStore, type StoredRule, type MossApprovalRequest, UNRESOLVED_PATHS_REASON } from "./approvals/broker";
export { fileRuleStore, savedRulesPath, SAVED_RULES_VERSION } from "./approvals/rule-store";
export { botApprovalCheck, botToolRequest, effectOf as botToolEffect, isBuiltinTool, resolveSessionPath, type BotToolRequestOptions } from "./approvals/bot-check";
export { looksCredentialBearing } from "./approvals/strings";
export { readCloudJoinFiles } from "./computers/image";
export { cloudCardConfirm, cloudCardRequest, cloudCardSubject, CloudCardDesk, CLOUD_CARD_TEXT, CLOUD_PAIRED_TEXT, CLOUD_VALUE_MAX, type CloudCardOutcome, type CloudCardRequest, type CloudVmRef } from "./approvals/cloud-cards";
export { DIST_BUILD, isCompiledBinary, tlsEnvRefusal, TLS_ENV_REFUSAL_EXIT, TLS_TRUST_ENV } from "./build-kind";
export {
  bundledManifest, bundledPluginIds, bundledPluginsDir, formatBundledManifest, loadBundledManifest, measureBundledTree, readBundledFile, readBundledPlugin,
  type BundledEntry, type BundledManifest, type BundledPluginRead, type BundledRead,
} from "./bundled-plugins-dir";
export { HOST_BUNDLE_FILES, loadPrebuiltHostBundles, prebuiltHostBundles, type HostBundleTexts } from "./plugin-host/bundles";
export { accountHome, dyldRefusal, homeRefusal, rawEnvironment, testBuildStartRefusal, testKeychainRefusal } from "./startup-guard";
export { pinnedSecretsBackend, TEST_KEYCHAIN_ENV } from "./auth/login-keychain";
// C-M2 part 2: the fenced process, for INT's daemon fence (bots' Bash and hook commands under the one MossFence).
export { MossFence } from "./fence/fence";
export { runLaterNotes } from "./fence/run-later";
export { probeSandboxMode } from "./fence/linux-supervisor";
export { quarantineDoctorLines, restorePutAway, emptyPutAways, livePutAways, parseEmptyArgs, quoted, QUARANTINE_USAGE } from "./fence/quarantine-log";
export { fencedSpawner, type FencedProcessOptions } from "./fence/fenced-process";
export { hookSpawner, FENCED_SPAWN_NOT_YET, RUN_AS_USER, type DescendantEnd, type FencedRun, type FencedRunResult, type FencedSpawner } from "./fence/spawn";
export { appRequirement, MOSS_APP_IDENTIFIER, DEVELOPER_ID_CLAUSES } from "./bundled-identities";
export { auditTokenSatisfies, appPeerByRequirement, appPeerRequirement, defaultAppPeerCheck, selfSatisfies, OPENING_ENTITLEMENTS, type AppPeerCheck, type AppPeerPolicy } from "./platform/peer-signature";
export { liveFoldersStatusLine, macosHelperPath, thisComputerMountSupport } from "./mount/engine-mounts";
