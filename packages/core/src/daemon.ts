import { alertOf } from "@waifucave/moss-plugin-sdk/told";
import { ReadElements } from "./approvals/browser-words";
import { liveMounts } from "./fence/live-mounts";
import { touchesLiveFolders } from "./mount/grant-folders";
import { liveFolderTreeTools } from "./mount/live-folder-input";
import { engineMounts, linuxLauncherPair, macosHelperPath, mountSwitchOn, thisComputerMountSupport, NO_PACKAGE_LINE, realLauncherPairDeps } from "./mount/engine-mounts";
import { mountSupportHere, mountWiring, type MountWiring } from "./mount/engine-wiring";
import { combineCommandSandboxes, type CommandSandboxHook } from "./mount/command-sandbox";
import { HelperStarter } from "./mount/helper-starter";
import { MountError, type MountRequests } from "./mount/link";
import { setWindowsMountLeaser, windowsLeaser, windowsMountPieceAsync, windowsMountTreePath, WindowsStarter, winfspInstalledAsync } from "./mount/windows-mounts";
import { MountStatusTracker, mountStatusSource } from "./mount/mount-status";
import { installWinFspWithPrompt, runLinesOf } from "./mount/winfsp-setup";
import { strictestLevel } from "./contracts/approval-broker";
import { setsOwnRoutines } from "./bots/own-work";
import type { MountManager, SessionMounts } from "./mount/manager";
import { MountInvalidators } from "./mount/invalidators";
import { backfillEntryHomes, RECORDED_ENTRIES_MAX, RECORDED_LIVE_MAX, setEntryRecords } from "./mount/entry-records";
import { SocketDisks, socketDiskWanted } from "./fence/socket-disk/disks";
import { hdiutilOps } from "./fence/socket-disk/hdiutil";
import { socketDiskCommandSandbox } from "./fence/socket-disk/hook";
import { currentBootId, EngineRecords, engineRecordsPlace, setEngineRecordsDir, testRecordsDir } from "./mount/engine-records";
import { isUnitTestProcess } from "./fence/real-home-guard";
import { deniedMossHomes, setOtherMossHomes } from "./fence/mount-homes";
import { homeEraseMethods } from "./deletion/erase-rpc";
import { dropMossOsItems, ensureHomeMarker, eraseHome, takeEraseSignalAtStart, writeEraseResult, writeEraseSignal } from "./deletion/erase-home";
import { pluginToolContained, pluginToolReadOnly, pluginWebTool } from "./registry/read-only-tools";
import { bundledManifest, bundledPluginsDir, loadBundledManifest, type BundledManifest } from "./bundled-plugins-dir";
import { closeFileWritesUnder, fileWritesSettled, openFileWritesUnder } from "./file-writes";
import { SERVER_STOP_GRACE_MS } from "./plugin-host/api/outside-process";
import { BundledStageStopped, buildDevBundledPlugins, devBundledSource, stageBundledPluginsAsync, stageEvidence, placedViewOf, stagedBotChoice, stagedBundledDir, stagedManifest, type StageResult } from "./registry/bundled-stage";
import { budgetRootOf, SeenUrls } from "./approvals/seen-urls";
import { DeviceLineTold } from "./sessions/device-line";
import { replyFilesDepsFor } from "./sessions/reply-files-deps";
import { copyInputPictures, lookAtInputPictures, type InputPicturesDeps } from "./sessions/input-pictures";
import { makePreview } from "./sessions/reply-files";
import { type CommandShell, harmlessHere } from "./approvals/harmless-command";
import { openEnv } from "./fence/open-env";
import { judgesAt, openSandbox, opensAt } from "./fence/open-level";
import { OPEN_SPAWNER } from "./fence/spawn";
import { botSandboxLookOffLoop, botSandboxSettings, runLaterByName, sweepRemoteReads, type BotSandboxOptions } from "./fence/sandbox-settings";
import type { SandboxPolicy } from "./contracts/fence";
import { runtimeSocketSettings } from "./fence/runtime-sockets";
import { botPaths } from "./bots/paths";
import { syncedPause } from "./bots/gate";
import { isLocalModel, localModel, localModelNotHere, localModelWhere } from "./local-model/address";
import { withLocalModel } from "./local-model/bot-driver";
import { noInternetCard } from "./local-model/card";
import { Offline } from "./local-model/offline";
import { keptMeanwhile } from "./local-model/meanwhile";
import { keptConversation } from "./agents/heard";
import { personMessages, recordsAsTheyStand } from "./bots/messages/host";
import { TALKING_NAMES } from "./bots/messages/tools";
import { UPLOAD_TOOL } from "./bots/messages/upload";
import { LocalModelService, type LocalModelServiceOptions } from "./local-model/service";
import { setLoadingHeard } from "./local-model/loading";
import { smallSession } from "./local-model/small-session";
import { botShellWriteRoots, grantsCover, hostShellHeldFolders } from "./agents/bot-child";
import { pathFolders, pathsClassOnDisk } from "./approvals/ordinary-paths";
import { EditFolderGrants, editFolderOffer, endGrantsWhenSessionStops } from "./approvals/edit-folders";
import { ACCESS_META, ACCESS_VERSION, AccessQuestion, AppAccess, fileAccessStore, fileIconStore, phoneAccessLine, type AccessAsker } from "./approvals/app-access";
import { OwnBrowser, connectionSaid, extensionName, extensionStage, fileOwnBrowserStore, openskyPicture } from "./browser/own-browser";
import { BROWSER_CHOICE_TAKES, BlockedQuestion, BrowserChoice, BusyQuestion, FreeNotice } from "./approvals/browser-choice";
import { AccessLink, callRunsOn, partsOfPeerSession, peerSession } from "./approvals/app-access-link";
import { AtWorkList, atWorkMethods } from "./approvals/at-work";
import { ASIDE_TAKES, AsideQuestion, asideAnswer, ScreenUseList, screenUseMethods, StoppedNotice, WHO_META, whoOnScreen } from "./approvals/screen-use";
import { ownerTold } from "./browser/handback";
import { hearsWork, ofCodeWindow, ScreenWorks, screenWorksHandlers } from "./screen/works";
import { BotScreens, botScreenHandlers, LOOK_TAKES, LookNotice, privacyOf, screenEndedText, screenHeldLine, shrinkForLink, type Work } from "./screen/bot-screen";
import { viewerOf } from "./links/through-here";
import { namesScreen, ScreenLock } from "./approvals/screen-lock";
import { DisplayKeeper } from "./screen/display";
import { BoxKey } from "./identity/box-key";
import { helperLaunchReady, startDisplayHelper, startUnlockHelper } from "./screen/binary";
import { MossScreenOpener, UnlockNoted, forgetUnlockPassword } from "./screen/unlock";
import { UnlockAlways, fileUnlockHolders } from "./approvals/unlock-always";
import { UnlockCards, openPassword } from "./approvals/unlock-card";
import { questionAnswerOf, questionRequest } from "./approvals/question-card";
import { QUESTIONS_META, QuestionAsked, SystemQuestions, questionTurnOf, type QuestionAsker, type QuestionTurn } from "./approvals/system-question";
import { OpenedLast } from "./plugin-host/opened-last";
import { StartLine } from "./plugin-host/start-line";
import { keptListings } from "./runtime-sdk/turn-loop/kept-listings";
import { FarCommands } from "./tree/far-commands";
import { ConnectorTasks } from "./runtime-sdk/turn-loop/connector-tasks";
import { ConnectorSignInCards, conversationOf, takesItsCards } from "./approvals/connector-sign-in-card";
import { ConnectorSignIns } from "./agent/mcp/connector-sign-in";
import { ConnectThrough } from "./agent/mcp/connect-through";
import { ConnectorIcons } from "./plugin-host/connector-icons";
import { ownToolsApi } from "./plugin-host/own-tools";
import { triggersToStart } from "./plugin-host/trigger-services";
import { Elsewhere } from "./plugin-host/elsewhere";
import { plainNote } from "./plugin-host/card-yes";
import type { McpOAuthDoors } from "./agent/mcp/oauth-doors";
import { GET_FILE_TOOL } from "./sessions/get-file-tool";
import { REQUEST_ACCESS_TOOL, requestAccessTool, type RequestAccessDeps } from "./approvals/request-access";
import { stoppedWrites } from "./approvals/stopped-writes";
import { SandboxGrants } from "./approvals/sandbox-grants";
import { outsideFolderVerdict } from "./approvals/outside-folders";
import { shellGrantWatch } from "./approvals/shell-grant-watch";
import { createCoworkSessionDeletionHook, CoworkWorkspaceEvents } from "./cowork/workspace-events";
import { createMacCoworkHost } from "./cowork/mac-host";
import { coworkNativeProductionEnvironment } from "./cowork/native-activation";
import { createCoworkNativeWiring, type CoworkNativeWiring, type CoworkNativeWiringOptions } from "./cowork/native-wiring";
import { CoworkRepository } from "./cowork/repository";
import { CoworkWorkspaceService, type CoworkHostPorts } from "./cowork/service";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { readFile as readSettingsFile } from "node:fs/promises";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { launchApp } from "./host/world";
import { DIST_BUILD, isCompiledBinary, missingProcessHolder } from "./build-kind";
import { devCopyHostBundle, engineAbout, isDevCopy } from "./dev-copy";
import { randomBytes, randomUUID } from "node:crypto";
import { bootstrapMossDirLater, resolveMossHome, isDefaultMossHome } from "./moss-dir";
import { assertNotOtherInstallHome, realPathOf } from "./other-installs";
import { installMossProcessIdentity } from "./runtime-sdk/process-identity";
import { acquireLock, type Lock } from "./lock";
import { keychainService, profileFeatures, resolveMossProfile } from "./profile";
import { describeHomePristineness, planMigrationB, runMigrationB, MigrationRefused } from "./migration/migrate-b";
import { inspectCoworkSource } from "./migration/cowork-exclusion";
import { markFresh } from "./migration/old-home/choice";
import { oldEngineAlive } from "./migration/old-home/alive";
import { oldHomeFor } from "./migration/old-home/locate";
import { runOldHomeOffer, type OfferDeps } from "./migration/old-home/offer";
import { applyStagedCopy } from "./migration/old-home/swap";
import { manifestFileState, manifestPath } from "./migration/manifest";
import { TOKEN_NAMES, TokenAuthority } from "./auth/tokens";
import { ensureTokensOrWait } from "./secrets/boot-tokens";
import { asRecheck, markBoot, reopenBackoff } from "./secrets/keyring-ask";
import { appTokenAclBootTrust, migrateAppTokenAcl, prepareAppTokenAccess, recoverAppTokenShadows, type AppTokenAccess, type AppTokenKeychain, type AppTokenTrust } from "./auth/app-token-acl";
import { applicationPathsForBundleId, keychainUnlocked, withKeychainUserInteractionDisabled } from "./auth/keychain-ffi";
import { loginKeychain } from "./auth/login-keychain";
import { CredentialMigrationBusy } from "./auth/credential-migration-lock";
import { beginKeychainPass, finishCredentialPass, type KeychainPass } from "./auth/keychain-boot";
import { daemonSecretStore, type SecretStore } from "./auth/secret-store";
import { guardBunSecrets, underTest } from "./auth/test-isolation";
import { migrateLegacyCredentialMaterial } from "./auth/credential-material";
import { SessionStore } from "./sessions/store";
import { SessionHub } from "./sessions/hub";
import { APP_ACCESS_LABEL } from "./sessions/wire";
import { isUnrunnableStoredMode } from "./sessions/session-mode";
import { CallThreads } from "./sessions/call-threads";
import { reapEmptySessions } from "./sessions/reaper";
import { ensureOutdir, outdirPath } from "./sessions/outdir";
import { placeHeld } from "./computers/held-files";
import { toolSpends } from "./usage/counter";
import { isPictureName } from "./sessions/reply-files";
import { showFiles } from "./sessions/send-file-tool";
import { writeDiff, type DiffHeader } from "./diffs/store";
import type { ActivityDeriver, SessionSignalsDeriver } from "./sessions/activity";
import { startIpcServer, type InternalSessionCreator, type IpcServer, type IpcServerOptions } from "./ipc/server";
import { MossFence } from "./fence/fence";
import { sessionSockets } from "./fence/socket-table";
import { grantFiles, pluginGrantMethods, PluginGrants } from "./fence/plugin-grants";
import { closeAllPiecedWrites, dropPluginPiecedWrites, usePiecedRecord } from "./files-pieced/pieced";
import { toolPermissionTools } from "./settings-list/tool-change";
import { dropPluginServers, migrateBrowserPermission, noteFirstListing, pruneDroppedTools, toolPermissionMethods, toolSettingFor } from "./approvals/tool-permissions";
import { connectorsWithoutTools, permissionOf } from "./approvals/connector-tools";
import { EngineToolSettings, LoadsForgotten } from "./approvals/tool-settings";
import { createMossServer, isCodeWindow, laneMethodHandlers, MossRpcError, personMethods, type MossConn, type MossHandler, type MossServer } from "./ipc/moss";
import { placeWindow, showSetupStep } from "./ipc/program-opener";
import { activityMossHandlers } from "./activity/api";
import { ActivityTracker } from "./activity/derive";
import { EngineActivityFeed } from "./activity/feed";
import { browserPictureBridge, type TabFrames } from "./browser/picture-bridge";
import { pictureWindowHandlers, type PictureSessions } from "./pictures/api";
import { wireFeedEvents } from "./pictures/events";
import { EngineLivePictures } from "./pictures/live-pictures";
import { APP_RENDER_FEATURE, APP_RENDER_TIMEOUT_MS, appCaptureHandler, appOpenHandlers } from "./ipc/app-capture";
import type { AppPeerPolicy } from "./platform/peer-signature";
import { archiveMethods, oldCodeSessions } from "./sessions/archive-rpc";
import { planReadings, usagePlansMethods } from "./usage/rpc";
import { Telemetry } from "./telemetry";
import { whyNotNow as postponeReporting } from "./local-model/moment";
import { sessionMeter, unseenThinking } from "./usage/answer-speed";
import { sessionToolCount } from "./usage/tool-calls";
import { EngineNoticeStore } from "./engine-notices/store";
import { noticeAudience, noticeMethods } from "./engine-notices/rpc";
import { homeItemsNoticesWin } from "./fence/win-home-registry";
import { windowsPortsNotice } from "./fence/win-ports-notice";
import { elevatedGate, windowsMarks } from "./fence/win-marks";
import { FirstRunService, REPAIR_WAITING_KIND, REPAIR_WAITING_TEXT, promptStart, realFirstRunFacts } from "./fence/win-first-run";
import { firstRunMethods } from "./fence/win-first-run-methods";
import { cliPathHandler, passwdShell, powershellUserPath } from "./cli-path";
import { cliPathMethods } from "./cli-path/methods";
import { userRegistry } from "./platform/user-registry";
import { currentUserSid } from "./platform/win-pipe";
import { projectDenyRules } from "./fence/win-project-rules";
import { cardMethods } from "./approvals/card-methods";
import { ProgramKeyTable } from "./surfaces/program-keys";
import { cardPressGate, routeBrokerCards } from "./surfaces/routing";
import { programKeyMethods } from "./surfaces/rpc";
import { lateAgentMethods, movedThere, recentFolders, startedThere } from "./agents/rpc";
import { AcpAgentBackend } from "./agents/backend";
import { agentSessionListing } from "./agents/model-list";
import { selectableOptions } from "./agents/session-options";
import { EngineAgentStartOptions, FileRecentStore } from "./agents/start-options";
import { BackendLooks } from "./agents/backend-look";
import { EngineBackendIcons } from "./agents/backend-icons";
import { MOSS_CODE_COLOR, MOSS_CODE_ICON, MOSS_CODE_ICON_DARK } from "./agents/moss-code/look";
import { MOSS_CODE_ID } from "./agents/moss-code/backend";
import { commandMethods } from "./registry/commands";
import { grantsInForce, RUNNING_STATES } from "./contracts/plugin-registry";
import { MossTokens } from "./auth/moss-tokens";
import { SessionProcesses } from "./auth/moss-caller";
import { runHelper } from "./fence/win-profile";
import { startDaemonPairSide, type DaemonPairSide } from "./platform/pair/daemon-side";
import { writeHarnessTokenFile } from "./platform/pair/run-files";
import { bunRunner } from "./platform/login/live";

/** The test-marked build's label (scripts/test-build.ts): `false` in every real build, a string only in a test one. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;
import { claimDaemonChildren } from "./platform/daemon-children";
import { MossSecretStore, KeychainValues, memoryVault, openMossSecretStore, secretStoreWarning } from "./secrets/moss-secret-store";
import { drainPrivateWrites, privateWritesInFlight } from "./secrets/private-file";
import { defaultDeviceName, openOnBroker, startDaemonLinks, type DaemonLinks, type DaemonLinksInput } from "./ipc/device-links";
import { testBuildLinks } from "./ipc/test-build-links";
import { mailRelaysOf, PluginRelayMailbox } from "./sync/relay-mailbox";
import { botApprovalCheck, botPathsJudge, botToolRequest, fileToolCheckOptions, type BundledToolKind } from "./approvals/bot-check";
import { makeBrowserAttachGate } from "./approvals/browser-attach-gate";
import { judgedAt } from "./approvals/unasked";
import { deferredCommands, type ApprovedRuns, type DeferredCommands } from "./bots/deferred-commands";
import { APPROVED_RUN_MAX_MS, approvedRunFence, approvedRunner } from "./bots/approved-run";
import { heldChangeNotice, putAwayNotice } from "./fence/quarantine-log";
import { builtCopy } from "./approvals/bundled-tools";
import { sendMessageTarget } from "./bots/tools";
import { PluginContacts } from "./sessions/plugin-contacts";
import { servedSession } from "./sessions/plugin-serves";
import type { BotSessionContext } from "./bots/service";
import type { KeptFiles } from "./sessions/kept-files";
import { answerKeyMethods, brokerCardOpener } from "./devices/rpc";
import { proposalMethods, SessionProposals } from "./sessions/proposals";
import { mayStartSessions } from "./contracts/device-registry";
import type { FileDeviceRegistry } from "./devices/registry";
import { PeerFilesKeeper } from "./bots/peer-files";
import { agentDefinitionOf, GLOSSARY_TOOL_NAME, stillAfterWait } from "./runtime-sdk/turn-loop/glossary";
import { partsServe } from "./runtime-sdk/turn-loop/only-backends";
import { AgentStarts, agentStartPolicy, type AgentStartPolicyOptions } from "./agents/start-policy";
import { computerNameFor } from "./devices/registry";
import { joinCloudComputerUntilPaired } from "./computers/cloud-join";
import { askBeforeProviderGoes } from "./computers/cloud-point";
import { FileCloudStateStore } from "./computers/cloud";
import { readCloudJoinFiles } from "./computers/image";
import { clearPluginTemp } from "./plugin-host/plugin-tmp-clear";
import { startPluginHost, type DaemonPluginHost, type MainHere } from "./plugin-host/daemon-host";
import { pluginBotSettings } from "./bots/plugin-bot-settings";
import { appearancePlugins, manifestIconOf, pluginUi } from "./plugin-host/ui";
import { registryEvents } from "./plugin-host/registry-events";
import { phoneSpeakers, planSender, simulatorOffer } from "./plugin-host/offers";
import { uiLanguage, uiSettingsMethods } from "./plugin-host/ui-settings";
import { LooseCards } from "./notify/loose-cards";
import { PhoneAlerts } from "./notify/phone-push";
import type { PhonePush } from "@waifucave/moss-protocol";
import { CoreNotices, mayTellPerson } from "./notify/core-updates";
import { DeskNotices, deskLevelFrom } from "./notify/desk-notices";
import { LeftNotices } from "./notify/left-notices";
import { notifyLayerMethods, notifyMuteMethods, NotifyService } from "./notify/service";
import { beforePluginsOpen, completePendingRemovals, PLUGIN_METHOD_NAMES, pluginRegistryMethods, removeForSync, type ComponentInstallDoor, type PersonInstallDoor } from "./plugin-host/registry-methods";
import { refuseWhileUpdating } from "./bots/update-gate";
import { TakeOver, takeOverMethods } from "./take-over/service";
import { talkApi, talkMethods } from "./talks/doors";
import { phoneTalkMethods } from "./talks/phone";
import { phoneSimulatorMethods } from "./sessions/phone-simulator";
import { pluginPanelMethods } from "./browser/plugin-panels";
import { placeOf, Talks } from "./talks/service";
import { pluginsInstallApi } from "./plugin-host/api/install";
import { modelApi } from "./plugin-host/api/model";
import type { MethodContext, MethodHandler } from "./rpc/handler";
import { pluginSettingsMethods } from "./plugin-host/api/settings";
import { commandListMethods } from "./commands/views";
import { ActiveNotices } from "./registry/active-one";
import { GlossaryIndex, glossaryMethods } from "./glossary";
import { appTabPort } from "./browser/app-port";
import { startHostSupervision, type HostSupervision } from "./host/engine";
import { hostOwnsScreen } from "./host/mounts";
import { pagesOwner } from "./host/tab-frames";
import { browserCallerOf } from "./browser/service";
import { noteCheckedHost } from "./browser/checked-hosts";
import { hearsTabsOf } from "./browser/rpc-handlers";
import type { HelperLauncher } from "./registry/plugin-helper";
import { desktopSessionFrom, readDesktopSession, RemoteHubPorts, screenPartApp, screenStreamOffer } from "./screen";
import { streamWindowHandlers } from "./streams/window-door";
import { lateAgentDoors, lateApprovalBroker, pluginOkTicks, refuseUntilApprovals, startDaemonParts, type DaemonAgents, type DaemonAgentsInput, type DaemonBotsInput, type DaemonParts, type DaemonPartsInput } from "./daemon-parts";
import { DeviceKey } from "./identity/device-key";
import { copiesOwed, takeNewKey } from "./devices/new-key";
import { getOrCreateSecret, type SecretStore as ContractSecretStore } from "./contracts/secret-store";
import { createHash as createDeviceHash } from "node:crypto";
import { startKeySync, type DeviceLinks } from "./links/node";
import { OneDoor, pagesWhere } from "./links/one-door";
import { SESSIONS_CALLS } from "./agents/bridge/sessions";
import { ROUTINES_CALLS } from "./agents/bridge/routines";
import type { SessionTurn } from "./agents/manager";
import { dangerousUrlMatch, SHIPPED_DANGEROUS_DOMAINS } from "./agent/dangerous-domains";
import { readJsonFile, watchUnsaved, writeJsonFile } from "./devices/json-file";
import { lateKeyOrigins, notifyingSecretStore, type KeySync } from "./sync/keys";
import type { KeyOrigins } from "./sync/key-origin";
import { pluginSignInsOf } from "./sync/key-items";
import { computerDeviceOf, startPluginListSync, syncComputerNames, type PluginListSync } from "./sync/plugins";
import type { ComputerNode } from "./computers/node";
import type { BotSide, BotSideOptions } from "./bots/wiring";
import { sessionListMethod } from "./bots/rpc";
import { installStagingDir, sweepInstallStages } from "./registry/install-folder";
import { PluginSecretFiles } from "./registry/secret-files";
import { pluginStdioPrepare, reapStdioMcpLeftovers, StdioMcpLauncher, stdioMcpRecordsDir, stdioStderrLog } from "./computers/stdio-mcp";
import { filePluginSettings } from "./plugin-host/api/settings";
import { startSettingsSync, type SettingsSync } from "./sync/settings";
import { startIconSync, type IconSync } from "./sync/icons";
import { SessionIcons, sessionIconsPath } from "./sessions/session-icons";
import { projectMethods } from "./projects/rpc";
import { codeRoutineMethods } from "./code-routines/rpc";
import { projectsPath, ProjectStore } from "./projects/store";
import { projectSuggester } from "./projects/suggest";
import { waitingLine } from "./registry/waits";
import { startProjectSync, type ProjectSync } from "./projects/sync";
import { personGh } from "./sessions/work/github";
import { startBotSync, type BotSync } from "./sync/bots";
import { PluginReviews } from "./registry/plugin-review";
import { pluginDataFolder } from "./plugin-host/paths";
import { crashNotices } from "./plugin-host/crash-notice";
import { openPluginRegistry, registryMacKey, RegistryOpenStopped, type OpenedRegistry } from "./registry/open";
import { PluginWorkshop } from "./registry/workshop";
import { plainText } from "./bots/service";
import { ClientBuilds } from "./registry/client-builds";
import { type BotDriverDeps, botDriverFactory, botFileFence, botSandbox, withBotKeyReads, withSecretReads } from "./runtime-sdk/turn-loop/driver";
import { livePersonReads, watchPersonReads } from "./fence/person-reads-live";
import { personReadDeniedForGrant, type PersonReadRules } from "./fence/person-reads";
import { fencedSpawner } from "./fence/fenced-process";
import { WIN_SHELL_BACKGROUND_ENGINE, WIN_SHELL_BACKGROUND_PER_SESSION, answerWindowsTask, endWindowsBackgroundOf, endWindowsBackgroundOn, windowsBackgroundCount, windowsBackgroundOf, windowsShellTools } from "./fence/win-shell-tools";
import { commandsNowEnd, forgetKeptWriteGrants, holdCommandsForSetup, onCommandsWaitingForSetup, onUndeniedCredential, setSharedPersonReads, windowsDeps, windowsSessionEnded } from "./fence/win-fenced";
import { undeniedCredentialNotice } from "./fence/win-credential-notice";
import { botCoreTools } from "./runtime-sdk/turn-loop/wiring";
import { defaultTreeRoot } from "./tree/root";
import { hostOs } from "./tree/names";
import { treePathFor } from "./tree/tools";
import { shellModeOf } from "./tree/route";
import { environmentIdOf, attachedPhoneName, COMPUTER_TOOL_NAMES } from "./tree/computer-tools";
import { VisitingSessions } from "./browser/visitors";
import { homedir, tmpdir } from "node:os";
import { machineName } from "./platform/machine-name";
import { SystemClock } from "./clock/system-clock";
import { DispatchChildren } from "./agent/dispatch-children";
import { SessionMessaging } from "./agent/session-messaging";
import { samplePage } from "./mcp-apps/sample";
import { McpAppsService, type AppSite } from "./mcp-apps/service";
import { pageResult, type PageResult } from "./mcp-apps/bridge";
import { KeptPages, secretParts } from "./mcp-apps/kept";
import type { UiResourceContent } from "./mcp-apps/resource";
import { loggedCall } from "./agents/page-again";
import { mcpAppMethods } from "./mcp-apps/methods";
import { botPageAgain, type PageCall } from "./mcp-apps/again";
import { readProviders, SetupService, setupMethods } from "./setup-state";
import { AllowanceWait, withAllowanceWait } from "./allowance-wait";
import { BotWarnings } from "./bots/warnings";
import { compactionPolicyFor } from "./sessions/compaction";
import { RetentionOffer, retentionCard, withRetentionOffer } from "./model-retention";
import { movedOn, movedText, withEndedModels } from "./model-ended";
import { defaultEffortFor, providerOfTag, recommended, setNoDefaultModelContext, movedDefault } from "./default-model";
import { fullestWindow, planSourceOf } from "./agents/many-agents";
import { personZone, pinZone, reportZone } from "./routines/person-zone";
import { explicitInternalRolePin, internalRoleEffectiveTag, roleEffortFor, modelRoleInfo, setModelRole, clearProviderModel, attachedPointerFrom, browserProxyAddressFrom, browserProxyFrom, agentsPerBotFrom, helperLimitFrom, reviewWayFrom, statusLabelsFrom, relayChoiceFrom, sidecarRelayOf, loadSettings, saveSettings, describeInternalJobModels, setupDismissedFrom, appsWhileLockedFrom, localModelEnabledFrom, localModelFilesFrom, routinesOfflineFrom, whenOfflineFrom, providerBaseUrlFor, loadPermissionDirs, effortRefusalFor, hooksEnabledFrom, lspAutoDiagnosticsEnabledFrom, cleanerEnabledFrom, retiredRuntimeSettingKeys, winterLegDisabledKeys, mossOptionsFromSettings, ownProviderFor, pinsFor, stdioMcpServersFor, computerUseEnabledFrom, computerUseLegacyComputerFrom, lspEnabledFrom, sdkAllowRules, sdkAutoMemory, sdkLocalMcpServers, sdkOutputStyle, sdkUserMcpServers, liveSettingsView, computersModeFrom, scriptToolFrom, toolTypeFrom, type Settings, defaultMovedFrom } from "./settings";
import { ProjectSettingsResolver } from "./project-settings";
import { memoryDirFor, globalMemoryDirFor, assistantMemoryDirFor, memoryProjectKeyFor } from "./agent/memory-dir";
import { migrateMemoryStore } from "./agent/memory-migrate";
import { internalModelFor, internalRoleEffortFor } from "./providers/manager";
import { createInternalProviderView, staticInternalProviderView, type InternalProviderView } from "./providers/internal-view";
import { createInternalRouter, isInternalRefusal, staticInternalRouter, type InternalRouter } from "./providers/internal-router";
import type { Provider } from "./providers/types";
import { QuotaManager } from "./providers/quota";
import { RoleHealthRegistry, recordDispatchOutcome, type SubscriptionQuotaSource } from "./providers/role-health";
import { ToolRegistry } from "./agent/tools/registry";
import { WorkflowRuntime } from "./workflows/runtime";
import { WorkflowStore } from "./workflows/store";
import { MemoryStore } from "./agent/memory";
import { registerComputerTool } from "./agent/tools/computer";
import { ComputerUseService } from "./agent/computer-use";
import { StatusLabels } from "./sessions/status-labels";
import { mossLabelWriter, mossLightWriter, mossSessionTitles, SessionTitler } from "./agent/titles";
import { McpManager } from "./agent/mcp/manager";
import { daemonConnectorSource } from "./agent/mcp/connector-source";
import { notifyHeadless } from "./agent/notify-fallback";
import { LspManager } from "./agent/lsp/manager";
import { PermissionGate, type SessionApprovalPolicy } from "./agent/gate";
import { PermissionRules } from "./agent/permission-rules";
import { ApprovedProjectRules } from "./agent/approved-project-rules";
import { sdkGlobalConfigPath, sdkHomeFor, sdkSettingsPath, trustRecordFile } from "./agent/paths";
import { forgetSdkFile, liveSdkGlobalConfig, liveSdkSettings, readSdkGlobalConfigDetailed, readSdkSettingsDetailed, updateSdkSettings } from "./sdk-files";
import { ApprovalBroker } from "./agent/approvals";
import { UpdateGate } from "./update/gate";
import { acceptUpdateExit, updateHandlers, type SelfUpdate } from "./update/service";
import { UnsavedHolds, unsavedHoldHandlers } from "./update/unsaved-hold";
import { readInstallMarker } from "./update/install-marker";
import { EngineReleaseHome } from "./update/release-home";
import { ENGINE_BUILD } from "./engine-build";
import { defaultPlace, ReleaseService, releaseHandlers } from "./update/release-service";
import { UPDATE_RESTART_EXIT_CODE } from "./platform/login/supervise";
import { appPeerRequirement } from "./platform/peer-signature";
import { DEVELOPER_ID_CLAUSES } from "./bundled-identities";
import { AGENTS_METHODS, BROWSER_METHODS, SCREEN_METHODS, SESSIONS_METHODS, APP_ACCESS_FOREGROUND, APP_ACCESS_OWN_BROWSER, SemverVersion, SETTINGS_LIST_FEATURE, SETTINGS_SECRET_FEATURE, SETTINGS_LIST_METHODS, UNSAVED_HOLD_FEATURE, PRIVATE_CHATS_FEATURE } from "@waifucave/moss-protocol";
import { SecretPrompts } from "./settings-list/secret-prompts";
import { privateCommand, secretsTool } from "./settings-list/secrets-tool";
import { fencedPath } from "./computers/fenced-executor";
import { aboutSession, environmentNames, type EnvironmentNames } from "./tree/environment-names";
import { managesSettings, settingsAtAttachment, settingsTools, type SettingsTools } from "./settings-list/bot-tools";
import { readRuleMethods, readRules, setReadRule } from "./settings-list/reads";
import { ProjectTexts, projectTextMethods } from "./agents/moss-code/project-texts";
import { BRANCH_PREFIX, branchPrefixOf } from "./agents/places";
import { isOpenskyRow } from "./approvals/opensky-rows";
import { settingsListMethods } from "./settings-list/rpc";
import { settingsListWiring } from "./settings-list/wiring";
import { deviceRelayMethods } from "./devices/relay";
import { ElicitationBroker } from "./runtime-sdk/url-elicitation";
import { QuestionBroker } from "./agent/questions";
import { createPersistedChildren, type AgentRegistry } from "./agent/bg-agent-registry";
import { createChildrenRpc } from "./runtime-sdk/children-rpc";
import type { EngineSignals } from "./ipc/server";
import { realpathSync as realpathForGrant } from "node:fs";
import { resolve as resolveForGrant, sep as pathSep } from "node:path";
import { OutputStyleStore } from "./agent/output-styles";
import { Dreamer } from "./agent/dreamer";
import { SessionCleaner } from "./sessions/cleaner";
import { pickerModels } from "./ipc/picker-models";
import { ANTHROPIC_CONSOLE_CREDENTIAL_SECRET_NAME, credentialPresenceFrom } from "./runtime-sdk/keychain";
import { createMemoryMcpOAuthStore, mcpOAuthTokenAccount, type McpOAuthStore } from "@waifucave/clover-agent-runtime/mcp-auth";
import { oauthMaterialGrant, SignInGate, signInMethods, startSignInSync, type SignInSync } from "./sync/refresher";
import { notifyingMcpStore } from "./sync/sign-ins";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { runtimeVersionForGate } from "./runtime-sdk/versions";
import { sessionNetworksFor } from "./fence/session-network";
import { CREDENTIAL_MATERIAL_NAMES } from "./auth/credential-material";
import { credentialStoreOverSecretStore } from "./providers/credential-store";
import { CODEX } from "./providers/codex-config";
import { daemonMcpOAuthStore } from "./runtime-sdk/mcp-oauth-store";
import { splitTag, type ModelTag } from "./runtime-sdk/model-tag";
import { SessionDirectories } from "./agent/dirs";
import { TrustStore } from "./agent/trust";
import { ContextAssembler } from "./agent/context";
import { SkillStore } from "./agent/skills";
import { loadProjectAgentDefinitions } from "./agent/agent-definitions";
import { SupportedAgentsCache } from "./agent/supported-agents-cache";
import { BackgroundTaskRegistry } from "./agent/bg-registry";
import { sessionTmpDir } from "./agent/session-tmp";
import { PluginStore, pluginSpawnEligible } from "./agent/plugins";
import { PluginSupervisor } from "./plugins/supervisor";
import { PluginContribRegistry } from "./plugins/contrib";
import { HookRegistry, HookFacade } from "./plugins/hook-registry";
import { HookRunner } from "./plugins/hook-runner";
import { parseMcpToolName } from "./computers/mcp";
import { pluginFenceAvailable } from "./registry/plugin-fence";
import { lockPluginRunFolder, pluginBunForStart, pluginRunFilesReady, verifyPluginBun, isTestKeychainService, type PluginRunGuard } from "./registry/plugin-run";
import { wrapperOpensNetwork } from "./registry/wrap";
import { wrapperReads } from "./registry/wrap-reads";
import { BashReviewer } from "./agent/reviewer";
import { reviewerMethods } from "./approvals/reviewer-methods";
import { UsagePricer } from "./usage/pricing";
import { AuditLog } from "./peripheral/audit";
import { PeripheralBroker, type PeripheralClass } from "./peripheral/broker";
import { ProviderLink } from "./peripheral/provider-link";
import { HardwareBroker } from "./peripheral/hardware";
import { PanelCommandRegistry } from "./panel/commands";
import { foldPanelTabs } from "./panel/store";
import { mintPanelTab } from "./panel/open-tab";
import { openRoutineStore } from "./routines/store";
import { RoutineAuditLog } from "./routines/audit";
import { makeApply } from "./settings-apply";
import { SettingsWatcher, watchViaParentDir } from "./settings-watcher";
import { advanceAuthorityRevision, authorityRevision } from "./authority-revision";
import { startRuntimeState, runtimeStateOnline, type DaemonRuntimeState } from "./runtime-state/wiring";
import { restampStep } from "./runtime-state/recovery";
import { createWinterRuntimeSdk, describeLoadError, type WinterRuntimeSdk } from "./runtime-sdk/create";
import { createEmbeddedSessionHost, embeddedVersionCheck, EMBEDDED_SHUTDOWN_BUDGET_MS, type EmbeddedSessionHost, type EmbeddedSessionHostDeps } from "./runtime-sdk/embedded";
import { createConsoleProfileBroker } from "./auth/console-profile-broker";
import { resolveAntExecutable } from "./runtime-sdk/bundle-layout";
import { attachedFacetFor, parkRecoveredSessions } from "./runtime-sdk/messaging";
import { startModelPlugins, type StartModelPluginsOptions, type StartedModelPlugins } from "./runtime-sdk/model-plugins/start";
import { accountTokenSource } from "./identity/account-tokens";
import { userEndpointOf } from "./runtime-sdk/model-plugins/user-endpoint";
import { createOAuthRenewal } from "./runtime-sdk/model-plugins/oauth-renewal";
import { trustedTitleName } from "./approvals/title-name";
import { isBundledMoss } from "./runtime-sdk/model-plugins/load";
import { createHostCredentialBroker, type ProviderRefresher } from "./runtime-sdk/host-credentials";
import { botApprovalsFrom, botProviderFill } from "./runtime-sdk/turn-loop/provider-fill";
import { ContractError } from "./contracts/common";
import { agentHookSource, pluginHooks, type TurnHooks } from "./runtime-sdk/turn-loop/hooks";
import { pluginHookSpawner } from "./runtime-sdk/turn-loop/plugin-hook-spawn";
import { MCP_FIRST_LISTING_WAIT_MS, MCP_RELIST_DEBOUNCE_MS, PluginMcp, hostServersOf, localMcpRunner, serversNamingSetting, type PluginMcpOptions } from "./runtime-sdk/turn-loop/plugin-mcp";
import { agentBackendOf, agentPageAgain, agentPageEntries, agentToolJudge, lateAgentPlugins, type AgentPluginReachDeps } from "./agents/plugin-reach";
import { NET_FETCH_CROSSES_PLUGIN_HOST, NET_FETCH_GAP } from "./contracts/plugin-host";
import { watchReplacedKeys } from "./runtime-sdk/model-plugins/key-replaced";
import { closeResponsesWebSockets } from "@waifucave/clover-provider-runtime";
import { mappedNamesSeam, seamConnect, pinnedFetch, type PinnedFetchSeam } from "./plugin-host/pinned-fetch";
import { HttpMcpOpener } from "./computers/http-mcp";
import { RESOURCES_DESCRIPTION, RESOURCES_NAME, RESOURCES_SCHEMA, runResources, withResources } from "./runtime-sdk/turn-loop/mcp-resources";
import { PartConnects } from "./plugin-host/part-connect";
import { SetUpCards } from "./plugin-host/set-up-cards";
import { partPicture, pictureNow } from "./plugin-host/part-pictures";
import { CONNECTOR_PICTURES } from "./registry/connector-pictures";
import { CONNECTOR_ROW } from "./registry/ok-words";
import { SUGGEST_DESCRIPTION, SUGGEST_NAME, SUGGEST_SCHEMA, Suggestions, lastSaid, type SuggestDeps } from "./registry/suggest";
import { conversationWish, underWish } from "./approvals/wanted-by";
import { DOWNLOAD_LIMITS, httpsFetch, INDEX_FETCH_TIMEOUT_MS } from "./registry/indexes/client";
import { announceAuthOnOrigins, createPluginAuth, pluginAuthMethods, type PluginAuth, modelsCovered } from "./runtime-sdk/plugin-auth";
import { credentialDisplayNameFor, evictSessionsForCredential, evictSessionsForModelCatalog } from "./runtime-sdk/credentials";
import { activeCatalog, installedModelPlugins, modelProviderKey, onModelCatalogChange } from "./runtime-sdk/model-plugins";
import { isLocalServerProvider, localModelOffer, localRecommendation, localServerEndpoints, localServers, LocalServers, setLocalServers } from "./runtime-sdk/model-plugins/local-servers";
import { catalogModelListings, contributedProviders, installAccountTiers, listModels, modelOffer, modelsMethods, type ModelsListDeps } from "./runtime-sdk/models-list";
import { accountProviders, accountUseOn } from "./runtime-sdk/account-use";
import { AccountTierLists, accountListedProviders } from "./runtime-sdk/model-plugins/account-tiers";
import { catalogApiEndpointFor, catalogApiEndpointRawFor, internalAdapterFor, signingAdapterOf } from "./providers/internal-adapters";
import { internalCredentialAccountFor } from "./providers/internal-provider";
import { coldResumeRunHomeFor, createMossSessionDrivers, sessionPermissionClassFor, type MossLegDeps, type MossSessionDrivers } from "./runtime-sdk/session-driver";
import { linkedRouterSupportsRunHome, linkedRunHomeBuilder, runHomeHandleOf, droppedWorkFolderNotices, runHomeReportSummary } from "./runtime-sdk/run-home-support";
import { recoverRunRoots, rootRecoveryDetail, type RootReconcile } from "./runtime-state/root-recovery";
import { splitSettingsToSdk } from "./migration/settings-split";
import { moveFigureToAvatarPlugin } from "./migration/figure-to-avatar-plugin";
import { moveSettingsToPlugins } from "./migration/settings-moved-to-plugins";
import { seedBuiltinSkills } from "./migration/builtin-skills";
import { MigrationCRefused, finishMigrationC, markCurrentLayout, migrationCManifestPath, migrationCState, oldLayoutMarkers, ranOnRunHomeBuild, repairAgentsLink, runMigrationC } from "./migration/migrate-c";
import { convertLegacyPluginsForMigration } from "./plugins/convert-legacy";
import { localScopeKeyFor, projectScopeRootFor, projectScopeTrust, projectScopeTrusted, runHomeInputFor } from "./runtime-sdk/run-home-input";
import { reservedMcpServerNames } from "./capabilities/names";
import { codeSessionOwnWritePlaces, projectScopeAllowRulesFor, mossGateRulesFromSdk } from "./runtime-sdk/mode-options";
import { configuredMcpServersFor, pluginMcpServersFor } from "./runtime-sdk/external-mcp";
import { planBridgeFor, type PlanBridge } from "./runtime-sdk/plan-bridge";
import { importEngineEraSession } from "./runtime-sdk/import-legacy";
import { planAndApplySwitch } from "./runtime-sdk/handoff";
import { createSinkCallStore, sinksFor } from "./runtime-sdk/sinks";
import { sessionHooksFor } from "./runtime-sdk/hooks";
import { buildCapabilitiesFor, type CapabilityDeps, type CapabilityServerRecord, type CapabilitySession } from "./capabilities";
import { createComputerUseRuntime, type ComputerUseInjection } from "./computer-use/wiring";
import { helperAppPresent } from "./computer-use/helper-client";
import { PlanWindowReports } from "./usage/codex-windows";
import { createUsageService, type UsageInjection, type UsageSources } from "./usage/wiring";
import type { MossApprovalBroker } from "./approvals/broker";
import { effortVocabularyFor, rowForTag } from "./runtime-sdk/provider-selection";
import { botKeyPresence, type BotKeyPresence } from "./bots/key-presence";
import type { WakeRegistry } from "./computer-use/wakes/registry";
import { BrowserHostServer, type BrowserHostVerifier } from "./computer-use/browser/extension/host-server";
import { BROWSER_HOST_SOCKET_NAME } from "./computer-use/browser/extension/protocol";
import type { BackendRegistry } from "./computer-use/browser/transport";

/** `startDaemon`'s Winter for Chrome test seam (see its option's doc). */
export interface BrowserHostInjection {
  registry?: BackendRegistry;
  allowedExtensionIds?: readonly string[];
  hostRequirement?: string;
  verifyHost?: BrowserHostVerifier;
}
import { makeDaemonRoutineRunner } from "./routines/runner";
import { makeRoutineScheduler } from "./routines/scheduler";
import type { AgentBackendOptions, AgentBackendView, Caller, Level, NewSessionEvent, PluginProvenance, TurnOrigin } from "@waifucave/moss-protocol";
import type { TurnInput } from "./contracts/session-host";
import { APP_METHODS, AppRenderResult, BUNDLED_ROOT_PLUGIN, topPluginIdOf, dataKindOfSession } from "@waifucave/moss-protocol";
import { CORE_VERSION } from "./version";
import { applyLoginShellPath, describeLoginShellPath, loginShellPathDisabled, profileDigest, profileStamps, startLoginShellRefresh, type LoginShellPathDeps } from "./login-shell-path";
import { zshenvZdotdir } from "./fence/run-later";
import { describeDeadLegacyFiles, findDeadLegacyFiles } from "./migration/dead-legacy-files";
import { installUnhandledRejectionGuard } from "./unhandled-rejections";
import { blocking, during, point, setSyncPathKinds, startLoopWatch } from "./loop-watch";
import { installSyncClock } from "./sync-clock";

export { CORE_VERSION } from "./version";

/**
 * The `additionalDirectories` a session whose primary working directory is `primary` is granted: the user
 * tier (`sdk/settings.json`) plus, when its project is trusted, the project's committed and local tiers.
 *
 * WS-24: the project tiers are read at the project SCOPE root (`projectScopeRootFor`: the cwd's own git
 * top, a linked worktree's own — where `moss plugin|mcp --scope project|local` write them and a run home
 * reads them), trusted when the REPOSITORY is (`projectScopeTrusted`). It used to be `<primary>/.moss/…`
 * gated on the primary's own path, which a worktree of a trusted repo (not itself in `trust.json`), or a
 * session in a subdirectory, never matched. The widening to the git top is the router's own: a run home
 * builds the project settings tiers from `RunHomeInput.trustedProjectRoot` (`projectScopeRootFor(cwd)`,
 * `runtime-sdk/run-home-input.ts`), so the child and this fence read the same two files.
 */
export function sessionPermissionDirs(home: string, primary: string, trust: Pick<TrustStore, "isTrusted">): string[] {
  return loadPermissionDirs(home, projectScopeRootFor(primary), projectScopeTrusted(primary, trust));
}

/** How long the stop waits for the links, node and bot side to finish starting before it closes what has started. */
const PARTS_STOP_WAIT_MS = 5_000;
/** How long the stop waits for the secret store's writes under way before it closes the stores (inside `STOP_BUDGET_MS`). */
const STORE_WRITES_STOP_WAIT_MS = 3_000;

/** The whole stop's bound when the process then ends (a quit, a signal): its drains (the runtime's sessions, the
 *  embedded host, the bot side and the links) are each bounded, and this bounds them together, so a daemon that is
 *  going away never holds its lock and its process for long (try 9: about 20 s). */
export const STOP_BUDGET_MS = 5_000;

/** Stops the daemon, waiting at most `ms` for its asynchronous tail before the caller ends the process. */
const stopsStarted = new WeakMap<object, Promise<void>>();
/** Stops a daemon within `ms`. Once per daemon: a second caller (a signal and a release restart together) waits for the first stop. */
export function stopWithin(daemon: Pick<RunningDaemon, "stop"> & Partial<Pick<RunningDaemon, "stopPending">>, ms = STOP_BUDGET_MS, o?: { keepApp?: boolean }): Promise<void> {
  const started = stopsStarted.get(daemon);
  if (started !== undefined) return started;
  const run = stopWithinOnce(daemon, ms, o);
  stopsStarted.set(daemon, run);
  return run;
}
async function stopWithinOnce(daemon: Pick<RunningDaemon, "stop"> & Partial<Pick<RunningDaemon, "stopPending">>, ms: number, o?: { keepApp?: boolean }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    Promise.resolve().then(() => daemon.stop(o)).then(() => true, () => true),
    new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
  ]);
  clearTimeout(timer);
  if (!done) {
    const pending = daemon.stopPending?.() ?? [];
    console.error(`[stop] not done after ${ms / 1000} s${pending.length > 0 ? ` (still waiting on ${pending.join("; ")})` : ""}: the process ends anyway`);
  }
}
/** How often the links try a locked secret store again when it says nothing on unlocking. */
const LOCKED_RETRY_MS = 30_000;
/** How long after this computer heard that it was removed its restart for a new key waits at least. */
const NEW_KEY_RESTART_AFTER_MS = 2_000;
/** How long that restart waits for the copies this computer had of the others' keys to be gone. */
const COPIES_GO_WITHIN_MS = 30_000;
/** The same for a store that asks its keyring again itself (Linux): a look is cheap, and the person signing in is what it waits for. */
const LOCKED_REOPEN_MS = 10_000;
/** The longest a call to a door not in yet waits for the daemon's late parts (`lateDoors`); past it, "not served yet". */
const LATE_DOORS_MAX_MS = 60_000;

export interface RunningDaemon {
  socketPath: string;
  /** Whether local ports are ON in this daemon (the sessions' namespaces were built: Linux, agent runtime at or above the gate). */
  localPorts: boolean;
  /** What usage tracking reads (its roots, and the executables it would run): none outside the home for a daemon that
   *  isn't on its default home (J's audit). Undefined when usage tracking didn't start. */
  usageSources?: UsageSources;
  /** Where each synced key's current value came from (lead L12's key sync), for the credential rows. */
  keyOrigins: KeyOrigins;
  /** C-M1: the daemon's side of the always-on pair (`platform/pair`), when it runs one. */
  pair?: DaemonPairSide;
  /** C-M1: resolves when the pair stops on purpose (a Quit, an update, the app leaving for good): the
   *  caller then stops the daemon and exits 0. */
  pairStopped: Promise<string>;
  /** C-M1: stop the pair (`moss quit`): tell the app, wait for it, then `pairStopped`. */
  quitPair(reason?: "quit" | "update"): void;
  // `remote` (SP2a Task 1): ensureTokens() already mints/returns it (auth/tokens.ts's
  // TOKEN_NAMES table, Remote Gateway SP1 Task 1) and the `tokens` object below is that SAME
  // result passed through verbatim — this widens the TYPE to match what's already there, no
  // runtime change. Lets a Swift test harness (RealDaemon.swift) that spawns this via a `bun -e`
  // fixture print `d.tokens.remote` without a separate FileSecretStore read.
  tokens: { harness: string; admin: string; remote: string };
  // R-T3 whole-branch review FIX 1: the SAME ToolRegistry instance every `register*Tool(s)` call
  // inside the `if (agentProvider)` gate above populates (mirrored into `sharedRegistry`, then
  // threaded to ipc/server.ts's `registry` option) — exposed here too so a test that boots a REAL
  // daemon (temp MOSS_HOME + injected FakeProvider, same precedent as server.test.ts/
  // remote-allowlist-parity.test.ts) can walk `registry.namesForMode(mode, ...)` against daemon.ts's
  // ACTUAL registration path instead of a hand-picked mirror of it (see
  // test/agent/mode-toolset-census.test.ts). `null` on a no-agentProvider daemon (opts.agentProvider
  // === null), same "typed no-op" precedent as `sharedRegistry ?? undefined` a few lines below.
  registry: ToolRegistry | null;
  // P8a Task 12: the runtime spine this daemon booted — the open `runtime-state.db`, its six
  // repositories, and the reports from this boot's recovery/backfill. `{ unavailable: error }` when
  // the store would not open (a corrupt or newer-schema file): the daemon runs WITHOUT runtime
  // routing rather than refusing to start, and nothing else in the daemon depends on it in 8a.
  // 8b's `createRuntimeSdk({ directoryStore })` consumes `directory` off this.
  runtimeState: DaemonRuntimeState;
  /** N2 S7: the inert native worker host wiring (`undefined` without the runtime spine). Nothing reaches it from an RPC. */
  coworkNative?: CoworkNativeWiring;
  /**
   * P8b Task 5: THE ONE MOSS runtime handle — the router `createRuntimeSdk` built, the spawn
   * hook every MOSS session's `Options` takes its executable from, and the tracked-query registry
   * shutdown drains. `undefined` when the router could not construct (a packaging fault: a peer
   * version mismatch, an invalid brand, a malformed capability declaration), in which case EVERY
   * `session.create`/`session.dispatch` refuses typed (`winter_leg_unavailable`) — there is no
   * engine leg to fall back to since Task 17.
   *
   * Exposed here for the same reason `runtimeState` is: a test that boots a REAL daemon needs to
   * assert against the handle daemon.ts actually built, not a hand-made mirror of it.
   */
  runtimeSdk: WinterRuntimeSdk | undefined;
  /**
   * WS-23: the embedded-session host — chat and dispatch Workers. Exposed for the same reason
   * `moss` is: a test that boots a REAL daemon observes which sessions have a live Worker here (an
   * embedded session has no pid to `kill -0`), rather than off a mirror it built itself.
   */
  embedded: EmbeddedSessionHost;
  /**
   * P8b Task 5: THE SessionStore this daemon opened — the same instance `stop()` closes.
   *
   * Exposed for the same reason `registry` is: `store.close()` moved onto `stop()`'s ASYNC tail
   * (behind `runtimeSdk.dispose()`, because a draining MOSS child appends its final events
   * through it), and the only honest way to prove that ordering is to use the daemon's OWN handle
   * from inside a tracked session's teardown — a second `SessionStore` over the same home would
   * answer whether or not this one had been closed, which is a test that passes for the wrong
   * reason. See `test/daemon-runtime-sdk-boot.test.ts`.
   */
  sessions: SessionStore;
  /**
   * P8b Tasks 6-7/16 (P8b-36): this session's daemon-owned capability servers.
   *
   * `callTool(name, args)` carries no session identity, so the identity is BAKED INTO the server —
   * one set per session, handed to that session's own `Options.mcpServers` by the driver (Task 16).
   * Already KEYED BY NAME, because the child derives each tool's wire name from the record key.
   * Exposed on the daemon because a test needs the SAME deps bundle daemon.ts wired, never a mirror.
   */
  buildSessionCapabilities(session: CapabilitySession): CapabilityServerRecord;
  /**
   * P8b Task 16: the MOSS leg's driver table — the SAME instance `ipc/server.ts` routes through.
   * A test that boots a REAL daemon reads a session's live driver (its `init` facts, its state, its
   * child) off this rather than off a mirror it built itself.
   */
  moss: MossSessionDrivers;
  /** The daemon integration: this device's links, computer node and bot side (daemon-parts.ts), started in the
   *  background after the socket is bound. `ready` settles once they are up (local-only with no sidecar), or failed
   *  (logged); each getter is undefined before then and without one. */
  mossParts: { ready: Promise<void>; links(): DeviceLinks | undefined; node(): ComputerNode | undefined; keptFiles(): KeptFiles | undefined; bots(): BotSide | undefined; agents(): DaemonAgents | undefined; broker(): MossApprovalBroker | undefined;
    /** The pages of connectors' tools (MCP Apps): for a harness that plays a bot's model, whose calls draw them (the phones' real-engine tests). */ pages(): McpAppsService;
    /** What a bot does on the screen here: for the same harness, whose bot works on one. */ botScreens(): BotScreens;
    /** MOSS's own tools as the approval check of a bot's calls knows them (`hostTools`). */ ownTools(ctx: BotSessionContext): string[] };
  /** M-M2: the update's idle gate. Lanes register their own busy work here (`updateGate.register`), and a step to
   *  run just before an update's restart (`beforeRestart`: lane H's lease renew). */
  updateGate: UpdateGate;
  /** RL: settles when a newer app has brought its engine in place (`release.bring`) and this process must stop and exit with
   *  UPDATE_RESTART_EXIT_CODE, which `moss-core supervise` answers by starting the installed copy (`stopOnSignals`, and
   *  the CLI's `daemon run`). */
  releaseRestart: Promise<void>;
  /** The deletion lane: what runs after the daemon has stopped and before the process exits. It erases the home when the
   *  person said yes on `home.erase`'s card (and does nothing otherwise), and leaves a text-free signal beside the
   *  home (`<home>-erased`) so the app, at its next open, checks the disk and says what it finds. Only the CLI's `daemon run` (the packaged engine's
   *  path) calls it; the dev entry's `stopOnSignals` does not. */
  afterStop(): Promise<void>;
  /** M-M2: a server install's own update (`moss-core daemon run` sets it), which `update.status` and `update.apply`
   *  then serve. */
  setSelfUpdate(self: SelfUpdate): void;
  /** Dispatch's children tracker (`agent/dispatch-children.ts`) — the SAME instance the `sessions`
   *  capability server's `session_spawn` and every driver's turn-settled hook reach. */
  dispatchChildren: DispatchChildren | undefined;
  /** ComputerV2 wake triggers (2026-10-12): the registry — the SAME instance the service arms through and the
   *  `computerUse.wakes.cancel` RPC reaches (a test reads its counts off this, never a mirror). */
  wakes: WakeRegistry;
  /**
   * P8b Task 15: THE LIVE settings holder — the same binding the settings-watcher swaps, not a boot
   * snapshot. Reading it twice around a `settings.json` write is how a test proves a key is hot
   * without a restart, which matters most for keys whose only consumer lands in a later task
   * (`runtimes.winterLeg`, `winterExecutable`, `advisorModel`, `winterIdleTimeoutSec` are read by
   * Tasks 5/9/16). `null` on a daemon that never loaded settings at all.
   */
  settings(): ReturnType<typeof loadSettings> | null;
  /**
   * Tear the daemon down, in THIS order (P8b Task 5 widened it — read the whole thing):
   *
   *   1. synchronous kills — the socket server, MCP, LSP, plugins, background agents, the settings
   *      watcher, the routine scheduler/store, the dreamer. All of this has happened when `stop()`
   *      RETURNS, exactly as it always has.
   *   2. `runtimeSdk.dispose()` — every live MOSS session ends (bounded by
   *      `SHUTDOWN_QUERY_GRACE_MS`), then the router's own dispose; then (WS-23) the embedded host's
   *      Workers drain (bounded by `EMBEDDED_SHUTDOWN_BUDGET_MS`, then `terminate()`). ASYNC.
   *   3. `store.close()` — the session store. NO LONGER SYNCHRONOUS when a MOSS handle exists: a
   *      draining child appends its last events through it, so it must outlive step 2.
   *   4. `runtime.close()` — the §16 deletion drain (bounded) and `runtime-state.db`, which step 2's
   *      delivery receipts likewise write into.
   *   5. `lock.release()` — unlinks the socket file, and `moss doctor`'s repairs check for its
   *      absence before touching it.
   *
   * The returned promise is present whenever EITHER the MOSS handle or the runtime spine exists —
   * i.e. on essentially every real daemon. A caller that then exits the process MUST await it, or
   * the process dies mid-drain with the lock still on disk.
   *
   * `keepApp`: a stop for a restart at once (the one-time copy of an old home, swapped in at the next start): the app
   * isn't asked to quit, so it keeps its windows and dials the daemon that comes back, as after a crash.
   */
  stop(o?: { keepApp?: boolean }): void | Promise<void>;
  /** What the stop's asynchronous tail still waits on, by name (empty before a stop and once it is done): what
   *  `stopWithin` names when the bound cuts it off. */
  stopPending?(): readonly string[];
}

/** Builds the `policy(sessionId, cls)` dependency PeripheralBroker.lease() awaits (spec §A1:
 *  "lease acquisition FOLLOWS THE SESSION APPROVAL POLICY for ALL classes" — plan→denied,
 *  auto→granted, ask→a normal approval card). Reuses the SAME ApprovalBroker + approval_requested/
 *  approval_resolved/approval.respond machinery the agent engine's tool-call approvals use (no
 *  new wire method) — see engine.ts's `requestApproval` for the byte-identical
 *  wait-before-emit pattern this mirrors.
 *
 *  `cls` is now a plain call argument — PeripheralBroker.lease() passes `req.class` straight
 *  through, so the approval card's summary reads it off this closure's own parameter instead of
 *  a synchronous set/get side-channel (the former `peripheralClassHint` map) that only stayed
 *  race-safe because nothing ever awaited between the set and the card emit. */
export function buildLeasePolicy(deps: {
  store: SessionStore;
  approvals: ApprovalBroker;
  hub: SessionHub;
  timeoutMs?: number;
}): (sessionId: string, cls: PeripheralClass) => Promise<"granted" | "denied"> {
  return async (sessionId: string, cls: PeripheralClass): Promise<"granted" | "denied"> => {
    let meta: { approvalPolicy: SessionApprovalPolicy; mode?: string };
    try {
      // COUPLING (4h-i, refined 4h-ii-a): this reads the PERSISTED session policy as a proxy for
      // "the current caller's policy". That's safe because peripheral.lease is a harness-only RPC
      // (ipc/server.ts line 654), NEVER registered as an agent tool — so NO thread (main or
      // subagent, sync or async/4h-ii) can ever reach it from a tool call. If a thread-correlated
      // lease path is ever added to the registry in the future, gate approval on the calling
      // thread's policy (opts.threadId, or a thread_policy map), not the persisted session policy.
      meta = deps.store.meta(sessionId);
    } catch {
      return "denied"; // unknown session — fail closed (ipc/server.ts already validates first)
    }
    // Plan-immunity fix round 1, Minor 1 (reviewer finding): a chat session never gets a peripheral
    // lease — denied outright, matching "chat never asks permissions" (and chat has no computer
    // tool in the first place, so this is unreachable today — same defense-in-depth tier as the
    // other explicit "chat" handling this slice added). Keyed on `meta.mode`, NOT
    // `meta.approvalPolicy` — a chat session created BEFORE this fix shipped keeps its stored
    // policy at "auto" forever (session.setPolicy now rejects EVERY change to a chat target, so
    // there is no migration path that would ever rewrite that row to "chat"), so a raw-policy check
    // here would miss exactly the rows this fix most needs to catch — proven by a synthetic
    // stale-row test (packages/core/test/peripheral/e2e.test.ts) that GRANTS instead of denying
    // without this `mode` check.
    if (meta.mode === "chat") return "denied";
    // A stored `cowork` row (or any mode that is not a runnable one) can run nothing, so it never holds a lease
    // either — whatever its policy says.
    if (isUnrunnableStoredMode(meta.mode)) return "denied";
    if (meta.approvalPolicy === "plan") return "denied";
    if (meta.approvalPolicy === "auto") return "granted";

    // ask: register the wait BEFORE emitting approval_requested (the append is synchronous, so a
    // watcher that resolves as soon as it observes the event would otherwise race broker.wait()).
    const callId = `lease_${randomBytes(6).toString("hex")}`;
    const timeoutMs = deps.timeoutMs ?? 5 * 60_000;
    // issuedAt/expiresAt threaded to BOTH the broker (approval.list) and the event (SP3 T4b) — see
    // engine.ts's requestApproval for the same one-compute-thread-both pattern.
    const issuedAt = Date.now();
    const expiresAt = issuedAt + timeoutMs;
    const summary = `Session ${sessionId} requests ${cls}`;
    const waiting = deps.approvals.wait(sessionId, callId, timeoutMs, {
      toolName: "peripheral.lease", summary, issuedAt, expiresAt,
    });
    const event: NewSessionEvent = {
      type: "approval_requested", sessionId, threadId: "main", callId,
      toolName: "peripheral.lease", summary, issuedAt, expiresAt,
    };
    try {
      deps.hub.append(sessionId, event);
    } catch (err) {
      deps.approvals.resolve(sessionId, callId, false, "emit-failure");
      throw err;
    }
    const res = await waiting;
    deps.hub.append(sessionId, {
      type: "approval_resolved", sessionId, threadId: "main", callId, approved: res.approved, by: res.by,
    });
    return res.approved ? "granted" : "denied";
  };
}

/** `plugin__<pluginId>__<name>` → its two halves (P8c integration round 2, `capabilityDeps.external`
 *  below) — the exact inverse of `ipc/server.ts`'s `tool.register` handler's own
 *  `` `plugin__${pluginId}__${p.name}` `` template. Splits on the FIRST `__` after the `plugin__`
 *  prefix: `pluginId` is a raw plugin-directory name that `agent/plugin-manifest.ts#loadManifest`
 *  only WARNS about (not rejects) containing `__`, while `ToolRegisterParams`'s wire schema REJECTS
 *  `__` in a tool `name` outright (`protocol/methods.ts`'s "Safe tool-name charset" comment) — so a
 *  first-`__` split can only misparse a pluginId that already carries the exact collision hazard
 *  `unregisterByPrefix` names as a known, documented risk elsewhere. Returns `undefined` for
 *  anything not shaped `plugin__x__y` (never throws). */
export function pluginToolNameParts(fullName: string): { pluginId: string; name: string } | undefined {
  const PREFIX = "plugin__";
  if (!fullName.startsWith(PREFIX)) return undefined;
  const rest = fullName.slice(PREFIX.length);
  const sep = rest.indexOf("__");
  if (sep < 0) return undefined;
  const pluginId = rest.slice(0, sep);
  const name = rest.slice(sep + 2);
  return pluginId && name ? { pluginId, name } : undefined;
}

/** A Cowork boot failure as one short, secret-free token for a log line (error code or class name, never a message or path). */
function describeCoworkBootError(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : (error as Error | undefined)?.name ?? "error";
}

async function startDaemonInner(onEmbeddedHost: (host: { shutdown(budgetMs?: number): Promise<void> }) => void, opts: {
  /** Explicit host-only fixture/native authority ports; never read from settings or RPC. */
  /** Where the local model's files are (`local-model/service.ts`); default beside the running engine. */
  localModelDir?: string;
  /** How long its engine is kept after its last turn: a test's, and the runner's proof (`scripts/ci/local-model-e2e.ts`). Default: the agent SDK's five minutes. */
  localModelIdleMs?: number;
  /** A test's: another model, and how its files are fetched (`local-model/files.ts`). */
  localModelFiles?: Pick<LocalModelServiceOptions, "model" | "files">;
  coworkHost?: CoworkHostPorts;
  /** Isolated clock for host schedule metadata tests. */
  coworkScheduleNow?: () => number;
  /** Host-only injection of the native worker host's environment (N2 S7). Production passes none: the host is then never built and the
   * Cowork service keeps its refusing default. Never read from a setting, an RPC or an environment variable. */
  coworkNative?: Pick<CoworkNativeWiringOptions, "environment" | "imagePins">;
  home?: string;
  secrets?: SecretStore;
  server?: Partial<Pick<IpcServerOptions, "helloTimeoutMs" | "maxConnections" | "preAuthMaxLine">>;
  /** A-M2: lane B's plugin registry and plugin host, which the model plugins load through (`startModelPlugins`).
   *  Absent (today, until B-M1's registry and B-M2's host): sessions use the SDK's compiled catalog. */
  modelPluginHost?: Pick<StartModelPluginsOptions, "registry" | "host" | "pluginSecrets">;
  /** B-M2: the daemon's one plugin host, injected (a test's). Absent: it starts over the plugin registry when the bot
   *  side opens it (`startPluginHost`). */
  pluginHost?: (registry: OpenedRegistry["registry"]) => Promise<DaemonPluginHost>;
  /** The frames of the tabs the Browser tool drives (lane HS's `host.tab.frame`), for its live picture. Absent: no picture
   *  is made (the host's source is wired where the background host lands; a test passes a fixture). */
  tabFrames?: TabFrames;
  /** B-M2: false starts no plugin registry or host (and so no bot side over them). Default: they start once the store
   *  answers, with or without the links. */
  plugins?: false;
  /** How long a failed plugin start waits before it's tried again, unless the store answers first (default 30 s). */
  pluginRetryMs?: number;
  /** C-M1: false runs no pair side (no app token, never starts an app). Default: on; with no app
   *  installed it runs alone anyway. */
  pair?: false;
  /** The `app` role's peer-image check (`platform/peer-signature.ts`). Default: this OS's (macOS checks the peer's
   *  code signature by audit token against the profile's MOSS app). Tests whose own process says hello as the app
   *  inject one, or `"none"`. */
  appPeer?: AppPeerPolicy;
  /** Starts MOSS or MOSS Code for `app.openIn` when it isn't running. Default: the engine's own launcher (`host/world.ts` `launchApp`).
   *  A test injects one that starts nothing real. */
  launchProgram?: (program: "moss" | "code") => Promise<void>;
  /** How a plugin's helper app is started (default: Launch Services). A test starts it directly. */
  helperLauncher?: HelperLauncher;
  /** How long `app.openIn` waits for a started program's window (the acceptance run scales it to its time scale). Default 20 s. */
  openInStartMs?: number;
  /** The app's heartbeat limit (ruling R9): how long an app may go without answering `app.ping` before the engine ends it. Default 15 s.
   *  The acceptance run's engine sets it to the run's time scale, as it does every wait of its own (a 3-core hosted runner answers late);
   *  a real engine never does. */
  heartbeatTimeoutMs?: number;
  /** One release for everything (spec §3.1, RL): whether an `app` hello must be on this engine's release (a newer one gets
   *  the release door only; an older one, or one that names none, is refused). Default: on in a release build, and in a test
   *  build that sets `MOSS_TEST_ENGINE_RELEASE`; off elsewhere (a source run, the tests' own app clients). */
  enforceRelease?: boolean;
  /** A test-only seam under the plugins' keyed `net.fetch` (`plugin-host/pinned-fetch.ts`): an address the rule refuses
   *  that a test's backend sits on (loopback), and a resolver and platform fetch to stand in. Production never passes
   *  it, and nothing else widens the rule that a plugin's request reaches only a public address. */
  pluginFetch?: PinnedFetchSeam;
  /** C-M2: false starts no links to this device's other devices (tests; a daemon with no sidecar runs them local-only, and says so).
   *  An object is a test's seams (the daemon integration): the in-memory wire, a local handshake (`null` for none), no
   *  public time, the lease's timings. Production passes nothing: the sidecar beside the daemon, waifucave's handshake. */
  /** A cloud computer's own first start (spec §9.2): the folder `/etc/moss` holds its name, its join ticket and its single-use
   *  pairing token (`computers/image.ts`). The daemon names this device that, joins the main computer with the ticket
  *  (`computers/cloud-join.ts`), trying again with a back-off for as long as the ticket lasts, and deletes the ticket and
   *  the token once paired. `moss-core daemon run --cloud-join-dir`. */
  cloudJoin?: { dir: string };
  links?: false | Pick<DaemonLinksInput, "wire" | "directory" | "handshake" | "account" | "publicTime" | "mainComputer" | "driver" | "watch" | "binary" | "sidecar" | "self" | "openCard">;
  /** The daemon integration: this computer's node and bot side, started over the links once they're up. `node: false`
   *  and `bots: false` start none; a `bots` object replaces the daemon's own registry and drivers (a test's fakes);
   *  `userHome` is the folder `home/<this computer>` names (the user's home folder by default). */
  parts?: {
    node?: DaemonPartsInput["node"]; bots?: DaemonPartsInput["bots"]; userHome?: string;
    /** Test clock for idle bot runtimes, independent of the model's cache clock. */
    botRest?: BotDriverDeps["rest"];
    /** The MOSS Browser: `false` starts none; an object is a test's seams (the app's port, the headless shell's options). */
    browser?: DaemonPartsInput["browser"];
    agents?: false | Pick<DaemonAgentsInput, "defaultModel" | "backends" | "fillProvider">;
    /** TEST SEAMS: the computer node's safety reviewer (default: the daemon's own `BashReviewer`) and an approval
     *  broker for its cards (lane J's `nodeParts`). */
    reviewer?: DaemonPartsInput["reviewer"]; ownWork?: DaemonPartsInput["ownWork"]; approvals?: DaemonPartsInput["approvals"];
    /** TEST SEAM: the screen helper this engine drives (a source run has none beside it). Production passes nothing. */
    screen?: DaemonPartsInput["screen"];
  };
  /** TEST ONLY: how long the plugin registry waits before it opens (ms), to widen the window in which the plugin methods
   *  answer from `beforePluginsOpen`, so the acceptance run can start an app into it on purpose. Production passes nothing. */
  pluginsOpenDelayMs?: number;
  /** TEST ONLY: how long an answer given while the registry is still opening is held before it is sent (ms; the answer is
   *  the one decided at the call, so it goes out stale), as a daemon busy with its opening answers late: the app's cold-start
   *  step needs the registry to finish opening between the app's first read and its next requests. */
  pluginsOpenAnswerDelayMs?: number;
  /** TEST ONLY: the contract secret store (a test's store that starts locked). Default: the OS store, or an in-memory
   *  one when `secrets` is given. */
  contractSecrets?: ContractSecretStore;
  /** undefined: try settings.json (production default). null: agent disabled (tests, Phase 0
   *  behavior). object: use this provider directly (tests inject FakeProvider). `live`, when
   *  present, is threaded into EngineConfig.provider.live (no-restart model resolution) — tests
   *  that inject a provider directly and don't care about live resolution just omit it. */
  // WS-20: `live`'s return gained an optional `providerId` (the CATALOG providerId, `LiveModelSelection`
  // in providers/manager.ts) so `liveModel` below can recompose a REAL tag — kept optional here
  // (rather than importing `LiveModelSelection` verbatim) so a test that injects a provider
  // directly and doesn't care about live resolution can still omit it entirely.
  // Daemon settings surface (2026-09-17 plan, item 2): `refresh`, when present, is
  // `RebindableProvider.refresh` (providers/manager.ts) — the door that rebuilds+rebinds
  // `provider` (a `SwappableProvider`, so `provider` itself never changes identity) on a hot
  // `settings.provider.model` write that actually crosses catalog providers. Optional: a test
  // that injects a plain `FakeProvider` double never has one, and `settings-apply.ts`'s
  // `applyAgentProviderDiff` is itself a no-op with no `refreshAgentProvider` dep wired for it —
  // same "typed no-op, never a crash" shape every other optional hook on this options object has.
  // 2026-09-18: `quota?`, same optionality reasoning as `refresh` just above — a test double never
  // has one, the real `RebindableProvider` (providers/manager.ts) always does. Widened here (rather
  // than left for structural subtyping to paper over) so `daemon.ts`'s own `research` construction
  // can read `agentProvider.quota` for role-health's `subscriptionQuota` input.
  agentProvider?: { provider: Provider; model: string; live?: () => { model: string; reasoningEffort?: string; providerId?: string }; refresh?: (next: Settings, secrets: SecretStore, settingsPath?: string) => Promise<boolean>; quota?: SubscriptionQuotaSource } | null;
  /** TEST ONLY (WS-23 review round 1): extra deps for the embedded-session host — a fixture Worker entry,
   *  or the `onLifecycle` observer a test uses to prove no two engines ever overlap on one session. */
  embeddedHost?: Omit<EmbeddedSessionHostDeps, "log" | "home">;
  /**
   * Phase 9c Migration B (WS-16 §18) — TEST SEAM for the boot hook below. Passing this object AT
   * ALL is what turns migration on for a caller that ALSO supplies its own `secrets`: without it, a
   * caller supplying `secrets` stays migration-inert no matter what exists on the real machine —
   * which is what keeps every pre-9c daemon-boot test (none of which passes this) off the
   * developer's real legacy home and real legacy Keychain service. C0 (review S2): it is now the ONLY way
   * the boot hook runs — a production caller never migrates — and it migrates only from the
   * `legacyHome` and `legacySecrets` it names (no defaults).
   */
  migration?: {
    legacyHome?: string;
    legacySecrets?: SecretStore;
    /** TEST ONLY (P9c-15) — overrides `isDefaultMossHome`'s `homedir()` call, so a test can prove
     *  the "home resolves to the default" branch actually runs its migration WITHOUT the test home
     *  ever literally being the developer's real `~/.moss[-dev]`. A production caller never sets
     *  this; the real boot hook always checks against the real home directory. */
    homedirOverride?: () => string;
  };
  /** The login-shell PATH resolution at boot (`login-shell-path.ts`). Absent: the real login shell,
   *  unless `MOSS_LOGIN_SHELL_PATH=off` (both test preloads set it). `false`: skipped. An object:
   *  the test seam (a fake runner and/or env to update). */
  loginShellPath?: LoginShellPathDeps | false;
  /** Test seam: how `settings.json` is watched (default `fs.watch`). A test passes a stream that never fires to
   *  stand in for one macOS hasn't armed yet, and so proves the watcher's catch-up re-read. */
  settingsWatch?: (path: string, cb: () => void) => { close(): void };
  /** TEST ONLY (WS-21 ordering contract): stands in for the router's `reconcileRootForRecovery` in the boot
   *  sweep and in Migration C's phase 2 — when set it takes precedence over the linked router's own door, so
   *  a test can observe the reconcile's ordering or make it fail. A production caller never sets it. */
  runRootReconcileForTests?: RootReconcile;
  /** TEST ONLY: told each boot step the ordering tests pin, as it finishes (`runtime-state-recovered`: §13's recovery;
   *  `directory-parked`: the directory's recovery and its crash-left rows parked; `socket-bound`: the IPC socket is
   *  listening), so they assert the order itself rather than compare clocks. A production caller never sets it. */
  bootOrderForTests?: (step: "runtime-state-recovered" | "directory-parked" | "socket-bound") => void;
  /** TEST ONLY: how long the parts that start after the socket listens (the plugin registry, the links) wait before
   *  they start, as a loaded machine's slow start does (ms): the late doors' race, on purpose. */
  lateDoorsDelayMsForTests?: number;
  /** TEST ONLY: how soon, and at most how long between two asks, the engine asks again for tokens that waited on a locked store (default 15 s and 5 min). */
  tokenAskMsForTests?: { firstMs: number; maxMs: number };
  /** WS-25 §7 TEST SEAM: the MCP OAuth store sessions' `mcp-oauth:<id>` sign-ins are brokered from (a
   *  memory store). Absent: production reads `daemonMcpOAuthStore(<this home's Keychain service>)`, and a
   *  caller that injected its own `secrets` gets a per-daemon MEMORY store (WS-25 integration: shared by the
   *  sign-in doors, the probe and the session answers) — so no test daemon ever reads the Keychain for one. */
  mcpOAuthStore?: McpOAuthStore;
  /** WS-27 TEST SEAM: stands in for the production Keychain pass's first half (`beginKeychainPass`), which
   *  otherwise runs only on the profile's default home with no injected `secrets`. A test uses it to prove a
   *  held credential migration lock ends the boot before any credential is read. */
  keychainPassForTests?: (home: string) => Promise<KeychainPass | undefined>;
  /** ComputerV2 (2026-10-08) TEST SEAM: a FAKE helper (transport, launcher, verifier), a scripted worker, the
   *  idle timeout. Absent: the real helper over `<home>/run/computer-use.sock`, launched only when this daemon
   *  runs on its profile's own default home with no injected `secrets` — so no test daemon ever starts it. */
  computerUse?: ComputerUseInjection;
  /** ComputerV2 Phase 2 TEST SEAM: Winter for Chrome's server (`<home>/run/browser.sock`). `registry` stands in for the
   *  engine's backends; the rest replace this profile's extension ids, the host's designated requirement and the
   *  Security.framework check of the host's pid (the opt-in extension e2e runs a test-build host). Production sets none. */
  browserHost?: BrowserHostInjection;
  /** Usage tracking TEST SEAM (`docs/claude/usage.md`): which `usage.sources` entries may be called, or a port to call
   *  instead. Absent: `$MOSS_USAGE_SOURCES` (both test preloads set `off`), else every entry on the user's own home. */
  usage?: UsageInjection;
  /** TEST ONLY: the user's home the other-install guard below measures against (default `homedir()`), so a test
   *  proves the refusal on a stand-in home and never names the real one. */
  userHomeForTests?: string;
  /** The one-time copy of an old install's home (`migration/old-home/`): asked when the copy is staged, so the caller
   *  stops this daemon and starts it again (the CLI's `daemon run` exits with `UPDATE_RESTART_EXIT_CODE`), and the
   *  next start swaps the copy in. Absent: the copy waits for the next start. */
  requestRestart?: (why: "old-home-copy") => void;
  /** TEST SEAM for the offer (`migration/old-home/offer.ts`): the old engine's liveness, its login item and its
   *  `autostart disable`. Absent: the real checks (read-only; the old home's location is `oldHomeFor`'s alone). */
  oldHome?: Partial<Pick<OfferDeps, "alive" | "loginItem" | "disableLoginItem">>;
} = {}, endBoot: () => void = () => {}): Promise<RunningDaemon> {
  const startedAt = Date.now();
  // C0 (review S1): the daemon's own provider calls (titles, the reviewer, the dreamer, the cleaner) present as
  // MOSS, not as the SDK's default (`runtime-sdk/process-identity.ts`; already installed when core loaded).
  installMossProcessIdentity();
  const home = opts.home ?? resolveMossHome();
  const profile = resolveMossProfile();
  // Lane XC (condition 20): the engine records folder, set before any policy names it. A unit-test process already set
  // its own (the preload); an engine started by a test (the test keychain variables, which a release refuses to start
  // under) records in the test engines' own shared folder beside the system's (`testRecordsDir`: the test engines of a
  // run see each other, as two installs do, and the person's engines never read it), or inside its own throwaway home,
  // not shared, where there is no system folder; any other engine uses the system's per-user folder (`engine-records.ts`).
  if (!isUnitTestProcess() && underTest()) {
    const t = testRecordsDir(hostOs());
    setEngineRecordsDir(t ?? join(home, "run", "engine-records"), t !== undefined);
  }
  else if (!isUnitTestProcess()) { const p = engineRecordsPlace(hostOs(), home); setEngineRecordsDir(p.dir, p.shared); }

  // Before anything reads or writes `home`: never another install's home (`other-installs.ts` names them), by real
  // path, whatever `MOSS_HOME` or `opts.home` says.
  assertNotOtherInstallHome(home, opts.userHomeForTests);
  // The deletion lane: an erase's signal beside the home, read before anything of the home is made (the only reader).
  const eraseResult = takeEraseSignalAtStart(home);

  // ── Migration B boot hook (P9c, WS-16 §18) ──────────────────────────────────────────────────
  // Runs BEFORE `bootstrapMossDir` creates a single directory and before the lock is taken: a
  // refusal here must leave nothing on disk to clean up, and a successful migration must land its
  // files before anything else touches `home`.
  //
  // A manifest that is in-progress (a previous run was interrupted) OR simply unreadable/corrupt
  // (fail-closed: a torn manifest is evidence of an interruption too, never evidence nothing
  // happened) refuses typed — the daemon NEVER auto-resumes, because the operator may be mid
  // `moss migrate --rollback`.
  //
  // Fix wave M1 (review Minor): the two flavours get DIFFERENT operator advice, because `--resume`
  // is only useful when there is a manifest to resume FROM — an unreadable manifest has nothing
  // `resumeMigrationB`/`rollbackMigrationB` can parse (both need a READABLE manifest; see
  // `rollbackMigrationB`'s own doc comment in migrate-b.ts), so pointing an operator at `--resume`
  // there is a dead end. The unreadable case instead tells them to move the corrupt file aside and
  // let the migration re-run from scratch on what is then, again, a pristine home — `--rollback`
  // stays available too, for the case where files were already copied before the manifest tore.
  const manifestState = manifestFileState(home);
  if (manifestState.kind === "unreadable") {
    throw new MigrationRefused(
      "home_half_migrated",
      `migration: move ${manifestPath(home)} aside (e.g. to manifest.json.bad), then restart — the migration re-runs from scratch on a pristine home, or run \`moss migrate --rollback\` if files were already copied`,
    );
  }
  if (manifestState.kind === "parsed" && manifestState.manifest.status === "in-progress") {
    throw new MigrationRefused("home_half_migrated", "migration: half-migrated home — run `moss migrate --resume` or `moss migrate --rollback`");
  }
  // WS-21 (spec §8): the same rule for Migration C — a phase 1 caught half-way (or a manifest that will not
  // parse) refuses boot on every build until `moss migrate --sdk-home --resume` or `--rollback` runs.
  // `phase1-complete` is NOT half-migrated: phase 2 finishes at this boot's late site.
  const migrationC = migrationCState(home);
  if (migrationC.kind === "unreadable" || (migrationC.kind === "parsed" && migrationC.manifest.status === "in-progress")) {
    throw new MigrationCRefused("sdk_home_half_migrated", `migration C: half-migrated home (${migrationCManifestPath(home)}) — run \`moss migrate --sdk-home --resume\` or \`moss migrate --sdk-home --rollback\``);
  }
  // R.3 I-5: a rollback caught half-way (`rolling-back`, written before its first file moves) — the same
  // door; booting would split transcripts between sdk/projects and a half-restored <home>/projects.
  if (migrationC.kind === "parsed" && migrationC.manifest.status === "rolling-back") {
    throw new MigrationCRefused("sdk_home_half_migrated", `migration C: a rollback of this home was interrupted (${migrationCManifestPath(home)}) — run \`moss migrate --sdk-home --rollback\` to finish it`);
  }

  // The service is THIS daemon's home's (`keychainService(profile, home)`): on a custom home a
  // `MOSS_KEYCHAIN_SERVICE` is honoured, so an experiment or e2e daemon never reads the profile's real items.
  // On Windows and Linux the backend is this home's encrypted secrets file (`daemonSecretStore`; spec §9.1): `home` is
  // named, so a daemon on a home of its own never reads the file of the profile's default one.
  const secretsService = keychainService(profile, home);
  // Wrapped so its writes and removals reach the key sync (lead L12, sync/keys.ts): a key typed here goes to the person's
  // other computers at once (one the CLI writes from its own process is found by the sync's scan).
  const secrets = notifyingSecretStore(opts.secrets ?? daemonSecretStore({ home, service: secretsService }));

  // WS-27: the credential items' access lists (`auth/credential-acl.ts`) — same guards as the app-token
  // slot below: real production boot, the profile's own default home, macOS, never fatal, skipped when the
  // default keychain is locked, every call with user interaction disabled. Every Keychain shadow pass and
  // migration of this boot — these and the pairing tokens' — runs under the CREDENTIAL MIGRATION LOCK
  // (`auth/credential-migration-lock.ts`), taken here and released after the pairing tokens: the boot lock
  // cannot serve (a booting daemon has no socket yet, so a second one would judge it stale). A live holder
  // is WAITED for (bounded, `auth/keychain-boot.ts`); still held at the end, the boot is refused
  // (`CredentialMigrationBusy`) — never run on to `ensureTokens` without the recovery. HERE, only the restore half of the shadow recovery, because
  // `credentialPresenceFrom` just below is the first read that would treat an item an interrupted migration
  // deleted as missing; the migration runs after the boot lock and Migration B.
  let keychainPass: KeychainPass | undefined;
  if (opts.keychainPassForTests !== undefined) {
    keychainPass = await opts.keychainPassForTests(home);
  } else if (opts.secrets === undefined && process.platform === "darwin" && isDefaultMossHome(home, profile)) {
    try {
      keychainPass = await beginKeychainPass({ home, service: keychainService(), log: (line) => console.error(line) });
    } catch (err) {
      // Held by a live process past the bound: refuse the boot rather than run unprotected.
      if (err instanceof CredentialMigrationBusy) throw err;
      console.error(`keychain: the credential access lists were not checked (${err instanceof Error ? err.name : "error"})`);
    }
  }

  // WS-20 (review round 2, M5): computed HERE — before the settings migration, before
  // `SessionStore` construction, before the runtime-state spine's own model_ref rewrite — so all
  // three can prefer a provider this HOME actually holds a credential for, rather than the old
  // fixed-preference guess, when a legacy model id is ambiguous across several catalog providers.
  // This boot hook is the ONLY caller with `secrets` in hand at migration time; every other
  // `loadSettings`/`new SessionStore`/`migrateModelRefsToTags` caller (the CLI, tests without a
  // daemon) omits it and gets the OLD behavior unchanged.
  const bootPresence = await credentialPresenceFrom(secrets);
  const presentProviders: ReadonlySet<string> = new Set(
    Object.entries(bootPresence.byProvider).filter(([, v]) => v !== undefined).map(([k]) => k),
  );

  // C0 (review S2): a boot never looks for a legacy home. Spec §12 retires the legacy migrations, and the one
  // door left is the operator's explicit `moss migrate --from <legacy home>`. Only a test's seam
  // (`opts.migration`), naming its own throwaway legacy home and store, still drives the hook below — so a
  // production boot never builds a legacy Keychain store, never reads a legacy home and writes no manifest.
  const legacyHome = opts.migration?.legacyHome;
  const legacySecrets = opts.migration?.legacySecrets;
  if (legacyHome !== undefined && legacySecrets !== undefined && existsSync(join(legacyHome, "settings.json"))) {
    // P9c-15: auto-migration fires ONLY when `home` resolves to the PROFILE'S OWN DEFAULT home
    // (`~/.moss` dist, `~/.moss-dev` dev) — regardless of how `home` got here (`opts.home`,
    // `MOSS_HOME`, or the default). A real (compiled or `bun`-run) daemon spawned against a temp
    // or custom `MOSS_HOME` with no injected `secrets` — a binary-backed e2e test, `verify:
    // workflow`/`verify:runtime-state`/`verify:runtimes`, a live-gate script, a developer's ad-hoc
    // `MOSS_HOME=/tmp/x moss daemon run` — would otherwise find the REAL legacy home pristine
    // and migrate the user's REAL data (and REAL Keychain items) into a throwaway directory. This
    // check is IN ADDITION TO `isPristineHome` below, never a replacement for it.
    if (!isDefaultMossHome(home, profile, opts.migration?.homedirOverride)) {
      console.error(`migration: ${home} is not the default home for the ${profile} profile — auto-migration skipped; run \`moss migrate --from ${legacyHome}\` to migrate it by hand`);
    } else {
      const check = describeHomePristineness(home);
      // Cowork storage in the legacy source is never auto-copied (`migration/cowork-exclusion.ts`): skip
      // with one line, like a non-pristine home, rather than refusing to boot.
      const coworkSource = check.pristine ? inspectCoworkSource(legacyHome) : undefined;
      if (coworkSource?.present) {
        console.error(coworkSource.kind === "uninspectable"
          ? `migration: a legacy home was found at ${legacyHome}, but it could not be checked for Cowork storage (${coworkSource.detail}) — auto-migration skipped and nothing was copied or changed; fix the entry's permissions or restore it (do not delete it: the legacy home is the rollback source), then restart — the check is repeated on every start`
          : `migration: a legacy home was found at ${legacyHome}, but it holds Cowork storage (${coworkSource.detail}) — auto-migration skipped; Cowork storage moves only through a coordinated, quiescent migration that this build does not provide`);
      } else if (check.pristine) {
        const plan = await planMigrationB({ legacyHome, home, profile });
        // Fix wave C3 (P9c-17, Critical): most per-item failures are already absorbed inside
        // `runMigrationB` itself (a single Keychain item never aborts the run — see
        // `migrateOneSecret`), but this catches whatever residual throw still gets through (a
        // thrown SecretStore on the unwrapped destination existence-check, an fs error mid-copy,
        // …). The manifest is written to disk after EVERY step, so whatever ran before the throw is
        // already durably "in-progress" on disk — `moss migrate --resume`/`--rollback` stays the
        // door. Converting to ONE typed refusal here is what stops the daemon from crash-looping on
        // an uncaught exception (the CLI's `daemon run` prints `MigrationRefused.message` and exits
        // cleanly; see `packages/cli/src/main.ts`'s `case "daemon run"`).
        let manifest;
        try {
          manifest = await runMigrationB(plan, { from: legacySecrets, to: secrets, log: (line) => console.error(`migration: ${line}`) });
        } catch (err) {
          if (err instanceof MigrationRefused) throw err;
          const detail = err instanceof Error ? err.message : String(err);
          throw new MigrationRefused(
            "migration_failed",
            `migration: failed (${detail}) — the home is left half-migrated; run \`moss migrate --resume\` or \`moss migrate --rollback\``,
          );
        }
        const filesMoved = manifest.entries.filter((e) => e.status === "copied" || e.status === "rekeyed").length;
        const rekeyed = manifest.entries.filter((e) => e.status === "rekeyed").length;
        const kcCopied = manifest.keychain.filter((k) => k.status === "copied").length;
        const kcSkipped = manifest.keychain.filter((k) => k.status === "skipped-existing").length;
        console.error(`migration: ${filesMoved} files, ${kcCopied + kcSkipped} keychain items (${kcCopied} copied, ${kcSkipped} skipped-existing), settings rekeyed ${rekeyed} — from ${legacyHome}`);
      } else {
        // A legacy home exists, but this home already has content of its own (not pristine) — never
        // migrate over it (P9c-10). One line naming the offending entry (review M2). C0 (review S2): no
        // advice to restart, since a boot never migrates outside a test's seam.
        console.error(`migration: a legacy home was found at ${legacyHome}, but ${home} is not pristine (${check.reason}) — skipped`);
      }
    }
  }

  // Whether this home is new under this build (no settings yet): the only home the old install's copy is offered on.
  const homeWasNew = !existsSync(join(home, "settings.json"));
  machineName(); // asked before anyone waits on this engine
  let dirs = await bootstrapMossDirLater(home);
  ensureHomeMarker(home);
  if (eraseResult !== undefined) writeEraseResult(home, eraseResult);
  const lock: Lock = await acquireLock(dirs.lockPath, dirs.socketPath);
  // The one-time copy of an old install's home (spec §12, item 125), under the lock and before any store opens: a
  // whole staged copy is swapped in (a swap a start cut short is finished), one cut short is removed (the offer comes
  // again). The offer itself is raised once the broker is up (below, after the parts).
  if (homeWasNew) markFresh(home, Date.now());
  try {
    if (applyStagedCopy(home, { log: (line) => console.error(line) }).kind === "swapped") {
      dirs = await bootstrapMossDirLater(home);
      ensureHomeMarker(home);
    }
  } catch (err) {
    lock.release();
    throw err;
  }
  // Lane XC: the MOSS engines that ran on this account since this computer started, read BEFORE this start is recorded
  // (written at every start): the other homes' engines are denied this one's live folders and must deny ours
  // (mount/engine-mounts.ts's hard guard, mount/engine-records.ts).
  const recordsPlace = engineRecordsPlace(hostOs(), home);
  const engineRecords = new EngineRecords({ dir: recordsPlace.dir, boot: currentBootId(hostOs()), ...(process.getuid ? { uid: process.getuid() } : {}) });
  const realMossHome = realPathOf(home);
  const letOtherHomesGo = setOtherMossHomes((engineRecords.thisBoot() ?? []).map((r) => r.home).filter((h) => h !== realMossHome));
  try { engineRecords.note(realMossHome, deniedMossHomes(realMossHome).map((h) => realPathOf(h))); } catch (err) { console.error(`[mounts] this start isn't recorded: ${err instanceof Error ? err.message : String(err)}`); }

  // A3: legacy top-level files an earlier Migration B copied but nothing reads (`mcp.json`,
  // `tools.json`, …). One line when any exist — never touched, only named (`moss doctor` repeats it).
  const deadLegacyLine = describeDeadLegacyFiles(findDeadLegacyFiles(home), home);
  if (deadLegacyLine !== undefined) console.error(deadLegacyLine);
  // Lane A's F8 process holder ships beside a compiled macOS core (scripts/bundled-binaries.ts); without it a bot's
  // commands fall back to process-group tracking, which a packaged build never does (its package gate). Said loudly.
  {
    const holder = missingProcessHolder();
    if (holder !== undefined) console.error(`error: ${holder} is missing beside this moss-core: a bot's commands fall back to process-group tracking, and what they leave running (setsid, double forks) can outlive a pause. Reinstall MOSS.`);
  }


  // WS-25 §7 B: the app reads `harness-token`/`remote-token` without a Keychain prompt once their access
  // list names the app too (`auth/app-token-acl.ts`). Real production boot only — no injected `secrets`,
  // AND the profile's own default home (the app's daemon; any other home is a test's or an operator's
  // experiment, and the items are per-profile, not per-home) — macOS only, never fatal. Skipped outright when
  // the default keychain is LOCKED (a data read there blocks on an unlock dialog, measured even with user
  // interaction disabled — which every call here still runs under, belt and braces).
  // The shadow recovery runs FIRST and whatever the trust target — `ensureTokens` would otherwise mint a
  // fresh token for an original an interrupted migration deleted. The access objects are built once and
  // released after.
  // WS-27, after the boot lock and Migration B, before anything reads or refreshes a credential (the brokers,
  // `ensureTokens`, every session), still under the credential migration lock: the full shadow recovery,
  // then the once-only migration — skipped (recovery kept, no marker) if the keychain locked meanwhile or this
  // process's designated requirement cannot be read. Synchronous, so nothing in
  // this process runs between an item's delete and its add. A failed migration is followed at once by a
  // restore pass, so an item it could not put back is restored from its shadow before `ensureTokens`.
  if (keychainPass !== undefined) finishCredentialPass(keychainPass, home);

  let appTokens: { kc: AppTokenKeychain; trust: AppTokenTrust | undefined; access: AppTokenAccess } | undefined;
  if (keychainPass !== undefined) { // the same guards, and the credential migration lock is held
    try {
      if (!keychainUnlocked(loginKeychain())) throw Object.assign(new Error("the login keychain is locked"), { name: "KeychainLocked" });
      const kc: AppTokenKeychain = { keychain: loginKeychain(), service: keychainService(), log: (line) => console.error(line) };
      const trust = appTokenAclBootTrust({ profile, log: (line) => console.error(line), lookup: applicationPathsForBundleId });
      const access = withKeychainUserInteractionDisabled(() => prepareAppTokenAccess(kc, trust));
      appTokens = { kc, trust, access };
      withKeychainUserInteractionDisabled(() => recoverAppTokenShadows(kc, access));
    } catch (err) {
      console.error(`keychain: the app-token access lists were not checked (${err instanceof Error ? err.name : "error"})`);
    }
  }

  const authority = new TokenAuthority(secrets);
  // A store whose key can't be reached (`locked`) does not end the boot: the engine starts without its tokens, says so (below, once the
  // notices exist) and asks again, backed off, until it is answered (`secrets/boot-tokens.ts`).
  // Linux: the first read never holds the boot up past 20 s (a keyring whose unlock prompt nobody answers), and a keyring that is shut is looked at
  // again often (a look is a short read on the session bus, never a prompt), so the saved keys come back soon after the person signs in.
  const tokenWait = await ensureTokensOrWait(authority, { log: (line) => console.error(line), ...(process.platform === "linux" ? { startLimitMs: 20_000, firstMs: 5_000, maxMs: 30_000 } : {}), ...(opts.tokenAskMsForTests ?? {}) });
  const { tokens, minted } = tokenWait;
  if (appTokens !== undefined && !tokenWait.waiting()) {
    const { kc, trust, access } = appTokens;
    try {
      if (trust !== undefined) withKeychainUserInteractionDisabled(() => migrateAppTokenAcl(kc, access, trust, home, { [TOKEN_NAMES.harness]: tokens.harness, [TOKEN_NAMES.remote]: tokens.remote }, minted));
    } catch (err) {
      console.error(`keychain: the app-token access lists were not updated (${err instanceof Error ? err.name : "error"})`);
    } finally {
      access.release();
    }
  } else appTokens?.access.release(); // waiting for the tokens: nothing to migrate yet
  keychainPass?.lock.release();

  // The user's login-shell PATH, merged into THIS process's environment before anything below can
  // spawn — an app/Sparkle/launchd-launched daemon otherwise inherits LaunchServices' bare
  // `/usr/bin:/bin:/usr/sbin:/sbin`, and every child (the MOSS child and its Bash tool, stdio MCP
  // servers, plugins) would get that. After the lock, so a second daemon that loses the race never
  // pays for a shell; after `ensureTokens`, so a slow or broken rc file (up to the 5 s bound) never
  // delays the tokens a first-boot client is waiting for (P9c-20). Nothing between the lock and
  // here spawns a process. Bounded and never throwing (see `login-shell-path.ts`, which also states
  // the rule every spawn must follow to see the result: pass an env built from `process.env`).
  let stopLoginShellRefresh: (() => void) | undefined;
  if (opts.loginShellPath !== false) {
    // The start files' stamps before the boot run: the timer below runs the shell again only when they change. The
    // home and ZDOTDIR the shell itself gets (its environment), never another.
    const shellEnv = (opts.loginShellPath ?? {}).env ?? process.env;
    const home = shellEnv.HOME !== undefined && shellEnv.HOME.startsWith("/") ? shellEnv.HOME : opts.parts?.userHome ?? homedir();
    const zdotdirs = () => [shellEnv.ZDOTDIR, zshenvZdotdir(home, (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } })]
      .filter((d): d is string => d !== undefined && d.startsWith("/"));
    const stamps = () => profileStamps(home, zdotdirs());
    const digest = () => profileDigest(home, zdotdirs());
    const since = process.platform === "win32" ? "" : stamps();
    const sinceDigest = process.platform === "win32" ? "" : digest();
    const outcome = await applyLoginShellPath(opts.loginShellPath ?? {});
    if (outcome.source !== "disabled") console.error(describeLoginShellPath(outcome));
    // A lookup that fell back is NOT tried again from a bot's sandbox draw (the coordinator's ruling: a draw never runs
    // the person's profile): only when a start file's stamp changes (the timer below) or at the next engine start.
    // The person's shell asked again every ten minutes for their PATH and tool homes (lane PW): what a profile adds after
    // boot is held (`personHeldFolders`); a command's own PATH stays what boot gave it. Off the command's path, unref'd.
    if (outcome.source !== "disabled" && process.platform !== "win32") stopLoginShellRefresh = startLoginShellRefresh(opts.loginShellPath ?? {}, { stamps, since, digest, sinceDigest, log: (line) => console.error(line) });
  }

  const store = new SessionStore(dirs.home, { presentProviders, effortStaleFor: (effort, model, mode) => effortRefusalFor(effort, model, mode) !== undefined });
  const hub = new SessionHub(store);

  // session-activity-hygiene T8: THE activity derivation, filled in by `startIpcServer` below
  // (`onActivityDeriver`) and read live by dispatch's `list_sessions` tool, which is registered long
  // before the server exists. It cannot be built here: two of its five signals come from T5's
  // enforcement, which lives inside the server's scope and is mutually recursive with the derivation
  // — see `IpcServerOptions.onActivityDeriver`. `startIpcServer` is called unconditionally further
  // down (before any turn can run), so the tool never actually observes the unset holder.
  let activityDeriver: ActivityDeriver | undefined;
  /** The raw `working` / `attachedElsewhere` signals (`makeSessionSignalsDeriver`), published by the IPC server like `activityDeriver`. */
  let signalsDeriver: SessionSignalsDeriver | undefined;
  // Dispatch's `session_spawn` (`agent/dispatch-children.ts`): the creation transaction is published
  // by `startIpcServer` (`onSessionCreator`, the `activityDeriver` precedent just above) and the
  // children tracker is built once the driver table exists; the `sessions` capability server reads
  // both live, at call time.
  let sessionCreator: InternalSessionCreator | undefined;
  let dispatchChildren: DispatchChildren | undefined;
  /** SendMessage between MOSS sessions (`agent/session-messaging.ts`): built right after
   *  `dispatchChildren`; every session's `Options.hostMessaging` reads it live. */
  let sessionMessaging: SessionMessaging | undefined;

  const mossHome = dirs.home;
  // An engine that stopped on this home in this process left its writes closed there: this one writes again.
  openFileWritesUnder(mossHome);
  setSyncPathKinds({ mossHome, home: homedir(), temp: tmpdir(), program: dirname(process.execPath) });
  // A bot's own private disk for its socket files on a Mac (fence/socket-disk): ON by default on a Mac, so a bot's own Unix sockets work with no card. `MOSS_SOCKET_DISK=0` turns it off (`=1` keeps meaning on).
  // A unit-test process never has it (nothing attaches a disk from a test on a developer's Mac; the rows that attach one run only on a GitHub-hosted runner). It never costs function: a bot with no disk (it cannot be made
  // or attached in time) runs its commands as they run with the feature off (fence/socket-disk/hook.ts).
  const socketDisks = socketDiskWanted({ os: hostOs(), env: process.env.MOSS_SOCKET_DISK, unitTest: isUnitTestProcess() })
    ? new SocketDisks({ home: mossHome, ops: hdiutilOps(), log: (l) => console.error(`[${l}]`), measure: (m) => console.error(`[socket-disk: first command cost ${JSON.stringify(m)}]`) })
    : undefined;
  if (socketDisks !== undefined) void socketDisks.reapOrphans();

  // Settings surface (role-health, 2026-09-18): quiet per-role failure notes for the Mac app's
  // Roles pane — see `providers/role-health.ts` for the full design. Constructed unconditionally
  // and this early because one of its consumers (dispatch, wired below via `hub.addObserver`) needs
  // no `agentProvider` at all, and every other consumer (titler/reviewer/dreamer/cleaner/research,
  // plus the two `settings.modelRoles`/`settings.setModelRole` RPC handlers) shares this ONE
  // instance rather than each holding its own view of the same on-disk file.
  const roleHealth = new RoleHealthRegistry(mossHome);

  // Loaded once, up front, so the settings-derived plugin consent (below) is available before
  // the SkillStore and PluginStore are built. A malformed settings.json degrades to `null` here
  // — the agent gets disabled further down rather than crashing daemon startup.
  //
  // P8a Task 12 HOISTED this above the reaper's boot sweep (it used to sit just below): the runtime
  // spine's boot block between them reads `settings.provider.type` for §17's backfill, and recovery
  // has to run BEFORE the reaper — a reaper pass reads the product index that recovery's step 1 is
  // what rebuilds. `loadSettings` depends on nothing but `dirs.settingsPath`, so the move is a
  // reordering of two independent statements, not a change of behaviour.
  let settings: ReturnType<typeof loadSettings> | null;
  try {
    // WS-20 (review round 2, M5): `persistMigration: true` — this boot hook, WITH presence in
    // hand, is the ONLY writer of a migrated v3 settings file (see `loadSettings`'s own doc).
    // WS-21: the live holder never carries the keys that moved to `sdk/` (`withoutMovedKeys`) — their
    // only doors are the `sdk…` readers, so no reader here can see a stale copy kept for a downgrade.
    settings = liveSettingsView(loadSettings(dirs.settingsPath, { presentProviders, persistMigration: true }));
    // Task 17: the engine leg no longer exists — a `winterLeg.<mode>: false` is accepted for one
    // release, reported here (and by settings-apply on a hot edit), never obeyed.
    for (const key of winterLegDisabledKeys(settings)) console.error(`settings: runtimes.winterLeg.${key} = false — the engine leg no longer exists; ignored`);
    // WS-23: the retired official leg's settings (`claudeExecutable`, `official.*`,
    // `handoff.crossRuntime`) still load and are reported here, once — same "accepted, logged,
    // ignored" posture as winterLeg above (settings-apply reports a hot edit).
    const retired = retiredRuntimeSettingKeys(settings);
    if (retired.length > 0) console.error(`settings: ${retired.join(", ")} — the official claude runtime was retired (every model runs on the MOSS runtime); ignored`);
  } catch (err) {
    console.error(`settings unavailable, agent disabled: ${(err as Error).message}`);
    settings = null;
  }

  // ── WS-21 (spec §8): Migration C, phase 1 ──────────────────────────────────────────────────────
  // Only on a build whose router applies run homes (on router 0.0.11 the old layout IS the layout).
  // ORDER, four ways: after the lock (an idle live daemon holds no transcript lease — only the lock stops
  // a second daemon renaming `projects/` under it); after the settings load (its v2→v3 persist is what
  // the split reads); before the boot split below (so preflight's backups capture the pre-split state
  // and the migration's own split step is the one that copies); before the runtime spine (backfill and
  // recovery read the store and `backend_root`). The profile's default home migrates by itself; any
  // other home in the old layout refuses boot until `moss migrate --sdk-home --home <dir>` runs. A
  // preflight refusal refuses BOOT — the supported build must never start writing `sdk/projects` while
  // `<home>/projects` still holds the store. Phase 2 runs at the late site, once the router exists.
  // A home that is not the old layout and holds no Migration C manifest is marked current here, before anything of
  // this boot writes a folder the old layout names (`agents/` takes botless agents' transcripts): from then on it is
  // never read as the old layout, whatever it holds.
  let oldLayout = linkedRouterSupportsRunHome() ? oldLayoutMarkers(home) : [];
  if (oldLayout.length > 0 && ranOnRunHomeBuild(home)) {
    console.error(`migration C: ${home} reads as the old layout (${oldLayout.join("; ")}), but a run-home build already ran on it — marked current, nothing migrated`);
    oldLayout = [];
  }
  if (linkedRouterSupportsRunHome() && oldLayout.length === 0 && migrationCState(home).kind === "absent" && !markCurrentLayout(home)) {
    console.error(`migration C: couldn't mark ${home} as the current layout`);
  }
  if (oldLayout.length > 0) {
    try {
      console.error(`migration C: ${home} reads as the old layout: ${oldLayout.join("; ")}`);
      if (!isDefaultMossHome(home, profile, opts.migration?.homedirOverride)) {
        throw new MigrationCRefused("sdk_home_migration_required", `migration C: ${home} is in the old layout (${oldLayout.join("; ")}) and is not the profile's default home — stop, then run \`moss migrate --sdk-home --home ${home}\``);
      }
      await runMigrationC(home, { log: (line) => console.error(line), reconcileAvailable: true, convertLegacyPlugins: convertLegacyPluginsForMigration });
    } catch (err) {
      try { store.close(); } catch { /* already closed: nothing to release */ }
      lock.release();
      throw err;
    }
  }

  // A home an earlier build migrated has `agents` as a link to `sdk/agents`, through which no botless agent's transcript
  // is written: it becomes a real folder again, its transcripts moved back (`repairAgentsLink`; idempotent, never throws).
  if (linkedRouterSupportsRunHome()) repairAgentsLink(home, (line) => console.error(line));

  // WS-21 (spec §4.1, §8): the settings split — every boot, every home, every build (the runtime-facing
  // keys are read from `sdk/` only since L3.2). Under the lock, before anything reads them. Once per key;
  // never throws; `settings.json` itself is never written.
  splitSettingsToSdk(home, { log: (line) => console.error(line) });

  // Settings that moved from the core to a plugin go into that plugin's own settings, once, before anything reads them
  // (the table of rows in migration/settings-moved-to-plugins.ts).
  moveSettingsToPlugins(home, { log: (line) => console.error(line) });
  // The figure left the core for the bundled avatar plugin: the person's pick and their own models go with it, once.
  moveFigureToAvatarPlugin(home, { log: (line) => console.error(line) });

  // The skills MOSS ships that a child must be able to LOAD (`computer-use`): a managed copy in the user's
  // skill tier, `sdk/skills/` — the builtin tier is staged into no run folder. Every boot, every home, after the
  // sdk home exists and Migration C has had its turn; only where a session loads that tier at all (a build whose
  // router applies run homes — on the old layout `sdk/` is not the skill store, and a copy there would only
  // confuse Migration C). Never throws, never overwrites the user's own or edited copy, never re-creates a
  // deleted one (`migration/builtin-skills.ts`).
  // The `computer-use` skill describes the script computer tool, so it is kept only where that tool's helper is
  // present (a MOSS that ships none removes its own untouched copy); a daemon with an injected helper asks that one.
  // The tool itself is re-read live at each session's build, so a helper installed while the engine runs is
  // offered from the next session; this skill copy is seeded or retired here, at engine start only.
  if (linkedRouterSupportsRunHome()) {
    seedBuiltinSkills(home, {
      ...(helperAppPresent(profile, opts.computerUse?.launcher) ? {} : { retire: ["computer-use"] }),
      log: (line) => console.error(line),
    });
  }

  // ── The runtime spine (P8a, WS-16) ────────────────────────────────────────────────────────────
  // Open `runtimes/runtime-state.db`, run §13's twelve recovery steps, catch the §17 backfill up,
  // and arm the §16 retention sweep — ALL of it before the reaper below and long before the socket
  // exists, because §13's recovery must have finished before any client can ask this daemon about a
  // session. A store that will not open costs runtime routing and NOTHING else: `runtimeState`
  // carries `{ unavailable }`, the failure is logged, and boot continues (nothing else in the
  // daemon depends on the spine in 8a). See `runtime-state/wiring.ts` for the whole sequence.
  const runtimeState = await startRuntimeState({
    home: mossHome,
    store,
    settings: () => settings, // LIVE holder, re-read per sweep — never a boot snapshot
    log: (line) => console.error(`runtime-state: ${line}`),
    // WS-20 (review round 2, M5): threaded through to `migrateModelRefsToTags`'s own rule-5
    // tie-break — same presence this boot hook already computed for the settings migration above.
    presentProviders,
    // WS-21 (spec §3.8): on a run-home router the claude staging sweep waits for the router's own
    // reconcile (the late pass after `createWinterRuntimeSdk`, below) — nothing is deleted unreconciled.
    ...(linkedRouterSupportsRunHome() ? { recovery: { deferClaudeResumeSweep: true } } : {}),
  });
  const runtime = runtimeStateOnline(runtimeState);
  opts.bootOrderForTests?.("runtime-state-recovered");
  const coworkRecords = runtime ? new CoworkRepository(runtime.db) : undefined;
  const onStoredSessionDeleted = createCoworkSessionDeletionHook(coworkRecords, runtime?.onSessionDeleted);

  // session-activity-hygiene T6 (spec §2): the empty-session reaper's boot sweep — once, here,
  // right after store/hub exist and before anything can attach to anything. Catches sessions left
  // empty by a previous run that never triggered another `session.create` (that sweep only fires at
  // the NEXT mint) — without this, a daemon that's never asked to create a session again would keep
  // an old empty one forever. Synchronous (nothing is replying at boot to protect) and wrapped in
  // its own try/catch anyway (the same caution this file already gives other best-effort boot steps,
  // e.g. the settings load above) even though `reapEmptySessions` is designed to never throw.
  //
  // The shared deletion hook removes runtime state and canonical Cowork fanout before
  // drivers exist. With an unavailable spine both hook legs are absent/no-op.
  try {
    reapEmptySessions({ store, attachedCount: (id) => hub.attachedCount(id), home: dirs.home, onDelete: onStoredSessionDeleted });
  } catch (err) {
    console.error(`empty-session boot sweep failed: ${(err as Error).message}`);
  }

  // `trustRecordFile`: the same path the write fences name (`controlPlaneDenyRules`/`sandboxConfigFor`).
  const trustStore = new TrustStore(trustRecordFile(mossHome));
  // Task 7 (CC project-folder-mechanics): the ONE cwd-keyed "effective settings" resolver for the
  // whole daemon — `base` reads the reassignable `settings` holder above LIVE (same hot-settings
  // shape as memoryEnabledHot/hooksEnabledHot below: a watcher-driven reload swaps in a NEW object
  // in place, and this thunk re-reads that same binding on its NEXT call, never a boot snapshot).
  // Constructed here — after both `trustStore` and the initial `settings` load exist, before
  // anything that needs it — so it's reachable from every getter below that wants a per-project
  // view of settings.json (today: the `permissionRules`/`dangerousDomainsAdded` getters further
  // down; later tasks convert more getters against this SAME instance, never a second one, so
  // there is exactly one mtime cache per project cwd for the whole daemon).
  const projectSettings = new ProjectSettingsResolver({ base: () => settings, trust: projectScopeTrust(trustStore) });
  // Review I2 (lane B): the daemon's own record of rules the user approved "in this project" from a
  // card (`<home>/permissions/projects.json`). WS-21: RETIRED as a store — nothing writes it any more (a
  // card's "in this project" answer goes to the trusted project's `.moss/settings.local.json`,
  // `agent/saved-answers.ts`); what an older build recorded is still READ (on a build whose router does
  // not apply run homes), reported by `moss doctor` and moved by `moss migrate-project`.
  const approvedProjectRules = new ApprovedProjectRules({ mossHome });
  // fix-wave B (I1): every per-project getter below resolves at the REPO ROOT, matching
  // `globalAllow`'s own `projectRoot` (engine.ts's `repoRootFor(cwd)`) — NOT the raw session cwd.
  // Before this, a SUBDIRECTORY session read a DIFFERENT `.moss/settings.json` than
  // `globalAllow`/`editPathRules` did for the identical repo, so a repo-root settings.json was only
  // half-honored: `permissions.allow` picked it up, but `dangerousDomains.added` (and
  // reviewer/toolSearch/hooks/lsp) silently didn't — same-file keys diverging on which cwd they're
  // even resolved against was never intended, and it made a project-configured dangerous domain
  // fail-OPEN (card-less) for any subdir session. `repoRootFor` is memoized per canon(cwd) (a git
  // spawn only on first sight of a dir) and falls back to the dir itself outside a git repo, so
  // this is perf-neutral and a non-repo cwd behaves exactly as before.
  // R.3 residual (controller ruling): the PROJECT scope's root is the cwd's own git top — a linked
  // worktree's own `.moss/`, where the run home reads the project tier and `--scope project` writes
  // (`projectScopeRootFor`, `localScopeKeyFor`'s sibling) — and the resolver above trusts it per
  // `projectScopeTrust` (keyed on the repository, so a worktree of a trusted repo is trusted).
  const projectRootOf = (cwd?: string | null): string | null => (cwd ? projectScopeRootFor(cwd) : null);
  // Critical 1 fix, whole-branch review (2026-07-28): the user-added half of the effective
  // dangerous-domain list, SAME live-settings shape engine.ts's own EngineConfig.dangerousDomainsAdded
  // getter (below) already used for the code-mode fetch approval-card floor — hoisted into ONE shared
  // const here so `Search`'s withhold logic, the `browser` tool's hard block and the floor the daemon
  // hands the child's own `WebFetch` (`Options.web.blockedDomains`) all read
  // the IDENTICAL effective list that floor does, never a second independently-maintained getter.
  const dangerousDomainsAdded = (cwd?: string): string[] | undefined =>
    projectSettings.effective(projectRootOf(cwd))?.permissions?.dangerousDomains?.added;
  // B2 Task 2: the panel command channel's pending-command registry (`panel/commands.ts`). Built
  // unconditionally, the same reasoning as `hardware` further down — driving the user's panel has
  // nothing to do with whether an LLM provider is configured, and a `panel.commandResult` can arrive
  // on any daemon. `emit` is `hub.broadcastTransient`, NOT `providerLink.push`: unlike a hardware
  // verb (aimed at the one provider connection), a panel command belongs to a SESSION and goes to
  // whoever is attached to it — which is precisely why first-result-per-commandId dedup is needed.
  //
  // B2 Task 4 HOISTED it here, from just below the `if (agentProvider)` block to just above it. Its
  // only dependency is `hub` (constructed far above), and the browser tool — registered inside that
  // block — must dispatch into the SAME registry the `panel.commandResult` handler resolves against,
  // or every command would time out against an empty map.
  const panelCommands = new PanelCommandRegistry({
    emit: (event) => { hub.broadcastTransient(event.sessionId, event); },
  });
  // Output styles (CC-parity phase 2, Task 4): per-project effective outputStyle, repo-root-keyed
  // via the SAME projectRootOf as every other getter here — a trusted project's `.moss/settings.json`
  // outputStyle applies; an untrusted project's is ignored (ProjectSettingsResolver.effective()'s own
  // trust gate). Resolution itself (name -> ResolvedStyle, incl. the slug-guard against a
  // project-supplied name escaping the output-styles dir) lives in OutputStyleStore.resolve — this is
  // just the name lookup.
  const outputStyleStore = new OutputStyleStore({ mossHome, trust: trustStore, legacySettings: () => settings });
  // WS-24 (router 0.0.15): a repository never picks the output style -- the run-home builder drops a
  // project or local tier's `outputStyle` (and never lets a project style redefine a user/built-in
  // name), so the daemon reads the user tier alone (`sdk/settings.json`, `sdkOutputStyle`) and what it
  // reports can't disagree with what the child runs. (WS-21 had let a trusted project's overlay win.)
  const outputStyleFor = (_cwd?: string | null): string | undefined => sdkOutputStyle(mossHome);
  // CC-parity phase 3 (Workflows, Track C Task C2): built unconditionally, same "no engine
  // dependency" precedent as `outputStyleStore` just above — workflow.list's "saved" section and
  // workflow.run's by-name resolution work even on a no-agentProvider daemon (only launching a
  // resolved/inline script needs the WorkflowRuntime below, which DOES require an engine).
  const workflowStore = new WorkflowStore({ mossHome, trust: trustStore });
  const pluginStore = new PluginStore({
    mossHome, consents: settings?.plugins?.consents, log: (m) => console.error(m),
  });
  // Built unconditionally (Phase 4b Task 4): shortcut.register/tile.update/provider.register are
  // plain latest-per-plugin storage, independent of whether an LLM provider (and thus a
  // ToolRegistry/PluginSupervisor) exists — a plugin process started outside the supervisor (e.g.
  // manually, for development) can still register contributions over a plain plugin-role hello.
  const pluginContrib = new PluginContribRegistry();
  // Plugin hooks runtime (Phase 4f Task 2): the registry itself is built unconditionally, same
  // precedent as `pluginContrib` above — it's cheap in-memory state, independent of whether an LLM
  // provider is configured. Rebuilt below (once `allPlugins` exists) at boot, and again by
  // ipc/server.ts's plugin.enable/disable/remove/setConsent handlers via the SAME instance (passed
  // through startIpcServer's opts) — mirroring how `contributes.mcpServers` attaches at scan time,
  // but ALSO hot-rebuilt on lifecycle changes (unlike MCP servers today), matching Tier-2's
  // hotApplyStart/hotApplyStop precedent for "no restart needed" plugin changes.
  const hookRegistry = new HookRegistry();
  // The plugin registry once it opens (`startPlugins`, below), for what a hook's plugin was granted.
  const projectWriteRegistry: { current?: OpenedRegistry } = {};
  // WS-21 (L4 request 2): the store lists the user, self, project and builtin tiers; a plugin's skills are
  // claude-native content now (the runtimes load them, and `skills.list`'s plugin half is lane L4's).
  const skillStore = new SkillStore({ mossHome, trust: trustStore });
  // File-based memory (MEMDIR, T1 — design doc `2026-07-15-file-based-memory-design.md`): a live
  // getter over the `settings` holder (assigned above; reassigned in place by the hot-settings
  // watcher below), read fresh by BOTH the write-root join (`sessionDirs`, just below) and the
  // assembler's injection — a `memory.enabled`/`memory.directory` edit applies to the session's
  // NEXT tool call / turn, no daemon restart, same shape as `hooksEnabledHot` further down.
  // WS-21: `memory.enabled`/`memory.directory` moved to `sdk/settings.json` as claude's
  // `autoMemoryEnabled`/`autoMemoryDirectory` (`sdkAutoMemory`, read live — an edit applies on the next
  // read, no restart). Same default: ON unless explicitly false.
  const memoryEnabledHot = (): boolean => sdkAutoMemory(mossHome).enabled;
  const memoryDirectoryHot = (): string | undefined => sdkAutoMemory(mossHome).directory;
  // session-activity-hygiene T7 (spec §3): the session cleaner's own switch, on exactly the
  // `memoryEnabledHot` terms one line up — a live getter over the reassignable `settings` holder
  // (the settings watcher swaps a NEW object into that same binding), so a `cleaner.enabled` edit
  // takes effect on the very next cleaner pass with no daemon restart in either direction. Read
  // inside `SessionCleaner.runPass`, first thing, every pass.
  const cleanerEnabledHot = (): boolean => (settings ? cleanerEnabledFrom(settings) : true);
  // `relocatedKey` is P8b-17's live half: if WS-16 §17 phase 5 has relocated this project's tree to
  // the compatibility key, this is what finds it — the same fact the session's runtime record
  // carries, reachable from a bare cwd (memory-dir.ts's own doc). Read through the `runtime` handle
  // on every call, never snapshotted: flipping `runtimes.migrations.memoryKeys` on a RUNNING daemon
  // moves the trees, and the next memory read has to follow them. Absent (no runtime store, or
  // nothing relocated) leaves the derivation exactly as it was.
  const memoryDirOf = (cwd: string): string =>
    memoryDirFor(cwd, { mossHome, directory: memoryDirectoryHot(), relocatedKey: (k) => runtime?.relocatedMemoryKey(k) });
  const branchPrefix = (): string => settings?.coding?.branchPrefix ?? BRANCH_PREFIX;
  const memoryGlobalDirOf = (): string => globalMemoryDirFor({ mossHome, directory: memoryDirectoryHot() });
  const assembler = new ContextAssembler({
    mossHome, trust: trustStore, skills: skillStore,
    memory: {
      enabled: memoryEnabledHot,
      dirFor: memoryDirOf,
      // Dreaming (Phase 7b): the reserved `_assistant` bucket — deliberately NOT run through
      // `settings?.memory?.directory` (unlike `memoryDirOf`/`memoryGlobalDirOf` above): honoring
      // the relocation override would collapse this bucket into the project bucket and leak dream
      // memories into code sessions (see assistantMemoryDirFor's own doc comment).
      assistantDir: () => assistantMemoryDirFor({ mossHome }),
    },
    // Output styles (CC-parity phase 2, Task 4): main-conversation only — assemble() itself skips
    // this resolver under a basePromptOverride (dispatch coordinators/subagents keep their own base;
    // see context.ts's assemble()), so wiring it here — and NOT into the :514 AgentStore's
    // baseInstructions (a separate, subagent-only object) — is what keeps styles out of subagents.
    styleResolver: (cwd: string | null) => {
      const name = outputStyleFor(cwd);
      if (!name || name === "default") return null;
      const s = outputStyleStore.resolve(name, cwd);
      if (!s) { console.error(`output-style: unknown style "${name}" — using default`); return null; }
      return s;
    },
    // Phase 9c (P9c-4): the SAME reassignable `settings` holder every other hot getter here reads —
    // a settings-watcher reload swaps a NEW object into this binding, so this always sees the
    // current value, never a boot snapshot.
    legacySettings: () => settings,
    // Review M1 (P9c-4): the SAME `projectSettings` instance every other permissions/dangerous-
    // domains getter above reads, at the SAME repo-root resolution (`projectRootOf`, fix-wave B I1)
    // — a settings-overlay legacy fallback folds into the assembler's one combined notice.
    legacySettingsOverlayPathsFor: (cwd: string | null) => projectSettings.legacyOverlayPathsUsed(projectRootOf(cwd)),
  });
  // T2 (design doc "migration importer"): one-time-per-fact, idempotent best-effort import of
  // Phase 5b's MemoryStore facts into MEMDIR files, run at boot whenever memory.enabled's
  // BOOT-TIME value (not hot — this ONE call runs once, here, not re-checked per turn like
  // `memoryEnabledHot` above) is on. Never touches/deletes the old store (see
  // memory-migrate.ts's own doc comment) — a later `memory.enabled: false` still finds the
  // original data untouched. Failure is logged, never fatal to daemon boot (same "degrade, don't
  // crash" precedent as the settings-load try/catch above). T3 (task-23) added a SECOND,
  // hot-triggered call site for the SAME idempotent importer — see `makeApply`'s `migrateMemory`
  // dep below (wired further down, near the `if (agentProvider)` block's settings-watcher setup)
  // — so a mid-session `memory.enabled` false→true flip no longer waits for a restart either.
  if (memoryEnabledHot()) {
    try {
      migrateMemoryStore({ mossHome, trust: trustStore, directory: memoryDirectoryHot(), relocatedKey: (k) => runtime?.relocatedMemoryKey(k) });
    } catch (err) {
      console.error(`memory migration skipped: ${(err as Error).message}`);
    }
  }
  // Phase 5b Task 2: ONE MemoryStore for the whole daemon (fact-file CRUD is the single-writer
  // contract §4.8 requires — daemon RPCs (ipc/server.ts's memory.*) must share this exact
  // instance, never open a second one). Built unconditionally, same "needs only mossHome/trust,
  // no provider" precedent as skillStore/assembler just above — a provider-disabled daemon (or a
  // future read-only RPC) can still serve memory state.
  //
  // T1 (file-based memory) supersedes this store's TOOL surface (memory_read/write/delete are
  // deleted — see agent/tools/memory.ts's removal) and, whenever `memory.enabled` (above) is on,
  // the assembler's OWN injection of this store's data (context.ts's legacy branch, which reads
  // these exact `<mossHome>/memory/MEMORY.md` / `<cwd>/.moss/memory/MEMORY.md` paths, is skipped
  // in favor of the new per-project MEMDIR). T2 rewires the memory.* RPCs (below, `memoryFiles`)
  // to read/write MEMDIR files whenever `memory.enabled` is on, falling back to THIS store
  // unchanged when it's off — the store instance itself and its on-disk data stay untouched
  // either way (the escape hatch, and the migration importer's source, both need it intact).
  const memoryStore = new MemoryStore({ mossHome, trust: trustStore });
  // Built unconditionally (needs only store, no provider) so the server's session.addDir /
  // setCwd handlers always have live roots to work with, even when the agent is disabled.
  const sessionDirs = new SessionDirectories((sid) => {
    const m = store.meta(sid);
    // working-directories T5 (spec §1: "the engine's writableRoots derives from the row"): the
    // session's own working directories come from the `dirs` column, not from the single `cwd`
    // column. For every row that has never been written this is byte-identical — T1's lazy
    // migration derives `[{path: cwd, locked: true}]` from that same column, verbatim — so this
    // list is unchanged for every pre-branch session while picker/RPC/dirGrant-adopted dirs now
    // reach the fence (and survive a daemon restart, which `SessionDirectories.added` never did).
    // `primary` keeps the `cwd` column FIRST when it has one: it is what `enter_worktree`/
    // `session.setCwd` move, and the turn already runs there. A workdir-less session that has
    // adopted a primary has no cwd column yet, hence the `dirs[0]` fallback — the SAME precedence
    // engine.ts's `primaryDir` uses.
    const row = store.dirs(sid);
    const primary = m.cwd ?? row[0]?.path ?? null;
    const roots: string[] = [];
    if (primary) roots.push(primary);
    // I-2 fix (whole-branch review): realpath-or-SKIP each row entry — mirrors the SAME idiom
    // engine.ts's `writableRoots` Edit-dirs loop already documents and uses. `SessionDirectories`'s
    // own `canon()` falls back to the RAW path on a realpath failure rather than dropping it (that
    // fallback is deliberate and pinned elsewhere — it's what lets `remove()` still find a since-
    // deleted added dir), so an unguarded push here reaches bash.ts's `roots.map(realpathSync)` and
    // ENOENT-crashes EVERY bash call in the session the moment one row entry doesn't exist yet (an
    // RPC/TUI/`session.setDirs` door can add a path without mkdir'ing it — only the dirGrant door
    // does). Skipping costs nothing: `roots(sid)` recomputes on every call, so a skipped entry
    // re-enters the fence the instant the directory is actually created.
    for (const d of row) {
      try { roots.push(realpathSync(d.path)); } catch { /* not yet on disk — skip, never widen with a missing root */ }
    }
    // Everything below is keyed off the PRIMARY: the project-local permission dirs are
    // project-scoped, so a session with no primary at all (workdir-less) simply has none of them.
    // The outputs dir (further down) is NOT project-scoped and is folded in regardless — that is
    // what keeps a workdir-less session writable in its own delivery folder. The MEMDIR is ALSO
    // folded in for a workdir-less session (working-directories T6, spec §2: "MEMDIR for
    // workdir-less sessions: the shared `_assistant` bucket") — `assistantMemoryDirFor` is the ONE
    // spelling of that path (the ContextAssembler's own assistant-mode branch and the Dreamer share
    // it), gated on the SAME `memoryEnabledHot()` the with-dirs branch below reads.
    //
    // Ordering is deliberately OUTDIR-FIRST here, the reverse of the with-dirs branch further down
    // (MEMDIR then OUTDIR): T5 pinned `$OUTDIR` as `roots[0]` for a primary-less session (a
    // workdir-less relative fs-tool path resolves there — engine.test.ts's own "never the daemon's
    // cwd" pin) BEFORE this MEMDIR fold existed, and that pin must survive memory being enabled.
    if (!primary) {
      roots.push(ensureOutdir(mossHome, sid));
      if (memoryEnabledHot()) {
        const memDir = assistantMemoryDirFor({ mossHome });
        mkdirSync(memDir, { recursive: true });
        roots.push(memDir);
      }
      return roots;
    }
    roots.push(...sessionPermissionDirs(mossHome, primary, trustStore));
    // T1 write-root join (design doc: "the tmpDir pattern" — a plain, ungated, auto-provisioned
    // root, mirroring how `sessionTmpDir` needs no user approval either): whenever file-based
    // memory is enabled, the session's MEMDIR joins the SAME write-fence `roots` the `write`/`edit`
    // tools (fs-write.ts) and bash's OS-sandbox writable set (bash.ts) already resolve against —
    // no new fencing mechanism, just one more entry in the list every other grant here (permission
    // dirs, an out-of-root write/edit grant, `enter_worktree`) already goes through. `roots(sid)` is
    // SESSION-scoped (not per-thread): an isolated worktree child gets `rootsOverride` instead,
    // which REPLACES this list wholesale (engine.ts), so it never sees MEMDIR — but a plain
    // (non-isolated) child thread shares the session's roots exactly as it already shares every
    // other grant here; there is no thread-scoped write-fence in this codebase to exclude it
    // further without a broader refactor (see task-21-report.md's "concerns" for this nuance).
    // mkdir here (not inside `memoryDirFor`, which stays a pure path computation for easy unit
    // testing) is the SAME "create on demand, every call, idempotent" precedent session-tmp.ts's
    // `sessionTmpDir` already sets — cheap relative to the git spawn `memoryDirFor` itself already
    // memoizes.
    if (memoryEnabledHot()) {
      // T5: keyed off `primary`, not `m.cwd` — identical for every session that has a cwd column,
      // and the only sane key for one that reached its primary by adopting a dir. (Spec §2 gives a
      // workdir-less session the shared `_assistant` bucket instead; that is T6's own task.)
      const memDir = memoryDirOf(primary);
      mkdirSync(memDir, { recursive: true });
      roots.push(memDir);
    }
    // working-directories T4: the session's own delivery folder — `<mossHome>/outputs/<sid>` —
    // joins the SAME write-fence roots the MEMDIR just above does, and by the identical mechanism:
    // one more entry in this session-scoped list, no new fencing/grant machinery. Unlike the MEMDIR
    // this is NOT gated on a settings flag — the outputs dir is a core primitive, always available.
    // Keyed by `sid` (this closure's own parameter, never a bare `~/.moss/outputs/` prefix), which
    // is exactly what keeps ANOTHER session's outputs dir OUT of this list — `grantDeniedPrefixes:
    // [mossHome]` (below) still refuses it for every session but this one.
    roots.push(ensureOutdir(mossHome, sid));
    return roots;
  });

  // Built unconditionally (needs only store/sessionDirs, no provider) so background tasks
  // spawned before the agent is enabled (or during tests without a provider) still have a
  // registry to land in; the bg.* IPC handlers work regardless of agentProvider.
  const bgRegistry = new BackgroundTaskRegistry({
    emit: (sid, e) => hub.append(sid, e),
    spawnCtx: (sid) => {
      const m = store.meta(sid);
      // working-directories T5: a workdir-less session (no cwd column, empty dirs row) can now run
      // turns — its shell starts in the session tmp dir (scratch by default; deliverables are
      // deliberate copies into $OUTDIR), the SAME fallback the engine gives a foreground turn and
      // `bash.ts` itself keeps as a defensive last resort. Before this, `m.cwd!` handed a `null`
      // straight to `realpathSync` in the bash tool.
      const dirs0 = store.dirs(sid)[0]?.path;
      return { cwd: m.cwd ?? dirs0 ?? sessionTmpDir(sid), roots: sessionDirs.roots(sid), tmpDir: sessionTmpDir(sid) };
    },
  });

  // Unconditional (not gated on agentProvider): tool-call approvals need it only when the agent
  // is enabled, but peripheral lease acquisition (below) follows the SAME approval-broker
  // machinery under `ask` policy regardless of whether an LLM provider is configured — leasing is
  // an independent feature (spec §A1). An unused, empty broker behaves identically to the
  // previous `null` for approval.respond (nothing pending either way).
  const approvalBroker = new ApprovalBroker();
  // WS-27: MCP URL-mode elicitation cards — their own broker, answered only by the local-only
  // `elicitation.respond` (never `approval.respond`, which the phone can reach).
  const elicitationBroker = new ElicitationBroker();

  // Hotfix (credential material, P8b): boot-time, idempotent, one-way — promotes the legacy raw
  // openai-api-key / codex-access-token(+4) records into the JSON material records the spawned
  // MOSS child actually reads (auth/credential-material.ts). Unconditional and BEFORE
  // createProvider below (even when `settings` is absent, and regardless of whether
  // `opts.agentProvider` was injected) — this `secrets` store is the daemon's own real one
  // (`KeychainSecretStore` in production, whatever a test injected) every time this function
  // boots, so there is never a reason to skip it. Never throws (see the module's own doc comment);
  // status words only in the log line, never a value.
  const credentialMigration = await migrateLegacyCredentialMaterial(secrets);
  console.log(`credentials: openai ${credentialMigration.openai}, codex-oauth ${credentialMigration.codexOauth}`);

  // 2026-09-19: the internal-jobs view and router — built AFTER `migrateLegacyCredentialMaterial`
  // above, deliberately, because that migration can WRITE `openai:default`/`codex-oauth:default` and a
  // view seeded from the boot probe (line ~374, taken before it ran) would otherwise miss a
  // just-migrated key until the first credential write. `bootPresence` still seeds it so the probe is
  // not paid twice, and the `refresh()` below (eligible slots only, ~94 rows) is what makes it true.
  //
  // `null` ONLY for `opts.agentProvider === null` — the deliberate "no internal jobs" boot
  // (`runtime-state/probe.ts`, and the tests that assert a provider-less daemon). Everything else gets
  // a router: a home with no credential yet is a router whose every `resolve()` refuses, NOT the
  // absence of one, which is the whole point — storing a key then works with no restart.
  // The person's sign-ins on his paired computers (lead L12's key sync, sync/refresher.ts): started beside the key sync
  // once the links are up. Until then (and on a computer with no links) each renewal seam renews here, as before.
  let signInSync: SignInSync | undefined;
  // Every renewal seam goes through this gate: within 30 s of the start it waits for the sign-in sync; with the sync up,
  // its router; without it, the role this computer last recorded per sign-in (renewed here only when this computer
  // renews it or none is recorded; another computer's is never posted from here). Settled once the links' start ends.
  const signInGate = new SignInGate({
    home: mossHome, granted: [CREDENTIAL_MATERIAL_NAMES.codexOauth],
    // This device's id once its key is read (declared below); before that no recorded role is taken for this computer's.
    self: () => { try { return liveDeviceId; } catch { return undefined; } },
    log: (line) => console.error(line),
  });
  /** A sign-in slot's renewal (the Codex slot). Hoisted: the internal jobs' router is built before the refreshers. */
  async function renewSignInSlot(account: string): Promise<void> {
    return signInGate.renewAccount(account, (a) => codexGrant(a));
  }
  let internalView: InternalProviderView | undefined;
  /** What is reached with the person's MOSS account and on now, once the plugins' sign-ins can be read. */
  let byAccountOn: (() => Promise<ReadonlySet<string>>) | undefined;
  let internalRouter: InternalRouter | null = null;
  if (opts.agentProvider === null) {
    internalRouter = null;
  } else if (opts.agentProvider !== undefined) {
    // An injected double: every role resolves to it, which is what those tests assert.
    internalView = staticInternalProviderView(presentProviders);
    internalRouter = staticInternalRouter({ view: internalView, provider: opts.agentProvider.provider, model: opts.agentProvider.model });
  } else if (settings) {
    internalView = createInternalProviderView({ secrets, seed: presentProviders, byAccount: async () => (await byAccountOn?.()) ?? new Set() });
    // N-2 (review): ONE probe at boot, not two. `presentProviders` is `credentialPresenceFrom`'s own
    // result from a few hundred lines up, and the ONLY thing that can have moved it since is
    // `migrateLegacyCredentialMaterial` just above — which reports, per provider, whether it actually
    // wrote anything. So the seed stands unless it did. `quiet`: the summary below is the boot's one
    // line about this, and without it a re-probe would print the seed→probe diff as well.
    if (credentialMigration.openai === "migrated" || credentialMigration.codexOauth === "migrated") {
      await internalView.refresh({ quiet: true });
    }
    // The internal jobs' Codex 401 renews through the computer that renews the sign-in (`store.refresh`), never by a
    // grant of their own.
    internalRouter = createInternalRouter({
      view: internalView, secrets,
      renewal: { handles: (account) => account === CREDENTIAL_MATERIAL_NAMES.codexOauth, renewAccount: (account) => renewSignInSlot(account) },
    });
    // THE boot line, replacing the every-boot "the daemon's internal provider only builds for
    // codex-oauth/openai … are inert" one. Accurate in both directions: which providers MOSS's own
    // jobs can run on, or — when none — exactly why and what would fix it. The SAME sentence
    // `view.refresh()` prints on a later change (`InternalProviderView.summary`), never a second
    // spelling of the same fact, and never a credential value.
    // One line: those providers, and which model each job runs on and why (the light model of a family, the owner's
    // ruling 2026-11-21).
    console.error(`${internalView.summary()}; ${describeInternalJobModels(settings, internalView.snapshot())}`);
  }

  /**
   * 2026-09-19: the RETIRED single-instance handle. `createRebindableProvider` is no longer called on
   * a production boot at all — `internalRouter` above owns every internal call, one `Provider` per
   * credentialed provider, resolved per role. Keeping the builder alive here cost three things that
   * are all now wrong:
   *
   *  - a spurious `agent disabled: no API key stored — run: moss login --api-key` line on any
   *    openai-default home without an OpenAI key, describing a handle nothing reads;
   *  - a second Keychain read of material `internalView.refresh()` has already probed;
   *  - the `providerInfo`/`liveSelection`/`liveProvider` reads below were GATED on it being non-null,
   *    so `sync.config` served a DeepSeek- or Claude-default home NO default model at all. Those are
   *    pure settings reads and are now gated on `settings` instead, which is what they always meant.
   *
   * `opts.agentProvider` itself stays: it is the injected-double seam (`staticInternalRouter` above
   * wraps it) and `null` is still the deliberate "no internal jobs" boot.
   */
  const agentProvider = opts.agentProvider ?? null;
  // The daemon's ONE quota ledger — the router's, so a per-provider instance reports into the same
  // place the `quota.state` RPC reads. An inert manager only for a boot with no router at all.
  const quota: QuotaManager = internalRouter?.quota ?? new QuotaManager();

  // Fix wave (pre-merge review, finding 4b): the ONE `RebindableProvider.refresh` retry lever,
  // hoisted here (rather than re-derived at each call site) so `settings-apply.ts`'s hot-reload
  // path AND `ipc/server.ts`'s `credential.set` handler share the exact same closure, never two
  // independently-drifting copies of "does this instance know how to rebind at all". `refresh`
  // itself self-gates on its own internal `boundProviderId` compare (a cheap no-op when nothing
  // changed) — see `RebindableProvider.refresh`'s own doc comment — so calling it unconditionally
  // from BOTH triggers is correct, not merely convenient.

  // SP-approvals Task 5: hoisted alongside `engine` — same "declared null/undefined above, assigned
  // inside the gate" shape as `dreamer`/`mcp`/etc below. PermissionRules itself needs no provider
  // (only settings + mossHome), but has always been constructed inside the `if (agentProvider)`
  // gate next to the engine that consumes it (see the assignment site's own doc comment); declared
  // here so it's reachable AFTER the gate closes, where startIpcServer's opts (below) share this
  // SAME instance with the engine's own ask-policy rule-consult path — one mtime cache, not two
  // independently-stale copies.
  let permissionRules: PermissionRules | undefined;
  // Dreaming (Phase 7b): constructed AFTER `engine` (its `activeTurnCount` thunk closes over it —
  // see the construction site inside `if (agentProvider)` below), and only there — a no-provider
  // daemon has no dispatch turns to dream about. Declared here (function scope, outside the gate)
  // so `stop()` past the gate's close can still stop() it regardless of agentProvider, same
  // "declared null/undefined above, assigned inside the gate" shape as `mcp`/`lspManager` below.
  let dreamer: Dreamer | undefined;
  let mcp: McpManager | null = null;
  let lspManager: LspManager | null = null;
  // CC-parity phase 3 (Workflows, Track C Task C2): constructed inside the `if (agentProvider)`
  // gate below (B2 — spawnAgent needs a live engine), reassigned onto this OUTER binding so
  // startIpcServer's opts (built past the gate's close) can wire it — same "declared null above,
  // assigned inside the gate" shape as `mcp`/`lspManager` just above.
  let workflowRuntime: WorkflowRuntime | null = null;
  // hot-settings T5b: reassigned inside the `if (agentProvider)` gate below (built only when the
  // engine/registry exist to hot-apply against); declared here (function scope, outside the gate)
  // so the shutdown path past the gate's close can still stop() it regardless of agentProvider.
  let settingsWatcher: SettingsWatcher | null = null;
  let sessionLabels: StatusLabels | undefined;
  const refreshLabels = () => sessionLabels?.enable(statusLabelsFrom(settings));
  /** Told after each settled change of settings.json (the settings sync's look at its keys, lead L12). */
  const settingsChangeListeners = new Set<() => void>();
  /** Told of the browser's proxy where Settings wrote it: a write of the engine's own comes to `settingsChangeListeners` late. */
  const browserProxyChanged = new Set<() => void>();
  const pauseListeners = new Set<() => void>();
  // The pause: every session that it holds is done with the screen for now.
  pauseListeners.add(() => {
    const side = daemonParts?.bots;
    if (side?.gate.paused !== true) return;
    for (const session of pluginMcp?.screenSessions() ?? []) {
      const view = side.host.get(session);
      if (view !== undefined && !side.gate.mayAct({ kind: view.kind })) pluginMcp?.screenEnded(session);
    }
  });
  // WS-21: the two claude-format files in `sdk/`. Feature code reads them live (`sdk-files.ts`); these
  // watchers add the same debounce + keep-last-good notification the settings watcher gives
  // `settings.json`, for the one reaction a moved key still drives here (the memory importer).
  const sdkWatchers: Array<SettingsWatcher<Record<string, unknown>>> = [];
  // P8b Task 16 HOISTED this out of the `if (agentProvider)` gate (it used to be built beside
  // `taskStore` inside it): the MOSS leg's question bridge (`AskUserQuestion` → `question_asked`)
  // needs a broker whether or not an engine exists, and `ask_user.respond` must resolve into the
  // SAME instance. Wire-identical on a no-provider daemon: `respond()` on a broker with nothing
  // pending answers `{ ok: true, alreadyResolved: true }`, which is exactly the handler's old
  // no-broker fallback.
  const questions = new QuestionBroker();
  // ipc/server.ts (Phase 4b Task 4) needs the SAME ToolRegistry instance the engine executes tool
  // calls against, to register/unregister `plugin__<id>__<tool>` tools — but startIpcServer() is
  // called OUTSIDE the `if (agentProvider)` block below, where the registry is constructed.
  // Mirrored into this outer binding right after construction rather than hoisting the `const`
  // itself, so every existing narrowed (non-null) use of `registry` inside the block is untouched.
  let sharedRegistry: ToolRegistry | null = null;

  // P8b Task 6: HOISTED out of the `if (agentProvider)` gate below (its construction stays there,
  // unchanged). The `computer` capability server's getter reads THIS holder — one
  // `ComputerUseService`, one lease set, whichever door drives it — and `settings-apply.ts`
  // reassigns the same binding on a hot `computerUse.enabled` toggle.
  let computerUse: ComputerUseService | undefined;

  // Phase 4d-cleanup Task 2: PluginSupervisor construction + the boot-time orphan-PID sweep are
  // hoisted OUT of `if (agentProvider)` below — the ctor's own deps (runDir/socketPath/mintToken/
  // settings/logger) don't need a provider, and a daemon booted with the agent disabled (no
  // provider configured, or a test that injects `agentProvider: null`) should still reclaim/clean
  // up stale <runDir>/plugins/<id>.pid files left by a PREVIOUS run instead of leaving them
  // orphaned indefinitely — until, if ever, a provider happens to become configured. `startAll(...)`
  // — the part that actually spawns spawn-eligible plugins as live agent tools — STAYS inside the
  // gate below (a plugin process spawned with no engine/registry to bridge its tools into would be
  // pointless). `onCircuitOpen` closes over the OUTER `sharedRegistry` binding (not the gate-local
  // `registry` const, which isn't in scope here) so it keeps behaving correctly either way — a safe
  // no-op via optional chaining while `sharedRegistry` is still null (no provider).
  const allPlugins = pluginStore.list();
  // #234, F2: MOSS's bunfig and load guard for every plugin process (supervised hosts and hooks), in the run folder.
  // On a failure each runner falls back to its own (the supervisor refuses to spawn; a hook uses a private temp one).
  // The plugin host starts later (`startPlugins`); until then a plugin's hook or MCP server gets no network.
  let pluginHostForProxy: () => DaemonPluginHost | undefined = () => undefined;
  let pluginRun: PluginRunGuard | undefined;
  // A wrapper's network grant (its install record's `wrapped.network`, the owner's ruling of 2026-11-10), once the
  // registry opens: its local servers and hooks reach any host while its tree declares no `network:` host.
  let wrapperOpen: (id: string) => boolean = () => false;
  // A pasted stdio server's own folders in the user's home (its install record's `wrapped.reads`), read-only.
  let wrapperRead: (id: string) => readonly string[] = () => [];
  // The files and folders the user picked in a plugin's page (lane G's pickers; `plugin.grant.*`): kept in the MOSS
  // home until the user or the plugin's removal drops them, opened to that plugin's host half and its processes alone.
  const pluginGrants = new PluginGrants({
    mossHome, userHome: opts.parts?.userHome ?? homedir(),
    fenced: () => new MossFence({ home: opts.parts?.userHome ?? homedir(), mossHome }).fencedSet(),
    name: () => daemonParts?.node?.registry.self().name ?? (computerNameFor(defaultDeviceName(machineName())) || "this environment"),
    // A pick is only for a plugin installed here; before the registry opens, none is known yet.
    installed: (id) => {
      if (grantRegistry === undefined) throw new ContractError("refused", "the plugin registry is still opening; try again in a moment");
      return grantRegistry.get(id) !== undefined;
    },
  });
  const pickedFiles = grantFiles(pluginGrants);
  // Pieced writes (`files.writeBegin`…): the temps a crash left on this disk go now, and the record of the open ones
  // is kept in the run folder from here on.
  try {
    const gone = usePiecedRecord(dirs.runDir);
    if (gone > 0) console.error(`[files] removed ${gone} unfinished pieced write${gone === 1 ? "" : "s"} a previous run left`);
  } catch (err) { console.error(`[files] the pieced writes' record wasn't read: ${(err as Error).message}`); }
  let grantRegistry: { get(id: string): unknown } | undefined;
  try {
    // 2g: a hook or MCP server of a plugin reaches the network only through its tree's proxy (none before the host starts).
    await lockPluginRunFolder(dirs.runDir);
    // The plugin Bun is checked with the loop turning, before any hook or server can see the run folder (on Windows right after the files are made).
    const files = await during("plugins: the run files made", () => pluginRunFilesReady(dirs.runDir, { mossHome, verifyAtLaunch: process.platform === "win32" }));
    if (process.platform === "win32") await during("plugins: verify the startup Bun", () => verifyPluginBun(files));
    pluginRun = {
      files, proxyFor: (id) => pluginHostForProxy()?.proxyFor(id),
      openNetwork: (id) => wrapperOpen(id),
      reads: (id) => wrapperRead(id),
      picked: (id) => pluginGrants.fencePaths(id),
      // A plugin's helper (§5.2), once the plugin host is up: its stdio servers start after it and reach its socket.
      helper: (id) => pluginHostForProxy()?.helperFor?.(id),
    };
  } catch (err) {
    console.error(`plugin run files: ${(err as Error).message}`);
  }
  // WS-21 (L4 request 2): no boot-time plugin hook build — a plugin's hooks are claude-native
  // `hooks/hooks.json` content the runtimes load themselves (spec §5.1/§5.3).
  const pluginSupervisor = new PluginSupervisor({
    runDir: dirs.runDir,
    pluginRun,
    socketPath: dirs.socketPath,
    mintToken: (id) => store.mintPluginToken(id),
    settings: settings?.plugins?.supervisor,
    onLog: (m) => console.error(m),
    onCircuitOpen: (id) => sharedRegistry?.unregisterByPrefix(`plugin__${id}__`),
  });
  // L3's REQUEST #1: a Tier-2 plugin's spawn `dir` is its REAL install path (PluginInfo.installPath,
  // straight off installed_plugins.json's own record) — WS-21's Contract B can install a plugin
  // anywhere a directory marketplace's manifest names, so the old `<home>/plugins/<name>` convention
  // no longer holds (it never matched a converted-legacy or freshly-installed plugin's actual
  // location; only ever worked by coincidence for a hand-seeded fixture at that exact path).
  // WS-24: keyed by the plugin's SPEC (`"<name>@<marketplace>"`), not its bare name — see
  // `plugins/supervisor.ts`'s header ("THE KEY").
  const spawnablePlugins = allPlugins
    .filter(pluginSpawnEligible)
    .map((p) => ({ id: p.spec, dir: p.installPath, entry: p.entry! }));
  // WS-24: a token a pre-WS-24 core minted under a plugin's BARE name can no longer name a plugin this
  // supervisor runs (ids are specs now) — revoked, so a leftover process holding one cannot authenticate
  // as it. A bare name some install really uses as its whole spec is left alone.
  {
    const specs = new Set(allPlugins.map((p) => p.spec));
    for (const p of allPlugins) if (!specs.has(p.name)) store.revokePluginToken(p.name);
  }
  // Phase 4d-i Task 4: boot-time orphan-PID sweep, BEFORE startAll spawns the current set — a
  // plugin disabled or removed since the last run may have left its process running under a
  // stale <runDir>/plugins/<id>.pid; startAll/reclaimOrphans would never find it (they only look
  // at PID files for plugins in `spawnablePlugins`), so this sweeps the FULL PID-file directory
  // and cleans up anything not in the currently spawn-eligible set (verified via the same
  // ps-lstart identity check, fail-safe no-kill on any mismatch — see sweepOrphans's doc comment).
  // Runs regardless of agentProvider (see this block's own doc comment above).
  pluginSupervisor.sweepOrphans(spawnablePlugins.map((p) => p.id));

  // Hoisted above the `if (agentProvider)` gate (4g Task 5) — the web tools that used to be registered
  // below needed it, and
  // tool registration happens inside that gate. Built unconditionally regardless (same precedent as
  // `peripheral`/`hardware` further down, which share this SAME instance): mossHome is ready at
  // line 135, and AuditLog's own constructor is cheap (mkdir is lazy, on first write — see audit.ts).
  const audit = new AuditLog(join(mossHome, "audit.jsonl"));

  // The plan windows Codex sessions report while they run (`usage/codex-windows.ts`): the Codex plan's fallback reading.
  /** The provider a session's model tag names (the plan windows are tagged with it). */
  const providerOf = (sid: string): string | undefined => {
    try { const m = store.meta(sid).model; return m === undefined || !m.includes("/") ? undefined : splitTag(m).providerId; } catch { return undefined; }
  };
  const codexWindows = new PlanWindowReports();
  // Usage and cost tracking (`usage.*`, `docs/claude/usage.md`): MOSS's own turns as they end, the user's Codex and
  // Claude Code usage ingested ON DEMAND. Its own SQLite file (`<home>/usage/usage.db`), never runtime-state.db.
  const usage = createUsageService({
    home: mossHome, settings: () => settings, codexWindows,
    // Whose apps it reads: the user's, only for the daemon on its default home (as the tree root and the app launch
    // are); a temp-home or test daemon reads no app outside its home (J's audit), unless a test names one.
    userHome: opts.parts?.userHome ?? (isDefaultMossHome(home, profile) ? homedir() : undefined),
    ...(opts.usage === undefined ? {} : { injection: opts.usage }),
  });

  // ComputerV2 (2026-10-08): the daemon's computer-use runtime — the helper connection, the per-app policy and
  // the script service behind the `computer_v2` capability (`computer-use/wiring.ts`). Built unconditionally
  // (cheap: nothing connects or spawns until a script runs); the capability is built per session only while
  // computer use is on. `interrupt` reaches `mossDrivers` late (the helper's Esc), as the capability
  // closures below do.
  // The person's read rules (set below, once the notices exist): Computer use reads them late, at each open it is asked for.
  let personReadsLate: (() => PersonReadRules) | undefined;
  const computerUseRuntime = createComputerUseRuntime({
    home: mossHome,
    personReads: () => personReadsLate?.(),
    ...(opts.parts?.userHome === undefined ? {} : { userHome: opts.parts.userHome }),
    profile,
    settings: () => settings,
    settingsPath: join(mossHome, "settings.json"),
    approvals: approvalBroker,
    hub,
    store,
    audit: (line) => audit.append(line),
    // ComputerV2's Esc (the helper's `escPressed`) is the user's stop: a Dispatch child's report says so.
    interrupt: (sid) => { dispatchChildren?.noteStop(sid, { kind: "user" }); void mossDrivers.get(sid)?.interrupt(); },
    launchAllowed: opts.secrets === undefined && process.platform === "darwin" && isDefaultMossHome(home, profile),
    // Phase 2, the browsers' dangerous-domain floor: the SAME user-added list `Search`, the old `Browser` and the
    // child's `WebFetch` read, and the user's saved allow rules (the "everywhere" tier in claude's grammar plus the
    // project tiers) — a standing `WebFetch(domain:…)` rule approves a listed host where a card could ask.
    dangerousDomainsAdded,
    savedAllowRules: (cwd) => {
      const user = sdkAllowRules(mossHome) ?? [];
      if (cwd === undefined) return user;
      return [...user, ...projectScopeAllowRulesFor(cwd, {
        effectiveSettings: (root) => projectSettings.effective(root),
        approvedProjectRules: (root) => approvedProjectRules.rulesFor(root),
        ...(permissionRules === undefined ? {} : { projectRules: (root: string) => permissionRules!.rulesFor(root).project }),
        trust: trustStore,
      })];
    },
    turnRunning: (sid) => mossDrivers.get(sid)?.turnRunning ?? false,
    // Wake triggers (2026-10-12): a wake goes in through the session's own driver (late-bound, like `interrupt`), and a
    // Dispatch child's wake turn is followed when its trigger was armed in a followed turn.
    sessions: () => ({ get: (sid) => mossDrivers.get(sid), ensure: (sid) => mossDrivers.ensure(sid) }),
    followedNow: (sid) => dispatchChildren?.followingTurn(sid) ?? false,
    followWake: (sid, text) => dispatchChildren?.expectWake(sid, text),
    ...(opts.computerUse === undefined ? {} : { inject: opts.computerUse }),
    log: (line) => console.error(line),
  });
  hub.addObserver((event) => computerUseRuntime.observe(event));
  // ComputerV2 Phase 2 — Winter for Chrome's door into this daemon: `<home>/run/browser.sock`, where
  // `winter-browser-host` (inside the Winter Computer Use bundle) connects for each browser profile running the extension.
  // Each verified connection becomes a transport registered in the engine's backends (`computerUseRuntime.backends`).
  // Built here, but it starts listening only once the daemon is fully up (beside the IPC server's "listening on"), so a
  // boot that fails on the way leaves no listener behind. A socket that cannot be created never fails the boot: the
  // user's browsers then read "not connected".
  const browserHostServer = new BrowserHostServer({
    socketPath: join(dirs.runDir, BROWSER_HOST_SOCKET_NAME),
    profile,
    daemonVersion: CORE_VERSION,
    // The engine's backends (`computerUseRuntime.backends`, lane B's registry), read structurally so this needs no field
    // of its own on the runtime: absent while this daemon has no browser engine, and an extension's hello is then refused.
    registry: () => opts.browserHost?.registry ?? (computerUseRuntime as { backends?: BackendRegistry }).backends,
    enabled: () => { const s = computerUseRuntime.settings(); return s ? computerUseEnabledFrom(s) : true; },
    ...(opts.browserHost?.allowedExtensionIds === undefined ? {} : { allowedExtensionIds: opts.browserHost.allowedExtensionIds }),
    ...(opts.browserHost?.hostRequirement === undefined ? {} : { hostRequirement: opts.browserHost.hostRequirement }),
    ...(opts.browserHost?.verifyHost === undefined ? {} : { verifyHost: opts.browserHost.verifyHost }),
    log: (line) => console.error(line),
  });

  // Peripheral lease v1 (Phase 2f) — HOISTED above the `if (agentProvider)` gate (phase 5 CU): the
  // ComputerUseService (built inside the gate) needs this broker to lease screenshot/ax-read/input-
  // drive in-process, and the `computer` tool is registered inside the gate. Construction only needs
  // audit/store/approvalBroker/hub, all ready above — same "build unconditionally, leasing is
  // independent of an LLM provider" rationale it had further down. `hardware` (which shares this
  // SAME providerLink) stays below; it only references providerLink, which is now in scope earlier.
  const providerLink = new ProviderLink();
  const peripheral = new PeripheralBroker({
    audit,
    heartbeatMs: settings?.peripheral?.heartbeatMs,
    expiryMs: settings?.peripheral?.expiryMs,
    policy: buildLeasePolicy({ store, approvals: approvalBroker, hub }),
    // lease_granted/lease_lost are emitted on the REQUESTER's session (broadcastTransient scopes
    // fan-out to that session's attached harnesses), but the provider connection (the app) is
    // rarely attached to the requesting session — it needs its own copy of these two event types
    // to track its active-lease set regardless of what it's attached to. peripheral_call_requested
    // already reaches the provider via pushToProvider; lease_granted/lease_lost did not, which
    // would have left the provider's lease-tracking silently blind whenever it wasn't attached to
    // the leasing session. Pushed in addition to (not instead of) the session broadcast.
    emitTransient: (sessionId, event) => {
      hub.broadcastTransient(sessionId, event);
      if (event.type === "lease_granted" || event.type === "lease_lost") providerLink.push(event);
    },
    pushToProvider: (event) => providerLink.push(event),
  });
  // Phase 5 routines T3: hoisted above the `if (agentProvider)` gate for the SAME reason as `audit`
  // just above — the `schedule` tool (registered inside that gate, alongside every other built-in
  // tool) needs the store, but the rest of the routines subsystem (audit log/runner/scheduler,
  // below, past the gate's closing brace) needs `engine`, which isn't settled until the gate
  // closes. Splitting the construction this way means there is still only ONE RoutineStore
  // instance for the whole daemon (no risk of the tool and the scheduler racing on two separate
  // sqlite handles to the same file) — see the "Scheduled routines" block below, which reuses this
  // SAME `routineStore` rather than calling `openRoutineStore` a second time.
  const routineStore = openRoutineStore(join(mossHome, "routines.db"));

  // ── The MOSS runtime handle (P8b Task 5) ────────────────────────────────────────────────────
  // THE ONE `createRuntimeSdk` for this daemon. It slots here because it needs everything above it
  // — the settings holder (its retention and advisor options are settings-derived), the secrets
  // store (the keychain seam) and the runtime spine's directory store — and because the capability
  // servers that will fill `capabilities` (Tasks 6-7) are built in the block below.
  //
  // A ROUTER THAT CANNOT CONSTRUCT NEVER STOPS THE DAEMON. `createRuntimeSdk` throws typed refusals
  // for a peer-version mismatch, an invalid brand and a malformed capability declaration (surface
  // map §1.10) — every one of them a packaging fault, not a user fault. In this task the engine
  // still serves every mode, so the cost of an undefined handle is the MOSS leg alone: a session
  // created on it refuses with a typed error at create. Only the error's CODE/class is logged; the
  // message can carry paths and option contents.
  //
  // `directoryStore` is 8a's SQLite store when the spine opened, and undefined when it did not — in
  // which case the router falls back to its own in-memory directory: messaging works for this
  // process's lifetime, receipts are not durable. That is the same "runtime routing degraded, boot
  // continues" posture the spine itself takes.
  let runtimeSdk: WinterRuntimeSdk | undefined;
  // ── The daemon-owned capability servers (P8b Tasks 6-7, R-8-1, P8b-36) ────────────────────────
  // The router owns no tool; the DAEMON owns the capability tools. This bundle is the daemon-wide
  // HALF of that wiring — the instances, stores and closures the tools need, built once and shared —
  // and `buildCapabilitiesFor(session, …)` turns it into ONE SESSION'S six servers. Each server
  // holds the SAME `ToolDefinition` objects the shared `ToolRegistry` below registers (one
  // implementation, two doors), so a MOSS child and an engine turn run identical code with
  // identical schemas and identical refusals.
  //
  // PER SESSION, NOT PER DAEMON (P8b-36). `callTool(name, args)` carries no session identity, so an
  // instance shared across the handle would have to look one up — and a daemon-wide "currently
  // bound session" slot cross-attributes the moment two MOSS sessions run turns concurrently.
  // Because `ctx.mode` comes from the same place and resolves `browser`'s read-only chat subset,
  // that is a SECURITY bug, not only an identity one. 8b is MOSS-leg-only (P8b-1) and the router
  // forwards a caller's own `Options.mcpServers` straight through, so the session driver (Task 16)
  // builds this session's servers and puts them on that session's own `Options` —
  // `RuntimeSdkOptions.capabilities` stays `[]`.
  //
  // `computerUse` is a LET assigned inside the gate below; these are closures, invoked at tool-call
  // time long after boot (the `engine?.turnStartedAt` precedent this file already relies on). The
  // `research` server's own hoisted holders (a shared `PageCache` and the ephemeral research runner)
  // went with `ReadPage` in the 2026-09-18 web-tools retirement — `Search` needs neither.
  //
  // WS-20: boot-time credential presence for the spawn tool's STATIC model enum (`spawnModelIds`
  // below) — a snapshot, like the enum itself; `sync.config`'s OWN `models` field re-probes hot,
  // per call, through the exact same `credentialPresenceFrom`/`pickerModels` pair.
  const spawnModelsCredentials = await credentialPresenceFrom(secrets);
  // Steering only, exactly as on the registry door (`registerSessionSpawnTool` below gets the same
  // list). WS-20: `pickerModels()` (ipc/picker-models.ts) — every credentialed provider's own tags,
  // catalog order — replaces `agentProvider.provider.models()` (the boot-bound internal provider's
  // own small bare-id list) and `deriveModelAliases` (a bare-id short-name hack this catalog-driven
  // list has no more use for: `facingName` on each picker row already carries the curated slot
  // name). A daemon with no credentials at all gets an empty list, the honest answer.
  const spawnModelIds = pickerModels({ credentials: spawnModelsCredentials, home: mossHome }).map((m) => m.id);
  const capabilityDeps: CapabilityDeps = {
    sessions: {
      models: spawnModelIds,
      spawn: async (args, ctx) => {
        if (dispatchChildren === undefined) throw new Error("SpawnSession is not ready yet — the daemon is still starting; try again in a moment.");
        // `ctx.signal`: the call's own (an interrupted coordinator turn cancels it — agent SDK 0.0.40) and the
        // incarnation's. Several spawns of one round run at once (0.0.41, `concurrentTools`), each its own.
        return await dispatchChildren.spawn(ctx.sessionId, args, ctx.signal === undefined ? {} : { signal: ctx.signal });
      },
      // THE SAME instances the registry door gets (`registerListSessionsTools` below): a
      // management surface with its own hub/store would read every attached session as idle.
      sessions: {
        store,
        mayList: (callerId, targetId) => {
          if (!sessionMessaging) throw Object.assign(new Error("session_authority_unavailable: session messaging is starting; retry shortly"), { code: "session_authority_unavailable", retryable: true });
          return sessionMessaging.mayList(callerId, targetId);
        },
        derive: (row, sessionId, nowMs) => activityDeriver?.(row, sessionId, nowMs),
        turnStartedAt: (sid) => mossDrivers.get(sid)?.turnStartedAt,
        working: (sid) => signalsDeriver?.(sid).working ?? (mossDrivers.get(sid)?.turnRunning ?? false),
      },
    },
    computer: {
      // Hot, read per call.
      screenshotMaxDim: () => settings?.computerUse?.screenshotMaxDim,
      // The SAME holder `EngineConfig.computerUse`'s getter reads, including after
      // `settings-apply.ts` rebuilds the service on a hot toggle. One service, one lease set.
      computerUse: () => computerUse,
    },
    // LIVE, not a boot snapshot: the servers are built when a session starts, so toggling computer
    // use reaches the next session with no restart and no help from Task 9's `disallowedTools`.
    // Minor 5e (fix wave): `computerUseEnabledFrom` (settings.ts) — the ONE reader this gate shares
    // with the boot registration below, `settings-apply.ts`'s `cuEnabled`, and `ipc/server.ts`'s
    // `capabilities.list` handler.
    // ComputerV2 (2026-10-08): read through the computer-use runtime's overlay, so a `computerUse.setSettings`
    // write reaches the next session even inside the settings watcher's debounce.
    computerUseEnabled: () => { const s = computerUseRuntime.settings(); return s ? computerUseEnabledFrom(s) : true; },
    // ComputerV2 (2026-10-08): built INSTEAD of `computer` unless `computerUse.legacyComputer` (read live)
    // picks the old tool for an A/B.
    computerV2: { service: computerUseRuntime.service },
    legacyComputer: () => computerUseLegacyComputerFrom(computerUseRuntime.settings()),
    // Offered only where its helper is present (a MOSS that ships none offers no computer tool).
    computerV2Present: () => computerUseRuntime.helper.present(),
    // One browser tool where OpenSky runs (the owner's ruling): the core Browser capability is left
    // out for a session an OpenSky plugin would serve; MOSS's built-in browser is its `builtin` attach then.
    // No Browser capability any more (the owner's one-browser ruling): OpenSky's js tool is the one
    // browser door, on MOSS's built-in browser as on the person's own. `mintPanelTab` and
    // `panelCommands.dispatch` stay the panel's own doors, below.
    // The identical trio all three office tools take. `dirsOf` is `store.dirs` — never
    // `writableRoots` — so the daemon's fence and the app-side `OfficeAgentBroker` fence agree
    // on what "this session's working directories" means.
    office: {
      office: {
        home: mossHome,
        dispatch: (cmd) => panelCommands.dispatch(cmd),
        harnesses: (sid) => hub.attachedHarnesses(sid),
        dirsOf: (sid) => store.dirs(sid),
      },
    },
    // The `research` server (MOSS's own Exa-answer `Search` for chat/dispatch) is GONE (2026-10-01
    // ruling): `Search` is the agent SDK's built-in now, reading the same key through
    // `Options.web.search.authRef` (resolved over `credential_resolve`) and the same floor through
    // `Options.web.blockedDomains` (`runtime-sdk/mode-options.ts`'s `webOptionsFor`). `readPage` and
    // the `web` server left earlier, with the 2026-09-18 ruling.
    // Fix wave (review F7): the `lsp` tool over the SAME `let lspManager` holder the registry
    // door and `settings-apply.ts`'s hot `lsp.enabled` flip reassign — read per call.
    lsp: { home: mossHome, lsp: () => lspManager ?? undefined },
    // P8c integration round 2: the `external` capability server's real source
    // (`capabilities/external.ts`'s own header names the design). `sharedRegistry` is the SAME
    // `ToolRegistry` `tool.register` (ipc/server.ts) writes `plugin__<pluginId>__<name>` rows into
    // — read live per session build, never a boot snapshot (a plugin registering mid-daemon-life
    // reaches the NEXT session built, matching every other capability's "session keeps what it
    // started with" contract). `null` (no agent provider) reads as zero tools, same as every other
    // capability closure over `sharedRegistry`/`lspManager` in this object.
    external: {
      tools: (session) => {
        if (!sharedRegistry) return [];
        return sharedRegistry.listByPrefix("plugin__").flatMap((spec) => {
          const parsed = pluginToolNameParts(spec.name);
          if (!parsed) return [];
          return [{
            pluginId: parsed.pluginId,
            name: parsed.name,
            description: spec.description,
            ...(spec.parameters === undefined ? {} : { parameters: spec.parameters as Record<string, unknown> }),
            async invoke(argsJson: string) {
              const args = JSON.parse(argsJson) as Record<string, unknown>;
              const outcome = await sharedRegistry!.execute(spec.name, args, {
                cwd: session.cwd, roots: session.roots, sessionId: session.sessionId,
                tmpDir: session.tmpDir, outDir: session.outDir, mode: session.mode,
              });
              return outcome.isError ? { ok: false as const, message: outcome.output } : { ok: true as const, resultJson: outcome.output };
            },
          }];
        });
      },
    },
  };
  /** THE door Task 16's session driver opens: one session in, its servers out — already keyed by
   *  name, i.e. already in `Options.mcpServers` shape (the child derives each tool's wire name from
   *  that key, so the keying must not be the driver's to get wrong). */
  const buildSessionCapabilities = (session: CapabilitySession): CapabilityServerRecord =>
    buildCapabilitiesFor(session, capabilityDeps);
  // WS-21 (spec §3.1, Contract A): the per-run folder every incarnation awaits — ONLY when the linked
  // router exports `buildRunHome` (feature detection; router 0.0.11 does not, and then nothing here is
  // wired and every child launches exactly as before). The inputs are live: trust, `mcp.disabled`, the
  // capability-server names and the relocation-aware MEMDIR are re-read for every incarnation.
  const runHomeBuilder = linkedRunHomeBuilder();
  // The run home itself is returned untouched — the router refuses one `buildRunHome` did not build.
  const runHomeDeps: MossLegDeps["runHome"] = runHomeBuilder === undefined ? undefined : {
    build: async (input) => {
      const built = await runHomeBuilder(input);
      // Spec §8: what the builder did NOT do (skipped links, dropped MCP servers and imports,
      // unconditional rules, agents not copied — L2 fix round 1's `skippedAgents`) is never silent.
      const summary = runHomeReportSummary(built);
      if (summary !== undefined) console.error(`runtime-sdk: ${summary}`);
      // A settings entry that names a folder inside MOSS's own as a working folder: told to the person, not only logged.
      for (const notice of droppedWorkFolderNotices(built)) engineNotices.add(notice);
      return built;
    },
    inputFor: (facts) => runHomeInputFor({
      home: mossHome,
      trust: trustStore,
      settings: () => settings,
      reservedMcpServerNames: [...reservedMcpServerNames()],
      memoryDirFor: (cwd) => memoryDirOf(cwd),
    }, facts),
  };

  // WS-23 (ruling R1): the ONE host for chat/dispatch sessions embedded in this process — one Bun
  // Worker each (`runtime-sdk/embedded.ts`). Owned HERE rather than by the runtime handle, because
  // `stop()` must drain it after `runtimeSdk.dispose()` and before the stores close (a Worker's last
  // frames still pass through the session store and `runtime-state.db` on the way out).
  // The plugins bots built (their install records' `provenance {by: "bot"}`), once the registry opens: a bot session whose
  // sandbox names one as a write root gets it opened in its Worker's host protection (`withWorkshopOpen`).
  let workshopFolders: () => readonly string[] = () => [];
  // Lane XC: the walk stops are the engine's live mount points and nothing else (`LiveMounts.points()`: each one a folder the engine itself
  // made, checked and listed before the command's answer, removed when its mount ends). Never a name a bot can make: the runtime's sandbox
  // holds NOTHING in a write root at or under a stop, so a stop is policy, and the engine builds none from what a bot can write.
  const embeddedSessions = createEmbeddedSessionHost({ ...(opts.embeddedHost ?? {}), home: mossHome, log: (line) => console.error(`runtime-sdk: ${line}`), workshopFolders: () => workshopFolders(), walkStops: () => liveMounts.points() });
  // A live folder made or ended, the walk stops go to every live Worker at once (agent runtime 0.0.98's walkStops).
  const stopWatchingMounts = liveMounts.watch(() => { void embeddedSessions.refreshProtectedPaths?.()?.catch((err: unknown) => console.error(`[mounts] the walk stops weren't pushed: ${err instanceof Error ? err.message : String(err)}`)); });
  void stopWatchingMounts;
  // The engine's own record of the scratch entries (`mount/entry-records.ts`): a bot's by its record, a botless session's by its
  // id, never by listing a folder a bot can fill. Where the mount switch is on, the `home/` denies and the kept folders are drawn
  // from it; everywhere it also serves the start's backfill of the `home/` a recorded entry lacks.
  setEntryRecords({
    bots: () => daemonParts?.bots?.bots?.list().map((b) => b.id) ?? [],
    sessions: () => daemonParts?.bots?.host?.botlessIds(RECORDED_ENTRIES_MAX, RECORDED_LIVE_MAX) ?? [],
  }, { draw: mountSwitchOn(hostOs()) });
  onEmbeddedHost(embeddedSessions);
  // The version lock, said ONCE at boot: every embedded session re-checks it at `spawnHookFor` and
  // refuses typed (`embedded_runtime_unavailable`); this line is where an operator finds out why.
  {
    const lock = embeddedVersionCheck();
    if (lock !== undefined) console.error(`runtime-sdk: embedded runtime refused — ${lock.message}`);
  }

  try {
    runtimeSdk = await createWinterRuntimeSdk({
      home: mossHome,
      embedded: embeddedSessions,
      settings: () => settings, // LIVE holder, never a boot snapshot
      // WS-21 (spec §3.1): a run-home router is created with `requireRunHome: true` and this builder
      // for its OWN cold-resume path. Absent (router 0.0.11) — the router is created as before.
      ...(runHomeDeps === undefined ? {} : {
        // Round 4, minor 3: the cwd canonicalized and the lazy transcript re-key run, as at every `resume()`.
        runHomeFor: coldResumeRunHomeFor({ home: mossHome, store, records: runtime?.records, runHome: runHomeDeps, log: (line) => console.error(`runtime-sdk: ${line}`), say: (sessionId, text) => { hub.append(sessionId, { type: "continuity_warning", sessionId, threadId: "main", warning: "project_rules_unfinished", text }); } }),
      }),
      secrets,
      directoryStore: runtime?.directory,
      // Task 12's seam, filled by Task 16: the inbound class of a session this process holds no
      // live facet for — a parked (`resumable`) MOSS session answers `unavailable` instead of
      // holding its mail forever, and is never cold-resumed behind the daemon's back.
      sessionPermissionClass: sessionPermissionClassFor({ records: () => runtime?.records, store }),
      log: (line) => console.error(`runtime-sdk: ${line}`),
    });
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as Error)?.constructor?.name ?? "unknown";
    // A2: the message too (one line, bounded) — `RuntimeSdkVersionError` alone does not say WHICH
    // peer's version failed, which is the whole diagnosis.
    console.error(`runtime-sdk: moss runtime sdk unavailable (${code}: ${describeLoadError(err)}) — every session.create/session.dispatch will refuse typed (winter_leg_unavailable); there is no engine leg`);
    runtimeSdk = undefined;
  }

  // Winter Phase 10a (O6, P10a-2/4/6): the daemon's ONE console-profile broker. Fix wave 3 (M-A):
  // `claudeExecutable` is GONE — the single login/logout door is `ant`-driven, never `claude`'s own
  // `auth login`. `antExecutable` is a closure over `resolveAntExecutable` (Lane L,
  // `bundle-layout.ts`), fed `mossOptionsFromSettings(settings).antExecutable` LIVE (re-read per
  // call, never a boot snapshot) exactly the way `create.ts`'s own `winterExecutable`/
  // `claudeExecutable` rungs read their settings — so `runtimes.antExecutable` takes effect with no
  // daemon restart.
  const consoleBroker = createConsoleProfileBroker({
    home: mossHome,
    antExecutable: () => resolveAntExecutable({
      setting: mossOptionsFromSettings(settings).antExecutable,
      env: process.env,
      execPath: process.execPath,
    })?.path,
    secrets,
  });
  // Boot-time bearer refresh (P10a-4): if a console profile already exists on disk, arm the
  // refresher — its own `startRefresher()` performs an IMMEDIATE refresh (the daemon may have been
  // down past the previous expiry) and then re-arms itself 60s before whatever `expiresAt` that (or
  // each subsequent) refresh reports, retrying on a fixed backoff if a refresh fails. Never fatal to
  // boot: every await inside `startRefresher()`'s own refresh chain is caught internally (its own
  // doc comment), so this call itself never throws.
  if (consoleBroker.profileExists()) consoleBroker.startRefresher();
  // Winter Phase 10a fix wave (F2): starts UNCONDITIONALLY, regardless of the boot-time check
  // above — its whole job is to notice the profile appearing/disappearing AFTER boot, from a
  // separate process (a CLI `moss login`/`logout --anthropic-console`, which is deliberately NOT
  // an RPC and so cannot tell a running daemon directly, or a human running `ant auth
  // login`/`logout --profile moss` by hand). See `ConsoleProfileBroker.startWatcher`'s own doc.
  // Fix wave 3 (Minor 1): guarded — a synchronous throw here (e.g. a permissions error hardening
  // `anthropic-config`) must never fail daemon boot; log one line and continue without the watcher
  // rather than crash. `startRefresher()` above already has the identical guarantee internally.
  try {
    consoleBroker.startWatcher();
  } catch (err) {
    console.error(`console-profile-broker: startWatcher() failed (${err instanceof Error ? err.message : String(err)}) — continuing boot without it`);
  }

  // ── §13 step 10, run from here because the handle does not exist where the step does ──────────
  //
  // WS-15 §6.4's directory recovery — mark previously-live handles unavailable, restore cursors,
  // reconcile every CLAIMED-BUT-UNRECEIPTED delivery as `delivery_uncertain`, prune what retention
  // says is past its horizon — belongs inside `recoverRuntimeState`'s step 10, and that is where
  // its hook lives (`RecoveryHooks.recoverDirectory`, exercised by
  // `test/runtime-state/recovery-messaging.test.ts`). It cannot be supplied from THIS boot, because
  // the two constructions are circular: `startRuntimeState` (≈300 lines above) opens the directory
  // store that `createRuntimeSdk` needs, and runs §13 before it returns. Task 12 therefore runs the
  // step here — still before `startIpcServer`, so no client has been able to ask this daemon about
  // a session — and the ordering is a recorded plan conflict for the controller, not a fix invented
  // in a lane. Nothing else in boot depends on the result; a failure costs the reconciliation and
  // the daemon starts.
  if (runtimeSdk !== undefined) {
    try {
      const recovered = await runtimeSdk.sdk.directory.recover();
      // F3 (fix round 1): recovery marks a crash-left row `unavailable` but KEEPS its
      // `backendSessionId`, and the router's only refusal before a cold resume is `archived` — so
      // every session from the last boot would still be resumable from inside a delivery, by a
      // spawn this daemon never tracked. Nothing is attached at this point in boot by construction,
      // so the sweep parks them all. A MOSS session is resumed by its DRIVER from the 8a record
      // (which keeps its own backend id), never by the messaging layer.
      const parked = await parkRecoveredSessions(runtimeSdk, (line) => console.error(`runtime-sdk: ${line}`));
      opts.bootOrderForTests?.("directory-parked");
      console.error(
        `runtime-sdk: directory recovery — ${recovered.entriesLoaded} entr(ies), ${recovered.staleMarked} stale, ` +
          `${recovered.cursorsRestored} cursor(s), ${recovered.heldMessagesFound} held, ${parked} parked`,
      );
      // P8d-11 (ruling: 8b task-12 option (b)): step 10 ran LATE by design — the router handle is
      // built after §13 — so the boot-time attempt row says `skipped`; re-stamp it with the real
      // outcome so `moss doctor` reads one honest step 10.
      if (runtime?.lastRecovery.step10AttemptId !== undefined) {
        restampStep(runtime.db.db, runtime.lastRecovery.step10AttemptId, 10, "ok", { entriesLoaded: recovered.entriesLoaded, staleMarked: recovered.staleMarked });
      }
    } catch (err) {
      console.error(`runtime-sdk: directory recovery failed (${(err as Error)?.name ?? "unknown"}) — messaging starts without it`);
      if (runtime?.lastRecovery.step10AttemptId !== undefined) {
        restampStep(runtime.db.db, runtime.lastRecovery.step10AttemptId, 10, "failed", { errorName: (err as Error)?.name ?? "unknown" });
      }
    }
  }

  // ── WS-21 (spec §3.8): §13 step 6 and the run-folder/staging sweeps, run late for the same reason ──
  // `reconcileRootForRecovery` needs the router's own live store, so recorded local-write roots, leftover
  // `<home>/cache/runs/*` folders and stale claude staging roots are reconciled HERE, before anything is
  // deleted — clean/appended ones removed, quarantined ones kept, recorded and reported (`root-recovery.ts`).
  // Only on a router that has the door (0.0.11 has not: step 6 stays skipped and step 8 sweeps as before).
  // Still before `startIpcServer` and before any driver exists, so no incarnation — and no run folder of
  // this process — can exist yet (review M8: the old "skip the folders this process built" set was always
  // empty here); bounded — a failure costs the sweep.
  const linkedRecovery = runtimeSdk === undefined ? undefined : runHomeHandleOf(runtimeSdk.sdk);
  const routerRecovery: { reconcileRootForRecovery: RootReconcile } | undefined =
    (opts.runRootReconcileForTests === undefined ? undefined : { reconcileRootForRecovery: opts.runRootReconcileForTests }) ?? linkedRecovery;
  // Round 4 (review): the sweep runs BEFORE Migration C's phase 2. Phase 2 re-keys transcripts to the
  // canonical cwd; a crashed official resume's staging root still holds its working copy at the key 0.116
  // wrote, and swept AFTER the re-key the router would find no canonical file there and append the whole copy
  // into an orphan — the session resuming without its tail. Safe: phase 1 already cleared every recorded
  // `claude-config` row, so this sweep never touches the roots phase 2 reconciles (spec §8 step 2 puts the
  // recorded `claude-resume-*` roots in the same reconcile, ahead of everything else).
  if (routerRecovery !== undefined && runtime !== undefined) {
    try {
      const recovered = await recoverRunRoots({
        home: mossHome,
        rs: runtime.db,
        reconcile: (root) => routerRecovery.reconcileRootForRecovery(root),
        claudeResumeScanRoot: process.env.MOSS_CLAUDE_RESUME_SCAN_ROOT?.trim() || undefined,
        log: (line) => console.error(`runtime-sdk: ${line}`),
      });
      const quarantined = recovered.quarantinedRoots.length;
      if (quarantined > 0) console.error(`runtime-sdk: run-root recovery kept ${quarantined} quarantined root(s) — see \`moss doctor\``);
      if (runtime.lastRecovery.step6AttemptId !== undefined) {
        const failed = recovered.recorded.failed + recovered.runFolders.failed + recovered.staging.failed;
        restampStep(runtime.db.db, runtime.lastRecovery.step6AttemptId, 6, failed === 0 ? "ok" : "partial", rootRecoveryDetail(recovered));
      }
    } catch (err) {
      console.error(`runtime-sdk: run-root recovery failed (${(err as Error)?.name ?? "unknown"}) — the roots are left for the next boot`);
      if (runtime.lastRecovery.step6AttemptId !== undefined) {
        restampStep(runtime.db.db, runtime.lastRecovery.step6AttemptId, 6, "failed", { errorName: (err as Error)?.name ?? "unknown" });
      }
    }
  }

  // Migration C, phase 2 (spec §8 steps 2, 8, 9): the official working copies reconciled through the
  // router's own door, then the archive and the done marker — BEFORE any driver or the socket exists. A
  // home left `phase1-complete` must never open a session (its un-reconciled working copies would be
  // resumed from a canonical store missing their tail), so a phase 2 that cannot finish REFUSES BOOT,
  // typed, after closing what this boot opened; the next boot retries it.
  {
    const cState = migrationCState(home);
    if (cState.kind === "parsed" && cState.manifest.status === "phase1-complete") {
      try {
        await finishMigrationC(home, {
          log: (line) => console.error(line),
          ...(routerRecovery === undefined ? {} : { reconcile: (root: string) => routerRecovery.reconcileRootForRecovery(root) }),
        });
      } catch (err) {
        try { consoleBroker.stopRefresher(); consoleBroker.stopWatcher(); } catch { /* best effort */ }
        try { await runtimeSdk?.dispose(); } catch { /* best effort */ }
        try { await runtime?.close(); } catch { /* best effort */ }
        try { store.close(); } catch { /* best effort */ }
        lock.release();
        throw new MigrationCRefused("sdk_home_migration_refused", `migration C: phase 2 could not finish (${(err as Error).message}) — no session opens until it does; the next boot retries it`);
      }
    }
  }

  // ── The MOSS leg's driver table (P8b Task 16) ───────────────────────────────────────────────
  // Built HERE, after §13's recovery (`startRuntimeState` above) and the router's own directory
  // recovery + `parkRecoveredSessions` (just above): a projector is never constructed before that
  // sweep has run, and nothing below can construct one before `startIpcServer` hands a client a
  // socket. `ipc/server.ts` routes every `session.*` method through this table — every mode is
  // the MOSS leg since Task 17. The drivers it starts are tracked on `runtimeSdk`
  // (`trackQuery`), so `stop()`'s `dispose()` ends them inside the shutdown budget.
  // P8b Task 17: HOISTED above the `if (agentProvider)` gate — the MOSS leg's drivers (below)
  // persist their children through this roster too, on a daemon with or without an engine.
  // Async spawn (4h-ii-a): tracks DETACHED (`run_in_background:true`) child threads — see
  // bg-agent-registry.ts's own doc comment for why this is separate from `bgRegistry` above
  // (that one owns backgrounded bash processes; this one owns agent threads). Built
  // unconditionally alongside `subagents` — both are required together for the spawn bridge's
  // async branch to activate (engine.ts's EngineConfig.bgAgents doc comment).
  //
  // P8b Task 13 (C-12 / P8b-15): DURABLE when the 8a spine opened, in-memory when it did not.
  //
  // `BackgroundAgentRegistry` is one `Map`, so every daemon restart lost the whole roster — the
  // names a model was still using, which children had finished, and every `ResumeContext` that
  // made `resume` possible (WS-17 §8 row 6). 8a shipped `runtime_children` and its
  // reclassification rule and wired it to nothing; `createPersistedChildren` is that wiring, and
  // it satisfies the same `AgentRegistry` contract every consumer here already takes, so the
  // engine's spawn bridge, `task_stop`, `agent_list`/`agent_output` and the `thread.send`/
  // `agent.stop` RPCs are untouched.
  //
  // A SPINE THAT WOULD NOT OPEN FALLS BACK, never fails: children are then exactly as durable as
  // they were before this task, which is the same "runtime routing degraded, boot continues"
  // posture the spine itself takes.
  //
  // ⚠️ NO `stallTimeoutMs` HERE, DELIBERATELY (fix round 1, F1). `SubagentManager` already owns a
  // RESETTABLE progress window for every engine child, and its controller is folded into the
  // child's run signal on both spawn paths — so arming a second timer over the same children is a
  // second KILLER, not a second safety net. Worse, while nothing in production reset it, it was a
  // 600 s WALL CLOCK, which is exactly what CLAUDE.md's tool surface and the standing "subagents:
  // no timeout" rule forbid. The registry's window is opt-in (see `stallTimeoutMs`'s own note) and
  // Task 17 turns it on for MOSS children when `SubagentManager` retires with the engine. The
  // engine DOES feed `progress()` here and now (engine.ts's three child sites), so the window is a
  // progress window the moment it is armed rather than an API nobody calls.
  // Task 17: the roster's progress watchdog is ARMED here — `SubagentManager` retired with the
  // engine, so this is the only window over a MOSS child (progress-fed by the driver, no wall
  // clock; `settings.subagents.stallTimeoutMs` hot, undefined = 600 s, null/0 = off).
  const bgAgents: AgentRegistry | undefined =
    runtime === undefined
      ? undefined
      : createPersistedChildren({
          stallTimeoutMs: () => settings?.subagents?.stallTimeoutMs,
          store: runtime.children,
          profiles: runtime.profiles,
          // WS-20: the provider is the tag's own prefix now — `settings.provider.type` is gone.
          providerId: () => {
            const model = settings?.provider?.model;
            if (model === undefined) return "unstated";
            try { return splitTag(model).providerId; } catch { return "unstated"; }
          },
          // The owning session's live facet — Task 16 attaches MOSS sessions, and until then a
          // stop with no local `AbortController` is recorded and nothing is asked of the child.
          facetFor: (sessionId) => {
            // A child's `parentWinterSessionId` is MOSS's session id; the router addresses a
            // session by its BACKEND id (P8b Task 12), so the 8a record is the hop between them.
            // Nothing attaches until Task 16, so this answers `undefined` today and a stop with
            // no local controller is recorded without anything being asked of the child.
            const backend = runtime.records.get(sessionId)?.backendSessionId;
            return backend === undefined || runtimeSdk === undefined ? undefined : attachedFacetFor(runtimeSdk, backend);
          },
          log: (line) => console.error(`children: ${line}`),
        });
  // Fix wave (review row 4): session titles on the MOSS leg. The titler stays on MOSS's OWN
  // provider layer (P8b-10 — never `sdk.query()`), so it needs `agentProvider`; a no-provider
  // daemon simply titles nothing, as before. `titles.enabled` is read LIVE at every fire (the
  // engine-era wiring was a boot snapshot; no setting may need a restart).
  // Daemon settings surface (2026-09-17 plan, item 4a): `titles.model` is now ALSO read live — it
  // used to be resolved ONCE here at construction time and handed to `SessionTitler` as a plain
  // string, which is exactly the boot-snapshot CLAUDE.md's "no setting may ever require a daemon
  // restart" forbids: a `settings.setModelRole({role:"titles.model",...})` write landed on disk
  // and in the live `settings` binding, but this daemon's OWN titler kept titling on whatever tag
  // was here when THIS line ran. `titlesModel` is now a getter, re-invoked by `SessionTitler` on
  // every `maybeTitle()` call, closing over the SAME live `settings` binding every other hot getter
  // in this file (`reviewerAllow`, `screenshotMaxDim`, …) already reads.
  //
  // WS-20 (review round 2, M2): `titles.model` is a qualified TAG (any provider), but the titler
  // runs on the daemon's own INTERNAL Provider (`agentProvider`, one provider per daemon) — sending
  // a tag naming a different provider straight to `streamTurn` would hand that backend a model id it
  // never issued. `internalModelFor` returns the bare modelId when the tag agrees with the internal
  // provider, else logs one line naming the field and returns `undefined`, which falls through to
  // `SessionTitler`'s own `deps.model ?? deps.provider.model` default (the provider's own model) —
  // identical behavior to having no override configured at all.
  //
  // Daemon settings surface (2026-09-17 plan, item 2): the gap the comment above USED TO record is
  // now closed — `internalModelFor` compares the pin's provider against `agentProvider.live()`'s
  // OWN `providerId`, which `RebindableProvider.refresh` (providers/manager.ts) mutates in place on
  // a hot `provider.model` write, rather than `ownProviderFor(settings)` (a pure settings read that
  // updates the INSTANT settings.json changes, before the actual bound backend has caught up, or —
  // on a rebind that FAILED, e.g. no credential yet for the new provider — forever, since the old
  // backend then never matches `ownProviderFor(settings)` again). `agentProvider?.live?.()` reads
  // the CURRENTLY BOUND backend's own identity; the `ownProviderFor(settings)` fallback is for a
  // test double that omits `live` (this closure's own pre-existing contract), never a production
  // gap. See `RebindableProvider`'s own doc comment in providers/manager.ts.
  const titlesModel = (): string | undefined => {
    const m = settings?.titles?.model;
    return m === undefined ? undefined : internalModelFor(m, { providerId: agentProvider?.live?.().providerId ?? ownProviderFor(settings) ?? "" }, "titles.model");
  };
  // 2026-09-18: the role's stored effort (`settings.roleEfforts["titles.model"]`), a getter off the
  // SAME live `settings` binding and the SAME bound selection `titlesModel` reads — so it is hot, and
  // it is mapped onto whichever row `titlesModel`'s fall-through actually lands on (the pin, or the
  // bound provider's live model). Shared with the reviewer below; `internalRoleEffortFor`'s own doc
  // has the rule. `agentProvider.model` is the fallback only for a test double with no `live`.
  const boundSelection = (): { providerId: string; model: string } => ({
    providerId: agentProvider?.live?.().providerId ?? ownProviderFor(settings) ?? "",
    model: agentProvider?.live?.().model ?? agentProvider?.model ?? "",
  });
  const titlesEffort = (): string | undefined => internalRoleEffortFor(settings, "titles.model", settings?.titles?.model, boundSelection());
  // 2026-09-18: quiet per-role failure notes — `boundSelection().providerId` is the SAME bound
  // backend identity `titlesModel`/`titlesEffort` above already read, so the tag role-health records
  // against is provably the one `titlesModel`'s own fall-through chose.
  const boundProviderIdForRoles = (): string => boundSelection().providerId;
  // 2026-09-19: `source` supersedes `provider`/`model`/`effort`/`boundProviderId` entirely (see
  // `SessionTitler`'s own field doc) — it resolves the provider, the bare model, the tag and the
  // already-row-mapped effort from ONE settings/credential generation, on every call. The legacy
  // getters stay wired only so a daemon booted with an injected double still has them; `source` wins.
  const sessionTitler = internalRouter === null ? undefined : new SessionTitler({
    ...(agentProvider ? { provider: agentProvider } : {}),
    source: () => internalRouter!.resolve("titles.model", settings),
    refreshCredentials: () => internalRouter!.view.refreshSoon(),
    store, hub, model: titlesModel, effort: titlesEffort,
    boundProviderId: boundProviderIdForRoles, roleHealth,
  });
  const titler = sessionTitler === undefined ? undefined : {
    maybeTitle: (sid: string): Promise<void> => (settings?.titles?.enabled === false ? Promise.resolve() : sessionTitler.maybeTitle(sid)),
  };
  // ── P8c integration Wiring 1: the ExitPlanMode bridge (lane 2's `plan-bridge.ts`, P8c-14) ──────
  // `mossDriversForPlanBridge` breaks the construction cycle: `planBridge` is a `MossLegDeps`
  // field `createMossSessionDrivers` below needs at construction, but an APPROVAL's `setPolicy`
  // reaches a LIVE child through that same `mossDrivers` table (mirrors `ipc/server.ts`'s own
  // `session.setPolicy` composition: `store.setApprovalPolicy` + `moss.get(sessionId)?.setPolicy`)
  // — so the reference is filled in right after `mossDrivers` itself is assigned, below.
  let mossDriversForPlanBridge: MossSessionDrivers | undefined;
  const planBridgeLog = { info: (m: string) => console.error(`plan-bridge: ${m}`), error: (m: string) => console.error(`plan-bridge: ${m}`) };
  const planBridge: PlanBridge = planBridgeFor({
    emit: (event) => { hub.append(event.sessionId, event); },
    setPolicy: async (sessionId, policy) => {
      store.setApprovalPolicy(sessionId, policy);
      try {
        await mossDriversForPlanBridge?.get(sessionId)?.setPolicy(policy);
      } catch (err) {
        console.error(`plan-bridge: setPolicy for ${sessionId} failed: ${err instanceof Error ? err.name : "unknown"}`);
      }
    },
    log: planBridgeLog,
  });
  // ── P8c integration Wiring 3: the hooks facade (lane 3's `hooks.ts`, P8c-14) ───────────────────
  // `hookRegistry`/`hooksEnabledFrom`/`lspAutoDiagnosticsEnabledFrom`/`projectRootOf` are all
  // already live above (boot + Task 9 project-settings machinery); `HookFacade`/`HookRunner`/
  // `BashReviewer` were never constructed anywhere in this file post-engine-deletion (8b) — this is
  // their first live wiring since the retired AgentEngine's own `cfg.hooks`/`reviewer`. Read LIVE
  // per call (settings hot-reload), matching every other getter in this block.
  const mossHooksEnabled = (cwd?: string | null): boolean => {
    const s = projectSettings.effective(projectRootOf(cwd));
    return s ? hooksEnabledFrom(s) : true;
  };
  const mossLspAutoDiagnosticsEnabled = (cwd?: string | null): boolean => {
    const s = projectSettings.effective(projectRootOf(cwd));
    return s ? lspAutoDiagnosticsEnabledFrom(s) : true;
  };
  const hookFacade = new HookFacade({
    registry: hookRegistry,
    // A hook reads its session's project folders, and writes them when its plugin holds `project.write` (the
    // controller's ruling after #345); bundled plugins the same.
    runner: new HookRunner(pluginRun, {
      // (The index is made anew whenever a plugin is turned on or off.)
      on: (spec, event) => hookRegistry.hooksFor(event).some((h) => h.pluginId === spec.pluginId && h.command === spec.command && h.cwd === spec.cwd),
      projectFor: (pluginId, sid) => {
        let dirs: string[];
        try { dirs = store.dirs(sid).map((d) => d.path); } catch { return undefined; }
        const record = projectWriteRegistry.current?.registry.get(topPluginIdOf(pluginId));
        return { dirs, write: record?.granted.includes("project.write") === true };
      },
      // Windows without Git for Windows' bash: a hook runs in the command prompt, and the person is told once per session (the notice store folds the same sentence).
      noBash: () => { engineNotices.add({ kind: "windows-hook-shell", text: "Hooks written for a shell may not run on this PC: Git for Windows isn't installed, so a hook runs in the Windows command prompt, not in bash. Install Git for Windows and hooks run in its bash, as the Bash tool does." }); },
    }),
    hooksEnabled: mossHooksEnabled,
    cwdForSession: (sid) => { try { return store.meta(sid).cwd ?? undefined; } catch { return undefined; } },
  });
  // The retired engine's own BashReviewer gate (engine.ts:4547-4548): `provider`/`model` are the
  // SAME shape `SessionTitler` above takes — inert without an `agentProvider` (mirrors `titler`'s
  // own `agentProvider === null` guard).
  // WS-20 (review round 2, M2): same guard as `titlesModel` above — `reviewer.model` is a qualified
  // TAG, the reviewer runs on the same per-daemon internal Provider, and a mismatched tag falls
  // through to `BashReviewer`'s own provider-model fallback rather than reaching `streamTurn` raw.
  // Daemon settings surface (2026-09-17 plan, item 4a): same live-getter fix as `titlesModel` above
  // — `reviewer.model` no longer freezes at whatever it was when THIS line ran; `BashReviewer` now
  // re-reads it on every `review()` call. Item 2's bound-providerId fix (see `titlesModel`'s own
  // comment) applies here too — the same `agentProvider?.live?.()` reasoning, not repeated verbatim.
  const reviewerModel = (): string | undefined => {
    const m = settings?.reviewer?.model;
    return m === undefined ? undefined : internalModelFor(m, { providerId: agentProvider?.live?.().providerId ?? ownProviderFor(settings) ?? "" }, "reviewer.model");
  };
  // The effort half, exactly as `titlesEffort` above (same getter shape, same fall-through rule).
  const reviewerEffort = (): string | undefined => internalRoleEffortFor(settings, "reviewer.model", settings?.reviewer?.model, boundSelection());
  let reviewPricer: UsagePricer | undefined;
  const bashReviewer = internalRouter === null
    ? undefined
    : new BashReviewer({
        ...(agentProvider ? { provider: agentProvider } : {}),
        // USER RULING 2026-09-19: the reviewer is a SAFETY gate, so an unrunnable PIN falls back to the
        // default rule's answer and RUNS — `providers/internal-router.ts`'s `ResolveOptions` has the full
        // argument, including why the other three internal roles deliberately do NOT do this.
        source: () => internalRouter!.resolve("reviewer.model", settings, { fallbackToDefault: true }),
        // A command can be asked of the same provider's decision model first (`settings.reviewer.way`), read at every review.
        way: () => reviewWayFrom(settings),
        decisions: async (call) => internalRouter!.decisionsOf?.(call, settings),
        price: (tag, used) => (reviewPricer ??= new UsagePricer()).price(undefined, tag, { input: used.input, output: used.output, cacheRead: 0, cacheWrite: 0 })?.costUsd,
        refreshCredentials: () => internalRouter!.view.refreshSoon(),
        model: reviewerModel, effort: reviewerEffort,
        boundProviderId: boundProviderIdForRoles, roleHealth,
      });
  // WS-26: the connector permissions' live facts — the stored table from the daemon's in-memory settings and
  // the scope-aware read-only answers (`agent/mcp/connector-source.ts` has the rules: which listing, the
  // background kick, and why nothing on a call path ever spawns a server).
  const connectorPermissions = daemonConnectorSource({ home: mossHome, trust: trustStore, settings: () => settings, manager: () => mcp });
  // The reviewing pill (2026-10-08): which thread each live tool call is on, for the reviewer's transient.
  const callThreads = new CallThreads();
  hub.addObserver((event) => callThreads.observe(event));
  const hooksFor = (session: CapabilitySession) =>
    sessionHooksFor({
      sessionId: session.sessionId,
      home: mossHome,
      roots: session.roots,
      tmpDir: session.tmpDir,
      hookFacade,
      ...(bashReviewer === undefined ? {} : { reviewer: bashReviewer }),
      reviewerEnabled: () => settings?.reviewer?.enabled,
      reviewerAllow: () => settings?.reviewer?.allow,
      // The reviewing pill: a TRANSIENT on the call's own thread — broadcast, never persisted.
      reviewProgress: (e) => {
        hub.broadcastTransient(session.sessionId, {
          type: "tool_review_progress", sessionId: session.sessionId, threadId: callThreads.threadOf(session.sessionId, e.callId),
          callId: e.callId, phase: e.phase, ...(e.verdict === undefined ? {} : { verdict: e.verdict }),
        });
      },
      policy: () => { try { return store.meta(session.sessionId).approvalPolicy; } catch { return undefined; } },
      lsp: () => lspManager ?? undefined,
      autoDiagnosticsEnabled: () => mossLspAutoDiagnosticsEnabled(session.cwd),
      // 2026-09-18 (the web-tools floor, both legs): the SAME project-overlay-aware getter every
      // other consumer of the dangerous-domain list is wired to, with THIS session's cwd bound —
      // so the host-side floor hook, a MOSS child's `Options.web.blockedDomains` and the daemon's
      // own `Search` are provably reading one list. `hooks.ts` unions the shipped half itself.
      dangerousDomainsAdded: () => dangerousDomainsAdded(session.cwd),
      // WS-21 (spec §7.1/§7.2): the path fence — the mode decides card vs typed deny, and the project
      // tier is protected only while the project is trusted (read live, like every trust decision).
      mode: session.mode,
      cwd: session.cwd,
      // The MOSS home: this session's write tools write only its own places there (`homeWriteDenial`).
      ownWritePlaces: () => codeSessionOwnWritePlaces(mossHome, session.cwd, session.roots.slice(1), { ...(session.outDir === undefined ? {} : { outputsDir: session.outDir }), session: { id: session.sessionId } }),
      // R.3 I-1: the SAME root and trust the run home's project tier uses (`runHomeInputFor`).
      trustedProjectRoot: () => (projectScopeTrusted(session.cwd, trustStore) ? projectScopeRootFor(session.cwd) : null),
      // WS-26: the connector-permission floor (every mode; `hooks.ts`'s `connectorPermissionHook`).
      connectors: connectorPermissions,
      // Only the capability servers THIS incarnation built are the daemon's own (an empty set reads as none).
      capabilityKeys: () => session.capabilityKeys ?? new Set<string>(),
      // `Search`'s audit line (`hooks.ts`'s `searchAuditHook`) — the one the daemon's own `Search` wrote.
      audit: (line) => audit.append(line),
    });
  // ── P8c integration Wiring 2: the notification/schedule sinks (lane 2's `sinks.ts`, P8c-11) ────
  // `hub.addObserver` (Dispatch/Phase 7's existing fan-out of every appended event of EVERY
  // session — see `sessions/hub.ts`) is the wiring point named in the brief: it needs no change to
  // `session-driver.ts`, so a session's projected `tool_call`/`tool_result` reach the sinks through
  // the SAME hub every other cross-cutting observer (Dispatch's own) already uses.
  const sinks = sinksFor({
    routines: routineStore,
    emit: (event) => { hub.append(event.sessionId, event); },
    attachedCount: (sid) => hub.attachedCount(sid),
    notifyFallback: (title, message) => notifyHeadless(title, message),
    cwdFor: (sid) => { try { return store.meta(sid).cwd ?? undefined; } catch { return undefined; } },
    log: { info: (m) => console.error(`sinks: ${m}`), error: (m) => console.error(`sinks: ${m}`) },
    // P8d-13: the durable dedupe half (`runtime_sink_calls`), so a restarted daemon never re-fires
    // a side effect for a call id it already served; absent only when the runtime spine is offline.
    ...(runtime === undefined ? {} : { durable: createSinkCallStore(runtime.db) }),
  });
  hub.addObserver((event) => {
    // Nit 1 (whole-branch review): `hub.addObserver` fires for EVERY appended event of EVERY
    // session, both legs — the generation lookup only matters to the two branches below, so it is
    // computed inside each of them instead of once up front, and every other event type (the vast
    // majority of traffic) never pays for a `records.get()` it has no use for.
    if (event.type === "tool_call") {
      // P8d-13: the generation scopes the durable key `(session, generation, callId)`.
      sinks.onToolCall({ ...event, generation: runtime?.records.get(event.sessionId)?.generation });
    } else if (event.type === "tool_result") {
      sinks.onToolResult({ ...event, generation: runtime?.records.get(event.sessionId)?.generation });
    }
  });
  // 2026-09-18 (role-health): dispatch is a REAL runtime session (unlike the six internal-Provider
  // roles above, it never touches `agentProvider` — the router picks whichever leg/provider dispatch
  // is configured for), so its terminal failures are observed the SAME way `sinks` above observes
  // `tool_call`/`tool_result`: `hub.addObserver` fires for every appended event of EVERY session,
  // filtered here to the ONE dispatch-singleton session (`store.dispatchSessionId()` — the same
  // session id `dreamer.ts`/`cleaner.ts` already poll). This is additive-only: nothing here changes
  // what `agent_error`/`turn_completed` carry or how any other consumer of them behaves.
  hub.addObserver((event) => {
    // Nit 1 (whole-branch review, sinks' own precedent 15 lines up): check the event TYPE first — a
    // hub observer fires for every appended event of every session, and every other type here would
    // otherwise pay a `dispatchSessionId()` SQL lookup (`SELECT … WHERE mode='dispatch'`) for
    // nothing, the same waste that comment already flags for the generation lookup above.
    if (event.type !== "agent_error" && event.type !== "turn_completed") return;
    const dispatchId = store.dispatchSessionId();
    if (dispatchId === undefined || event.sessionId !== dispatchId) return;
    // The effective tag: the session's OWN durable record (`runtime-state.db`'s `providerId`/
    // `modelRef` — the SAME per-session facts CLAUDE.md's "Durable per-session facts" section
    // describes) when the runtime spine is online, since that is the tag THIS session actually ran
    // on; `pinsFor(settings).dispatch` (the live settings default) only as a fallback for a daemon
    // with no runtime spine at all (`runtime` undefined — role health then has no per-session record
    // to read and the live pin is the best available approximation).
    const rec = runtime?.records.get(event.sessionId);
    const tag = rec ? `${rec.providerId}/${rec.modelRef}` : pinsFor(settings).dispatch;
    // The actual decision (classify, and which events count) is `role-health.ts`'s own
    // `recordDispatchOutcome` — factored out so it is unit-testable without a full daemon boot;
    // this closure's only job is the filter above and resolving `tag`.
    recordDispatchOutcome(event, tag, roleHealth);
  });
  // Daemon settings surface (2026-09-17 plan, item 3): hoisted alongside `mossDrivers` below (the
  // ONE producer) for the identical reason — the RPC that reads it must work on a daemon with or
  // without `agentProvider`, since `Query.supportedAgents()` is entirely a MOSS-runtime-SDK fact,
  // unrelated to the daemon's own internal Provider.
  const supportedAgentsCache = new SupportedAgentsCache();
  // WS-25: the daemon's ONE MCP OAuth store for this home, chosen once so the session credential answers,
  // the `mcp.list` probe and the sign-in doors share the instance (and so the refresh single-flight, which is
  // keyed on the store object). Production: the Keychain store (`runtime-sdk/mcp-oauth-store.ts`). An injected
  // `opts.mcpOAuthStore` is that one instance everywhere. A daemon handed its own `secrets` (every test
  // daemon, and the Swift suites' `RealDaemon` fixture) gets a per-daemon MEMORY store instead: a test that
  // configures an http/sse server and signs in must never reach the Keychain, not even the throwaway
  // service `MOSS_KEYCHAIN_SERVICE` names (a fixture that forgets that variable would otherwise land on the
  // real `com.waifucave.moss.core`).
  // Wrapped so each write and removal reaches the sign-in sync (lead L12): a sign-in made here goes to the person's
  // other computers at once. Still the one instance.
  const oauthStoreForThisDaemon = notifyingMcpStore(opts.mcpOAuthStore
    ?? (opts.secrets !== undefined ? createMemoryMcpOAuthStore() : daemonMcpOAuthStore(keychainService(profile, mossHome), mossHome)));
  const daemonOAuthStore = (): McpOAuthStore => oauthStoreForThisDaemon;
  // What every in-process READER of the MCP sign-ins sees (the sessions' credential broker, the `mcp.list` probe): once
  // the sign-in sync is up, its one view of the store (`SignInRouter.mcpStore`), where a sign-in another computer renews
  // holds no refresh token, so no in-process refresh here ever posts one; a token near its expiry is renewed on its
  // refresher first. The sign-in doors and the sync itself use the store as it is. One object, so the agent runtime's
  // single-flight (keyed on the store) is shared.
  const readerMcpStore = (): McpOAuthStore => signInGate.mcpStore(oauthStoreForThisDaemon);
  const sessionMcpOAuthStore: McpOAuthStore = {
    read: (account) => readerMcpStore().read(account),
    write: (account, value) => readerMcpStore().write(account, value),
    remove: (account) => readerMcpStore().remove(account),
  };
  // The Codex refresh-token grant on THIS computer: through a store without `refresh`, under a ref of its own so the
  // runtime's single-flight never joins it to an outer refresh waiting on it (`oauthMaterialGrant`). The sign-in sync's
  // router calls it only where this computer renews the sign-in; with no sync up, every caller below does.
  const codexGrant = oauthMaterialGrant({ store: credentialStoreOverSecretStore(secrets), tokenUrl: CODEX.tokenUrl, clientId: CODEX.clientId });
  /** The sign-in records of the MCP servers configured for the person and his plugins (http/sse): what the sign-in sync
   *  looks at besides what it already holds. */
  const signInMcpServers = (): Map<string, string> => {
    const out = new Map<string, string>();
    const servers: Record<string, unknown>[] = [];
    try {
      servers.push(sdkUserMcpServers(mossHome) as Record<string, unknown>);
    } catch { /* none readable now */ }
    try {
      servers.push(pluginMcpServersFor(pluginStore.list().filter((p) => !p.disabled).map((p) => p.installPath)) as Record<string, unknown>);
    } catch { /* none readable now */ }
    for (const s of connectorSignIns.servers()) servers.push({ [s.name]: { type: "http", url: s.url } });
    for (const set of servers) {
      for (const [name, cfg] of Object.entries(set)) {
        const c = cfg as { type?: unknown; url?: unknown };
        if ((c.type !== "http" && c.type !== "sse") || typeof c.url !== "string") continue;
        try {
          const id = `named:${mcpOAuthTokenAccount(c.url)}`;
          if (!out.has(id)) out.set(id, name);
        } catch { /* not a URL a sign-in is keyed by */ }
      }
    }
    return out;
  };
  const signInMcpIds = (): string[] => [...signInMcpServers().keys()];
  // The connectors' sign-ins (a plugin's remote MCP servers): the same doors, store and renewal as those servers'.
  let mcpSignInDoors: McpOAuthDoors | undefined;
  const pluginNameOf = (id: string): string => { const n = partsRegistry?.registry.get(id)?.name; return plainText(typeof n === "string" ? n : id) || id; };
  const connectorSignIns: ConnectorSignIns = new ConnectorSignIns({
    doors: () => mcpSignInDoors, store: sessionMcpOAuthStore, refresh: (o) => signInGate.refreshMcp(o), nameOf: pluginNameOf,
    changed: (id, name) => { void pluginAuth?.announceConnector(id, name).catch(() => undefined); connectorCards.asks(id, name); if (connectorSignIns.waits(id, name) !== undefined) connectThrough.asks(id, name); },
    relist: (id, names) => void pluginMcp?.relist(id, names).catch(() => undefined),
    ended: (id, name, why) => { connectorCards.ended(id, name, why); if (why === undefined) suggestions?.ready(id); },
    dropped: (id, name) => connectorCards.dropped(id, name),
  });
  oauthStoreForThisDaemon.onChange((account) => connectorSignIns.synced(account));
  // When a turn nobody asked for last brought something up by itself (a proposed connector, its sign-in card): one a day, over every bot here.
  const ownSuggested = join(mossHome, "run", "own-suggestion");
  const lastOwn = {
    get: () => { try { return Number(readFileSync(ownSuggested, "utf8")) || undefined; } catch { return undefined; } },
    set: (at: number) => { try { mkdirSync(join(mossHome, "run"), { recursive: true }); writeFileSync(ownSuggested, String(at), { mode: 0o600 }); } catch { /* It may bring one up again sooner. */ } },
  };
  const connectorCards = new ConnectorSignInCards({
    broker: () => offlineParts?.broker,
    unasked: (id) => { const origin = offlineParts?.side()?.host.turnOrigin(id); return origin !== undefined && origin !== "user"; },
    own: lastOwn,
    // A routine's run, a fork and any other side thread end with their task: their card is the conversation's they came from.
    placeOf: (id) => conversationOf((of) => offlineParts?.side()?.host.get(of), id),
    sessionOf: (id) => { const v = offlineParts?.side()?.host.get(id); return v === undefined ? undefined : v.bot === undefined ? {} : { bot: v.bot }; },
    waiting: (id, name) => { const site = connectorSignIns.siteOf(id, name); return site === undefined || connectorSignIns.waits(id, name) === undefined ? undefined : { name: pluginNameOf(id), site }; },
    signIn: async (session, id, name) => openPage(programOf(session), (await connectorSignIns.signIn(id, name)).authorizeUrl),
    log: (line) => console.error(`[plugins] ${line}`),
  });
  /** What a plugin that is on still waits for, as an agent is told it; `ask`: the person is shown its sign-in in that session. */
  const pluginWaits = (session: string | undefined, pluginId: string, ask = false): string | undefined => {
    const wait = pluginMcp?.waitsFor(pluginId);
    if (wait === undefined) return undefined;
    const card = ask && wait.why === "sign-in" && session !== undefined && connectorCards.missed(session, pluginId, wait.server);
    // A key or a setting by the title the person reads on its page, where the plugin gives it one.
    const title = wait.why === "value" ? (partsRegistry?.registry.get(pluginId)?.manifest?.settings?.[wait.name] as { title?: string | { en: string } } | undefined)?.title : undefined;
    return waitingLine(pluginNameOf(pluginId), wait.why === "value" && title !== undefined ? { ...wait, name: plainText(title) } : wait, card);
  };
  /** A page in the person's browser, by the program they are in: a bot's conversation is MOSS's, a session MOSS Code's; else whichever of the two is open. */
  const programOf = (session: string): "code" | "moss" => (offlineParts?.side()?.host.get(session)?.bot === undefined ? "code" : "moss");
  const openPage = async (own: "code" | "moss", url: string): Promise<void> => {
    const apps = (mossServer?.connections() ?? []).filter((c) => c.role === "app");
    const app = placeWindow(apps, own) ?? placeWindow(apps, own === "moss" ? "code" : "moss") ?? apps[0];
    if (mossServer === undefined || app === undefined) throw new Error("MOSS isn't open on this environment, so its page can't open.");
    await mossServer.ask(app, "app.show", { what: { kind: "url", url } }, 15_000).catch(() => { throw new Error("Its page couldn't be opened."); });
  };
  // The line every plugin that starts by itself waits in, one for the engine: the tools' listings, the services, the model adapters.
  // Among plugins alike, those the person opened last go first.
  const openedLast = new OpenedLast(mossHome, { read: () => starts.expect({}) });
  const starts: StartLine = new StartLine({ openedLast: (id) => openedLast.placeOf(id) });
  // Work a connector does after its call was answered: held here, for bots and sessions, over a restart too.
  const connectorTasks = new ConnectorTasks({
    file: join(mossHome, "run", "connector-tasks.json"), now: () => Date.now(), host: () => offlineParts?.side()?.host, nameOf: pluginNameOf,
    ask: (o) => pluginMcp === undefined ? Promise.reject(new ContractError("not_installed", "the plugins aren't running yet")) : pluginMcp.askAbout(o),
    card: (req, answered) => offlineParts?.broker?.raiseHeld(req, answered), withdraw: (cardId) => { offlineParts?.broker?.withdrawHeld({ cardId }); },
    openPage: (session, url) => openPage(programOf(session), url), log: (line) => console.error(`[plugins] ${line}`),
  });
  // Background commands and watches of a session on another environment: held here, through a lost link and a restart.
  const farCommands = new FarCommands({
    file: join(mossHome, "run", "far-commands.json"), now: () => Date.now(), host: () => offlineParts?.side()?.host, gate: () => offlineParts?.side()?.gate,
    tools: () => daemonParts?.node?.tools, log: (line) => console.error(`[sessions] ${line}`),
  });
  // "Connect" on the Plugins page, MOSS Code's own: the sign-in follows the yes.
  const connectThrough = new ConnectThrough({
    signIn: async (id, name) => openPage("code", (await connectorSignIns.signIn(id, name)).authorizeUrl),
    failed: (card, why) => { console.error("[plugins] a connector's sign-in didn't open after its yes"); void mossServer?.coreEvent({ type: "plugin_card_note", card, change: "connector-sign-in", note: plainNote(why) || "The sign-in couldn't start." }); },
  });
  let connectorIcons: ConnectorIcons | undefined;
  // Per provider account, its renewal: the sessions' credential broker and the model plugins' keys share them.
  const credentialRefreshers: Readonly<Record<string, ProviderRefresher>> = {
    // Only the computer that renews the sign-in posts its grant; any other one asks it over the link (lead L12). The
    // internal jobs' renewal comes here too, so the titler and a session asking at once share one renewal.
    [CREDENTIAL_MATERIAL_NAMES.codexOauth]: (account: string) => renewSignInSlot(account),
    [ANTHROPIC_CONSOLE_CREDENTIAL_SECRET_NAME]: async () => {
      const result = await consoleBroker.refreshBearer();
      if (!result.ok) throw new Error("console_bearer_refresh_failed");
    },
  };
  // WS-25 §7: ONE credential broker for the daemon, the sessions' and the bots' (A-M3's provider fill): its generation
  // registry and its refresh single-flights are per item, so a session and a bot asking for the same bearer share one
  // renewal. Built as the session table built it before (the same service, store, refreshers and log).
  const hostCredentials = createHostCredentialBroker({
    secrets,
    keychainService: keychainService(undefined, mossHome),
    mcpOAuthStore: sessionMcpOAuthStore,
    refreshers: credentialRefreshers,
    // A session's `mcp_oauth_refresh`: through the computer that renews the sign-in once the sync is up.
    refreshMcp: (o) => signInGate.refreshMcp(o),
    log: (line) => console.error(`moss-leg: ${line}`),
  });
  // MCP Apps (spec §5.5, `mcp-apps/`): the pages of tool results and the bridge their frames talk through. A page's
  // `ui/message` reaches its session as outside content, through the same door another session's message does.
  const botPagesAgain = new Map<string, (callId: string, call: PageCall) => Promise<AppSite | undefined>>();
  let connectorName = (_pluginId: string): string | undefined => undefined;
  const mcpApps = new McpAppsService({
    version: CORE_VERSION, name: (id) => connectorName(id),
    sampler: (sid, plugin) => {
      const current = () => {
        const session = daemonParts?.bots?.host.get(sid);
        if (session?.kind !== "coding") return;
        const model = daemonParts?.agents?.manager.pageFacts(sid)?.model ?? session.model;
        if (!model || !internalRouter?.resolveTag) return;
        const call = internalRouter.resolveTag(model as ModelTag, settings);
        return isInternalRefusal(call) ? undefined : call;
      };
      if (!current()) return;
      return async (question, signal) => {
        const call = current();
        if (!call) throw new Error("the session's model isn't available");
        return samplePage(call, plugin, question, signal);
      };
    },
    entry: (sid, id) => {
      const facts = daemonParts?.agents?.manager.pageFacts(sid);
      return facts && agentReach ? agentPageEntries(agentReach, facts).find((p) => p.id === id)?.site() : undefined;
    },
    deliver: async (sid, m) => {
      const host = daemonParts?.bots?.host;
      if (host === undefined) throw new Error("the sessions aren't running yet");
      await host.deliver(sid, { from: "plugin", pluginId: m.pluginId, text: m.text, app: { callId: m.callId } });
    },
    log: (line) => console.error(`mcp-apps: ${line}`),
    kept: new KeptPages({
      home: mossHome,
      may: (sid) => { const v = daemonParts?.bots?.host.get(sid); return (v?.kind === "coding" || v?.kind === "bot") && v.private !== true; },
      secrets: async (plugin) => {
        const items = (await Promise.all([...new Set([plugin, topPluginIdOf(plugin)])].map((pluginId) => contractSecrets.list({ kind: "plugin", pluginId })))).flat();
        return (await Promise.all(items.map((m) => contractSecrets.get(m.ref)))).flatMap((v) => (v === null ? [] : secretParts(v.value.reveal())));
      },
      log: (line) => console.error(`mcp-apps: ${line}`),
    }),
    // A page of a tool of a coding session's or a bot's, made again after a start of MOSS.
    again: async (sid, callId, kept) => {
      const host = daemonParts?.bots?.host;
      if (host?.get(sid)?.kind === "bot") {
        return botPageAgain(host, botPagesAgain, sid, callId, kept as PageCall | undefined);
      }
      const reach = agentReach, facts = daemonParts?.agents?.manager.pageFacts(sid);
      if (reach === undefined || facts === undefined) return undefined;
      if (kept !== undefined) return agentPageAgain(reach, facts, { ...kept, result: kept.result as PageResult });
      const call = loggedCall(daemonParts?.bots?.host.history(sid) ?? [], callId);
      return call === undefined ? undefined : agentPageAgain(reach, facts, { title: call.title, input: call.input, resourceUri: call.resourceUri, result: pageResult(call.text === "" ? [] : [{ type: "text", text: call.text }], false) });
    },
  });
  // Linux: a session's one private network namespace for its shell commands' loopback (`fence/session-network.ts`): a bot's own sessions
  // and a coding session's, from the first agent runtime that can join one. A computer without bubblewrap or `nsenter` gets none, and
  // each command keeps its own. Other systems get none: a tool there that needs a localhost port asks to run outside the sandbox, on
  // the existing card.
  // ON from agent runtime 0.0.105 (`LOCAL_PORTS_RUNTIME_MIN`): before it a joined run shows a command user id 0, and the person's own ids are the rule.
  const sessionNetworks = sessionNetworksFor({
    os: hostOs(), runtimeVersion: runtimeVersionForGate(RUNTIME_VERSION), bwrap: launcherBwrapPath(), log: (line) => console.error(line),
    // A computer that can't give a session its namespace (no bubblewrap or `nsenter`, AppArmor refusing the holder) tells the person once per session, among the person's
    // notices (`notices.*`: the app window's list), that local ports are unavailable here and why; each command then keeps its own namespace.
    tell: (_session, text) => void engineNotices.add({ kind: "local-ports-unavailable", text }),
  });
  const localNetwork = sessionNetworks;
  const mossDrivers: MossSessionDrivers = createMossSessionDrivers({
    ...(localNetwork === undefined ? {} : { localNetwork }),
    // What the person is told outside a chat (a session's own folders the shell can't use on this computer).
    notice: (n) => engineNotices.add(n),
    // M-M2: no new turn while the update gate closes for a restart (`updateGate` is set further down, before any turn).
    updateClosing: () => updateGate.closed,
    home: mossHome,
    // WS-21: every incarnation's run home, when the linked router applies them (see `runHomeDeps`).
    ...(runHomeDeps === undefined ? {} : { runHome: runHomeDeps }),
    // WS-21 (spec §4.3): a card offers "in this project" only for a trusted project.
    isTrusted: (dir) => trustStore.isTrusted(dir),
    hostAuthorityRevision: () => [trustStore.authorityRevision(), authorityRevision(mossHome)],
    profile: process.env.MOSS_PROFILE,
    settings: () => settings, // LIVE holder
    runtime: runtimeSdk,
    records: runtime?.records,
    checkpoints: runtime?.checkpoints,
    store, hub, secrets,
    buildSessionCapabilities,
    // Is the computer tool's helper here, read live at each incarnation (one stat): dispatch's standing
    // text says a tool is unavailable only when this answers false and no computer server was built.
    computerHelperPresent: () => computerUseRuntime.helper.present(),
    approvals: approvalBroker,
    elicitations: elicitationBroker,
    // SendMessage/ListAgents across sessions (agent SDK 0.0.39 `Options.hostMessaging`), late-bound.
    sessionMessaging: () => sessionMessaging,
    questions,
    gate: new PermissionGate(),
    rootsOf: (sid) => sessionDirs.roots(sid),
    tmpDirOf: (sid) => sessionTmpDir(sid),
    outDirOf: (sid) => ensureOutdir(mossHome, sid),
    // The SAME relocation-aware derivation the live memory path uses (`memoryDirOf` above), so the
    // record names the directory the session actually reads.
    memoryKeyOf: (cwd) => memoryProjectKeyFor(cwd, { mossHome, directory: memoryDirectoryHot(), relocatedKey: (k) => runtime?.relocatedMemoryKey(k) }),
    // Task 17 Step 0(a): the SAME assembler the engine's `turn()` composes its instructions with —
    // MOSS's persona per mode, the `_assistant` bucket, the output style — so a MOSS-leg session
    // speaks as MOSS.
    assembler,
    // Lane B: the user's SAVED allow rules reach both legs' children — `settings.json`, a TRUSTED
    // project's overlay (the SAME `projectSettings` resolver, at the SAME repo root) and its
    // `permissions.local.json` (the SAME `permissionRules` store `approval.respond` writes, read only
    // when trusted). All live getters: a saved rule reaches the next incarnation, no restart.
    persistedAllowRules: (cwd) => projectScopeAllowRulesFor(cwd, {
      effectiveSettings: (root) => projectSettings.effective(root),
      approvedProjectRules: (root) => approvedProjectRules.rulesFor(root),
      ...(permissionRules === undefined ? {} : { projectRules: (root: string) => permissionRules!.rulesFor(root).project }),
      trust: trustStore,
    }),
    // Task 17 (P8b-15): MOSS children land in the persisted roster (absent when the spine is offline).
    ...(bgAgents === undefined ? {} : { children: bgAgents }),
    onTurnSettled: (sid) => { signals.onTurnSettled?.(sid); dispatchChildren?.onTurnSettled(sid); },
    onSupportedAgents: (sid, agents) => supportedAgentsCache.observe(sid, agents),
    onRateLimit: (sid, info) => codexWindows.noteRateLimit(sid, info, providerOf(sid)),
    pluginSays: (sid, tool, input, callId) => pluginMcp?.cardRows(tool, input, { kind: "session", sessionId: sid, sessionKind: "coding" } as Caller, callId),
    onTurnUsage: (sid, u) => {
      let mode: string | undefined;
      try { mode = store.meta(sid).mode; } catch { mode = undefined; }
      usage?.service.recordMossTurn(sid, mode, u.sourceId, u.rows);
    },
    ...(titler === undefined ? {} : { titler }),
    // Fix wave (review row 7): the user's servers and a TRUSTED project's MCP file (WS-21: its
    // `.moss/mcp.json`; the repo-root `.mcp.json` is no longer read) reach the child under the
    // registry's own keys (`mcp__<key>__<tool>`), any transport
    // (stdio/http/sse). Read LIVE per incarnation from the same holder and the same `TrustStore`
    // the McpManager consults. `log`: the SAME one-stderr-line-per-name convention `McpManager`'s
    // own `log` dep already uses (below), for a project-scope entry that didn't validate.
    // WS-21: the user and local scopes live in `sdk/.moss.json` (`sdkUserMcpServers`/`sdkLocalMcpServers`,
    // the local one keyed by `localScopeKeyFor`), read live; precedence local > project > user.
    extraMcpServers: (session) => configuredMcpServersFor({
      settings,
      userMcpServers: sdkUserMcpServers(mossHome),
      // WS-21 (spec §4.4): the local scope, keyed by the session's canonical project root.
      localMcpServers: session.cwd ? sdkLocalMcpServers(mossHome, localScopeKeyFor(session.cwd)) : {},
      cwd: session.cwd, trusted: (dir) => trustStore.isTrusted(dir), log: (m) => console.error(m),
    }),
    // Daemon settings surface batch 3 (item 1): the SAME trust gate `extraMcpServers` above and
    // `agents.list`'s own handler (ipc/server.ts) both use — an untrusted `cwd` gets the empty scan
    // shape outright, never even reaching the filesystem read `loadProjectAgentDefinitions` would do.
    projectAgentDefinitions: (cwd) => (trustStore.isTrusted(cwd) ? loadProjectAgentDefinitions(cwd) : { definitions: {}, sources: [], rejected: [] }),
    // 2026-09-18 (agent SDK 0.0.17): the SAME `dangerousDomainsAdded` getter the daemon's own
    // `Search` and the `browser` tool are wired to, a few hundred lines
    // below — so the floor a MOSS CHILD honours through `Options.web.blockedDomains` is provably the
    // identical list, project overlay included, rather than a second derivation of it.
    dangerousDomainsAdded,
    log: (line) => console.error(`moss-leg: ${line}`),
    // P8c integration Wirings 1 & 3 (P8c-14): lane 2's plan bridge and lane 3's hooks facade,
    // built above. `hooksFor(...).moss` becomes the child's `Options.hooks` (`optionsFor` →
    // `buildMossOptions`); `planBridge` answers `ExitPlanMode` through the approval-bridge deps.
    planBridge,
    // WS-26: the bridge's half of the connector permissions (the hook above is the floor's).
    connectors: connectorPermissions,
    hooksFor,
    // WS-25 §7 (prompt-free credentials): every session's Keychain credentials are brokered by THIS
    // process (`runtime-sdk/host-credentials.ts`). The MCP sign-ins come from the daemon's one MCP OAuth
    // store for this home's service (`mcp-oauth-store.ts`), and the two renewable provider items are
    // renewed here and only here: codex-oauth through its refresh-token grant (the SDK's own
    // `refreshOauthMaterial`, whose merge rule keeps an unrotated refresh token), the Console bearer
    // through the broker that already renews it from `ant`'s profile.
    mcpOAuthStore: sessionMcpOAuthStore,
    // Review r1 (i): the enabled plugins' http/sse servers join the MCP sign-in allowlist (live per incarnation).
    pluginMcpServers: () => pluginMcpServersFor(pluginStore.list().filter((p) => !p.disabled).map((p) => p.installPath)),
    credentialRefreshers,
    hostCredentials,
  });
  // A-M2: the model plugins, when the daemon was handed lane B's plugin registry and plugin host (B-M1/B-M2; none
  // until then, and the SDK's compiled catalog, which the bundled model plugins are generated from, serves the same
  // providers). Every session created from here on runs on them; their keys come from the same keychain slots and
  // refreshers the sessions' broker uses. A failure leaves the compiled catalog in place, logged.
  let modelPlugins: StartedModelPlugins | undefined;
  /** The model plugins' start still under way (its catalog build): the stop waits for it to give up or finish. */
  let modelPluginsStarting: Promise<void> | undefined;
  /** Aborts the model plugins' start still under way (the engine's stop): it gives up at once. */
  let modelPluginsAbort: AbortController | undefined;
  if (opts.modelPluginHost !== undefined) {
    try {
      modelPlugins = await startModelPlugins({ ...opts.modelPluginHost, home: mossHome, secrets, refreshers: credentialRefreshers, log: (line) => console.error(line) });
    } catch (err) {
      console.error(`[model-plugins] not started: ${err instanceof Error ? err.name : typeof err}; sessions use the SDK's compiled catalog`);
    }
  }
  // Wiring 1: fills the forward reference `planBridge`'s `setPolicy` closes over (declared above,
  // before `mossDrivers` existed) — see that block's own comment for why the cycle is broken here.
  mossDriversForPlanBridge = mossDrivers;
  // A-M2: a coding session's child whose own provider changed since it opened (the model plugins coming up after it
  // opened on the SDK's compiled catalog, its provider's plugin updated or turned off) is replaced, so its next turn
  // resumes on what they give now; another plugin's change leaves it alone (credentials.ts
  // `evictSessionsForModelCatalog`). Let go at stop.
  const offModelCatalog = onModelCatalogChange((change) => {
    void evictSessionsForModelCatalog({
      list: () => mossDrivers.list(),
      modelProviderKeyOf: (sessionId) => mossDrivers.modelProviderKeyOf?.(sessionId),
      currentKey: (provider) => modelProviderKey(provider),
      evict: (sessionId) => mossDrivers.evict(sessionId),
      log: (line) => console.error(line),
    }, change.plugins).catch((err: unknown) => { console.error(`[model-plugins] replacing sessions on the new catalog failed (${err instanceof Error ? err.name : typeof err})`); });
  });
  // Dispatch's children (`agent/dispatch-children.ts`): `session_spawn` mints them through the IPC
  // server's creation transaction, sends each its prompt through its own driver, mirrors their
  // approvals/questions and status onto the coordinator's log, and wakes the coordinator with a
  // `<child_update>` when one finishes. Started here, before any turn can run.
  dispatchChildren = new DispatchChildren({
    store, hub, mossHome,
    createSession: () => sessionCreator,
    // A spawn whose first message could not be delivered is rolled back like a refused creation:
    // the row and the runtime rows (and any driver) go, the same two steps `session.create` takes.
    deleteSession: (sid) => {
      try { store.deleteSession(sid); } catch { /* already gone */ }
      onSessionDeleted(sid);
    },
    sessions: { get: (sid) => mossDrivers.get(sid), ensure: (sid) => mossDrivers.ensure(sid) },
    // LIVE, per call — the schema's enum is a boot snapshot (`spawnModelIds` above).
    models: async () => pickerModels({ credentials: await credentialPresenceFrom(secrets), home: mossHome }).map((m) => m.id),
    announceActivity: (sid) => { try { hub.emitActivity(sid, activityDeriver?.(store.meta(sid), sid, Date.now())); } catch { /* best effort */ } },
    notifyFallback: (title, message) => notifyHeadless(title, message),
    log: (line) => console.error(`dispatch-children: ${line}`),
  });
  dispatchChildren.start();
  // Wake triggers (2026-10-12): what the last daemon left armed ends `restart`, and each session is woken once —
  // after the driver table and Dispatch's follower exist (the sweep resumes sessions).
  computerUseRuntime.wakes.start();
  // (ListSessions' edited-files index needs no boot step here: the store's `recoverAll` pass indexes every
  // log as the store opens — the one-time backfill and the crash catch-up alike.)
  // SendMessage between sessions: resolve an `s_…` id, resume a finished session through its own driver,
  // deliver under `clientName: "messaging"`; a coordinator's message to its own child is followed by
  // `dispatchChildren` (child_update + wake). ListAgents lists the ACTIVE sessions by the SAME derivation
  // `session.list` and ListSessions use (`activityDeriver`, published by the IPC server below — read live).
  sessionMessaging = new SessionMessaging({
    store,
    cowork: runtime ? new CoworkRepository(runtime.db) : undefined,
    derive: (row, sid, nowMs) => activityDeriver?.(row, sid, nowMs),
    working: (sid) => signalsDeriver?.(sid).working ?? false,
    sessions: { get: (sid) => mossDrivers.get(sid), ensure: (sid) => mossDrivers.ensure(sid) },
    followUp: () => dispatchChildren,
    log: (line) => console.error(`session-messaging: ${line}`),
  });
  /** A deleted session takes its MOSS child (bounded `end()`, out of the table) AND its runtime
   *  rows with it — the reaper's 600 s grace is shorter than the 900 s idle timer, so without the
   *  first half a live child would outlive its session. The boot sweep above ran before any driver
   *  could exist, so it keeps the bare records hook. */
  const onSessionDeleted = (sessionId: string): void => {
    void mossDrivers.evict(sessionId);
    connectorCards.sessionEnded(sessionId);
    mcpApps.detach(sessionId);
    onStoredSessionDeleted(sessionId);
    // ComputerV2: the session's automation worker ends with it, and the helper releases its targets.
    computerUseRuntime.service.endSession(sessionId);
    // Its Windows background commands (lane WS7) end with it.
    void endWindowsBackgroundOf(sessionId, "its conversation was deleted");
  };
  /** Task 17: what the engine used to answer, over the driver table + the child roster. */
  const grantDeniedPrefixes = [mossHome];
  const signals: EngineSignals = {
    isRunning: (sid) => mossDrivers.get(sid)?.turnRunning ?? false,
    hasBackgroundWork: (sid) => (bgAgents?.list(sid) ?? []).some((a) => a.status === "running"),
    interrupt: (sid) => { const d = mossDrivers.get(sid); if (d === undefined || !d.turnRunning) return { wasRunning: false }; void d.interrupt(); return { wasRunning: true }; },
    activeTurnCount: () => mossDrivers.list().filter((d) => d.turnRunning).length,
    // Always empty: the internal `Provider`s are adapter-backed and report no model list of their own
    // (`runtimeBackedProvider`'s `models: () => []`). `pickerModels()` (ipc/picker-models.ts) is the
    // real model listing — see `runtime-provider.ts`'s WS-20 L3.6 note.
    knownModels: () => [],
    // engine.ts's `grantDenied`, verbatim: at/under a prefix, or an ANCESTOR of one (fence
    // containment is subtree-based; granting an ancestor of ~/.moss/run would open the control plane).
    isGrantDenied: (dir) => {
      for (const p of grantDeniedPrefixes) {
        let cp: string;
        try { cp = realpathForGrant(p); } catch { cp = resolveForGrant(p); }
        if (dir === cp || dir.startsWith(cp + pathSep) || cp.startsWith(dir + pathSep)) return true;
      }
      return false;
    },
    threadsFor: (sid) => [
      { threadId: "main", status: mossDrivers.get(sid)?.turnRunning ? "running" : "completed" },
      ...(bgAgents?.list(sid) ?? []).map((a) => ({ threadId: a.threadId, parentThreadId: "main", status: a.status === "running" ? "running" as const : "completed" as const, ...(a.status === "running" ? {} : { stopReason: a.status }) })),
    ],
  };
  // M-M2: the update's idle gate (src/update/gate.ts). The daemon's own work is here; K's runners, routines, live Bash
  // runners and the bots add theirs through `RunningDaemon.updateGate`.
  const updateGate = new UpdateGate();
  updateGate.register({ name: "turns", count: () => signals.activeTurnCount() });
  updateGate.register({
    name: "agents",
    // Every session's, not only the live drivers': a background agent outlives its parent's turn and driver.
    count: () => bgAgents?.runningCount?.()
      ?? mossDrivers.list().reduce((n, d) => n + (bgAgents?.list(d.sessionId) ?? []).filter((a) => a.status === "running").length, 0),
  });
  updateGate.register({ name: "approvals", count: () => approvalBroker.pendingCount() });
  updateGate.register({ name: "questions", count: () => questions.pendingCount() });
  updateGate.register({ name: "elicitations", count: () => elicitationBroker.pendingCount() });
  updateGate.register({ name: "workflows", count: () => workflowRuntime?.runningCount() ?? 0 });
  // Unsaved work in an app's panels (`app.unsavedHold`): one more busy reason, a count with no names. It holds every planned
  // restart that asks this gate; each app's hold is its connection's (dropped when it closes) and lapses unrenewed.
  const unsavedHolds = new UnsavedHolds();
  updateGate.register(unsavedHolds.source());
  const childrenRpc = createChildrenRpc({
    registry: () => bgAgents,
    facetFor: (sid) => { const backend = runtime?.records.get(sid)?.backendSessionId; return backend === undefined || runtimeSdk === undefined ? undefined : attachedFacetFor(runtimeSdk, backend); },
  });

  // 2026-09-19: the gate now asks "does this daemon run MOSS's own jobs at all" — `internalRouter`
  // — instead of "was a single internal `Provider` built for `settings.provider.model`". The two used
  // to be the same question, and that is the bug: a DeepSeek-default home got `agentProvider = null`
  // and therefore no ToolRegistry, no plugins, no dreamer/cleaner AND — the part nobody noticed — NO
  // SETTINGS WATCHER, so every hot setting was a boot snapshot for that user, in direct violation of
  // CLAUDE.md's "no setting may ever require a daemon restart". `internalRouter` is non-null whenever
  // `settings` loaded and the caller did not explicitly pass `agentProvider: null`, so this gate is
  // now about the deliberate provider-less boot (`runtime-state/probe.ts`) and nothing else.
  if (internalRouter) {
    const registry = new ToolRegistry();
    sharedRegistry = registry;
    // Reads-unrestricted (user rule, memory/reads-unrestricted.md, task-10): read/ls/glob/grep get
    // NO path fence — the ONE carve-out is denying `dirs.runDir` (~/.moss/run), the sole directory
    // bootstrapMossDir (moss-dir.ts) locks down to 0700; every other mossHome subdir (sessions,
    // memory, skills, agents, plugins, hooks, logs, settings.json) stays fully readable by design.
    // Boot-constant: mossHome can't change within a daemon lifetime, and `run` already exists by
    // this point (bootstrapMossDir mkdir'd it above). This is belt-and-suspenders — today every
    // actual secret (harness/admin tokens, Codex OAuth tokens, web-search/OpenAI API keys) lives in
    // the OS Keychain via `secrets` (KeychainSecretStore), never on disk under mossHome — but it's
    // the real, deliberately-hardened boundary MOSS draws around its own runtime material (the IPC
    // socket, the daemon lock file, plugin-supervisor PID files), so a prompt-injected turn can't
    // read the daemon's own control-plane files through the tool the daemon itself hosts.
    // P8a (WS-16 §10, whole-branch review M1): `runtimes/` joins `run/`. It holds the authoritative
    // `runtime-state.db` (and its `-wal`, and every `backups/*.db` copy of it), the official-agent
    // spool and the resume-staging roots — i.e. router metadata today and MESSAGE BODIES the moment
    // 8b lands (`global_messages`/`held_messages` carry whole envelopes), plus 8c's staged
    // credentials. A model that could `read` the db file could read all of it around every seam this
    // branch built. `moss doctor` is a separate CLI process and is unaffected by this denial.
    // hot-settings T2: getter over the live `settings` holder (was a boot-captured value) — a
    // later task's watcher reassigns `settings` in place; this closure re-reads it on the NEXT
    // enter_worktree/spawn isolation call, no WorktreeManager reconstruction needed.
    // THE WEB TOOLS THIS GATE USED TO BUILD ARE GONE (2026-09-18, the web-tools ruling): `web_fetch`,
    // `web_search`, `ReadPage` and the ephemeral FetchPage-only research sub-agent, together with the
    // shared `PageCache` that existed to make a report's citations resolve from the same cache a
    // follow-up read would hit. The runtime child brings claude-shaped `WebFetch`/`WebSearch` of its
    // own, and the daemon hands them the two things a built-in could not previously reach — the Exa
    // key as a keychain LOCATOR and the dangerous-domain floor as `blockedDomains` — through
    // `Options.web` (`runtime-sdk/mode-options.ts`'s `webOptionsFor`). Chat's and dispatch's `Search`
    // is the one daemon-owned web tool left, and it is wired above with the rest of the capability
    // servers (its Exa key read inside `run`, never here) rather than in this gate, because it needs
    // nothing from the agent provider.
    // B2 Task 4: the agent's browser. Four narrow deps, each the SAME thing the equivalent RPC uses —
    // `tabs` is the fold `panel.list` serves, `openTab` is the function `panel.openTab`'s handler
    // runs, `dispatch` is the one pending-command registry `panel.commandResult` resolves against,
    // and `harnesses` is the hub's own attachment record. Nothing here is a second, parallel path to
    // the panel; that is what keeps an agent-driven tab indistinguishable from a user-driven one.
    // `dangerousDomainsAdded` is the SAME shared getter `Search` and the child's own `WebFetch` floor take (spec
    // §7: the dangerous-domains list is shared).
    // office-agent-tools T3: sheets — the same `panelCommands`/`hub` doors as `browser` above, plus
    // ONE more: `dirsOf`. `store.dirs(sid)` — never `writableRoots`/`ctx.roots` — is deliberate: it
    // is the EXACT function `session.list`'s own handler calls to populate the wire `dirs` field the
    // Mac app reads (`ipc/server.ts`, the `const dirs = opts.store.dirs(s.sessionId)` line), so the
    // daemon's own fence (`sheets.ts`'s `officeSheetsResolvedPathWithinFence`) agrees with the app's
    // independent one (`OfficeAgentBroker`'s Swift fence) on what "this session's working
    // directories" means — `writableRoots` is a WIDER set (folds in `Edit(<path>)`-declared dirs and
    // any dirGrant-adopted directory), which would let this tool accept a path the app-side broker
    // was always going to refuse anyway.
    // office-agent-tools T6 — `slides`, the identical deps shape as `sheets` immediately above (same
    // `dirsOf` sourcing rationale: `store.dirs(sid)`, never `writableRoots`, so the daemon's fence
    // agrees with the app-side broker's independent one on what "this session's working directories"
    // means — see the comment on the `sheets` registration above for the fuller reasoning, not
    // repeated here).
    // office-agent-tools T7 — `docs`, the identical deps shape as `sheets`/`slides` above and for
    // the identical reasons (see the `sheets` registration's own comment).
    // hot-settings T2: getters over the live `settings` holder (was a boot-captured value) — a
    // later task's watcher reassigns `settings` in place; these closures re-read it on the NEXT
    // acquire()/run(), no SubagentManager reconstruction needed. No-timeout task (user rule
    // 2026-07-12): `timeoutMs` absent from settings → NO wall clock (the manager has no default
    // one anymore); `stallTimeoutMs` absent → the manager's own 600s progress-stall default.
    // Both hot — a settings edit applies to the very next subagent run, no daemon restart.
    // CC-parity phase 3 (Workflows, Task B2): constructed unconditionally alongside bgAgents (same
    // "always build it, the tool/bridge itself decides whether to use it" shape spawn_agent's own
    // subagents/agents above follow) — PRODUCTION deps only: no `workerCommand` override (that's a
    // test-only seam over in workflows/runtime.test.ts; the real default self-spawns the compiled
    // binary in `__workflow-worker` mode, workflows/runtime.ts's own `defaultWorkerCommand`).
    // `spawnAgent`/`onEvent` both close over the `engine` binding assigned further down — same
    // later-assigned-closure precedent as `dispatchChildren`/`dreamer` below (neither is ever
    // INVOKED until a real Workflow launch happens, long after `engine` is assigned).
    workflowRuntime = new WorkflowRuntime({
      onEvent: (sid, ev) => {
        // Track D Task D1: hub.append the wire counterpart of this runtime event so an attached
        // client (the app) can watch a Workflow run live — ADDITIVE to (never instead of) the
        // notifyWorkflowCompletion call below, which still drives the assistant-facing
        // task_notification on completion/failure. Field mapping mirrors the fixtures in
        // packages/protocol/scripts/generate.ts (workflow_started/_progress/_completed/_failed).
        switch (ev.type) {
          case "started":
            hub.append(sid, { type: "workflow_started", sessionId: sid, threadId: "main", runId: ev.runId, name: ev.name, summary: ev.summary });
            break;
          case "progress":
            hub.append(sid, {
              type: "workflow_progress", sessionId: sid, threadId: "main", runId: ev.runId,
              phase: ev.progress.phase, log: ev.progress.log,
              running: ev.progress.counts.running, completed: ev.progress.counts.completed, total: ev.progress.counts.total,
            });
            break;
          case "completed":
            hub.append(sid, { type: "workflow_completed", sessionId: sid, threadId: "main", runId: ev.runId, resultSummary: ev.result });
            break;
          case "failed":
            hub.append(sid, { type: "workflow_failed", sessionId: sid, threadId: "main", runId: ev.runId, error: ev.error });
            break;
        }
        // Task 17: the engine's `notifyWorkflowCompletion` pinned a notice into the parent's next
        // turn; the `Workflow` tool is not served to a MOSS child yet (carry), so there is no
        // parent turn to notify — the completion event above is the record.
      },
      // Task 17: a workflow's `agent()` is a MOSS CODE child session with a fixed prompt, run to
      // its first idle through the driver table; the result is its last assistant text.
      spawnAgent: async (sid, prompt, o, signal) => {
        const parent = store.meta(sid);
        const childId = store.createSession("global", { cwd: parent.cwd ?? undefined, approvalPolicy: parent.approvalPolicy, origin: "workflow-child", mode: "code", parentSessionId: sid, ...(o?.model === undefined ? {} : { model: o.model }) });
        const onAbort = (): void => { void mossDrivers.get(childId)?.end(); };
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          await mossDrivers.runTurn(childId, prompt, "workflow");
        } catch (err) {
          return { ok: false, result: err instanceof Error ? err.message : String(err) };
        } finally {
          signal.removeEventListener("abort", onAbort);
          void mossDrivers.get(childId)?.end();
        }
        const log = store.read(childId);
        const last = [...log].reverse().find((e) => e.type === "assistant_message" && (e as { threadId?: string }).threadId === "main") as { text: string } | undefined;
        const failed = log.some((e) => e.type === "agent_error") || signal.aborted;
        return { ok: !failed, result: last?.text ?? "" };
      },
      runsDir: join(mossHome, "workflows-runs"),
    });
    // Deferred (rides ToolSearch like worktree/notebook/plan/schedule above) — a specialized
    // orchestration primitive, not needed in every turn. Session-type/settings gating (Task B3/B4,
    // per workflowsEnabled/keywordTriggerEnabled below) is layered on top of this later; B2 only
    // wires the tool + its launch bridge.
    // `agentProvider` is already narrowed non-null here (we're inside `if (agentProvider)`), and
    // its `.provider` is the SAME provider instance the engine's spawn bridge calls .models() on
    // to validate a spawn_agent model override (4e gate F9) — so this list is exactly what the
    // bridge will accept. Empty (an openai-compatible provider with no static `models` configured)
    // → registerSpawnAgentTool falls back to its generic "model: optional model override" wording.
    // 4h-ii-b Task 6 (CC parity: short model aliases) — the full ids are extended with their
    // UNAMBIGUOUS derived short aliases ("sol"/"terra"/"luna" for the gpt-5.6 trio), never
    // replacing them, so the enum/description offer both spellings; engine.ts's own
    // resolveModelAlias (the spawn bridge's runtime gate) uses the identical uniqueness rule, so an
    // alias offered here is always one the bridge will actually accept.
    // Dispatch (Phase 7) Task 4: session_spawn — registered unconditionally alongside spawn_agent
    // (both live on the SAME shared `registry`; engine.ts's SESSION_SPAWN_TOOL exclusion is what
    // actually keeps it out of a code session's tool list — registering it here doesn't by itself
    // make it code-visible). SAME models list as spawn_agent (full ids + their unambiguous short
    // aliases) so the bridge's alias resolution (engine.ts) always accepts whatever this tool's own
    // schema enum advertised.
    // session-activity-hygiene T8: dispatch's MANAGEMENT surface over the session lifecycle —
    // `list_sessions` (read; `manage_session` was removed from Dispatch 2026-10-02). It declares
    // `modes: ["dispatch"]` in their own file (the per-mode registry's single declaration site), so
    // registering them on the shared registry here cannot make them code-visible.
    //
    // WIRED FROM THE SAME INSTANCES the rest of the daemon uses — the `store` and `hub` consts
    // above, and the `engine` binding these closures read LIVE (assigned further down; the
    // `registerAgentQueryTools` lazy-closure precedent). Handing a management surface its own hub
    // would read `attachedCount` as a hard 0 forever and quietly report every attached session as
    // idle — the T7 review's own finding, avoided here by construction rather than by care.
    //
    // `derive` is THE activity derivation `session.list` stamps rows with, published out of
    // `startIpcServer` into `activityDeriver` below: a management listing that derived state its own
    // way would disagree with the session list in exactly the two windows that matter most (the
    // post-turn grace and the >24h demotion), because those two signals live only in that scope.
    // 4h-ii-b Task 4 (CC SendMessage): registered alongside spawn_agent (only when subagents are
    // available) so the MAIN thread can address a subagent by agentId/name — a running one gets the
    // message at its next step, a finished one is resumed with it. Like spawn_agent it's an engine
    // bridge; this DEF is what the model sees, the engine intercepts the call (see engine.ts's
    // sendMessageCalls bridge). Excluded from every child's tool set (depth-0 only).
    // 4h-ii-c Task 2 (CC TaskStop): registered alongside spawn_agent/send_message — the SAME
    // `bgAgents`/`bgRegistry` instances the engine cfg gets below, so a stop here is visible to
    // the engine's own pin/completion-reminder bookkeeping. Unlike spawn_agent/send_message this
    // is a PLAIN TOOL (no engine bridge — see task-stop.ts's own doc comment).
    // D1-T2 originally narrowed this to `deferred: ["dispatch"]` (from `true`, deferred like
    // bash_output/registerBackgroundTools above, in every mode), which silently made task_stop
    // IMMEDIATE IN CODE — an unrequested regression nobody named at the time (whole-branch review
    // FIX 3): the user's request was "deferred on dispatch" (narrowing bash/task_stop/computer/
    // AskQuestion/send_message's EXISTING toolset into dispatch), never "make task_stop immediate in
    // code", and CC parity (this repo's tool surface deliberately tracks Claude Code's shape — see
    // moss-vs-cc-tools.md) has TaskStop deferred: one generic stop tool, no separate bash_kill
    // (removed; task_stop's bash-unify path is now the only way to kill a bg bash task) — that is
    // the ORIGINAL CC-parity clause this comment used to (mis)attribute to "stays immediate in
    // code" instead. Restored to `deferred: ["code", "dispatch"]` — deferred in BOTH modes it's
    // eligible for (task_stop's own `modes` below is exactly `["code","dispatch"]`), matching its
    // pre-D1-T2 `deferred: true` behavior exactly rather than the narrower one D1-T2 introduced.
    // Dispatch (Phase 7) Task 5: `dispatch` closes over the `dispatchChildren` binding declared
    // further down (before `new AgentEngine(...)`) — safe (same later-assigned-closure shape as
    // `engine?.transcriptPathFor` a few lines below): this closure is only ever INVOKED at a real
    // task_stop call, long after boot finishes assigning it.
    // phase 5a Task 1: agent_list/agent_output — the read-only "collect your subagents"
    // counterpart to spawn_agent/send_message/task_stop above, same bgAgents instance so what
    // they report is exactly what the engine's own pin/completion bookkeeping sees. `deferred:
    // true` is hardcoded inside registerAgentQueryTools itself (unlike task_stop's caller-supplied
    // flag), so no `deferred` option is passed here.
    // `transcriptPathFor` (CC-parity subagent transcripts): a closure over the `engine` binding
    // declared above — `engine` isn't assigned until further down this same `if` block, but this
    // closure is only ever INVOKED at tool-call time (well after boot completes), by which point
    // it's set. Mirrors `cwdOf`/`rootsOf`/`tmpDirOf`'s own lazy-closure-over-a-later-assigned-const
    // shape used for registerLspTools above.
    // T1 (file-based memory, design doc `2026-07-15-file-based-memory-design.md`) DELETES the
    // memory_read/memory_write/memory_delete tools that used to register here (phase 5b Task 2) —
    // CC parity: no dedicated memory tools, plain write/edit/read/glob/grep over the per-project
    // MEMDIR instead (sessionDirs's baseDirs closure above joins it into the write fence; the
    // ContextAssembler wired above injects the protocol + index). `memoryStore` itself is UNTOUCHED
    // (still backs ipc/server.ts's memory.* RPCs for the dashboard/CLI — see its own doc comment).
    // Phase 5c Task 2: skill_write over the SAME `skillStore` instance registerSkillTools above
    // reads from — one store, so a skill written here is immediately loadable via Skill with no
    // second handle to keep in sync. ALWAYS_ASK-gated (gate.ts): a card under BOTH ask and auto,
    // and excluded from every child's tool set (engine.ts childExcludeTools).
    // Computer use (Phase 5 CU): on unless settings.computerUse.enabled is explicitly false (default
    // ON since 2026-10-07, user ruling; it was opt-in before — absent now means on).
    // The service holds leases on the SAME `peripheral` broker (hoisted above this gate) that
    // The app serves screenshot/ax-read/input-drive behind. reuses settings.peripheral.heartbeatMs.
    // P8b Task 6: the `let` itself is HOISTED above the MOSS runtime block (it is the holder the
    // `computer` capability server's getter reads — one service, one lease set, two doors); only
    // the construction stays here, unchanged.
    // Minor 5e (fix wave): `computerUseEnabledFrom` — the ONE reader, see this const's own doc.
    // The legacy `computer` tool is driven by the Mac app's peripheral broker, which only a Mac has: registered on a Mac only.
    if (process.platform === "darwin" && (settings ? computerUseEnabledFrom(settings) : true)) {
      computerUse = new ComputerUseService({ broker: peripheral, heartbeatMs: settings?.peripheral?.heartbeatMs });
      // D1-T2: `deferred: ["dispatch"]` — immediate in code (unchanged), deferred only for the
      // dispatch coordinator (matches the hot-toggle re-registration below, registerComputer).
      registerComputerTool(registry, { screenshotMaxDim: settings?.computerUse?.screenshotMaxDim, deferred: ["dispatch"] });
    }
    // Phase 5 routines T3 (design doc §4): the agent-facing management surface over the SAME
    // `routineStore` instance the scheduler (below, past this gate's close) fires against —
    // `routineStore` is hoisted above this gate for exactly this sharing (see its own doc comment).
    // Deferred like worktree/notebook/plan above — a specialized tool, not needed in every turn.
    // Phase 5f Task 3, consolidated into the single `lsp` tool by lsp-consolidation T2 (design doc
    // `2026-07-15-lsp-consolidation-design.md`): ONE LspManager for the whole daemon (mirrors the
    // ONE-MemoryStore/ONE-McpManager precedent above), reaped on shutdown below.
    // NOTE: unlike the SYNCHRONOUS mcp?.stopAll()/pluginSupervisor.stopAll() kills, LspClient's stop
    // is async — so shutdown uses lspManager.killAllNow() (synchronous SIGTERM backstop) BEFORE the
    // graceful `void stopAll()`; see the daemon.stop() body. `cwdOf`/`rootsOf`/`tmpDirOf`
    // are the SAME session-meta sources fs-read.ts's roots+tmpDir already read: `store.meta(sid).
    // cwd`, `sessionDirs.roots(sid)`, `sessionTmpDir(sid)`.
    //
    // Phase 5f Task 4: default ON, same boot-snapshot `cfg?.enabled === false` shape as
    // reviewer/titles above — an explicit `settings.lsp.enabled: false` is the only way to skip
    // this whole block, so when off the `lsp` tool is simply never registered (a query for it
    // becomes the registry's ordinary "unknown tool" error, no special-cased denial).
    // `idleShutdownMs` threads straight from settings into the SAME LspManager constructor call.
    const lspCfg = settings?.lsp;
    // hot-settings T5b: named (not inline-arrow) so a later lsp.enabled hot re-enable (the apply
    // deps' `registerLsp` below) re-registers the SAME session-meta sources this boot call uses —
    // one definition, two registration sites, never drifting.
    const cwdOf = (sid: string) => store.meta(sid).cwd ?? undefined;
    const rootsOf = (sid: string) => sessionDirs.roots(sid);
    const tmpDirOf = (sid: string) => sessionTmpDir(sid);
    // working-directories T4: engine.ts's `EngineConfig.outDirOf` — read fresh per tool call
    // alongside `tmpDir` (executeCall), independent of `sessionDirs`/`rootsOverride` (see that
    // field's own doc comment for why: mirrors `tmpDir`'s own rootsOverride-independence).
    const outDirOf = (sid: string) => ensureOutdir(mossHome, sid);
    // diff-tabs Task 6: engine.ts's `EngineConfig.persistDiff` — same mossHome-closure shape as
    // outDirOf just above, action- rather than value-shaped (see persistDiff's own doc comment).
    const persistDiff = (sid: string, diffId: string, header: Omit<DiffHeader, "truncated">, patch: string) =>
      writeDiff(mossHome, sid, diffId, header, patch);
    // Minor 5e (fix wave): `lspEnabledFrom` — the ONE reader, see this const's own doc comment.
    if (settings ? lspEnabledFrom(settings) : true) {
      lspManager = new LspManager({ idleShutdownMs: lspCfg?.idleShutdownMs });
    }
    // MEDIUM (fix wave, pre-merge review, finding 3): the same live `() => settings` closure this
    // file uses everywhere else — `doEnsureProject` reads it on every `ensureProject` call, never a
    // boot snapshot, so a `mcp.disable`/`mcp.enable` write is honoured on the very next `mcp.list
    // {cwd}` with no daemon restart.
    // WS-24: a STATUS PROBE for `mcp.list` (`agent/mcp/manager.ts`'s header) — it connects, lists and
    // closes each server, and registers nothing: every session's child connects its own copy, and no
    // session ever read the `mcp__…` rows this used to write into the shared registry.
    // WS-25: http/sse servers are probed too (lazily, on `mcp.list` — never here at boot), with the daemon's
    // ONE MCP OAuth store (`runtime-sdk/mcp-oauth-store.ts`: the instance the sign-in doors and the session
    // hooks share, so a probe and a session refreshing at once post one refresh).
    mcp = new McpManager({
      trust: trustStore,
      log: (m) => console.error(m),
      disabled: () => new Set(settings?.mcp?.disabled ?? []),
      // The sign-in sync's own view once it is up: the very object its router refreshes through (one single-flight).
      remote: { oauthStore: readerMcpStore },
    });
    // Daemon settings surface batch 3 (item 3): the BOOT probe covers STDIO servers only (WS-25: http/sse
    // ones are probed lazily on `mcp.list`, never here — boot awaits this and must not wait on the
    // network) and must not start anything the user has disabled
    // (`settings.mcp.disabled`) — `stdioMcpServersFor` is the one filter both facts go through
    // (settings.ts).
    await mcp.startAll(stdioMcpServersFor(sdkUserMcpServers(mossHome), settings?.mcp?.disabled));
    // WS-21 (L4 request 2): a plugin's MCP servers are claude-native content now (its `.mcp.json`, or a
    // claude manifest's own `mcpServers`), loaded by both runtimes themselves (spec §5.3) — the daemon no
    // longer starts one.

    // Tier-2 platform plugins (Phase 4b Task 3, spec §3): PluginSupervisor owns process lifecycle
    // (spawn/registration timeout/crash backoff/circuit breaker/PID-file orphan reclaim) for every
    // spawn-eligible plugin (pluginSpawnEligible — tier "platform" + entry present + enabled +
    // consented). `pluginSupervisor`/
    // `spawnablePlugins` are constructed above, OUTSIDE this gate (Phase 4d-cleanup Task 2 — the
    // orphan sweep runs regardless of agentProvider); only the actual spawn — `startAll()` — is
    // gated here, since a spawned plugin process needs `registry` (just below) to bridge its tools
    // into. startAll() is non-blocking (orphan reclaim/registration waits are timer-driven, never
    // awaited here). Task 4 wires the actual tool.register/plugin_tool_invoke bridge into `registry`
    // and the ipc handlers that call notifyRegistered/notifyDisconnected/resolveToolResult.
    // `onCircuitOpen` (wired at construction, above) is Task 4's other half of that wiring: when the
    // breaker trips, this plugin's process is done until a manual restart — its `plugin__<id>__*`
    // tools must stop being offered to the agent, so it unregisters them straight out of the SAME
    // registry `registerReadTools` etc. above populated (via the `sharedRegistry` mirror, since
    // `onCircuitOpen` was wired before `registry` existed).
    pluginSupervisor.startAll(spawnablePlugins);

    // hot-settings T2 review: ALWAYS constructed, never gated on the boot-time reviewer.enabled.
    // The BashReviewer constructor is inert (stores provider/model/timeoutMs refs only — no I/O,
    // spawns nothing; review() is what does work, and it's only ever reached through the engine's
    // `reviewerEnabled?.() !== false` gate). Building it unconditionally is what makes
    // reviewer.enabled hot in BOTH directions: were it left undefined at a disabled-boot, a later
    // false→true edit could never take effect (the getter gates whether review RUNS, but only if
    // there's a reviewer object to run) — a restart-required toggle, which the "no restart
    // anywhere" rule forbids. (`reviewer.model` WAS a boot snapshot when this was written; it has
    // been a live getter since the 2026-09-17 settings surface, and its effort since 2026-09-18 —
    // see `reviewerModel`/`reviewerEffort` above.)
    // Default ON: the titler is built unless settings.titles.enabled is explicitly false.
    // Plugin hooks runtime (Phase 4f Task 2): the engine-facing `cfg.hooks` facade. `hookRegistry`
    // is the SAME instance ipc/server.ts's plugin-lifecycle RPCs rebuild in place (passed through
    // startIpcServer's opts below), so a `plugin.enable`/`disable` hot-apply is visible to the
    // facade with no daemon restart. hot-settings T2: `hooksEnabledHot` COLLAPSES from a
    // mtime-cached settings.json re-read per call into a plain thunk over the live `settings`
    // holder above — no disk read at all; a later task's watcher reassigns `settings` in place
    // and this thunk re-reads that same reference on its NEXT call, exactly the getter shape
    // every other in-scope field in this file now uses. `settings` can still be null (a malformed
    // settings.json at boot, or a test injecting `agentProvider` directly) — `true` there is the
    // SAME fail-open default the pre-collapse disk-read-failure catch used.
    // Task 9 (CC project-folder-mechanics, final task): now resolves through the SAME
    // `projectSettings` instance the reviewer/toolSearch/lsp.autoDiagnostics getters use (mirrors
    // `lspAutoDiagnosticsHot` immediately below exactly). Unlike those getters, `cwd` is NOT threaded
    // in by an engine.ts call site — HookFacade.runFor (hook-registry.ts) only ever has a
    // `sessionId` in scope, so IT resolves the cwd (preferring the session-start `extra.cwd`, else
    // the `cwdForSession` dep wired below, which reads `store.meta(sid).cwd`) before calling this.
    // `effective(cwd ?? null)` degrades to `settings` verbatim for a null/untrusted/overlay-less
    // cwd, so this reads byte-identically to the pre-Task-9 zero-arg getter whenever no project
    // overlay applies or no cwd was resolvable. The null-settings fail-open default is unchanged.
    const hooksEnabledHot = (cwd?: string | null): boolean => {
      const s = projectSettings.effective(projectRootOf(cwd));
      return s ? hooksEnabledFrom(s) : true;
    };
    // lsp-consolidation T3: same live-getter shape as `hooksEnabledHot`/`memoryEnabledHot` above —
    // `settings` can still be null (malformed settings.json at boot, or a test that injects
    // `agentProvider` directly), `true` there is the same fail-open default those two use.
    // Task 8 (CC project-folder-mechanics): now resolves through the SAME `projectSettings`
    // instance the reviewer/toolSearch getters below use — `cwd` is engine.ts's executeCall cwd;
    // `effective(cwd ?? null)` degrades to `settings` verbatim for a null/untrusted/overlay-less
    // cwd, so this reads byte-identically to the pre-Task-8 getter whenever no project overlay
    // applies. The null-settings fail-open default is unchanged (`effective` itself returns
    // `base()`'s null straight through when `base()` is null).
    const lspAutoDiagnosticsHot = (cwd?: string): boolean => {
      const s = projectSettings.effective(projectRootOf(cwd));
      return s ? lspAutoDiagnosticsEnabledFrom(s) : true;
    };
    // Dispatch (Phase 7) Task 4: declared BEFORE `engine` is constructed (computerUse precedent —
    // see EngineConfig.dispatch's own doc comment, engine.ts) so the `dispatch: () =>
    // dispatchChildren` getter below closes over this SAME binding; assigned right after
    // `new AgentEngine(...)` returns, since DispatchChildren.spawnChild needs `engine.runTurn`/
    // `engine.isRunning`, which don't exist until the engine itself does.
    // SP-approvals Task 5: constructed here (a statement, not an inline object-literal value) and
    // assigned to the OUTER `permissionRules` binding declared above the `if (agentProvider)` gate
    // — startIpcServer's opts (below, built AFTER this gate closes) need this EXACT instance so
    // `approval.respond`'s optionId-driven append() shares one mtime cache with the engine's own
    // decision() reads, never two independently-stale PermissionRules. See the field below (still
    // referenced by its old inline comment, now a shorthand) for what this class actually does.
    // Task 7: `globalAllow` now takes the `projectRoot` PermissionRules' own decision()/rulesFor()/
    // editPathRules() already have in scope, and resolves it through the SAME `projectSettings`
    // instance above — a trusted project's OWN `.moss/settings.json` `permissions.allow` UNIONS
    // into this project's effective rules (mergeSettings, Task 5) on top of the global settings.json
    // value; `effective(null)` degrades to `settings` verbatim, so a null projectRoot (or an
    // untrusted/overlay-less one) reads byte-identically to the pre-Task-7 global-only getter.
    permissionRules = new PermissionRules({
      // WS-21: the "everywhere" rules moved to `sdk/settings.json` in claude's grammar; the gate reads
      // them back in its own (`mossGateRulesFromSdk`, never wider), plus a trusted project's overlay.
      // The `["Computer"]` default still applies only when NEITHER tier states `allow` at all.
      globalAllow: (projectRoot) => {
        const user = sdkAllowRules(mossHome);
        const overlay = projectSettings.effective(projectRoot)?.permissions?.allow;
        if (user === undefined && overlay === undefined) return ["Computer"];
        return [...new Set([...mossGateRulesFromSdk(user ?? []), ...(overlay ?? [])])];
      },
      mossHome,
    });
    // P8b Task 5, deliberately: `runtimeSdk` is NOT on this config. The engine never consumes the
    // MOSS handle — P8b-13 decides the leg at `session.create` (`ipc/server.ts`, which has it) and
    // Task 16's driver owns every session that runs on it — and this whole class is deleted in
    // Task 17, so a field here would be churn on a dying config. See the report's F7.
    // Dispatch (Phase 7) Task 4: constructed AFTER `engine` exists — its `runTurn`/`isRunning`
    // deps close over `engine!` (non-null: this whole block only runs once `engine` is assigned
    // just above, mirroring `registerAgentQueryTools`' own `engine?.transcriptPathFor` lazy-closure
    // precedent a few dozen lines up). Reassigns the SAME `dispatchChildren` binding the
    // `dispatch: () => dispatchChildren` getter above already closes over — no engine
    // reconstruction needed, same shape as `computerUse`'s own post-construction assignment.
    // Task 5 adds `interrupt` (engine.interrupt, the SAME mechanism task_stop already uses for bg
    // agents) — stopChild's dep — and, once constructed, `start()`: rebuilds the child set from
    // the store (daemon-restart recovery) and subscribes to the hub's observer fan-out.

    // Dreaming (Phase 7b): background memory synthesis for the dispatch session. Hardcoded
    // model/cadence per spec; memory.enabled (hot) is the only switch. Constructed here, AFTER
    // `engine` is assigned above, since `activeTurnCount` closes over it (an idle read at tick
    // time, not a boot-time snapshot — `engine` is already its final value by this point in the
    // gate, same as `dispatchChildren`'s own runTurn/isRunning/interrupt closures just above).
    dreamer = new Dreamer({
      ...(agentProvider ? { provider: agentProvider } : {}),
      // 2026-09-19: the ONE resolution per cycle — see `DreamerDeps.resolve`.
      resolve: () => internalRouter!.resolve("pins.dream", settings),
      refreshCredentials: () => internalRouter!.view.refreshSoon(),
      store,
      dir: () => assistantMemoryDirFor({ mossHome }),
      enabled: memoryEnabledHot,
      // P8b Task 17: a MOSS-leg turn in flight is activity too (the drivers' host-side count).
      activeTurnCount: () => signals.activeTurnCount(),
      // WS-20: hot settings read — `pinsFor(deps.settings()).dream` is what actually decides the
      // model now, never a boot snapshot (see Dreamer's own DreamerDeps.settings doc comment).
      settings: () => settings,
      // 2026-09-18: quiet per-role failure notes — the ONE registry instance every consumer shares
      // (constructed unconditionally near `mossHome` above).
      roleHealth,
      // session-activity-hygiene T7 (spec §3): the cleaner rides THIS scheduler slot. Constructed
      // here (not at the top of the file) for the same reason the Dreamer is: it needs a provider,
      // and the signals it derives activity from (`engine`, `hub`) are only final by this point.
      //
      // SIGNAL ASSEMBLY, deliberately LOCAL rather than shared with `startIpcServer`'s
      // `deriveActivity`: two of that closure's five signals (`activeSince`, `autoBackground`) come
      // from the activity ENFORCEMENT, which lives inside the IPC server's scope and is not
      // reachable here — so a "shared" helper would still take them as parameters and dedupe
      // nothing. Their absence costs the cleaner's rail nothing: both can only push a session from
      // idle TOWARDS background, i.e. towards being railed, and in each case another input already
      // rails it (see `SessionCleaner.railFor`'s own note). The three signals that DO matter —
      // attachments, running turns, background work — are read from the SAME hub and the SAME
      // engine `session.list` reads, so the two can never disagree about a live session.
      cleaner: new SessionCleaner({
        ...(agentProvider ? { provider: agentProvider } : {}),
        resolve: () => internalRouter!.resolve("pins.cleaner", settings),
        refreshCredentials: () => internalRouter!.view.refreshSoon(),
        store,
        attachedCount: (sid) => hub.attachedCount(sid),
        turnRunning: (sid) => signals.isRunning(sid),
        bgWork: (sid) => signals.hasBackgroundWork(sid),
        home: mossHome,
        enabled: cleanerEnabledHot,
        // WS-20: hot settings read — `pinsFor(deps.settings()).cleaner` is what actually decides
        // the model now, never a boot snapshot (see SessionCleaner's own CleanerDeps.settings doc
        // comment, which defaults to the SAME value as Dreamer's own `pinsFor(...).dream`).
        settings: () => settings,
        // P8a Task 12: the second sanctioned deletion path takes runtime state with it too, exactly
        // as the reaper's does (WS-16 §16) — and, since Task 16, the session's MOSS child.
        onDelete: onSessionDeleted,
        roleHealth,
      }),
    });
    dreamer.start();

    // hot-settings T5b (final task of the hot-settings track): compose T2's live getters (already
    // reading `settings` above), T3's SettingsWatcher, and T4's makeApply diff-applier into one
    // running watcher — the payoff that makes flipping computerUse.enabled/lsp.enabled/any other
    // value knob in settings.json take effect in THIS running daemon, no restart. Built here (after
    // `engine`, so `registry`/`computerUse`/`lspManager` above are all in their post-boot-
    // registration state) and only when `agentProvider` — a no-provider daemon has no registry/
    // engine to hot-apply against (same "agent disabled" boundary the rest of this gate follows).
    const apply = makeApply({
      // THE atomic swap — a single synchronous assignment, first thing every apply does (T4).
      setLiveSettings: (s) => { settings = liveSettingsView(s); advanceAuthorityRevision(mossHome); },
      registry,
      buildComputerService: (s) => new ComputerUseService({ broker: peripheral, heartbeatMs: s?.peripheral?.heartbeatMs }),
      registerComputer: (svc, s) => {
        computerUse = svc; // reassigns the SAME holder the `computerUse: () => computerUse` getter above reads
        // D1-T2: same `deferred: ["dispatch"]` as the boot-time registration above — a hot toggle
        // must not re-register computer with weaker (or different) deferral than boot gave it.
        if (process.platform === "darwin") registerComputerTool(registry, { screenshotMaxDim: s?.computerUse?.screenshotMaxDim, deferred: ["dispatch"] });
      },
      teardownComputer: () => {
        // T4's drain (computerInFlight gate below) already waited out any in-flight `computer`
        // call before this runs — never yanks a live capability call.
        registry.unregister("computer");
        computerUse?.releaseAll();
        computerUse = undefined;
      },
      computerInFlight: () => computerUse?.inFlight() ?? false,
      buildLspManager: (s) => new LspManager({ idleShutdownMs: s?.lsp?.idleShutdownMs }),
      registerLsp: (mgr) => {
        // Fix wave (review F7): the `lsp` CAPABILITY server reads this holder per call, so
        // reassigning it IS the hot re-enable — the next `lsp` call on any session finds the new
        // manager. (Task 17 had retired the registry-door tool on the false premise that MOSS's
        // own LSP serves the child; the 0.0.4 child advertises none.)
        lspManager = mgr;
      },
      teardownLsp: async () => {
        registry.unregister("lsp");
        const m = lspManager;
        lspManager = null;
        await m?.stopAll();
      },
      // File-based memory hot-toggle (T3, design doc follow-up / task-23): the SAME boot-time call
      // above (`migrateMemoryStore({ mossHome, trust: trustStore, directory, relocatedKey })`),
      // re-run whenever `memory.enabled` flips false→true on THIS running daemon — closes T2's
      // "boot-time only" gap. `settings` here is read at the moment this closure actually RUNS
      // (fire-and-forget, deferred a tick past `apply()`'s synchronous `setLiveSettings` swap), so
      // it already reflects `next`'s own `memory.directory` override, exactly like the boot-time
      // call reflects the settings loaded at THAT time. Failures are logged by settings-apply.ts's
      // own `.catch` (this closure just re-throws/returns whatever `migrateMemoryStore` does);
      // never touches/deletes the old store either way (memory-migrate.ts's own contract).
      // WS-21: inert here — the live holder no longer carries `memory.enabled` (`withoutMovedKeys`), so
      // `makeApply` never sees a flip. The live trigger is the `sdk/settings.json` watcher below, on
      // claude's `autoMemoryEnabled`.
      migrateMemory: () => { migrateMemoryStore({ mossHome, trust: trustStore, directory: memoryDirectoryHot(), relocatedKey: (k) => runtime?.relocatedMemoryKey(k) }); },
      // P8a Task 12: `runtimes.migrations.memoryKeys` flipped on a RUNNING daemon must migrate
      // without a restart (the project's standing no-restart-for-settings rule). The wiring's own
      // `schema_meta` marker is what keeps it a ONE-TIME relocation, so this is handed the new
      // settings unconditionally rather than diffed here.
      applyRuntimeMigrations: (next) => runtime?.applySettings(next),
      // P8b Task 5: the handle, so `settings-apply`'s `runtimeSdk?.messaging?.releaseHeld` hop is
      // WIRED rather than waiting on a later task to remember it. `messaging` is Task 12's member
      // and is undefined until then, so the call is a typed no-op today — but a retention widening
      // on a running daemon reaches it the moment that task fills it in.
      runtimeSdk,
      log: (msg) => console.error(`settings-apply: ${msg}`),
    });
    settingsWatcher = new SettingsWatcher({
      path: dirs.settingsPath,
      onChangeObserved: () => advanceAuthorityRevision(mossHome),
      load: loadSettings,
      // After each settled change the settings sync looks at its keys (lead L12): a value it wrote itself comes back as no
      // new version.
      apply: async (prev, next) => {
        await apply(prev, next);
        for (const fn of [...settingsChangeListeners]) fn();
      },
      ...(opts.settingsWatch ? { watch: opts.settingsWatch } : {}),
      log: (msg) => console.error(`settings-watcher: ${msg}`),
    });
    settingsWatcher.start(settings);
  }

  // WS-21: `sdk/settings.json` and `sdk/.moss.json` — debounced, single-flight, keep-last-good, like
  // `settings.json` above. Built unconditionally: a no-provider daemon still serves the `sdk/`-backed
  // RPCs, and the reaction below needs no engine. `load` drops the cached parse first (so an in-place
  // same-size edit within one mtime tick is still seen) and THROWS on an unparseable file, which the
  // watcher turns into "keep the last good version" — the live readers already do the same on their own.
  const loadSdkFileStrict = (path: string): Record<string, unknown> => {
    forgetSdkFile(path);
    const read = path === sdkSettingsPath(mossHome) ? readSdkSettingsDetailed(mossHome) : readSdkGlobalConfigDetailed(mossHome);
    if (read.state === "invalid") throw new Error(`${path} is not a readable JSON object (${read.reason})`);
    return read.state === "ok" ? read.value : {};
  };
  const sdkSettingsWatcher = new SettingsWatcher<Record<string, unknown>>({
    path: sdkSettingsPath(mossHome),
    onChangeObserved: () => advanceAuthorityRevision(mossHome),
    load: loadSdkFileStrict,
    // The memory importer's hot trigger moved with `memory.enabled`: it re-runs on exactly an
    // `autoMemoryEnabled` false→true flip (claude's default is ON, so only an explicit `false` is off).
    apply: (prev, next) => {
      // …and the memory-key migration's decline moved with `memory.directory`: clearing (or setting)
      // `autoMemoryDirectory` on a RUNNING daemon re-enters it with no restart, exactly as a
      // `settings.json` change does (`runtime.applySettings` re-reads the override live).
      if (prev?.autoMemoryDirectory !== next.autoMemoryDirectory && settings) runtime?.applySettings(settings);
      const was = prev?.autoMemoryEnabled !== false;
      const is = next.autoMemoryEnabled !== false;
      if (!was && is) {
        try {
          migrateMemoryStore({ mossHome, trust: trustStore, directory: memoryDirectoryHot(), relocatedKey: (k) => runtime?.relocatedMemoryKey(k) });
        } catch (err) {
          console.error(`memory migration on hot-toggle failed (best-effort, will retry next boot): ${(err as Error).message}`);
        }
      }
    },
    watch: watchViaParentDir,
    log: (msg) => console.error(`settings-watcher (sdk/settings.json): ${msg}`),
  });
  const sdkGlobalConfigWatcher = new SettingsWatcher<Record<string, unknown>>({
    path: sdkGlobalConfigPath(mossHome),
    onChangeObserved: () => advanceAuthorityRevision(mossHome),
    load: loadSdkFileStrict,
    apply: () => {},
    watch: watchViaParentDir,
    log: (msg) => console.error(`settings-watcher (sdk/.moss.json): ${msg}`),
  });
  const sdkWatcherStarts: Array<[SettingsWatcher<Record<string, unknown>>, () => Record<string, unknown>]> = [
    [sdkSettingsWatcher, () => liveSdkSettings(mossHome)],
    [sdkGlobalConfigWatcher, () => liveSdkGlobalConfig(mossHome)],
  ];
  for (const [w, current] of sdkWatcherStarts) {
    try {
      w.start(current()); // diff the first change against what the daemon booted with
      sdkWatchers.push(w);
    } catch (err) {
      // A missing `sdk/` (it is created by the bootstrap, so this is a torn home) degrades to the live
      // readers alone — every read still goes to the file; only the debounced reaction is lost.
      console.error(`settings-watcher: could not watch ${sdkHomeFor(mossHome)} (${(err as Error).message}) — sdk/ files are still read live`);
    }
  }

  // Scheduled routines (Phase 5 T2, design doc §2; `routineStore` itself hoisted above the
  // `if (agentProvider)` gate in T3 — see its own doc comment). Built unconditionally (same
  // precedent as peripheral/hardware below) — a no-provider daemon still owns the store/audit so
  // `routines.*` RPCs (T3) work and existing routines aren't silently dropped; `engine` being null
  // just makes every fire fail cleanly via runHeadless's own "agent disabled" short-circuit (below
  // `engine` is ALREADY its final value — this sits after the `if (agentProvider)` block closes,
  // never reassigned again — so no thunk/live-read indirection is needed for `engine` itself here.
  // `routines.maxConcurrent` below is ALREADY a getter over the live `settings` holder (hot-settings
  // T2 leaves it exactly as it already was — same shape `subagents.maxConcurrent`/`worktrees.baseRef`
  // above were just converted TO).
  const routinesAudit = new RoutineAuditLog(join(mossHome, "routines-audit.jsonl"));
  // P8b Task 17: a routine fires as a NEW code session through the driver table (fix wave F9: the
  // runner's engine branch is gone with the engine).
  const routineRunner = makeDaemonRoutineRunner({ store, hub, moss: mossDrivers });
  let coworkService: CoworkWorkspaceService | undefined;
  const routineScheduler = makeRoutineScheduler({
    store: routineStore,
    hostTick: () => coworkService?.schedules.tick(),
    runner: routineRunner,
    audit: (line) => routinesAudit.append(line),
    maxConcurrent: () => settings?.routines?.maxConcurrent,
  });
  routineScheduler.start();

  // Peripheral lease v1 (Phase 2f): `providerLink`/`peripheral` are constructed ABOVE the
  // `if (agentProvider)` gate (phase 5 CU hoist — see that block); reused here.

  // Hardware helper (Phase 4c Task 2, spec §5).  // Hardware helper (Phase 4c Task 2, spec §5). Built unconditionally, same precedent as
  // `peripheral` above — hardware access has nothing to do with whether an LLM provider is
  // configured. Shares the SAME `providerLink`/`audit` instances as `peripheral`: the app's one
  // provider connection doubles as the hardware provider, and `hardware.respond` (ipc/server.ts)
  // reuses `peripheral.isProvider()` to gate on that SAME connection identity rather than tracking
  // its own.
  const hardware = new HardwareBroker({ audit, pushToProvider: (event) => providerLink.push(event) });

  // WS-20 (review round 1, MAJOR): both `daemon.status.provider.id` and `sync.config.provider`
  // (the `liveProvider` closure below) must report the CATALOG providerId
  // (`splitTag(settings.provider.model).providerId`) — never `Provider.id`, the internal adapter
  // literal (`"codex-oauth"` / `"openai-compatible"`), which is a different vocabulary entirely
  // (it happens to equal the catalog id for codex-oauth and never does for the BYO/openai-compatible
  // arm). One shared derivation for both sites so they can never answer two different identities
  // for the same settings.
  const providerIdFromSettingsTag = (s: Settings | null | undefined): string | undefined => {
    const model = s?.provider?.model;
    if (model === undefined) return undefined;
    try { return splitTag(model).providerId; } catch { return undefined; }
  };
  // WS-20: `model` is the TAG (`settings.provider.model`, already provider-qualified) — never
  // `agentProvider.model`, which is the BARE modelId half split at the internal-Provider boundary
  // (providers/manager.ts).
  // 2026-09-19: gated on `internalRouter` (non-null whenever this daemon runs its own subsystem at
  // all) and NOT on the retired `agentProvider` handle — that handle was null for any home whose
  // `settings.provider.model` named a non-codex/openai provider, so `daemon.status` and `sync.config`
  // served a DeepSeek- or Claude-default home no default model at all. The DELIBERATE provider-less
  // boot (`agentProvider: null`, `runtime-state/probe.ts`) still reports `null` here, which is the
  // distinction the field was actually carrying.
  const providerInfo = internalRouter && settings?.provider?.model
    ? { id: providerIdFromSettingsTag(settings) ?? "none", model: settings.provider?.model ?? "" }
    : null;

  // Chat Slice D task 3 (`sync.config`): the phone's "default model" bootstrap value, re-resolved
  // HOT at every call — mirrors engine.ts's own boot idiom EXACTLY
  // (`this.cfg.provider.live?.() ?? {model: this.cfg.provider.model}`) rather than reusing
  // `providerInfo` above, which is a boot-time snapshot. `undefined` on a no-agentProvider daemon —
  // `ipc/server.ts` degrades that to `""`.
  //
  // provider-correctness T3 adds the EFFORT beside it, off the same `LiveModelSelection`
  // (`{model, reasoningEffort?}`). `reasoningEffort` is genuinely optional in settings, and an
  // unset one reports `""`: unset is NOT `"none"` (unset omits the `reasoning` block entirely), and
  // `SyncConfigResult.defaultEffort` documents why the phone must not collapse the two.
  //
  // T3 review m3 — TWO calls, not one selection, and the honest reading of that: `syncConfig` calls
  // `liveModel()` and `liveEffort()` separately, so a settings.json write landing exactly between
  // them could pair a new model with the old effort. Real, and immaterial: both hit the same
  // mtime-cached resolver microseconds apart, neither can throw, and the worst outcome is one
  // `sync.config` reply carrying a one-edit-stale effort that the phone's very next connect
  // corrects. Collapsing them into a single call would need `syncConfig` to take a selection object
  // instead of two independent getters — a wider seam for a race nobody can observe. Not done
  // deliberately; do not "fix" it by caching the selection across calls, which would break the hot
  // read that is the actual contract here.
  const liveSelection = internalRouter && settings
    ? () => {
        const s = settings!;
        // No default model yet: an empty one, which every reader of `liveModel` takes as none.
        if (s.provider === undefined) return { model: "", providerId: "" };
        const effort = s.provider.reasoningEffort;
        return { model: splitTag(s.provider.model).modelId, providerId: splitTag(s.provider.model).providerId, ...(effort === undefined ? {} : { reasoningEffort: effort }) };
      }
    : undefined;
  // Whole-branch review C1, corrected under WS-20 review round 1 (MAJOR): WHICH provider
  // `sync.config`'s own `provider` field reports. Read off `providerIdFromSettingsTag(settings)`
  // (the CATALOG providerId, `splitTag(settings.provider.model).providerId`) — HOT, same live
  // `settings` holder `liveModel`/`liveSelection` read — never `agentProvider.provider.id` (the
  // INTERNAL adapter literal, `"codex-oauth"` or `"openai-compatible"`): that is a DIFFERENT
  // vocabulary that only happens to equal the catalog id for the codex-oauth arm, and reporting it
  // here made a BYO/openai-compatible Mac's `sync.config.provider` say `"openai-compatible"`,
  // which no client can compare against a catalog provider id or a tag's own prefix. `undefined`
  // on a no-provider daemon (or an unset `settings.provider.model`) — ipc/sync.ts degrades that to
  // `"none"`, never to `""`.
  const liveProvider = internalRouter ? () => providerIdFromSettingsTag(settings) ?? "none" : undefined;
  // Fix wave (pre-merge review, finding 4): DELIBERATELY different from `liveProvider` just above —
  // that field is a pure settings read, boot-bound to the CATALOGUE `sync.config` shows on purpose;
  // this one is the actually-BOUND backend, the same `agentProvider?.live?.().providerId ??
  // ownProviderFor(settings)` comparison `internalModelFor` and the `titles.model`/`reviewer.model`
  // gates below already use. `settings.modelRoles`/`settings.setModelRole` (ipc/server.ts) are the
  // only consumers.
  // 2026-09-19: the internal-jobs roles no longer have a single "bound" provider — `permitted` and the
  // per-role `model` come from `internalRouter.view`'s snapshot (threaded separately). This stays only
  // as the pre-router fallback every `modelRoleInfo` caller without a snapshot still reads.
  const boundProviderId = () => ownProviderFor(settings) ?? "";
  // WS-20: `liveModel()` is a TAG — composed from the hot `liveSelection().providerId` (the CATALOG
  // providerId, boot-bound like everything else about provider identity, but read off
  // `LiveModelSelection` itself rather than `Provider.id` above, which is NOT always a real catalog
  // id — see the comment on `liveProvider` just above) plus the hot `liveSelection().model` (the
  // bare modelId half, re-read every call). This is the ONE place the daemon recomposes a tag from
  // the internal-Provider abstraction's own bare-id world, mirroring the runtime-sdk spawn
  // boundary's own split in the other direction. Falls back to `liveProvider()` only when the
  // injected `live()` resolver predates `providerId` (a test double that hasn't been updated) —
  // every real boot path (`createProvider`'s own `liveModel`) always supplies it.
  // The setup guide's engine half (2026-11-20, `setup-state.ts`): the providers the person added, the default model
  // computed from them, and whether they skipped the guide. `liveModel` below is ITS default: the named model while its
  // provider is one the person has, else the one provider's recommended model, else none ("") — never the old fixed
  // default, and never a provider the person doesn't have.
  const writeSettings = (change: (s: Settings) => Settings): void => {
    const next = change(loadSettings(dirs.settingsPath));
    saveSettings(dirs.settingsPath, next);
    settings = liveSettingsView(next);
    advanceAuthorityRevision(mossHome);
  };
  // A local server the person has is one that answers (2026-11-24, `local-servers.ts`): asked on demand only (setup
  // state, the model list, the provider page), at the endpoint its plugin declares or the person set.
  const localServerProbe = new LocalServers({
    endpoints: () => localServerEndpoints(activeCatalog(), installedModelPlugins()?.snapshot?.set.byProvider ?? [], (provider) => providerBaseUrlFor(settings, provider)),
  });
  setLocalServers(localServerProbe);
  // The faster modes an account's plan decides (the Codex tiers): its own model list, read through the provider's adapter
  // with the stored sign-in, on demand only (`account-tiers.ts`).
  const accountTierLists = new AccountTierLists({
    providers: () => accountListedProviders(activeCatalog()),
    list: async (provider, signal) => {
      const account = internalCredentialAccountFor(provider);
      const adapter = internalAdapterFor(provider);
      if (account === undefined || adapter === undefined || (await credentialPresenceFrom(secrets)).byProvider[provider] === undefined) return undefined;
      const override = providerBaseUrlFor(settings, provider);
      const baseUrl = override ?? catalogApiEndpointFor(provider);
      return adapter.listModels({
        connection: { providerId: provider, ...(baseUrl === undefined ? {} : { baseUrl }), ...(override !== undefined ? { local: true } : {}) },
        credentials: credentialStoreOverSecretStore(secrets),
        authRef: { kind: "keychain", account },
        stallTimeoutMs: 10_000,
        log: () => {},
        signal,
        limits: { maxBytes: 2 * 1024 * 1024, maxItems: 1_000, timeoutMs: 10_000 },
      });
    },
  });
  installAccountTiers(accountTierLists);
  // The model MOSS runs itself (`local-model/service.ts`): nothing starts until a turn needs it. While it is loaded, whoever follows the session is told.
  setLoadingHeard((is, on) => daemonParts?.bots?.host.modelLoads(is, on));
  let localModelMoved: (() => void) | undefined;
  const localModels = new LocalModelService({
    home: mossHome,
    ...(opts.localModelDir === undefined ? {} : { dir: opts.localModelDir }),
    enabled: () => localModelEnabledFrom(settings),
    choice: () => localModelFilesFrom(settings),
    // What the person waits for: a turn. An agent that works on for hours, or a card that waits for them, holds nothing up.
    busy: () => updateGate.verdict().busy.some((b) => /^(bot-)?turns:/.test(b)),
    changed: () => { setup.settle(); localModelMoved?.(); },
    ...opts.localModelFiles,
    ...(opts.localModelIdleMs === undefined ? {} : { engine: { idleMs: opts.localModelIdleMs } }),
    log: (line) => console.error(`[local-model] ${line}`),
  });
  const setup = new SetupService({
    seed: presentProviders,
    // Complete only once the plugins' sign-ins can be read (the registry open, the model plugins started), that read
    // worked, and no slot's probe failed: only a complete read may change the default on disk (setup-state.ts).
    readPresent: () => readProviders({ presence: () => credentialPresenceFrom(secrets), auth: () => pluginAuth, local: () => localServerProbe.answers() }),
    askLocal: (o) => localServerProbe.refresh(o),
    isLocalServer: (provider) => isLocalModel(provider) || isLocalServerProvider(activeCatalog(), provider),
    storedModel: () => settings?.provider?.model,
    storedEffort: () => settings?.provider?.reasoningEffort,
    // A local server's: the first model it lists (its listing says nothing of tool use).
    recommend: (provider) => recommended(activeCatalog(), provider) ?? localRecommendation(provider, localServerProbe.answers()),
    effortFor: (model) => defaultEffortFor(activeCatalog(), model),
    // The model and the effort written together: a new default never keeps the old one's effort.
    writeModel: (model, effort) => writeSettings((s) => ({ ...s, provider: { model: model as ModelTag, ...(effort !== undefined ? { reasoningEffort: effort as NonNullable<Settings["provider"]>["reasoningEffort"] } : {}) } })),
    clearModel: () => writeSettings((s) => clearProviderModel(s)),
    localModel,
    localNotHere: localModelWhere,
    movedDefault: () => ({ looked: defaultMovedFrom(settings), ...((to) => (to === undefined ? {} : { to }))(movedDefault(activeCatalog(), settings?.provider?.model, settings?.provider?.reasoningEffort)) }),
    writeLooked: () => writeSettings((s) => ({ ...s, setup: { ...s.setup, defaultMoved: true } })),
    dismissed: () => setupDismissedFrom(settings),
    writeDismissed: (dismissed) => writeSettings((s) => ({ ...s, setup: { ...s.setup, dismissed } })),
    // A local server's model: offered unless its server was asked and found silent (never refused on an expired answer).
    offered: (model) => {
      const local = localModelOffer(activeCatalog(), model);
      if (local !== undefined) return local === "offered" ? true : local === "absent" ? false : "not-running";
      return catalogModelListings(activeCatalog(), new Set()).some((m) => m.id === model);
    },
    emit: (state) => void mossServer?.coreEvent({ type: "setup_changed", setup: state }),
    log: (line) => console.error(line),
  });
  // The switch followed, live: the door opened or everything stopped, and the clients told when that changes what they show.
  const followLocalModel = async (): Promise<void> => { await localModels.apply(); setup.settle(); localModelMoved?.(); };
  // A turn refused for want of a model names the weak-only case on its own (default-model.ts).
  setNoDefaultModelContext(() => {
    const out = setup.signedOut(), notHere = out === undefined || isLocalModel(out) ? localModelNotHere() : undefined;
    return { catalog: activeCatalog(), present: setup.present(), ...(notHere === undefined ? {} : { localNotHere: notHere }) };
  });
  const liveModel = liveSelection && liveProvider
    ? () => (setup.defaultModel() ?? "") as ModelTag
    : undefined;
  /** Where a model's provider is reached: the person's own address for it, else the catalog's. */
  const endpointOfModel = (model: string): string | undefined => {
    const p = providerOfTag(model);
    return p === undefined ? undefined : providerBaseUrlFor(settings, p) ?? catalogApiEndpointRawFor(p);
  };
  // No internet: one owner of what waits, what was answered and the one card (`local-model/offline.ts`). The bots' side and the broker come with the parts.
  let offlineParts: { side(): BotSide | undefined; broker?: MossApprovalBroker } | undefined;
  const offline = new Offline({
    home: mossHome,
    setting: () => whenOfflineFrom(settings),
    routines: () => internetForRoutines.local(),
    heWaits: (session) => offlineParts?.side()?.host.userWaits(session) === true,
    canAnswer: () => localModel() !== undefined,
    ask: (session, answered) => offlineParts?.broker?.raiseHeld(noInternetCard(session, offlineParts.side()?.host.get(session)?.bot, localModel()?.name), (d) => answered(d.by === "card" ? d.allowed : undefined)),
    withdraw: (cardId) => { offlineParts?.broker?.withdrawHeld({ cardId }); },
    resume: () => offlineParts?.side()?.host.resume(),
    stillWaits: (session) => { const host = offlineParts?.side()?.host; return host === undefined || (host.get(session) !== undefined && (host.waiting(session) > 0 || host.turnOrigin(session) !== undefined)); },
    log: (line) => console.error(`[local-model] ${line}`),
  });
  void offline.start(endpointOfModel(setup.defaultModel() ?? ""));
  // The default model refused for want of data retention: one card offers the one that works without (`model-retention.ts`).
  const retention = new RetentionOffer({
    catalog: activeCatalog,
    ask: (session, from, to, answered, onGoogle) => offlineParts?.broker?.raiseHeld(retentionCard(session, offlineParts.side()?.host.get(session)?.bot, from, to, onGoogle), (d) => answered(d.by === "card" ? d.allowed : undefined)),
    withdraw: (cardId) => { offlineParts?.broker?.withdrawHeld({ cardId }); },
    use: (model) => setup.setDefault(model),
    resume: () => offlineParts?.side()?.host.resume(),
    stillWaits: (session) => { const host = offlineParts?.side()?.host; return host === undefined || (host.get(session) !== undefined && (host.waiting(session) > 0 || host.turnOrigin(session) !== undefined)); },
    log: (line) => console.error(`[setup] ${line}`),
  });
  // The free allowance of a provider reached with the person's MOSS account is used up: what is asked of it waits until it is new.
  const allowance = new AllowanceWait({
    name: (provider) => activeCatalog().providers.find((p) => p.id === provider)?.displayName ?? provider,
    local: () => localModel() !== undefined,
    resume: () => offlineParts?.side()?.host.resume(),
    stillWaits: (session) => { const host = offlineParts?.side()?.host; return host === undefined || (host.get(session) !== undefined && (host.waiting(session) > 0 || host.turnOrigin(session) !== undefined)); },
    history: (session) => offlineParts?.side()?.host.history(session) ?? [],
    tell: (w) => botWarnings.say(w),
  });
  const routineEndpoint = (bot: string): string | undefined => endpointOfModel(offlineParts?.side()?.bots.effective(bot).model ?? "");
  const internetForRoutines: NonNullable<BotSideOptions["offline"]>["routines"] = {
    local: () => localModel() !== undefined && routinesOfflineFrom(settings) === "local",
    none: (bot) => offline.none(routineEndpoint(bot)),
  };
  // What a bot, a session or MOSS's agent with no model of its own runs on: the default model, else the one MOSS runs
  // itself. Computed at each read, never written: once a provider is added, its model is the default again by itself. A
  // default whose provider is signed out stays the person's to put right: no other model answers for it unseen.
  const turnModel = (): string => liveModel?.() || (setup.signedOut() === undefined ? localModel()?.model ?? "" : "");
  const liveEffort = liveSelection ? () => liveSelection().reasoningEffort ?? "" : undefined;

  // N2 S7: the native worker host's wiring. INERT: building it builds no host, process, socket, timer or file (the host appears on the
  // first start a caller asks for, from an injected environment that production never has). The Cowork service gets it as its
  // `native` port only when a caller injected an environment, so the production service refuses exactly as before.
  // The production environment comes ONLY through the activation seam (cowork/native-activation.ts), which answers undefined until the owner flips it.
  const nativeEnvironment = opts.coworkNative?.environment ?? (runtime ? coworkNativeProductionEnvironment(() => ({ home: mossHome, db: runtime.db, records: coworkRecords!, env: process.env })) : undefined);
  const coworkNative: CoworkNativeWiring | undefined = runtime
    ? createCoworkNativeWiring({ db: runtime.db, records: coworkRecords!, home: mossHome, secrets, ...opts.coworkNative, ...(nativeEnvironment ? { environment: nativeEnvironment } : {}) }) : undefined;
  const coworkNativePort = nativeEnvironment ? coworkNative : undefined;
  const baseCoworkHost = runtime ? (opts.coworkHost ?? createMacCoworkHost(mossHome, undefined, runtime.db, coworkNativePort)) : undefined;
  const withNative = baseCoworkHost && coworkNativePort && !baseCoworkHost.native ? { ...baseCoworkHost, native: coworkNativePort } : baseCoworkHost;
  // The provisioning port exists only where an environment was injected (production has none: the activation seam answers undefined), and only when the host has not got one.
  const coworkProvisioning = withNative && coworkNativePort && !withNative.provisioning ? coworkNativePort.provisioningPort() : undefined;
  const coworkHostPorts = coworkProvisioning ? { ...withNative!, provisioning: coworkProvisioning } : withNative;
  coworkService = runtime ? new CoworkWorkspaceService(coworkRecords!, coworkHostPorts!, opts.coworkScheduleNow, mossHome, { broker: approvalBroker, emit: (sessionId, event) => { hub.append(sessionId, event); } }) : undefined;
  // Boot steps are best effort: a throw here (a locked or damaged Cowork table) must neither abort startup nor, later, kill the process.
  // The host that supplies the provisioning port drives the creations still pending (a crash between COMMIT and `provision`) once at boot. It never rejects.
  if (coworkProvisioning) void coworkService?.resumeProvisioning();
  try { coworkService?.schedules.recover(); } catch (error) { console.error(`cowork: schedule recovery failed at boot (${describeCoworkBootError(error)}); continuing`); }
  try { coworkService?.schedules.tick(); } catch (error) { console.error(`cowork: schedule tick failed at boot (${describeCoworkBootError(error)}); continuing`); }
  // Boot-time reconcile (D1): record-and-refuse. Without an environment this only reads the records; with one it runs the host's own
  // recovery, which releases nothing on weaker evidence than an orderly receipt, a changed host boot or an owner recover.
  if (coworkNative) {
    try {
      const boot = await coworkNative.reconcileAtBoot();
      const held = boot.reports.filter(report => report.ownerRetained).length;
      if (held > 0) console.error(`cowork: ${held} native workspace(s) keep their disk owner after boot (${boot.source}); nothing was released without proof`);
    } catch (error) { console.error(`cowork: native boot reconcile failed (${describeCoworkBootError(error)}); ownership kept`); }
  }
  const coworkEvents = coworkService ? new CoworkWorkspaceEvents(coworkService.records, store, hub) : undefined;
  // The outbox timer exists only when a Cowork host was injected (never in production) or events are still pending.
  coworkEvents?.start({ keepAlive: opts.coworkHost !== undefined || opts.coworkNative?.environment !== undefined });
  // C-M1: MOSS's connections (roles, tokens, the caller check) and the daemon's side of the pair.
  // The device id is a stand-in, stable per home, until lane H's device key (H-M1).
  let resolvePairStopped!: (why: string) => void;
  const pairStopped = new Promise<string>((r) => { resolvePairStopped = r; });
  // The deletion lane: set by the person's yes on `home.erase`'s card, never by anything else; read by `afterStop`.
  let eraseArmed = false;
  let stopping = false;
  let mossServer: MossServer | undefined;
  // lane HS: start. The background host's supervision (below, once the socket listens); read by the server's door.
  let hostSupervision: HostSupervision | undefined;
  // The dev copy's own background host (dev-copy.ts).
  const devCopyHost = devCopyHostBundle(process.env, resolveMossProfile(), DIST_BUILD);
  // lane HS: end
  const pairSide: DaemonPairSide | undefined = opts.pair === false ? undefined : await startDaemonPairSide({
    runDir: dirs.runDir,
    os: process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux",
    profile: resolveMossProfile(),
    execPath: process.execPath,
    env: process.env,
    tellAppQuit: (reason, ids) => mossServer?.tellAppQuit(reason, ids),
    // lane HS: no app started by the pair while a background host owns the screen.
    appStartHeld: () => hostOwnsScreen(hostSupervision?.supervisor.status().state),
    // Deferred a moment, so the answer to the `pair.quit` that stopped the pair reaches its caller;
    // nothing when `stop()` itself stopped the pair.
    // The listener goes at once (no new connection reaches a daemon that is going away: an app reopened now finds nothing
    // and starts a new daemon once this one has gone); the open connections stay for the `pair.quit` answer.
    stopDaemon: (why) => { if (!stopping) { server?.stopAccepting(); setTimeout(() => resolvePairStopped(why), 50); } },
    log: (line) => console.error(line),
  }).catch((err: unknown) => { console.error(`[pair] not started: ${(err as Error).message}`); return undefined; });
  // A test-marked build (scripts/test-build.ts; a real build compiles this out): the harness token in run/ as well, for
  // the acceptance script, which never reads the signed test core's keychain items itself (it would be prompted).
  // On Windows it is locked to this user as app.token is (icacls through System32, the user's SID): the helpers are loaded
  // here, inside the test-marked branch, so a real build's start runs none of this.
  if (typeof __MOSS_TEST_BUILD__ === "string" && pairSide !== undefined && !tokenWait.waiting()) {
    const harnessDeps = process.platform !== "win32"
      ? { os: process.platform === "darwin" ? ("darwin" as const) : ("linux" as const), run: bunRunner }
      : await (async () => {
        const { engineRunner, windowsUserSid } = await import("./platform/login/live");
        const { system32 } = await import("./secrets/private-file");
        const userSid = await windowsUserSid(system32(engineRunner));
        return { os: "win32" as const, run: system32(engineRunner), ...(userSid ? { userSid } : {}) };
      })();
    await writeHarnessTokenFile(dirs.runDir, tokens.harness, harnessDeps)
      .then(() => console.error("[pair] a test-marked build: the harness token is in run/harness.token too"))
      .catch((err: unknown) => console.error(`[pair] a test-marked build: run/harness.token not written (${err instanceof Error ? err.message : String(err)})`));
  }
  const sessionProcesses = SessionProcesses.shared;
  // The MOSS `computer.acting` seam reads the live service through a getter, never a captured copy: after a live
  // toggle the check reads the service as it is now (check 3). With no service, nothing is acting.
  // C-M2: the contract secret store (the Keychain on macOS, the encrypted file elsewhere), and other lanes' MOSS
  // methods, filled in as their parts come up (H's devices methods once the links are). A test daemon (its own
  // `secrets`) keeps the store in memory, so no test touches the real Keychain.
  const contractSecrets: ContractSecretStore = opts.contractSecrets ?? (opts.secrets !== undefined
    ? new MossSecretStore({ home: dirs.home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } })
    : await openMossSecretStore({ home: dirs.home, service: keychainService(profile, home) }));
  const storeWarning = secretStoreWarning(contractSecrets.status());
  if (storeWarning) console.error(`[secrets] warning: ${storeWarning}`);
  const mossLaneHandlers: Record<string, MossHandler> = {};
  /** Until the start of the parts has ended, however it ends: a call for a side of theirs is held on it. */
  const partsStart = Promise.withResolvers<void>();
  const restoredList = Promise.withResolvers<void>();
  let restoredSessions: BotSide["host"] | undefined;
  let listWhileStarting: MossHandler | undefined;
  // The activity feed and the live pictures (spec revision 19, §3.6): one of each per daemon. The feed is read from the
  // session host once the bot side is up (`activityTracker`), a picture is published by a tool through the plugin host.
  const activityFeed = new EngineActivityFeed();
  const livePictures = new EngineLivePictures({ clock: { now: () => Date.now() }, log: (line) => console.error(`[${line.split(":")[0]}] ${line.slice(line.indexOf(":") + 2)}`) });
  const pictureSessions: PictureSessions = {
    get: (id) => { const v = daemonParts?.bots?.host.get(id); return v === undefined ? undefined : { kind: dataKindOfSession(v), ...(v.bot !== undefined ? { bot: v.bot } : {}) }; },
  };
  let activityTracker: ActivityTracker | undefined;
  // lane HS: the browser's own picture from the pages owner's frames (`host/tab-frames.ts`, fed by `host.tab.frame`), in the
  // bridge's shape; a test's `opts.tabFrames` stands in when given.
  const hostTabFrames: TabFrames = {
    subscribe: (tab, fn) => {
      const frames = hostSupervision?.frames;
      if (frames === undefined) return () => {};
      return frames.subscribe(tab, (f) => fn({ format: f.format, width: f.width, height: f.height, bytes: Buffer.from(f.data, "base64") }));
    },
  };
  const browserDrives = browserPictureBridge({ pictures: livePictures, sessions: pictureSessions, frames: opts.tabFrames ?? hostTabFrames });
  Object.assign(mossLaneHandlers, pictureWindowHandlers({ pictures: livePictures, now: () => Date.now() }), laneMethodHandlers(Object.fromEntries(
    Object.entries(activityMossHandlers(activityFeed)).map(([name, h]) => [name, async (params: unknown) => h(params)]),
  )));
  const stopFeedEvents = wireFeedEvents({ feed: activityFeed, pictures: livePictures, emit: (event) => void mossServer?.coreEvent(event) });
  // The late doors (the plugin registry's and the parts' methods, which join `mossLaneHandlers` after the socket
  // listens): each part says when its first start is done, or that it waits on the user (a locked store); a call for a
  // method not in yet waits for both (`MossServerDeps.lateDoors`), at most LATE_DOORS_MAX_MS.
  let pluginsDoorsIn!: () => void;
  let partsDoorsIn!: () => void;
  const lateDoorsIn = Promise.all([
    new Promise<void>((r) => { pluginsDoorsIn = r; }),
    new Promise<void>((r) => { partsDoorsIn = r; }),
  ]).then(() => {});
  const lateDoors = (): Promise<void> => Promise.race([lateDoorsIn, new Promise<void>((r) => { setTimeout(r, LATE_DOORS_MAX_MS).unref?.(); })]);
  // Lane K's agents start with the bot side, after the server: the server reaches them through these doors.
  const agentDoors = lateAgentDoors(mossLaneHandlers);
  // `plugin.auth.*`, once the plugin registry is open (`startPlugins`); `models.list` asks it about third parties' keys.
  let pluginAuth: PluginAuth | undefined;
  // Lane D's bots' `hasKeyFor` (`daemonBots`): read again at a plugin's sign-in or out and at each registry change.
  let botKeys: BotKeyPresence | undefined;
  let offBotKeysWatch: (() => void) | undefined;
  // A: the app's model picker (`models.list`), from the model plugins' catalog; signed in = a credential is stored.
  // The providers' keychain slots, and a third party's model plugin signed in through its own secret (or taking none).
  const signedInNow = async (): Promise<Set<string>> => new Set([
    ...Object.keys((await credentialPresenceFrom(secrets)).byProvider),
    ...(await pluginAuth?.signedInProviders().catch(() => new Set<string>()) ?? []),
  ]);
  const modelsDeps: ModelsListDeps = {
    signedIn: signedInNow,
    // The one that takes its place, when the default has ended.
    defaultModel: () => { const model = turnModel(); return (model === "" ? undefined : movedOn(activeCatalog(), model)?.model ?? model); },
    inUse: () => { const bots = offlineParts?.side()?.bots; return bots === undefined ? [] : bots.list().map((b) => b.model).filter((m): m is string => m !== undefined); },
    modelOf: (id) => offlineParts?.side()?.host.get(id)?.model,
    // An agent session's own models (lane MS): what its agent reported, else the agent's list as known; any other
    // session takes the catalog, as before.
    sessionModels: async (id) => {
      const info = daemonParts?.agents?.manager.sessionOptions(id);
      const lists = daemonParts?.agents?.lists;
      if (info === undefined || lists === undefined || !(info.backend instanceof AcpAgentBackend)) return { kind: "catalog" };
      const options = selectableOptions(info.session, { modelOption: info.backend.quirks.config.modelOption, effortOption: info.backend.quirks.config.effortOption, ...(info.backend.readOnlyMode ? { readOnlyOption: info.backend.readOnlyMode.option } : {}), ...(info.backend.levelModes?.options ? { levelOptions: info.backend.levelModes.options.map((o) => o.id) } : {}) });
      return { kind: "own", models: await agentSessionListing(info.backend, info.options, lists), options };
    },
  };
  Object.assign(mossLaneHandlers, laneMethodHandlers(modelsMethods(modelsDeps)));
  // Lead L12: the person's "Renew here instead" on a sign-in row whose renewing computer is off.
  Object.assign(mossLaneHandlers, laneMethodHandlers(signInMethods(signInGate)));
  // The setup guide's questions (`setup.state`, `setup.dismiss`, `models.setDefault`), any client's.
  if (settings) Object.assign(mossLaneHandlers, laneMethodHandlers(setupMethods(setup)));
  // The Windows sandbox's first-run setup (`sandbox.state`, `sandbox.setup`): the apps' guide step and Settings row; any other system answers `supported: false`.
  const repairMarks = windowsMarks(process.platform === "win32" ? currentUserSid() : null);
  Object.assign(mossLaneHandlers, laneMethodHandlers(firstRunMethods(new FirstRunService({
    ...realFirstRunFacts({ ownerSid: process.platform === "win32" ? currentUserSid() : null }),
    execPath: process.execPath, logFile: join(mossHome, "logs", "sandbox-setup.log"), startElevated: promptStart(), log: (line) => console.error(line),
    // Setting up again needs the write grants kept for the bots' folders let go (srt-win's install refuses while any are kept).
    beforeElevated: () => forgetKeptWriteGrants(windowsDeps(mossHome, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }), (line) => console.error(line)),
    // Bots' commands that come meanwhile wait and go on by themselves; one line tells the person while any does.
    holdCommands: () => holdCommandsForSetup({ log: (line) => console.error(line), ...(repairMarks === undefined ? {} : { marks: repairMarks }) }),
    commandsEnd: () => commandsNowEnd(),
    gate: () => elevatedGate(repairMarks, randomUUID()),
  }))));
  // "Use moss in the terminal" (`cli.path.get`, `cli.path.set`, cli-path/): `<home>/bin/moss` linked to the engine and one marked line in the
  // person's shell startup file (Windows: the user's Path), only for the release profile on its default home. At this start an existing link
  // is pointed at the engine again (an update moved it); nothing else is written here. MOSS's settings tools press the same switch.
  let terminalSwitch: SettingsTools["terminal"];
  {
    const cliPath = cliPathHandler({
      os: hostOs(), home: homedir(), mossHome, servesDefaultHome: profile === "dist" && isDefaultMossHome(home, profile),
      execPath: process.execPath, accountShell: () => passwdShell(), env: process.env,
      ...(process.platform === "win32" ? { userPath: powershellUserPath({ systemRoot: process.env.SystemRoot ?? "C:\\Windows" }) } : {}),
    });
    try { cliPath.refreshLink(); } catch (err) { console.error(`[cli-path] the link to the engine was not refreshed: ${err instanceof Error ? err.message : String(err)}`); }
    Object.assign(mossLaneHandlers, laneMethodHandlers(cliPathMethods(cliPath)));
    terminalSwitch = { get: async () => cliPath.get(), set: async (on) => cliPath.set(on) };
  }
  // The relay the device links use (§8.3, the setup guide's relay page): n0's by default; the choice is kept in the settings and put to
  // the link sidecar at once, and the links start on it (`startDaemonLinks`'s `sidecar.relay`).
  if (settings) {
    Object.assign(mossLaneHandlers, laneMethodHandlers(deviceRelayMethods({
      get: () => relayChoiceFrom(settings),
      set: (choice) => {
        writeSettings((s) => ({ ...s, links: { ...s.links, relay: choice } }));
        daemonLinks?.links?.setRelay(sidecarRelayOf(relayChoiceFrom(settings)));
      },
    })));
  }
  // Read once now: the boot's presence was taken before the legacy credential move, which may have added one.
  if (settings) await setup.refresh();
  // B: the plugin methods answer from the daemon's start (K's audit; E's interop): before the registry opens the lists
  // are empty and anything else is refused while it opens; then the registry's handlers serve them.
  let pluginMethods: Record<string, MethodHandler> = {};
  // The user's UI choices, which need no registry (B, on K's audit).
  Object.assign(mossLaneHandlers, laneMethodHandlers(uiSettingsMethods({ home: mossHome, emit: (event) => void mossServer?.coreEvent(event) })));
  // Which apps a bot or an agent may use here, and the person's mouse and keyboard (`opensky/access`, approvals/app-access.ts):
  // one card per app, the answers in this environment's own file and in Settings.
  /** Tells a conversation here of an answer its call didn't wait for. */
  const tellOfAccess = (session: string, text: string): void => {
    const host = daemonParts?.bots?.host;
    const view = host?.get(session);
    // A routine's run that is over by the time an answer comes is told nothing: nobody reads in it, and the answer counts from its next run on.
    if (host === undefined || view === undefined || (view.kind === "side-thread" && host.turnOrigin(session) === undefined) || view.status === "stopped" || view.status === "failed") return;
    void host.deliver(session, { from: "notice", label: APP_ACCESS_LABEL, text }).catch((err: unknown) => console.error(`[app access] ${session} wasn't told of an answer: ${err instanceof Error ? err.message : String(err)}`));
  };
  const waitsForApp = (session: string, app: string | undefined): void => { daemonParts?.bots?.host.waitsForApp(session, app); };
  const waitsForUnlock = (session: string, computer: string | undefined): void => { daemonParts?.bots?.host.waitsForApp(session, computer, true); };
  /** Linux: whether the desktop the person is signed in to is a Wayland one, where OpenSky has no mouse and keyboard. Read again when the
   *  list is, at most once a minute, as the desktop can start after the engine. */
  const desktop = { wayland: process.platform === "linux" && desktopSessionFrom("", process.env)?.type === "wayland", readAt: Number.NEGATIVE_INFINITY };
  const waylandHere = (): boolean => {
    if (process.platform === "linux" && performance.now() - desktop.readAt > 60_000) {
      desktop.readAt = performance.now();
      void readDesktopSession().then((session) => {
        const now = session?.type === "wayland";
        if (now === desktop.wayland) return;
        desktop.wayland = now;
        settingsListWire.settingsChanged();
      });
    }
    return desktop.wayland;
  };
  const appIcons = fileIconStore(mossHome);
  /** Who uses an app or the screen here now, for the menu bar's sign (approvals/at-work.ts). */
  const atWork = new AtWorkList({ now: () => Date.now(), changed: (list) => void mossServer?.coreEvent({ type: "computers_at_work_changed", list }) });
  Object.assign(mossLaneHandlers, atWorkMethods(atWork));
  /** Who works with the whole screen here now, for the window that goes small meanwhile (approvals/screen-use.ts). */
  const screenUse = new ScreenUseList({ now: () => Date.now(), small: () => settings?.smallWindow !== false, changed: (now) => void mossServer?.coreEvent({ type: "computers_screen_use_changed", ...now }) });
  Object.assign(mossLaneHandlers, screenUseMethods(screenUse));
  /** The person pressed Stop on the sign OpenSky draws: the turn ends as with the chat's Stop, wherever it runs. OpenSky does nothing more for the session until
   *  it hears that the use is over: from the turn's end, or from here when none ran any more. */
  const stoppedOnScreen = async (session: string): Promise<void> => {
    const method = SESSIONS_METHODS.sessionInterrupt.name, caller = { kind: "user", client: "app" } as const, run = personMethods(mossLaneHandlers)(method);
    try {
      if (run === undefined) throw new Error("the sessions aren't up yet");
      await oneDoor.through(method, { id: session }, caller, () => run({ id: session }, { caller }));
      pluginMcp?.screenEnded(session);
    } catch (err) { console.error(`[screen] ${session}'s turn couldn't be ended from the screen's Stop: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const accessComputer = (): string => daemonParts?.node?.registry.self().name ?? computerNameFor(defaultDeviceName(machineName())) ?? "this environment";
  /** The display on while an app or the screen here is used (screen/display.ts), and what happens where the screen is locked (approvals/screen-lock.ts). */
  let guideWatched = false;
  const display = new DisplayKeeper({
    start: async (says) => {
      // While macOS's permission window is open no copy of MOSS Screen may run (screen/host.ts): it would be asked to quit.
      const host = process.platform === "darwin" ? daemonParts?.screen?.host : undefined;
      if (host !== undefined && !guideWatched) { guideWatched = true; host.watchGuide((open) => { if (open) display.stop(); }); }
      return host?.guiding === true ? undefined : startDisplayHelper(says);
    },
    unlocked: (session, really) => screenLock.unlocked(session, really), log: (line) => console.error(line),
  });
  /** This Mac's lock screen opened with the person's password on their yes (screen/unlock.ts), and the cards that ask for it (approvals/unlock-card.ts). */
  const unlockNoted = new UnlockNoted(mossHome, () => settingsListWire.settingsChanged());
  const screenOpener = process.platform !== "darwin" ? undefined : new MossScreenOpener({
    // While macOS's permission window is open no copy of MOSS Screen may run, as above.
    start: (io) => (daemonParts?.screen?.host.guiding === true ? undefined : startUnlockHelper(io, { mossHome })), ready: () => helperLaunchReady(mossHome), noted: (kept) => unlockNoted.set(kept), log: (line) => console.error(line),
  });
  /** Who the person gave "Always allow" to, and the kept password's end: with the last of them, or at their word. */
  const unlockAlways = new UnlockAlways({
    store: fileUnlockHolders(mossHome), now: () => Date.now(), changed: () => settingsListWire.settingsChanged(), log: (line) => console.error(line),
    emptied: async () => { if (unlockNoted.kept) await screenOpener?.forget(); },
  });
  const forgetUnlock = async (): Promise<void> => { unlockAlways.clear(); if (unlockNoted.kept) await screenOpener?.forget(); };
  const unlockCards = new UnlockCards(() => daemonParts?.broker);
  Object.assign(mossLaneHandlers, laneMethodHandlers(unlockCards.methods((device) => mayStartSessions(ownDevices?.get(device)))));
  const askerName = (session: string, bot: string | undefined, agent?: string): string => {
    const side = daemonParts?.bots;
    const named = bot !== undefined && side?.bots.has(bot) === true ? plainText(side.bots.effective(bot).name) : undefined;
    return (named ?? agent ?? (side?.host.get(session)?.title?.trim() || (bot === undefined ? "the agent" : "the bot"))).slice(0, 200);
  };
  /** Of a coding session's helper: the session at the top, through those that started each other. */
  const topSession = (session: string): string | undefined => {
    const host = daemonParts?.bots?.host;
    let top = session;
    for (const seen = new Set([session]); ;) {
      const view = host?.get(top), next = view?.parent ?? (view?.startedBy?.kind === "session" ? view.startedBy.session : undefined);
      if (next === undefined || seen.has(next) || host?.get(next) === undefined) break;
      seen.add(top = next);
    }
    return top === session ? undefined : top;
  };
  const calledBy = (session: string, bot: string | undefined): string | undefined => {
    const side = daemonParts?.bots;
    return bot !== undefined ? (side?.bots.has(bot) === true ? plainText(side.bots.effective(bot).name) : undefined) : side?.host.get(session)?.title?.trim() || undefined;
  };
  /** Each of them by the name it has now. */
  const unlockWho = (): { holder: string; name: string }[] => whoOf(unlockAlways);
  const whoOf = (always: UnlockAlways): { holder: string; name: string }[] => always.list().map((h) => {
    const on = h.device === undefined ? undefined : daemonParts?.node?.registry.byDevice(h.device)?.name ?? "another environment";
    const now = h.holder.startsWith("bot:") ? calledBy("", h.holder.slice(4)) : h.device === undefined ? calledBy(h.holder.slice(8), undefined) : undefined;
    const name = now ?? (h.name || (h.holder.startsWith("bot:") ? "A bot" : "A session"));
    return { holder: h.holder, name: on === undefined || h.holder.startsWith("bot:") ? name : `${name} on ${on}` };
  });
  /** The bots the person gave "Always allow" for macOS's own questions here, and those questions (approvals/system-question.ts). */
  const questionAlways = new UnlockAlways({ store: fileUnlockHolders(mossHome, "question-always.json"), now: () => Date.now(), changed: () => settingsListWire.settingsChanged(), log: (line) => console.error(line) });
  const systemQuestions = new SystemQuestions({
    computer: accessComputer, tell: tellOfAccess, always: questionAlways, called: (who) => who.named ?? calledBy(who.session, who.bot) ?? "A bot", log: (line) => console.error(line),
    show: (card, who, answered) => daemonParts?.broker?.raiseHeld(questionRequest(card, { session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), waits: who.waits, named: askerName(who.session, who.bot) }, accessComputer(), accessComputer()),
      (d) => answered(questionAnswerOf(d, card.buttons.length))),
    withdraw: (cardId) => { daemonParts?.broker?.withdrawHeld({ cardId }); }, said: (session) => questionTurn(session)?.said,
  });
  const questionTurn = (session: string): QuestionTurn | undefined => questionTurnOf(daemonParts?.bots?.host, session);
  const questionWho = async (as: Caller, session: string): Promise<QuestionAsker | undefined> => {
    if (as.kind === "peer") return accessLink?.questionAsker(as.device, session);
    const turn = as.kind === "session" ? questionTurn(session) : undefined, who = turn === undefined ? undefined : await accessWho(as, session);
    if (who === undefined || turn === undefined || who.bot !== turn.bot) return undefined;
    const { main, ...now } = turn;
    return { ...who, ...now, ...(main === undefined ? {} : { home: { session: main, bot: turn.bot!, waits: false } }) };
  };
  /** macOS and the OpenSky here let an allowed app be looked at behind the lock. */
  const seesWhileLocked = (): boolean => process.platform === "darwin" && pluginMcp?.worksWhileLocked() === true;
  const screenLock = new ScreenLock({
    turn: async (who) => {
      const at = who.there === undefined ? undefined : partsOfPeerSession(who.session), kind = daemonParts?.bots?.host.get(who.session)?.kind;
      return at !== undefined ? accessLink?.questionAsker(at.device, at.session) : questionWho({ kind: "session", sessionId: who.session, ...(kind === undefined ? {} : { sessionKind: kind }), ...(who.bot === undefined ? {} : { bot: who.bot }) } as Caller, who.session);
    },
    said: (session) => questionTurn(session)?.said,
    display, computer: accessComputer, tell: tellOfAccess, waits: waitsForUnlock, ...(screenOpener === undefined ? {} : { opener: screenOpener, always: unlockAlways }), cards: unlockCards, called: (who) => calledBy(who.top ?? who.session, who.bot),
    key: async () => { const box = await BoxKey.loadOrCreate(contractSecrets); return { key: box.publicKeyBase64Url, open: (ask, sealed) => openPassword(box, ask, sealed) }; },
    named: (who) => askerName(who.session, who.bot, who.agent), behind: () => seesWhileLocked() && appsWhileLockedFrom(settings), blind: (on) => { botScreens.blind(on); daemonParts?.screen?.host.blind(on); }, log: (line) => console.error(line),
  });
  /** What a bot or a coding session does on the screen here, for the person's devices, and the screen taken over from it (screen/bot-screen.ts). Sessions by their own ids. */
  const ownId = (session: string): string => partsOfPeerSession(session)?.session ?? session;
  const botScreens = new BotScreens({
    computer: accessComputer, viewer: (stream) => daemonParts?.screen?.host.viewer(stream), shrink: shrinkForLink,
    changed: (bot, now) => void mossServer?.coreEvent({ type: "screen_bot_changed", bot, now }),
    worked: (who, now, priv) => screenWorks.worked(who, now, priv),
    tell: async (who, input) => {
      const side = daemonParts?.bots;
      if (side === undefined) throw new Error("the conversations aren't up");
      await ownerTold({ bots: side.bots, host: side.host, away: () => daemonParts?.toOthers?.(), keeperOf: (session) => { const v = visiting.get(session); return v === undefined ? undefined : daemonLinks?.links?.registry.get(v.device)?.computer; } })(
        who.bot !== undefined ? { kind: "bot", bot: who.bot } : { kind: "session", session: who.session! }, input);
    },
    stop: (sessions) => { for (const s of sessions) pluginMcp?.endOnScreen(s, screenEndedText(accessComputer())); }, log: (line) => console.error(`[screen] ${line}`),
  });
  /** Who may know that a private chat uses the computer: MOSS Code's windows here, as they alone know the chat (ipc/core-events.ts), and the phone that started it. */
  const knowsPrivate = (session: string | undefined, at: { window: boolean; device: string | undefined }): boolean =>
    at.window || (at.device !== undefined && session !== undefined && daemonParts?.bots?.privateChats.startedOn(session) === at.device);
  const mayKnow = (now: Work, ctx: MethodContext): boolean => now.private === "here"
    && knowsPrivate(now.session, { window: ctx.window === true && ctx.from === undefined && ctx.caller.kind === "user" && ctx.caller.device === undefined, device: viewerOf(ctx) });
  /** The same for the card in the chat, on all of the person's environments (screen/works.ts). */
  const screenWorks: ScreenWorks = new ScreenWorks({
    self: () => { const self = daemonParts?.node?.registry.self(); return { device: daemonLinks?.links?.registry.self().id ?? "", computer: self?.name ?? accessComputer() }; },
    own: () => botScreens.works(), computerOf: (device) => daemonParts?.node?.registry.byDevice(device)?.name,
    devices: () => (daemonLinks?.links?.registry.list() ?? []).filter((d) => d.revokedAt === undefined),
    changed: (who, computer, now, priv) => {
      const send = (device: string | undefined, to: (conn: MossConn) => boolean = () => true): void => void mossServer?.coreEvent({ type: "screen_work_changed", ...who, computer, now: now === null ? null : now(device) }, { to: (conn) => hearsWork(conn.caller) && to(conn) && (!priv || hearsPrivate(conn)) });
      const deviceOf = (conn: MossConn): string | undefined => conn.caller.kind === "user" ? conn.caller.device : undefined;
      const conns = priv ? mossServer?.connections() ?? [] : [];
      const hearsPrivate = (conn: MossConn): boolean => knowsPrivate(who.session, { window: ofCodeWindow(conn, conns), device: deviceOf(conn) });
      if (now === null) return send(undefined);
      for (const device of new Set((mossServer?.connections() ?? []).map(deviceOf))) send(device, (conn) => deviceOf(conn) === device);
    },
    over: (session, device) => botScreens.endedThere(session, device), log: (line) => console.error(`[screen] ${line}`),
  });
  Object.assign(mossLaneHandlers, laneMethodHandlers({ ...botScreenHandlers({ screens: botScreens, self: accessComputer, shown: (now, device) => screenWorks.shown(now, device), knows: mayKnow }), ...screenWorksHandlers(screenWorks, mayKnow) }));
  /** The display, then the lock; only an act that both let through makes room for itself (`acted`). One the lock refuses ends the screen's use from before it,
   *  so no window stays small for it. */
  const readyFor = async (about: string, who: AccessAsker, waitMs?: number, works?: boolean, held?: boolean): Promise<string | undefined> => {
    const refused = await screenLock.ready(about, who, waitMs, works, held);
    if (refused !== undefined) screenUse.ended(who.session);
    return refused;
  };
  const appAccess = new AppAccess({
    ready: (q, who, waitMs) => readyFor(q.id, who, waitMs, q.kind === "app" && q.locked === true, seesWhileLocked()),
    acted: (q, who) => {
      const peer = who.there === undefined ? undefined : partsOfPeerSession(who.session), id = peer?.session ?? who.session;
      const side = daemonParts?.bots, view = side?.host.get(id);
      const bot = who.bot !== undefined && side?.bots.has(who.bot) === true ? plainText(side.bots.effective(who.bot).name) : undefined;
      const on = peer === undefined ? undefined : daemonParts?.node?.registry.byDevice(peer.device)?.name ?? "Another environment";
      const kind = who.bot === undefined ? "sessions" as const : "bots" as const;
      const name = (bot ?? (view?.title?.trim() || who.agent || (who.bot === undefined ? "An agent" : "A bot"))).slice(0, 200);
      botScreens.acted(who.bot, id, q.kind === "foreground" ? { on: "screen", ...(q.app == null ? {} : { app: q.app.name }) } : { on: "app", app: q.id === APP_ACCESS_OWN_BROWSER ? "Your browser" : q.name || q.id },
        { coding: view === undefined ? who.waits : view.kind === "agent" || view.kind === "coding", private: privacyOf(view, who) });
      atWork.acted({ session: who.session, id, kind, ...(on === undefined ? {} : { on }), name, action: q.action, about: q });
      if (q.kind === "foreground") return screenUse.used(who.session, { session: id, kind, ...(who.bot === undefined ? {} : { bot: who.bot }), name });
    },
    // Its turn, the person's stop and its own end, here and of a conversation on another environment (app-access-link.ts).
    ended: (session) => {
      atWork.ended(session);
      screenUse.ended(session);
      botScreens.ended(ownId(session));
      pluginMcp?.screenEnded(partsOfPeerSession(session)?.session ?? session);
      const more = screenLock.turnEnded(session);
      if (!more) display.ended(session);
      return more;
    },
    screenBack: () => { for (const session of pluginMcp?.screenSessions() ?? []) pluginMcp?.screenEnded(session); },
    store: fileAccessStore(mossHome), icons: appIcons, broker: () => daemonParts?.broker, computer: accessComputer,
    now: () => Date.now(), standing: () => [APP_ACCESS_FOREGROUND, APP_ACCESS_OWN_BROWSER],
    about: (id) => (id === APP_ACCESS_FOREGROUND && waylandHere() ? "Bots and agents can't use them in this environment's Wayland session. Apps' own buttons and text fields still work." : undefined),
    tell: (session, text) => tellOfAccess(session, text),
    changed: () => settingsListWire.settingsChanged(), log: (line) => console.error(line),
  });
  /** Whose call it is, as the answers about apps know it; `undefined`: another environment's conversation that can't be asked. */
  const accessWho = async (as: Caller, session: string): Promise<AccessAsker | undefined> => {
    if (as.kind === "peer" && accessLink?.with(as.device) === true) return accessLink.asker(as.device, session);
    const bot = as.kind === "session" ? as.bot : undefined, agent = accessAgentName(as, session), top = bot === undefined ? topSession(session) : undefined;
    return {
      session, ...(bot === undefined ? {} : { bot }), ...(top === undefined ? {} : { top }), ...(agent === undefined ? {} : { agent }),
      waits: !(as.kind === "session" && (as.sessionKind === "bot" || as.sessionKind === "side-thread")),
      ...(as.kind === "session" && as.sessionKind === "side-thread" ? { quiet: true as const } : {}),
    };
  };
  /** The person's own browser, connected through its extension (browser/own-browser.ts), once they ask for that. */
  const openskyPlugin = process.platform === "darwin" ? "moss/opensky" : "moss/opensky-browser";
  const ownBrowser = new OwnBrowser({
    stage: extensionStage(process.env.MOSS_CONNECT_BROWSER), platform: process.platform, home: opts.parts?.userHome ?? homedir(), mossHome,
    store: fileOwnBrowserStore(mossHome),
    program: async () => {
      const folder = partsRegistry?.registry.get(openskyPlugin)?.folder;
      return folder === undefined ? undefined : { bun: await pluginBunForStart(mossHome), script: join(folder, "runtime", "src", "browser", "native-host.mjs"), socket: join(pluginDataFolder(mossHome, openskyPlugin), "browser.sock") };
    },
    registry: userRegistry(),
    // On Windows by the helpers' own thread: a program's start holds the thread it is made on.
    open: (argv) => { if (process.platform === "win32") void runHelper(argv, { timeoutMs: 60_000 }); else Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, detached: true }).unref(); },
    wake: async () => { await pluginMcp?.askAgain(openskyPlugin); },
    changed: () => settingsListWire.settingsChanged(), connected: (yes) => { if (yes) browserChoice.connected(); }, log: (line) => console.error(line),
  });
  /** What the person can do when their own browser can't be used here, and the word that they have stopped using an app
   *  (approvals/browser-choice.ts). */
  const browserChoice = new BrowserChoice({
    broker: () => daemonParts?.broker, computer: () => daemonParts?.node?.registry.self().name ?? computerNameFor(defaultDeviceName(machineName())) ?? "this environment",
    screen: () => {
      const host = process.platform === "darwin" ? daemonParts?.screen?.host : undefined;
      return host === undefined ? undefined : {
        access: async () => { const p = await host.permissions(); return !p.available ? "none" : p.screenRecording && p.accessibility ? "given" : "missing"; },
        guide: async () => { await host.ask(); },
        watch: (fn) => host.watchGuide(fn),
      };
    },
    readOnly: (session) => appAccess.readOnly(session), tell: (session, text) => tellOfAccess(session, text), waits: waitsForApp, log: (line) => console.error(line), own: ownBrowser,
  });
  /** The two ends of such a question between the person's environments (approvals/app-access-link.ts), while the links are up. */
  let accessLink: AccessLink | undefined;
  // The phone a session is attached to now, by name (the sessions' book, once the drivers are made).
  const visiting = new VisitingSessions({
    known: (session) => daemonParts?.bots?.host.get(session) !== undefined,
    who: async (device, session) => accessLink?.asker(device, session),
  });
  let attachedPhone: (session: string) => string | undefined = () => undefined;
  /** Whether a tool here asks the person itself, app by app, so its call needs no card of its own: it confirmed that, and it is held by
   *  the plugin fence or its scripts have no modules. */
  const asksPerAppHere = (mcp: PluginMcp, server: string, tool: string): boolean => {
    const asks = mcp.asksPerApp(server, tool);
    return asks !== undefined && (!asks.modules || pluginFenceAvailable());
  };
  /** What a question's card calls an asker: a bot by its name (the broker writes it), a coding agent by its own. */
  const accessAgentName = (as: Caller, session: string): string | undefined => {
    if (as.kind === "peer") return `${as.bot === undefined ? "an agent" : "a bot"} on ${daemonParts?.node?.registry.byDevice(as.device)?.name ?? "another environment"}`;
    if (as.kind === "session" && as.bot !== undefined) return undefined;
    const backend = daemonParts?.bots?.host.get(session)?.backend;
    const plugin = backend === undefined || backend === MOSS_CODE_ID ? undefined : daemonParts?.agents?.backends().find((b) => b.id === backend)?.pluginId;
    const name = plugin === undefined ? undefined : partsRegistry?.registry.get(plugin)?.name;
    return (name === undefined ? "" : typeof name === "string" ? name : name.en).trim() || "MOSS Code";
  };
  // G1: the one settings list. Its reads and changes call this engine's own handlers as the person's app here; its record
  // stream and link methods come up with the links and this environment's node (`linksUp` below).
  let newSessionKeyTaken = false;
  // The windows and the list hear of it at once: a write of the engine's own isn't among the changes told to `settingsChangeListeners`.
  const setTalks = async (enabled: boolean): Promise<void> => {
    writeSettings((s) => ({ ...s, talks: { ...s.talks, enabled } }));
    talks.look();
    settingsListWire.settingsChanged();
  };
  const telemetry = new Telemetry({
    save: (key, on) => writeSettings(s => ({ ...s, telemetry: { ...s.telemetry, [key]: on } })),
    maySend: async () => await postponeReporting() === undefined &&
      !daemonLinks?.links?.transport.links().some(link => link.up && link.path === "relay"),
  }, settings?.telemetry);
  const meter = sessionMeter({
    view: (id) => daemonParts?.bots?.host.get(id), ledger: () => daemonParts?.usage, unseenThinking: (model) => unseenThinking(activeCatalog(), model),
    report: (answer) => telemetry.answer(answer, providerBaseUrlFor(settings, answer.model.slice(0, answer.model.indexOf("/"))) !== undefined),
  });
  const settingsListWire = settingsListWiring({
    telemetry,
    keyTaken: () => newSessionKeyTaken,
    alerts: {
      ready: () => phoneAlerts.ready(),
      sessions: () => {
        const host = daemonParts?.bots?.host;
        if (!host) return [];
        return host.botlessIds(8, 8).flatMap(id => {
          const session = host.get(id);
          return session?.kind === "coding" && !session.archived ? [{ id, title: session.title || id }] : [];
        });
      },
      values: () => settings?.phoneAlerts ?? {},
      set: async (key, value) => writeSettings(s => ({ ...s, phoneAlerts: { ...s.phoneAlerts, [key]: value } })),
    },
    appearance: () => partsRegistry === undefined ? [] : appearancePlugins(partsRegistry.registry),
    defaultModel: () => modelsDeps.defaultModel?.(),
    zone: {
      read: () => ({ pin: settings?.timeZone ?? "auto", device: settings?.deviceTimeZone ?? null }),
      pin: value => { writeSettings(s => pinZone(s, value)); refreshRoutineZone(); },
      report: value => { writeSettings(s => reportZone(s, value)); refreshRoutineZone(); },
    },
    jobs: {
      get: role => {
        const snapshot = internalRouter?.view.snapshot();
        const model = internalRoleEffectiveTag(settings, role, snapshot);
        return {
          model, explicit: explicitInternalRolePin(settings, role) !== undefined,
          effort: roleEffortFor(settings, role) ?? null, efforts: model ? effortVocabularyFor(model) : null,
          // Only build the permitted catalogue when a picker or a write needs it.
          get permitted() { return modelRoleInfo(settings, role, undefined, snapshot).permitted; },
        };
      },
      set: (role, model, effort) => writeSettings(s => setModelRole(s, role, model, effort, internalRouter?.view.snapshot())),
    },
    toolRows: () => {
      // The list shows only the stored permission. No card rules or per-tool availability are needed.
      const table = connectorPermissions.table();
      return (pluginMcp?.toolListing() ?? []).filter((l) => l.tools.length > 0).slice(0, 64).map((l) => {
        const name = partsRegistry?.registry.get(l.plugin)?.name;
        return { pluginId: l.plugin, name: typeof name === "string" ? name : l.plugin, server: l.server,
          tools: l.tools.map((t) => ({ permission: permissionOf(table[l.server]?.[t.name], l.connector, t.readOnly) })) };
      });
    },
    apps: () => appAccess.settingRows(), setApp: (row, answer) => appAccess.setRow(row, answer),
    appIcon: (row) => (isOpenskyRow(row) ? openskyPicture(partsRegistry?.registry.get(openskyPlugin)) : row.startsWith(CONNECTOR_ROW) ? CONNECTOR_PICTURES[row.slice(CONNECTOR_ROW.length)] ?? appIcons.read(row) : appAccess.icon(row)),
    ownBrowser: async () => {
      const state = await ownBrowser.state();
      return state === undefined ? undefined : { name: state.browser.name, extension: extensionName(state.browser), on: state.on, connected: state.connected, review: state.review };
    },
    ...(screenOpener === undefined ? {} : { unlockKept: () => unlockNoted.kept, forgetUnlock, unlockWho, takeUnlock: (holder: string) => unlockAlways.take(holder) }),
    ...(process.platform === "darwin" ? { questionWho: () => whoOf(questionAlways), takeQuestion: (holder: string) => questionAlways.take(holder) } : {}),
    whileLocked: () => (seesWhileLocked() ? appsWhileLockedFrom(settings) : undefined),
    setWhileLocked: async (on) => { writeSettings((s) => ({ ...s, whileLocked: { ...s.whileLocked, apps: on } })); },
    setOwnBrowser: async (on) => { await (on ? ownBrowser.connect() : ownBrowser.disconnect()); },
    home: mossHome, carry: (...of) => daemonParts?.there?.carry(...of),
    tell: (computer) => daemonParts?.place?.ask(computer, "list.changed", { type: "settings_changed" }),
    node: () => daemonParts?.node,
    dispatch: (method, params) => {
      const server = mossServer;
      if (server === undefined) return Promise.reject(new Error("the daemon's endpoint isn't open"));
      return server.dispatch(method, params, { caller: { kind: "user", client: "app" }, role: "app" });
    },
    plugins: () => partsRegistry?.registry.list() ?? [],
    pluginChoices: async (pluginId, key, bot) => {
      const handler = partsRegistry?.registry.get(pluginId)?.manifest?.settings?.[key]?.choices;
      const host = pluginHostForProxy()?.host;
      return handler === undefined || host === undefined ? undefined : host.invoke({ pluginId, handler, ui: true, args: bot !== undefined ? { bot } : {}, caller: { kind: "core" }, timeoutMs: 20_000 });
    },
    attach: () => computersModeFrom(settings),
    toolType: (bot) => toolTypeFrom(settings, bot),
    localModel: () => localModels.state(),
    setLocalModel: async (on) => { writeSettings((s) => ({ ...s, localModel: { ...s.localModel, enabled: on } })); await followLocalModel(); },
    localFiles: () => localModels.files(),
    setLocalFiles: async (what, first) => {
      const files = what === "paused" || what === "removed" ? what : undefined;
      writeSettings((s) => { const { files: _was, ...rest } = s.localModel ?? {}; return { ...s, localModel: { ...rest, ...(files === undefined ? {} : { files }) } }; });
      await localModels.filesAre(what, first);
      setup.settle();
      localModelMoved?.();
    },
    offline: () => ({ when: whenOfflineFrom(settings), routines: routinesOfflineFrom(settings) }),
    setOffline: async (patch) => { writeSettings((s) => ({ ...s, localModel: { ...s.localModel, ...patch } })); await offline.look(); },
    setToolType: async (value, bot) => writeSettings((s) => ({
      ...s, toolTypes: { ...s.toolTypes, ...(bot === undefined ? { coding: value } : { bots: { ...s.toolTypes?.bots, [bot]: value } }) },
    })),
    coding: {
      instructions: async () => { const text = await projectTexts.read({}).catch(() => undefined); return text === undefined || text.length > 8_000 ? undefined : text; },
      setInstructions: (text) => projectTexts.set({}, text),
      memory: memoryEnabledHot, setMemory: async (on) => { updateSdkSettings(mossHome, (s) => ({ ...s, autoMemoryEnabled: on })); },
      statusLabels: () => statusLabelsFrom(settings),
      setStatusLabels: async (statusLabels) => {
        writeSettings((s) => ({ ...s, coding: { ...s.coding, statusLabels } }));
        refreshLabels();
      },
      transcript: () => settings?.coding?.transcript ?? "standard",
      setTranscript: async (view) => writeSettings((s) => { const { transcript: _was, ...coding } = s.coding ?? {}; return { ...s, coding: view === "standard" ? coding : { ...coding, transcript: view } }; }),
      notices: () => deskLevelFrom(settings), setNotices: async (notices) => writeSettings((s) => ({ ...s, coding: { ...s.coding, notices } })),
      branchPrefix, setBranchPrefix: async (typed) => { const prefix = branchPrefixOf(typed); writeSettings((s) => ({ ...s, coding: { ...s.coding, branchPrefix: prefix } })); },
    },
    agentsPerBot: () => agentsPerBotFrom(settings),
    helperLimit: () => helperLimitFrom(settings),
    reviewWay: () => reviewWayFrom(settings),
    setReviewWay: async (way) => writeSettings((s) => ({ ...s, reviewer: { ...s.reviewer, way } })),
    setHelperLimit: async (helpers) => writeSettings((s) => ({ ...s, botAgents: { ...s.botAgents, helpers } })),
    talks: () => settings?.talks?.enabled === true, setTalks,
    // (On Wayland no agent has the screen, so there is nothing to switch.)
    smallWindow: () => (waylandHere() ? undefined : settings?.smallWindow !== false),
    setSmallWindow: async (on) => { writeSettings((s) => ({ ...s, smallWindow: on })); screenUse.told(); settingsListWire.settingsChanged(); },
    attachedPointer: () => (waylandHere() ? undefined : attachedPointerFrom(settings)),
    setAttachedPointer: async (on) => { writeSettings((s) => ({ ...s, attachedPointer: on })); settingsListWire.settingsChanged(); },
    browserProxy: () => ({ mode: browserProxyFrom(settings).mode, address: browserProxyAddressFrom(settings) }),
    setBrowserProxy: async ({ mode, address }) => {
      writeSettings((s) => {
        const { url: _was, ...kept } = (typeof s.browser?.proxy === "object" ? s.browser.proxy : null) as Record<string, unknown> | null ?? {};
        return { ...s, browser: { ...s.browser, proxy: { ...kept, mode, ...(address === "" ? {} : { url: address }) } } };
      });
      for (const fn of [...browserProxyChanged]) fn();
      settingsListWire.settingsChanged();
    },
    botLan: (bot) => daemonParts?.bots?.bots.lanBots().includes(bot) === true,
    setAgentsPerBot: async (perBot) => writeSettings((s) => ({ ...s, botAgents: { ...(s.botAgents ?? {}), perBot } })),
    setAttach: async (mode) => writeSettings((s) => ({ ...s, computers: { ...(s.computers ?? {}), mode } })),
    emit: (event) => void mossServer?.coreEvent(event),
    now: () => Date.now(),
    log: (line) => console.error(line),
  });
  const secretPrompts = new SecretPrompts(contractSecrets, () => {
    void mossServer?.coreEvent({ type: "secret_prompts_changed", ts: Date.now() });
  });
  // The person's lists beside the settings list (Settings reads them again on the same event): no values in it.
  /** What MOSS's window keeps itself, one of them set first; undefined while it is closed. */
  const windowSettings: NonNullable<SettingsTools["window"]> = async (set) => {
    const app = placeWindow(mossServer?.connections() ?? [], "moss");
    if (!app) return undefined;
    // (A read with no answer is a window that isn't there; a change with none may still be made, and is said as that.)
    const r = SETTINGS_LIST_METHODS.appWindowSettings.result.safeParse(await mossServer!.ask(app, "app.windowSettings", set ? { set } : {}, 10_000).catch((err: unknown) => { if (set) throw err; return undefined; }));
    return r.success ? r.data.settings : undefined;
  };
  /** What a coding session's agent reaches of the settings, and its cards for them. */
  let environmentsNow: EnvironmentNames | undefined;
  let settingsPlace: (session: string) => Pick<SettingsTools, "attachment"> = () => ({});
  const agentSettings = (session: string, { origin, started }: SessionTurn): SettingsTools | undefined => {
    const broker = daemonParts?.broker, bots = daemonParts?.bots;
    return broker === undefined ? undefined : {
      ...settingsPlace(session), session, home: mossHome, origin, ...(started === undefined ? {} : { started: () => started }), granted: () => true, routines: () => undefined,
      nameOf: (kind, id) => {
        const n = kind === "bot" ? bots?.bots.records?.get(id)?.name : kind === "plugin" ? partsRegistry?.registry.get(id)?.name : bots?.host.get(id)?.title;
        return typeof n === "string" ? n.trim() || undefined : n?.en;
      },
      ...(environmentsNow === undefined ? {} : { environments: environmentsNow }),
      list: settingsListWire.list, changed: listChanged, window: windowSettings, step: async () => ({ ok: false }),
      // Of everything `SettingsAction` reaches, what a connector's tools may do alone: read, and changed after the card's yes (`tool-change.ts`).
      dispatch: async (method, params) => {
        if ((method !== "tool.permissions" && method !== "tool.setPermission") || mossServer === undefined) throw new Error("not from here");
        return mossServer.dispatch(method, params, { caller: { kind: "user", client: "app" }, role: "app" });
      },
      request: async (req, signal) => (await broker.request(req, signal ? { signal } : {})).allowed,
    };
  };
  const listChanged = (what: "reads" | "secrets" | "mutes" | "neighbours") => {
    const computer = daemonParts?.node?.registry.self().name;
    // A relay or a point's filler may also be an entry of the list.
    if (what === "neighbours") settingsListWire.settingsChanged();
    settingsListWire.list.changeSaid();
    if (computer !== undefined) void mossServer?.coreEvent({ type: "settings_changed", ts: Date.now(), computer, ids: [what] });
  };
  Object.assign(mossLaneHandlers, laneMethodHandlers(secretPrompts.methods(device => mayStartSessions(ownDevices?.get(device)), () => listChanged("secrets"))));
  // What MOSS's coding agent is told and noted, per project: the folders of the coding sessions on this environment.
  const projectTexts = new ProjectTexts({
    home: mossHome, memoryFolder: memoryDirOf, changed: () => listChanged("neighbours"),
    roots: async () => {
      const agents = daemonParts?.agents;
      if (agents === undefined) return [];
      const trees = [...new Set((daemonParts?.bots?.host.list({ kind: "coding" }) ?? []).sort((a, b) => b.updatedAt - a.updatedAt).flatMap((v) => (v.root === undefined ? [] : [v.root])))].slice(0, 300);
      return (await Promise.all(trees.map((root) => agents.manager.startRoot(root).catch(() => undefined)))).filter((r) => r !== undefined);
    },
  });
  Object.assign(mossLaneHandlers, laneMethodHandlers(projectTextMethods(projectTexts)));
  // What the person set up in another coding agent here, taken over on their word.
  let personInstall: PersonInstallDoor | undefined;
  let wrappedNames: () => string[] = () => [];
  const takeOver = new TakeOver({
    userHome: homedir(), sdkHome: join(mossHome, "sdk"), stagingDir: installStagingDir(mossHome), wrapped: () => wrappedNames(), reads: () => readRules(mossHome),
    install: async (source, o) => { if (personInstall === undefined) throw new ContractError("busy", "The plugins are still starting."); return personInstall(source, o); },
    instructions: () => projectTexts.read({}), setInstructions: (text) => projectTexts.set({}, text),
    denyRead: async (rule) => { setReadRule(mossHome, rule, true); listChanged("reads"); },
  });
  Object.assign(mossLaneHandlers, laneMethodHandlers(takeOverMethods(() => takeOver)));
  Object.assign(mossLaneHandlers, laneMethodHandlers(readRuleMethods({ home: mossHome, changed: () => listChanged("reads"), phoneLooks: (device) => settingsListWire.list.phoneLooks(device) })));
  let lastZone = personZone(settings);
  function refreshRoutineZone(): void {
    const next = personZone(settings);
    if (next === lastZone) return;
    lastZone = next;
    // The existing rescan moves cron timers without replaying the hours before arrival.
    void daemonParts?.bots?.routines?.rescan().catch(() => { /* regular scan follows */ });
    void daemonParts?.codeRoutines?.zoneChanged().catch(() => { /* regular scan follows */ });
  }
  settingsChangeListeners.add(refreshRoutineZone);
  settingsChangeListeners.add(() => settingsListWire.settingsChanged());
  settingsChangeListeners.add(() => void followLocalModel());
  void followLocalModel();
  Object.assign(mossLaneHandlers, laneMethodHandlers(settingsListMethods(() => settingsListWire.list, { path: dirs.settingsPath, self: () => daemonParts?.node?.registry.self().name ?? "" }, (taken) => { if (taken === newSessionKeyTaken) return; newSessionKeyTaken = taken; settingsListWire.settingsChanged(); })));
  // D: which plugins may notify the user (Settings), the user's own choice, read at each `notify.send`.
  Object.assign(mossLaneHandlers, laneMethodHandlers(notifyMuteMethods({ home: mossHome, changed: () => listChanged("mutes") })));
  // The person talking with one session aloud (`talks/service.ts`): kept here, sent by the plugin whose button they pressed.
  const talks = new Talks({
    on: () => settings?.talks?.enabled === true,
    computer: () => daemonParts?.node?.registry.self().name ?? "",
    session: (id) => daemonParts?.bots?.host.get(id),
    place: (view) => {
      const side = daemonParts?.bots, here = daemonParts?.node?.registry.self().name ?? "";
      return side === undefined ? here : placeOf(view, { here, runsElsewhere: (s) => side.host.runsElsewhere(s), botsRunHere: () => side.bots.botsRunHere(), botRunsOn: (bot) => side.bots.computerFor(bot) });
    },
    reachable: (computer) => daemonParts?.there?.linked(computer) === true, out: (computer) => daemonParts?.there?.out(computer) === true,
    mayTalk: (id) => grantsInForce(pluginHost?.registry.get(id)).includes("user.send"),
    // Where the session runs, as a typed message of the person's gets there (`session.send`).
    send: async (id, said) => {
      const side = daemonParts?.bots, there = daemonParts?.there;
      if (side === undefined) throw new ContractError("refused", "MOSS is still starting. Try again in a moment.");
      refuseWhileUpdating(updateGate);
      await there?.settled(id);
      const input = { ...said, device: said.device ?? liveDeviceId ?? "local", sentAt: Date.now() }, message = { text: said.text, clientMessageId: said.clientMessageId };
      const bot = side.host.get(id)?.kind === "bot" ? side.host.get(id)?.bot : undefined;
      if (bot !== undefined) return side.bots.sendUserTo(bot, input, message);
      const keeper = there?.keeper(id);
      return keeper === undefined ? side.host.sendUser(id, input) : there!.send(keeper, id, input, message);
    },
    log: (line) => console.error(line),
  });
  talks.watch((open, ended) => void mossServer?.coreEvent({ type: "talks_changed", ts: Date.now(), talks: open, on: talks.on, ...(ended !== undefined ? { ended } : {}) }));
  settingsChangeListeners.add(() => talks.look());
  Object.assign(mossLaneHandlers, talkMethods(() => talks, setTalks));
  Object.assign(mossLaneHandlers, phoneTalkMethods(talks, () => pluginHostForProxy()?.streams, () => {
    const registry = pluginHostForProxy()?.registry;
    return registry ? phoneSpeakers(registry) : [];
  }, (preferred, actual) => {
    const from = pluginNameOf(preferred), to = pluginNameOf(actual);
    void uiLanguage(mossHome).then(lang => engineNotices.add({
      kind: "phone-talk-fallback",
      text: lang.startsWith("ja") ? `${from} が応答しないため、スマートフォンの通話には ${to} を使います。`
        : `${from} isn't responding. ${to} is handling the phone call.`,
    })).catch(err => console.error("[talk] voice notice failed", err));
  }));
  Object.assign(mossLaneHandlers, phoneSimulatorMethods((id) => {
    const plugin = pluginHostForProxy();
    const view = daemonParts?.bots?.host.get(id);
    if (process.platform !== "darwin" || !plugin ||
        view?.kind !== "coding" || view.computer !== daemonParts?.node?.registry.self().name) return undefined;
    const offer = simulatorOffer(plugin.registry);
    if (!offer) return undefined;
    const { pluginId, handlers } = offer;
    const call = (handler: string, args: Record<string, unknown>) =>
      plugin.host.invoke({ pluginId, handler, ui: true, args, caller: { kind: "core" }, timeoutMs: 20_000 });
    return {
      pluginId, hub: plugin.streams, status: () => call(handlers.status, {}),
      input: (owner, input) => call(handlers.input, { owner, input }),
      open: (owner, udid) => call(handlers.open, { owner, udid }), close: (owner) => call(handlers.close, { owner }),
    };
  }));
  Object.assign(mossLaneHandlers, pluginPanelMethods({
    forSession: (id) => {
      const view = daemonParts?.bots?.host.get(id);
      return view?.kind !== "coding" || view.computer !== daemonParts?.node?.registry.self().name ? undefined : pluginHostForProxy()?.registry;
    },
    open: async (session, panel, viewport) => {
      const service = daemonParts?.browser?.service;
      if (service === undefined) throw new ContractError("refused", "This environment has no browser now.");
      return service.openPanel(session, panel, viewport);
    },
  }));
  // The engine's notices for the person (`notices.*`, the person's window alone) and the door the engine's own sources call.
  const engineNotices = new EngineNoticeStore({ home: mossHome, emit: (change) => void mossServer?.coreEvent({ type: "notice_changed", ...change }, { to: noticeAudience }), log: (line) => console.error(line) });
  Object.assign(mossLaneHandlers, laneMethodHandlers(noticeMethods({ store: engineNotices })));
  // What a bot can't say itself is behind the bell too, for as long as it lasts (`bots/warnings.ts`).
  const reached = () => endpointOfModel(setup.defaultModel() ?? "");
  const botWarnings = new BotWarnings({ notices: engineNotices, whenBack: (fn) => offline.whenBack(reached(), fn), noInternet: () => offline.none(reached()) });
  void botWarnings.start();
  // Tokens that waited for the keyring: the person is told once in a plain sentence, and it is taken away when the keyring answered (a
  // notice left by an earlier run goes at once if this run's tokens were read).
  const dropSecretsWaiting = () => { for (const n of engineNotices.list().notices) if (n.kind === "secrets-waiting") engineNotices.dismiss(n.id); };
  if (!tokenWait.waiting()) dropSecretsWaiting();
  // A bot's command waiting for the sandbox's Repair (Windows): one an engine left behind when it ended goes at the next start.
  const dropRepairWaiting = () => { for (const n of engineNotices.list().notices) if (n.kind === REPAIR_WAITING_KIND) engineNotices.dismiss(n.id); };
  dropRepairWaiting();
  if (process.platform === "win32") onCommandsWaitingForSetup((now) => { if (now) engineNotices.add({ kind: REPAIR_WAITING_KIND, text: REPAIR_WAITING_TEXT }); else dropRepairWaiting(); });
  tokenWait.attach({ say: (text) => void engineNotices.add({ kind: "secrets-waiting", text }), ended: dropSecretsWaiting });
  // Who belongs to the person, the main environment, what a plugin was given: a change the drive refuses is said, also one made by a card's yes that
  // nobody waits for, and the notice goes once it is saved after all.
  const UNSAVED_KIND = "devices-unsaved", unsavedFiles = new Set<string>();
  const dropUnsaved = (): void => { for (const n of engineNotices.list().notices) if (n.kind === UNSAVED_KIND) engineNotices.dismiss(n.id); };
  dropUnsaved();
  const stopUnsaved = watchUnsaved(({ path, waits }) => {
    { const rel = relative(mossHome, path); if (rel.startsWith("..") || isAbsolute(rel)) return; }
    if (waits) unsavedFiles.add(path); else unsavedFiles.delete(path);
    if (waits) engineNotices.add({ kind: UNSAVED_KIND, text: "A change to your devices or to what a plugin may use couldn't be saved here. Check this environment's disk: until it is saved, a restart brings back what was there before." });
    else if (unsavedFiles.size === 0) dropUnsaved();
  });
  // Windows (rule 8d's layer 1): an item of the home no bot may read that is a link (MOSS never follows it, so can't protect it), or
  // one its start couldn't make the person's alone, is told to the person.
  // A moved store's credential file the person can't change (an administrator's npm prefix): MOSS can't deny it to a command, so they are told, once per file.
  if (process.platform === "win32") onUndeniedCredential((path) => { engineNotices.add(undeniedCredentialNotice(path)); });
  if (process.platform === "win32") void homeItemsNoticesWin(mossHome).then((ns) => { for (const n of ns) engineNotices.add(n); }).catch(() => undefined);
  // And what a setup from before the local ports left (its filters closed): said once at each start, gone once Bash is set up again.
  if (process.platform === "win32") { try { windowsPortsNotice({ programData: process.env.ProgramData ?? null, ownerSid: currentUserSid(), sink: engineNotices, log: (line) => console.error(line) }); } catch { /* the notice is only a notice */ } }
  // The read rules the person wrote (fence/person-reads.ts): ONE reader for the daemon, read at each use; the bots, their agents,
  // the tree holder and the fenced processes all take it. What can't be held is told to the person once (the notices).
  const personReads = livePersonReads({ mossHome, userHome: opts.parts?.userHome ?? homedir(), tell: (notice) => void engineNotices.add(notice) });
  personReadsLate = personReads;
  // Windows: every command but a coding session's is held to the same rules (the fence reads them at each command).
  if (process.platform === "win32") setSharedPersonReads(() => { try { return personReads(); } catch { return undefined; } });
  // The user's look at what this computer's app draws (`moss-core app screenshot`): the app's own capture of its windows.
  const appDoors = {
    connections: () => mossServer?.connections() ?? [],
    // lane HS: the window runs no pages while a background host owns the screen.
    hostOwnsScreen: () => hostOwnsScreen(hostSupervision?.supervisor.status().state),
    ask: (conn: Parameters<MossServer["ask"]>[0], method: string, params: unknown, ms: number) => mossServer === undefined ? Promise.reject(new Error("the daemon's endpoint isn't open")) : mossServer.ask(conn, method, params, ms),
  };
  mossLaneHandlers["app.capture"] = appCaptureHandler(appDoors);
  // ...and moves it to a place by the route its own sidebar uses (`moss-core app open`, `app where`).
  Object.assign(mossLaneHandlers, appOpenHandlers(appDoors));
  // This computer's app, for the desktop notifier's door (`app.notify`): every app connection here, none remote.
  const desktopPort = new LeftNotices({ home: mossHome, clock: new SystemClock(), log: (line) => console.error(line), desktop: {
    notify: (params) => {
      // One program shows it: the background host while it runs, else the window that takes its place.
      const host = hostSupervision?.door.hostConn();
      const apps = host !== undefined ? [host] : (mossServer?.connections() ?? []).filter((c) => c.role === "app");
      // The program that shows it says its words in the person's language.
      const told = alertOf(params.title, params.body), alert = told === undefined ? params : { ...params, told };
      for (const c of apps) c.send("app.notify", alert);
      return apps.length > 0;
    },
    close: (id) => {
      const apps = (mossServer?.connections() ?? []).filter((x) => x.role === "app");
      for (const c of apps) c.send("app.notify.close", id === undefined ? {} : { id });
      // (MOSS's own window shows none of these.)
      return apps.some((c) => c.surface !== "moss");
    },
  } });
  let notifyService: NotifyService | undefined;
  /** The core's own notices, made with the bot side: what an agent's `NotifyPerson` goes through. */
  let coreNotices: CoreNotices | undefined;
  let looseCards: LooseCards | undefined;
  /** What this computer's desktop tells the person of coding sessions, made with them. */
  let deskNotices: DeskNotices | undefined;
  /** Whether this desktop tells the person of their bots now, while they are at it. */
  let botsTold: (() => Promise<boolean>) | undefined;
  /** `Suggest`: what an agent or a bot finds and proposes to the person (`registry/suggest.ts`), once the registry is open. */
  let suggestions: Suggestions | undefined, partConnects: PartConnects | undefined;
  // Picked files (`plugin.grant.*`, lane G's pickers): served from the start, not through the registry's late-bound
  // names (`PLUGIN_METHOD_NAMES`), which these were missing from in 14c (main read the -32601 as "the core keeps no
  // grants yet"). A pick before the registry opens is refused as "still opening" (`installed` above).
  Object.assign(mossLaneHandlers, laneMethodHandlers(pluginGrantMethods(pluginGrants)));
  Object.assign(mossLaneHandlers, laneMethodHandlers(Object.fromEntries(PLUGIN_METHOD_NAMES.map((name) => [name,
    async (params: unknown, ctx: MethodContext) => {
      const h = pluginMethods[name];
      if (h === undefined && opts.pluginsOpenAnswerDelayMs !== undefined && opts.pluginsOpenAnswerDelayMs > 0) await new Promise((r) => setTimeout(r, opts.pluginsOpenAnswerDelayMs));
      return h !== undefined ? h(params, ctx) : beforePluginsOpen(name);
    }]))));
  // B: `command.run` once the daemon has lane B's registry and host; each call's args are checked first.
  if (opts.modelPluginHost !== undefined) {
    Object.assign(mossLaneHandlers, laneMethodHandlers(commandMethods({ registry: opts.modelPluginHost.registry, host: opts.modelPluginHost.host, peerRunsBot })));
  }
  // This device's id is its link key's (H-M1): the one the links below load from the same store. A store that is
  // still locked (a keyring locked at the login screen) can't give it yet: the hello carries a stand-in id, stable per
  // home, and the links wait for the store to unlock (below). The boot never waits on it.
  let liveDeviceId = createDeviceHash("sha256").update(`moss-local-device\0${dirs.home}`).digest("hex").slice(0, 32);
  const loadDeviceId = async (): Promise<boolean> => {
    try {
      // The boot and its retries only read the keyring's state: a prompt is the first USE's to raise (`keyring-ask.ts`), never the start's.
      // (A computer that was removed gets its new key here, before anything reads the old one.)
      await asRecheck(() => takeNewKey({ home: dirs.home, store: contractSecrets, log: (line) => console.error(line) }));
      liveDeviceId = (await asRecheck(() => DeviceKey.loadOrCreate(contractSecrets))).id;
      return true;
    } catch (err) {
      console.error(`[links] this device's key can't be read yet (${(err as Error).message}): its links start once the secret store answers`);
      return false;
    }
  };
  const keyLoaded = await loadDeviceId();
  // The daemon integration: links, then node and bot side, in the background (below); `pair.quit{handOver}` and the
  // stop reach them through these.
  let daemonLinks: DaemonLinks | undefined;
  // The person's API keys on his paired computers (lead L12's key sync): started once the links are up, closed before
  // them. `keyOrigins` is where each synced key's value came from, for the credential rows; it answers "here" until
  // the sync is up. (Lane KS2's sign-in stream starts beside `keySync`, from `startKeySync`'s deps below.)
  let keySync: KeySync | undefined;
  /** Which plugin secrets are oauth-pkce sign-ins (the renewal's `handles`), once the plugins are up; until then every
   *  plugin secret counts as one, so none is synced as a key. */
  let pluginSignIns: ((pluginId: string, name: string) => boolean) | undefined;
  // B-M2: the daemon's one plugin host, over the plugin registry: lane A's consumers (the model plugins, the bots' hooks and
  // host MCP servers) take `pluginHost.host`, `.registry` and `.pluginSecrets`.
  let pluginHost: DaemonPluginHost | undefined;
  // A replaced or removed key, wherever it was changed: the connections open with it close.
  const replacedKeys = watchReplacedKeys({
    named: secrets, plugins: contractSecrets, sessions: embeddedSessions, host: () => pluginHost?.host,
    renewed: (pluginId, name) => pluginSignIns?.(pluginId, name) ?? true, log: (line) => console.error(line),
  });
  /** A plugin's oauth-pkce renewal on this computer, once the plugins are up: the sign-in sync's router runs it where
   *  this computer renews the sign-in. */
  let pluginRenewHere: ((pluginId: string, secret: string) => Promise<"renewed" | "none" | "refused" | "failed">) | undefined;
  const keyOrigins = lateKeyOrigins(() => keySync?.origins);
  // The person's settings, plugin settings and plugin stores on his paired computers (lead L12's settings sync): started
  // once the links and the plugin host are both up, closed before the plugin host.
  let settingsSync: SettingsSync | undefined;
  /** The person's session icons (`session.setIcon`): the bot side's host shows them on every view, and the icons' own record stream (sync/icons.ts) carries them to the other computers. */
  const sessionIcons = new SessionIcons(sessionIconsPath(mossHome));
  /** The icons' own record stream (sync/icons.ts): it needs the links only, and never shares a cap with the settings'. */
  let iconSync: IconSync | undefined;
  /** What the person says about their projects (`projects.edit`), and its own record stream (projects/sync.ts). */
  const projectStore = new ProjectStore(projectsPath(mossHome));
  let projectSync: ProjectSync | undefined;
  let projectSyncStarting = false;
  let iconSyncStarting = false;
  let settingsSyncStarting = false;
  /** Stops the announcing of origin changes to the sign-in rows (below, where the plugin sign-ins are made). */
  let stopOriginAnnounce: (() => void) | undefined;
  // The person's plugin list on his paired computers (lead L12, lane KS3, `sync/plugins.ts`): started once the links and
  // the plugin registry are both up, in the background, closed before the links. A record that arrives is never an OK
  // here: what it installs lands found, behind this computer's own OK card.
  let pluginListSync: PluginListSync | undefined;
  /** The record bots' definitions on the person's computers (sync/bots.ts): started in the background once the bot side is
   *  up (its record store lives there), stopped before the bot side closes. */
  let botSync: BotSync | undefined;
  /** A synced delete removes the plugin here as `plugin.remove` does, its data kept: set once the plugins are up. */
  let pluginSyncRemove: ((id: string) => Promise<void>) | undefined;
  /** The names of the person's computers (the synced list's own rule, `isSyncComputer`), this one included, as the folder
   *  tree has them. */
  const ownComputerNames = (): string[] =>
    syncComputerNames(ownDevices?.list() ?? []);
  /** Whether a paired computer is the one that runs a bot (its tree name, as the links' registry has it, against the bot
   *  side's placement): a call from it for that bot may run the bot's own commands (`registry/commands.ts`). */
  function peerRunsBot(device: string, bot: string): boolean {
    const where = daemonParts?.bots?.bots.computerFor(bot);
    const named = daemonLinks?.links?.registry.get(device);
    // A computer running an engine only: a paired phone or browser that named itself like a computer never passes.
    return where !== undefined && named !== undefined && named.revokedAt === undefined && named.runsCore === true && (named.computer ?? named.name) === where;
  }
  let daemonParts: DaemonParts | undefined;
  // Whom a session may write to through its plugins (`session.contacts`): the bots' and the agents' tools and the approvals read the one.
  let attachedAway: (session: string) => boolean = () => false;
  const pluginContacts = new PluginContacts({
    registry: () => partsRegistry?.registry,
    session: (id) => {
      const host = daemonParts?.bots?.host;
      return host === undefined || host.runsElsewhere(id) ? undefined : servedSession(host, id);
    },
    attachedElsewhere: (id) => attachedAway(id),
    call: async (e, method, args, o) => {
      if (pluginHost === undefined) throw new Error("the plugins aren't running yet");
      return pluginHost.host.invoke({ pluginId: e.plugin, handler: e.handler, method, args, caller: { kind: "core" }, session: o.session, timeoutMs: o.timeoutMs });
    },
  });
  // From here on: what the list reads exists.
  localModelMoved = () => settingsListWire.heard("local_model_changed");
  /** MOSS's own tools of a bot's conversation, as the approval check knows them. */
  let ownToolsOf: ((ctx: BotSessionContext) => string[]) | undefined;
  /** A MOSS or MOSS Code window said hello this run: this computer is a desktop for agents (`computers/environment-kind.ts`), told to
   *  the computer node once it is up. */
  let windowSeen = false;
  /** Takes the screen's viewer doors away again (the stop of the parts). */
  let offScreenDoors: (() => void) | undefined;
  // Lane J (J-M2, on B's #376): the user's yes to a plugin's OK card here ticks its local MCP servers on this computer.
  // One answered before the computer node is up waits for it (`flush` after the node starts).
  const okTicks = pluginOkTicks(() => daemonParts?.node, (line) => console.error(line));
  // The daemon's one broker, for what starts before it: the plugin registry opens first, and its OK cards (a found
  // plugin's, an install's) ask on the broker once the parts are up, or are refused if they started without one.
  let partsBrokerSettled: (b: MossApprovalBroker | undefined) => void = () => {};
  const partsBroker = new Promise<MossApprovalBroker | undefined>((resolve) => { partsBrokerSettled = resolve; });
  const pluginsBroker = lateApprovalBroker(partsBroker);
  /** A bot's commands that wait for the person without holding its turn (bots/deferred-commands.ts): made with the bots'
   *  approval check, raised again at each start, withdrawn with the bot or its conversation. */
  let waitingCommands: DeferredCommands | undefined;
  let selfUpdate: SelfUpdate | undefined;
  // Lane D's app methods: the archive of the previous app's sessions (this home's own store, read-only), and the user's
  // own apps' plan readings (the usage service's readers), named for this computer as the tree names it.
  Object.assign(mossLaneHandlers, laneMethodHandlers({
    ...archiveMethods({ store }),
    ...(usage === undefined ? {} : usagePlansMethods({ readers: usage.service, computer: () => daemonParts?.node?.registry.self().name ?? (computerNameFor(defaultDeviceName(machineName())) || "this-computer") })),
  }));
  // M-M2: `update.status` and `update.apply` join the lanes' handlers (one map: the links, node and bot side add theirs).
  Object.assign(mossLaneHandlers, updateHandlers({
    gate: updateGate, current: CORE_VERSION, self: () => selfUpdate, log: (line) => console.error(line),
    channel: () => readInstallMarker(dirs.home, process.execPath)?.channel ?? "latest",
  }));
  Object.assign(mossLaneHandlers, unsavedHoldHandlers(unsavedHolds));
  // RL: one release for everything (spec §3.1). The engine's release, the apps' records, `release.status|bring|record`, and the
  // restart a swap ends in. A test build may stamp the engine's release (`MOSS_TEST_ENGINE_RELEASE`) so the acceptance can
  // run a "newer app" and an "older app" against it; a release build never reads it.
  const stampedRelease = typeof __MOSS_TEST_BUILD__ === "string" ? SemverVersion.safeParse(process.env.MOSS_TEST_ENGINE_RELEASE).data : undefined;
  const engineRelease = stampedRelease ?? CORE_VERSION;
  const releaseProfile = resolveMossProfile();
  const releasePolicy = {
    platform: process.platform, profile: releaseProfile,
    developerId: process.platform === "darwin" && appPeerRequirement(releaseProfile).includes(DEVELOPER_ID_CLAUSES),
    records: () => releaseHome.apps(),
    // A test build only (never a release build): the acceptance run's stand-in engine carries no signature, so it may stand in for the
    // code requirement; the `--version` check still runs on it. `MOSS_TEST_ENGINE_COPY_CHECK=pass`.
    ...(typeof __MOSS_TEST_BUILD__ === "string" && process.env.MOSS_TEST_ENGINE_COPY_CHECK === "pass" ? { check: () => true } : {}),
  };
  /** How long an update's swap waits for the programs of placed folders to exit: their stop's grace (then a kill) and a little more. */
  const PLACED_STOP_BOUND_MS = SERVER_STOP_GRACE_MS + 3_000;
  const releaseHome: EngineReleaseHome = new EngineReleaseHome({
    home: dirs.home, engine: engineRelease, clock: new SystemClock(), place: defaultPlace(dirs.home, releasePolicy, async () => {
      // Right before the renames, once the new set is staged and checked: what runs from a placed folder of the tree stops (Windows
      // can't rename a folder that holds a running program), bounded; a rename that still fails leaves the old tree in use, and
      // the servers stopped here start again from it (the answer is the step's undo).
      return (await pluginHost?.stopPlaced(PLACED_STOP_BOUND_MS))?.restart;
    }), log: (line) => console.error(line),
  });
  let releaseRestartNow: () => void = () => {};
  const releaseRestart = new Promise<void>((resolve) => { releaseRestartNow = resolve; });
  // This computer was removed: its new key comes with a restart (devices/new-key.ts), as soon as nothing runs here.
  let restartsForKey: AbortController | undefined;
  const restartForNewKey = (): void => {
    if (restartsForKey !== undefined || partsStopping) return;
    const ctl = restartsForKey = new AbortController();
    console.error("[devices] this environment was removed from the person's devices: it restarts for a new key once nothing runs here");
    void (async () => {
      // What a pairing that was turned away says reaches the person first.
      await new Promise((r) => setTimeout(r, NEW_KEY_RESTART_AFTER_MS));
      // The copies of the others' keys go before the new key is there. What can't go now (a locked store) is on the drive, and goes at the next start.
      const owes = (): boolean => keySync?.owes ?? (copiesOwed(dirs.home, "keys") !== undefined || copiesOwed(dirs.home, "signIns") !== undefined);
      for (const until = Date.now() + COPIES_GO_WITHIN_MS; owes() && Date.now() < until && !ctl.signal.aborted;) await new Promise((r) => setTimeout(r, 100));
      for (;;) {
        await updateGate.whenIdle(1_000, ctl.signal);
        if (await updateGate.closeForRestart()) return releaseRestartNow();
      }
    })().catch(() => undefined);
  };
  const releaseService = new ReleaseService({
    home: releaseHome, engine: { release: engineRelease, ...(ENGINE_BUILD !== undefined ? { build: ENGINE_BUILD } : {}), path: process.execPath,
      ...engineAbout({ ...(ENGINE_BUILD !== undefined ? { build: ENGINE_BUILD } : {}), env: process.env, devCopy: isDevCopy(process.env, resolveMossProfile(), DIST_BUILD), binary: process.execPath }) }, gate: updateGate, policy: releasePolicy, homeDir: dirs.home,
    // lane HS: the background host's supervisor: stopped for the swap, and started again after one that failed.
    host: { stop: (reason) => hostSupervision?.supervisor.stop(reason), boot: async () => hostSupervision?.boot(),
      running: () => { const s = hostSupervision?.supervisor.status().state; return s === "running" || s === "starting" || s === "safe-mode"; } },
    emit: (event) => void mossServer?.coreEvent({ ...event }), restart: () => releaseRestartNow(), log: (line) => console.error(line),
  });
  Object.assign(mossLaneHandlers, releaseHandlers(releaseService, { error: (code, message) => new MossRpcError(code, message) }));
  const enforceRelease = opts.enforceRelease ?? (DIST_BUILD || stampedRelease !== undefined);
  // Lane C's cards and lane K's agent.* methods: the broker and the agents come up with the parts (below) and go with
  // them, so each call reads them then; until they are up, and after they stop, a call is told to try again.
  // Settings' Tools tab: always allow / ask / always block per plugin tool (one store with the connector permissions, read live by
  // the same floor), and the card rules saved for single bots, which the user takes back there.
  // The tool setting (off / on demand / always on, spec §6.7) beside it, one store: `PluginMcp` reads it for what a model is
  // offered, the approval check for a call to a tool turned off, and the rows below for Settings.
  const toolSettings = new EngineToolSettings({
    read: () => settings,
    load: () => loadSettings(dirs.settingsPath),
    save: (next) => { saveSettings(dirs.settingsPath, next); connectorPermissions.noteWritten(next); },
    listing: () => pluginMcp?.toolListing() ?? [],
    emit: (event) => void mossServer?.coreEvent({ ...event }),
  });
  const loadsForgotten = new LoadsForgotten();
  toolSettings.watch((row) => loadsForgotten.set(row));
  // The retired Browser tool's permission carries onto OpenSky's js tool, shown there from now on.
  const migratedBrowserPermission = migrateBrowserPermission(loadSettings(dirs.settingsPath));
  if (migratedBrowserPermission !== undefined) {
    saveSettings(dirs.settingsPath, migratedBrowserPermission);
    connectorPermissions.noteWritten(migratedBrowserPermission);
    toolSettings.noteWritten(migratedBrowserPermission);
  }
  Object.assign(mossLaneHandlers, laneMethodHandlers(toolPermissionMethods({
    listing: () => pluginMcp?.toolListing() ?? [],
    unconnected: () => connectorsWithoutTools(partsRegistry?.registry.list() ?? [], pluginMcp?.toolListing() ?? []),
    toolSettings,
    pluginName: (id) => { const n = partsRegistry?.registry.get(id)?.name; return typeof n === "string" ? n : undefined; },
    loadSettings: () => loadSettings(dirs.settingsPath),
    saveSettings: (next) => { saveSettings(dirs.settingsPath, next); connectorPermissions.noteWritten(next); },
    savedFor: (hash) => daemonParts?.broker?.savedFor(hash) ?? [],
    forgetSaved: (hash, bot) => daemonParts?.broker?.forgetSaved(hash, bot) ?? 0,
  })));
  // Lane RT: a card is answered from where the router placed it, and computer use is read at the answer itself.
  // `agent.options` and `agent.recent` (lane CA, spec revision 20, §9.5): what a person starts a session with before one
  // exists (MOSS's coding agent: the models they can run now and their default; an ACP agent: unknown until it starts) and
  // what they started last, kept in one small file under the run folder.
  const startOptions = new EngineAgentStartOptions({
    source: (id) => {
      const b = daemonParts?.agents?.backends().find((x) => x.id === id);
      return b === undefined || b.userStartable === false ? undefined : id === MOSS_CODE_ID ? { from: "catalog" } : { from: "listed" };
    },
    // An ACP agent's own models (lane MS): its plugin's declared list, else what a session of it reported.
    listed: async (id) => {
      const b = daemonParts?.agents?.backends().find((x) => x.id === id);
      const got = b === undefined ? undefined : await daemonParts?.agents?.lists.get(b);
      return got === undefined ? undefined : { source: got.source, models: got.models };
    },
    catalog: async () => {
      const models = catalogModelListings(activeCatalog(), await signedInNow()).filter((m) => m.signedIn).slice(0, 1_000)
        .map((m) => ({ id: m.id, name: m.name, efforts: m.efforts ?? [], ...(m.defaultEffort !== undefined ? { defaultEffort: m.defaultEffort } : {}), ...(m.variantOf !== undefined ? { variantOf: m.variantOf } : {}), ...(m.endsOn !== undefined ? { endsOn: m.endsOn } : {}) }));
      const model = setup.defaultModel();
      return { models, ...(model !== undefined && models.some((m) => m.id === model) ? { default: { model, ...(setup.state().default?.effort !== undefined ? { effort: setup.state().default!.effort! } : {}) } } : {}) };
    },
    store: FileRecentStore.in(mossHome),
  });
  const backendLooks = new BackendLooks({
    get registry() { return partsRegistry?.registry ?? { entries: () => [], get: () => undefined }; },
    icons: new EngineBackendIcons(),
    core: { [MOSS_CODE_ID]: { color: MOSS_CODE_COLOR, icon: MOSS_CODE_ICON, iconDark: MOSS_CODE_ICON_DARK } },
    log: (line) => console.error(`[agents] ${line}`),
  });
  /** What a session's move needs on both sides of the door. */
  const moving = {
    movedBy: new Map<string, string>(), moves: () => daemonParts?.moves,
    followed: (made: unknown, computer: string) => { const f = daemonParts?.followed; if (f === undefined) throw new ContractError("refused", "MOSS isn't ready for this yet. Try again in a moment."); return f(made, computer); },
  };
  const agentCalls = lateAgentMethods(() => daemonParts?.agents, {
    // The same pending listings a turn asks for. Don't hold up the window's answer.
    preparingStart: () => { setImmediate(() => pluginMcp?.requestListings()); },
    // A user's call made on this computer (the app or the terminal here) is this computer's device.
    localDevice: () => liveDeviceId,
    // A paired phone starts a session here only while its record says it is a phone with an answer key (and not revoked).
    phoneMayStart: (device) => mayStartSessions(ownDevices?.get(device)),
    phoneChats: () => daemonParts?.bots?.privateChats,
    startOptions,
    looks: (ids) => backendLooks.ofAll(ids),
    definitions: () => daemonParts?.agentDefinitions?.() ?? [],
    // `agent.start` with a definition: one that reaches a code session on that backend, as the session's Glossary lists it.
    definition: (name, backend) => {
      const registry = partsRegistry?.registry;
      return registry === undefined ? undefined : agentDefinitionOf(registry, name, (pluginId, entryScope) => partsServe(registry, pluginId, { kind: "coding", backend }, entryScope));
    },
    place: () => daemonParts?.place,
    besides: () => daemonParts?.besides,
    there: () => daemonParts?.there,
    startThere: () => daemonParts?.startThere,
    finishProject: (id) => { const p = daemonParts?.projects; return p === undefined ? Promise.reject(new ContractError("refused", "MOSS isn't ready for projects yet. Try again in a moment.")) : p.finish(id); },
    session: (id) => daemonParts?.bots?.host.get(id),
    ...moving,
  });
  /** The person's start, made by the engine for a session of theirs whose agent asked: on whichever environment it names, through the one door. */
  const startFor = (params: Record<string, unknown>, more: Pick<MethodContext, "by" | "named" | "copyOf">): Promise<{ session: string }> => {
    const caller = { kind: "user", client: "app" } as const, name = AGENTS_METHODS.agentStart.name;
    // (One that begins with a conversation is made where that is: here, or it is refused.)
    if (more.copyOf !== undefined) return agentCalls[name]!(params, { caller, ...more }) as Promise<{ session: string }>;
    return oneDoor.through(name, params, caller, () => agentCalls[name]!(params, { caller, ...more }), more) as Promise<{ session: string }>;
  };
  // The sessions agents propose: started as the person's own, on the environment that keeps the session they were proposed in.
  const proposals = new SessionProposals({
    host: () => daemonParts?.bots?.host,
    start: ({ title, copyOf, ...params }, task) => startFor({ ...params, prompt: task }, { named: title === undefined ? {} : { title }, ...(copyOf === undefined ? {} : { copyOf }) }),
  });
  Object.assign(mossLaneHandlers, laneMethodHandlers(proposalMethods(proposals, (device) => mayStartSessions(ownDevices?.get(device)))));
  Object.assign(mossLaneHandlers, laneMethodHandlers(projectMethods(() => daemonParts?.projects)));
  Object.assign(mossLaneHandlers, laneMethodHandlers(codeRoutineMethods(() => daemonParts?.codeRoutines)));
  Object.assign(mossLaneHandlers, mcpAppMethods(() => mcpApps, async ({ server, tool, uri }) => {
    if (pluginMcp === undefined) throw new ContractError("not_found", "the connectors aren't running here yet");
    return pluginMcp.readUi(server, tool, uri, { kind: "user", client: "app" });
  }));
  Object.assign(mossLaneHandlers, cardMethods(() => daemonParts?.cards ?? daemonParts?.broker, (pluginId) => grantsInForce(partsRegistry?.registry.get(pluginId)), {
    log: (line) => console.error(`[approvals] ${line}`),
    press: (conn, id) => (mossServer === undefined ? "MOSS isn't taking answers yet" : cardPressGate(mossServer.surfaces, conn.connId, id)),
    acting: () => computerUse?.anyActing() ?? false,
  }), laneMethodHandlers(agentCalls));
  Object.assign(mossLaneHandlers, laneMethodHandlers(reviewerMethods(() => bashReviewer)));
  const mossTokens = new MossTokens({ ...(pairSide ? { appToken: pairSide.appToken } : {}), verifyCli: (t) => authority.verify("harness", t) });
  const movesThere = movedThere(moving);
  // (What the environment that shows a page or a screen can't see: how the phone is linked to this one.)
  const viewersLink = (caller: { device?: string }) => (daemonLinks?.links?.transport.links().some((l) => l.up && l.peer === caller.device && l.path === "relay") === true ? { relayed: true } : {});
  const oneDoor = new OneDoor({ done: { ...startedThere({ startOptions, there: () => daemonParts?.there }), ...movesThere.done, [SETTINGS_LIST_METHODS.settingsSet.name]: ({ computer }) => settingsListWire.list.changedThere(computer), [SESSIONS_METHODS.sessionInterrupt.name]: ({ params, answer }) => { atWork.stopped(String(params["id"]), true); return answer; } }, where: { ...movesThere.where, [SESSIONS_METHODS.sessionInterrupt.name]: (id, keeper) => keeper ?? atWork.where(id), ...pagesWhere(() => daemonParts?.there) },
    failed: { [SESSIONS_METHODS.sessionInterrupt.name]: ({ params }) => atWork.stopped(String(params["id"]), false) }, listed: (id) => daemonParts?.bots?.host.get(id) !== undefined, along: { [AGENTS_METHODS.agentFolders.name]: () => ({ recent: recentFolders({ startOptions }) }), [BROWSER_METHODS.browserStream.name]: viewersLink, [SCREEN_METHODS.screenWatch.name]: viewersLink }, there: () => daemonParts?.there, library: () => daemonParts?.keptFiles?.keeper(), environment: (word) => (word === ownDevices?.self().id ? undefined : ownDevices?.get(word)?.computer), routineHere: (id) => daemonParts?.bots?.routines?.get(id) !== undefined, projectAt: (id) => daemonParts?.projects?.at(id),
    routines: { read: () => readJsonFile(join(mossHome, "devices", "routines-there.json")), write: (lists) => writeJsonFile(join(mossHome, "devices", "routines-there.json"), lists) }, log: (line) => console.error(line), phoneMay: (device) => mayStartSessions(ownDevices?.get(device)) });
  // The sidebar can already show the restored sessions when the agents are still
  // starting. Wait before routing so the requested environment is known, too.
  const startPage = new Set<string>([AGENTS_METHODS.agentRecent.name, AGENTS_METHODS.agentBackends.name,
    AGENTS_METHODS.agentFolders.name, AGENTS_METHODS.agentOptions.name, AGENTS_METHODS.agentStart.name]);
  let preparing = false;
  mossServer = createMossServer({
    handlers: mossLaneHandlers, door: async (method, params, caller, here, more) => {
      if (daemonParts === undefined && caller.kind === "user" && caller.client === "app" && startPage.has(method)) {
        const ready = Promise.race([partsStart.promise, lateDoors()]);
        // On Windows a press can beat even the first listing. Bring the tools
        // forward while the page opens, including those still joining the line.
        if (process.platform === "win32" && !preparing && (method === AGENTS_METHODS.agentRecent.name || method === AGENTS_METHODS.agentStart.name)) {
          preparing = true;
          starts.askUntil(id => id.startsWith("mcp:"), ready);
          void ready.then(() => { preparing = false; });
        }
        await ready;
      }
      return oneDoor.through(method, params, caller, here, more);
    },
    // lane HS: a code window mounts the screen too only while no background host owns it.
    hostOwnsScreen: () => hostOwnsScreen(hostSupervision?.supervisor.status().state),
    // The dev copy (dev-copy.ts) draws nothing beside its windows but by its own host, as for a host the engine gave up on.
    hostGaveUp: () => isDevCopy(process.env, resolveMossProfile(), DIST_BUILD) || hostSupervision?.supervisor.status().gaveUp === true,
    windowConnected: () => { windowSeen = true; daemonParts?.node?.appConnected(); },
    pagesProgramChanged: () => daemonParts?.browser?.service.pagesProgramChanged(),
    lateDoors,
    restoredList: { ready: restoredList.promise, current: () => listWhileStarting },
    codeAgent: agentDoors.codeAgent,
    bridge: agentDoors.bridge,
    tokens: mossTokens,
    processes: sessionProcesses,
    serverVersion: CORE_VERSION,
    // What the engine serves that a client asks about before relying on it (`app.unsavedHold`): an older engine lists none.
    features: [UNSAVED_HOLD_FEATURE, SETTINGS_LIST_FEATURE, SETTINGS_SECRET_FEATURE, PRIVATE_CHATS_FEATURE, ...profileFeatures()],
    // `app.openIn` to a program that isn't running (lane CA, spec revision 20, §9.5): the way the engine already starts an app (the
    // home's app records, through the OS). A test's engine passes its own (`opts.launchProgram`: the acceptance run's leaves a marker
    // and starts its own app from source); a test never starts a real app.
    ...(opts.openInStartMs !== undefined ? { openInStartMs: opts.openInStartMs } : {}),
    launchProgram: opts.launchProgram ?? (async (program) => {
      await launchApp({ home: mossHome, os: process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux", run: bunRunner, log: (line) => console.error(line) }, program);
    }),
    release: releaseHome,
    enforceRelease,
    get deviceId() { return liveDeviceId; },
    // The sign-ins this computer renews go first (also when this computer isn't the main and the lease isn't its own).
    handOver: async () => {
      await signInSync?.router.handOver().catch(() => undefined);
      await daemonLinks?.handOver();
    },
    // The link sidecar (lane H): the one local process whose hello may be `remote`, `web` or `peer`.
    linkPid: () => daemonLinks?.links?.sidecarPid(),
    // A phone's connection is labelled `ios` or `android` from the OS its pairing recorded.
    deviceOs: (device) => ownDevices?.get(device)?.os,
    ...(pairSide ? { pair: pairSide.pair, appToken: pairSide.appToken } : {}),
    endpoint: dirs.socketPath,
    ...(opts.appPeer !== undefined ? { appPeer: opts.appPeer } : {}),
    ...(opts.heartbeatTimeoutMs !== undefined ? { heartbeat: { timeoutMs: opts.heartbeatTimeoutMs } } : {}),
    computerUse: {
      acting: () => Promise.resolve({ running: computerUse?.anyActing() ?? false, session: computerUse?.anyActing() === true ? "s_cu" : undefined }),
    },
    log: (line) => console.error(line),
    acceptUpdateExit: () => acceptUpdateExit(updateGate),
    appQuits: (conn, closed) => hostSupervision?.appQuits(conn, closed),
    codeQuitting: async () => { await pluginHost?.preview?.quit(); },
    // B: a plugin's granted capabilities, for the core events that need one (its OK's, from the registry).
    // What the plugin may use now, as its host half would (none while it is off, stopped, blocked or waiting for its OK).
    pluginCapabilities: (pluginId) => grantsInForce(partsRegistry?.registry.get(pluginId)),
    // The kind of a session (code or bot), for a plugin's read by kind (`session.*`, §3.6).
    sessionKind: (id) => { const v = daemonParts?.bots?.host.get(id); return v === undefined ? undefined : dataKindOfSession(v); },
    pluginRunning: (pluginId) => { const r = partsRegistry?.registry.get(pluginId); return r !== undefined && r.enabled && RUNNING_STATES.has(r.state); },
  });
  // G1: every core event that says a listed value may have changed builds this environment's settings list again.
  {
    const send = mossServer.coreEvent.bind(mossServer);
    mossServer.coreEvent = (event, eventOpts) => {
      try { settingsListWire.heard(event.type, event.type === "plugin_settings_changed" ? event.pluginId : event.id); } catch { /* the list's look is never the event's business */ }
      if (event.type === "plugin_settings_changed" || event.type === "plugin_changed" || event.type === "plugin_removed") {
        try { daemonParts?.bots?.bots.records?.portraitsMayHaveChanged?.(); } catch { /* the bots keep the pictures they had */ }
      }
      // Told to every window, plugin and phone that listens; named by its type, a fixed set.
      return blocking(`core event: ${event.type} told`, () => send(event, eventOpts));
    };
  }
  const server: IpcServer = startIpcServer({
    // Where each synced key came from, for `credential.list`'s rows (lead L12).
    keyOrigins,
    // The bots' view of the stored keys, refreshed at once on `credential.set` and the sign-in doors.
    credentialChanged: async (provider) => { replacedKeys.replaced(provider); await botKeys?.refresh(); if (settings) await setup.refresh(); },
    // `credential.remove`, the person's own act: a default model on that provider is replaced or taken away.
    credentialRemoved: async (provider) => { if (settings) await setup.providerRemoved(provider); },
    mossConnections: mossServer,
    socketPath: dirs.socketPath,
    serverVersion: CORE_VERSION,
    cowork: coworkService,
    coworkEvents,
    tokens: authority,
    store,
    hub,
    engine: signals,
    agents: childrenRpc,
    // session-activity-hygiene T8: fills the `activityDeriver` holder above with THE derivation the
    // server stamps `session.list` with, so dispatch's `list_sessions` answers with the same state
    // this daemon serves everywhere else — including the two signals (post-turn grace, >24h
    // demotion) that exist only inside the server's own enforcement scope.
    onActivityDeriver: (derive) => { activityDeriver = derive; },
    onSignalsDeriver: (derive) => { signalsDeriver = derive; },
    // Dispatch's `session_spawn` mints its children through `session.create`'s own transaction.
    onSessionCreator: (create) => { sessionCreator = create; },
    broker: approvalBroker,
    elicitations: elicitationBroker,
    // SP-approvals Task 5: the SAME PermissionRules instance the engine's ask-policy rule-consult
    // path reads (hoisted above, assigned inside the `if (agentProvider)` gate) — lets
    // `approval.respond`'s optionId-driven rule persistence share one mtime cache rather than a
    // second, independently-stale instance. `undefined` on a no-agentProvider daemon (no engine,
    // so no approval flow could ever produce a rule-bearing optionId to persist in the first
    // place) — same typed-no-op precedent as `registry`/`mcp` elsewhere in this options object.
    permissionRules,
    // Review I2 (lane B): the daemon's own record of "in this project" approvals — the SAME instance
    // the session drivers' saved-rules reader applies.
    dirs: sessionDirs,
    trust: trustStore,
    bg: bgRegistry,
    skills: skillStore,
    plugins: pluginStore,
    // Phase 4d-ii Task 2: lets the plugin-lifecycle RPCs (plugins.install/plugin.enable/disable/
    // remove/setConsent) read+write settings.json and the plugins directory directly, and re-read
    // both fresh on every call (`livePlugins`, ipc/server.ts) instead of trusting `pluginStore`
    // above's boot-time snapshot.
    mossHome,
    // BYOK T1: the SAME SecretStore instance `authority`/`createProvider` above already use (one
    // Keychain, no separate store to keep in sync) — lets `provider.configure` write the BYO
    // OpenAI API key server-side. Chat Slice D task 3: also `sync.config`'s ONLY route to the Exa
    // key, never a second read path.
    secrets,
    // Winter Phase 10a (O6, P10a-6): the ONE console-profile broker built above (boot-time
    // refreshBearer + startRefresher already fired) — drives provider.login/loginCode/logout/status.
    consoleBroker,
    // Chat Slice D task 3 (`sync.config`): the SAME shared getter `Search`/the `browser` tool/the child's
    // runner already consult (constructed above, before the `if (agentProvider)` gate).
    dangerousDomainsAdded,
    // Chat Slice D task 3 (`sync.config`): the hot live-model closure built just above.
    // provider-correctness T3: its effort half. The model CATALOGUE needs no wiring here — the
    // server reads it off the `engine` it is already handed, so there is exactly one catalogue.
    liveModel,
    liveEffort,
    // Whole-branch review C1: the provider identity that makes the two above interpretable.
    liveProvider,
    // Fix wave (finding 4): the actually-bound internal-Provider backend, for settings.modelRoles/
    // settings.setModelRole's `permitted` computation — see this const's own doc comment above.
    boundProviderId,
    // 2026-09-19: the internal-jobs router — `settings.modelRoles`/`settings.setModelRole` read it for
    // the internal roles' `permitted` set and their derived `problem`, and `credential.set`/
    // `credential.remove` await its view's refresh before returning.
    ...(internalRouter === null ? {} : { internalRouter }),
    // 2026-09-18: the shared role-health registry (constructed near `mossHome` above) — read by
    // `settings.modelRoles`/`settings.setModelRole`'s handlers to merge a `problem` onto each role.
    roleHealth,
    // Fix wave (finding 4b): the SAME retry lever `settings-apply.ts`'s hot-reload path calls on
    // every settled apply, now also reachable from `credential.set`'s handler — see that handler's
    // own doc comment for why a credential add needs this rather than waiting for an unrelated
    // settings write to trigger the next `refresh()`.
    mcp: mcp ?? undefined,
    // WS-26: a connector-permission write reaches the next decision without waiting on the watcher.
    onConnectorPermissionsSaved: (next) => { connectorPermissions.noteWritten(next); },
    // ComputerV2 (2026-10-08): Settings → Computer Use's local-only RPCs.
    computerUse: computerUseRuntime.control,
    // One browser tool where OpenSky runs: capabilities.list reports the Browser capability not live then.
    browserLink: computerUseRuntime.browserLink,
    // The session's wake triggers end before its agent tabs close (`ComputerUseRuntime.sessionArchived`).
    onSessionArchived: (sid) => { connectorCards.sessionEnded(sid); void pluginHost?.preview?.ended(sid); computerUseRuntime.sessionArchived(sid); },
    // A client's `session.interrupt` is the user's stop (the Mac's stop button, a terminal's Esc, the phone).
    onUserInterrupt: (sid) => dispatchChildren?.noteStop(sid, { kind: "user" }),
    connectorPermissions,
    // WS-25: the sign-in doors use the daemon's ONE MCP OAuth store (see `oauthStoreForThisDaemon`) — handed
    // over explicitly, so the server never derives a Keychain store of its own for a test daemon.
    mcpOAuth: {
      store: daemonOAuthStore(), onDoors: (doors) => { mcpSignInDoors = doors; },
      onChanged: (url) => connectorSignIns.signInChanged(url), onLoginEnded: (url, how) => connectorSignIns.loginEnded(url, how),
    },
    // Phase 4b Task 4: the plugin tool bridge. `registry` is undefined whenever agentProvider is
    // null (see `sharedRegistry`'s doc comment above). `supervisor`, unlike `registry`, is now
    // ALWAYS defined (Phase 4d-cleanup Task 2 hoisted its construction out of the agentProvider
    // gate — its orphan-sweep duties don't need a provider) — ipc/server.ts's handlers that need
    // BOTH together (e.g. `tool.register`) still gate correctly since they check `opts.registry`
    // explicitly, not `opts.supervisor`'s presence as a proxy for it. `contrib` is always available.
    registry: sharedRegistry ?? undefined,
    supervisor: pluginSupervisor,
    pluginApprovals: pluginsBroker,
    contrib: pluginContrib,
    // Phase 4f Task 2: the SAME HookRegistry instance the engine's `cfg.hooks` facade (above,
    // inside the agentProvider gate) reads from — lets plugin.enable/disable/remove/setConsent
    // rebuild it hot (mirroring hotApplyStart/hotApplyStop's Tier-2 precedent), with no daemon
    // restart, even on a no-provider daemon where the facade itself was never built.
    hooks: hookRegistry,
    questions: questions ?? undefined,
    ...(usage === undefined ? {} : { usage: usage.service }),
    tasks: undefined,
    // P8c integration Wiring 1: lane 2's `planBridgeFor(...)` (built above), replacing the retired
    // `PlanBroker` this field used to hold — `ipc/server.ts`'s existing, unchanged `plan.respond`
    // case already calls `opts.plans?.respond(...)` generically (the `plans` field's TYPE was
    // widened to `PlanBridge` alongside this wiring).
    plans: planBridge,
    peripheral,
    providerLink,
    hardware,
    // B2 Task 2: the one pending-command registry for the whole daemon — the ipc handler resolving
    // `panel.commandResult` and (Task 4) the browser tool dispatching commands must share the SAME
    // map, or every command would time out against an empty one.
    panelCommands,
    quota,
    // Daemon settings surface (2026-09-17 plan, item 3): `agents.list`'s `builtins` field — the
    // SAME instance `mossDrivers`'s `onSupportedAgents` callback (above) writes into, hoisted
    // above the `if (agentProvider)` gate for the identical reason `mossDrivers` itself is: a
    // MOSS-leg session (and therefore this cache) exists independently of the daemon's own
    // internal Provider.
    supportedAgents: supportedAgentsCache,
    providerInfo,
    startedAt,
    // Phase 5 routines T3: same RoutineStore instance the `schedule` tool (inside the
    // `if (agentProvider)` gate above) and the scheduler (constructed just above this call) both
    // share — one sqlite handle for the whole daemon.
    routines: routineStore,
    // Phase 5b Task 3: the memory.* RPCs' LEGACY backing store — one single-writer promise chain
    // for the whole daemon (memory.ts's own §4.8 contract). Read/written whenever `memoryFiles`
    // below reports disabled (the escape hatch) — the RPCs never open a second store instance.
    memory: memoryStore,
    // T2 (design doc "dashboard rewire"): the SAME live enabled()/dirFor() getters the write-root
    // join and the assembler's injection already use (`memoryEnabledHot`/`memoryDirOf` above) —
    // one settings-derived decision, read hot by every consumer, not re-derived per call site.
    // `globalDir()` is the "no project" bucket (`globalMemoryDirFor`) the RPCs fall back to for a
    // cwd-less request (the CLI's `scope:"user"`, no `--project`, never passes one) — see
    // ipc/server.ts's memory.* handlers and memory-migrate.ts's own doc comment for why this is
    // the SAME bucket the importer uses for facts that don't map to a project.
    memoryFiles: { enabled: memoryEnabledHot, dirFor: memoryDirOf, globalDir: memoryGlobalDirOf },
    // CC-parity phase 3 (Workflows, Track C Task C2): `workflowRuntime` is only ever assigned
    // inside the `if (agentProvider)` gate above (B2); `workflowStore` is always built. Local-only
    // in v1 — ipc/server.ts's PLUGIN_ALLOWED_METHODS/REMOTE_ALLOWED_METHODS deliberately don't
    // gain these four verbs.
    workflows: workflowRuntime ?? undefined,
    workflowStore,
    // P8a Task 12: the mint-time reaper inside this server deletes sessions too — same hook, same
    // reach as the boot sweep above (WS-16 §16), plus the MOSS child (Task 16).
    onSessionDeleted,
    // P8b Task 5: the MOSS handle, on the deps object the IPC layer receives — this is the door
    // Task 16 opens a Chat session on the MOSS leg through (`session.create`'s handler). Undefined
    // means the router never constructed; a MOSS-leg create must then refuse with a typed error.
    runtimeSdk,
    // P8b-36: the per-session capability door, on the same deps object as the handle above.
    buildSessionCapabilities,
    // P8b Task 16: the driver table — the MOSS leg's door for every `session.*` handler.
    moss: mossDrivers,
    // Winter Phase 8d (P8d-7, lane 4): a read-only door onto the 8a record — ipc/server.ts's
    // session.list reads `record.providerId` off it (`opts.records?.get`, narrowed to Pick<…,"get">).
    records: runtime?.records,
    // P8c integration round 3: lane 4's engine-era IMPORT door (`session.send`'s one-shot
    // conversion before the permanent refusal) and the handoff-aware `session.setModel` path
    // (`runtime-sdk/handoff.ts`'s `planAndApplySwitch`) — both bound to this daemon's OWN
    // home/store/records/driver table/router handle, same "typed no-op when the dep is missing"
    // precedent as every other optional field in this object. `runtime` here is the 8a spine
    // (`.records`); `runtimeSdk` is the router handle `HandoffDeps.runtime` names.
    ...(runtime === undefined ? {} : {
      importLegacy: { importSession: (sessionId: string) => importEngineEraSession({ home: mossHome, store, records: runtime.records }, sessionId) },
    }),
    // `sdk` is captured into its own `const` before the closure below: `runtimeSdk` (outer scope)
    // is a `let` reassigned inside a try/catch above, so a narrowing on it does not persist into a
    // nested arrow function — TS would otherwise still see `WinterRuntimeSdk | undefined` inside
    // `planAndApplySwitch`'s call and refuse `runtime: sdk` against `HandoffDeps.runtime`'s
    // non-optional type. `runtime` (the 8a spine, unlike the router handle) IS a `const`, so
    // `runtime.records` needs no such capture.
    ...(runtime === undefined || runtimeSdk === undefined ? {} : ((sdk: WinterRuntimeSdk) => ({
      handoff: {
        planAndApplySwitch: (sessionId: string, model: string | null, confirmLossy: boolean) =>
          // Winter Phase 10b (D1 fix round 4, MINOR 4): `home` — `planAndApplySwitch` calls
          // `credentialRefFor(decided.providerId, home)` for the record patch, and that function keeps
          // the old unconditional `anthropic:default` account when `home` is absent — so without this
          // the record's `authRef` column could persist a DIFFERENT account name than `create()` (which
          // HAS the home) writes for the very same provider. Record hygiene only — every spawn
          // recomputes the ref with the home — but the two writers must not disagree.
          planAndApplySwitch({ runtime: sdk, moss: mossDrivers, records: runtime.records, store, settings: () => settings, home: mossHome }, sessionId, model, confirmLossy),
      },
    }))(runtimeSdk)),
    ...opts.server,
  });
  opts.bootOrderForTests?.("socket-bound");

  console.error(`moss-core ${CORE_VERSION} listening on ${dirs.socketPath}`);
  endBoot(); // the socket serves: the first USE that needs a key a shut keyring holds may now ask it
  try {
    browserHostServer.start();
  } catch (err) {
    console.error(`[browser-host] could not listen on ${join(dirs.runDir, BROWSER_HOST_SOCKET_NAME)}: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Lane HS: the engine starts and supervises the background host from the newest app that carries it (§3.1); with none
  // on disk (a server, a checkout, a test's home) it runs headless and says so. Its door joins the MOSS handlers.
  // lane HS: start
  hostSupervision = opts.pair === false ? undefined : startHostSupervision({
    home: mossHome, os: process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux",
    profile: resolveMossProfile(), release: CORE_VERSION, run: bunRunner, dist: DIST_BUILD,
    testBuild: typeof __MOSS_TEST_BUILD__ === "string", env: process.env, ...(devCopyHost !== undefined ? { devCopyBundle: devCopyHost } : {}),
    connections: () => mossServer?.connections() ?? [],
    ...(pairSide?.appKept === true ? { appKept: true } : {}),
    ask: (conn, method, params, ms) => mossServer === undefined ? Promise.reject(new Error("the daemon's endpoint isn't open")) : mossServer.ask(conn, method, params, ms),
    coreEvent: (event) => void mossServer?.coreEvent(event as Parameters<MossServer["coreEvent"]>[0]),
    busy: () => updateGate.verdict().busy,
    tabs: () => daemonParts?.browser?.service.tabs({ kind: "user" }) ?? [],
    releaseTab: (id) => { daemonParts?.browser?.service.hold(id, false); },
    away: () => daemonParts?.browser?.service.awayTabs,
    quitEverything: () => { if (pairSide) pairSide.pair.quit("quit"); else if (!stopping) { server.stopAccepting(); setTimeout(() => resolvePairStopped("quit everything"), 50); } },
    // Lane RL's one source of the app that carries the host (its records, checked against the bundles, with its grace).
    source: () => releaseHome.hostSource(),
    openPlace: (program, what) => (mossServer === undefined ? Promise.reject(new Error("the daemon's endpoint isn't open")) : mossServer.openPlace(program, what)),
    botOf: (session) => { const side = offlineParts?.side(), bot = side?.host.get(session)?.bot; return bot !== undefined && side?.bots.has(bot) === true ? bot : undefined; },
    notice: (n) => void engineNotices.add(n),
    // The windows' mounts and the pair follow the host's state.
    screenChanged: (owns) => mossServer?.hostScreen(owns),
    // R12: the host's surfaces are this computer's own windows, which a computer-use plugin must not act on.
    surfacesAt: (windows) => { const r = daemonParts?.node?.registry; if (r) r.setMossWindows(r.self().name, [...windows]); },
    // Whether a window is in front (the router's presence): what the host draws steps aside for it.
    windowFront: () => mossServer?.surfaces.router.front() ?? false,
  });
  // A closed connection drops only its own unsaved-work hold.
  mossServer.onClosed((conn) => { unsavedHolds.drop(conn.connId); talks.dropped(conn.connId); if (isCodeWindow(conn)) daemonParts?.bots?.privateChats.windowClosed(); });
  if (hostSupervision) {
    const hs = hostSupervision;
    Object.assign(mossLaneHandlers, hs.handlers);
    // Every close goes to the host's door (the host's own is its exit); a window that connects makes it look for an app again.
    mossServer.onClosed((conn) => { hs.door.closed(conn); hs.appsChanged(); });
    mossServer.surfaces.router.watchFront((front) => hs.door.frontChanged(front));
    mossServer.surfaces.door.watch((live) => { if (live.some((l) => l.program === "moss" || l.program === "code")) hs.supervisor.poke(); queueMicrotask(() => hs.appsChanged()); });
  }
  void hostSupervision?.boot().catch((err: unknown) => console.error(`[host] boot failed: ${(err as Error).message}`));
  // lane HS: end
  // C-M2 and the daemon integration: H's links, then J's computer node and D's bot side over them (daemon-parts.ts),
  // started in the background so a slow sidecar never holds the daemon's start; their methods join the MOSS server's
  // handlers when they're up. A daemon with no sidecar (run from source, a build without it) runs them local-only,
  // with no other device on its links, and says so: one Mac on its own is the main case. The stop
  // closes them in reverse: the bot side, the node, the plugin registry, then the links (and with them the sidecar).
  const partsClock = new SystemClock();
  // This desktop's app's answer key (`device.answerKey.set`) is served from now on, not when the links finish starting:
  // the registry is this device's own state and opens before any wire, directory, account or network call (the links'
  // `onRegistry`). Until it opens the call is told to try again, and the app does. Cards come later still (the broker
  // starts with the parts, after the links), so a key registered on the app's first tries is in place before any card.
  // A replacement (a hand-over from the current key) shows its change card on the parts' broker once it is up.
  let ownDevices: FileDeviceRegistry | undefined;
  const phoneAlerts = new PhoneAlerts({
    preferences: () => settings?.phoneAlerts ?? {}, changed: () => settingsListWire.settingsChanged(),
    store: contractSecrets, registry: () => ownDevices, account: () => daemonLinks?.account,
    device: () => liveDeviceId, front: app => mossServer?.surfaces.router.front(app) ?? false,
    desk: async () => deskNotices?.telling(), bots: async () => (await botsTold?.()) === true, mayTell: (card, phone) => looseCards?.tells(card, phone) ?? true,
    waiting: () => { const talks = coreNotices?.waiting(); return talks && [...talks, ...(looseCards?.waiting() ?? [])]; },
  });
  let stopPresence: (() => void) | undefined;
  mossServer.surfaces.router.watchFront(() => phoneAlerts.presenceChanged());
  mossLaneHandlers["phone.push"] = async (conn, params) => {
    if (conn.role !== "remote" || conn.caller.kind !== "user" || !conn.caller.device) return { v: 1, status: "off" };
    try { return await phoneAlerts.state(conn.caller.device, params as PhonePush); }
    catch { return { v: 1, status: "setup" }; }
  };
  let peerFilesKeeper: PeerFilesKeeper | undefined;
  // Lane RT: one answer key per (device, program) (`device.programKey.set`); MOSS Code's is the device's single key.
  const programKeys = new ProgramKeyTable({
    file: join(dirs.home, "devices", "program-keys.json"),
    legacy: (d) => ownDevices?.get(d)?.answerKey,
    isRevoked: (d) => { const r = ownDevices?.get(d); return r !== undefined && r.revokedAt !== undefined; },
  });
  Object.assign(mossLaneHandlers, programKeyMethods({
    table: () => programKeys,
    device: () => liveDeviceId,
    // Lane XC, xc-6b: an unsigned press in a sealed frame stands for the person only where the `app` role is checked by its
    // signature: the MOSS server's own app-peer policy (macOS, unless a test's own policy says "none"), read at each call;
    // on Linux and Windows it never does. No server yet: no.
    sealedPressProvesPerson: () => mossServer?.appPeerChecked() ?? false,
    // Any of the person's devices that could answer a lost key's card for `program`: this computer's other programs' keys
    // (MOSS Code's single key, MOSS's, the host's), or a paired phone's or computer's.
    otherSigners: (program) => {
      const reg = ownDevices;
      if (reg === undefined) return false;
      const self = reg.self();
      if (program !== "code" && self.answerKey !== undefined) return true;
      if (programKeys.list(self.id).some((k) => k.program !== program)) return true;
      return reg.list().some((d) => d.id !== self.id && (d.kind === "phone" || d.kind === "desktop") && (d.answerKey !== undefined || Object.keys(d.answerKeys ?? {}).length > 0));
    },
    rotation: () => {
      const broker = daemonParts?.broker;
      const self = ownDevices?.self();
      return broker === undefined || self === undefined ? undefined : { broker, computer: self.computer ?? self.name };
    },
    log: (line) => console.error(line),
  }));
  Object.assign(mossLaneHandlers, laneMethodHandlers(answerKeyMethods({
    registry: () => ownDevices, clock: partsClock,
    answerKeyRotation: () => {
      const broker = daemonParts?.broker;
      const self = ownDevices?.self();
      return broker === undefined || self === undefined ? undefined : { broker, computer: self.computer ?? self.name };
    },
  })));
  let partsRegistry: OpenedRegistry | undefined;
  /** The install door for a component's `plugins.install`, handed out by the registry's methods once they're made. */
  let componentInstall: ComponentInstallDoor | undefined;
  // Set once this computer's node is up (it is the cloud computers' part): asks about a provider plugin's machines before it is removed.
  let beforeCloudPluginRemoved: ((id: string, action: "remove" | "switch-off") => Promise<{ commit: () => Promise<void>; note: string } | undefined>) | undefined;
  // The question before a provider plugin goes (removed or switched off). Until the parts are up, and for good on a
  // computer whose node never started, a plugin that provides cloud computers is refused: its machines could not be asked
  // about and would be left billing unasked.
  const askCloudComputers = async (id: string, action: "remove" | "switch-off"): Promise<{ commit: () => Promise<void>; note: string } | undefined> => {
    if (beforeCloudPluginRemoved) return beforeCloudPluginRemoved(id, action);
    // Its own record of machines (`cloud.json`), read now: the parts that keep it aren't up.
    const machinesOf = (ids: string[]) => new FileCloudStateStore(mossHome, (l) => console.error(l)).loadStrict().vms.filter((v) => ids.includes(v.provider)).map((v) => v.name);
    // The other computers that run the core, from the device registry (readable without the parts); no links at all is a lone computer.
    const otherComputers = (): string[] | undefined => {
      if (opts.links === false) return [];
      if (ownDevices === undefined) return undefined;
      const self = ownDevices.self().id;
      return ownDevices.list().filter((d) => d.runsCore && d.id !== self).map((d) => d.computer ?? d.name);
    };
    return askBeforeProviderGoes(undefined, pluginHost?.registry, id, action, { otherComputers, machinesOf });
  };
  // The main computer, for a host half whose `host.start` is `main`: not known until the links and the parts are up
  // (the lease), so such a host half waits; with no links, this computer is its own main.
  const elsewhere = new Elsewhere();
  let pluginMain: MainHere | undefined | "later" = opts.links === false ? undefined : "later";
  const setPluginMain = (m: MainHere | undefined): void => {
    pluginMain = m;
    // (A test's stand-in host may have no `setMain`.)
    pluginHost?.setMain?.(m);
  };
  // A-M3: the plugins' host MCP servers for bots (the web plugin's WebSearch and WebFetch first), over that host.
  let pluginMcp: PluginMcp | undefined;
  let pluginInputFiles: ((as: Caller, session: string) => InputPicturesDeps | undefined) | undefined;
  let toolCosts: ReturnType<typeof toolSpends> | undefined;
  let showMade: PluginMcpOptions["showLate"];
  // The retired Browser tool's choices still decide availability. Both the attach gate and a
  // background page read respect off and always block, including the migrated setting.
  const browserSetting = () => {
    if (toolSettings.availabilityOf("browser", "Browser") === "off") {
      return { setting: "deny" as const, message: "Browsing is turned off in Settings, so the built-in browser isn't available. Do not retry it; tell the user if you need it." };
    }
    const migrated = toolSettingFor(connectorPermissions, pluginMcp?.toolListing() ?? [], "mcp__opensky__js", (server, name) => toolSettings.availabilityOf(server, name));
    if (migrated !== undefined && migrated.setting !== "ask") return migrated;
    const legacy = connectorPermissions.table()["browser"]?.["Browser"];
    if (legacy === "allow") return { setting: "allow" as const };
    if (legacy === "deny") return { setting: "deny" as const, message: "Browsing is set to always block in Settings, so the built-in browser isn't available. Do not retry it; tell the user if you need it." };
    return undefined;
  };
  let stopMcpSettings: (() => void) | undefined;
  /** Lane J: the plugins' `stdio` MCP servers, run fenced on this computer (`computers/stdio-mcp.ts`); `PluginMcp`
   *  opens them through it. */
  let stdioMcp: StdioMcpLauncher | undefined;
  pluginHostForProxy = () => pluginHost;
  let glossary: GlossaryIndex | undefined;
  let pluginUiParts: ReturnType<typeof pluginUi> | undefined;
  let clientBuilds: ClientBuilds | undefined;
  let stopRegistryEvents: (() => void) | undefined;
  let partsStopping = false;
  let partsStarted = false;
  const partsStartEnded = (): void => { partsStarted = true; partsStart.resolve(); };
  const maybeStartIconSync = (): void => {
    const links = daemonLinks?.links ?? undefined;
    if (iconSync !== undefined || iconSyncStarting || partsStopping || links === undefined) return;
    iconSyncStarting = true;
    void startIconSync({
      icons: sessionIcons,
      stream: { home: dirs.home, self: links.key.id, key: links.key, store: contractSecrets, transport: links.transport, registry: links.registry, now: () => links.clock.now(), scanEveryMs: 60_000, log: (line) => console.error(line) },
    }).then(
      (s) => {
        if (partsStopping || (daemonLinks?.links ?? undefined) !== links) s.stop();
        else iconSync = s;
      },
      (err: unknown) => { console.error(`[icons sync] not started (${err instanceof Error ? err.name : "error"})`); },
    ).finally(() => { iconSyncStarting = false; });
  };
  const maybeStartProjectSync = (): void => {
    const links = daemonLinks?.links ?? undefined;
    if (projectSync !== undefined || projectSyncStarting || partsStopping || links === undefined) return;
    projectSyncStarting = true;
    void startProjectSync({
      store: projectStore,
      stream: { home: dirs.home, self: links.key.id, key: links.key, store: contractSecrets, transport: links.transport, registry: links.registry, now: () => links.clock.now(), scanEveryMs: 60_000, log: (line) => console.error(line) },
    }).then(
      (s) => {
        if (partsStopping || (daemonLinks?.links ?? undefined) !== links) s.stop();
        else projectSync = s;
      },
      (err: unknown) => { console.error(`[projects sync] not started (${err instanceof Error ? err.name : "error"})`); },
    ).finally(() => { projectSyncStarting = false; });
  };
  const maybeStartSettingsSync = (): void => {
    maybeStartIconSync();
    maybeStartProjectSync();
    const links = daemonLinks?.links ?? undefined;
    const host = pluginHost;
    if (settingsSync !== undefined || settingsSyncStarting || partsStopping || links === undefined || host === undefined) return;
    settingsSyncStarting = true;
    void startSettingsSync({
      settingsPath: dirs.settingsPath,
      pendingPath: join(mossHome, "settings", "plugin-settings-pending.json"),
      registry: host.registry,
      pluginSettings: filePluginSettings(mossHome),
      pluginSettingsHost: () => pluginHost?.settings,
      // The plugin host's own handle on the stores: a store from another computer is written through it, so the plugin's
      // `storage.synced.watch` and its layer's `plugin_store_changed` hear it; its own writes are told to the sync at once.
      stores: host.stores,
      onSettingsChanged: (fn) => { settingsChangeListeners.add(fn); return () => void settingsChangeListeners.delete(fn); },
      pause: {
        ...syncedPause({ home: mossHome, now: () => links.clock.now(), bots: () => daemonParts?.bots?.bots }),
        watch: (fn) => { pauseListeners.add(fn); return () => void pauseListeners.delete(fn); },
      },
      notices: engineNotices,
      stream: {
        home: dirs.home, self: links.key.id, key: links.key, store: contractSecrets, transport: links.transport, registry: links.registry,
        now: () => links.clock.now(), scanEveryMs: 60_000, log: (line) => console.error(line),
      },
      log: (line) => console.error(line),
    }).then(
      (s) => {
        if (partsStopping || pluginHost !== host || (daemonLinks?.links ?? undefined) !== links) s.stop();
        else settingsSync = s;
      },
      (err: unknown) => { console.error(`[settings sync] not started (${err instanceof Error ? err.name : "error"})`); },
    ).finally(() => { settingsSyncStarting = false; });
  };
  // A-M3's provider fill, one for the bots and the agents (moss-code, the in-process subagents): which provider a
  // model runs on and how its credentials reach the runtime, from the user's settings, through the daemon's one broker.
  const partsProviderFill = botProviderFill({ home: mossHome, broker: hostCredentials, secrets, settings: () => settings });
  /** The plugins' host MCP servers as J's computer node's MCP host. */
  const mcpHostFor = (mcp: PluginMcp) => ({
    placement: (server: string, tool?: string) => mcp.placement(server, tool),
    // Lane J's node ticks these per computer (`levels/mcp-servers.json`) and places a local server on exactly those.
    localServers: () => mcp.localServers(),
    // After any change to this computer's ticks (lane J's node: install, Mirror, untick), the servers it runs here start
    // or stop at once.
    onTicksChanged: () => void mcp.refresh(),
    // What this computer lists of its per-computer servers, for lane J's node to serve to the others.
    listing: () => mcp.listing().map((l) => {
      const asks = l.tools.map((t) => t.name).filter((t) => asksPerAppHere(mcp, l.server, t));
      return asks.length === 0 ? l : { ...l, asksPerApp: asks };
    }),
    // The key this computer gives a plugin's server, for J's node to check a remote listing against.
    known: (plugin: string, name: string) => mcp.known(plugin, name),
    fields: (server: string, _session: string, tool: string) => mcp.fields(server, tool),
    // Another environment's session whose tool runs here: who it is, before the call opens a tab for it.
    call: async (call: Parameters<typeof mcp.call>[0]) => { await visiting.meet(call.as, call.session); return mcp.call(call); },
    // The person's Tools-tab choice here for another environment's call of a tool here (`run_tool`, a tool following an attach).
    setting: (tool: string) => toolSettingFor(connectorPermissions, mcp.toolListing(), tool, (server, name) => toolSettings.availabilityOf(server, name)),
    // OpenSky's `js` called from another environment: no card for the call, one for each app, shown where the conversation is. An older
    // MOSS there doesn't show them, so its call keeps its card.
    perApp: ({ tool, device, session, level }: { tool: string; device: string; session: string; level: Level }) => {
      const at = parseMcpToolName(tool);
      if (at === null || accessLink?.with(device) !== true || !asksPerAppHere(mcp, at.server, at.tool)) return false;
      appAccess.judged(peerSession(device, session), level);
      return true;
    },
    scratch: (session: string) => {
      const bots = daemonParts?.bots?.bots;
      if (bots === undefined) throw new ContractError("not_found", "the bot side isn't running here");
      return bots.scratchFor(session);
    },
    peerFiles: (device: string) => {
      const bots = daemonParts?.bots?.bots;
      if (bots === undefined) throw new ContractError("not_found", "the bot side isn't running here");
      return bots.peerFilesFor(device);
    },
  });
  // B-M2: the plugin registry and the plugin host start once the store answers, whatever the links do (a Mac with no
  // sidecar, a test daemon without links): plugins don't wait on the device links. The bot side takes this registry.
  // Settles once the bundled trees' staging has ended, however it ended (or will never run: plugins off, the start stopped or
  // failed first). The links part is offered after it, so a computer that dials in while this one starts is not told "still
  // starting" for what the staging, now off the event loop, would otherwise leave unanswered a little longer.
  let stagingSettled: () => void = () => {};
  const stagingDone = new Promise<void>((resolve) => { stagingSettled = resolve; });
  const stageBundled = async (): Promise<{ dir: string; digests: ReadonlyMap<string, string>; inPlace: StageResult["inPlace"]; evidence: string } | undefined> => {
    const log = (line: string) => console.error(`[plugins] ${line}`);
    let source: { root: string; manifest: BundledManifest } | undefined;
    if (DIST_BUILD) {
      const root = bundledPluginsDir(process.execPath, { mossHome });
      source = root === undefined ? undefined : { root, manifest: bundledManifest() };
    } else {
      // From source (not a test daemon, which has its own store): the dev stage from this checkout's plugins/.
      const sources = join(import.meta.dir, "..", "..", "..", "plugins");
      if (opts.secrets === undefined && !isTestKeychainService(process.env.MOSS_KEYCHAIN_SERVICE) && !isCompiledBinary() && existsSync(sources)) {
        const ids = readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
        const built = await buildDevBundledPlugins({ sources, ids, mossHome, stopping: () => partsStopping });
        log(`built the dev bundled plugins (${built.built.join(", ")}) in ${built.ms} ms`);
      }
      source = devBundledSource(mossHome);
    }
    if (source === undefined) return undefined;
    const stageFrom = performance.now();
    const staged = await during("plugins: stage the bundled trees", () => stageBundledPluginsAsync({ ...source, out: stagedBundledDir(mossHome), log, stopping: () => partsStopping }));
    const evidence = stageEvidence(Math.round(performance.now() - stageFrom), staged);
    if (staged.dir === undefined) return undefined;
    log(`bundled: ${staged.staged.join(", ") || "none"}${staged.refused.length > 0 ? ` (refused ${staged.refused.length})` : ""}`);
    return { dir: staged.dir, digests: staged.digests, inPlace: staged.inPlace, evidence };
  };
  // What staging verified this run (the staged folder and its files' digests): the bot side's test of a bundled plugin.
  let bundledStaged: { dir: string; digests: ReadonlyMap<string, string>; inPlace: StageResult["inPlace"] } | undefined;
  const startPlugins = async (): Promise<OpenedRegistry["registry"] | undefined> => {
    if (opts.plugins === false) return undefined;
    // The plugins folder and the bundled plugins (B-M1's registry, signed with the store's key), the bundled ones loaded
    // from a private copy of their verified bytes (`stageBundledPlugins`, #259's rule):
    // - a dist core: the manifest compiled into it, over `resources/plugins` (or a server's `<home>/bin/plugins`);
    // - otherwise the dev stage (`<home>/run/dev-bundled/`): `dev:daemon` builds it, and so does a core run from source
    //   here, from the repository's `plugins/` (`buildPluginForShipping` with `dev: true`). A dist core never reads one.
    const bundled = await stageBundled().catch((err: unknown) => {
      // The engine stopping is no fault: the start ends just below, with its own line.
      if (!(err instanceof BundledStageStopped)) console.error(`[plugins] the bundled plugins weren't staged: ${(err as Error).message}`);
      return undefined;
    });
    bundledStaged = bundled;
    stagingSettled();
    // The engine is stopping: nothing more is written under the home for a start no one waits for.
    if (partsStopping) return undefined;
    // The stage's evidence (time, files written and in place, memory): logged where the start goes on, behind its stopping check.
    if (bundled !== undefined) console.error(`[plugins] ${bundled.evidence}`);
    // The engine stopping later in the start: it ends at each of its pieces, writing nothing more (`RegistryOpenStopped`;
    // the retry below closes what it opened and does not try again).
    const stoppedHere = (): void => { if (partsStopping) throw new RegistryOpenStopped(); };
    mkdirSync(join(mossHome, "plugins"), { recursive: true, mode: 0o700 });
    // An install a run before left half done (a crash mid-copy): its staging folder goes (#394's review).
    sweepInstallStages(installStagingDir(mossHome), join(mossHome, "plugins"));
    if (opts.pluginsOpenDelayMs !== undefined && opts.pluginsOpenDelayMs > 0) await new Promise((r) => setTimeout(r, opts.pluginsOpenDelayMs));
    stoppedHere();
    // No plugin server runs yet: no secret file of a run before is left (`${secretFile:…}`, a crash's included).
    new PluginSecretFiles(mossHome).sweep();
    // No session runs yet: the copies a run before left of other computers' pictures and PDFs go, file by file (lane XC).
    sweepRemoteReads(mossHome, hostOs(), (line) => console.error(`[remote-reads] ${line}`));
    if (partsStopping) return undefined;
    const opened = await during("registry: open", () => openPluginRegistry({
      mossHome, os: hostOs(), secrets: contractSecrets, ...(bundled !== undefined ? { bundledDirs: [bundled.dir] } : {}),
      broker: pluginsBroker, stopping: () => partsStopping, computer: () => daemonParts?.node?.registry.self().name,
      log: (line) => console.error(`[plugins] ${line}`),
      onOkApproved: (id) => okTicks.approved(id),
      ...(isDevCopy(process.env, resolveMossProfile(), DIST_BUILD) ? { tryServices: true } : {}),
      indexes: {
        cacheDir: join(mossHome, "plugins-state", "index-cache"),
        // A test build only (compiled out of a real one), or a test's own seam: the indexes and npm reach the acceptance
        // run's fake index and fake registry by name, through the same pinned fetch with every rule; a real build fetches
        // as it always does (`httpsFetch`'s default).
        ...(() => {
          const seam = opts.pluginFetch ?? (typeof __MOSS_TEST_BUILD__ === "string" ? mappedNamesSeam(process.env.MOSS_TEST_OUTSIDE_WORLD) : undefined);
          return seam === undefined ? {} : { fetch: httpsFetch(INDEX_FETCH_TIMEOUT_MS, pinnedFetch(seam)), download: httpsFetch(DOWNLOAD_LIMITS, pinnedFetch(seam)) };
        })(),
      },
    }));
    partsRegistry = opened;
    stoppedHere();
    // Where the plugins' start is, for a block with no named step (the loop watch's points).
    point("plugins: the registry is open; wiring it");
    // The plugin indexes the user added (§5.1): read from their last good copies (`indexes` above), then fetched once now;
    // a failure keeps the copies. Nothing updates on its own (the owner's ruling, 2026-11-13): the Plugins page lists
    // the updates and the user's click applies one.
    const pluginIndexes = opened.indexes;
    void pluginIndexes?.refresh();
    // The Review on plugins' OK and update cards (the owner's ruling, 2026-11-13): the `reviewer.model` role, resolved
    // as the bash safety reviewer's is; with none that can run, a review says so at once.
    const pluginReviews = internalRouter === null ? undefined : new PluginReviews({
      source: () => internalRouter!.resolve("reviewer.model", settings, { fallbackToDefault: true }),
      log: (line) => console.error(`[plugins] ${line}`),
    });
    wrapperOpen = (id) => wrapperOpensNetwork(opened.registry, id);
    connectorName = (id) => { const n = opened.registry.get(id)?.name; return typeof n === "string" ? n : n?.en; };
    workshopFolders = () => [
      ...opened.registry.list().filter((r) => r.provenance.by === "bot" && r.provenance.bot !== undefined).map((r) => r.folder),
      // The folders bots dropped that the registry hasn't recorded yet.
      ...opened.folders.pendingDrops().map((name) => join(mossHome, "plugins", name)),
    ];
    wrapperRead = (id) => wrapperReads(opened.registry, id, { user: homedir(), moss: mossHome, os: process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "macos" });
    projectWriteRegistry.current = opened;
    // D: a plugin's notifications (`notify.send`) and the bundled notifier's desktop door, among the router's own
    // handlers from the host's start (never `addApiHandlers`, which is the model plugins').
    const hostComputer = computerNameFor(defaultDeviceName(machineName())) || "Computer";
    const notify = new NotifyService({
      home: mossHome, computer: hostComputer, clock: { now: () => Date.now() }, registry: opened.registry, host: () => pluginHost?.host,
      // Which phone app each paired phone is, for where the core's own updates are pushed (protocol `phonesToWake`).
      phones: () => (ownDevices?.all() ?? []).filter((d) => d.kind === "phone").map((d) => ({ id: d.id, ...(d.app === undefined ? {} : { app: d.app }), ...(d.revokedAt === undefined ? {} : { revokedAt: d.revokedAt }) })),
      // A notifier sees which phones an update is for only with `devices.read` (the same grants the plugin API checks).
      grants: (pluginId) => grantsInForce(opened.registry.get(pluginId)),
      approvals: { pending: () => daemonParts?.broker?.pending() ?? [], watch: (fn) => pluginsBroker.watch(fn) },
      desktop: desktopPort, log: (line) => console.error(line),
      inSight: ({ bot, session }) => { const r = mossServer?.surfaces.router; return r !== undefined && ((bot !== undefined && r.botInSight(bot)) || (session !== undefined && r.inSight(session))); },
    });
    notifyService = notify;
    // What the plugin processes left in their temp folders before this start is cleared first, before any process starts.
    // The engine is stopping (the registry's open took the time): no plugin process is started, nothing is cleared.
    if (partsStopping) return opened.registry;
    clearPluginTemp(mossHome, (line) => console.error(line));
    // What a tool made and couldn't put away before waits there still (`computers/held-files.ts`).
    await placeHeld(mossHome).catch(() => 0);
    point("plugins: the plugin host starting");
    pluginHost = await (opts.pluginHost ?? ((registry) => startPluginHost({
      home: mossHome, computer: hostComputer, registry, secrets: contractSecrets, starts,
      bots: () => daemonParts?.bots?.bots.records?.list().map((b) => b.id),
      // A point entry's `path` fields reach its declarer as the app's asset route (`/_t/<plugin>/<path>`), served to every layer.
      assetUrl: (pluginId: string, path: string) => `/_t/${encodeURIComponent(pluginId)}/${path}`,
      // The daemon's own notion of the user's home: the real one only on its default home (as usage's, `wiring.ts`); any
      // other (a test's) runs programs and judges folders against an empty stand-in, never the developer's.
      ...(opts.parts?.userHome !== undefined ? { userHome: opts.parts.userHome } : isDefaultMossHome(home, profile) ? { userHome: homedir() } : {}),
      // A component's `plugins.install`: the user's install door, once the registry's methods hand it out (below).
      handlers: [notify.apiHandlers(), talkApi(() => talks), pluginsInstallApi(() => componentInstall),
        // The same bundled plugin on the person's other environments (`elsewhere.*`), once the links are up.
        elsewhere.api(),
        // A plugin's trigger looks into its own service (`tools.read`): its own servers' reading tools, at Always allow.
        ownToolsApi(() => {
          const mcp = pluginMcp;
          return mcp === undefined ? undefined : {
            listing: () => mcp.toolListing(), call: mcp.call, waits: (id, server) => connectorSignIns.waits(id, server),
            setting: (tool) => toolSettingFor(connectorPermissions, mcp.toolListing(), tool, (server, name) => toolSettings.availabilityOf(server, name)),
            nameOf: (id) => { const n = opened.registry.get(id)?.name; return typeof n === "string" ? n : n?.en ?? id; },
          };
        }),
        // A plugin's `model.complete`: one call under the serving session's provider credentials, on that
        // session's provider's light model (the titles job's choice for its model) unless the plugin names a tag.
        modelApi({
          router: () => internalRouter, settings: () => settings,
          sessionModel: (sessionId) => {
            try {
              return store.hasSession(sessionId) ? store.meta(sessionId).model : undefined;
            } catch {
              return undefined;
            }
          },
        })],
      openCard: brokerCardOpener(pluginsBroker), main: pluginMain,
      // A plugin's own question (`confirm`, `confirmCard`): a sealed card through the same broker. Without it every
      // host half's confirm answered "not served on this computer" (the acceptance's add-ons row, 2026-11-13).
      approvals: pluginsBroker,
      // MOSS Screen, for a plugin of MOSS's own whose helper is a part of it: macOS's permissions are that app's, and so is the window that asks for them.
      helperApp: screenPartApp(() => daemonParts?.screen?.host),
      ...(opts.helperLauncher !== undefined ? { helperLauncher: opts.helperLauncher } : {}),
      ...(bundled !== undefined ? { bundledDigests: bundled.digests, bundledStagedDir: bundled.dir, bundledInPlace: bundled.inPlace } : {}),
      activity: activityFeed, pictures: livePictures, pictureSessions,
      log: (line) => console.error(line), emit: (event) => void mossServer?.coreEvent(event),
      // The API's areas on the other lanes' services, which come up with the links after this: read at each call.
      areas: {
        starting: path => partsStarted ? undefined : path === "sessions.list"
          ? Promise.race([restoredList.promise, partsStart.promise]) : partsStart.promise,
        restoredSessions: () => restoredSessions,
        bots: () => daemonParts?.bots, node: () => daemonParts?.node, links: () => daemonLinks?.links ?? undefined, browser: () => daemonParts?.browser?.service,
        browserDrives: browserDrives,
        pageAvailable: () => browserSetting()?.setting !== "deny",
        emitToApp: (event) => void mossServer?.coreEvent(event, { to: (conn) => conn.role === "app" }),
        whole: async (session) => daemonParts?.there?.whole(session),
        grants: () => pickedFiles,
        notices: engineNotices,
        // `usage.*`: lane D's ledger (with the bot side) and this computer's plan readings.
        usage: () => ({
          ...(daemonParts?.usage ? { ledger: daemonParts.usage } : {}),
          ...(usage === undefined ? {} : { plans: () => planReadings({ readers: usage.service, computer: () => daemonParts?.node?.registry.self().name ?? (computerNameFor(defaultDeviceName(machineName())) || "this-computer") }) }),
        }),
      },
      // A host of its own that runs programs gets the picks in its fence, and starts again when they change.
      picked: (id) => pluginGrants.fencePaths(id),
      // A plugin tree's proxy opens a `network:public` host by the web floors: the user's dangerous domains, one audit line each.
      dangerousAdded: () => dangerousDomainsAdded() ?? [],
      audit: (line) => audit.append(line),
      // The user's own endpoint for a bundled model plugin's provider (`providers.<id>.baseUrl`), read live.
      userEndpoint: (id) => userEndpointOf(registry.get(id), settings),
    })))(opened.registry);
    stoppedHere();
    // The app's side of plugins with UI: `plugin.ui`, `plugin.layer.api`, and the nudge when a plugin's UI changes.
    // The registry's load-time build of a TypeScript client entry (a plugin with the user's OK for its tree): the view
    // names the module once it lands.
    point("plugins: the plugin host is up; wiring its parts");
    clientBuilds = new ClientBuilds({ mossHome, registry: opened.registry, log: (line) => console.error(`[plugins] ${line}`) });
    // The `usage.sources` entries (a plugin's tool readers): the usage service asks them through the host, only now it is up.
    const usageHost = pluginHost;
    usage?.attach({
      port: {
        entries: () => opened.registry.entries("usage.sources").flatMap((c) => {
          const v = c.value as { id?: unknown; name?: unknown; handler?: unknown; provides?: unknown; planEveryMs?: unknown };
          if (c.state !== "active" || typeof v.id !== "string" || typeof v.handler !== "string" || !Array.isArray(v.provides)) return [];
          const provides = v.provides.filter((p): p is "plan" | "usage" => p === "plan" || p === "usage");
          return [{ pluginId: c.pluginId, bundled: opened.registry.get(c.pluginId)?.source === "bundled", id: v.id, name: typeof v.name === "string" ? v.name : v.id, handler: v.handler, provides, ...(typeof v.planEveryMs === "number" ? { planEveryMs: v.planEveryMs } : {}) }];
        }),
        call: (e, method, args, timeoutMs) => usageHost.host.invoke({ pluginId: e.pluginId, handler: e.handler, method, args, caller: { kind: "core" }, timeoutMs }),
      },
      notify: (n) => {
        const sender = planSender(opened.registry.points());
        if (sender !== undefined) notifyService?.send(sender, n);
      },
    });
    // The settings sync waits for both the links and this host: whichever comes up second starts it.
    maybeStartSettingsSync();
    const hostSettings = pluginHost.settings;
    pluginUiParts = pluginUi({
      registry: opened.registry, router: pluginHost.gate, settings: { layerView: (id, key, bot) => hostSettings.layerView(id, key, bot), layerSet: (id, key, value, bot, byHand) => hostSettings.layerSet(id, key, value, bot, byHand) }, emit: (event) => void mossServer?.coreEvent(event), builds: clientBuilds, downloads: pluginHost.downloads,
      shown: ({ open, listed, opened }) => {
        starts.expect({ ...(open === undefined ? {} : { open }), ...(listed === undefined ? {} : { listed }) });
        if (opened !== undefined) void openedLast.opened(opened);
      },
      // A bundled plugin's placed folders (registry/placed.ts): its view names them, and the app serves their files from there.
      ...(bundled !== undefined ? { placed: (r) => placedViewOf(r, bundled.dir, bundled.inPlace) } : {}),
      // A component's watch values: to the one layer connection that opened it (its follows), never any other.
      emitTo: (follows, event) => void mossServer?.coreEvent(event, { to: (conn) => conn.follows === follows }),
      log: (line) => console.error(`[plugins] ${line}`),
      // A bot's tab layout is retired with the bot tab (G8): the user layer's stored `layout` is kept in its file and not read.
    });
    // B: the registry's transitions as plugin_changed / plugin_removed / plugin_found (ids and states only).
    const stopEvents = registryEvents({ registry: opened.registry, okCards: (fn) => opened.registry.watchOkCards(fn), trees: (fn) => opened.registry.watchTrees(fn), emit: (event) => void mossServer?.coreEvent(event) });
    // A plugin OK'd before revision 19 that holds a grant the split narrowed (`conversation.read`, `sessions.read`) reads
    // neither kind of data until it asks again: its OK card is raised for the tree it runs, and its other grants go on.
    void opened.registry.askStaleGrantsAgain().then((ids) => { if (ids.length > 0) console.error(`[plugins] asking again, for the split's reads by kind: ${ids.join(", ")}`); }, (err: unknown) => console.error(`[plugins] the split's OK cards weren't raised: ${(err as Error).message}`));
    // A removed plugin's picked files go with it.
    grantRegistry = opened.registry;
    const stopConnects = opened.registry.watch((change) => {
      if (change.type !== "entries") connectThrough.state(change.id, change.type === "removed" ? "removed" : change.state);
    });
    // A plugin that stays at home from now on goes off the others' lists, and one that follows a session comes back onto them.
    const placesNow = () => JSON.stringify(opened.registry.list().flatMap((r) => (r.placeChoice === undefined ? [] : [[r.id, r.placeChoice]])));
    let places = placesNow();
    const stopPlaces = opened.registry.watch((change) => {
      if (change.type !== "plugin") return;
      const now = placesNow();
      if (now !== places) { places = now; daemonParts?.node?.mcpListedAnew(); }
    });
    const stopGrantDrops = opened.registry.watch((change) => {
      talks.look();
      // A plugin stopped, switched off or removed: its unfinished pieced writes end, their temps removed.
      if (change.type === "removed" || (change.type === "plugin" && (change.state === "stopped" || change.state === "off"))) {
        void dropPluginPiecedWrites(change.id).catch((err: unknown) => console.error(`[files] ${change.id}'s pieced writes: ${(err as Error).message}`));
      }
      if (change.type !== "removed") return;
      pluginGrants.dropPlugin(change.id);
      // An uninstalled plugin's tool choices (Settings, Tools) go with it; a stop or a switch-off keeps them.
      try {
        const next = dropPluginServers(loadSettings(dirs.settingsPath), change.id);
        if (next !== undefined) { saveSettings(dirs.settingsPath, next); connectorPermissions.noteWritten(next); toolSettings.noteWritten(next); }
      } catch (err) { console.error(`tool permissions: couldn't clear ${change.id}'s choices: ${(err as Error).message}`); }
    });
    // A bot's own plugin that the crash rules stop tells that bot, once per stop (crash-notice.ts).
    const notices = crashNotices({ host: pluginHost.host, registry: opened.registry, bots: () => daemonParts?.bots?.bots, log: (line) => console.error(line) });
    // Which plugins' code runs, for whoever reads the log: a process is named by the plugin it began with alone.
    const stopRunLines = pluginHost.host.watch((s) => {
      if (s.state === "running") console.error(`[plugin-host] ${s.pluginId} is running`);
      if (s.state === "stopped" || s.state === "restarting" || s.state === "idle") void pickedFiles.saves.stop(s.pluginId);
    });
    const grantsHost = pluginHost;
    // A pick added or taken back: a host that runs programs, and the plugin's stdio servers, start again with it in
    // their fence (an added one once their calls end).
    const stopGrantRefence = pluginGrants.watch((id) => {
      void grantsHost.picksChanged?.(id)?.catch((err: unknown) => console.error(`[plugin-host] ${id}: ${(err as Error).message}`));
      void stdioMcp?.picksChanged(id).catch((err: unknown) => console.error(`[plugins] ${id}: ${(err as Error).message}`));
    });
    // One at a time (§5.4): when a one-at-a-time point's active entry stops (off, removed, stopped), the next takes over
    // and the user is told once, under the point's declarer (MOSS for a core point), as a voice that stops is.
    const activeNotices = new ActiveNotices({
      registry: opened.registry,
      language: () => uiLanguage(mossHome),
      filled: (point) => { if (point.name === "desktop.notifier") engineNotices.drop("desktop-notifier-unavailable"); },
      tell: (point, title, text, unavailable) => {
        if (unavailable && point.name === "desktop.notifier") {
          engineNotices.add({ kind: "desktop-notifier-unavailable", text });
          return;
        }
        console.error(`[plugins] ${point.name}: ${text}`);
        try {
          notifyService?.send(point.declaredBy === "core" ? BUNDLED_ROOT_PLUGIN : point.declaredBy.pluginId, { title, body: text });
        } catch (err) {
          console.error(`[plugins] ${point.name}: not shown (${(err as Error).message})`);
        }
      },
    });
    stopRegistryEvents = () => { stopEvents(); stopConnects(); stopGrantDrops(); stopPlaces(); notices.stop(); stopRunLines(); stopGrantRefence(); activeNotices.close(); suggestions?.close(); partConnects?.close(); };
    glossary = new GlossaryIndex({ registry: opened.registry });
    const notifyRouter = pluginHost.gate;
    // What a plugin runs outside its module, ended before a removal moves its data folder (`plugin.remove`, and the start's
    // completing of a removal that stopped part-way).
    const stopPluginProcesses = async (id: string): Promise<string[]> => {
    // What a plugin runs outside its module: its own host process, its supervised process and its stdio servers.
    // Only a process this call really ended is waited for and named (never another plugin's shared one).
    const ended = pluginHost?.stopOwn(id) ?? [];
    pluginSupervisor.stop(id);
    await stdioMcp?.stopPlugin(id).catch(() => undefined);
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 10 && ended.some(alive); i++) await new Promise((r) => setTimeout(r, 200));
    return ended.some(alive) ? ["its host process"] : [];
    };
    pluginMethods = {
      // `notify.send` from a plugin's UI layer, on its own connection: the plugin is the connection's, and the call goes
      // through the same router as its host half's (the `notify` capability, the same rules and rate).
      ...notifyLayerMethods(notifyRouter),
      ...commandMethods({ registry: opened.registry, host: pluginHost.host, peerRunsBot }),
      ...commandListMethods(opened.registry),
      ...pluginSettingsMethods(pluginHost.settings),
      ...glossaryMethods(glossary),
      // Its sealed cards (a development folder from the app, a removal or an update from the Plugins page) ask on the
      // daemon's one broker once the parts are up (`pluginsBroker`); before, they wait for it, bounded.
      ...pluginRegistryMethods({ connectPart: (id) => partConnects?.card(id) ?? Promise.reject(new ContractError("busy", "the plugins are still starting")), connectorIcon: (id) => connectorIcons?.of(id), partPicture: (plugin) => pictureNow(plugin, appIcons), connecting: (id, card) => connectThrough.pressed(id, card), stopProcesses: stopPluginProcesses, beforeRemove: (id) => askCloudComputers(id, "remove"), afterRemove: () => pluginGrants.kept(), beforeDisable: (id) => askCloudComputers(id, "switch-off"), componentInstalls: (door) => { componentInstall = door; }, personInstalls: (door) => { personInstall = door; wrappedNames = () => opened.registry.list().filter((r) => r.provenance.wrapped !== undefined).flatMap((r) => (typeof r.name === "string" ? [r.name] : [])); }, onRestart: (id) => notices.userRestarted(id), opened, host: pluginHost.host, home: mossHome, secrets: contractSecrets, os: hostOs(), openCard: brokerCardOpener(pluginsBroker), emit: (event) => void mossServer?.coreEvent(event), log: (line) => console.error(line), ...(pluginIndexes ? { indexes: pluginIndexes } : {}), ...(opened.updater ? { updater: opened.updater } : {}), ...(pluginReviews ? { reviews: pluginReviews } : {}),
        // The synced plugin list once it is up (`plugin.setComputers` refuses until then); a removal here goes to the
        // other computers as a delete.
        pluginList: {
          setComputers: (pluginId, target, computers) => {
            if (pluginListSync === undefined) throw new ContractError("busy", "the plugin list isn't synced with your other environments yet");
            pluginListSync.list.setComputers(pluginId, target, computers);
          },
          computersOf: (pluginId) => pluginListSync?.list.computersOf(pluginId),
          setOptedOut: (pluginId, device, out) => {
            if (pluginListSync === undefined) throw new ContractError("busy", "the plugin list isn't synced with your other environments yet");
            pluginListSync.list.setOptedOut(pluginId, device, out);
          },
          // Where the OK here came from when it was carried (`plugin.get`), and the update of a local plugin held back from
          // another computer's version (`plugin.update`).
          okFromOf: (pluginId) => pluginListSync?.list.okFromOf(pluginId),
          heldLocal: () => pluginListSync?.list.heldLocal() ?? [],
          updateHeld: (pluginId) => {
            if (pluginListSync === undefined) throw new ContractError("busy", "the plugin list isn't synced with your other environments yet");
            return pluginListSync.list.updateHeld(pluginId);
          },
        },
        computerNames: ownComputerNames, self: () => daemonParts?.node?.registry.self().name ?? "",
        deviceOfComputer: (name) => computerDeviceOf(ownDevices?.list() ?? [], name),
        onRemoved: (id) => {
          pluginListSync?.removed(id);
          connectorIcons?.removed(id);
          connectorCards.removed(id);
          void connectorSignIns.removed(id, (account) => signInMcpServers().has(`named:${account}`)).catch((err: unknown) => console.error(`[plugins] signing ${id}'s connectors out: ${err instanceof Error ? err.name : "error"}`));
        },
      }),
      ...pluginUiParts.methods,
      // The deletion lane: Settings › Erase everything (`home.erase`): on the person's yes the apps quit, the engine stops,
      // and `afterStop` erases.
      ...homeEraseMethods({
        home: mossHome, openCard: brokerCardOpener(pluginsBroker),
        arm: () => {
          eraseArmed = true;
          console.error("[erase] the person said yes: the apps quit and the engine stops, then everything is erased");
          if (pairSide) pairSide.pair.quit("quit");
          else resolvePairStopped("quit");
        },
      }),
    };
    pluginSyncRemove = (id) => removeForSync({
      stopProcesses: stopPluginProcesses, opened, host: pluginHost!.host, home: mossHome, secrets: contractSecrets, log: (line) => console.error(line),
      ...(pluginIndexes ? { indexes: pluginIndexes } : {}), ...(opened.updater ? { updater: opened.updater } : {}),
    }, id);
    // A removal that stopped part-way is finished at start, under `plugin.remove`'s own checks and keeping the data folder (a
    // plugin put in again since is never touched: its tree is not the one the mark was written for). Not awaited: a plugin
    // that still can't be finished stays switched off and marked, and the Plugins page says "partly removed".
    void completePendingRemovals({
      stopProcesses: stopPluginProcesses, opened, host: pluginHost.host, home: mossHome, secrets: contractSecrets, log: (line) => console.error(line),
      ...(pluginIndexes ? { indexes: pluginIndexes } : {}), ...(opened.updater ? { updater: opened.updater } : {}),
    }).catch((err: unknown) => console.error(`[plugins] finishing the removals left part-way failed: ${err instanceof Error ? err.message : String(err)}`));
    const host = pluginHost;
    const suggestHost = () => daemonParts?.bots?.host;
    // The person's own apps on a Mac: their card, and macOS's own question at the yes.
    partConnects = new PartConnects({
      registry: opened.registry, helper: (id) => host.helperFor(id), broker: pluginsBroker, picture: (id) => partPicture(id, appIcons),
      computer: () => daemonParts?.node?.registry.self().name ?? (computerNameFor(defaultDeviceName(machineName())) || "this Mac"),
      log: (line) => console.error(`[plugins] ${line}`),
    });
    partConnects.onEnd((id, end, card) => {
      suggestions?.partEnded(id, end);
      if (end === "not-allowed" && card !== undefined) void mossServer?.coreEvent({ type: "plugin_card_note", card, change: "connector-sign-in", note: "macOS doesn't allow it yet. Connect it again, or switch it on for MOSS Connect in System Settings › Privacy & Security." });
    });
    const setUpHere = () => daemonParts?.node?.registry.self().name ?? (computerNameFor(defaultDeviceName(machineName())) || "this environment");
    const setUpCards = new SetUpCards({ registry: opened.registry, broker: pluginsBroker, computer: setUpHere });
    setUpCards.onEnd((id, { yes, here, session }) => {
      suggestions?.setUpAnswered(id, yes, here ? undefined : setUpHere());
      // The steps are on the plugin's own page in Settings, of the program the conversation is in.
      if (yes && here) void mossServer?.openPlace(session === undefined ? "moss" : programOf(session), { kind: "settings", section: "plugins", item: `plugin:${id}.` }).catch((err: unknown) => console.error(`[plugins] the steps of ${id} didn't open: ${err instanceof Error ? err.message : String(err)}`));
    });
    const wisher = (session: string): string => {
      const v = daemonParts?.bots?.host.get(session);
      const name = v?.bot !== undefined ? daemonParts?.bots?.bots.records?.get(v.bot)?.name : v?.title;
      const who = plainText(typeof name === "string" ? name : (name as { en?: string } | undefined)?.en ?? "").slice(0, 120);
      // Always somebody: the person didn't add it.
      return v?.bot !== undefined ? (who === "" ? "One of your bots" : `The bot ${who}`) : who === "" ? "A session of yours" : `The session ${who}`;
    };
    const wishOf = (session: string, wish: { why: string }) => conversationWish(suggestHost(), session, wisher(session), wish);
    suggestions = new Suggestions({
      connectPart: async (session, plugin, wish) => { await underWish(wishOf(session, wish), () => partConnects!.card(plugin)); },
      setUp: async (session, plugin, wish) => { await underWish(wishOf(session, wish), () => setUpCards.card(plugin)); },
      said: (session) => lastSaid(suggestHost()?.history(session) ?? []),
      turn: (session) => { const h = suggestHost(), origin = h?.turnOrigin(session); return { side: h?.get(session)?.kind === "side-thread", own: origin !== undefined && origin !== "user" }; },
      lastOwn,
      tell: (session, text) => void suggestHost()?.deliver(session, { from: "notice", label: "Connected", text }).catch((err: unknown) => console.error(`[plugins] a conversation wasn't told of a connector: ${err instanceof Error ? err.message : String(err)}`)),
      sessions: {
        refusedSuggestions: (id) => suggestHost()?.refusedSuggestions(id) ?? [], refuseSuggestion: (id, key) => suggestHost()?.refuseSuggestion(id, key),
        suggestion: (id) => suggestHost()?.suggestion(id), setSuggestion: (id, s) => suggestHost()?.setSuggestion(id, s), suggestedBy: (plugin) => suggestHost()?.suggestedBy(plugin) ?? [],
      },
      plugins: () => opened.registry.list(),
      elsewhere: (session, plugin) => {
        // Only an attached session has `run_tool`; any other is offered what it could connect here.
        if (shellModeOf(suggestHost()?.get(session)?.shellMode) !== "attached") return [];
        const kind = suggestHost()?.get(session)?.bot === undefined ? "coding" : "bot", node = daemonParts?.node;
        return (pluginMcp?.remoteOnly(kind, undefined, suggestHost()?.get(session)?.bot) ?? []).filter((s) => s.plugin === plugin && s.home !== true).flatMap((s) => s.computers ?? []).map((name) => ({ name, online: node?.peers.directory().get(name)?.online === true }));
      },
      // The same door and the same card as the person's own press on the Plugins page; the card says which conversation wanted it.
      install: async (session, source, wish) => {
        return (await underWish(wishOf(session, wish), () => mossServer!.dispatch("plugin.install", { source }, { caller: { kind: "user", client: "app" }, role: "app" }))) as Awaited<ReturnType<SuggestDeps["install"]>>;
      },
      remove: async (id) => { await mossServer!.dispatch("plugin.remove", { id }, { caller: { kind: "user", client: "app" }, role: "app" }); },
      watch: (fn) => opened.registry.watch(fn),
      addedFrom: (session, id) => connectorCards.addedFrom(session, id),
      waiting: (session, id) => pluginWaits(session, id, true),
      log: (line) => console.error(line),
    });
    // A-M2 on B-M2's host: the model plugins load through it once the store answers, links or not, every session
    // created once they're up running on them (a test daemon handed `modelPluginHost` started its own at boot). Not
    // awaited: the links don't wait on plugin processes. One that finishes after a stop closes itself; a failure leaves
    // the compiled catalog, logged.
    // With no model plugin in the registry (a test daemon's own store, a home with them all off) nothing is overridden:
    // the sessions keep the SDK's own catalog and routing, and move onto the plugins live as the registry gains one
    // (`ModelPlugins.active`), with no restart.
    // A third party's oauth-pkce sign-ins renewed at their own token endpoints (oauth-renewal.ts): the keyed fetch's
    // token source renews near expiry and after a 401; a refused renewal signs the plugin out and says so.
    const oauthRenewal = createOAuthRenewal({
      store: contractSecrets, registry: opened.registry,
      // Only the computer that renews a sign-in posts its grant; another one asks it (lead L12). Before the sign-in
      // sync is up, here.
      route: (pluginId, secret, here) => signInGate.routePlugin(pluginId, secret, here),
      adoptNewer: (pluginId, secret) => signInGate.adoptNewerPlugin(pluginId, secret),
      onSignedOut: async (id) => { await pluginAuth?.announceAll(id).catch(() => undefined); },
      log: (line) => console.error(line),
    });
    pluginRenewHere = (pluginId, secret) => oauthRenewal.renewHere(pluginId, secret);
    signInSync?.router.setPluginGrant(pluginRenewHere);
    // The key sync now knows which plugin secrets are sign-ins (never synced as keys): the rest join it.
    // A plugin the registry doesn't know (removed, or its manifest not loaded) has its secrets counted as sign-ins.
    pluginSignIns = pluginSignInsOf(opened.registry, (pluginId, name) => oauthRenewal.handles(pluginId, name));
    void keySync?.scan().then(() => keySync?.catchUp()).catch(() => undefined);
    if (opts.modelPluginHost === undefined && modelPlugins === undefined) {
      // The model plugins' keyed fetch and secrets ride B's router as handlers (`addApiHandlers`), behind B's gate.
      const startAbort = new AbortController();
      modelPluginsAbort = startAbort;
      const outside = opts.pluginFetch ?? (typeof __MOSS_TEST_BUILD__ === "string" ? mappedNamesSeam(process.env.MOSS_TEST_OUTSIDE_WORLD) : undefined);
      modelPluginsStarting = startModelPlugins({
        signal: startAbort.signal, starts, settings: host.settings, connectionSwitched: (provider, off) => embeddedSessions.connectionSwitched(provider, off),
        registry: host.registry, host: host.host, pluginSecrets: host.pluginSecrets, home: mossHome, secrets, refreshers: credentialRefreshers, oauth: oauthRenewal,
        signingSecrets: contractSecrets,
        stopping: () => partsStopping || pluginHost !== host,
        addApiHandlers: (h) => host.addApiHandlers(h),
        // A test build only (compiled out of a real one): the acceptance run's own outside world, its fake search
        // backend and public site on loopback, by name; every other name keeps every rule (pinned-fetch.ts).
        fetch: pinnedFetch(outside),
        // What stands in for the network there stands in for it under the plugins' sockets too.
        ...(outside !== undefined ? { socketConnect: seamConnect(outside) } : {}),
        // A `network:public` fetch (the web plugin's WebFetch): one audit line each, the user's dangerous domains.
        audit: (line) => audit.append(line),
        dangerousAdded: () => dangerousDomainsAdded() ?? [],
        // A provider the user pointed at an endpoint of their own: its plugin reaches that origin alone, read live.
        userEndpoint: (id) => userEndpointOf(host.registry.get(id), settings),
        accountTokens: () => accountTokenSource(daemonLinks?.account, partsClock),
        accountUse: (id) => accountUseOn(contractSecrets, id),
        log: (line) => console.error(line),
      }).then(
        (started) => {
          if (partsStopping || pluginHost !== host) started.stop();
          else {
            modelPlugins = started;
            // The plugins' providers can be read in full now: the setup's read is complete from here on.
            void setup.refresh();
            // And what is reached with the person's account, for the internal jobs: no slot of theirs says it.
            if (accountProviders().size > 0 || started.plugins.catalog?.providers.some((p) => signingAdapterOf(p.id) !== undefined)) void internalRouter?.view.refresh();
          }
        },
        (err: unknown) => {
          // A stop while its catalog was being built: given up, as asked.
          if (partsStopping || pluginHost !== host) console.error("[model-plugins] not started: the engine stopped while its catalog was being built");
          else console.error(`[model-plugins] not started: ${err instanceof Error ? err.name : typeof err}; sessions use the SDK's compiled catalog`);
        },
      ).finally(() => { modelPluginsStarting = undefined; });
    }
    // A: a plugin's sign-ins (`plugin.auth.*`), for Settings and the welcome guide: a bundled model plugin's in its
    // provider's slot, another plugin's as its own secret. A change replaces the live sessions on that provider and
    // re-reads the internal jobs' view, as `credential.set` does.
    Object.assign(mossLaneHandlers, laneMethodHandlers(pluginAuthMethods(pluginAuth = createPluginAuth({
      registry: opened.registry, host: host.host, secrets, pluginSecrets: contractSecrets, oauthRenewal, origins: keyOrigins,
      connectors: {
        signIns: connectorSignIns,
        servers: (id) => Object.entries((opened.registry.get(id)?.manifest as { contributes?: { mcpServers?: Record<string, { type?: unknown }> } } | undefined)?.contributes?.mcpServers ?? {}).filter(([, s]) => s.type === "http").map(([name]) => name),
      },
      account: async () => {
        if (daemonLinks === undefined) return opts.links === false ? { signedIn: false } : undefined;
        const who = await daemonLinks.account?.status();
        return who?.signedIn === true ? { signedIn: true, ...(who.user?.email === undefined ? {} : { name: who.user.email }) } : { signedIn: false };
      },
      changed: async (id, auth) => {
        // The bots' view first, as `credentialChanged` does: a turn started on the event, or once the sign-in's call
        // returns, already sees it.
        await botKeys?.refresh();
        await setup.refresh();
        void pluginMcp?.askAgain(id).catch(() => undefined);
        mossServer?.coreEvent({ type: "plugin_auth_changed", id, auth });
      },
      // The person signed out: a default model on what the sign-in covered is replaced or taken away (setup-state.ts).
      signedOut: async (providers) => { for (const p of providers) await setup.providerRemoved(p); },
      credentialChanged: async (provider) => {
        replacedKeys.replaced(provider);
        // Another account's allowance, or none asked for any more.
        allowance.forget(provider);
        botWarnings.forget(provider);
        // The bots' view of the stored keys first, so the next bot turn runs on the key just added or removed.
        await botKeys?.refresh();
        await evictSessionsForCredential({
          list: () => mossDrivers.list(),
          providerOf: (sessionId) => runtime?.records.get(sessionId)?.providerId,
          legOf: (sessionId) => mossDrivers.legOf(sessionId),
          advisorProviderOf: (sessionId) => mossDrivers.advisorProviderOf?.(sessionId),
          evict: (sessionId) => mossDrivers.evict(sessionId),
          log: (line) => console.error(line),
        }, provider).catch((err: unknown) => { console.error(`[plugin-auth] replacing sessions on ${provider} failed (${err instanceof Error ? err.name : typeof err})`); });
        await internalRouter?.view.refresh().catch((err: unknown) => { console.error(`[plugin-auth] the internal jobs' view kept its set (${err instanceof Error ? err.name : typeof err})`); });
      },
      log: (line) => console.error(line),
    }), { self: () => daemonParts?.node?.registry.self().name ?? "", openCard: brokerCardOpener(pluginsBroker), nameOf: (id) => { const n = opened.registry.get(id)?.name; return typeof n === "string" ? n : undefined; }, bundled: (id) => { const r = opened.registry.get(id); return r !== undefined && isBundledMoss(r); }, emit: (event) => void mossServer?.coreEvent(event), log: (line) => console.error(line) })));
    byAccountOn = () => pluginAuth!.accountProvidersOn();
    // Lead L12's key sync: where a key came from, or which computer renews a sign-in, moved. Each sign-in that moved is announced as
    // `plugin_auth_changed` (the event the apps' sign-in rows already read again on), once a moment later, so a
    // catch-up burst of hundreds of records sends one event per sign-in, not hundreds.
    stopOriginAnnounce?.();
    stopOriginAnnounce = announceAuthOnOrigins({
      origins: keyOrigins, registry: opened.registry, auth: { list: (id) => pluginAuth!.list(id), originsOf: (id) => pluginAuth!.originsOf(id) },
      emit: (id, auth) => void mossServer?.coreEvent({ type: "plugin_auth_changed", id, auth }),
    });
    // The setup's providers read again now the plugins' sign-ins can be asked, and the default settled (a home with
    // one provider and an older build's written default gets that provider's recommended model).
    void setup.refresh();
    // Lane J: the plugins' stdio MCP servers. What a daemon before this one left running is reaped by its marks first
    // (this daemon holds the home's lock, so no other daemon of this home runs one). Without the plugin run files (no
    // guard, no fence), none is served.
    if (pluginRun !== undefined) {
      await reapStdioMcpLeftovers({ dir: stdioMcpRecordsDir(mossHome), log: (line) => console.error(`[plugins] ${line}`) });
      stoppedHere();
      const settingsFile = filePluginSettings(mossHome);
      stdioMcp = new StdioMcpLauncher({
        prepare: pluginStdioPrepare({
          registry: host.registry, guard: pluginRun, dataDir: (id) => pluginDataFolder(mossHome, id),
          settings: (id) => settingsFile.read(id), secrets: (id) => host.pluginSecrets.forPlugin(id),
          secretFiles: new PluginSecretFiles(mossHome),
        }),
        stderr: stdioStderrLog({ mossHome, log: (line) => console.error(`[plugins] ${line}`) }),
        records: stdioMcpRecordsDir(mossHome),
        picked: (id) => pluginGrants.fencePaths(id),
        onRestart: () => { void pluginMcp?.refresh(); },
        log: (line) => console.error(`[plugins] ${line}`),
      });
    }
    // B: the plugins' remote `http` MCP servers (a pasted MCP URL's included): the core is their MCP client, through its
    // pinned fetch to the url their OK named only (computers/http-mcp.ts). The test seam is the keyed fetch's own.
    const httpSeam = opts.pluginFetch ?? (typeof __MOSS_TEST_BUILD__ === "string" ? mappedNamesSeam(process.env.MOSS_TEST_OUTSIDE_WORLD) : undefined);
    const httpSettings = filePluginSettings(mossHome);
    connectorIcons = new ConnectorIcons({
      home: mossHome, registry: host.registry, fetch: pinnedFetch(httpSeam), log: (line) => console.error(`[plugins] ${line}`),
      changed: (id) => { const r = opened.registry.get(id); if (r !== undefined) void mossServer?.coreEvent({ type: "plugin_changed", id, state: r.state, enabled: r.enabled }); },
    });
    const httpMcp = new HttpMcpOpener({
      registry: host.registry, settings: (id) => httpSettings.read(id), secrets: (id) => host.pluginSecrets.forPlugin(id),
      // A local URL (this computer's own loopback, `localNames`) is never the outside world the test seam stands in for:
      // it is reached for real, as in a release build (14f's third table: the seam refused the run's fixture server).
      fetch: pinnedFetch(httpSeam), localFetch: pinnedFetch(undefined, { localNames: true }), signIns: connectorSignIns, log: (line) => console.error(`[plugins] ${line}`),
    });
    // A-M3: the plugins' host MCP servers, for the bots (`daemonBots`).
    point("plugins: plugin MCP made next");
    const pruneListed = () => {
      try {
        const now = loadSettings(dirs.settingsPath), listing = pluginMcp?.toolListing() ?? [];
        const pruned = pruneDroppedTools(now, listing);
        const next = noteFirstListing(pruned ?? now, listing) ?? pruned;
        if (next !== undefined) { saveSettings(dirs.settingsPath, next); connectorPermissions.noteWritten(next); toolSettings.noteWritten(next); }
      } catch (err) { console.error(`tool permissions: couldn't drop values for tools no longer listed: ${(err as Error).message}`); }
    };
    pluginMcp = new PluginMcp({
      // A plugin tool's marks (`runtime-sdk/turn-loop/plugin-extras.ts`): where its file goes, what it cost, and the pictures it may be handed.
      outputs: (session) => {
        // A disk with no room for a new folder: the file is then kept where it is and said so.
        let real: string;
        try { real = ensureOutdir(mossHome, session); } catch { real = outdirPath(mossHome, session); }
        const tree = daemonParts?.node?.tree.toTreePath(thisComputer(), real);
        return { real, ...(tree ? { tree } : {}) };
      },
      preview: (path) => makePreview(path, { side: 1568, maxBytes: 700_000 }),
      spend: async (session, callId, spend, estimate) => {
        // The ledger the Usage page reads (`moss.db`). A plugin that is told no asks for nothing.
        try {
          const ledger = daemonParts?.usage;
          if (ledger === undefined) throw new Error("the usage ledger isn't open");
          await (toolCosts ??= toolSpends(ledger, (id) => daemonParts?.bots?.host.get(id)))(session, callId, spend, estimate);
        } catch (e) {
          console.error(`[usage] could not record a tool's cost: ${String(e)}`);
          throw e;
        }
      },
      has: (session) => daemonParts?.bots?.host.get(session) !== undefined,
      showLate: async (session, paths) => { await showMade?.(session, paths); },
      sweepHeld: async () => { await placeHeld(mossHome); },
      inputFiles: async (o) => { const d = pluginInputFiles?.(o.as, o.session); return d === undefined ? { refused: "Pictures of yours can't be read here yet." } : copyInputPictures(d, o.refs, o.into, o.signal); },
      inputSizes: async (o) => { const d = pluginInputFiles?.(o.as, o.session); return d === undefined ? { refused: "Pictures of yours can't be read here yet." } : lookAtInputPictures(d, o.refs, o.signal); },
      // The user's tool setting: the one input to what a model is offered and to whether a call to a tool runs.
      availability: (server, tool) => toolSettings.availabilityOf(server, tool),
      picked: (id, key, bot) => {
        try { const v = hostSettings.get(id, key, bot); return v !== undefined && v !== hostSettings.field(id, key).default; } catch { return false; }
      },
      // A listing that no longer names a tool drops the user's value and "seen" mark for it, so the tool, listed again, is new and starts by
      // the rule; and what a connector lists the first time is kept, so what it adds later is new.
      onListed: pruneListed,
      prepareListed: async () => {
        // Only a possible deletion (or a connector's first listing) needs the validated, uninterrupted read-modify-write. Never save the async snapshot.
        const revision = authorityRevision(dirs.settingsPath);
        const homeRevision = authorityRevision(mossHome);
        const text = await readSettingsFile(dirs.settingsPath, "utf8");
        const snapshot = JSON.parse(text.replace(/^\uFEFF/, "")) as Settings;
        return () => {
          if (snapshot?.schemaVersion !== 3 || revision !== authorityRevision(dirs.settingsPath) || homeRevision !== authorityRevision(mossHome)) return pruneListed();
          try {
            const listing = pluginMcp?.toolListing() ?? [];
            if (pruneDroppedTools(snapshot, listing) === undefined && noteFirstListing(snapshot, listing) === undefined) return;
          } catch { /* malformed input goes through the normal settings reader */ }
          pruneListed();
        };
      },
      ...(stdioMcp !== undefined ? { stdio: stdioMcp } : {}),
      http: httpMcp,
      signInNeeded: (id, name) => connectorSignIns.waits(id, name),
      tasks: () => connectorTasks, starts,
      device: () => liveDeviceId,
      // (Names alone of its keys and sign-ins; a new value of one is told by its own event, below.)
      besides: async (id) => JSON.stringify([host.settings.valuesOf(id), (await contractSecrets.list({ kind: "plugin", pluginId: id })).map((m) => m.ref.name).sort()]),
      awake: (id) => id === openskyPlugin && ownBrowser.on,
      kept: keptListings(mossHome, () => registryMacKey(contractSecrets), (line) => console.error(`[plugins] ${line}`)),
      onIntroduced: ({ pluginId, info }) => void connectorIcons?.introduced(pluginId, info),
      onSignInNeeded: ({ pluginId, server, as }) => (as.kind === "session" ? connectorCards.missed(as.sessionId, pluginId, server) : undefined),
      // The plugin host's registry (the one it runs the plugins from; the same as `opened.registry` in production), as
      // the model plugins take it.
      registry: host.registry, host: host.host, self: thisComputer, log: (line) => console.error(`[plugins] ${line}`),
      // The computers that tick each per-computer server (lane J's node), read late: with no node yet, or a node without
      // the ticks, the list is empty and no per-computer server starts here (fail closed).
      computers: (server) => (daemonParts?.node as { mcpComputers?(server: string): readonly string[] } | undefined)?.mcpComputers?.(server) ?? [],
      // The other computers' own tools, each with its own schema, read late: an attached session finds them through Glossary
      // and runs them with run_tool; they are never registered as its tools (the owner's decision of 2026-12-18).
      otherServers: (kind, bot) => (daemonParts?.node as { mcpRemoteServers?(kind: "bot" | "side-thread" | "agent" | "coding", bot?: string, o?: { raw?: boolean }): import("./runtime-sdk/turn-loop/servers").BotMcpServer[] } | undefined)?.mcpRemoteServers?.(kind, bot, { raw: true }) ?? [],
      // A server whose plugin needs the network can't work while net.fetch can't cross the plugin host: it isn't
      // offered (nor started, nor waited for at a turn's start), and its plugin's log, on its Settings page, says why.
      notServed: ({ pluginId }) => {
        if (NET_FETCH_CROSSES_PLUGIN_HOST) return undefined;
        const caps = (host.registry.get(pluginId)?.manifest as { capabilities?: unknown } | undefined)?.capabilities;
        return Array.isArray(caps) && caps.some((c) => typeof c === "string" && c.startsWith("network:")) ? NET_FETCH_GAP : undefined;
      },
      pluginLog: (pluginId, line) => host.pluginLog(pluginId, [line]),
      // OpenSky's question whether a session may use an app (`approvals/app-access.ts`): the person's kept answer, or one card. A
      // bot's turn doesn't wait on the card; a coding agent's call does.
      appAccess: {
        meta: ACCESS_META, version: ACCESS_VERSION, takes: { ...BROWSER_CHOICE_TAKES, ...ASIDE_TAKES, ...LOOK_TAKES, ...(ownBrowser.shown ? { connect: true } : {}), ...(process.platform === "darwin" ? { question: true } : {}) },
        who: async ({ as, session }) => {
          const asker = as.kind === "peer" ? accessLink?.asker(as.device, session) : undefined;
          const far = as.kind === "session" ? undefined : await Promise.race([asker, Bun.sleep(1_000)]);
          const id = as.kind === "session" ? as.bot : far?.bot, bots = daemonParts?.bots?.bots;
          const bot = id === undefined ? undefined : bots?.records?.get(id);
          // (Said with each call: only a bot's reads how to ask for the answer to a question of macOS. Whether it may is looked at again when it asks.)
          const asks = process.platform === "darwin" && (as.kind === "session" ? questionTurn(session) !== undefined : far?.questions === true);
          return { ...(asks ? { [QUESTIONS_META]: true } : {}), [WHO_META]: whoOnScreen(bot === undefined ? undefined : { name: plainText(bot.name), ...(bot.face === undefined ? {} : { face: bot.face }) }, attachedPointerFrom(settings)) };
        },
        notice: (said, ask) => {
          const stop = StoppedNotice.safeParse(said);
          if (stop.success) return void stoppedOnScreen(stop.data.session);
          const look = LookNotice.safeParse(said);
          if (look.success) return botScreens.looked(look.data.session, look.data);
          const free = FreeNotice.safeParse(said);
          if (free.success) return browserChoice.free(free.data);
          const connection = connectionSaid(said);
          if (connection !== undefined) ownBrowser.heard(connection, ask);
        },
        gone: (sessions) => { browserChoice.gone(sessions); ownBrowser.gone(); atWork.gone(sessions); screenUse.gone(sessions); for (const s of sessions) botScreens.ended(s); },
        answered: ({ session, content }) => botScreens.answered(session, content),
        // The screen itself is looked at before it is asked about: the display is on, and the screen not locked, before the call begins.
        before: async ({ as, session, input }) => {
          botScreens.began(session, (input as { title?: unknown } | undefined)?.title, as.kind === "peer" ? as.device : undefined);
          if (!namesScreen((input as { code?: unknown } | undefined)?.code) || appAccess.refused(APP_ACCESS_FOREGROUND) || attachedPhone(session) !== undefined) return undefined;
          const who = await accessWho(as, session);
          return who === undefined ? undefined : botScreens.held(who.bot, ownId(session)) ? screenHeldLine(accessComputer()) : readyFor(APP_ACCESS_FOREGROUND, who);
        },
        over: ({ as, session }) => {
          const key = as.kind === "peer" && accessLink?.with(as.device) === true ? peerSession(as.device, session) : session;
          atWork.callOver(key);
          if (!screenLock.callOver(key)) display.callOver(key);
          screenUse.callOver(key);
          botScreens.callOver(session);
        },
        answer: async (question, { as, session, icon, request }) => {
          const macos = QuestionAsked.safeParse(question);
          if (macos.success) {
            const who = attachedPhone(session) === undefined ? await questionWho(as, session) : undefined;
            if (who === undefined || appAccess.readOnly(who.session)) return "decline";
            return { accept: await systemQuestions.ask(macos.data, who, { request }) };
          }
          const aside = AsideQuestion.safeParse(question);
          if (aside.success) return asideAnswer(aside.data, (mossServer?.connections() ?? []).filter((c) => c.role === "app").map((c) => (method, params, ms) => mossServer!.ask(c, method, params, ms)),
            () => screenLock.open(as.kind === "peer" && accessLink?.with(as.device) === true ? peerSession(as.device, session) : session));
          const blocked = BlockedQuestion.safeParse(question);
          const busy = blocked.success ? undefined : BusyQuestion.safeParse(question);
          if (blocked.success || busy?.success === true) {
            if (attachedPhone(session) !== undefined) return "decline";
            const there = as.kind === "peer" && accessLink?.with(as.device) === true ? await accessLink.asker(as.device, session) : undefined;
            if (as.kind === "peer" && there === undefined) return "decline";
            const bot = as.kind === "session" ? as.bot : undefined;
            const who: AccessAsker = there ?? { session, ...(bot === undefined ? {} : { bot }), waits: !(as.kind === "session" && (as.sessionKind === "bot" || as.sessionKind === "side-thread")) };
            // A routine's own run is over by the time the person has stopped, and nobody reads in it.
            return blocked.success ? browserChoice.blocked(blocked.data, who) : browserChoice.busy(busy!.data!, who, !(as.kind === "session" && as.sessionKind === "side-thread"));
          }
          const q = AccessQuestion.safeParse(question);
          if (!q.success) return "cancel";
          if (as.kind === "peer" && accessLink?.with(as.device) === true) {
            const stopped = atWork.refusal(peerSession(as.device, session));
            if (stopped !== undefined) return { refused: stopped };
            const there = await accessWho(as, session);
            if (botScreens.held(there?.bot, session)) return { refused: screenHeldLine(accessComputer()) };
            return there === undefined ? "cancel" : appAccess.ask(q.data, { ...there, icon: () => icon(q.data.id) });
          }
          // Attached to a phone, `js` runs here for its built-in browser alone: apps and the person's own browser are this environment's.
          const phone = attachedPhone(session);
          if (phone !== undefined) return { refused: phoneAccessLine(phone) };
          if (as.kind === "session" && botScreens.held(as.bot, session)) return { refused: screenHeldLine(accessComputer()) };
          return appAccess.ask(q.data, { ...(await accessWho(as, session))!, icon: () => icon(q.data.id) });
        },
      },
    });
    void ownBrowser.start();
    void pluginMcp.refresh();
    point("plugins: plugin MCP asked; the rest wired next");
    // A stdio server's command, arguments and environment may name the plugin's settings and secrets (`${setting:…}`,
    // `${secret:…}`, `${secretFile:…}`): one that couldn't be listed while its key was unset is listed as soon as the
    // user sets it (the app's key dialog), not at the next restart. Only the servers that name the key that changed
    // start again, once per half second at most: a page writing its other settings (up to 30 a minute) restarts
    // nothing, and a page can't change a setting a server names at all (`layerSet` refuses those).
    stopMcpSettings?.();
    const relistDue = new Map<string, Set<string>>(), askDue = new Map<string, string[]>();
    let relistTimer: ReturnType<typeof setTimeout> | undefined;
    const offWatch = host.settings.watch((c) => {
      const manifest = host.registry.get(c.pluginId)?.manifest, own = hostServersOf(manifest), servers = serversNamingSetting(manifest, c.key);
      // The plugin's own half may offer other tools by it: it is asked, and nothing of it starts again.
      if (own.length > 0) askDue.set(c.pluginId, own);
      else if (servers.length === 0) return;
      const due = relistDue.get(c.pluginId) ?? new Set<string>();
      for (const s of servers) due.add(s);
      relistDue.set(c.pluginId, due);
      // A turn the person sends before the gathering time ends waits for these servers too (`settled`).
      pluginMcp?.expectRelist(c.pluginId, [...own, ...servers]);
      relistTimer ??= setTimeout(() => {
        relistTimer = undefined;
        const batch = [...relistDue], asks = [...askDue];
        relistDue.clear();
        askDue.clear();
        for (const [pluginId, names] of batch) if (names.size > 0) void pluginMcp?.relist(pluginId, [...names]);
        for (const [pluginId, names] of asks) void pluginMcp?.askAgain(pluginId, names).catch(() => undefined);
      }, MCP_RELIST_DEBOUNCE_MS);
    });
    stopMcpSettings = () => {
      offWatch();
      for (const pluginId of relistDue.keys()) pluginMcp?.cancelExpected(pluginId);
      relistDue.clear();
      askDue.clear();
      if (relistTimer !== undefined) clearTimeout(relistTimer);
      relistTimer = undefined;
    };
    return opened.registry;
  };
  const thisComputer = (): string => daemonParts?.node?.registry.self().name ?? (computerNameFor(defaultDeviceName(machineName())) || "Computer");
  /** The bots' plugin turn hooks, once the bot side makes them: the in-process agents' tool calls go through them too. */
  let agentTurnHooks: TurnHooks | undefined;
  /** Whether the plugins' hooks are to be waited for: plugins on, their registry open or still opening, and the
   *  daemon's own bot side (which makes them). Off (plugins switched off, the registry gave up, a host's own bots), an
   *  agent has no plugin hooks to wait for. Safe mode is the app's (§5.8, the pair's status): the daemon's plugins and
   *  bot side run as usual in it, so the hooks are up. */
  let pluginsGaveUp = false;
  /** How the plugins reach the agents (spec §9.3, agents/plugin-reach.ts), once the bot side's drivers are made: their
   *  tools judged by the bots' approval check, run through this computer's router. */
  let agentReach: AgentPluginReachDeps | undefined;
  // The bot's own shell write roots as its sandbox draws them now, at a level (its grants among them); none before the
  // bot side is up.
  let botShellRoots: ((conversation: string | undefined, bot: string, level: Level | undefined) => readonly string[]) | undefined;
  // An agent or coding session's turn starting: what its conversation saw, kept as a bot's turn keeps it (the addresses
  // the user gave, the fetch budget); nothing kept before the bot side is up.
  let agentTurnSeen: ((sessionId: string, input: TurnInput, origin: TurnOrigin | undefined) => void) | undefined;
  // Which device a user's message came from, said to the model on the first message, a switch (or a rename) and after a
  // compaction (`sessions/device-line.ts`); bots and coding agents share one note of it. None before the bot side is up.
  let deviceLineTold: DeviceLineTold | undefined;
  const workshopFor = (opened: OpenedRegistry): PluginWorkshop => {
    const leftovers = opened.leftovers;
    return new PluginWorkshop({
      home: mossHome, os: hostOs(), registry: opened.registry, folders: opened.folders,
      userHome: opts.parts?.userHome ?? homedir(), computer: thisComputer(),
      ...(leftovers !== undefined ? { leftovers: (id: string, treeHash: string | undefined, from: Partial<PluginProvenance>) => leftovers.settle(id, { ...(treeHash !== undefined ? { treeHash } : {}), provenance: { by: "bot", at: 0, ...from } }) } : {}),
    });
  };
  const notStartedHost = (): never => { throw new Error("the plugin host isn't running"); };
  const daemonBots = async (registry: OpenedRegistry["registry"]): Promise<DaemonBotsInput> => {
    // The bots come from the plugin registry (`startPlugins`), and their hooks and MCP servers from its host.
    const host = pluginHost;
    const mcp = pluginMcp;
    // (`pluginMcp` asks through `pluginInputFiles`, set below once the fence and the sessions are up.)
    if (host === undefined || mcp === undefined) throw new Error("the plugin host isn't running");
    // Each bot conversation's seen web addresses (lane C's `SeenUrls`): a fetch of one runs without asking.
    // One fetch budget per conversation (the adversarial review's block): a session another one started is charged to
    // the bot's conversation or routine run it came from, whatever kind it is.
    let sessionsOf: (() => { get(id: string): { kind: string; parent?: string } | undefined } | undefined) | undefined;
    // Before the bot side is up no root can be known: no budget then, never a fresh one.
    const readElements = new ReadElements();
    const seenUrls = new SeenUrls({ rootOf: (id) => { const h = sessionsOf?.(); return h === undefined ? undefined : budgetRootOf(id, (s) => h.get(s)); } });
    // A code session's (or a bot's agent's) turns feed it as a bot's do: its WebFetch is judged by the same check.
    agentTurnSeen = (id, input, origin) => seenUrls.agentTurn(id, input, origin);
    // The conversations' shell grants (lane C's `SandboxGrants`, made with the drivers): a removed bot's go with it, and
    // a conversation's own when it ends.
    let shellGrants: SandboxGrants | undefined;
    // The card's "let its file tools change files in <folder>" answers, per conversation: ended with it (a resumed one asks again).
    const editFolderGrants = new EditFolderGrants();
    return {
      sideUp: (side) => {
        // The same switch governs both parts of the light writer's one request, including an answer still on its way.
        const suggestions = () => {
          let on = false;
          try { on = internalRouter !== null && host.settings.get("moss/composer", "nextMessages") === true; } catch { /* no composer */ }
          side.host.showInputQuestions(on);
        };
        suggestions();
        if (internalRouter !== null) {
          sessionLabels = new StatusLabels(side.host, mossLabelWriter(internalRouter, () => settings), () => Date.now());
          refreshLabels();
          settingsChangeListeners.add(refreshLabels);
        }
        const offSuggestions = host.settings.watch((c) => { if (c.pluginId === "moss/composer" && c.key === "nextMessages") suggestions(); });
        // A bot-built plugin's OK card names its builder as the user sees the bot (the workshop rule, §5.6).
        partsRegistry?.folders.setBotNames((id) => (side.bots.has(id) ? plainText(side.bots.effective(id).name) : undefined));
        const offBots = side.bots.onEvent((e) => {
          // Archived or removed lets the bot go: its kept shell grants, its waiting command cards and its socket disk go. One
          // only switched off (its plugin disabled or not loading) keeps them, and has them back as it was.
          const letGo = e.type === "bot_removed" && e.reason !== "off";
          if (letGo || e.type === "bot_deleted") connectorCards.botGone(e.id);
          if (letGo) { shellGrants?.forgetBot(e.id); waitingCommands?.forgetBot(e.id); appAccess.botGone(e.id); browserChoice.botGone(e.id); screenLock.botGone(e.id); systemQuestions.botGone(e.id); accessLink?.botGone(e.id); }
          // What it may always do with the screen, here and on the other environments, is over with it.
          if (letGo || e.type === "bot_deleted") { unlockAlways.gone(`bot:${e.id}`); questionAlways.gone(`bot:${e.id}`); accessLink?.goneForGood({ bot: e.id }); }
          // The notices of what the person read, archived or deleted go with it.
          if (letGo || e.type === "bot_deleted") { notifyService?.answered(e.id); phoneAlerts.settle(); }
          if (e.type === "bot_summary_changed") { coreNotices?.summary(e.summary.id, e.summary.unread); if (!e.summary.unread) desktopPort.read(); }
          if (e.type === "session_removed") { pluginMcp?.sessionEnded(e.id); coreNotices?.gone(e.id); talks.sessionRemoved(e.id); connectorCards.sessionEnded(e.id); waitingCommands?.forgetSession(e.id); appAccess.sessionEnded(e.id); screenLock.sessionEnded(e.id); systemQuestions.sessionEnded(e.id); browserChoice.sessionEnded(e.id); accessLink?.sessionEnded(e.id); unlockAlways.gone(`session:${e.id}`); accessLink?.goneForGood({ session: e.id }); }
          if (letGo || e.type === "bot_deleted") void socketDisks?.remove(e.id);
          // The person deleted a bot: its saved rules go too, so a bot made later with its id starts with none.
          if (e.type === "bot_deleted") { shellGrants?.forgetBot(e.id); void partsBroker.then((b) => b?.forgetBot(e.id)); }
        });
        endGrantsWhenSessionStops(side.host, editFolderGrants);
        const offEnded = side.host.watch((view) => {
          talks.sessionChanged(view);
          // An app allowed once is over with the turn that used it.
          if (view.status === "idle") { appAccess.turnEnded(view.id); browserChoice.turnEnded(view.id); accessLink?.turnEnded(view.id); }
          if (takesItsCards(view)) connectorCards.sessionEnded(view.id);
          if (view.status !== "stopped" && view.status !== "failed") return;
          pluginMcp?.sessionEnded(view.id);
          shellGrants?.forgetSession(view.id);
          appAccess.sessionEnded(view.id);
          screenLock.sessionEnded(view.id);
          systemQuestions.sessionEnded(view.id);
          browserChoice.sessionEnded(view.id);
          accessLink?.sessionEnded(view.id);
          void pluginHost?.preview?.ended(view.id);
          sessionSockets.end(view.id); // the sockets its commands made (`fence/socket-table.ts`) end with it
          // Windows (lane PW, should-fix c): the write grants its commands' current plan named, no other caller's, go.
          if (process.platform === "win32") windowsSessionEnded(view.id, (line) => console.error(line));
        }, { private: true });
        // The core's own updates for the notifiers (a bot's message, an agent's report, a routine's result, a card or a
        // question that waits), through the notify service (`notify/core-updates.ts`).
        let unreadAtStart: Map<string, boolean> | undefined;
        const notices = coreNotices = notifyService === undefined ? undefined : new CoreNotices({ host: side.host, sink: notifyService, phone: (u, preview, how) => { const push = () => { void phoneAlerts.notify(u, preview, how).catch(() => {}); }; if (deskNotices === undefined) push(); else void deskNotices.phone(u, push, how); }, name: (id) => (side.bots.has(id) ? plainText(side.bots.effective(id).name) : undefined), standing: (u) => phoneAlerts.standing(u), log: (line) => console.error(line),
          unread: (bot) => (unreadAtStart ??= new Map(side.bots.summaries().map((s) => [s.id, s.unread]))).get(bot) === true, over: () => phoneAlerts.settle() });
        phoneAlerts.settle();
        const offLeft = desktopPort.follow(side.host, (id) => notices?.isUnread(id) === true);
        const router = mossServer!.surfaces.router;
        const botNoticeOff = async (key: string) => ((await mossServer!.dispatch("plugin.settings.get", { id: "moss/notifications" }, { caller: { kind: "user", client: "app" }, role: "app" })) as { settings?: { key: string; value?: unknown }[] }).settings?.find((s) => s.key === key)?.value === false;
        const atDesk = async () => {
          const at = hostSupervision?.door.hostConn() ?? mossServer!.connections().find((c) => c.role === "app" && c.surface === "code");
          return at !== undefined && ((await mossServer!.ask(at, "app.atDesk", {}, 2_000)) as { active?: unknown }).active === true;
        };
        // What the bots' notifier shows the person here, while they are at this computer with MOSS open.
        const botsToldHere = async (kind?: string) => router.open("moss") && partsRegistry?.registry.entries("notifiers").some((e) => e.pluginId === "moss/notifications" && e.state === "active") === true && !(kind !== "message" && await botNoticeOff("needsYou")) && await atDesk();
        botsTold = () => botsToldHere();
        const desk = deskNotices = new DeskNotices({
          host: side.host, clock: new SystemClock(), desktop: desktopPort, level: () => deskLevelFrom(settings), inSight: (id) => router.inSight(id), watchSight: (fn) => router.watchSight(fn), open: () => router.open("code"), elsewhere: () => phoneAlerts.deskElsewhere(),
          // The person's "Sounds" switch, which stands with the bots' notices.
          silent: () => botNoticeOff("sounds"), atDesk,
          bots: { stands: (u) => notices?.stands(u) === true, told: async (u) => (u.kind !== "card" && phoneAlerts.botsElsewhere()) || (await botsToldHere(u.kind)) },
        });
        return () => { settingsChangeListeners.delete(refreshLabels); sessionLabels?.close(); sessionLabels = undefined; offSuggestions(); offBots(); offEnded(); notices?.close(); coreNotices = undefined; desk.close(); deskNotices = undefined; botsTold = undefined; offLeft(); };
      },
      registry: registry,
      // The engine titles a code session after a turn of it ends (§9.5 "Titles"), on the light model of its own model's
      // family (the default's when its provider can't serve it), never when the person turned titles off.
      ...(internalRouter === null ? {} : { titles: mossSessionTitles(internalRouter, () => settings), lightWriter: mossLightWriter(internalRouter, () => settings), labelWriter: mossLabelWriter(internalRouter, () => settings) }),
      icons: sessionIcons,
      projects: projectStore,
      ...(internalRouter === null ? {} : { projectSuggest: projectSuggester(internalRouter, () => settings) }),
      // The drop: the folders bots made in the plugins folder that the registry hasn't recorded yet (the fence lets their
      // sessions go on writing inside them).
      drops: { pending: (bot: string) => partsRegistry?.folders.pendingDrops(bot) ?? [] },
      // Lane B's plugin workshop (§5.6): a bot builds a plugin in its scratch, installs it for the user's OK, and edits
      // it in place afterwards under the workshop rule.
      ...(partsRegistry !== undefined ? { workshop: workshopFor(partsRegistry) } : {}),
      contacts: pluginContacts,
      // A bot's look at this computer's app (`AppScreenshot`): the app here draws the place (`app.window.render`).
      appScreenshot: {
        home: mossHome,
        render: async (params) => {
          const app = (mossServer?.connections() ?? []).find((c) => c.role === "app" && c.features.includes(APP_RENDER_FEATURE));
          if (app === undefined || mossServer === undefined) throw new Error((mossServer?.connections() ?? []).some((c) => c.role === "app") ? "the app on this environment is older than AppScreenshot" : "the app isn't running on this environment");
          const answer = AppRenderResult.safeParse(await mossServer.ask(app, "app.window.render", params, APP_RENDER_TIMEOUT_MS));
          if (!answer.success) throw new Error("the app's answer to app.window.render isn't one");
          return answer.data;
        },
        ownPlugins: (bot) => (partsRegistry?.registry.list() ?? []).filter((r) => r.provenance.by === "bot" && r.provenance.bot === bot).map((r) => r.id),
      },
      // #323: `user.send` to a `pill.target` entry runs its handler on the plugin host.
      ...(pluginHost !== undefined ? { pillTargets: pluginHost.host } : {}),
      // §7: a routine file that names a plugin's trigger type is armed through that plugin (read at each call: the plugin
      // host may have started again since).
      pluginTriggers: {
        arm: async (type, routine, fields, bot) => (pluginHost?.triggers ?? notStartedHost()).arm(type, routine, fields, bot),
        disarm: async (type, routine) => (pluginHost?.triggers ?? notStartedHost()).disarm(type, routine),
        uses: (type, routine, on) => pluginHost?.triggers.uses(type, routine, on),
        offered: () => pluginHost?.triggers.offered() ?? [],
        check: async (type, fields, bot) => (pluginHost?.triggers ?? notStartedHost()).check(type, fields, bot),
        starts: () => (partsRegistry === undefined ? [] : triggersToStart(partsRegistry.registry, (id, server) => connectorSignIns.waits(id, server) !== undefined)),
        onSaid: (fn) => pluginHost?.triggers.onSaid(fn) ?? (() => {}),
      },
      // The session panels' reads (sessions/panel-reads.ts): a model's context window from the catalog; and the plugin
      // MCP servers a session gets (the driver's own list), with how many belong to a plugin that has sign-ins and none
      // of them signed in.
      openAgentPage: (session, url) => openPage(programOf(session), url),
      contextWindowOf: (model) => {
        const w = rowForTag(model)?.contextWindow?.value;
        return typeof w === "number" && w > 0 ? w : undefined;
      },
      connectorsOf: async (view) => {
        const off = daemonParts?.bots?.host.pluginsOff(view.id) ?? [];
        const listed = pluginMcp?.servers(view.kind, view.backend, view.bot) ?? [];
        // One that waits for its first sign-in has listed nothing yet: it stands in the row all the same.
        const waits = pluginMcp?.signInsNeeded(view.kind, view.backend, view.bot) ?? [];
        const servers = [...listed.map((x) => x.plugin), ...waits.map((x) => x.plugin).filter((id, i, all) => all.indexOf(id) === i && !listed.some((x) => x.plugin === id))].map((plugin) => ({ plugin }));
        const waiting = new Map<string, boolean>();
        for (const plugin of new Set(servers.map((x) => x.plugin))) {
          const auth = await pluginAuth?.list(plugin).catch(() => []) ?? [];
          waiting.set(plugin, waits.some((x) => x.plugin === plugin) || (auth.length > 0 && !auth.some((a) => a.state === "signed-in" || a.state === "refreshing")));
        }
        const hasIcon = (id: string) => connectorIcons?.of(id) !== undefined || manifestIconOf(registry.get(id)?.manifest) !== undefined;
        const items = [...waiting].map(([plugin, needSignIn]) => ({ plugin, name: plainText(registry.get(plugin)?.name ?? plugin) || plugin, needSignIn, ...(off.includes(plugin) ? { off: true as const } : {}), ...(waits.some((x) => x.plugin === plugin) ? { canSignIn: true as const } : {}), ...(hasIcon(plugin) ? { icon: true as const } : {}), ...((names) => (names.length > 0 ? { servers: names } : {}))([...new Set(listed.filter((x) => x.plugin === plugin).map((x) => x.server))].slice(0, 32)) })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100);
        const facts = view.kind === "coding" ? daemonParts?.agents?.manager.pageFacts(view.id) : undefined;
        const entries = facts && agentReach ? agentPageEntries(agentReach, facts) : [];
        const on = servers.filter((x) => !off.includes(x.plugin));
        return { total: on.length, needSignIn: on.filter((x) => waiting.get(x.plugin) === true).length, items: items.map((item) => {
          if (item.off || item.needSignIn) return item;
          const pages = entries.filter((p) => p.plugin === item.plugin).slice(0, 32).map(({ id, name }) => ({ id, name: name.slice(0, 256) }));
          return pages.length ? { ...item, pages } : item;
        }) };
      },
      // (Both take up what ran before the start, once the sessions are up.)
      connectorTasks: { answer: (...a: Parameters<ConnectorTasks["answer"]>) => connectorTasks.answer(...a), restore: () => { connectorTasks.restore(); farCommands.restore(); } },
      farCommands,
      signInConnector: async (session, plugin) => {
        const servers = connectorSignIns.waitingOf(plugin);
        if (servers.length === 0) throw new ContractError("not_found", "This connector waits for no sign-in now.");
        await connectorCards.start(session, plugin, servers[0]!);
      },
      defaultModel: () => ({ model: turnModel(), ...(liveEffort?.() ? { effort: liveEffort() } : {}) }),
      // How a session that starts now picks its computer (the person's `computers.mode`, the one reader, live): each session
      // records its own at its start.
      shellMode: () => computersModeFrom(settings),
      // What an agent here offers to start with, for a bot of this environment and of another one that means this one.
      // With the agent's own default model as its last new session came up on it; the start page's preselection stays as it was.
      outputStyles: outputStyleStore,
      agentStartOptions: async (backend) => {
        const offered = await startOptions.options(backend);
        const own = offered.default === undefined ? daemonParts?.agents?.lists.ownModel(backend) : undefined;
        return own === undefined ? offered : { ...offered, default: { model: own } };
      },
      execTool: (bot) => scriptToolFrom(settings, bot),
      // Lane D's bot-side inputs (daemon-parts.ts `botSideOptions`): a plugin's model only where the user holds its
      // key (§6.1), from the same stored credentials the provider fill reads (`credentialPresenceFrom`), else the bot
      // falls back to the user's default and nothing asks; the routines' secrets and the user's time zone; and the
      // app's URL for a plugin's file.
      hasKeyFor: await (async () => {
        // A third party's model plugin provider is keyed only when signed in through it, or taking no sign-in (#328).
        const keys = await botKeyPresence(secrets, mossHome, {
          pluginSignedIn: async () => (await pluginAuth?.signedInProviders()) ?? new Set<string>(),
          keyless: () => pluginAuth?.keylessProviders() ?? new Set<string>(),
          log: (line) => console.error(line),
          changed: () => daemonParts?.bots?.modelsChanged(),
        });
        offBotKeysWatch?.();
        // `registry` is the plugin registry (`daemonBots`' argument: `startPlugins`' `opened.registry`): a plugin
        // installed, removed or switched reads the sign-ins again.
        offBotKeysWatch = registry.watch(() => { void keys.refresh(); void setup.refresh(); });
        botKeys = keys;
        return keys;
      })(),
      // The owner's ruling: a model or voice MOSS's own bundled plugin chose asks nothing. Bundled is the registry's
      // record source (a folder under the staged copy, never a manifest's claim), its folder inside this run's staged
      // copy, and its manifest still the bytes staging verified. A dev-folder or installed plugin of a bundled id is
      // refused at load (its id is reserved), and any record that isn't the staged one asks.
      bundledChoice: (p) => p.source !== "bundled" || bundledStaged === undefined ? undefined
        : stagedBotChoice({ folder: p.folder, stagedDir: bundledStaged.dir, digests: bundledStaged.digests }),
      routines: { secrets: contractSecrets, userTimeZone: () => personZone(settings) },
      // Lane BT: a plugin's bot-scoped settings, read and set per bot for the records (`bot.pluginSettings`).
      settingsList: settingsListWire.list,
      pluginSettings: pluginBotSettings({ registry, backend: filePluginSettings(mossHome), settings: () => pluginHost?.settings }),
      // A bot's model is one a plugin that is on offers (as the picker lists it), or one whose plugin is on while the
      // model plugins are still taking it in (their start or a rebuild), which the session then reopens on.
      composerModels: (session) => listModels(modelsDeps, { session }),
      refreshModels: () => localServerProbe.refresh(),
      modelOffer: (model) => modelOffer(model, {
        catalog: activeCatalog(),
        settling: installedModelPlugins() === undefined || installedModelPlugins()!.rebuilding,
        contributed: () => contributedProviders(registry.list()),
        userEndpoint: (provider) => providerBaseUrlFor(settings, provider) !== undefined,
      }),
      movedOn: (model, effort) => { const catalog = activeCatalog(), to = movedOn(catalog, model, effort); return to === undefined ? undefined : { ...to, text: movedText(catalog, to.from, to.model) }; },
      assetUrl: (pluginId, path) => `/_t/${encodeURIComponent(pluginId)}/${path.split("/").map(encodeURIComponent).join("/")}`,
      // The tools only other computers have, for an attached agent session's attach answer (`tree/run-tool.ts`).
      otherTools: (kind, bot) => pluginMcp?.remoteOnly(kind, undefined, bot) ?? [],
      compaction: (_view, model) => compactionPolicyFor(model),
      drivers: ({ side, node, main, broker, fence, agents, attachments, phones }) => {
        offlineParts = { side, ...(broker === undefined ? {} : { broker }) };
        attachedPhone = (session) => attachedPhoneName(attachments, phones?.() ?? [], session);
        attachedAway = (session) => {
          const at = attachments.get(session), self = node?.registry.self();
          return at !== undefined && self !== undefined && (node?.registry.byDevice(at) ?? node?.registry.get(at))?.name !== self.name;
        };
        environmentsNow = node === undefined ? undefined : environmentNames({ directory: node.peers.directory(), names: () => node.registry.list().map((c) => c.name), ...(phones === undefined ? {} : { phones }) });
        settingsPlace = (session) => {
          if (!node || (!attachments.isAttached(session) && shellModeOf(side()?.host.get(session)?.shellMode) !== "attached")) return {};
          const self = node.registry.self().name;
          return { attachment: { self, current: () => {
            const id = attachments.get(session);
            return id === undefined ? self : attachedPhone?.(session) ?? node.registry.byDevice(id)?.name ?? node.registry.get(id)?.name ?? id;
          } } };
        };
        sessionsOf = () => side()?.host;
        deviceLineTold = new DeviceLineTold({
          history: (id) => side()?.host.history(id) ?? [],
          device: (d) => { const r = ownDevices?.get(d); return r === undefined || r.revokedAt !== undefined ? undefined : { name: r.name, kind: r.kind, id: environmentIdOf({ name: r.name, device: d }) }; },
        });
        // The bots' Agent tool (the controller's ruling): lane K's manager, its starts judged by `agentStartPolicy`
        // (MOSS's own sandboxed agents with no card, any other by the level: no card at fully automatic, a card with
        // "Always allow" below it, refused at read-only; a side thread's only the former), at most "Agents at once" of them. A plugin's definition brings its words only.
        // One budget per root conversation, reset only by a turn the user's message starts (as `seenUrls`).
        const agentStarts = new AgentStarts({ rootOf: (id) => { const h = sessionsOf?.(); return h === undefined ? undefined : budgetRootOf(id, (s) => h.get(s)); }, perBot: () => agentsPerBotFrom(settings) });
        const agentModels = async (backend: string, computer?: string) => agents()?.manager.startOptions(backend, computer);
        const agentLook: NonNullable<AgentStartPolicyOptions["look"]> = async (q) => {
          const manager = agents()?.manager;
          if (manager === undefined) throw new ContractError("closed", "MOSS is still starting its agents; try again in a moment");
          return manager.lookAtStart(q);
        };
        const agentBackendIds = () => agents()?.backends().map((b) => b.id) ?? [];
        const definitionOf = (name: string) => agentDefinitionOf(registry, name);
        // C-M3: a bot's call that would ask raises a card on the daemon's one broker (lane C's `botApprovalCheck`); the
        // tools its host serves itself (the core tools and Glossary, under their plain names) are never taken for the
        // built-ins they may be named after. With no broker (no node), such a call is refused, never run unasked. A
        // bot's `AskUserQuestion` is asked of the user around it (lane D's questions; `session.answer` answers it).
        // The tools whose class the approvals hold to: a plugin's declared web search, page fetch and Browser tool
        // (`webSearch`, `webFetch`, `browserTools`: the routed plugin, server and tool, on the tree the user OK'd or the
        // build's copy; R1, F5). Any other plugin's tool of those names is judged as a tool.
        const built = builtCopy({ record: (id) => registry.get(id), staged: bundledStaged });
        const bundledTool = (ctx: BotSessionContext, tool: string): BundledToolKind | undefined => {
          const routed = mcp.routedTool(ctx.kind, tool, agentBackendOf(ctx), ctx.botId);
          return routed === undefined ? undefined : pluginWebTool(registry, routed.plugin, routed.server, routed.tool, { built });
        };
        const toolPlugin = (ctx: BotSessionContext, tool: string): string | undefined => mcp.routedTool(ctx.kind, tool, agentBackendOf(ctx), ctx.botId)?.plugin;
        // Stage 2: what `RequestAccess` granted each conversation's shell commands (a folder, hosts), and R1's class of a
        // folder on this computer, as the broker judges an edit's.
        const userHome = opts.parts?.userHome ?? homedir();
        // The pictures a plugin tool's call names, read as the session's own Read reads them (`sessions/input-pictures.ts`).
        pluginInputFiles = (as, session) => {
          const sessions = side()?.host;
          if (node === undefined || sessions === undefined) return undefined;
          const bot = sessions.callerOf(session).bot, kept = sessions.get(session)?.private === true ? undefined : daemonParts?.keptFiles;
          const files = replyFilesDepsFor(
            { tree: node.tree, fence, mossHome, userHome, self: node.registry.self().name, personReads, out: daemonParts?.outOf, records: () => sessions.history(session), kept: () => kept },
            as, bot,
          );
          // A session attached elsewhere names that environment's files.
          const at = attachments.get(session);
          const there = at === undefined ? undefined : node.registry.byDevice(at)?.name ?? node.registry.get(at)?.name ?? at;
          const elsewhere = there === undefined || there === node.registry.self().name ? undefined : (path: string) => node.tree.toDiskPath(there, path) ?? undefined;
          return {
            files, kept, session, bot, elsewhere,
            readTree: async (tree, offset, length) => {
              const d = await node.tree.readPart(tree, { as, encoding: "base64", offset, length });
              return d.encoding === "base64" ? Buffer.from(d.data, "base64") : Buffer.from(d.text, "utf8");
            },
          };
        };
        // What a call had made as it was stopped, shown in its conversation as `send_file` shows a file.
        showMade = async (session, paths) => {
          const sessions = side()?.host;
          if (node === undefined || sessions?.get(session) === undefined) return;
          const caller = sessions.callerOf(session), kept = sessions.get(session)?.private === true ? undefined : daemonParts?.keptFiles;
          const checks = replyFilesDepsFor(
            { tree: node.tree, fence, mossHome, userHome, self: node.registry.self().name, personReads, out: daemonParts?.outOf, records: () => sessions.history(session), kept: () => kept },
            caller, caller.bot,
          );
          await showFiles({ checks, record: (files, caption) => sessions.recordReplyFiles(session, files, caption), resolve: async (path) => ({ place: { path }, picture: isPictureName(basename(path)) }) }, paths);
        };
        // The person's tool homes too on macOS and Linux (`hostShellHeldFolders`, lane PW): never granted to a shell.
        const folderClass = (paths: readonly string[]) => pathsClassOnDisk(paths, {
          home: realOrSelfPath(userHome), os: hostOs(), mossHome: realOrSelfPath(mossHome),
          // One source on every system (the security reviewer's should-fix 3): Windows' registry read, as the card's and the draw's.
          pathFolders: hostShellHeldFolders(hostOs(), userHome),
        });
        // A folder outside the ordinary ones (another disk, /srv/site, D:\work, a dot-folder) that the person's decision opens: it must still pass the never-list at each look.
        // The person's read rules are a hook of the never-list (`personRule`): a folder a rule names (or one inside it, or one that holds a ruled-out place) is never given to a shell, by path comparison alone: no walk runs here. A folder that only holds files a pattern rule names is given, and the rule holds inside it through the sandbox and the file tools.
        const personRule = (f: string): string | undefined => {
          try { return personReadDeniedForGrant(f, personReads(), { userHome }); } catch { return "its read rules could not be checked"; }
        };
        // A folder given with no card is judged whole at each draw (a share it moved onto, or a look through it that is now cut short, ends it); one a card answered keeps the person's yes.
        const outsideOk = (f: string, o?: { auto: boolean }) => {
          const v = outsideFolderVerdict(f, {
            home: realOrSelfPath(userHome), mossHome: realOrSelfPath(mossHome), os: hostOs() === "macos" ? "macos" : hostOs() === "windows" ? "windows" : "linux",
            heldFolders: () => hostShellHeldFolders(hostOs(), userHome), pathClass: folderClass, personRule, ...(o?.auto === true ? {} : { recheck: true }),
          });
          return v.ok && (o?.auto !== true || v.card === undefined);
        };
        const grants = new SandboxGrants({ home: mossHome, isOrdinary: (f) => folderClass([f]) === "ordinary", isOutside: outsideOk, log: (line) => console.error(line) });
        shellGrants = grants;
        const levelOfSession = (ctx: BotSessionContext) => ctx.level ?? node?.registry.get(ctx.computer)?.level;
        // A turn the bot began by itself acts as at ask if risky at most (bots/unasked.ts). (Its sandbox and its tools stay those of its level: both have none.)
        const unasked = (session: string): boolean => side()?.unasked(session) === true;
        const judgedLevel = (ctx: BotSessionContext) => judgedAt(levelOfSession(ctx), () => unasked(ctx.sessionId));
        // The folders given to a shell with no card at fully automatic: one notice per turn, and a lapse before the next command when the level goes down mid-turn.
        const shellGrantsWatch = shellGrantWatch({ grants, levelOf: levelOfSession, notice: (n) => void engineNotices.add(n) });
        // What a session's sandbox is drawn from: the draw and its look made ahead off the loop take the same.
        const drawArgsOf = (ctx: BotSessionContext): [SandboxPolicy, BotSandboxOptions] => {
          const grantedWrite = blocking("bot sandbox: outside-folder rechecks", () => grants.folders(ctx.sessionId, ctx.botId, levelOfSession(ctx)));
          const pathFolders = blocking("bot sandbox: PATH and tool homes", () => hostShellHeldFolders(hostOs(), fence.home));
          return [blocking("bot sandbox: fence policy", () => fence.forCaller(ctx.caller).policy()), {
            mossHome: fence.mossHome, userHome: fence.home, level: levelOfSession(ctx),
            ...(process.platform === "win32" ? { windows: true } : {}),
            grantedWrite, ownFolders: [ctx.paths.scratch, ctx.paths.root],
            // Windows: the person's PATH from the registry at this draw (lane PW), as the command's own PATH. macOS and
            // Linux: the person's PATH folders and tool homes as their shell last answered too (never a write root).
            pathFolders,
          }];
        };
        // The held-link targets the off-the-loop look hands over for a session's next draw, once: `sandboxLookOf`
        // puts the value here and `sandboxOf` takes it (and passes it into the draw), so the draw the look was made
        // for reads no link and gets exactly the settings computed. A draw with nothing handed over looks itself.
        const handedHeldLinks = new Map<string, readonly string[]>();
        /** Whether the session works with no sandbox at its level now (`fence/open-level.ts`). */
        const openSession = (ctx: BotSessionContext): boolean => opensAt(levelOfSession(ctx), hostOs());
        const sandboxOf = (ctx: BotSessionContext) => (openSession(ctx) ? openSandbox() : drawnSandboxOf(ctx));
        const drawnSandboxOf = (ctx: BotSessionContext) => {
          const [policy, o] = drawArgsOf(ctx);
          const heldLinks = handedHeldLinks.get(ctx.sessionId);
          handedHeldLinks.delete(ctx.sessionId);
          return blocking("bot sandbox: draw", () => botSandboxSettings(policy, heldLinks === undefined ? o : { ...o, heldLinks }));
        };
        // The draw's look for repositories made ahead off the event loop (`botSandboxLookOffLoop`): an async caller awaits it,
        // and the synchronous draw right after finds it and walks nothing. A failure leaves the draw to look itself.
        const sandboxLookOf = async (ctx: BotSessionContext): Promise<void> => {
          // Never a throw, synchronous or not: what waits on it goes on, and the draw after it answers as it did before.
          try {
            if (openSession(ctx)) return;
            const [policy, o] = drawArgsOf(ctx);
            const heldLinks = await botSandboxLookOffLoop(policy, o);
            handedHeldLinks.delete(ctx.sessionId);
            handedHeldLinks.set(ctx.sessionId, heldLinks);
            while (handedHeldLinks.size > 64) handedHeldLinks.delete(handedHeldLinks.keys().next().value!);
          } catch { handedHeldLinks.delete(ctx.sessionId); /* the draw looks itself */ }
        };
        // Windows (lane WS): a bot's Bash and PowerShell are the core's (fence/win-shell-tools.ts), run through the fence's
        // Windows leg and held to the same settings the runtime gets (`sandboxOf`, under the driver's floors), since the
        // runtime has no Windows sandbox. Elsewhere none: the runtime's own Bash runs under Seatbelt or bubblewrap.
        const winSpawner = process.platform === "win32" ? fencedSpawner({ fence }) : undefined;
        const winFileFence = botFileFence(fence, mossHome, hostOs(), fence.home);
        const winShellTools = (ctx: BotSessionContext) => winSpawner === undefined ? [] : windowsShellTools({
          spawner: winSpawner, caller: ctx.caller, kind: ctx.kind, cwd: () => ctx.paths.scratch,
          sandboxReady: () => sandboxLookOf(ctx),
          open: openSession(ctx),
          sandbox: () => {
            if (openSession(ctx)) return openSandbox();
            const ff = winFileFence(ctx);
            const floored = botSandbox(withBotKeyReads(withSecretReads(sandboxOf(ctx), ff), ff), { ...(ff.userHome === undefined ? {} : { userHome: ff.userHome }), ...(ff.os === undefined ? {} : { os: ff.os }) });
            return floored;
          },
          userHome: fence.home, temp: fence.temp, mossHome,
          // Rule B: the level a background command starts under, so lowering it ends the command (below, after the parts).
          level: () => levelOfSession(ctx),
          // Rule B: a background command's end comes back to the conversation as a background task's notification.
          // The conversation's task report: a bot's Windows background command counts in its `waiting` as an agent's does.
          tasks: { started: (id: string) => daemonParts?.bots?.host.taskStarted(ctx.sessionId, id), ended: (id: string) => daemonParts?.bots?.host.taskEnded(ctx.sessionId, id) },
          ...(ctx.wake === undefined ? {} : { wake: (input: { task: string; status: "completed" | "failed" | "stopped"; text: string }) => ctx.wake!(input) }),
        });
        botShellRoots = (conversation, bot, level) => {
          const session = conversation ?? "";
          const paths = botPaths(mossHome, bot);
          return botShellWriteRoots(fence.forCaller({ kind: "session", sessionId: session, sessionKind: "bot", bot } as BotSessionContext["caller"]).policy(), {
            mossHome: fence.mossHome, userHome: fence.home, os: hostOs(), level, grants: grants.folders(session, bot, level), ownFolders: [paths.scratch, paths.root],
            pathFolders: () => hostShellHeldFolders(hostOs(), fence.home),
          });
        };
        // Lane M16: what runs a bot's command the person allowed on its card (bots/approved-run.ts). The fenced process, as the
        // bot's own session, its fence held to the bot's own reach at its level now (`reachFence`: the very sandbox its own
        // Bash is drawn with, its secret places and the MOSS home's key places read-denied) and the person's read rules; on
        // Windows the Windows leg with the settings its own Bash and PowerShell get. Where its level has no sandbox, neither has this.
        const approvedCtxOf = (job: { sessionId: string; bot: string | undefined }): BotSessionContext => {
          const bot = job.bot ?? "";
          return {
            sessionId: job.sessionId, botId: bot, kind: "bot", computer: main.self, level: node?.registry.effectiveBotLevel() ?? "read-only", paths: botPaths(mossHome, bot),
            caller: { kind: "session", sessionId: job.sessionId, sessionKind: "bot", bot },
          } as unknown as BotSessionContext;
        };
        const approvedReach = (job: { sessionId: string; bot: string | undefined }) => {
          const ctx = approvedCtxOf(job);
          const ff = winFileFence(ctx);
          return botSandbox(withBotKeyReads(withSecretReads(drawnSandboxOf(ctx), ff), ff), { ...(ff.userHome === undefined ? {} : { userHome: ff.userHome }), ...(ff.os === undefined ? {} : { os: ff.os }) });
        };
        const commandSpawner: import("./bots/approved-run").ApprovedRunnerOptions["spawner"] = async (job) => {
          await sandboxLookOf(approvedCtxOf(job));
          return winSpawner ?? await approvedRunFence(fence, approvedReach(job), personReads, hostOs(), { signal: job.signal }).then(({ fence: held, note }) => ({
            spawner: fencedSpawner({ fence: held, onPutAway: (e) => void engineNotices.add(putAwayNotice(e)), onHeldChange: (e) => void engineNotices.add(heldChangeNotice(e)) }), ...(note === undefined ? {} : { note }),
          }));
        };
        const pluginDrops = { folder: join(mossHome, "plugins"), dropped: (name: string, bot: string) => void partsRegistry?.folders.dropped(name, bot) };
        const approvedRuns: ApprovedRuns = {
          runner: approvedRunner({
            mossHome, userHome: fence.home, os: hostOs(), log: (line) => console.error(line),
            caller: (job) => ({ kind: "session", sessionId: job.sessionId, sessionKind: "bot", ...(job.bot === undefined ? {} : { bot: job.bot }) }) as BotSessionContext["caller"],
            // Linux looks for the places its read-deny patterns name first, without blocking the engine; a stop ends that too.
            // The reach's look for repositories made first off the loop (`sandboxLookOf`): the draws below walk nothing.
            spawner: commandSpawner, open: (job) => openSession(approvedCtxOf(job)), pluginDrops,
            ...(winSpawner === undefined ? {} : { windows: (job: { sessionId: string; bot: string | undefined }) => ({ sandbox: approvedReach(job) }) }),
          }),
          here: () => main.self,
          levelOf: (computer) => node?.peers.directory().get(computer)?.botLevel,
          gate: {
            get paused() { return side()?.gate.paused ?? false; },
            main: { runsHere: () => side()?.gate.main.runsHere() ?? false },
            mayAct: (view) => side()?.gate.mayAct(view) ?? false,
            watch: (fn) => side()?.gate.watch(fn) ?? (() => {}),
          },
          // Windows: each run holds one of the sandbox's accounts, so the background commands' caps count it with them.
          ...(winSpawner === undefined ? {} : { cap: (sessionId: string, mine: { session: number; all: number }) =>
            mine.all + windowsBackgroundCount() >= WIN_SHELL_BACKGROUND_ENGINE ? `${WIN_SHELL_BACKGROUND_ENGINE} background commands are running on this environment already, and no more can start`
            : mine.session + windowsBackgroundOf(sessionId).length >= WIN_SHELL_BACKGROUND_PER_SESSION ? `${WIN_SHELL_BACKGROUND_PER_SESSION} background commands of your conversation are running already`
            : undefined }),
          limitMs: APPROVED_RUN_MAX_MS,
          tasks: { started: (sessionId, id) => daemonParts?.bots?.host.taskStarted(sessionId, id), ended: (sessionId, id) => daemonParts?.bots?.host.taskEnded(sessionId, id) },
        };
        // Each conversation's running background commands and monitors (the driver's count), for the link race's interim.
        const liveTasks = new Map<string, number>();
        // Read once now, so a settings file that can't be read is told to the person at each start, not at the first bot's turn.
        try { personReads(); } catch (err) { console.error(`person-reads: ${(err as Error).message}`); }
        const granted = (ctx: BotSessionContext) => ctx.kind === "bot" && managesSettings(side()?.bots.records?.get(ctx.botId));
        // A run that is a copy of the conversation has its tools listed as it does; what acts on the settings is refused there as in any run.
        const likeChat = (ctx: BotSessionContext) => ctx.kind === "bot" || ctx.copyOf !== undefined;
        const setupTools = (ctx: BotSessionContext, origin: SettingsTools["origin"], started?: SettingsTools["started"]) => {
          if (!likeChat(ctx) || !managesSettings(side()?.bots.records?.get(ctx.botId)) || !broker) return [];
          const deps: SettingsTools & { bot: string } = {
            ...settingsPlace(ctx.sessionId), bot: ctx.botId, session: ctx.sessionId, home: mossHome, origin, ...(started ? { started } : {}), ...(environmentsNow === undefined ? {} : { environments: environmentsNow }),
            nameOf: (kind, id) => {
              const n = kind === "bot" ? side()?.bots.records?.get(id)?.name : kind === "plugin" ? registry?.get(id)?.name : side()?.host.get(id)?.title;
              return typeof n === "string" ? n.trim() || undefined : n?.en;
            },
            granted: () => granted(ctx),
            list: settingsListWire.list, routines: () => side()?.routines, changed: listChanged, terminal: terminalSwitch, texts: projectTexts,
            waiting: (id) => pluginWaits(ctx.sessionId, id), added: (id) => connectorCards.addedFrom(ctx.sessionId, id),
            request: async (req, signal) => (await broker.request(req, signal ? { signal } : {})).allowed,
            dispatch: (method, params) => mossServer!.dispatch(method, params, { caller: { kind: "user", client: "app" }, role: "app" }),
            step: params => showSetupStep(mossServer!, params),
            window: windowSettings,
          };
          return [...settingsTools(deps), secretsTool(deps, {
            receipt: (name, via) => {
              try { side()?.host.recordCore(ctx.sessionId, { type: "secret_saved", name, via }); }
              catch { console.error("[secrets] the saved card could not be recorded"); }
            },
            models: (id, index) => { const record = partsRegistry?.registry.get(id); return record === undefined || modelsCovered(record, index); },
            open: () => openSession(ctx), prompts: secretPrompts, computer: ctx.computer, blocked: () => dangerousDomainsAdded() ?? [],
            async command(command, variable, value, signal) {
              const job = { sessionId: ctx.sessionId, bot: ctx.botId, signal };
              // With no sandbox at its level it runs as any command of the session does.
              const open = openSession(ctx), made = open ? OPEN_SPAWNER : await commandSpawner(job);
              const spawner = "run" in made ? made : made.spawner;
              if (signal.aborted || !granted(ctx)) throw Error();
              return spawner.run({
                ...privateCommand(command, variable, value), who: { caller: ctx.caller }, cwd: ctx.paths.scratch,
                env: { ...(open ? openEnv() : { PATH: fencedPath(hostOs()), LANG: "en_US.UTF-8" }), HOME: fence.home, TERM: "dumb" },
                signal, timeoutMs: 120000, ...(winSpawner ? { shell: "bash", sandbox: approvedReach(job) } : {}),
              });
            },
          })].map((def) => settingsAtAttachment(deps, def));
        };
        // Only a sandboxed session can ask for more folders.
        const ownTools = (ctx: BotSessionContext): string[] => [...setupTools(ctx, () => "bot").map(t => t.name), ...(side()?.tools(ctx.sessionId) ?? []).map((t) => t.name), GLOSSARY_TOOL_NAME, ...(!openSession(ctx) ? [REQUEST_ACCESS_TOOL] : []), GET_FILE_TOOL, ...(likeChat(ctx) ? [...Object.keys(TALKING_NAMES), UPLOAD_TOOL] : []), ...COMPUTER_TOOL_NAMES, ...(suggestions === undefined ? [] : [SUGGEST_NAME]), RESOURCES_NAME, ...(agents() === undefined ? [] : ["Agent", "AgentModels", "TaskStop"])];
        ownToolsOf = ownTools;
        const checkOpts: Parameters<typeof botApprovalCheck>[1] = {
          // The card of a command outside the sandbox says the person's read rules won't hold for it, when they have some.
          readRulesHeld: () => { try { return personReads().held.length > 0; } catch { return false; } },
          hostTools: ownTools, unasked, spendsNothing: (session) => side()?.spendsNothing(session) === true,
          // The file tools' paths: one builder, shared with the tests of `botPathsJudge` (lane XC's C). Its run-later place
          // (the coordinator's ruling): what the session's sandbox write-denies (the runtime refuses it to the file tools
          // too), or, at every level and wherever it is, a run-later name, a `.git`, a git directory or a PATH folder.
          ...fileToolCheckOptions({
            userHome: opts.parts?.userHome ?? homedir(), userHomeReal: realOrSelfPath(fence.home), mossHome, localComputer: main.self, fence, os: hostOs(),
            levelOf: (c) => node?.registry.get(c)?.level,
            // One draw per check for the run-later places and the shell's roots (`shellRoots`, from this builder too).
            sandboxOf,
            folderClass,
          }),
          // The drop: a bot's file-tool write into a folder it makes new in the plugins folder names it as the builder.
          dropped: pluginDrops.dropped,
          // A bot's file-tool write into the plugins folder: the registry reads that plugin once it settles, whatever the
          // OS's file watch delivered.
          touched: (path: string) => partsRegistry?.folders.touched(path),
          // A bot's Bash sandbox is drawn from this computer's fence at its level (lane C's `botSandboxSettings`, below):
          // no network, writes to its own folders and temp at ask for risky actions, so a command it holds runs.
          // On Windows (lane WS8) only when the fence's Windows leg can run there (`moss-core sandbox setup` was run): its
          // tool refuses every command otherwise, and a command no sandbox holds is never judged as contained.
          commandsSandboxed: winSpawner === undefined || winSpawner.available,
          open: openSession,
          harmless: (ctx: BotSessionContext, command: string, cwd: string | undefined, shell: CommandShell) =>
            harmlessHere(command, { shell, cwd, roots: [ctx.paths.scratch, ctx.paths.root], userHome: opts.parts?.userHome ?? homedir(), mossHome, os: hostOs(), reads: personReads }),
          // Windows (lane WS9): a read-only command of the fenced Bash runs with no card once the fence is set up, as the
          // runtime's own Bash does on macOS and Linux; asked at each call, so a fence removed meanwhile stops it.
          ...(winSpawner === undefined ? {} : { fencedReadOnlyCommands: () => winSpawner.available }),
          agentStart: agentStartPolicy({
            contained: async (backend) => (await agents()?.manager.isContainedBackend(backend)) === true,
            // A definition inside another bot (`own-bot`, its own or its plugin's) isn't this bot's to start (§5.5).
            backends: agentBackendIds,
            // The agent by its own name in the start card's sentence, where it is one of MOSS's own plugins' (title-name.ts).
            name: (backend) => {
              const b = agents()?.backends().find((x) => x.id === backend) as { name?: string; pluginId?: string } | undefined;
              return b?.name === undefined || b.pluginId === undefined ? undefined : trustedTitleName({ kind: "plugin", record: registry.get(b.pluginId) }, b.name);
            },
            definition: (ctx, name) => agentDefinitionOf(registry, name, (pluginId, entryScope) => partsServe(registry, pluginId, { kind: ctx.kind, ...(ctx.botId === undefined ? {} : { bot: ctx.botId }) }, entryScope)), starts: agentStarts,
            running: (bot) => agents()?.manager.running(bot) ?? [],
            look: agentLook, modelsOf: agentModels, botModel: (ctx) => ctx.current().model,
            // A provider by the name MOSS's own catalog gives it; one a plugin brought is a field.
            providerName: (provider) => { const n = credentialDisplayNameFor(provider); return n === provider ? undefined : trustedTitleName({ kind: "engine" }, n); },
          }),
          // A bot's command that needs the person raises its card and doesn't hold the turn (bots/deferred-commands.ts).
          // Once the person allows one on its card, it runs by itself in the background (lane M16), through `approvedRuns`.
          ...(broker === undefined ? {} : { deferred: waitingCommands ??= deferredCommands({
            broker, clock: partsClock, warn: (line) => console.error(`[approvals] ${line}`), runs: approvedRuns,
            again: (ctx, command) => openSession(ctx as BotSessionContext) && touchesLiveFolders(command, ctx.paths.scratch, [ctx.paths.scratch]),
            // The bot side's host, read at each use (it comes up with the bots).
            host: {
              get: (id) => side()?.host.get(id),
              history: (id, x) => side()?.host.history(id, x) ?? [],
              length: (id) => side()?.host.length(id) ?? 0,
              recordCore: (id, event) => { const h = side()?.host; if (h === undefined) throw new Error("the bots aren't running"); return h.recordCore(id, event); },
              deliver: (id, input) => side()?.host.deliver(id, input) ?? Promise.reject(new Error("the bots aren't running")),
            },
          }) }),
          bundledTool,
          toolPlugin,
          pluginTitle: (id) => { const r = registry.get(id); const n = typeof r?.name === "string" ? r.name : r?.name?.en; return n === undefined ? undefined : trustedTitleName({ kind: "plugin", record: r }, n); },
          // The site the session's own browser tab is on (a bot's tab, or a user's coding session's own, which has no bot),
          // for the one card its acting calls ask per bot (or for the user's coding sessions) and site.
          browserElement: (ctx, ref) => readElements.get(ctx.sessionId, ref),
          browserHost: async (ctx) => {
            const svc = daemonParts?.browser?.service;
            if (svc === undefined) return undefined;
            const owner = ctx.botId === undefined ? { kind: "session" as const, session: ctx.sessionId } : { kind: "bot" as const, bot: ctx.botId };
            const tabs = await svc.list(browserCallerOf(ctx.caller), { owner });
            const url = tabs[0]?.url;
            let host: string | undefined;
            try { host = url === undefined ? undefined : new URL(url).hostname || undefined; } catch { host = undefined; }
            noteCheckedHost(ctx.sessionId, host);
            return host;
          },
          // A plugin's display-only tool (`contained` on the tree the user OK'd, which can't reach the network and only
          // reads MOSS's state): bound by the router to the plugin, server and tool it really reaches on this
          // computer, and judged at each call.
          containedTool: (ctx, tool) => {
            const routed = mcp.routedTool(ctx.kind, tool, agentBackendOf(ctx), ctx.botId);
            return routed !== undefined && pluginToolContained(registry, routed.plugin, routed.server, routed.tool, { built });
          },
          // A plugin's read-only tool (lane B's `pluginToolReadOnly`: `readOnly` on the tree the user OK'd, never a dev
          // folder, a networked server or one with no plugin fence here; or the build's copy's, such as the builder's
          // PluginNew): bound the same way, judged at each call, a read.
          readOnlyTool: (ctx, tool) => {
            const routed = mcp.routedTool(ctx.kind, tool, agentBackendOf(ctx), ctx.botId);
            return routed !== undefined && pluginToolReadOnly(registry, routed.plugin, routed.server, routed.tool, { built });
          },
          // What the user set for this tool in Settings (Tools), read live from the connector store at each call.
          log: (line) => console.error(`[approvals] ${line}`),
          resultTitle: command => {
            const row = pluginMcp?.toolListing().find(s => command.startsWith(`mcp__${s.server}__`));
            return row?.tools.find(t => command === `mcp__${row.server}__${t.name}`)?.title;
          },
          // OpenSky's `js` asks the person itself, app by app, so it needs no card of its own, wherever it runs (`asksPerAppHere` there).
          askedPerApp: (ctx, tool, input, level) => {
            const at = parseMcpToolName(tool);
            if (at === null) return false;
            const here = main.self;
            const nameOf = (c: string) => node?.registry.byDevice(c)?.name ?? node?.registry.get(c)?.name ?? c;
            const attached = attachments.isAttached(ctx.sessionId) || shellModeOf(side()?.host.get(ctx.sessionId)?.shellMode) === "attached";
            const field = mcp.fields(at.server, at.tool).computer;
            const named = field === undefined ? undefined : input[field];
            const on = callRunsOn({
              self: here, ...(attached ? { attached: { name: nameOf(attachments.get(ctx.sessionId) ?? here), follows: mcp.followsAttach(at.server, at.tool), phone: attachedPhone(ctx.sessionId) !== undefined } } : {}),
              ...(typeof named === "string" ? { named: nameOf(named) } : {}), computers: mcp.placement(at.server, at.tool)?.computers ?? [],
            });
            if (on !== undefined && on !== here) {
              // It runs elsewhere: judged there. No card here only when that environment asks app by app, and asks here.
              const device = node?.registry.get(on)?.device;
              return device !== undefined && accessLink?.with(device) === true && node?.mcpAsksPerApp(on, at.server, at.tool) === true;
            }
            if (on !== here || !asksPerAppHere(mcp, at.server, at.tool)) return false;
            appAccess.judged(ctx.sessionId, level);
            return true;
          },
          toolSetting: (_ctx, tool) => toolSettingFor(connectorPermissions, pluginMcp?.toolListing() ?? [], tool, (server, name) => toolSettings.availabilityOf(server, name)),
          seenUrl: (ctx, url) => seenUrls.seen(ctx.sessionId, url),
          pluginSays: (ctx, tool, input, callId) => pluginMcp?.cardRows(tool, input, ctx.caller, callId),
          pricing: (session, callId, on) => side()?.host.pricing(session, callId, on),
          fetchBudget: (ctx, url) => seenUrls.take(ctx.sessionId, url),
          // Where a message goes (lane D's one resolution): the bot's own sessions, or a level no wider than its own.
          messageTarget: (ctx, to) => {
            const s = side();
            const contact = pluginContacts.named(ctx.sessionId, to);
            if (contact !== undefined) return { session: contact.to, own: false, computer: ctx.computer, label: contact.to, plugin: { id: contact.plugin, name: contact.name } };
            return s === undefined ? undefined : sendMessageTarget({ host: s.host, bots: s.bots }, ctx.sessionId, to);
          },
          // The link race's interim: while a background command runs, a write inside its folders isn't contained.
          liveShell: (ctx) => (liveTasks.get(ctx.sessionId) ?? 0) > 0,
          // The card's "Let it work in <folder>" for an edit outside the shell's folders at accept edits: the file tools only, for the conversation (the shell's roots are its sandbox's alone).
          editFolders: {
            has: (ctx, real) => editFolderGrants.has(ctx.sessionId, ctx.botId, real, hostOs()),
            offer: (_ctx, real) => editFolderOffer(real, { home: realOrSelfPath(userHome), mossHome: realOrSelfPath(mossHome), pathFolders: () => hostShellHeldFolders(hostOs(), userHome), os: hostOs() }),
            grant: (ctx, folder) => editFolderGrants.grant(ctx.sessionId, ctx.botId, folder),
          },
        };
        // Bot conversations read the same two choices for file tools as for commands.
        // The agent bridge keeps the unmodified session policy and all five levels.
        const botCheckOpts = { ...checkOpts, levelOf: (computer: string) => {
          const known = node?.peers.directory().get(computer);
          return known?.botLevel ?? known?.level;
        } };
        const check = broker === undefined ? undefined : botApprovalCheck(broker, checkOpts);
        const checkBot = broker === undefined ? undefined : botApprovalCheck(broker, botCheckOpts);
        const baseTools = botCoreTools({
          side: { tools: (id) => side()?.tools(id) ?? [], stopFork: async (session, id) => await side()?.bots.stopFork(session, id) ?? false },
          agents: { manager: () => agents()?.manager, backends: agentBackendIds, levelOf: (ctx) => { const at = judgedLevel(ctx); return at === levelOfSession(ctx) ? ctx.level : at; }, definition: definitionOf, modelsOf: agentModels, opened: (ctx) => agentStarts.opened(ctx.sessionId), keyShown: (ctx, start) => agentStarts.keyShown(ctx.sessionId, { ...start, computer: start.computer === "" ? ctx.computer : start.computer }), settled: (ctx, start, end) => agentStarts.settled(ctx.sessionId, { ...start, computer: start.computer === "" ? ctx.computer : start.computer }, end) },
          // A command the person allowed, running in the background (lane M16), stops by its task id through TaskStop; on
          // Windows (lane WS7) the core's background commands too.
          stopTask: async (ctx: BotSessionContext, id: string) =>
            connectorTasks.stopFor(ctx.sessionId, id) ?? farCommands.stopFor(ctx.sessionId, id) ?? (await waitingCommands?.stopTask(ctx.sessionId, id)) ?? (process.platform === "win32" ? answerWindowsTask(ctx.sessionId, "TaskStop", { task_id: id }) : null),
          stopReaches: process.platform === "win32" ? "background" : "approved",
        });
        // Whether the conversation's shell can already write `folder`: inside its drawn write roots now (at accept edits
        // the home's ordinary top-level folders), by real paths only. On any doubt, no (the card is asked).
        const writableAlready = (ctx: BotSessionContext, folder: string) => {
          try { return grantsCover(sandboxOf(ctx).filesystem?.allowWrite ?? [], folder, hostOs()); } catch { return false; }
        };
        /** How a bot's shell commands are let into a folder, whoever asks (the bot's `RequestAccess`, or MOSS for a stopped command). */
        const accessDeps: RequestAccessDeps | undefined = broker === undefined ? undefined : {
          broker, grants, open: openSession, pathClass: folderClass, home: userHome, levelOf: judgedLevel, writable: writableAlready, writableReady: sandboxLookOf, mossHome,
          pathFolders: () => pathFolders(hostOs() === "windows" ? process.env.Path ?? process.env.PATH : process.env.PATH, hostOs()),
          heldFolders: () => hostShellHeldFolders(hostOs(), userHome), personRule, record: (line) => console.error(line), granted: (c, f) => shellGrantsWatch.granted(c, f),
        };
        // A bundled tool's result as it came back: a web search's hits are seen addresses; a browser read's elements are noted.
        const observeToolResult = (ctx: BotSessionContext, tool: string, response: unknown, toolInput: unknown) => {
          const kind = bundledTool(ctx, tool);
          if (kind === "web-search") seenUrls.searchResult(ctx.sessionId, response);
          else if (kind === "browser" && (toolInput as { verb?: unknown } | undefined)?.verb === "read") readElements.note(ctx.sessionId, response);
        };
        // The plugins' tools on an agent's bridge (spec §9.3): each call meets the plugins' hooks, is judged by this same
        // check as the same call in the session that owns it (the agent's own session on the card; its bot's level and
        // saved rules, or the user's coding session's own), and runs where its server is, as the agent's session.
        agentReach = {
          servers: (kind, backend, bot, opts) => mcp.servers(kind, backend, bot, opts),
          settled: async (ms) => { await mcp.settled(ms); },
          stillStarting: () => mcp.stillStarting(),
          waiting: pluginWaits,
          loads: loadsForgotten,
          resources: mcp,
          runner: node?.mcp ?? localMcpRunner(mcp, thisComputer, { scratch: (session) => { const tree = daemonParts!.bots!.bots.scratchFor(session); return { real: join(opts.parts?.userHome ?? homedir(), ...tree.split("/").slice(2)), tree }; } }),
          hooks: agentHookSource({ hooks: () => agentTurnHooks, plugins: () => opts.plugins !== false, registryGaveUp: () => pluginsGaveUp, ownBots: () => opts.parts?.bots === undefined }),
          registry,
          judge: agentToolJudge(check),
          // What a harness session's transfer reads or writes on THIS disk: the bots' paths judge (the level, the fence, the person's read rules and the
          // key files, its one card from this broker), over the agent session's own check context: as a Read or Write of the same path by the same session.
          ...(broker === undefined ? {} : { judgeHere: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => botPathsJudge(broker, checkOpts)(ctx, origin, signal) }),
          // MCP Apps: a plugin tool's page, bound where the agent's call is served (the plugin MCP's own listing and reads).
          // One that ran on another of the person's environments is listed and read there, through the one door.
          mcpApps: { service: mcpApps, ui: {
            tools: (server, tool, at) => (at === undefined ? mcp.uiTools(server, tool) : (daemonParts?.node as { mcpUiTools?: ComputerNode["mcpUiTools"] } | undefined)?.mcpUiTools?.(at, server) ?? []),
            read: async (server, tool, uri, as, o) => {
              if (o?.at === undefined) return mcp.readUi(server, tool, uri, as, o);
              const there = daemonParts?.there;
              if (there === undefined) throw new ContractError("computer_offline", `${o.at} can't be reached now.`);
              const { name, result } = APP_METHODS.mcpAppRead;
              return result.parse(await there.act(o.at, { method: name, params: { environment: o.at, server, tool, uri } }, "environment")).contents as UiResourceContent[];
            },
          } },
          // What a code session's (or a bot's agent's) plugin call saw, kept as a bot's call's is.
          observeResult: (ctx, tool, response, toolInput) => observeToolResult(ctx, tool, response, toolInput),
          // An attached session's environments (`tree/run-tool.ts`): where it is, where it has been, the tools only others have.
          ...(node === undefined ? {} : {
            environments: {
              of: (sessionId: string) => {
                // Attached by its record (`shellMode`) from its start, or by the book once its routing was made.
                if (!attachments.isAttached(sessionId) && shellModeOf(side()?.host.get(sessionId)?.shellMode) !== "attached") return undefined;
                const self = node.registry.self().name;
                const nameOf = (at: string): { name: string; phone?: true } | undefined => {
                  const phone = phones?.().find((p) => p.device === at || p.name === at);
                  if (phone !== undefined) return { name: phone.name, phone: true };
                  const c = node.registry.byDevice(at) ?? node.registry.get(at);
                  return c === undefined ? undefined : { name: c.name };
                };
                const at = attachments.get(sessionId);
                const now = at === undefined ? { name: self } : nameOf(at) ?? { name: self };
                const visited = attachments.seen(sessionId).map((v) => nameOf(v)?.name).filter((n): n is string => n !== undefined);
                return { attached: now.name, ...(now.phone === true ? { phone: now.name } : {}), visited };
              },
              tree: { directory: node.peers.directory(), names: () => node.registry.list().map((c) => c.name), ...(phones === undefined ? {} : { phones }) },
              remoteOnly: (kind: "agent" | "coding", backend: string, bot?: string) => mcp.remoteOnly(kind, backend, bot),
            },
          }),
          log: (line) => console.error(`[agents] ${line}`),
        };
        // Lane XC: the other computers' live folders in a bot's shell (mount/engine-mounts.ts); the manager follows the registry.
        // Support is read before every command: THE SWITCH first (on for macOS), then the OS's way: macOS the helper beside
        // the engine (`moss-mount`), Linux the launcher pair (`moss-mount` beside the engine, root's alone, asked `--bwrap-paths`).
        const mountLog = (line: string) => console.error(`[mounts] ${line}`);
        const mountSupport = mountSupportHere(hostOs(), { log: mountLog });
        // Each live mount, told to drop what its helper kept of a computer whose read rules changed (mount/invalidators.ts).
        const mountInvalidators = new MountInvalidators();
        // Windows: each bot's live folder served by `moss-mount.exe`, started by the engine (mount/windows-mounts.ts); its
        // requests answered by the wiring below, read when a mount starts.
        let mountWiredLate: MountWiring | undefined;
        const windowsStarter = hostOs() !== "windows" ? undefined : new WindowsStarter({
          helperPath: async () => { const w = await windowsMountPieceAsync(); return "helper" in w ? w.helper : undefined; },
          requests: (computer, sessions) => {
            const w = mountWiredLate;
            if (w === undefined || sessions[0] === undefined) return async () => { throw new MountError("EIO", "this environment's live folders aren't ready"); };
            return w.requests(computer, sessions[0]);
          },
          writable: () => true,
          log: mountLog,
        });
        const mounts: MountManager | undefined = node === undefined ? undefined : engineMounts({
          os: hostOs(), mossHome, registry: node.registry, live: liveMounts, support: mountSupport,
          ...(hostOs() === "windows" ? { supportLater: async () => {
            if (!mountSwitchOn("windows")) return mountSupport();
            const piece = await windowsMountPieceAsync();
            return thisComputerMountSupport("windows", { windows: () => piece });
          } } : {}),
          records: engineRecords, recordsShared: recordsPlace.shared,
          // macOS: the helper beside the engine (`moss-mount`), started for each place at a bot's first command.
          ...(hostOs() === "macos" ? { starter: new HelperStarter({
            runDir: join(mossHome, "run"), helperPath: () => macosHelperPath(),
            // Each request as a session still using the place (the one whose read it is: `mountRequests` stamps reads as the
            // place's first), read at each call: a mount outlives the session that started it while a side thread keeps it.
            requests: (computer, sessions, point): MountRequests => async (method, params, signal) => {
              // While it is still starting (the kernel's first calls come before it is live) the place's sessions are
              // the ones it was started for.
              const first = mounts?.sessionsAt(point)[0] ?? sessions[0];
              if (mountWired === undefined || first === undefined) throw new MountError("EIO", "no session uses this mount now");
              return mountWired.requests(computer, first)(method, params, signal);
            },
            // The write lock opens only while a command holding a grant there runs (`MountHandle.holdWritable`).
            writable: () => false,
            ...(process.getuid ? { uid: process.getuid() } : {}), log: mountLog,
            tellPerson: (text) => void engineNotices.add({ kind: "mount-stuck", text }),
          }) } : {}),
          ...(windowsStarter === undefined ? {} : { starter: windowsStarter }),
          // Told to the person where they see it (the engine notices), once: why their other computers' folders wait.
          tellPerson: (text) => void engineNotices.add({ kind: text === NO_PACKAGE_LINE ? "mount-no-package" : "mount-restart", text }),
          // Linux: no launcher a deb or rpm put in place (an AppImage, a server install): the person is told once, when another computer is paired.
          noPackage: () => { const p = linuxLauncherPair(realLauncherPairDeps({ log: mountLog })); return "why" in p && p.noPackage === true; },
          invalidators: mountInvalidators,
          ...(process.getuid ? { uid: process.getuid() } : {}), log: mountLog,
        }).manager;
        if (node !== undefined) {
          // Another computer's read rules changed: every live mount of it drops what its helper kept. This computer's own: every other computer is told.
          node.onReadRules((computer) => { const n = mountInvalidators.invalidate(computer); if (n > 0) mountLog(`${computer}'s read rules changed: ${n} live folder(s) told to drop what they kept`); });
          watchPersonReads(personReads, () => void node.readRulesChanged().catch((err: unknown) => mountLog(`the read-rule notice wasn't sent: ${err instanceof Error ? err.message : String(err)}`)), { mossHome });
        }
        // The sessions the factory made, for a mount's requests and grants (each reaches the other computer as that
        // session's own tree call: its caller, its level now); let go with the session's live folders.
        const mountSessions = new Map<string, BotSessionContext>();
        const mountWired: MountWiring | undefined = mounts === undefined || node === undefined ? undefined : mountWiring({
          os: hostOs(), mossHome, manager: mounts, tree: node.tree, log: mountLog, invalidators: mountInvalidators,
          callerOf: (s) => {
            const ctx = mountSessions.get(s);
            if (ctx === undefined) return undefined;
            // As the tree hand-off's (driver.ts): the strictest of the session's own level and this computer's (the
            // target computer's is added by the tree's reach itself).
            const level = strictestLevel([judgedLevel(ctx), node?.peers.directory().get(ctx.computer)?.botLevel].filter((l): l is Level => l !== undefined));
            return { as: ctx.caller, ...(level === undefined ? {} : { level }) };
          },
        });
        mountWiredLate = mountWired;
        if (windowsStarter !== undefined && mounts !== undefined && mountWired !== undefined) {
          // A bot command's sandbox account leased on its live folders for the command's life (fence/win-fenced.ts).
          setWindowsMountLeaser(windowsLeaser({
            starter: windowsStarter, sessionsAt: (point) => mounts.sessionsAt(point),
            takeGrants: (session, command) => mountWired.takeGrants(session, command),
            holds: (account, key) => mountWired.holds(account, key), tell: (session, line) => mounts.tell(session, line), log: mountLog,
          }));
        }
        // This computer's mount as the Settings row reads it (`computers.mountStatus`, `computers_mount_changed`); on Windows WinFsp is installed
        // here, through one prompt, when the person picks by-folder (never at sandbox setup).
        if (mounts !== undefined) {
          const tracker = new MountStatusTracker({
            os: hostOs(), mode: () => computersModeFrom(settings), byFolderSessions: () => mounts.sessionCount(), support: mountSupport,
            // Read fresh and off the main thread (the registry through an awaited child process): a pick of by-folder never makes the engine wait on `reg query`.
            winfspInstalled: () => winfspInstalledAsync(),
            // The other computers paired now (the registry, in memory): the prompt waits for the first one.
            others: () => { const r = node?.registry; return r === undefined ? 0 : r.list().filter((c) => c.name !== r.self().name).length; },
            ...(hostOs() === "windows" ? {
              installWinFsp: (onApproved: () => void) => installWinFspWithPrompt({ runLines: runLinesOf }, onApproved),
            } : {}),
            emit: (s) => void mossServer?.coreEvent({ type: "computers_mount_changed", ...s }), log: mountLog,
          });
          mountStatusSource.current = tracker;
          settingsChangeListeners.add(() => tracker.settingsChanged());
          node?.registry.watch(() => tracker.computersChanged());
          // Windows with by-folder stored (the default is attached) and WinFsp missing: asked once, at this first moment it is needed.
          void tracker.start().catch((e: unknown) => mountLog(`WinFsp start check: ${e instanceof Error ? e.message : String(e)}`));
        }
        const sessionMounts: SessionMounts | undefined = mounts === undefined ? undefined : {
          canMount: () => mounts.canMount(), whyNone: () => mounts.whyNone(), before: async (s, scratch, o) => { await mounts.before(s, scratch, o); mountStatusSource.current?.refresh(); }, notes: (s) => mounts.notes(s),
          folders: (s) => mounts.folders(s), homeHeld: () => mounts.homeHeld(),
          close: async (s) => { mountSessions.delete(s); await mounts.close(s); mountStatusSource.current?.refresh(); },
        };
        const botDeps: BotDriverDeps = {
        home: mossHome,
        countTool: sessionToolCount(id => side()?.host.get(id), () => daemonParts?.usage, telemetry.tool),
        meter,
        rest: opts.parts?.botRest ?? { clock: partsClock },
        setsRoutines: (bot) => setsOwnRoutines(side()?.bots.records?.get(bot)),
        execTool: (bot) => scriptToolFrom(settings, bot),
        readRules: personReads,
        ...(localNetwork === undefined ? {} : { localNetwork }),
        ...(sessionMounts === undefined ? {} : { mounts: sessionMounts }),
        spawn: (options, perCommand) => embeddedSessions.spawn(options, perCommand),
        // Lane XC: a bot shell's per-command sandbox and its writes through live folders (`mount/engine-wiring.ts`), behind the mount switch.
        // On a Mac ONE answer carries both the bot's private socket disk (its answer first, the session's settings whole: `fence/socket-disk/hook.ts`)
        // and the live folders' writes over it (`combineCommandSandboxes`); on Linux the mount's own launcher answer.
        ...(() => {
          const disk = socketDisks === undefined ? undefined : socketDiskCommandSandbox({ disks: socketDisks, home: mossHome, log: (l) => console.error(`[${l}]`), tell: (bot, sentence) => console.error(`[socket-disk] ${bot}: ${sentence}`) }) as unknown as CommandSandboxHook;
          const combined = hostOs() === "macos"
            ? combineCommandSandboxes(disk, mountWired === undefined ? undefined : (session, base) => mountWired.macCommandSandbox(session, base))
            : disk ?? (mountWired === undefined ? undefined : mountWired.commandSandbox as unknown as CommandSandboxHook);
          return combined === undefined ? {} : { commandSandbox: combined as never };
        })(),
        ...(mountWired === undefined ? {} : { mountWrites: mountWired.writes }),
        canUseTool: (ctx, origin) => {
          const own = checkBot ? checkBot(ctx, origin) : refuseUntilApprovals;
          return side()?.questions.canUseTool(ctx.sessionId, own) ?? own;
        },
        // What the conversation saw, for a fetch of an address already seen (the user's messages and the web search's
        // hits only: never a fetched page), and each turn's start, for its fetch budget.
        deviceLine: (ctx, input) => deviceLineTold?.lineFor(ctx.sessionId, input),
        aboutAgent: (id) => aboutSession(side()?.host.get(id), environmentsNow),
        // `send_file` (sessions/send-file-tool.ts): the same checks the reply scan uses, per bot session.
        replyFiles: (ctx) => node === undefined ? undefined : replyFilesDepsFor(
          { tree: node.tree, fence, mossHome, userHome, self: node.registry.self().name, personReads, out: daemonParts?.outOf,
            // (A copy of a conversation is that conversation up to where it began.)
            records: () => { const h = side()?.host; return [...(ctx.copyOf === undefined ? [] : h?.history(ctx.copyOf) ?? []), ...(h?.history(ctx.sessionId) ?? [])]; },
            kept: () => (side()?.host.get(ctx.sessionId)?.private === true ? undefined : daemonParts?.keptFiles) },
          ctx.caller, ctx.botId,
        ),
        getFile: (ctx, elsewhere) => daemonParts?.getFile?.({ sessionId: ctx.sessionId, bot: ctx.botId, ...(ctx.copyOf === undefined ? {} : { copyOf: ctx.copyOf }) })(elsewhere),
        recordReplyFiles: (id, files, caption, sent) => side()?.host.recordReplyFiles(id, files, caption, sent) ?? false,
        observe: {
          turn: (ctx, origin) => { seenUrls.turnStarted(ctx.sessionId, origin); agentStarts.turnStarted(ctx.sessionId, origin, ctx.kind === "side-thread"); },
          input: (ctx, input) => seenUrls.input(ctx.sessionId, input),
          toolResult: (ctx, tool, response, toolInput) => observeToolResult(ctx, tool, response, toolInput),
          tasks: (ctx, live) => { if (live > 0) liveTasks.set(ctx.sessionId, live); else liveTasks.delete(ctx.sessionId); },
        },
        // The core tools (lane D's, lane K's Agent and TaskStop), and lane C's `RequestAccess` where a broker can raise its cards.
        personZone: () => personZone(settings),
        settingsGranted: granted,
        ...(accessDeps === undefined || hostOs() !== "macos" ? {} : { stoppedWrites: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined) => stoppedWrites(accessDeps, ctx, origin) }),
        coreTools: (ctx, origin, started) => [
          ...baseTools(ctx, origin),
          ...setupTools(ctx, () => origin() ?? "bot", started),
          // Where the runtime names the place the sandbox stopped a command at (macOS), MOSS asks for it itself (`stoppedWrites`) and no bot has the tool.
          ...(accessDeps === undefined || hostOs() === "macos" || openSession(ctx) ? [] : [requestAccessTool(accessDeps, ctx, origin)]),
          ...winShellTools(ctx),
          ...((servers) => (withResources(mcp, servers()).length === 0 ? [] : [{
            name: RESOURCES_NAME, description: RESOURCES_DESCRIPTION, inputSchema: RESOURCES_SCHEMA as unknown as Record<string, unknown>, readOnly: true,
            run: async (input: unknown, extra?: { signal?: AbortSignal }) => {
              const r = await runResources({ door: mcp, servers: servers(), as: ctx.caller, signal: extra?.signal }, input);
              const images = r.content.flatMap((c) => (c.type === "image" ? [{ data: (c as { data: string }).data, mimeType: (c as { mimeType: string }).mimeType }] : []));
              return { text: r.content.flatMap((c) => (c.type === "text" ? [(c as { text: string }).text] : [])).join("\n"), isError: r.isError === true, ...(images.length > 0 ? { images } : {}) };
            },
          }]))(() => { const off = side()?.host.pluginsOff(ctx.sessionId) ?? []; return mcp.servers(ctx.kind, undefined, ctx.botId).filter((x) => !off.includes(x.plugin)); }),
          ...(likeChat(ctx) && suggestions !== undefined ? [{ name: SUGGEST_NAME, description: SUGGEST_DESCRIPTION, inputSchema: SUGGEST_SCHEMA as unknown as Record<string, unknown>, run: (input: unknown) => suggestions!.run(ctx.sessionId, input) }] : []),
        ],
        registry: registry,
        epoch: () => main.epoch() ?? 0,
        // A-M3: which provider a bot's model runs on and how its credentials reach the runtime, from the user's settings,
        // through the daemon's one broker (as a session's).
        // Its credential allowlist: its own model's provider and the ones the user approved for it (#350's ruling).
        provider: botProviderFill({
          home: mossHome, broker: hostCredentials, secrets, settings: () => settings,
          approved: botApprovalsFrom(side),
        }),
        // A-M3 on B-M2's host: the plugins' hooks, and their host MCP servers, run where J's router places them (this
        // computer, without a node).
        hooks: (agentTurnHooks = pluginHooks({
          registry, host: host.host, onSkipped: (s) => console.error(`[bots] hook ${s.pluginId}/${s.hook} on ${s.event} skipped: ${s.reason}`),
          // A plugin's `command` hooks run through its own fence (#415, `pluginHookSpawner`, every OS: the fence where
          // the OS has one, macOS's sandbox-exec, refused there without it): its tree and MOSS's run files to read,
          // its data and temp folders to write, the network only through its tree's proxy (B's 2g). With no run files
          // (an unusable run folder) they're skipped and reported, and a hook that can deny denies: never unfenced.
          ...(pluginRun !== undefined ? { commandSpawner: pluginHookSpawner({ guard: pluginRun, pluginRoot: (id) => registry.get(id)?.folder, on: (id) => registry.entries("hooks").some((c) => c.pluginId === id && c.state === "active"), settings: host.settings }) } : {}),
        })),
        mcp: { loads: loadsForgotten, servers: (ctx, o) => mcp.servers(ctx.kind, undefined, ctx.botId, { level: levelOfSession(ctx), ...(o?.oneHome === true ? { oneHome: true } : {}) }), remoteOnly: (ctx) => mcp.remoteOnly(ctx.kind, undefined, ctx.botId), level: judgedLevel, runner: node?.mcp ?? localMcpRunner(mcp, thisComputer, { scratch: (session) => { const tree = daemonParts!.bots!.bots.scratchFor(session); return { real: join(opts.parts?.userHome ?? homedir(), ...tree.split("/").slice(2)), tree }; } }), settled: async (signal, ctx) => (await mcp.settled(MCP_FIRST_LISTING_WAIT_MS, signal)).filter((p) => partsServe(registry, p.id, { kind: ctx.kind, bot: ctx.botId })).map((p) => p.name), starting: (ctx) => stillAfterWait(mcp, (id) => partsServe(registry, id, { kind: ctx.kind, bot: ctx.botId })), waiting: (ctx, id, ask) => pluginWaits(ctx.sessionId, id, ask), takeFirstTurnLeft: () => mcp.takeFirstTurnLeft(),
          ui: { tools: (server, tool) => mcp.uiTools(server, tool), read: (server, tool, uri, as, o) => mcp.readUi(server, tool, uri, as, o) } },
        mcpApps, pagesAgain: botPagesAgain,
        // A's file fence over this computer's ONE MossFence (the parts', with the parts' user home), never a second one.
        // The user's secret places (`SECRET_READ_PLACES`) too: never read, and skipped by a search from above.
        fileFence: botFileFence(fence, mossHome, hostOs(), opts.parts?.userHome ?? homedir()),
        // The drop: a bot session's shell call that makes a new folder in the plugins folder names it as the builder.
        pluginDrops,
        // Bots' Bash sandbox from the same fence (lane C's #356), read at each turn start (A's #362: a change reopens the
        // runtime; one that can't be built fails the turn), at the session's level: a routine's own, else its computer's.
        // With what RequestAccess granted the conversation: a grant changes it, so the runtime reopens on it.
        // Its own Unix sockets, inside its own scratch folder (a browser's profile): the runtime's seccomp filter and our inner shim, or the Seatbelt rule (fence/runtime-sockets.ts).
        sandbox: (ctx: BotSessionContext) => (openSession(ctx) ? openSandbox() : { ...sandboxOf(ctx), ...runtimeSocketSettings({ os: hostOs(), roots: [ctx.paths.scratch] }) }) as ReturnType<typeof sandboxOf>,
        open: openSession,
        judges: (ctx: BotSessionContext) => judgesAt(judgedLevel(ctx), hostOs()),
        // Its look for repositories made off the event loop before each turn start reads it (`sandboxLookOf`).
        sandboxReady: sandboxLookOf,
        shellGrants: shellGrantsWatch,
        ...(node ? {
          holds: node.holds, terminals: node.terminals,
          computers: () => node.registry.list().map((c) => ({ name: c.name, ...(c.device === undefined ? {} : { id: environmentIdOf(c) }), os: c.os, online: c.state === "online", main: c.isMain })),
          // Lane XC: a bot's own calls on tree paths (`home/<this computer>/…`, `home/memory/…`) run on the real paths.
          // A call on another computer's path runs there through the node's tree tools, judged and fenced by that computer.
          tree: {
            directory: node.peers.directory(), resolve: (path: string, as: Caller) => node.tree.resolve(path, as), names: () => node.registry.list().map((c) => c.name),
            // A file tool given a live folder's own path runs there under its tree path, `home/<Computer>/…` (mount/live-folder-input.ts);
            // on Windows `home\<Computer>\…` written relative to the scratch folder too (`windowsMountTreePath`).
            tools: { ...liveFolderTreeTools(node.tools, (path) => windowsMountTreePath(liveMounts, hostOs(), path)), transferFiles: (i: Parameters<typeof node.tools.transferFiles>[0], c: Parameters<typeof node.tools.transferFiles>[1]) => node.tools.transferFiles(i, c), checkFolder: (f: string, c: Parameters<typeof node.tools.checkFolder>[1]) => node.tools.checkFolder(f, c), files: (c: Parameters<typeof node.tools.files>[0]) => node.tools.files(c) },
            // A computer's device id and back (this computer's included): an attached session records the device.
            deviceOf: (name: string) => node.registry.get(name)?.device, nameOfDevice: (device: string) => node.registry.byDevice(device)?.name,
            // A real path on a computer as its tree path: attached, a path in a call means the attached computer's.
            toTreePath: (computer: string, real: string) => node.tree.toTreePath(computer, real),
            toDiskPath: (computer: string, real: string) => node.tree.toDiskPath(computer, real),
            // The attached computer of each session, for a side thread to begin on its bot conversation's.
            attachments, far: () => farCommands,
            // The person's phones: environments with the files of their MOSS folder, and on an iPhone the browser (`tree/route.ts`).
            ...(phones === undefined ? {} : { phones }),
            // A file tool given a live mount's real path goes to the computer that holds it (fence/live-mounts.ts).
            mountTreePath: (path: string) => windowsMountTreePath(liveMounts, hostOs(), path),
            // This computer's floor before a call goes to another (lane XC): a file tool's write to a place that runs
            // later is refused by its name, as bot-check refuses one whose path it can't resolve here; the holder
            // refuses it on its own disk too (fence/peer-floor.ts).
            // A plugin's ask before a call on another computer: this computer's own card, every time, with no "always"
            // (the plugin asks for each call), saying which plugin asks and why (its words quoted, one line, clamped:
            // they are the plugin's, never MOSS's) and where the call will run. Without a broker, no yes.
            askHere: async (q: { ctx: BotSessionContext; tool: string; input: unknown; computer: string; reason: string; plugin?: string; origin: TurnOrigin | undefined; signal: AbortSignal }) => {
              if (broker === undefined) return false;
              const input = (q.input !== null && typeof q.input === "object" && !Array.isArray(q.input) ? q.input : {}) as Record<string, unknown>;
              // Its paths as the tree paths given (the call's computer named as the one they are on), never read as this
              // session's own folder.
              const req = botToolRequest(q.ctx, q.origin ?? "bot", q.tool, input, { localComputer: q.computer });
              const said = (s: string, n: number) => {
                // Control characters, and the bidi controls that would reorder what the card shows (U+202A to U+202E, U+2066 to U+2069), folded to spaces.
                const one = s.toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\s]+/g, " ").trim();
                return one.length > n ? `${one.slice(0, n - 1)}…` : one;
              };
              const plugin = q.plugin === undefined ? "A plugin" : said(q.plugin, 80);
              req.fields.title = { type: "text", text: "A plugin asks before this" };
              req.fields.reason = { type: "text", text: `${plugin} on ${said(node.registry.self().name, 80)} asks before this: \u201c${said(q.reason, 300)}\u201d` };
              req.fields.computer = { type: "code", code: `runs on ${said(q.computer, 80)}` };
              req.cardAlways = true;
              delete req.ruleKey;
              req.words = { ...req.words, acts: ["reason"] };
              req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
              const decision = await broker.request(req, { signal: q.signal });
              return decision.allowed;
            },
            // What a cp or mv through the tree reads or writes on THIS disk (lane XC's C): judged as the session's own Read or
            // Write of each path, by the same check with the same options, its one card from this broker.
            ...(broker === undefined ? {} : { judgeHere: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => botPathsJudge(broker, botCheckOpts)(ctx, origin, signal) }),
            remoteFloor: (tool: string, input: unknown, cwd?: string) => {
              const i = input as { file_path?: unknown; notebook_path?: unknown } | null;
              const given = tool === "NotebookEdit" ? i?.notebook_path : tool === "Write" || tool === "Edit" ? i?.file_path : undefined;
              if (typeof given !== "string") return undefined;
              // The path as the tree path it routes to (a relative one from the session's tree folder).
              let path: string;
              try { path = treePathFor(given, cwd); } catch { return undefined; }
              const rest = path.split("/").slice(2).join("/");
              // `home/<Other>/.moss/…` is that computer's MOSS home: its own fence decides there.
              return runLaterByName(`/tree/${rest}`, { os: hostOs(), userHome: "/tree", mossHome: "/tree/.moss" })
                ? `${tool} was refused: ${path} is a place that runs later (a .git, a shell's start file, an editor's or agent's settings, a credential file); a bot's file tools never write one`
                : undefined;
            },
          },
        } : {}),
        log: (line) => console.error(`[bots] ${line}`),
        };
        // The model MOSS runs itself: a bot on it, or one whose provider can't be reached, is answered by the small driver.
        const makeDriver = withEndedModels(withRetentionOffer(withLocalModel({
          own: withAllowanceWait(botDriverFactory({ ...botDeps, kept: (ctx) => keptConversation(recordsAsTheyStand(side()?.host.history(ctx.sessionId) ?? [], side()?.host.standing(ctx.sessionId))),
            // A bot's own thread (spec §6.4): what it writes stays its own, and it messages the person. The small model below stays with the way before: five more
            // tools and a choice at every turn are too much for it.
            messages: personMessages(() => { const s = side(); if (s === undefined) throw new ContractError("not_yet", "MOSS is still starting."); return s; }) }), allowance),
          small: botDriverFactory({ ...botDeps, small: smallSession({ home: mossHome, os: hostOs(), records: (id) => side()?.host.history(id) ?? [] }) }),
          local: localModel,
          endpointOf: endpointOfModel,
          offline,
          routinesLocally: () => internetForRoutines.local(),
          meanwhile: (id) => keptMeanwhile(mossHome, id),
          tell: botWarnings.say,
          log: (line) => console.error(`[local-model] ${line}`),
        }), retention), { catalog: activeCatalog, tell: botWarnings.say, history: (id) => side()?.host.history(id) ?? [] });
        return (ctx: BotSessionContext) => { mountSessions.set(ctx.sessionId, ctx); return makeDriver(ctx); };
      },
    };
  };
  // The stop: it waits up to PARTS_STOP_WAIT_MS for a start under way, then closes whatever has started; anything that
  // finishes starting after that closes itself as it does (`partsStopping`).
  let stopRequested: () => void = () => {};
  const stopSignal = new Promise<void>((resolve) => { stopRequested = resolve; });
  const closeStarted = async (): Promise<void> => {
    const parts = daemonParts;
    daemonParts = undefined;
    activityTracker?.stop();
    activityTracker = undefined;
    peerFilesKeeper?.stop();
    peerFilesKeeper = undefined;
    stopFeedEvents();
    // The plugins' hooks went with the bot side: an in-process delegation still running is refused until they're back.
    agentTurnHooks = undefined;
    // Unfinished pieced writes end with the engine: their temps go now (the node and the links still
    // up, for another computer's), not at the next start.
    await closeAllPiecedWrites().catch((err: unknown) => { console.error(`[files] ending the pieced writes failed: ${(err as Error).message}`); });
    offScreenDoors?.();
    offScreenDoors = undefined;
    // The bots' definitions' sync stops before the bot side whose records it follows.
    botSync?.stop();
    botSync = undefined;
    // Nothing a connector ends now starts a turn in a session that is closing: it is told after the next start.
    connectorTasks.close();
    farCommands.close();
    if (parts !== undefined) await tracked("the parts' close (the approval broker, the sync, the bot side and its agents, the node)", parts.close());
    offBotKeysWatch?.();
    offBotKeysWatch = undefined;
    botKeys = undefined;
    stopMcpSettings?.();
    stopMcpSettings = undefined;
    display.close();
    screenOpener?.close();
    pluginMcp?.close();
    pluginMcp = undefined;
    const stdio = stdioMcp;
    stdioMcp = undefined;
    await stdio?.close().catch((err: unknown) => { console.error(`[plugins] closing the stdio MCP servers failed: ${(err as Error).message}`); });
    if (opts.modelPluginHost === undefined) {
      modelPlugins?.stop();
      modelPlugins = undefined;
    }
    pluginMethods = {};
    notifyService?.close();
    notifyService = undefined;
    engineNotices.flush();
    glossary?.close();
    glossary = undefined;
    pluginUiParts?.close();
    pluginUiParts = undefined;
    clientBuilds?.close();
    clientBuilds = undefined;
    stopRegistryEvents?.();
    stopRegistryEvents = undefined;
    settingsSync?.stop();
    settingsSync = undefined;
    iconSync?.stop();
    iconSync = undefined;
    projectSync?.stop();
    projectSync = undefined;
    stopPresence?.();
    stopPresence = undefined;
    settingsListWire.linksDown();
    accessLink?.close();
    accessLink = undefined;
    screenWorks.close();
    stopOriginAnnounce?.();
    stopOriginAnnounce = undefined;
    // The synced plugin list stops before the plugins and the registry it reads close.
    pluginListSync?.stop();
    pluginListSync = undefined;
    const host = pluginHost;
    pluginHost = undefined;
    if (host !== undefined) await tracked("the plugin host's close", host.close()).catch((err: unknown) => { console.error(`[plugin-host] closing failed: ${(err as Error).message}`); });
    // A model plugins' start still building its catalog gives up now (its host is gone, the engine is stopping): waited for,
    // so none of its writes comes after the stop.
    modelPluginsAbort?.abort();
    modelPluginsAbort = undefined;
    if (modelPluginsStarting !== undefined) await tracked("the model plugins' start", modelPluginsStarting);
    const registry = partsRegistry;
    partsRegistry = undefined;
    registry?.close();
    // Its records' writes are made off the main thread (registry/state.ts): the stop waits for the last of them to land.
    await tracked("the engine's queued file writes", fileWritesSettled()).catch(() => undefined);
    signInSync?.close();
    signInSync = undefined;
    signInGate.settle(undefined);
    keySync?.close();
    keySync = undefined;
    keyOrigins.changed();
    const links = daemonLinks;
    daemonLinks = undefined;
    elsewhere.leave();
    if (links !== undefined) await tracked("the links' close", links.close());
    // What the lists and the links wrote as they closed (when each device was last seen).
    await tracked("the last small files' writes", fileWritesSettled()).catch(() => undefined);
  };
  /** A locked store: until it says it unlocked (its status event), a retry for a keyring that says nothing, or the stop. */
  // A store that can ask its keyring again (Linux) does so at each retry, and takes the key when the keyring has opened: no restart.
  const storeAsk = contractSecrets as { canRetryUnlock?: () => boolean; retryUnlock?: () => Promise<boolean> };
  const reopenable = storeAsk.canRetryUnlock?.() === true;
  // A look at a shut keyring is a new connection to the session bus: 10 s apart, then twice as far up to 60 s while it stays shut.
  const reopenWaits = reopenBackoff(LOCKED_REOPEN_MS);
  const untilStoreAnswers = (waitMs = reopenable ? reopenWaits.next() : LOCKED_RETRY_MS): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(() => { if (reopenable) void storeAsk.retryUnlock!().catch(() => false).then((opened) => { if (opened) reopenWaits.reset(); done(); }); else done(); }, waitMs);
    timer.unref?.();
    const off = contractSecrets.watch((c) => { if ("status" in c && c.status.state !== "locked") done(); });
    void stopSignal.then(done);
    function done() { clearTimeout(timer); off(); resolve(); }
  });
  // The plugins start once the store answers (a locked one: once it unlocks), and wait on nothing else: not this device's
  // key, which gates the links alone (#322's review, S1), and not the links, whatever they do (no sidecar, a hung
  // wire). A registry or host that can't start leaves the rest running; one that finishes starting after the stop
  // closes itself as it does.
  // A start that fails (the store answered with an error, or no state at all) is tried again when the store next
  // answers or after the retry wait, never left undone (#322's review), each try closing what the last one opened.
  const storeLocked = (): boolean => {
    try {
      return contractSecrets.status().state === "locked";
    } catch {
      return true;
    }
  };
  const pluginsStarted = (async (): Promise<OpenedRegistry["registry"] | undefined> => {
    if (opts.lateDoorsDelayMsForTests !== undefined) await new Promise((r) => setTimeout(r, opts.lateDoorsDelayMsForTests));
    for (;;) {
      while (storeLocked()) {
        // Its doors, and the bot side's after them, wait on the user's unlock: a call to one answers "not served yet"
        // meanwhile, not after a wait.
        pluginsDoorsIn();
        partsDoorsIn();
        await untilStoreAnswers();
        if (partsStopping) return undefined;
      }
      try {
        return await startPlugins();
      } catch (err) {
        // The engine stopped meanwhile: what was opened is closed, and nothing is tried again.
        const stoppedNow = partsStopping;
        console.error(stoppedNow ? "[plugins] not started: the engine stopped while the plugins were starting" : `[plugins] not started (${(err as Error).message}); trying again when the secret store next answers`);
        const registry = partsRegistry;
        partsRegistry = undefined;
        registry?.close();
        const host = pluginHost;
        pluginHost = undefined;
        await host?.close().catch(() => {});
        if (stoppedNow) return undefined;
        await fileWritesSettled().catch(() => undefined);
        await untilStoreAnswers(opts.pluginRetryMs);
        if (partsStopping) return undefined;
      }
    }
  })().catch((err: unknown) => {
    console.error(`[plugins] not started: ${(err as Error).message}`);
    return undefined;
  }).finally(() => { stagingSettled(); pluginsDoorsIn(); });
  // Its first try's doors are in once it returns or fails (a retry's come when it succeeds).
  void pluginsStarted;
  // What the plugin side does once it is up (or gave up) is part of the start the stop waits for (`closeParts`).
  const pluginsAfterStart = pluginsStarted.then(async (registry) => {
    // No registry (plugins off, it gave up, or the daemon stopping): no plugin hooks will come to wait for.
    if (registry === undefined) pluginsGaveUp = true;
    if (partsStopping) await closeStarted();
  }).catch((err: unknown) => { console.error(`[plugins] the start's end failed: ${(err as Error)?.message ?? String(err)}`); });
  // However the links' start ends (none, local-only, stopped, failed), the renewal seams stop waiting for the sync.
  const settleSignInGate = (): void => signInGate.settleIfOpen();
  const partsReady = (async () => {
    if (opts.lateDoorsDelayMsForTests !== undefined) await new Promise((r) => setTimeout(r, opts.lateDoorsDelayMsForTests));
    if (opts.links === false) return void (await pluginsStarted);
    for (let loaded = keyLoaded; !loaded; loaded = await loadDeviceId()) {
      // The links wait on the user's unlock (this device's key): their doors aren't coming before it.
      partsDoorsIn();
      await untilStoreAnswers();
      if (partsStopping) return;
    }
    // The memory mailbox (lane XC 5b): the one relay plugin that is on, looked up at each call (the plugin registry comes
    // after the links); none on, memory goes over the links only; two or more on, none is used and the person is told once.
    const memoryMailbox = new PluginRelayMailbox({
      source: () => {
        const registry = partsRegistry?.registry;
        const host = pluginHost?.host;
        if (registry === undefined || host === undefined) return undefined;
        return {
          // Only a relay whose entry declares mail (`"mail": true`): a link-only relay is never the mailbox and never counts.
          relays: () => mailRelaysOf(registry.entries("relays")),
          invoke: (relay, method, args) => host.invoke({ pluginId: relay.pluginId, handler: relay.handler, method, args, caller: { kind: "core" } }),
        };
      },
      self: () => daemonLinks?.links?.key.id,
      log: (line) => console.error(line),
      onMany: (text) => {
        // Said once for as long as it lasts, a restart included; it goes when one of them is turned off.
        const known = engineNotices.stands("two-relays") !== undefined;
        engineNotices.stand({ kind: "two-relays", text }, { of: "" });
        if (!known) try { notifyService?.send(BUNDLED_ROOT_PLUGIN, { title: "Relays", body: text }); } catch (err) { console.error(`[memory] the two-relays notice wasn't shown: ${(err as Error).message}`); }
      },
      onOver: () => { engineNotices.ended("two-relays"); engineNotices.drop("two-relays"); },
    });
    // The links are offered once the bundled trees are staged (staging is off the event loop; a start whose staging never runs settles it too).
    const stagingWaitFrom = performance.now();
    await stagingDone;
    console.error(`[parts] the links part waited ${Math.round(performance.now() - stagingWaitFrom)} ms for the bundled trees' staging`);
    if (partsStopping) return;
    // Named, so a gap in this stretch of the start says it is in it; the points inside say how far it had come.
    const started = await during("links: start", () => startDaemonLinks({
      home: dirs.home, store: contractSecrets, clock: partsClock, handlers: mossLaneHandlers, carry: (...of) => daemonParts?.there?.carry(...of), openPage: (url) => openPage("code", url),
      memoryMailbox,
      // Only a local window program can answer a thisOnly device-add card.
      // Keep the broader presence check for all other terminal changes.
      pairingApp: () => mossServer?.connections().some((c) => c.role === "app" && c.releaseDoor === undefined && (c.program === "moss" || c.program === "code")) === true,
      personAt: () => mossServer?.connections().some((c) => c.caller.kind === "user" && c.caller.client !== "cli") === true,
      dispatch: (method, params, caller, role) => mossServer!.dispatch(method, params, { caller, role }),
      // The lease renews just before an update's restart (H-M3's `beforeRestart`, on lane M's gate).
      updateGate,
      onNewKeyDue: restartForNewKey,
      // A paired phone's or browser's MOSS connection over its link (C-M3 item 3).
      clients: { server: mossServer, tokens: mossTokens },
      // A sensitive device change asks on the daemon's one broker once the parts are up (C-M3); before, it's refused.
      // Before the parts are up a card waits for the broker (bounded): a pairing joined in the engine's first seconds still gets its card.
      openCard: openOnBroker(() => daemonParts?.broker, partsBroker),
      // Until the parts are up, a paired computer's call to what they serve (the folder tree, terminals, holds, agents) is
      // told this computer is still starting, never that it serves no such method.
      startingUntil: partsBroker,
      onNetwork: () => usage?.service.networkBack(),
      onRegistry: (r) => {
        ownDevices = r;
        r.watch(change => {
          if (change.type === "revoked") void phoneAlerts.remove(change.id).catch(() => {});
        });
        // What paired computers' tool calls saved here stays small: swept at start and slowly after, and an unpaired computer's folder goes.
        peerFilesKeeper?.stop();
        peerFilesKeeper = new PeerFilesKeeper({ home: mossHome, log: (line) => console.error(line) });
        peerFilesKeeper.start(r);
      },
      // MOSS's and the host's answer keys, to the paired computers (lane XC): a yes pressed in either counts there.
      programKeys,
      sidecar: { relay: sidecarRelayOf(relayChoiceFrom(settings)) },
      emit: (event) => void mossServer?.coreEvent(event as Parameters<MossServer["coreEvent"]>[0]),
      answerKeyServed: true,
      log: (line) => console.error(line),
      // A test-marked build (a release compiles this out): two engines on one machine link on 127.0.0.1 with no relay and no
      // lookup when the run names a port (`ipc/test-build-links.ts`).
      ...(opts.links ?? (typeof __MOSS_TEST_BUILD__ === "string" ? testBuildLinks(process.env, true, process.platform === "darwin" ? "macos" : "linux") : undefined) ?? {}),
    }));
    daemonLinks = started;
    if (started.links) elsewhere.join({ transport: started.links.transport, registry: started.links.registry });
    void phoneAlerts.sweep().catch(() => {});
    // Until now what is reached with the account counted as had; signed out meanwhile, it isn't.
    void started.account?.status().then((who) => (who.signedIn ? undefined : pluginAuth?.accountChanged())).catch(() => {});
    started.account?.watch(() => { void phoneAlerts.sweep().catch(() => {}); void pluginAuth?.accountChanged().catch(() => {}); });
    console.error(`[parts] the links part is up (${started.links ? "with links" : "local-only"}); waiting for the plugin registry`);
    if (partsStopping) return void (await closeStarted());
    if (!started.links) {
      setPluginMain(undefined);
      return void (await pluginsStarted);
    }
    const links = started.links;
    const offPresence = phoneAlerts.share(links.transport);
    const offTalks = links.transport.watch((link) => { const at = links.registry.get(link.peer)?.computer; if (at !== undefined) talks.linkChanged(at); });
    stopPresence = () => { offPresence(); offTalks(); };
    if (opts.cloudJoin !== undefined) startCloudJoin(links, opts.cloudJoin.dir);
    // The sign-ins: to the same computers, one of them renewing each (lead L12, sync/refresher.ts); never fatal.
    const main = links.main;
    const startSignIns = async (): Promise<void> => {
      try {
        signInSync = await startSignInSync({
          home: dirs.home, self: links.key.id, key: links.key, transport: links.transport, registry: links.registry, now: () => links.clock.now(),
          stores: { named: secrets, contract: contractSecrets, mcp: oauthStoreForThisDaemon },
          holdsLease: () => main?.lease.holds() ?? false,
          watchLease: (fn) => main?.coordinator.watch(() => fn()) ?? (() => {}),
          main: () => main?.choice.current() ?? null,
          grants: { [CREDENTIAL_MATERIAL_NAMES.codexOauth]: codexGrant },
          isPluginSignIn: (pluginId, name) => pluginSignIns?.(pluginId, name) ?? true,
          // The MCP sign-ins held from before (the stores can't list them): the user's and the plugins' http/sse servers.
          more: () => signInMcpIds(),
          scanEveryMs: 5 * 60_000,
          log: (line) => console.error(line),
        });
        if (pluginRenewHere !== undefined) signInSync.router.setPluginGrant(pluginRenewHere);
        signInGate.settle(signInSync);
      } catch (err) {
        telemetry.failure("sync.signIns", err);
        console.error(`[signins sync] not started (${err instanceof Error ? err.name : "error"})`);
        signInGate.settle(undefined);
      }
    };
    await startSignIns();
    // Hand over and quit (the lease's hand-over, the app's quit and a laptop's sleep): the sign-ins this computer
    // renews go first, to a computer that is on.
    if (main !== undefined) {
      const plain = main.coordinator.handOver.bind(main.coordinator);
      main.coordinator.handOver = async () => {
        await signInSync?.router.handOver().catch((err: unknown) => console.error(`[signins] handing over: ${err instanceof Error ? err.name : "error"}`));
        return plain();
      };
    }
    // A computer the person revokes HERE: this one takes the sign-ins it renewed and renews each at once.
    links.onRevokedHere((device) => {
      void signInSync?.router.claimFrom(device).catch((err: unknown) => console.error(`[signins] claiming: ${err instanceof Error ? err.name : "error"}`));
    });
    // The keys: only to this computer's paired computers, over the live links; never fatal to the rest.
    const startKeys = async (): Promise<void> => {
      try {
        const signIns = signInSync;
        keySync = await startKeySync(links, {
          // Its first full look runs in the background: the plugins and the bot side don't wait on it.
          home: dirs.home, contract: contractSecrets, named: secrets, notices: engineNotices, firstScanInBackground: true,
          ...(signIns !== undefined
            ? { signIns: signIns.stream, renewsOn: { renewsOn: (item) => signIns.renewsOn(item), watch: (fn) => signIns.watch(fn) }, moreSignIns: () => signInMcpIds().map((id) => id.slice("named:".length)), moreHeld: () => signIns.heldItems(), signInsRevoked: (peer) => signIns.revokedBy(peer), signInsLeft: signIns.left }
            // Without the sign-in sync, the recorded roles: another computer's sign-ins wait for it.
            : { renewsOn: { renewsOn: (item) => signInGate.renewsOn(item, (d) => links.registry.get(d)?.computer ?? links.registry.get(d)?.name ?? d), watch: () => () => {} } }),
          isPluginSignIn: (pluginId, name) => pluginSignIns?.(pluginId, name) ?? true,
          pluginName: (id) => { const n = partsRegistry?.registry.get(id)?.name; return typeof n === "string" ? n : undefined; },
          mcpName: (account) => signInMcpServers().get(`named:${account}`),
          log: (line) => console.error(line),
        });
        keyOrigins.changed();
      } catch (err) {
        telemetry.failure("sync.keys", err);
        console.error(`[keys sync] not started (${err instanceof Error ? err.name : "error"})`);
      }
    };
    await startKeys();
    // This computer left the person's devices or was removed, which ended both for good; paired again, they start anew.
    links.onBack(() => void (async () => {
      if (partsStopping || daemonLinks?.links !== links) return;
      keySync?.close();
      signInSync?.close();
      await startSignIns();
      await startKeys();
      if (!partsStopping) return;
      keySync?.close();
      signInSync?.close();
    })());
    maybeStartSettingsSync();
    if (partsStopping) return void (await closeStarted());
    const pluginRegistry = await pluginsStarted;
    console.error(`[parts] the plugin registry is ${pluginRegistry === undefined ? "absent" : "up"}; making the bot side`);
    // The plugin list on the person's computers: once the plugins' tools are offered, in the background (nothing here
    // waits on its first look or a catch-up); never fatal to the rest.
    const listRegistry = partsRegistry;
    if (pluginRegistry !== undefined && listRegistry !== undefined && !partsStopping) {
      void startPluginListSync({
        opened: listRegistry, home: mossHome, os: hostOs(), self: links.key.id, key: links.key,
        name: () => { const s = links.registry.self(); return s.computer ?? s.name; },
        secrets: contractSecrets, transport: links.transport, devices: links.registry, now: () => links.clock.now(),
        firstScanInBackground: true,
        remove: (id) => pluginSyncRemove?.(id) ?? Promise.reject(new ContractError("busy", "the plugins aren't up here")),
        ticks: { set: (server, on) => daemonParts?.node?.mcpTicks.set(server, on) },
        notices: engineNotices,
        log: (line) => console.error(`[plugins sync] ${line}`),
      }).then((started) => {
        if (partsStopping || daemonLinks?.links !== links) return void started.stop();
        pluginListSync = started;
      }, (err: unknown) => console.error(`[plugins sync] not started (${err instanceof Error ? err.name : "error"})`));
    }
    if (partsStopping) return void (await closeStarted());
    // A node or bot side that can't start leaves the links up (their methods answer), and says why.
    try {
      const p = opts.parts ?? {};
      const bots = p.bots === false ? false : p.bots ?? (pluginRegistry !== undefined ? await daemonBots(pluginRegistry) : false);
      console.error("[parts] the bot side is made; starting the environment node, the browser and the agents");
      if (partsStopping) return void (await closeStarted());
      // The tree folder only for the default home: a dev or test daemon never makes the shared one.
      const treeRoot = opts.secrets === undefined && isDefaultMossHome(home, profile) ? (() => { try { return defaultTreeRoot(); } catch { return undefined; } })() : undefined;
      daemonParts = await startDaemonParts({
        toolResult: telemetry.tool, meter, ...(usage === undefined ? {} : { onPlan: (backend: string) => usage!.service.onPlan(backend) }),
        sessionsRestored: host => {
          restoredSessions = host;
          const method = SESSIONS_METHODS.sessionList.name;
          listWhileStarting = laneMethodHandlers({ [method]: sessionListMethod(host) })[method]!;
          restoredList.resolve();
        },
        mossHome, userHome: p.userHome ?? homedir(), clock: partsClock, links, handlers: mossLaneHandlers, notices: engineNotices, personReads,
        // The person's own GitHub sign-in, by their GitHub CLI: never where the person's tools are left alone (every test's daemon).
        ...(loginShellPathDisabled(process.env) ? {} : { github: personGh }),
        oldSessions: async (query) => oldCodeSessions(store, query),
        // A card from another computer needs an answer a device signs (lane XC): this computer's apps' keys (MOSS Code's
        // single key, MOSS's, the host's), or a paired phone's or desktop's.
        // A file's id on this computer's holder (tree 1.2, the mount link): keyed by a device item, so it stays the same
        // across restarts; while the store is locked no id is given.
        fileIdKey: async () => {
          try {
            const v = await getOrCreateSecret(contractSecrets, { owner: { kind: "device" }, name: "device:file-id-key" }, () => randomBytes(32).toString("base64"), { synced: false });
            return new Uint8Array(Buffer.from(v.value.reveal(), "base64"));
          } catch {
            return undefined;
          }
        },
        canSign: () => {
          const reg = ownDevices;
          if (reg === undefined) return false;
          const self = reg.self();
          if (self.answerKey !== undefined || programKeys.list(self.id).length > 0) return true;
          return reg.list().some((d) => d.id !== self.id && (d.kind === "phone" || d.kind === "desktop") && (d.answerKey !== undefined || Object.keys(d.answerKeys ?? {}).length > 0));
        },
        node: p.node === false ? false : {
          ...(treeRoot ? { treeRoot } : {}),
          // A-M3: the plugins' host MCP servers as this computer's MCP host, for J's router (calls here, files saved in
          // the session's scratch folder, lane D's).
          ...(pluginMcp ? { mcp: mcpHostFor(pluginMcp) } : {}),
          ...(p.node ?? {}),
        },
        bots,
        ...(p.screen !== undefined ? { screen: p.screen } : {}),
        // Plugins that start by themselves make room for it.
        screenLive: (on) => starts.live(on),
        screenWatchEnded: (stream) => botScreens.watchEnded(stream),
        // The MOSS Browser: its tabs live in this computer's app (asked over the MOSS server's connections); the
        // bundled Browser tool reaches it through the plugin host's router. `browser: false` starts none (a test's seam).
        browser: p.browser === false ? false : {
          app: appTabPort(appDoors),
          proxy: { now: () => browserProxyFrom(settings), changed: (fn) => {
            for (const to of [settingsChangeListeners, browserProxyChanged]) to.add(fn);
            return () => { for (const to of [settingsChangeListeners, browserProxyChanged]) to.delete(fn); };
          } },
          networkChanged: () => settingsListWire.settingsChanged(),
          // lane HS: only the program that runs the pages reports and holds its tabs.
          pagesOwnerIs: (conn) => pagesOwner(appDoors.connections(), { hostOwnsScreen: appDoors.hostOwnsScreen() })?.connId === conn.connId,
          // A window that shows the tab may give it back (the person's "Give back" in MOSS's panel or MOSS Code's view).
          windowMayGiveBack: (conn, tab) => hostSupervision?.door.viewing(conn, tab) === true,
          hostInput: async (tab, events) => (await hostSupervision?.door.tabInput(tab, events)) === true,
          computer: computerNameFor(defaultDeviceName(machineName())) || "Computer",
          // The tabs' changes go to the app and to the layers of plugins holding `browser` (F5: by capability): the events
          // are a live view's way to hear them (a listener can't cross a layer's call), and no other plugin hears a tab.
          emit: (e) => {
            void mossServer?.coreEvent(
              e.type === "tab_changed" ? { type: "tab_changed", tab: e.tab } : { type: "tab_closed", id: e.id, computer: e.computer },
              { to: hearsTabsOf((id) => grantsInForce(bots === false ? undefined : bots?.registry.get(id)).includes("browser")) },
            );
            if (e.type === "tab_changed") hostSupervision?.frames.viewportChanged(e.tab.id);
          },
          // The built-in browser attach (OpenSky's `builtin` browser): the Browser tool's own setting
          // still decides here. Off (or blocked) refuses every attach request; ask raises the same
          // per-site card its acting verbs raised, under the same rule key, so a kept answer carries
          // over; always lets it through. The broker's level decides the rest, as it did for the tool.
          attachGate: makeBrowserAttachGate({
            broker: () => daemonParts?.broker,
            setting: browserSetting,
            levelOf: (session) => daemonParts?.bots?.host.get(session)?.level as Level | undefined,
            computer: thisComputer,
            scratch: mossHome,
          }),
          browserDrives: Object.assign((...call: Parameters<typeof browserDrives>) => browserDrives(...call), { sessionEnded: (id: string) => browserDrives.sessionEnded(id), drive: (session: string, plugin: string, tab: string) => {
            browserDrives.drive(session, plugin, tab);
            if (tab === "") return;
            const view = daemonParts?.bots?.host.get(session), away = visiting.get(session), bot = view?.bot ?? away?.bot;
            botScreens.acted(bot, session, { on: "browser", tab }, { coding: view !== undefined ? view.kind === "agent" || view.kind === "coding" : away?.coding === true, private: privacyOf(view, away) });
          } }),
          tabHeld: (tab: string, held: false | { device?: string }) => botScreens.tabHeld(tab, held === false ? undefined : held.device ?? daemonLinks?.links?.registry.self().id ?? ""),
          tabClosed: (tab: string) => botScreens.tabClosed(tab),
          latestFrame: (tab) => hostSupervision?.frames.latest(tab),
          visiting,
          dangerousAdded: () => dangerousDomainsAdded() ?? [],
          ...(p.browser ?? {}),
        },
        // Cloud computers (§9.2): the folders and providers of the plugin registry, through the one plugin host.
        ...(pluginHost !== undefined && p.node !== false ? { cloud: { plugins: pluginHost.registry, host: pluginHost.host } } : {}),
        // The computer node judges another computer's calls at "ask for risky actions" with the daemon's safety
        // reviewer (lane J's `nodeParts`; it fails closed without one).
        ...((p.reviewer ?? bashReviewer) !== undefined ? { reviewer: (p.reviewer ?? bashReviewer)! } : {}),
        ...(p.approvals ? { approvals: p.approvals } : {}),
        // The bots' running turns keep an update's restart waiting.
        updateGate,
        offline: { mayStart: (id) => offline.mayStart(id) && retention.mayStart(id) && allowance.mayStart(id), waits: (id) => offline.waits(id) ?? allowance.waits(id), tryNow: (id) => offline.tryNow(id), routines: internetForRoutines },
        // A new bot's own beginning (bots/own-work.ts). In an engine a test or an acceptance run started none begins by itself
        // unless it is asked to (`MOSS_OWN_WORK=on`, or the parts' own); a release is never one of those.
        ...((process.env["MOSS_OWN_WORK"] ?? (underTest() ? "off" : "on")) === "off" && p.ownWork === undefined ? {} : { ownWork: {
          // Every plan the Usage page can read, by the same readers and at their pace.
          plans: async () => (usage === undefined ? [] : planReadings({ readers: usage.service, computer: () => "" })),
          // A provider on the person's MOSS account: its small daily amount, and whether it is used up (`allowance`).
          onAccount: (model) => allowance.applies(model), usedUp: (model) => allowance.usedUp(model),
          tell: botWarnings.say,
          ...(p.ownWork ?? {}),
        } }),
        // Lane K's agents on the embedded runtime, over the bot side's host.
        agents: p.agents === false ? false : {
          socketPath: dirs.socketPath, spawn: (options) => embeddedSessions.spawn(options), doors: agentDoors,
          defaultModel: p.agents?.defaultModel ?? turnModel,
          retention,
          allowance,
          local: {
            now: localModel, meanwhile: (id) => keptMeanwhile(mossHome, id),
            withoutInternet: async (model, o) => (await offline.none(endpointOfModel(model)) ? offline.decide({ ...o, endpoint: () => endpointOfModel(model) }) : undefined),
          },
          ...(p.agents?.defaultModel === undefined ? { defaultEffort: () => setup.state().default?.effort } : {}),
          helperLimit: () => helperLimitFrom(settings),
          many: {
            atOnce: () => agentsPerBotFrom(settings),
            planPercent: async (model) => ((source) => (source === undefined ? undefined : usage?.service.sourcePlan(source, 60_000).then((r) => fullestWindow(r.windows))))(planSourceOf(model)),
          },
          // The same provider fill as the bots': an agent's turn gets its provider and credential as a bot's does.
          fillProvider: p.agents?.fillProvider ?? ((model, options) => partsProviderFill(model, options)),
          ...(p.agents?.backends ? { backends: p.agents.backends } : {}),
          // A trusted project's own Read deny rules for a coding session's Windows shell, as the runtime holds them elsewhere.
          projectDenyRules: (cwd: string) => { const root = projectScopeRootFor(cwd); return { root, rules: projectDenyRules(root, { mossHome, trusted: projectScopeTrusted(cwd, trustStore), userHome: p.userHome ?? homedir() }) }; },
          // An adapter MOSS provides is downloaded through the same pinned fetch as a plugin's npm download: a test build's
          // seam (the acceptance run's fake registry) reaches only its own names; a real build uses the plain pinned fetch.
          ...(() => {
            const seam = opts.pluginFetch ?? (typeof __MOSS_TEST_BUILD__ === "string" ? mappedNamesSeam(process.env.MOSS_TEST_OUTSIDE_WORLD) : undefined);
            return seam === undefined ? {} : { adapterDownload: httpsFetch(DOWNLOAD_LIMITS, pinnedFetch(seam)) };
          })(),
          // A bot's agent's commands run with no card only in a root its bot holds: a grant, or inside the bot's own shell
          // write roots as drawn now at its level (agents/bot-child.ts, the coordinator's rulings on stage 2's review);
          // every other command of a bot's agent asks on a card.
          botWriteRoots: (conversation, bot, level) => botShellRoots?.(conversation, bot, level) ?? [],
          turnStarted: (id, input, origin) => agentTurnSeen?.(id, input, origin),
          deviceLine: (id, input) => deviceLineTold?.lineFor(id, input),
          pageContext: (id) => mcpApps.takeContext(id),
          // An agent's `Sessions`: the calls the person's window makes, carried to the environment that keeps the session.
          sessionCalls: async (method, params) => {
            const caller = { kind: "user", client: "app" } as const, run = personMethods(mossLaneHandlers)(method);
            if (!([...SESSIONS_CALLS, ...ROUTINES_CALLS] as string[]).includes(method) || run === undefined) throw new Error("This environment isn't ready yet. Try again in a moment.");
            return oneDoor.through(method, params, caller, () => run(params, { caller }));
          },
          sessionStart: ({ title, copyOf, ...params }, by) => startFor(params, { by, named: title === undefined ? {} : { title }, ...(copyOf === undefined ? {} : { copyOf }) }),
          proposals: () => proposals,
          // Its `Settings`: the default bot's own tools for them, with its cards; what a connector's tools may do too, each change on a
          // card; the levels, the secrets and the rest of `SettingsAction` stay the person's.
          settings: (session, turn) => { const deps = agentSettings(session, turn); return deps === undefined ? [] : [...settingsTools(deps), ...toolPermissionTools(deps)].map((def) => settingsAtAttachment(deps, def)); },
          // MOSS's list, the project's and the person's additions to it, and the web plugin's own setting: what its WebFetch never reads.
          closedSite: (url, root) => {
            let more: unknown;
            try { more = pluginHost?.settings.get("moss/web", "blockedDomains"); } catch { /* the web plugin isn't here */ }
            const own = typeof more === "string" ? more.split(/[\s,]+/).filter((d) => d !== "") : [];
            return dangerousUrlMatch(url, [...SHIPPED_DANGEROUS_DOMAINS, ...(dangerousDomainsAdded(root) ?? []), ...own])?.host;
          },
          tellPerson: { may: mayTellPerson, say: (id, text) => coreNotices?.say(id, text) ?? "Not sent: notifications aren't up yet." },
          suggest: async (id, input) => (await suggestions?.run(id, input)) ?? { text: "The plugins are still starting. Try again in a moment.", isError: true },
          memoryFolder: (root) => (memoryEnabledHot() ? memoryDirOf(root) : undefined),
          branchPrefix,
          transcript: () => settings?.coding?.transcript,
          // The bots' plugin hooks (made with the bot side), so an in-process delegation's tool calls and an agent's
          // permission requests meet them too; none to wait for when plugins are off or their registry gave up.
          hooks: agentHookSource({ hooks: () => agentTurnHooks, plugins: () => opts.plugins !== false, registryGaveUp: () => pluginsGaveUp, ownBots: () => opts.parts?.bots === undefined }),
          // The plugins' tools, skills and agent definitions, and Glossary, for every agent (spec §9.3): none until the bot
          // side's drivers are made (and so the approval check that judges each call).
          // A running agent session hears when the plugins changed (an install, an update, a removal, an enable or disable) and
          // when the user set a tool off, on demand or always on (the tool setting), so its tool list follows (`refreshBridgeTools`).
          plugins: lateAgentPlugins(() => agentReach, pluginRegistry === undefined ? undefined : (fn) => {
            const offRegistry = pluginRegistry.watch(() => fn());
            const offSettings = toolSettings.watch(() => fn());
            // The registry's change comes before the listing it causes: the tools are read when the listing is published.
            const offListing = pluginMcp?.watchListing(() => fn());
            return () => { offRegistry(); offSettings(); offListing?.(); };
          }),
        },
        // The MOSS server's core events: the terminal panel's output (owner-scoped: the opener only), and the broker's
        // cards to the app, remote clients and plugins with `approvals` (C-M3 item 2), from before the bot side starts.
        codeWindowOpen: () => (mossServer?.connections() ?? []).some(isCodeWindow),
        settingsChangedThere: (computer) => settingsListWire.list.changedThere(computer),
        coreEvent: (event, o) => { if (event.type === "bots_paused") for (const fn of [...pauseListeners]) fn(); return mossServer?.coreEvent(event, o) ?? 0; },
        // Lane RT: program-named answers verify with their program's key; the broker's cards go to the router.
        programKeys,
        phonesAnswer: () => settings?.phoneAlerts?.approvals !== false,
        phoneFeatures: (device) => mossServer?.connections().find((c) => c.role === "remote" && c.caller.kind === "user" && c.caller.device === device)?.features,
        cardRouting: (broker) => {
          if (mossServer === undefined) return () => {};
          // A connection that subscribes to `approvals` is told the cards already pending (ipc/moss.ts `pendingCards`).
          const server = mossServer;
          server.pendingCards = (device) => broker.cards().filter((c) => broker.answerableBy(c.id, device));
          const unroute = routeBrokerCards(broker, server.surfaces.router);
          const loose = looseCards = new LooseCards(broker, { phone: (u, how) => void phoneAlerts.notify(u, "", how).catch(() => {}), over: () => phoneAlerts.settle() });
          return () => { unroute(); loose.close(); server.pendingCards = undefined; };
        },
        log: (line) => console.error(line),
      });
      console.error("[parts] the environment node, the browser and the agents are up");
      point("parts: the environment node, the browser and the agents are up");
      const startedParts = daemonParts;
      // What was held for these sides goes on now; the rest of the start is about other things.
      partsStart.resolve();
      // What another of the person's environments may ask before it starts a session here: these agents and their models.
      const byPerson = { caller: { kind: "user" as const, client: "app" as const } };
      startedParts.place?.answersFor({
        backends: async () => (await agentCalls["agent.backends"]!({}, byPerson)) as { backends: AgentBackendView[] },
        options: async (backend) => (await agentCalls["agent.options"]!({ backend }, byPerson)) as AgentBackendOptions,
      });
      const nextPartsTurn = (): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, 0); });
      if (windowSeen) blocking("parts: app connected", () => startedParts.node?.appConnected());
      // G1: the settings list's record stream and its two link methods, over the links and this environment's node.
      void settingsListWire.linksUp(links, contractSecrets).catch((err: unknown) => console.error(`[settings list] not started (${err instanceof Error ? err.name : "error"})`));
      // This Mac is no longer one of the person's devices: the password that unlocks it goes too.
      links.onAlone(() => { questionAlways.clear(); void forgetUnlock().catch(() => console.error("[unlock] the kept password couldn't be deleted")); });
      // A question whether a bot may use an app, between the person's environments: asked where the bot's conversation is.
      blocking("parts: app access over the links", () => {
        accessLink?.close();
        accessLink = new AccessLink({
          transport: links.transport, access: appAccess, choice: browserChoice, lock: screenLock, unlockCards, questions: systemQuestions, questionTurn,
          // (Both lists: a bot that is gone there is gone from either.)
          always: { list: () => [...unlockAlways.list(), ...questionAlways.list()], gone: (holder) => { unlockAlways.gone(holder); questionAlways.gone(holder); } }, broker: () => daemonParts?.broker, tell: tellOfAccess, waits: waitsForApp, waitsForUnlock,
          named: (session) => { const view = daemonParts?.bots?.host.get(session); return askerName(session, view?.bot, accessAgentName({ kind: "session", sessionId: session, ...(view?.bot === undefined ? {} : { bot: view.bot }) } as Caller, session)); }, log: (line) => console.error(line),
          called: (session) => calledBy(session, daemonParts?.bots?.host.get(session)?.bot),
          still: ({ session, bot }) => {
            const side = daemonParts?.bots;
            if (side === undefined) throw new ContractError("busy", "the conversations aren't up yet");
            return bot !== undefined ? side.bots.has(bot) : session !== undefined && side.host.get(session) !== undefined;
          },
          holds: (device, session) => daemonParts?.node?.mcp?.cardFor(device, session) ?? (() => {}),
          mayCall: (device) => { const d = links.registry.get(device); return d !== undefined && d.runsCore && d.revokedAt === undefined; },
          features: (device) => links.transport.links().find((v) => v.peer === device && v.up)?.features,
          nameOf: (device) => daemonParts?.node?.registry.byDevice(device)?.name,
          conversation: (session) => {
            const view = daemonParts?.bots?.host.get(session);
            if (view === undefined || view.status === "stopped" || view.status === "failed") return undefined;
            const agent = accessAgentName({ kind: "session", sessionId: session, ...(view.bot === undefined ? {} : { bot: view.bot }) } as Caller, session);
            const top = view.bot === undefined ? topSession(session) : undefined;
            return { ...(view.bot === undefined ? {} : { bot: view.bot }), ...(agent === undefined ? {} : { agent }), ...(top === undefined ? {} : { top }), waits: view.kind !== "bot" && view.kind !== "side-thread", ...(view.private === true ? { private: true as const } : {}) };
          },
        });
      });
      // What a conversation of this environment used is over with its turn, however that ended, here and there.
      startedParts.bots?.host.watch((view) => {
        if ((view.status !== "idle" && view.status !== "stopped" && view.status !== "failed") || startedParts.bots!.host.runsElsewhere(view.id)) return;
        botScreens.ended(view.id);
        screenWorks.turnOver(view.id, view.bot);
      }, { private: true });
      blocking("parts: computers in use over the links", () => screenWorks.linksUp(links.transport, (device) => { const d = links.registry.get(device); return d !== undefined && d.runsCore && d.revokedAt === undefined; }));
      // The screen's viewer doors, on the plugin host's one stream hub: a plugin holding `screen.remote` opens the session's streams
      // (`streams.fromEngine` / `streams.intoEngine`), and the app's window opens the same by name (`stream.*`).
      blocking("parts: screen doors wired", () => {
        const hub = pluginHost?.streams;
        const remote = startedParts.screen?.remote;
        // A closed window's remote screen sessions end at once, not after the attach wait.
        // The MOSS server is made before the parts start (createMossServer, above); said loudly if it isn't there, never silently skipped.
        const server = mossServer;
        if (remote !== undefined && server === undefined) console.error("[screen] the MOSS server isn't up: a closed window's remote screen sessions will end at their attach wait, not at once");
        const offClosed = remote === undefined || server === undefined ? undefined : server.onClosed((conn) => remote.closeOwner(conn.connId));
        if (offClosed !== undefined) offScreenDoors = offClosed;
        if (hub !== undefined && remote !== undefined) {
          const ports = new RemoteHubPorts({ hub, remote });
          const offerOff = hub.offer(screenStreamOffer(ports));
          const doors = streamWindowHandlers({ hub });
          Object.assign(mossLaneHandlers, doors);
          offScreenDoors = () => {
            offClosed?.();
            offerOff();
            ports.dispose();
            for (const name of Object.keys(doors)) delete mossLaneHandlers[name];
          };
        }
      });
      await nextPartsTurn();
      if (partsStopping || daemonParts !== startedParts) return void (await closeStarted());
      try {
        const made = blocking("parts: the scratch folders' home backfilled", () => backfillEntryHomes(mossHome));
        if (made > 0) console.error(`[mounts] ${made} scratch folder${made === 1 ? "" : "s"} given the home/ the engine keeps for live folders`);
      } catch (err) { telemetry.failure("mount.restore", err); console.error(`[mounts] the scratch folders' home/ weren't backfilled: ${err instanceof Error ? err.message : String(err)}`); }
      const cloudPoint = startedParts.node?.cloud;
      if (cloudPoint) beforeCloudPluginRemoved = (id, action) => cloudPoint.guardRemoval(id, action);
      blocking("parts: ok ticks flushed", () => okTicks.flush());
      if (partsStopping || daemonParts !== startedParts) return void (await closeStarted());
      // The lease is read now: a `host.start: "main"` host half starts here when this computer is the main (no lease
      // here: it is its own).
      const mainHere = startedParts.main;
      blocking("parts: the main environment told to the plugin host", () => setPluginMain(mainHere));
      await nextPartsTurn();
      if (partsStopping || daemonParts !== startedParts) return void (await closeStarted());
      // The record bots' definitions on the person's other computers: in the background, never on the start path (its first
      // look and each catch-up run without being waited for); never fatal to the rest.
      const syncedService = startedParts.bots?.bots;
      const syncedRecords = syncedService?.records;
      if (syncedService !== undefined && syncedRecords !== undefined) {
        void blocking("parts: the bots' sync asked", () => startBotSync({
          home: mossHome, records: syncedRecords, bots: syncedService, self: links.key.id, key: links.key, secrets: contractSecrets,
          transport: links.transport, devices: links.registry, now: () => links.clock.now(), notices: engineNotices,
          log: (line) => console.error(`[bots sync] ${line}`),
        })).then((started) => {
          if (partsStopping || daemonLinks?.links !== links || daemonParts?.bots?.bots !== syncedService) return void started.stop();
          botSync = started;
        }, (err: unknown) => console.error(`[bots sync] not started (${err instanceof Error ? err.name : "error"})`));
      }
      // A bot's commands that were waiting for the person when MOSS last stopped: their cards raised again, and an answer
      // recorded but not yet told sent now (bots/deferred-commands.ts). Never awaited: a paused bot's message only waits.
      const waitingSide = startedParts.bots;
      if (waitingSide !== undefined && waitingCommands !== undefined) {
        const waiting = waitingCommands;
        blocking("parts: the bots' waiting commands asked", () => {
          for (const id of waitingSide.bots.botsRunHere()) {
            void waiting.restore(waitingSide.bots.mainSession(id)).catch((err: unknown) => console.error(`[approvals] ${id}: its waiting commands weren't raised again: ${err instanceof Error ? err.message : String(err)}`));
          }
        });
      }
      // Windows background commands (lane WS7, the WS7 reviewer's item 2; spec §9.2: the pause switch pauses everything,
      // and a background command can't be held at a tool call as a turn is): MOSS ends a conversation's background
      // commands, each told why, when the bots are paused or this computer stops running them, when the bot is removed or
      // archived, when the approval level drops below the one a command started under, and when its conversation ends
      // or is deleted (`onSessionDeleted`). Off Windows none ever runs.
      // The listeners go with the gate, the bot service and the registry when the parts close.
      if (process.platform === "win32") {
        const side = startedParts.bots;
        const levels = startedParts.node?.registry;
        blocking("parts: the background commands' ends wired", () => endWindowsBackgroundOn({ ...(side === undefined ? {} : { gate: side.gate, bots: side.bots }), ...(levels === undefined ? {} : { levels }) }));
      }
      await nextPartsTurn();
      if (partsStopping || daemonParts !== startedParts) return void (await closeStarted());
      // The activity feed reads the session host: its sessions' states, tools and cards, never their words. A session that
      // stops takes its live pictures with it.
      const botsSide = startedParts.bots;
      if (botsSide !== undefined) {
        blocking("parts: the activity feed started", () => {
          activityTracker = new ActivityTracker({
            host: botsSide.host, feed: activityFeed, now: () => Date.now(),
            botName: (id) => { const name = botsSide.bots.get(id)?.name; return typeof name === "string" ? name : undefined; },
            botIds: () => botsSide.bots.list().map((b) => b.id),
            isPaused: () => botsSide.gate.paused,
            isBotAsleep: (id) => {
              const b = botsSide.bots.get(id);
              if (b === undefined) return false;
              return b.state === "paused" || b.state === "asleep" || botsSide.host.isAsleep(b.mainSession);
            },
            watchAvailability: (fn) => {
              const offGate = botsSide.gate.watch(fn);
              const offBots = botsSide.bots.onEvent((e) => { if (e.type === "bot_changed" || e.type === "bots_paused") fn(); });
              return () => { offGate(); offBots(); };
            },
            watchBots: (fn) => {
              const gone = new Set<string>();
              return botsSide.bots.records?.watch((c) => {
                const left = "removed" in c, id = left ? c.removed : c.bot.id;
                if (left === gone.has(id)) return;
                if (left) gone.add(id); else gone.delete(id);
                fn(id, left);
                // What opens by the bots' own switches (`when.anySetting`) is read again without that bot, or with it.
                for (const r of partsRegistry?.registry.list() ?? []) {
                  const key = r.manifest?.contributes?.ui?.flatMap((u) => u.when?.anySetting ?? [])[0];
                  if (key !== undefined) void mossServer?.coreEvent({ type: "plugin_settings_changed", pluginId: r.id, key });
                }
              }) ?? (() => {});
            },
            onSessionEnded: (id) => { browserDrives.sessionEnded(id); livePictures.sessionEnded(id); void endWindowsBackgroundOf(id, "its conversation ended"); },
          });
          activityTracker.start();
        });
      }
      await nextPartsTurn();
      if (partsStopping || daemonParts !== startedParts) return void (await closeStarted());
      // The node is up with its ticks loaded: list the plugins' servers again, so a per-computer server this computer
      // ticks starts now (the registry's first listing ran before the node, when no server was ticked here yet).
      void pluginMcp?.refresh();
      // Where the parts' start is: what waited on the parts (`partsReady`, the doors) runs next, in the same turn.
      point("parts: the start's last piece asked; what waited on the parts runs next");
    } catch (err) {
      telemetry.failure("engine.parts", err);
      console.error(`[parts] the environment node and bot side not started: ${(err as Error).message}`);
    }
  })().catch((err: unknown) => { telemetry.failure("engine.links", err); console.error(`[links] not started: ${(err as Error).message}`); })
    .finally(() => blocking("parts: the doors let in", () => {
      restoredSessions = undefined;
      listWhileStarting = undefined;
      settleSignInGate(); partsBrokerSettled(daemonParts?.broker); partsStartEnded(); partsDoorsIn();
    }));
  // The old install's home, offered once on a fresh home (or the notice after its copy), on the parts' broker: the core's
  // own card, no plugin's. Only where `oldHomeFor` names one: the real profile, or a test's or the acceptance run's override.
  {
    const old = oldHomeFor({ home, profile, log: (line) => console.error(line) });
    if (old.path !== undefined) {
      const oldPath = old.path;
      void partsReady.then(async () => {
        const broker = daemonParts?.broker;
        if (broker === undefined || partsStopping) return;
        const outcome = await runOldHomeOffer({
          home, oldHome: oldPath, broker,
          alive: opts.oldHome?.alive ?? (() => oldEngineAlive(oldPath)),
          ...(opts.oldHome?.loginItem ? { loginItem: opts.oldHome.loginItem } : {}),
          ...(opts.oldHome?.disableLoginItem ? { disableLoginItem: opts.oldHome.disableLoginItem } : {}),
          ...(opts.requestRestart ? { requestRestart: () => opts.requestRestart!("old-home-copy") } : {}),
          log: (line) => console.error(line),
        });
        if (outcome !== "not-fresh" && outcome !== "already-chosen") console.error(`old home: ${outcome}`);
      }).catch((err: unknown) => console.error(`old home: the offer failed: ${(err as Error)?.message ?? String(err)}`));
    }
  }
  // What the stop's asynchronous tail still waits on, by name (`stopPending`, which `stopWithin` names when its bound
  // cuts the stop off): each drain is added as it starts and goes as it settles.
  const stopTail = new Set<string>();
  const tracked = <T>(what: string, p: Promise<T>): Promise<T> => {
    stopTail.add(what);
    return p.finally(() => stopTail.delete(what));
  };
  const closeParts = async (): Promise<void> => {
    partsStopping = true;
    restartsForKey?.abort();
    partsStartEnded();
    tokenWait.stop();
    stopRequested();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await tracked("the parts still starting", Promise.race([
      // The plugin side's start too: it writes into the home (its run files, the registry) until it has finished or given up.
      Promise.all([partsReady, pluginsAfterStart]).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), PARTS_STOP_WAIT_MS); }),
    ]));
    clearTimeout(timer);
    if (!settled) console.error(`[parts] still starting after ${PARTS_STOP_WAIT_MS / 1000} s: closing what has started; the rest closes as it finishes`);
    // A command the person allowed, still running, is cut off with the engine (told at the next start); none waiting starts.
    const approvedStop = waitingCommands?.stopAll();
    if (approvedStop !== undefined) {
      let cap: ReturnType<typeof setTimeout> | undefined;
      await tracked("the approved commands still ending", Promise.race([approvedStop.catch(() => {}), new Promise<void>((resolve) => { cap = setTimeout(resolve, 5_000); })]));
      clearTimeout(cap);
    }
    await closeStarted().catch((err: unknown) => { console.error(`[parts] closing failed: ${(err as Error).message}`); });
  };
  telemetry.start(Date.now() - startedAt);
  return {
    socketPath: dirs.socketPath,
    localPorts: sessionNetworks !== undefined,
    ...(usage === undefined ? {} : { usageSources: usage.sources }),
    keyOrigins,
    ...(pairSide ? { pair: pairSide } : {}),
    pairStopped,
    quitPair(reason = "quit") {
      if (pairSide) pairSide.pair.quit(reason);
      else resolvePairStopped(reason);
    },
    tokens,
    registry: sharedRegistry,
    runtimeState,
    coworkNative,
    runtimeSdk,
    embedded: embeddedSessions,
    sessions: store,
    buildSessionCapabilities,
    moss: mossDrivers,
    mossParts: { ready: partsReady, links: () => daemonLinks?.links ?? undefined, node: () => daemonParts?.node, keptFiles: () => daemonParts?.keptFiles, bots: () => daemonParts?.bots, agents: () => daemonParts?.agents, broker: () => daemonParts?.broker, pages: () => mcpApps, botScreens: () => botScreens, ownTools: (ctx) => ownToolsOf?.(ctx) ?? [] },
    updateGate,
    releaseRestart,
    afterStop: async () => {
      if (!eraseArmed) return;
      // The login item first, so nothing starts the engine again into an empty home: through this engine's own binary
      // (`moss-core autostart remove`), only from a compiled engine (a test or source daemon has none of its own).
      if (!/[\\/]bun(\.exe)?$/.test(process.execPath)) {
        try {
          const child = Bun.spawn([process.execPath, "autostart", "remove"], { stdout: "ignore", stderr: "ignore" });
          await child.exited;
        } catch {
          console.error("[erase] MOSS's login item couldn't be taken away");
        }
      }
      try {
        // The OS store's other items of this home's service (tokens, inherited names, the file's key), only where the
        // store is the real one (a test daemon's is in memory and its service a throwaway).
        const realStore = opts.contractSecrets === undefined && opts.secrets === undefined;
        await socketDisks?.removeAll(); // every socket disk detached and its image deleted before the home is erased; one that will not detach keeps its image and record and is logged (the erase after it does not tell volumes from folders)
        // (The password that unlocks this Mac is MOSS Screen's own Keychain item: it deletes that itself.)
        await forgetUnlockPassword(mossHome, (io) => startUnlockHelper(io, { mossHome })).catch(() => console.error("[erase] the password to unlock this Mac couldn't be deleted: delete it in Keychain Access"));
        const out = await eraseHome({ home: mossHome, secrets: contractSecrets, ...(realStore ? { dropOsItems: dropMossOsItems(keychainService(profile, home)) } : {}), log: (l) => console.error(l) });
        process.stderr.write(`[erase] erased the home and ${out.secrets} saved key(s); ${out.secretsLeft} could not be deleted\n`);
      } catch (err) {
        process.stderr.write(`[erase] ${err instanceof ContractError ? err.message : "the erase stopped before it finished"}\n`);
      } finally {
        // The app's next open checks the disk itself (it shows nothing this process writes).
        writeEraseSignal(mossHome);
      }
    },
    setSelfUpdate(self) { selfUpdate = self; },
    dispatchChildren,
    wakes: computerUseRuntime.wakes,
    // The HOLDER, read through a closure — never `settings` captured by value, which would freeze
    // this at boot and make every hot-reload assertion above it a lie.
    settings: () => settings,
    stopPending: () => [...stopTail],
    stop(o?: { keepApp?: boolean }) {
      // First: no new connection (an app reopened while this daemon goes finds nothing, and starts the next one).
      server.stopAccepting();
      const stopAt = performance.now();
      const since = (): string => `${Math.round(performance.now() - stopAt)} ms`;
      console.error("[stop] stopping: no new connection taken");
      // Where a slow stop's time goes (try 9: 14 s between the pair's stop and the embedded host's): each step of the
      // synchronous part that takes more than a moment is named, with its time.
      let markAt = performance.now();
      const mark = (what: string): void => {
        const now = performance.now();
        if (now - markAt > 200) console.error(`[stop] ${what} took ${Math.round(now - markAt)} ms`);
        markAt = now;
      };
      offModelCatalog();
      // The local servers' prober let go, so nothing outlives this daemon (another one in the same process starts its own).
      if (localServers() === localServerProbe) setLocalServers(undefined);
      installAccountTiers(undefined);
      offline.close();
      allowance.close();
      botWarnings.close();
      const localModelGone = tracked("the local model", localModels.close()); // its process ended with this one
      modelPlugins?.stop(); // A-M2: the compiled catalog back, the registry watch let go
      // The app is told to quit (`app.quit`, written now; no wait for it), and the pair starts nothing
      // more: no app start from here on, and this run's app token goes.
      stopping = true;
      // A restart at once (`keepApp`) leaves the app running: it dials the daemon that comes back.
      if (o?.keepApp !== true) pairSide?.pair.quit("quit");
      else pairSide?.keepApp();
      pairSide?.dispose();
      hostSupervision?.dispose();
      mossServer?.dispose();
      telemetry.stop();
      settingsListWire.stop();
      unsavedHolds.dispose();
      talks.dispose();
      mark("the pair and the MOSS server");
      // The first thing in the bounded tail: every bot conversation and side thread lets its driver go, each running
      // turn's end recorded as its release starts (`endTurnsForStop`), so a stop cut off at its bound (`stopWithin`)
      // leaves no turn open in the log. The bot side's own close below waits for the same releases.
      const botsLetGo = daemonParts?.bots?.host.endTurnsForStop();
      const botsReleased = botsLetGo === undefined ? undefined : tracked("the bot conversations' drivers", botsLetGo)
        .then(() => console.error(`[stop] the bot conversations let go (${since()})`), (err: unknown) => { console.error(`[stop] letting the bot conversations go failed: ${(err as Error)?.name ?? "unknown"}`); });
      mark("ending the bot conversations' turns");
      // The bot side, the node and the links close first, the sidecar with them; the stop's promise waits for it.
      // The drain order: the bot side lets its sessions go (each driver ends its runtime query, and the sessions stay
      // on disk for the next daemon) while the runtime SDK's own sessions end in `runtimeSdk.dispose()` below; both
      // run on the embedded host, whose `shutdown` comes after the dispose and terminates any bot Worker still there.
      // Everything here settles before the session store and runtime-state.db close (`settled` waits for it).
      const partsClosed = opts.links === false ? undefined : tracked("the bot side, the node and the links", closeParts()).then(() => console.error(`[stop] the bot side, the node and the links closed (${since()})`));
      mark("starting to close the bot side");
      // lspManager: killAllNow() FIRST delivers a synchronous SIGTERM to every warm child (the real
      // shutdown protection — mcp/pluginSupervisor's stopAll are likewise synchronous kills), since
      // the `void stopAll()` graceful path below is async and process.exit(0) (direct-run path) drops
      // its shutdown-request/.then + SIGKILL-timer before they can fire. stopAll still runs to drain
      // any in-flight spawn on the in-process (awaited) path.
      // First: a draining child's last settle must not report a "finished" turn or wake Dispatch — but
      // the cards its aborted turn withdraws still close on Dispatch's log (stopped fully below,
      // after the children drained and before the store closes).
      // Before anything else: no session is created, resumed or (re)opened from here on, and an open
      // already under way refuses just before its spawn — no runtime child can outlive this daemon.
      coworkService?.beginShutdown(); // close durable schedule claims before draining anything
      // N2 S7: stop every live native guest. `undefined` (no await, no timer) when none was ever started, so the no-guest stop is unchanged;
      // otherwise bounded by the contract's host wait, and settled below BEFORE the store and the runtime close.
      const guestsDrained = coworkNative?.beginShutdown();
      const guestsTracked = guestsDrained === undefined ? undefined : tracked("cowork's native guests", guestsDrained);
      mossDrivers.beginShutdown?.();
      dispatchChildren?.beginShutdown();
      sessionMessaging?.beginShutdown(); // no SendMessage resumes a session into a daemon that is going away
      computerUseRuntime.wakes.beginShutdown(); // no wake resumes a session either: its trigger stays in wakes.json for the next boot
      mark("the cowork, dispatch and messaging shutdown");
      computerUseRuntime.stop(); // no automation worker outlives the daemon; the helper connection closes
      mark("computer use's stop");
      browserHostServer.stop(); // Winter for Chrome's connections close (its transports read disconnected); browser.sock goes
      coworkEvents?.stop();
      mark("the browser host and cowork events");
      server.stop(); coworkService?.close(); mark("the IPC server and cowork's close");
      pluginMcp?.beginShutdown(); // before the workers stop: a plugin listing in flight then ends quietly, no retry against a worker that won't come back
      mcp?.stopAll(); lspManager?.killAllNow(); void lspManager?.stopAll(); pluginSupervisor.stopAll(); bgRegistry.killAll();
      mark("the MCP servers, LSPs, plugin supervisor and background commands");
      settingsWatcher?.stop(); // closes the fs.watch handle on settings.json — no leaked watcher past shutdown
      stopLoginShellRefresh?.(); // the person's shell is asked no more
      for (const w of sdkWatchers) w.stop();
      routineScheduler.stop(); routineStore.close(); // no orphan tick timer past drain
      dreamer?.stop(); // no orphan dream tick timer past shutdown, and a dream under way applies nothing
      roleHealth.close(); // an internal job ending after the stop writes no role-health note
      consoleBroker.stopRefresher(); // Winter Phase 10a (fix round 1 item 2): no orphan bearer-refresh timer past shutdown (unref'd already, belt-and-braces)
      consoleBroker.stopWatcher(); // Winter Phase 10a fix wave (F2): closes the fs.watch handle + cancels its own debounce/poll timers past shutdown
      // The engine's records of its scratch entries go with it: nothing is drawn from a stopped engine's records.
      setEntryRecords(undefined);
      mark("the watchers and schedulers");
      console.error(`[stop] the synchronous part done (${since()})`);
      // P8a Task 12 — SHUTDOWN ORDER, and it is an order, not a list. `server.stop()` above has
      // already run, so no RPC can arrive after this point and reach a closed handle; the reaper's
      // mint-time sweep (the one caller that could still queue a runtime deletion) lives inside that
      // server and is gone with it. `runtime.close()` then clears the retention interval, DRAINS the
      // queued §16 deletions (bounded, 5s — review r1 minor 5: a delete queued microseconds before
      // shutdown has only reached the microtask queue, and dropping it strands a runtime record
      // whose session is gone), and closes `runtime-state.db`. That drain was the FIRST part of
      // teardown that could not be synchronous, which is why `stop()` hands back a promise (P8b
      // Task 5 added a second, below: ending the live MOSS sessions — so `store.close()` is on
      // the async tail now too; see `RunningDaemon.stop`'s doc for the whole order), and
      // `lock.release()` — which unlinks
      // the socket, and whose absence is what `moss doctor`'s repairs check before touching this
      // file — happens strictly after the handle is closed. AWAIT IT in any path that then calls
      // `process.exit` (daemon.ts's own SIGTERM handler below, and cli/src/main.ts's `daemon run`),
      // or the process dies mid-drain with the lock still on disk.
      // P8b Task 5 (G-14) — AND IT IS PART OF THE SAME ORDER. Every live MOSS session ends BEFORE
      // the router disposes (that ordering is inside `runtimeSdk.dispose()`), and the whole of it
      // happens BEFORE `store.close()` and `runtime.close()` below: a child draining its last turn
      // appends its final events into the session store and writes delivery receipts into
      // `runtime-state.db`, and a store closed underneath it loses exactly the evidence WS-15 §6.4
      // needs to tell `delivered` from `delivery_uncertain`. The router's own `dispose()` is only a
      // use-after-shutdown latch (surface map §1.11) — it kills nothing, which is why the host does.
      //
      // The failure of one session's teardown is not the daemon's: `dispose()` bounds each `end()`
      // and swallows rejections, and this `.catch` is the belt for anything it did not.
      // WS-23: and the embedded Workers END before the stores close too — `dispose()` above has already
      // ended (then aborted) every tracked session, so an ordinary Worker has closed by now; this bounds
      // a straggler (`EMBEDDED_SHUTDOWN_BUDGET_MS`, then `terminate()`). Its iteration's tail writes the
      // generation's end into `runtime-state.db`, which is why this is not left to process exit.
      // A daemon with no runtime SDK still built the embedded host, and the host's storage-policy consumer is process-global: its
      // shutdown() unregisters it synchronously (nothing is live without a runtime), so call it here too and keep stop() synchronous.
      if (runtimeSdk === undefined) void embeddedSessions.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS).catch(() => {});
      // This thread's own conversations with a model, where one keeps a connection; a session's thread and a plugin's worker close theirs.
      closeResponsesWebSockets();
      replacedKeys.stop();
      const mossDone = runtimeSdk === undefined
        ? undefined
        : tracked("the runtime's sessions (runtimeSdk.dispose)", runtimeSdk.dispose())
          .catch((err: unknown) => { console.error(`runtime-sdk: dispose failed: ${(err as Error)?.name ?? "unknown"}`); })
          .then(() => console.error(`[stop] the runtime's sessions ended (${since()})`))
          .then(() => tracked("the embedded host's shutdown", embeddedSessions.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS)))
          .then(() => console.error(`[stop] the embedded host shut down (${since()})`))
          // One macrotask for the iterations whose stdout just ended to run their `finally` blocks.
          .then(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      // The bots' socket disks (switch on only): detached at once, beside the runtime's own drains and not behind them (their five seconds are shared, and a disk detached last was the one left attached), so a stopped engine leaves no disk of ours attached (the images stay in the home for the next start).
      // On a Mac there is no uninstaller: dragging an app to the Trash runs nothing of MOSS, and the one door that stops the engine for an uninstall is the CLI's `autostart remove` (`pair.quit`, else SIGTERM), which ends it through here. The home, and the images in it, stay as the person's data (docs/moss-spec.md item 109: what an uninstall cleans up is open); the erase-home door deletes them.
      const disksDone = socketDisks === undefined
        ? undefined
        : tracked("the bots' socket disks", socketDisks.shutdown())
          .catch((err: unknown) => { console.error(`[socket-disk] detaching at stop failed: ${(err as Error)?.name ?? "unknown"}`); })
          .then(() => console.error(`[stop] the bots' socket disks detached (${since()})`));
      // The secret store's writes still under way in this home (their flushes wait on the disk off the JS thread) end before
      // the stores close and the lock goes, so a secret written just before the stop is on disk after it; bounded, and said
      // when cut off. Nothing under way here: no wait, and the stop stays synchronous. Another engine's writes in this
      // process (tests run several) are not waited for.
      const closeRest = (): void | Promise<void> => {
        // Nothing of this engine is written under its home after the stop (`closeFileWritesUnder`): what is still queued
        // there is dropped with a line, and a write already under way is waited for.
        const lastWrites = closeFileWritesUnder(dirs.home);
        if (lastWrites !== undefined) return tracked("the engine's last file writes", lastWrites).then(closeRestNow);
        return closeRestNow();
      };
      const closeRestNow = (): void | Promise<void> => {
        // The engine's notices: what is pending is written, and none after the stop.
        stopUnsaved();
        engineNotices.close();
        const writes = drainPrivateWrites(STORE_WRITES_STOP_WAIT_MS, dirs.home);
        if (writes === undefined) return closeStores();
        return tracked("the secret store's writes in flight", writes).then((done) => {
          if (!done) console.error(`[stop] the secret store still had ${privateWritesInFlight(dirs.home)} write(s) under way after ${STORE_WRITES_STOP_WAIT_MS} ms: the stop goes on without them (each file keeps its previous whole copy)`);
        }).then(closeStores);
      };
      const closeStores = (): void | Promise<void> => {
        console.error(`[stop] closing the stores (${since()})`);
        dispatchChildren?.stop();
        usage?.close();
        store.close();
        letOtherHomesGo(); // the last step: no command of this engine is left
        if (!runtime) { lock.release(); return; }
        return tracked("runtime-state.db's close", runtime.close()).then(() => lock.release(), () => lock.release());
      };
      // Synchronous when there is no MOSS handle — `stop()`'s existing contract for every pre-8b
      // caller is unchanged (everything but the runtime drain has already happened on return).
      const drains = [botsReleased, mossDone, localModelGone, guestsTracked, partsClosed, disksDone].filter((p): p is Promise<void> => p !== undefined);
      const settled = drains.length === 0 ? undefined : drains.length === 1 ? drains[0] : Promise.all(drains).then(() => undefined);
      return settled === undefined ? closeRest() : settled.then(closeRest);
    },
  };
}

/** Starts the daemon. A start that THROWS after the embedded host registered its (process-global) storage-policy consumer would leave that
 *  consumer behind with no handle to stop it, so the failure path shuts the host down. */
export async function startDaemon(opts: Parameters<typeof startDaemonInner>[1] = {}): Promise<RunningDaemon> {
  // A test daemon (a test's own, in-process or spawned from source, by the variables it inherits): `Bun.secrets`
  // reaches only an isolated store, and throws for any other (auth/test-isolation.ts). A no-op outside a test.
  guardBunSecrets();
  // The sync-call clock (sync-clock.ts): a block's line names the sync call under way in it, by the kind of its path. On in
  // every build (MOSS_SYNC_CLOCK=0 turns it off); a unit-test process, which shares its fs with the tests, has it only when
  // asked (MOSS_SYNC_CLOCK=1). A compiled core and the acceptance engine install it before their modules load (the
  // preload; scripts/acceptance/daemon.ts), which times every call; installed only here, after the modules loaded, it
  // times `require`d and default-imported functions and Bun's, and the watch's start and stop lines say "(late)".
  if (process.env.MOSS_SYNC_CLOCK !== "0" && (!isUnitTestProcess() || process.env.MOSS_SYNC_CLOCK === "1")) installSyncClock();
  // The watch ends with the daemon that started it (below: a failed start, and the end of its stop).
  const stopWatch = startLoopWatch();
  // C-M1 (review B1): before anything is spawned, so every child stays the daemon's: Linux's subreaper, the
  // daemon's own job on Windows.
  const claimed = claimDaemonChildren();
  if (process.platform === "win32" && !claimed.job) throw new Error("the daemon could not make its own job object, so it can't tell its children from the user");
  if (process.platform === "linux" && !claimed.subreaper) console.error("[caller] PR_SET_CHILD_SUBREAPER refused: a double-forked child is told from the user by the floor alone");
  // #259: the bundled plugins' manifest, from the core's own embedded Blob, before anything asks for a bundled plugin
  // (empty outside a compiled core; one that doesn't parse leaves nothing bundled, and says why).
  await loadBundledManifest().catch((err: unknown) => console.error(`[caller] the bundled-plugins manifest is unreadable, so nothing is bundled: ${err instanceof Error ? err.message : String(err)}`));
  let embedded: { shutdown(budgetMs?: number): Promise<void> } | undefined;
  // Until the socket serves, every read of the saved keys is a re-check: the boot never asks a locked keyring to unlock (`keyring-ask.ts`).
  const endBoot = markBoot();
  try {
    const daemon = await startDaemonInner(host => { embedded = host; }, opts, endBoot);
    const stop = daemon.stop.bind(daemon);
    daemon.stop = (o) => {
      let done: void | Promise<void>;
      try { done = stop(o); } catch (error) { stopWatch(); throw error; }
      if (done === undefined) { stopWatch(); return; }
      return done.finally(stopWatch);
    };
    return daemon;
  }
  catch (error) { stopWatch(); void embedded?.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS).catch(() => {}); throw error; }
  finally { endBoot(); }
}

// Direct execution: `bun run src/daemon.ts` (also the compiled binary's `daemon run` path).
/** The signal stop (C-M1): SIGTERM and SIGINT stop the daemon at once, bounded by `STOP_BUDGET_MS` (`stopWithin`)
 *  as well as by whatever bound the sender has; `stop()` sends the app `app.quit` first, so the pair stays down. The pair
 *  stopping on purpose (a Quit, the app leaving for good) ends the run with exit 0 too. */
export function stopOnSignals(daemon: RunningDaemon): void {
  // AWAITED (P8a Task 12): `stop()`'s tail drains the queued runtime-state deletions and releases
  // the lock — which unlinks the socket. Exiting without awaiting would leave a stale socket file,
  // the exact regression the CLI's own `daemon run` handler was written to prevent.
  // An armed erase (`home.erase`) runs after the stop in the CLI's `daemon run`, the packaged engine's own path.
  const shutdown = async () => { await stopWithin(daemon); process.exit(0); };
  void daemon.pairStopped.then(shutdown);
  // A newer app brought its engine in (RL): stop as for a signal, and exit so `moss-core supervise` starts the installed copy.
  void daemon.releaseRestart.then(async () => { await stopWithin(daemon, undefined, { keepApp: true }); process.exit(UPDATE_RESTART_EXIT_CODE); });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (import.meta.main) {
  // A source run of this file is an engine's own entry: a stray rejection is logged and counted, not the end of every session.
  installUnhandledRejectionGuard();
  const daemon = await startDaemon();
  stopOnSignals(daemon);
}


/** A folder's real path, or the path as given when it can't be read. */
/** A cloud computer's first start: join the main computer with the ticket the image left in `dir`, trying again with a
 *  back-off until it works or the ticket is spent. Nothing is waited on (the links and the plugins start as they do on
 *  any computer); the files are deleted only once paired, so a restart tries again. A computer with no ticket (already
 *  paired, or not a cloud computer) does nothing. */
function startCloudJoin(links: DeviceLinks, dir: string): void {
  const files = readCloudJoinFiles(dir);
  if (files === null) return;
  void joinCloudComputerUntilPaired({ pairing: links.pairing, ticket: files.join, dir, log: (line) => console.error(`[cloud-join] ${line}`) }).catch((err: unknown) => {
    console.error(`[cloud-join] this environment did not pair with its main environment: ${err instanceof Error ? err.message : String(err)}`);
  });
}

function realOrSelfPath(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return folder;
  }
}
