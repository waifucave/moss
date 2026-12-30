#!/usr/bin/env bun
// The macOS acceptance run: "usable" means this passes. One command, two targets:
//
//   scripts/pinned-bun scripts/acceptance/run.ts                      this checkout: the daemon from source, the
//                                                                     desktop app built here, headless
//   scripts/pinned-bun scripts/acceptance/run.ts --app <MOSS Code.app>   a packaged app (a try build): its own daemon
//                                                                     and its own app, headless
//   --moss-app <MOSS.app>  with --app: the same build's MOSS (lane PK; one release, two apps), which the `moss` unit runs
//                       packaged; it must be the release --app is, or the run stops before it starts
//   --keep-logs <dir>   copy the run's logs there before the temp folder goes (the logs hold no key)
//   --verbose           print each step's progress
//   --keep-state <dir>  leave the run's home, user home and throwaway keychain file in <dir> (new or empty; short, as
//                       the daemon's socket goes under it), with state.json naming its keychain service, dummy key,
//                       conversation, plugin and setting (state.ts)
//   --upgrade-from <dir> an UPGRADE: start on the home, user home and keychain file a --keep-state run left, in place,
//                       and run the upgrade steps instead (the app first, then the daemon; the old key, conversation,
//                       plugin, fence, bundled tools and setting). scripts/acceptance/upgrade.ts runs the pair.
//   --tree <dir>        with --keep-state: the product to run is that checkout's (an older version, as it was): its engine, its
//                       acceptance daemon seam, its bundled plugins and its apps. This checkout holds only the harness.
//   --skip-web-turns    don't run the WebSearch/WebFetch turns (a tree whose daemon has no fake web seam)
//   --no-press          answer every card over RPC, none by a real press (an older build that can't draw a card's
//                       fallback offscreen; the upgrade's first half on such a build)
//   --only-workshop     only the workshop row (Alpha builds a plugin): the daemon, the dummy key, then the app and the
//                       row; the table has that row
//   --only-tab-flash  only the tab-flash row (her tab sampled at every frame as the window starts and as the user
//                       comes back to it from other pages): the daemon, the dummy key, then the app and the row
//   --only-ui [n,n]   only those window steps (their place in UI_STEPS, default 12: the Plugins page, table row 21): the
//                       daemon, the dummy key, Alpha's keyed bot, then the app and just those rows; the table has them
//   --only-stage        only the stage row (the levels and the cards pressed in her tab, wide and narrow): the daemon,
//                       the dummy key, the default-level turn, then that row's own app and daemon; the table has that row
//   --only-kids | --only-listen | --only-web | --only-drag | --only-review | --only-surface-copy   those rows alone (the plugin-app unit, shards.ts):
//                       the daemon, the dummy key, Alpha on it, then the app over it and just those rows; each takes no
//                       other --only-*, --cold-start, --cold-home, --keep-state, --upgrade-from, --shards or --units
//   --stage-history N   with --only-stage: N turns in her conversation first (replies, reads and writes, no card), so
//                       her tab opens on a transcript as long as a full run's
//   --craft-pictures <dir> [--craft-editors a,b]   not a row: the Craft editors' picture job (craft-pictures.ts, picture-craft.yml): the window
//                       pictured with each editor panel beside the Files panel, light and dark, at two widths, into <dir>; the daemon, the dummy
//                       key, then the app over it; no table row, the exit code is the job's verdict; takes no other --only-*, --units or --shards
//   --only-manifest     only the main chain's first rows (first start, the key, a turn, the folder install), then the
//                       manifest fields row and the moss plugin CLI row; the run ends there
//   --only-install      only the main chain's first rows: first start, the key, a turn, the folder install (step 4) and
//                       its Review row (step 5); the run ends there
//   --only-scheduled-routine  only the scheduled routine row (a routine Alpha makes runs from its schedule): the
//                       daemon, the dummy key, the clause over the app's methods; no app
//
// The steps, each PASS, FAIL or BLOCKED with the first failing call and, where it can tell, the file and line:
//   1. first start: the app pairs and finishes its setup
//   2. a model key is added through the app's own methods (models.list, plugin.auth.*): a dummy key, for a fake
//      provider on 127.0.0.1 that speaks Anthropic's wire format
//   3. a bot turn gets the fake's reply
//   4. a plugin installs from a local folder, and its OK card is shown and approved as the app would
//   5. the bot calls that plugin's MCP tool
//   6. a fenced file write raises an approval card, the app answers, and the write lands
//   7. the daemon restarts on the same home and boots
//   8 on (UI_STEPS). the window itself, over the DevTools protocol, on the restarted daemon (ui-steps.ts): drag the title area,
//      type in the composer and send and read the reply, pick a model, open Settings, change a setting and reopen it.
//      The source app takes the DevTools port behind MOSS_DEV_DEBUG=1; a packaged one only if it is test-marked
//      (MOSS_TEST_DEBUG=1, loopback), and any other build refuses it (debug-guard.ts), so those steps are BLOCKED.
//   then: each boot lists the bundled web tools; the bot's WebSearch reaches the fake search backend; the bot's
//      WebFetch reads a fake public page and is refused a private address; the installed plugin's command hook fires on
//      turn.start under its fence (no write outside its folders, no undeclared host); its stdio MCP server lists to the
//      bot and answers a call, run here under the same fence; and last, the cold start
// It ends with a table, and exits 1 on any FAIL or BLOCKED.
//
// What it never does: no window, no Dock icon, no TCC prompt (the app runs `--moss-headless`, Chromium on its mock
// keychain); no real key and no real provider call (the only key is a random dummy, the only provider the fake); no
// home but a temp one (`MOSS_HOME`, and `HOME` for every process it starts); no keychain but a throwaway FILE,
// never added to the search list (checked before and after). Every process it starts runs in its own process group
// and is ended, and the temp folder and the keychain file are deleted, on every way out.
//
// The MOSS home is DELIBERATELY `<temp user home>/.moss`, inside the user home as on a real Mac. Don't move it back
// to a sibling folder: on 2026-11-13 the inside home turned rows 48, 50 and 55 red on three product bugs a sibling home
// had hidden (a bot's Write into its scratch refused as a project's `.moss`; a pasted `bun -e` server refused by the
// load guard under a dot-folder; a wrapped skill folder missing from Glossary), the last two in a shipped build.
import { bundledFailure } from "./bundled-failed";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, randomUUID, sign } from "node:crypto";
import { createSocket } from "node:dgram";
import { personsCard } from "../../packages/protocol/src/card-starter";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, chmodSync, closeSync, lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { DEFAULT_LEVEL, MOSS_PROTOCOL_VERSION, cardAnswerSigningInput, programAnswerKeyRotateStatement, programAnswerKeyStatement, programCardAnswerSigningInput } from "../../packages/protocol/src/index";
import { answerKeyWords } from "../../packages/core/src/identity/sas";
import { answerKeyStatement } from "../../packages/core/src/devices/registry";
import { notOnLinux, notOnMac, onLinux, onUnfencedOs } from "./not-on-linux";
import { ENGINE_NO_LIVE_OPEN_STEP, judge as judgeTrace, readTrace, report as traceReport, TRACE_ENV, traceArgs } from "./sync-open-trace";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { HARNESS_TOKEN_FILE } from "../../packages/core/src/platform/pair/run-files";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { NOT_AVAILABLE_YET } from "../../packages/protocol/src/plugins";
import { PRESENCE_REFRESH_MS } from "../../packages/protocol/src/surfaces";
import { diagnoseNoAnswer } from "./rpc-timeout-diagnosis";
import { runInspection } from "./paint-retry";
import { removeRunFolder, windowsProcessesUnder } from "./run-folder";
import { betaPersonName, personName, shellWord } from "./person";
import { recordPluginEnds } from "./plugin-ends";
import { MossClient, RpcError, hello, watchSlowRequests, watchTimeouts } from "./client";
import { procState } from "./proc-state";
import { writeOut } from "./write-out";
import { installElectron } from "./electron-install";
import { RUN_ROOT_FILE, ROWS_JOURNAL, describeEnd, installExitLine, lastLinesOf, noteWritten, stepDone, stepStarts, watchLoop, writeSyncAll } from "./exit-line";
import { engineLinesSince, engineLogTailsIn } from "./log-tail";
import { coreEndpoint, killTree } from "./win";
import { BRIDGE_ECHO, CHILD_REPORT, netCommand, newestDirective as newestDirectiveOf, REVIEW_MARK, startFakeAnthropic, type FakeProvider } from "./fake-anthropic";
import { Cdp, FRAME_GONE } from "./cdp";
import { foldNote } from "./fold-note";
import { entryDifference } from "./entry-compare";
import { holdCard } from "./hold-card";
import { cardLogLines, loadNote, pressDiagnosisLine, recentIslandLines, sealedFrameLine, type PressSeen } from "./card-diagnosis";
import { cardShownJs } from "./island-shown";
import { prepareStacks, diagnosing, runnerState, settleLoad, stallReportsDone, startRunnerLog, watchAppStall, watchPingLines, windowsThreadWatch } from "./stall-watch";
import { helloTimedOutOnce, helloTimingLines, silenceReport } from "./ping-silences";
// lane HS
import { parseIpcLine } from "../../apps/desktop/src/main/ui/ipc-stats";
import { fileLine } from "../../apps/desktop/src/main/file-log";
import { unkeptEvidence, type EvidenceStats } from "./evidence-lines";
import { keepTree } from "./keep-tree";
import { CHARACTER_SCREEN_STEP, characterScreenStep } from "./character-screen-step";
import { lastOnscreenError, BROWSER_HOST_STEP, HOST_GAVE_UP_STEP, HOST_IDLE_CPU_PERCENT, HOST_IDLE_MESSAGES_PER_S, HOST_IDLE_STEP, HOST_STEP, SURFACE_COPY_HOST_STEP, backgroundPart, enginePartsReady, hostCommandViaLauncher, hostLockPid, islandTarget, onscreenWindows, startHostLauncher, processAlive, readyCount } from "./host-step";
import { BACKGROUND_IDS, writeBackground } from "./manifest-fields-step";
import { checkPageReport } from "./layer-page-step";
import { shellDoc, dumpFrames, failureShot, renderNewUser, treeDocs, treeText, UI_STEPS, uiSteps } from "./ui-steps";
import { FIGURE_PACK_STEP, seedOldFigure } from "./figure-steps";
import { craftPictures, pictureOpenEditor } from "./craft-pictures";
import { parseEditors } from "./craft-pictures-lib";
import { EXAMPLE_NOTES_STEP, EXAMPLE_WEATHER_STEP, SIDEBAR_ITEMS, exampleNotesStep, exampleWeatherStep, callTurn, pluginListingLines, waitToolListed, type ExampleCtx } from "./example-steps";
import { BUNDLED_TOOLS_STEP, bundledToolsStep } from "./bundled-tools-step";
import { TOOL_SETTING_STEP, toolSettingStep } from "./tool-setting-step";
import { CODE_TOOLS_STEP, codeToolsStep } from "./code-tools-step";
import { FAILED_TURN_STEP, failedTurnStep } from "./failed-turn-step";
import { CARDS_STEP, cardsStep } from "./cards-step";
import { seedNotice } from "./notices-seed";
import { ROUTER_STEP, routerStep } from "./router-step";
import { CODE_WALK_STEP, codeWalkStep } from "./code-walk-step";
import { CODE_TURNS_STEP, codeTurnsStep } from "./code-turns-step";
import { ARRIVALS_STEP, arrivalsStep } from "./arrivals-step";
import { ADDONS_STEP, addonsStep } from "./addons-step";
import { ARCHIVE_STEP, archiveStep, seedArchive } from "./archive-step";
import { ACP_BACKEND_STEP, acpBackendStep } from "./acp-backend-step";
import { CANVAS_PROJECT_STEP, canvasProjectStep, CANVAS_BOT_REACH_STEP, canvasBotReachStep, CANVAS_CROSS_SESSION_STEP, canvasCrossSessionStep, CANVAS_CHILD_STEP, CANVAS_SUBAGENT_STEP, CANVAS_TITLE_STEP, CANVAS_WAITING_STEP, canvasChildStep, canvasSubagentStep, canvasTitleStep, canvasWaitingStep } from "./canvas-step";
import { BUILDER_EXAMPLES_STEP, builderExamplesStep } from "./builder-examples-step";
import { WORKSHOP_POINTS_STEP, workshopPointsStep } from "./workshop-points-step";
import { OFFICE_KEPT_STEP, officeKeptStep, OFFICE_KEY_STEP, officeKeyStep, OFFICE_LIBRARY_STEP, officeLibraryStep, OFFICE_LIBRARY_NAME_STEP, officeLibraryNameStep, OFFICE_NAME_STEP, officeNameStep, OFFICE_BIG_SAVE_STEP, OFFICE_GUARD_STEP, OFFICE_SAVE_AS_STEP, officeGuardStep, officeSaveAsStep, OFFICE_OPEN_SAVE_STEP, OFFICE_PICTURES_STEP, OFFICE_REOPEN_EARLY_STEP, OFFICE_REOPEN_STEP, officeOpenSaveStep, officeReopenEarlyStep, officePicturesStep, officeReopenStep, OFFICE_DOCS_STEP, OFFICE_EXPORT_STEP, OFFICE_FETCH_STEP, OFFICE_PANEL_SAVE_STEP, OFFICE_SAVE_STEP, officeBigSaveStep, officeDocsStep, officeExportStep, officeFetchStep, officePanelSaveStep, officeSaveStep, UNIT_FILE_PICKS, UNIT_QUIT_FILE, OFFICE_HEADLESS_FIRST_STEP, OFFICE_HEADLESS_SHEETS_STEP, OFFICE_HEADLESS_DOCS_DECK_STEP, officeHeadlessFirstStep, officeHeadlessSheetsStep, officeHeadlessDocsDeckStep, OFFICE_OWN_COPY_STEP, officeOwnCopyStep, OFFICE_UPDATE_STEP, officeUpdateStep } from "./office-step";
import { CREATIVE_KEPT_STEP, creativeKeptStep, CREATIVE_KEY_STEP, creativeKeyStep, CREATIVE_STROKE_STEP, creativeStrokeStep, CREATIVE_LARGE_PDF_STEP, creativeLargePdfStep, CREATIVE_LARGE_VECTOR_STEP, creativeLargeVectorStep, CREATIVE_LARGE_DESIGN_STEP, creativeLargeDesignStep, CREATIVE_VIEW_STEP, creativeViewStep, CREATIVE_LIBRARY_NAME_STEP, creativeLibraryNameStep, CREATIVE_READ_STEP, creativeReadStep, CREATIVE_LIBRARY_ADD_STEP, CREATIVE_LIBRARY_BACKUP_STEP, CREATIVE_LIBRARY_BROKEN_STEP, CREATIVE_LIBRARY_CLOSE_STEP, CREATIVE_LIBRARY_EXPORT_STEP, CREATIVE_LIBRARY_OPEN_STEP, CREATIVE_LIBRARY_WAITING_STEP, creativeLibraryWaitingStep, CREATIVE_LIBRARY_RESTART_STEP, creativeLibraryAddStep, creativeLibraryBackupStep, creativeLibraryBrokenStep, creativeLibraryCloseStep, creativeLibraryExportStep, creativeLibraryOpenStep, creativeLibraryRestartStep, CREATIVE_CLOSE_STEP, CREATIVE_DESIGN_DISCARD_STEP, CREATIVE_PHOTO_FIRST_STEP, CREATIVE_PHOTO_INVERT_STEP, CREATIVE_PHOTO_CONVERT_STEP, creativePhotoFirstStep, creativePhotoInvertStep, creativePhotoConvertStep, CREATIVE_PHOTO_LAYERS_STEP, creativePhotoLayersStep, CREATIVE_PHOTO_OWN_STEP, creativePhotoOwnStep, CREATIVE_DESIGN_FIG_STEP, CREATIVE_DESIGN_KEY_STEP, CREATIVE_DESIGN_OPEN_STEP, CREATIVE_DESIGN_STEP, CREATIVE_DISCARD_STEP, CREATIVE_PDF_STEP, CREATIVE_PREVIEW_STEP, CREATIVE_REFUSAL_STEP, CREATIVE_SVG_STEP, CREATIVE_VECTOR_STEP, CREATIVE_PHOTO_LOWER_STEP, creativePhotoLowerStep, CREATIVE_VECTOR_FIT_STEP, creativeVectorFitStep, creativeCloseStep, creativeDesignDiscardStep, creativeDesignFigStep, creativeDesignKeyStep, creativeDesignOpenStep, creativeDesignStep, creativeDiscardStep, creativePdfStep, creativePreviewStep, creativeRefusalStep, creativeSvgStep, creativeVectorStep } from "./creative-step";
import { EDITOR_EDIT_STEP, EDITOR_FOLDER_STEP, EDITOR_OPEN_STEP, EDITOR_STATE_BACK_STEP, EDITOR_STATE_BACKUP_STEP, EDITOR_STATE_SET_STEP, editorEditStep, editorFolderStep, editorOpenStep } from "./editor-step";
import { editorStateBackStep, editorStateBackupStep, editorStateSetStep } from "./editor-state-step";
import { PANEL_CLOSE_HANG_STEP, panelCloseHangStep } from "./panel-close-hang-step";
import { EDITOR_LOOK_STEP, editorLookStep } from "./editor-look-step";
import { MEDIA_KEPT_STEP, mediaKeptStep, MEDIA_KEY_STEP, mediaKeyStep, MEDIA_DEFERRED_STEP, MEDIA_DISCARD_STEP, MEDIA_EXPORT_STEP, MEDIA_FENCE_STEP, MEDIA_MOTION_DISCARD_STEP, MEDIA_MOTION_GUARD_STEP, MEDIA_MOTION_OPEN_STEP, MEDIA_MOTION_RENDER_STEP, MEDIA_OPEN_SAVE_STEP, mediaDeferredOpenStep, mediaDiscardStep, mediaExportStep, mediaFenceStep, mediaMotionDiscardStep, mediaMotionGuardStep, mediaMotionOpenStep, mediaMotionRenderStep, mediaOpenSaveStep } from "./media-step";
import { PREVIEW_CARD_STEP, PREVIEW_DOWNLOAD_STEP, previewCardStep, previewDownloadStep, previewHardwareUnit } from "./preview-device-step";
import { callText, WORKSHOP_STEP, workshopStep } from "./workshop-step";
import { BOT_RECORDS_ENV, BOT_RECORDS_STEP, botRecordsWrong } from "./bot-records-step";
import { SECOND_PROVIDER, SETUP_STEPS, setupUnit } from "./setup-step";
import { CANVAS_APP_STEPS, canvasAppUnit } from "./canvas-app-step";
import { MCP_APPS_ASKER_STEP, MCP_APPS_CALL_STEP, MCP_APPS_VIEW_STEP, mcpAppsAskerStep, mcpAppsCallStep, mcpAppsViewStep } from "./mcp-apps-step";
import { MOSS_ENV, MOSS_STEPS, mossListsArchived, mossShowsOldConversation, mossUnit, seedLongConversation, type MossUnitCtx } from "./moss-step";
import { botMoveUpgradeCheck } from "./bot-move-upgrade-step";
import { ROUTINE_NAME, ROUTINE_SCHEDULE, routineTag, scheduledRunWrong, SCHEDULED_ROUTINE_STEP, type RunSeen } from "./routine-schedule-step";
import { CHAT_NO_SEAM, KEEP_CHAT_STEP, KEEP_ONLY_NOTE, KEEP_OPENSKY_STEP, KEEP_MEMORY_STEP, KEEP_PAIR_STEP, KEEP_ROUTINE_STEP, KEEP_STEPS, KEPT_ROUTINE_NAME, KEPT_ROUTINE_PERIOD_MS, KEPT_ROUTINE_SCHEDULE, MEMORY_NOTE_FILE, PEER_FILE, PEER_NAME, SELF_NAME, UPGRADE_CHAT_STEP, UPGRADE_OPENSKY_STEP, UPGRADE_MEMORY_STEP, UPGRADE_PAIR_STEP, UPGRADE_ROUTINE_STEP, keptPairGate, keptRoutineTag, keptRoutineWrong, linkSeamProblem, openSkyListed, memoryNote, pairingCards, type ListedRoutine } from "./upgrade-kept-step";
import { TAB_FLASH_STEP, launchSamples, tabFlashStep, TAB_FLASH_SLEEP_MS } from "./tab-flash-step";
import { HTTP_MCP_MARK, httpMcpFixture } from "./http-mcp-fixture";
import { API_AREAS_STEP, apiProbePairs, apiProbeWrong } from "./api-areas-step";
import { FEED_STEP, feedCardWrong, feedProbePairs, feedProbeWrong } from "./feed-step";
import { turnsClause } from "./turns-step";
import { streamsClause } from "./streams-step";
import { ASKS_ALL_PAGE, asksAllWrong, ONCE_MOSS_OWN, writeAsksAll, AGENTS_ONLY_REAL, AGENTS_ONLY_SHORT, BOT_COMMAND, BOT_PARTS_BOT, BOT_PARTS_CHECKBOX, BOT_PARTS_LINES, BOT_SIDEBAR_REFUSAL, botPartsWrong, CLAUDE_SKILL, oldSidebarTaken, OWN_BOT_ITEMS, OWN_BOT_MARK, ownBotWrong, writeOldSidebarTheme, writeRefusals, HELPER_REFUSAL, MANIFEST_FIELDS_STEP, NODE_REFUSAL, offerWrong, writeBotOnSidebar, writeBotParts, writeClaudePlugin, writeElsewhere, writeFields, writeReach, writeRefused } from "./manifest-fields-step";
import { pluginOnce } from "./plugin-once";
import { APP_ACCESS_STEP, appAccessStep } from "./app-access-step";
import { SMALL_WINDOW_STEP, smallWindowStep } from "./small-window-step";
import { STOP_CLICK_STEP, stopClickStep } from "./stop-click-step";
import { BROWSER_STEP, DEVICE_STEP, OPENsky_BROWSER_STEP, browserDeviceStep, browserStep, floatingPictureStep, openskyBrowserStep, type PanelLink, startBrowserFixture, type BrowserFixture } from "./browser-step";
import { parseOnlyUi, UI_FIRST_ROW, uiRowNumbers } from "./steps";
import { bundleCode, downloadVerdict, FEED_DOWNLOAD_STEP, FEED_FIND_STEP, FEED_INSTALL_STEP, FEED_NOT_PROVEN, FEED_STEPS, foundVerdict, installVerdict, serveFeed, updateFailure } from "./feed-update-step";
import { shipItRefusal } from "../try/ship-it";
import { CHILD_STEP, NOTIFY_STEP, childStep, notifyStep } from "./child-notify-step";
import { BOT_HOLD_STEP, botHoldStep } from "./bot-hold-step";
import { NOTIFICATION_CLICK_STEP, notificationClickStep } from "./notification-click-step";
import { LISTEN_STEP, listenStep } from "./listen-step";
import { WEB_STEP, webStep } from "./web-step";
import { DRAG_STEP, dragStep } from "./drag-step";
import { REVIEW_STEP, reviewStep } from "./review-step";
import { SURFACE_COPY_STEP, surfaceCopyStep } from "./surface-copy-step";
import { MOCHI_MAKER_STEP, mochiMakerStep } from "./mochi-maker-step";
import { MOCHI_FOLDER_STEP, mochiFolderStep } from "./mochi-folder-step";
import { OUTSIDE_SERVERS_STEP, outsideServersStep } from "./outside-servers-step";
import { OUTSIDE_SPAWNS_STEP, outsideSpawnsStep } from "./outside-spawns-step";
import { CODE_VOICE_STEP, codeVoiceStep } from "./code-voice-step";
import { SESSION_FILES_STEP, sessionFilesStep } from "./session-files-step";
import { AGENT_TERMINAL_STEP, agentTerminalStep } from "./agent-terminal-step";
import { CARD_WHILE_HELD_STEP, cardWhileHeldStep } from "./card-while-held-step";
import { RUN_LINE_STEP, runLineStep } from "./run-line-step";
import { QUESTION_KEPT_STEP, questionKeptStep } from "./question-kept-step";
import { CHAT_STEP, chatStep } from "./chat-step";
import { CODE_SETTINGS_STEP, codeSettingsStep } from "./code-settings-step";
import { TEXT_SIZE_STEP, textSizeStep } from "./text-size-step";
import { CARD_ANSWERS_STEP, cardAnswersStep } from "./card-answers-step";
import { CONTEXT_CARD_STEP, contextCardStep } from "./context-card-step";
import { TALK_STEP, talkStep } from "./talk-step";
import { SESSION_LEVEL_STEP, sessionLevelStep, UNIT_QUESTION_FILE } from "./session-level-step";
import { CONVERSATION_COPY_STEP, conversationCopyStep } from "./conversation-copy-step";
import { STAGE_COPY_STEP, stageCopyStep } from "./stage-copy-step";
import { AGENT_STEP, COLD_START_STEP, COPY_UPGRADE_STEPS, FULL_STEPS, IDLE_STEP, OUTSIDE_STEP, REOPEN_STEPS, SHELL_STEP, STAGE_STEP, UPGRADE_STEPS, finishTable, stepNumber, type Row, type Status } from "./steps";
import { DISTRUST, OLD_HALF_STATE_STEPS, answerKeyFileFor, keepStateProblem, oldHalfRow, readState, settingsWithFake, socketPathProblem, statePaths, treeDigest, writeState, type KeptState } from "./state";
import { FAKE_ARTICLE_TEXT, FAKE_HIT_PATH, FAKE_PRIVATE_ADDRESS, FAKE_PRIVATE_SITE, FAKE_PUBLIC_SITE, FAKE_SEARCH_HIT, serveOutsideWorld, type OutsideWorld } from "./fake-exa";
import { FAKE_LINKED_PATH, FAKE_LINKS_PATH } from "./fake-exa";
import { KeyHandover, sessionLockPid } from "./key-handover";
import { computersPart, computersRows } from "./computers-parts";
import { MOVE_SESSION_STEP, moveSessionStep, type MoveSessionDeps } from "./move-session-step";
import { PAGE_THERE_STEP, pageThereStep } from "./page-there-step";
import { PROJECT_SESSIONS_STEP, projectSessionsStep } from "./project-sessions-step";
import { KEYS_ARRIVE_STEP, KEYS_REVOKE_STEP, KEYS_SIGN_IN_STEP, keysArriveStep, keysRevokeStep, keysSignInStep, type AuthEntryView, type KeysDeps } from "./keys-sync-step";
import { ENV_SHELL_BASH_STEP, ENV_SHELL_NO_BASH_STEP, ENV_SHELL_PS_REFUSED_STEP, ENV_SHELL_PS_STEP, envShellBashStep, envShellNoBashStep, envShellPsRefusedStep, envShellPsStep, type EnvShellDeps } from "./env-shell-step";
import { hostLiveMountLines, hostLiveMounts, LIVE_FOLDERS_NOT_SET_UP, liveFoldersExpected, MOUNT_CD_STEP, MOUNT_GIT_ROUTED_STEP, PACKAGED_COMPUTERS_STEPS, packagedComputers, MOUNT_END_STEP, MOUNT_FILES_STEP, MOUNT_LIFE_STEP, MOUNT_NONE_STEP, MOUNT_PORTS_STEP, MOUNT_RESTART_STEP, MOUNT_SLOW_STEP, MOUNT_TOOLS_STEP, MOUNT_BIG_STEP, MOUNT_DROP_STEP, MOUNT_OFF_STEP, MOUNT_WRITE_FG_STEP, MOUNT_WRITE_BG_STEP, MOUNT_WRITE_PROG_STEP, MOUNT_WRITE_TOOLS_STEP, MOUNT_WRITE_TRACKED_STEP, startDiskWatch } from "./mount-step";
import { BETA_MEMORY_DUMMY, BETA_NOTE, BETA_SECRETS_DUMMY, COMPUTERS_BASH_STEP, COMPUTERS_BOTH_RESTART_STEP, COMPUTERS_CARD_NO_STEP, COMPUTERS_FOLDER_FORGET_STEP, COMPUTERS_FOLDER_HELD_STEP, COMPUTERS_FOLDER_LINK_STEP, COMPUTERS_FOLDER_STEP, COMPUTERS_CARD_STEP, COMPUTERS_LOST_STEP, COMPUTERS_REINSTALL_STEP, COMPUTERS_ROTATE_STEP, COMPUTERS_MOVE_STEP, COMPUTERS_OFFLINE_STEP, COMPUTERS_PAIR_STEP, COMPUTERS_READ_STEP, COMPUTERS_REFUSED_STEP, COMPUTERS_ROUTE_STEP, COMPUTERS_WRITE_STEP, offlineWrong, refusedWrong, type Seen } from "./computers-step";
import { CODE_ADAPTER_STEP, codeAdapterWrong, GEMINI_MODEL, GEMINI_REPLY, GOOGLE_PLUGIN, OAUTH_MODEL, OAUTH_PLUGIN, OAUTH_REPLY, OAUTH_SIGN_IN_STEP, OPENAI_REPLY, OPENAI_WIRE_PROVIDERS, openAiWireWrong, THIRD_PARTY_KEY, THIRD_PARTY_MODEL, THIRD_PARTY_MODEL_STEP, THIRD_PARTY_PLUGIN, THIRD_PARTY_REPLY } from "./code-adapter-step";
import { placeModelsFixture, startFakeModels, type FakeModels } from "./fake-models";
import { placeOAuthFixture, startFakeOAuth, type FakeOAuth } from "./fake-oauth";
import { startFakeGemini, type FakeGemini } from "./fake-gemini";
import { startFakeOpenAi, type FakeOpenAi } from "./fake-openai";
import { holdMachine } from "./exclusive";
import { listProcesses, nameLeftovers, reap, rootForms, runProcesses, type ReapResult } from "./reaper";
import { ownTurnEvents } from "./turn-end";
import { firstTurn } from "./own-jobs";
import { oldLayoutMarkers } from "../../packages/core/src/migration/migrate-c";
import { AgentTranscript } from "../../packages/core/src/agents/transcript";
import { UPDATE_ROW_STEP, updateRowStep } from "./update-row-step";
import { APP_NEWER, APP_OLDER, ENGINE_NEWER, ENGINE_OLDER, RELEASE_AHEAD_STEP, RELEASE_BEHIND_STEP, RELEASE_INSTALL_STEP, WORDS as RELEASE_WORDS } from "./release-step";
import { chainOwnRuns, expandUnitIds, homePlan, mergeShards, planShards, serialUnits, slowest, unitOf, units as allUnits, windowIndexes, windowStepsToRun, type TimedRow, type UnitId } from "./shards";
import { loadavg } from "node:os";
import { FAKE_INDEX_URL, publishIndexVersion, publishNpm } from "./plugin-world";
import { CAPABILITIES } from "../../packages/plugin-sdk/src/catalogs/capabilities";
import { OUTSIDE_FOLDER, OUTSIDE_TOOL, outsideWrong, writeOutside, type ProbeAnswer } from "./outside-step";
import { TIME_SCALE, scaled } from "./time-scale";
import { islandAnswerAccepted, pressTurnedDownAsEarly, readFallback, waitSealedReady } from "./sealed-press";

/** The checkout this harness is in. */
const HARNESS_REPO = resolve(import.meta.dir, "..", "..");
/** The checkout whose product runs: this one, or the older one the upgrade pair's old half names (`--tree`). Every program, app and
 *  bundled plugin the run starts or builds is REPO's. What a module here imports is this harness's own. */
const REPO = process.argv.includes("--tree") ? resolve(process.argv[process.argv.indexOf("--tree") + 1] ?? "") : HARNESS_REPO;
const DESKTOP = join(REPO, "apps", "desktop");
/** MOSS, the bots app (the `moss` unit, moss-step.ts). */
const MOSS_APP = join(REPO, "apps", "moss");

// ── arguments ────────────────────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
// One acceptance or try run on this machine at a time (scripts/heavy --exclusive): queued behind another, then run.
await holdMachine(HARNESS_REPO, import.meta.path, argv);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const appBundle = flag("--app");
/** The packaged MOSS of the same build (`--moss-app`, lane PK). */
const mossBundle = flag("--moss-app");
const keepLogs = flag("--keep-logs");
const verbose = argv.includes("--verbose");
// --cold-start N: only the cold-start step, N times (the app opens first, the daemon after). --cold-home <dir>: starts it on a copy
// of a home an earlier build made (an upgrade).
const coldStartRuns = Number(flag("--cold-start") ?? 0);
const coldOnly = coldStartRuns > 0;
const coldHome = flag("--cold-home");
const keepState = flag("--keep-state");
// A --keep-state run is the upgrade pair's OLD half: an earlier build, driven by this harness only to leave state behind
// (a key, a conversation, an approved plugin and its "Always" rule, a setting). It asserts nothing of the new build's
// look or features: those checks are skipped, or a FAIL there is recorded as not asserted on the old build (every step
// but OLD_HALF_STATE_STEPS, the ones whose state the upgrade reads: oldHalfRow).
const oldHalf = keepState !== undefined;
const upgradeFrom = flag("--upgrade-from");
const upgrade = upgradeFrom !== undefined;
// --feed <folder> --feed-key <base64> --feed-new-app <MOSS Code.app>, with --upgrade-from (scripts/try/run.sh's feed step): `--app`
// is the OLD test twin, which first updates itself to the new one from the try's own feed through the real updater (the feed
// rows, feed-update-step.ts), and the upgrade rows then run on the bundle it installed.
const feedDir = flag("--feed");
const feedKey = flag("--feed-key");
const feedNewApp = flag("--feed-new-app");
const feeding = feedDir !== undefined || feedKey !== undefined || feedNewApp !== undefined;
if (feeding && (feedDir === undefined || feedKey === undefined || feedNewApp === undefined || upgradeFrom === undefined || appBundle === undefined)) {
  console.error("acceptance: --feed, --feed-key and --feed-new-app go together, with --upgrade-from and --app (the old twin)");
  process.exit(2);
}
const skipWebTurns = argv.includes("--skip-web-turns");
// --no-press: the cards are answered over RPC only (an older build whose app can't draw a card offscreen for the press,
// as the upgrade's first half runs).
const pressing = !argv.includes("--no-press");
// --only-stage: the stage row alone (its narrow-window readings), with only the setup it needs.
const stageOnly = argv.includes("--only-stage");
// --only-workshop: the workshop row alone, with only the setup it needs (a few minutes a run).
const workshopOnly = argv.includes("--only-workshop");
// --only-tab-flash: only the tab-flash row (her tab sampled at every frame as the window starts and as the user comes back
// to it from other pages): the daemon, the dummy key, then the app and the row.
const tabFlashOnly = argv.includes("--only-tab-flash");
// --shards N: the rows in N shards at once, each in a home, daemon and app of its own, then the rows that measure alone
// (shards.ts). 1, the default, is one run in order as before.
const shards = Number(flag("--shards") ?? 1);
if (!Number.isInteger(shards) || shards < 1 || shards > 8) { console.error("acceptance: --shards takes a number of shards, 1 to 8"); process.exit(2); }
// --units <ids>: one shard's own run (run.ts --shards starts each): only these units' rows (shards.ts), in its own home.
// `main` stands for the chain and the window's three units (shards.ts): `--units main` runs them all in one home, in order.
const unitsAsked = flag("--units")?.split(",").filter((u) => u !== "") as UnitId[] | undefined;
const shardUnits = unitsAsked === undefined ? undefined : expandUnitIds(unitsAsked);
{
  const known = [...allUnits().map((u) => u.id as string), "main"];
  const bad = (unitsAsked ?? []).filter((u) => !known.includes(u));
  if (unitsAsked !== undefined && (unitsAsked.length === 0 || bad.length > 0)) { console.error(`acceptance: --units takes unit ids (${known.join(", ")})${bad.length > 0 ? `, not ${bad.join(", ")}` : ""}`); process.exit(2); }
}
/** Whether this run runs a unit's rows: every unit, unless it is a shard. */
// The tab-flash row alone (--only-tab-flash; it is no unit now, its row runs elsewhere, elsewhere.ts): its app's frames out of sight sleep after
// TAB_FLASH_SLEEP_MS (the test/acceptance build's seam), so its "a minute away" waits just past that, not a minute. A
// run that holds other rows in the same app keeps the layer's own minute (a row there may count on a frame staying awake).
const tabFlashAlone = tabFlashOnly;
const runs = (u: UnitId | undefined): boolean => shardUnits === undefined || (u !== undefined && shardUnits.includes(u));
/** A run of the `moss` unit alone: MOSS Code's window isn't built (its rows drive MOSS's own window only). */
const mossOnly = shardUnits !== undefined && shardUnits.length > 0 && shardUnits.every((u) => u === "moss");
// --no-build: the desktop app is the one apps/desktop/out already holds (the sharded run built it once for its shards).
const noBuild = argv.includes("--no-build");
// --rows-out <file>: the run's rows, with their seconds, as JSON (the sharded run merges its shards' files).
const rowsOut = flag("--rows-out");
// --only-ui [n,n]: the window steps given (default 12, the Plugins page), with only the setup they need.
const onlyUi = argv.includes("--only-ui") ? (() => { try { return parseOnlyUi(argv[argv.indexOf("--only-ui") + 1]); } catch (e) { console.error(`acceptance: ${(e as Error).message}`); process.exit(2); } })() : undefined;
if (onlyUi !== undefined && (tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-ui runs window steps alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
// --only-code-adapter: only the code-adapter row (Alpha on Gemini, served by the bundled Google plugin's adapter through
// the plugin host to the run's Gemini fake): the daemon, the Google key through the plugin's sign-in, the turn.
const codeAdapterOnly = argv.includes("--only-code-adapter");
// --only-third-party-model: only the third-party model row (the acceptance-models fixture installed from its folder, its
// key through its sign-in, Alpha's turn answered by its own adapter through the plugin host).
const thirdPartyOnly = argv.includes("--only-third-party-model");
// --only-oauth-sign-in: only the oauth-pkce row (the acceptance-oauth fixture signed in through the core's PKCE flow
// against the run's OAuth server, the redirect delivered to the core's callback by the run, then a turn on its token).
const oauthOnly = argv.includes("--only-oauth-sign-in");
// --only-browser: only the Browser-tool row (the bot drives its own tab on a local fixture site): the daemon, the dummy key, then the app and the row.
const browserOnly = argv.includes("--only-browser");
// --only-scheduled-routine: only the scheduled routine row (Alpha's Routine tool makes one that runs every 15 s, its
// schedule fires it, routine.runs lists the finished run): the daemon, the dummy key, the clause.
const routineOnly = argv.includes("--only-scheduled-routine");
// --only-bot-records: only the bots-as-engine-data row (lane BT): a daemon with records as the bots' source, the dummy
// key, the clause over the app's methods; no app.
const botRecordsOnly = argv.includes("--only-bot-records");
// --only-install: the main chain's first rows alone (first start, the key, a turn, the folder install, the Review row),
// then the run ends: the install and its Review proved apart from everything after them.
const installOnly = argv.includes("--only-install");
// --only-manifest: the main chain's first rows, then the manifest fields row and the CLI row alone (they read step 4's
// plugin), then the run ends.
const manifestOnly = argv.includes("--only-manifest");
/** The rows that run alone with no app (their clauses go over the app's methods): no app is there to be told of a
 *  card, so their cards are answered over RPC only, without `appGotCard`'s look at the app's log. */
// (`let`: a shard's `models` unit runs the same rows on its daemon before any app of the shard is up, appless too.)
let appless = codeAdapterOnly || thirdPartyOnly || oauthOnly || routineOnly || botRecordsOnly;
// --only-kids | --only-listen | --only-web | --only-drag | --only-review | --only-surface-copy: the row(s) of the plugin-app unit (shards.ts) alone: the
// daemon, the dummy key, Alpha on it, then the app over it and just those rows (the child-plugin and notifier rows together
// for --only-kids; a web page part drawn sealed; Alpha's own handle dragging the window; the Review on an OK card).
const kidsOnly = argv.includes("--only-kids");
const listenOnly = argv.includes("--only-listen");
const webOnly = argv.includes("--only-web");
const dragOnly = argv.includes("--only-drag");
const reviewOnly = argv.includes("--only-review");
const surfaceCopyOnly = argv.includes("--only-surface-copy");
const conversationCopyOnly = argv.includes("--only-conversation-copy");
const stageCopyOnly = argv.includes("--only-stage-copy");
/** The rows a `--only-kids|listen|web|drag|review` run drives (none when none of those flags is given). */
const appRowsOnly: readonly string[] | undefined = (() => {
  const picked = [kidsOnly && [CHILD_STEP, NOTIFY_STEP], listenOnly && [LISTEN_STEP], webOnly && [WEB_STEP], dragOnly && [DRAG_STEP], reviewOnly && [REVIEW_STEP], surfaceCopyOnly && [SURFACE_COPY_STEP], conversationCopyOnly && [CONVERSATION_COPY_STEP], stageCopyOnly && [STAGE_COPY_STEP]].filter((x): x is string[] => x !== false);
  return picked.length === 0 ? undefined : picked.flat();
})();
if (appRowsOnly !== undefined && ([kidsOnly, listenOnly, webOnly, dragOnly, reviewOnly, surfaceCopyOnly, conversationCopyOnly, stageCopyOnly].filter(Boolean).length > 1 || onlyUi !== undefined || browserOnly || routineOnly || oauthOnly || codeAdapterOnly || thirdPartyOnly || tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined || shards > 1 || shardUnits !== undefined)) { console.error("acceptance: --only-kids, --only-listen, --only-web, --only-drag and --only-review each run their row(s) alone; they take no other --only-*, --cold-start, --cold-home, --keep-state, --upgrade-from, --shards or --units"); process.exit(2); }
// --craft-pictures <dir>: the Craft editors' picture job (see the header); --craft-editors: which (a comma list of craft-pictures-lib.ts keys, default all).
const craftOut = flag("--craft-pictures");
const craftEditors = flag("--craft-editors");
if (argv.includes("--craft-pictures") && (craftOut === undefined || craftOut.startsWith("--"))) { console.error("acceptance: --craft-pictures takes a folder"); process.exit(2); }
if (craftOut !== undefined && (appRowsOnly !== undefined || onlyUi !== undefined || browserOnly || routineOnly || oauthOnly || codeAdapterOnly || thirdPartyOnly || tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined || shards > 1 || shardUnits !== undefined)) { console.error("acceptance: --craft-pictures runs alone; it takes no --only-*, --cold-start, --cold-home, --keep-state, --upgrade-from, --shards or --units"); process.exit(2); }
const stageHistory = Number(flag("--stage-history") ?? 0);
if (!Number.isInteger(stageHistory) || stageHistory < 0 || stageHistory > 200) { console.error("acceptance: --stage-history takes a number of turns, 0 to 200"); process.exit(2); }
if (stageHistory > 0 && !stageOnly) { console.error("acceptance: --stage-history goes with --only-stage"); process.exit(2); }
for (const f of ["--keep-state", "--upgrade-from"]) {
  if (argv.includes(f) && (flag(f) === undefined || flag(f)!.startsWith("--"))) { console.error(`acceptance: ${f} takes a dir`); process.exit(2); }
}
if (argv.includes("--tree")) {
  const problem = flag("--tree") === undefined || flag("--tree")!.startsWith("--") ? "--tree takes a checkout"
    : keepState === undefined || appBundle !== undefined ? "--tree goes with --keep-state, from source (the upgrade pair's old half)"
    : !existsSync(join(REPO, "scripts", "acceptance", "daemon.ts")) ? `--tree: ${REPO} has no scripts/acceptance/daemon.ts` : undefined;
  if (problem !== undefined) { console.error(`acceptance: ${problem}`); process.exit(2); }
}
if (keepState !== undefined && upgrade) { console.error("acceptance: --keep-state and --upgrade-from are two runs, not one (scripts/acceptance/upgrade.ts runs the pair)"); process.exit(2); }
if (upgrade && (coldOnly || coldHome !== undefined)) { console.error("acceptance: --upgrade-from runs its own cold start; it takes no --cold-start or --cold-home"); process.exit(2); }
if (routineOnly && (browserOnly || oauthOnly || thirdPartyOnly || codeAdapterOnly || tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-scheduled-routine runs the scheduled routine row alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (oauthOnly && (thirdPartyOnly || codeAdapterOnly || tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-oauth-sign-in runs the oauth-pkce row alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (thirdPartyOnly && (codeAdapterOnly || tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-third-party-model runs the third-party model row alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (codeAdapterOnly && (tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-code-adapter runs the code-adapter row alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (browserOnly && (oauthOnly || thirdPartyOnly || codeAdapterOnly || tabFlashOnly || workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-browser runs the Browser row alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (tabFlashOnly && (workshopOnly || stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-tab-flash runs the tab-flash row alone; it takes no other --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (workshopOnly && (stageOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-workshop runs the workshop row alone; it takes no --only-stage, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (stageOnly && (coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --only-stage runs the stage row alone; it takes no --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if ((shards > 1 || shardUnits !== undefined) && (workshopOnly || stageOnly || tabFlashOnly || onlyUi !== undefined || codeAdapterOnly || thirdPartyOnly || oauthOnly || browserOnly || routineOnly || coldOnly || upgrade || keepState !== undefined || coldHome !== undefined)) { console.error("acceptance: --shards and --units run the full table; they take no --only-*, --cold-start, --cold-home, --keep-state or --upgrade-from"); process.exit(2); }
if (shards > 1 && shardUnits !== undefined) { console.error("acceptance: --units is a shard's own run; it takes no --shards"); process.exit(2); }
if (keepState !== undefined && (coldOnly || coldHome !== undefined)) { console.error("acceptance: --keep-state keeps a full run's state; it takes no --cold-start or --cold-home"); process.exit(2); }
if (process.platform !== "darwin" && process.platform !== "linux" && process.platform !== "win32") {
  console.error(`acceptance: this run is macOS, Linux and Windows only (not ${process.platform})`);
  process.exit(2);
}
if (appBundle !== undefined && !existsSync(join(appBundle, "Contents", "Info.plist"))) {
  console.error(`acceptance: ${appBundle} isn't an app bundle`);
  process.exit(2);
}
const target = appBundle === undefined ? "source" : "packaged";
// The packaged pair is one release (R4): MOSS is the bots app, of the release MOSS Code is.
if (mossBundle !== undefined) {
  const plistOf = (b: string) => { try { return readFileSync(join(b, "Contents", "Info.plist"), "utf8"); } catch { return undefined; } };
  const str = (xml: string | undefined, key: string) => (xml === undefined ? undefined : new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(xml)?.[1]);
  const m = plistOf(mossBundle), c = appBundle === undefined ? undefined : plistOf(appBundle);
  const problem = appBundle === undefined ? "--moss-app goes with --app (a packaged run of the same build)"
    : m === undefined ? `${mossBundle} isn't an app bundle`
    // MOSS's own id, its dev form, or the test twin's own (scripts/test-build.ts TEST_TWIN_IDENTIFIERS.moss).
    : !/^com\.waifucave\.moss(\.dev|-test-twin\.moss)?$/.test(str(m, "CFBundleIdentifier") ?? "") ? `${mossBundle} isn't MOSS (its identifier is ${str(m, "CFBundleIdentifier") ?? "none"})`
    // With --feed, `--app` is the old twin until it updates itself: MOSS is of the release the update installs (--feed-new-app).
    : str(m, "CFBundleShortVersionString") !== str(feeding ? plistOf(feedNewApp!) : c, "CFBundleShortVersionString") ? `MOSS is ${str(m, "CFBundleShortVersionString") ?? "?"} and MOSS Code ${str(c, "CFBundleShortVersionString") ?? "?"}: one release ships both apps, so a packaged run takes a pair of one build`
    : undefined;
  if (problem !== undefined) { console.error(`acceptance: ${problem}`); process.exit(2); }
}
const bundleId = appBundle === undefined ? undefined : /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(join(appBundle, "Contents", "Info.plist"), "utf8"))?.[1];
const profile: "dev" | "dist" = target === "source" || (bundleId ?? "").endsWith(".dev") ? "dev" : "dist";
/** The state an earlier --keep-state run left (an upgrade). */
let kept: KeptState | undefined;
const stateDir = keepState ?? upgradeFrom;
{
  const problem = keepState !== undefined ? keepStateProblem(keepState) : undefined;
  if (problem !== undefined) { console.error(`acceptance: ${problem}`); process.exit(2); }
  if (upgradeFrom !== undefined) {
    try { kept = readState(upgradeFrom); } catch (err) { console.error(`acceptance: --upgrade-from: ${err instanceof Error ? err.message : String(err)}`); process.exit(2); }
    if (kept!.target !== target) { console.error(`acceptance: --upgrade-from: the state was made by a ${kept!.target} run, and this one is ${target}`); process.exit(2); }
  }
  const tooLong = stateDir === undefined ? undefined : socketPathProblem(statePaths(stateDir).home);
  if (tooLong !== undefined) { console.error(`acceptance: ${tooLong}`); process.exit(2); }
}

// ── the result table ─────────────────────────────────────────────────────────────────────────────────────────────
/** The most of one core the supervisor or the daemon may use while idle (`idleStep`). */
const IDLE_CPU_MAX = 2;
/** An upgrade over the state the old install's own run left (the build before the rename): the one-time copy's run. */
const copyUpgrade = upgradeFrom !== undefined && statePaths(upgradeFrom).oldHome !== undefined;
const STEPS: readonly string[] = upgrade ? (copyUpgrade ? COPY_UPGRADE_STEPS : feeding ? [...UPGRADE_STEPS, ...FEED_STEPS] : UPGRADE_STEPS) : FULL_STEPS;
const TOTAL = STEPS.length;
/** A step's number by the start of its name (the steps after the reopen ones move as steps are added). */
const stepNo = (prefix: string): number => {
  const i = STEPS.findIndex((s) => s.startsWith(prefix));
  if (i < 0) throw new Error(`no step named "${prefix}…"`);
  return i + 1;
};
const rows: TimedRow[] = [];
const say = (line: string): void => { if (verbose) console.error(`acceptance: ${line}`); };
/** When the run's previous result came: a row's seconds are the time since it (or since the run's start). */
let lastRecordAt = Date.now();
const record = (n: number, status: Status, detailIn: string): void => {
  const now = Date.now();
  // A step that fails right after the one before it failed says so: its failure is read as a consequence (the unit's app or card was left as that step left it), not a second fault.
  const detail = status === "FAIL" && rows.at(-1)?.n === n - 1 && rows.at(-1)?.status === "FAIL" ? `(follows step ${n - 1}'s failure, so likely only a consequence of it) ${detailIn}` : detailIn;
  const row: TimedRow = { n, name: STEPS[n - 1]!, status, detail: detail.replace(/\s+/g, " ").trim().slice(0, 600), seconds: Math.round((now - lastRecordAt) / 100) / 10 };
  rows.push(row);
  // The row also goes to the journal in the kept logs (exit-line.ts ROWS_JOURNAL), one JSON line, written before the next step starts: a run ended from outside leaves its rows there.
  if (keepLogs !== undefined) { try { appendFileSync(join(keepLogs, ROWS_JOURNAL), `${JSON.stringify(row)}\n`); } catch { /* best effort */ } }
  lastRecordAt = now;
  stepDone(n, STEPS[n - 1]!);
  say(`step ${n}: ${status}: ${detail}`);
};
class StepFail extends Error {}
/** A step the run can't drive on this target (it says what it would need). */
class StepBlocked extends StepFail {}
const fail = (detail: string): never => { throw new StepFail(detail); };
const block = (detail: string): never => { throw new StepBlocked(detail); };
const statusOf = (err: unknown): Status => (err instanceof StepBlocked ? "BLOCKED" : "FAIL");
const why = (err: unknown): string => (err instanceof StepFail ? err.message : err instanceof RpcError ? `${err.message}${whereOf(err)}` : err instanceof Error ? err.message : String(err));
/** The daemon's "not served yet" and similar errors name no file; these point at where each is answered. */
function whereOf(err: RpcError): string {
  if (/is not served yet/.test(err.message)) return " [packages/core/src/ipc/moss.ts: no handler registered for the method]";
  return "";
}

// ── the temp world ───────────────────────────────────────────────────────────────────────────────────────────────
// Linux's fence lets an agent a bot started write only temp (/tmp), and drops any write root that holds the agent's folder
// (agents/manager.ts botChildPolicy): a user home under /tmp is held by it, so the agent could write nowhere and never started. A
// real user's home is not under /tmp, so the run's world is under the runner's own temp folder there (`RUNNER_TEMP`), not /tmp.
// A Windows pool account cannot traverse the runner user's own Temp. The
// packaged computers job supplies the system volume root, so their fresh, randomly
// named home and WinFsp junctions live on NTFS alongside the installed app.
// Keep the checkout, compiler outputs and archived results on the work drive.
const runnerTemp = (process.platform === "linux" || process.platform === "win32") ? process.env.RUNNER_TEMP : undefined;
const pairTemp = process.platform === "win32" && shardUnits?.includes("computers") ? process.env.MOSS_ACCEPT_PAIR_TEMP : undefined;
const root = mkdtempSync(join(pairTemp || runnerTemp || tmpdir(), "clv-acc-"));
// A --keep-state or --upgrade-from run keeps the home, the user home and the keychain file in its state dir; the rest
// (logs, TMPDIR, the stub, a packaged core's copy) stays in the temp folder and goes.
// Where the run's temp folder is goes into the kept logs at once (exit-line.ts RUN_ROOT_FILE): a run ended from outside never reaches the copy of its logs, and its owner reads them from there.
if (keepLogs !== undefined) { try { mkdirSync(keepLogs, { recursive: true }); writeFileSync(join(keepLogs, RUN_ROOT_FILE), `${root}\n`); } catch { /* best effort */ } }
const kept_ = stateDir === undefined ? undefined : statePaths(stateDir);
// The MOSS home is `.moss` in the user home, as on the owner's Mac (the product's own default): a sibling folder hid
// what the folder rules do with a home inside the user's (lane G's Browser screenshot into the bot's scratch).
// The folder is called as a person's account is (person.ts).
const person = personName();
const userHome = kept_?.user ?? join(root, person);
const home = kept_?.home ?? join(userHome, ".moss");
const logs = join(root, "logs");
/** The run's temp folder; on Windows it is among the person's own folders, as theirs is. */
const runTmp = process.platform === "win32" && kept_ === undefined ? join(userHome, "AppData", "Local", "Temp") : join(root, "tmp");
/** The run's fake plugin index and npm registry: what it publishes (fake-exa.ts pluginWorldResponse). */
const pluginWorld = join(root, "plugin-world");
// The copy's upgrade starts on a keychain file and service of its own: the old run's keys stay with the old install
// (MOSS never reads its Keychain service), so this build must not see them.
const keychain = (copyUpgrade ? undefined : kept_?.keychain) ?? join(root, "kc", "acceptance.keychain-db");
const answerKeyFile = answerKeyFileFor(keychain);
const stubBin = join(root, "bin", "moss-core-stub");
for (const d of [home, userHome, logs, dirname(keychain), dirname(stubBin)]) mkdirSync(d, { recursive: true, mode: 0o700 });
// Editor builds that are not released yet (placed-editors.ts), in the picture-craft job alone.
const service = (copyUpgrade ? undefined : kept?.service) ?? `com.waifucave.moss.core.test.acceptance-${randomBytes(4).toString("hex")}`;
const dummyKey = kept?.key ?? `sk-ant-acceptance-dummy-${randomBytes(12).toString("hex")}`;
// An upgrade writes a file of its own: the old run's is already there.
// A sensitive place (a dot-folder in the home): a bot's write there still asks at "ask for risky actions" (§9.1).
const writePath = join(userHome, ".acceptance", upgrade ? `written-upgrade-${randomBytes(3).toString("hex")}.txt` : "written.txt");
// An ordinary one (the user's Downloads): a bot's write there runs with no card (§9.1, the owner's ruling).
const ordinaryWritePath = join(userHome, "Downloads", `acceptance-ordinary-${randomBytes(3).toString("hex")}.txt`);
// A secret place's file (a fake cloud credential in the temp user's home): a bot's Read of it is refused with no card at
// every level (SECRET_READ_PLACES); an ordinary file beside the user's work reads.
const secretReadPath = join(userHome, ".aws", "credentials");
const secretReadValue = `acceptance-secret-${randomBytes(6).toString("hex")}`;
const ordinaryReadPath = join(userHome, "Documents", "acceptance-notes.txt");
const ordinaryReadValue = `acceptance-notes-${randomBytes(6).toString("hex")}`;
// An address the user's message never gave (the bot made it up): it asks.
const composedFetchUrl = `https://${FAKE_PUBLIC_SITE}/article?composed=acceptance`;
/** The address a page the bot reads names (`FAKE_LINKS_PATH`'s text): never one the conversation saw. */
const linkedFetchUrl = `https://${FAKE_PUBLIC_SITE}${FAKE_LINKED_PATH}`;
/** The run's search hit's page: the search step's hit, never in a user's message. */
const hitFetchUrl = `https://${FAKE_PUBLIC_SITE}${FAKE_HIT_PATH}`;
/** Where stage 2's shell writes outside its own folders: an ordinary folder of the run's user. */
const shellOutsidePath = join(userHome, "Documents", `acceptance-shell-${randomBytes(3).toString("hex")}.txt`);
const writeContent = `acceptance-write-${randomBytes(4).toString("hex")}\n`;

// A daemon binary the app finds instead of a real one (`MOSS_DAEMON_BIN`, honoured by a dev or unpackaged app): any
// login-item or start the app tries fails here, so it never registers anything with launchd.
writeFileSync(stubBin, "#!/bin/sh\necho 'acceptance: the app tried to start a daemon through the OS' >&2\nexit 1\n", { mode: 0o700 });
// The reopen steps' stand-in for the OS's launcher (source target): the app's `autostart status|enable|start` as the
// daemon binary answers them, where `start` only asks the run (a line in launch-requests) and the run starts the core
// when, and only when, no daemon of its is running: as launchd starts the job only once the old process has gone.
const launchRequests = join(root, "launch-requests");
const standInBin = join(root, "bin", process.platform === "win32" ? "moss-core-launch-stand-in.exe" : "moss-core-launch-stand-in");
if (process.platform === "win32") {
  // Windows starts no script: the stand-in is a compiled program (the app runs it with execFile, which will not start a .cmd).
  const source = join(root, "bin", "stand-in.ts");
  writeFileSync(source, `import { appendFileSync } from "node:fs";
const [a, b] = process.argv.slice(2);
if (a === "autostart" && b === "status") console.log(JSON.stringify({ registered: true, running: false }));
else if (a === "autostart" && b === "enable") console.log("autostart: registered (stand-in)");
else if (a === "autostart" && b === "start") { appendFileSync(${JSON.stringify(launchRequests)}, Math.floor(Date.now() / 1000) + "\\n"); console.log("autostart: start asked (stand-in: the acceptance run starts the core)"); }
else { console.error("acceptance: the stand-in launcher doesn't do " + a + " " + b); process.exit(1); }
`);
  const built = spawnSync(process.execPath, ["build", "--no-macros", "--compile", source, "--outfile", standInBin], { encoding: "utf8" });
  if (built.status !== 0) console.error(`acceptance: the stand-in launcher did not compile (the reopen rows will fail): ${built.stderr}`);
} else writeFileSync(standInBin, `#!/bin/sh
case "$1 $2" in
  "autostart status") echo '{"registered":true,"running":false}' ;;
  "autostart enable") echo "autostart: registered (stand-in)" ;;
  "autostart start") date +%s >> ${JSON.stringify(launchRequests)}; echo "autostart: start asked (stand-in: the acceptance run starts the core)" ;;
  *) echo "acceptance: the stand-in launcher doesn't do $1 $2" >&2; exit 1 ;;
esac
`, { mode: 0o700 });

const children: { name: string; proc: ChildProcess }[] = [];
// An engine that answers nothing (a Linux chain row: every request unanswered for about 100 s at load 3.6, a hello on a new
// connection too, while "app.ping silences: 0" held, the engine sending those pings itself): each of the first timeouts, at most
// one look in 15 s and six in a run, reads what the run's live engines were doing over the next second (proc-state.ts): "state R,
// 0.97 s CPU in 1.0 s" is synchronous work in the engine, "state S, ... waits in do_wait" a synchronous child or call. Not on Windows.
let stateLooks = 0;
let lastStateLook = 0;
/** Engines started under the supervisor (supervise.ts): the pid the run holds is the supervisor's, so its children are read too. */
const supervisedPids = new Set<number>();
watchTimeouts((what) => {
  if (process.platform === "win32" || stateLooks >= 6 || Date.now() - lastStateLook < 15_000) return;
  const engines = children.filter((c) => /^daemon/.test(c.name) && alive(c.proc) && c.proc.pid !== undefined);
  if (engines.length === 0) return;
  stateLooks++;
  lastStateLook = Date.now();
  const n = stateLooks;
  for (const e of engines) {
    const pid = e.proc.pid!;
    void (async () => {
      const pids = supervisedPids.has(pid) ? [pid, ...(await processTable()).filter((x) => x.ppid === pid).map((x) => x.pid).slice(0, 2)] : [pid];
      for (const p of pids) {
        void procState(p).then((line) => {
          if (line !== undefined) say(`${what}: the engine ${e.name}${p === pid ? "" : `'s child`} (pid ${p}) over the next second: ${line} (look ${n} of at most 6)`);
        });
      }
    })();
  }
});
// A daemon that ended (the run ended it, or it ended itself), on a CI runner where the engine says when its loop ran late
// (MOSS_ACCEPT_DIAGNOSE): its own [loop] lines (loop-watch.ts) into the run's progress, so they are read without the kept logs.
// At most 40 per daemon and 400 in a run.
let loopLinesShown = 0;
/** The bytes and files under `dir` (links not followed; 0 when it isn't there). */
function treeBytes(dir: string): { bytes: number; files: number } {
  const out = { bytes: 0, files: 0 };
  const walk = (d: string): void => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st: ReturnType<typeof lstatSync>;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else { out.files++; out.bytes += st.size; }
    }
  };
  walk(dir);
  return out;
}
function printLoopLines(name: string, log: string, mossHome?: string): void {
  let text: string;
  try { text = readFileSync(log, "utf8"); } catch { return; }
  // The start's staging evidence (registry/bundled-stage.ts `stageEvidence`) and what the home holds after it: the before/after
  // measure of where the bundled plugins' bytes go (lane CE6). Printed beside the [loop] lines, outside their cap.
  // The start's evidence, and what a server's cold open spent: its staged folder's first-use check, and its launch to ready.
  const evidence = (x: string) => x.includes("[plugins] stage evidence: ") || x.includes("[plugins] before the update's swap") || /\[plugins\] [^ ]+: server [^ ]+(: its folder checked in | started .* ms after its launch)/.test(x);
  for (const l of text.split(/\r?\n/).filter(evidence)) say(`${name}: ${l.slice(0, 300)}`);
  if (mossHome !== undefined) say(`${name}: home bytes: ${["", "bin/plugins", "run/bundled-plugins", "run/dev-bundled"].map((rel) => { const t = treeBytes(join(mossHome, ...rel.split("/").filter(Boolean))); return `${rel || "all"} ${(t.bytes / 1024 / 1024).toFixed(1)} MB in ${t.files} files`; }).join("; ")}`);
  const lines = text.split(/\r?\n/).filter((l) => l.includes("[loop] "));
  if (lines.length === 0) { say(`${name} ended: its [loop] lines: none`); return; }
  const room = Math.max(0, Math.min(40, 400 - loopLinesShown));
  const shown = room === 0 ? [] : lines.slice(-room);
  loopLinesShown += shown.length;
  const which = shown.length === lines.length ? "" : shown.length === 0 ? ", none shown: the run's 400 are used" : `, the last ${shown.length}`;
  say(`${name} ended: its [loop] lines (${lines.length}${which})${shown.map((l) => `\n  ${l.slice(0, 300)}`).join("")}`);
}
let fake: FakeProvider | undefined;
/** The user's own Google endpoint (`providers.google.baseUrl`): the code-adapter clause's provider. */
let gemini: FakeGemini | undefined;
/** The third-party model plugin's provider, on this computer (the third-party clause). */
let models: FakeModels | undefined;
/** The oauth-pkce plugin's OAuth server and provider, on this computer (the oauth-pkce clause). */
let oauthServer: FakeOAuth | undefined;
/** The OpenAI-wire providers' fakes (the code-adapter clause), by provider id, and each one's dummy key. */
const openAiWires = new Map<string, { fake: FakeOpenAi; key: string }>();
/** The Google key the clause signs the bundled Google plugin in with (a dummy; the fake checks it). */
const googleKey = `AIza-acceptance-dummy-${randomBytes(12).toString("hex")}`;
const clients: MossClient[] = [];
let keychainsBefore = "";
/** What a --keep-state run leaves in state.json besides the keychain service and the key. */
const keptFacts: Pick<KeptState, "session" | "pluginId" | "needsYou" | "needsYouMissing" | "always" | "alwaysMissing" | "memory" | "routine" | "peer" | "chat" | "opensky" | "memoryMissing" | "routineMissing" | "peerMissing" | "chatMissing" | "openskyMissing"> = {};
/** What the old half didn't assert in a step that passed (the card's look and size). */
const oldNotAsserted = new Set<string>();
let keychainMade = false;

function listKeychains(): string {
  // macOS's `security`; Linux has no keychain file (the engine's store under test is the private Secret Service of
  // scripts/with-private-secret-service.sh, packages/core/src/auth/test-isolation.ts).
  if (process.platform !== "darwin") return "";
  const r = spawnSync("security", ["list-keychains", "-d", "user"], { encoding: "utf8" });
  return (r.stdout ?? "").trim();
}

/** The environment a child needs on Windows: the system folders (never the runner's own user folders: those are the run's user home). */
function windowsEnv(): Record<string, string> {
  const keep = ["SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "ComSpec", "PATHEXT", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "COMPUTERNAME", "USERNAME"];
  const out: Record<string, string> = {};
  for (const k of keep) if (process.env[k] !== undefined) out[k] = process.env[k]!;
  return { ...out, USERPROFILE: userHome, HOMEDRIVE: userHome.slice(0, 2), HOMEPATH: userHome.slice(2), APPDATA: join(userHome, "AppData", "Roaming"), LOCALAPPDATA: join(userHome, "AppData", "Local"), TEMP: runTmp, TMP: runTmp };
}

/** For an app whose own window a row presses in and pictures: on CI's Linux, which alone sets this (ci.yml), it really shows that window on the virtual display when it
 *  finds Xvfb there (xvfb-visible.ts). Named app by app, never for the whole run: the rows that hold a headless run to showing no window keep one that shows none. */
function shownWindow(): Record<string, string> {
  return process.env.MOSS_TEST_VISIBLE_ON_XVFB === "1" && process.env.CI !== undefined ? { MOSS_TEST_VISIBLE_ON_XVFB: "1", CI: process.env.CI } : {};
}

/** For an app in whose window a row answers a card: that window is drawn, so its page can read whether its button shows. On CI's Linux it shows on the virtual
 *  display; elsewhere it is there and seen by nobody (`MOSS_TEST_INVISIBLE`). A window that is never drawn gives no reading, and every press is "late". */
function drawnWindow(): Record<string, string> {
  return process.platform === "linux" ? shownWindow() : { MOSS_TEST_INVISIBLE: "1" };
}

function baseEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: userHome,
    TMPDIR: runTmp,
    LANG: "en_US.UTF-8",
    MOSS_HOME: home,
    // CI only (lane CE12): a test build's main process writes its JavaScript stack here when its event loop stops (hang-stack.ts).
    ...(diagnosing() ? { MOSS_TEST_HANG_STACK_FILE: join(logs, "main-hang-stacks.txt") } : {}),
    // The run's time scale reaches its children (the acceptance daemon's app heartbeat limit follows it, daemon.ts); the env is a whitelist, so it is named.
    ...(process.env.MOSS_ACCEPT_TIME_SCALE !== undefined ? { MOSS_ACCEPT_TIME_SCALE: process.env.MOSS_ACCEPT_TIME_SCALE } : {}),
    // The run's fake plugin index and npm registry (fake-exa.ts): read by the source daemon's seam (a packaged test
    // build reaches them by name through MOSS_TEST_OUTSIDE_WORLD instead).
    MOSS_ACCEPTANCE_PLUGIN_WORLD: pluginWorld,
    // The source target is a dev build; a packaged one runs as the profile its bundle id names (a dist-signed try
    // build must pass the dist app's caller check, not the dev app's).
    ...(profile === "dev" ? { MOSS_PROFILE: "dev" } : {}),
    MOSS_KEYCHAIN_SERVICE: service,
    MOSS_TEST_KEYCHAIN: keychain,
    // Windows and Linux: every engine of the run keeps its secrets in its own home's file, as a release does (test-isolation.ts
    // `testHomeKeepsFile`). In the system's store they shared one place no release keeps them in, and Windows' loses a change now and then
    // when two engines write to it (auth/in-turn.ts).
    MOSS_TEST_SECRETS_FILE_IN: [root, ...(stateDir === undefined ? [] : [stateDir])].join(delimiter),
    // Linux: the display the run's apps draw on (xvfb) and the private Secret Service's bus (the env is a whitelist, so named).
    // The bus is the run's own (scripts/with-private-secret-service.sh); the engine takes the OS store only while the two
    // addresses are one (test-isolation.ts `privateBus`), so a developer's own session bus never counts.
    ...(process.platform === "linux" ? Object.fromEntries(["SHELL", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "MOSS_PRIVATE_SECRET_SERVICE", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE"].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]!])) : {}),
    // A thread beside the engine's main one, so a held main thread is told from a machine with no turn to give (loop-witness.ts).
    MOSS_LOOP_WITNESS: "1",
    // A CI runner: the daemon says when its own loop ran late (daemon.ts), beside the stall watch on each app (stall-watch.ts).
    ...(diagnosing() ? { MOSS_ACCEPT_DIAGNOSE: "1" } : {}),
    // A built MOSS Screen for an engine from source (screen-joined.yml's `stop` job alone names one).
    ...(process.env.MOSS_ACCEPTANCE_SCREEN_APP ? { MOSS_ACCEPTANCE_SCREEN_APP: process.env.MOSS_ACCEPTANCE_SCREEN_APP } : {}),
    // Windows: the system's own variables the children cannot start without, and the user's folders inside the run's user home
    // (the env is a whitelist, so each is named): the engine finds the user's home by USERPROFILE, not HOME.
    ...(process.platform === "win32" ? windowsEnv() : {}),
    // The test app's answer key, kept beside the keychain file (a test-marked or unpackaged headless app only): every
    // app of the run, and an upgrade's, registers the same key.
    MOSS_TEST_ANSWER_KEY: answerKeyFile,
    // The copy's upgrade: the old install's home, beside this one in the run's user home, named through the override a
    // source or test-marked build takes (packages/core/src/migration/old-home/locate.ts).
    ...(copyUpgrade ? { MOSS_OLD_HOME: kept_!.oldHome! } : {}),
    ...(tabFlashAlone ? { MOSS_TEST_SLEEP_AFTER_MS: String(TAB_FLASH_SLEEP_MS) } : {}),
  };
}
mkdirSync(runTmp, { recursive: true, mode: 0o700 });

let watchWindowsThread: ReturnType<typeof windowsThreadWatch> | undefined;

/** By an app's log: the file that says whether its window is in front (`MOSS_TEST_MAIN_FRONT_FILE`), for the apps that have one. */
const frontFiles = new Map<string, string>();
/** A card about what the person started (a plugin's OK, a removal) is only in a window of the app: a headless app's is hidden, so it is brought to the front for
 *  the press, as a person does, and goes back after. */
async function inFrontFor(card: Card, appLog: string): Promise<() => void> {
  const file = frontFiles.get(appLog);
  if (file === undefined || !personsCard(card)) return () => {};
  const was = (existsSync(file) ? readFileSync(file, "utf8").trim() : "") || "back";
  if (was === "front") return () => {};
  writeFileSync(file, "front");
  await until(`the window having ${card.id}`, scaled(10_000), () => (/^(strip|conversation)$/.test([...readLog(appLog).matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].at(-1)?.[1] ?? "") ? true : undefined), 100).catch(() => undefined);
  return () => writeFileSync(file, was);
}
function startChild(name: string, cmd: string, args: string[], env: Record<string, string>, cwd = REPO): { proc: ChildProcess; log: string } {
  const log = join(logs, `${name}.log`);
  // Every headless app can be told its window is in front (the file isn't there until something asks for it).
  if (env.MOSS_TEST_MAIN_FRONT_FILE === undefined && args.includes("--moss-headless")) env = { ...env, MOSS_TEST_MAIN_FRONT_FILE: join(root, `${name}-in-front`) };
  if (env.MOSS_TEST_MAIN_FRONT_FILE !== undefined) frontFiles.set(log, env.MOSS_TEST_MAIN_FRONT_FILE);
  const fd = openSync(log, "a");
  const proc = spawn(cmd, args, { cwd, env, detached: true, windowsHide: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  children.push({ name, proc });
  if (diagnosing() && /^daemon/.test(name)) proc.once("exit", () => printLoopLines(name, log, env.MOSS_HOME));
  if (diagnosing() && process.platform === "win32" && env.MOSS_TEST_MOUNT_TRACE === "1" && proc.pid !== undefined && /^daemon/.test(name)) {
    watchWindowsThread?.(proc.pid, name);
  }
  // On a CI runner: an app (one with a DevTools port) that stops answering for 2 s is looked at while it is stuck (stall-watch.ts).
  const port = /--remote-debugging-port=(\d+)/.exec(args.join(" "))?.[1];
  if (diagnosing() && port !== undefined && proc.pid !== undefined) watchAppStall({ name, pid: proc.pid, port: Number(port), logs, say, alive: () => alive(proc) });
  return { proc, log };
}

function alive(proc: ChildProcess): boolean {
  return proc.exitCode === null && proc.signalCode === null;
}

/** A command's standard output, read without holding this run's loop (a synchronous wait here kept the run from answering the engine's app.ping while a slow Windows process list ran); "" when it cannot start or is not done in `timeoutMs`. */
function capture(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((done) => {
    let out = "";
    let child: ChildProcess;
    try { child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }); } catch { done(""); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done(out); }, timeoutMs);
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (t: string) => { out += t; });
    child.on("error", () => { clearTimeout(timer); done(out); });
    child.on("close", () => { clearTimeout(timer); done(out); });
  });
}

/** One process of the system's table; `started` (ms since the epoch) on Windows only. */
interface TableProcess { pid: number; ppid: number; name: string; started?: number }

/** The processes of this machine as (pid, parent pid, name), read from the system's own process table (no name or pattern
 *  is matched here: the callers walk it from a pid this run started). On Windows each comes with its start: the parent pid
 *  Windows records is never updated when that parent ends, and pids are given out again, so a process older than the one
 *  its parent pid names now isn't that one's child. A machine's table is never empty (this run is in it), so an empty read is
 *  a query that failed or ran past its time (Windows' process query can on a busy runner): it is read again, up to three
 *  times; empty after that, the caller is handed the empty list and says the table couldn't be read. */
async function processTable(): Promise<TableProcess[]> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const out = await processTableOnce();
    if (out.length > 0) return out;
    console.error(`acceptance: the process table read came back empty (attempt ${attempt} of 3)`);
  }
  return [];
}

async function processTableOnce(): Promise<TableProcess[]> {
  const out: TableProcess[] = [];
  if (process.platform === "win32") {
    const ps = "Get-CimInstance Win32_Process | ForEach-Object { $t = 0; if ($_.CreationDate) { $t = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; \"$($_.ProcessId) $($_.ParentProcessId) $t $($_.Name)\" }";
    for (const l of (await capture("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], 60_000)).split(/\r?\n/)) {
      const m = /^(\d+) (\d+) (\d+) (.+)$/.exec(l.trim());
      if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[4]!, ...(Number(m[3]) > 0 ? { started: Number(m[3]) } : {}) });
    }
    return out;
  }
  for (const l of (await capture("ps", ["-A", "-o", "pid=,ppid=,comm="], 30_000)).split("\n")) { const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(l); if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), name: basename(m[3]!.trim()) }); }
  return out;
}

/** The pids of the link sidecar (`binary`'s file name) among the descendants of `root`, an engine this run started, and an
 *  account of every such process on the machine (each one's start and its parent's) for a row that finds other than one.
 *  A process that started before the one its recorded parent pid names now is not walked through (that pid was given out
 *  again after its own parent ended); such a link process is printed, not counted. */
async function linkSidecarsUnder(root: number, binary: string): Promise<{ pids: number[]; account: string; read: boolean }> {
  const table = await processTable();
  if (table.length === 0) return { pids: [], account: "the system's process table came back empty three times (the query failed or ran past its time)", read: false };
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const childOf = (p: TableProcess): boolean => {
    const parent = byPid.get(p.ppid);
    return parent?.started === undefined || p.started === undefined || parent.started <= p.started;
  };
  const below = new Set<number>([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table) if (!below.has(p.pid) && below.has(p.ppid) && childOf(p)) { below.add(p.pid); grew = true; }
  }
  const want = basename(binary).toLowerCase();
  const links = table.filter((p) => p.pid !== root && p.name.toLowerCase() === want);
  const at = (t: number | undefined) => (t === undefined ? "start unknown" : `started ${new Date(t).toISOString()}`);
  const one = (p: TableProcess): string => {
    const parent = byPid.get(p.ppid);
    const whose = parent === undefined ? "gone" : childOf(p) ? `${parent.name}, ${at(parent.started)}` : `now ${parent.name}, ${at(parent.started)}: given out again after this one's parent ended`;
    return `pid ${p.pid} (${at(p.started)}; parent pid ${p.ppid}: ${whose}${below.has(p.pid) ? "; under the engine" : ""})`;
  };
  const engine = byPid.get(root);
  const stale = links.filter((p) => !below.has(p.pid) && below.has(p.ppid));
  if (stale.length > 0) console.error(`acceptance: ${basename(binary)} not counted under the engine pid ${root} (its recorded parent started after it): ${stale.map(one).join(", ")}`);
  const account = `the engine pid ${root}: ${engine === undefined ? "not in the table" : at(engine.started)}; every ${basename(binary)} on this machine: ${links.map(one).join(", ") || "none"}`;
  return { pids: links.filter((p) => below.has(p.pid)).map((p) => p.pid), account, read: true };
}

/** Ends a child: SIGTERM, then SIGKILL after `graceMs`. True when it exited by itself before the kill. */
async function endChild(proc: ChildProcess, graceMs = 10_000): Promise<boolean> {
  if (proc.pid === undefined || !alive(proc)) return true;
  let alone = true;
  const exited = new Promise<void>((r) => proc.once("exit", () => r()));
  // Windows has no process groups and no SIGTERM that a process can answer: the child and what it started are ended as a tree.
  if (process.platform === "win32") { killTree(proc.pid); await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]); return false; }
  try { process.kill(-proc.pid, "SIGTERM"); } catch { /* gone */ }
  const t = setTimeout(() => { alone = false; try { process.kill(-proc.pid!, "SIGKILL"); } catch { /* gone */ } }, graceMs);
  await Promise.race([exited, new Promise((r) => setTimeout(r, graceMs + 2_000))]);
  clearTimeout(t);
  // A crash while it was leaving is said with its own words: the rows go on, and nobody would see it.
  const c = children.find((x) => x.proc === proc);
  if (c !== undefined && proc.signalCode !== null && proc.signalCode !== "SIGTERM" && proc.signalCode !== "SIGKILL") {
    const said = readLog(join(logs, `${c.name}.log`)).trim().split("\n");
    const fatal = said.filter((l) => /FATAL|Check failed/.test(l));
    say(`${c.name} crashed while it was leaving (${proc.signalCode}): ${(fatal.length > 0 ? fatal : said).slice(-5).join(" | ").slice(0, 1_500)}`);
  }
  // Anything the child left in its group.
  try { process.kill(-proc.pid, "SIGKILL"); } catch { /* none */ }
  return alone;
}

// lane HS: the hosts this run's engines started through Launch Services (in none of the run's process groups): each is
// ended by its own pid, the one its engine's lock names, at the host unit's end and at cleanup.
const startedHosts = new Set<number>();
/** lane HV: the host row's wait for a gone engine (`MOSS_TEST_HOST_ENGINE_GONE_MS`, a test or acceptance build's only): step 8
 *  kills the engine and the host must leave by itself after it; above step 5's restart, which the host sits through. */
const HOST_GONE_TEST_MS = 30_000;
/** The run's own copy of the source Electron.app for the host it starts through Launch Services: marked `LSUIElement` (no
 *  Dock icon, ever), ad hoc signed again, under the run's temp folder; unregistered from Launch Services at the end. */
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
function hostAppCopy(app: { exe: string; args: string[] }): { exe: string; args: string[] } {
  const i = app.exe.indexOf(".app/");
  if (i < 0) return app;
  const dst = join(root, "host-app", "MOSS Host Acceptance.app");
  // A later row of the unit uses the copy the first one made (a second `cp -R` onto it would copy into it).
  if (existsSync(dst)) return { exe: join(dst, app.exe.slice(i + 5)), args: app.args };
  mkdirSync(dirname(dst), { recursive: true });
  for (const argv of [["cp", "-cR", app.exe.slice(0, i + 4), dst], ["plutil", "-replace", "LSUIElement", "-bool", "true", join(dst, "Contents", "Info.plist")], ["plutil", "-replace", "CFBundleIdentifier", "-string", "com.waifucave.moss.host.acceptance", join(dst, "Contents", "Info.plist")], ["codesign", "--force", "--sign", "-", dst]]) {
    const r = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`the host's app copy: ${argv[0]} failed: ${(r.stderr ?? "").trim().slice(0, 200)}`);
  }
  return { exe: join(dst, app.exe.slice(i + 5)), args: app.args };
}
/** The engine's source seam for the host (`MOSS_HOST_COMMAND`) as JSON. On Linux and Windows the host must start outside the engine's process tree
 *  (host-step.ts `startHostLauncher`: the harness plays the service manager), so the command hands argv to the launcher's socket. */
let hostLauncher: { sock: string; stop: () => void } | undefined;
function hostCommandOf(argv: string[]): string {
  if (process.platform !== "linux" && process.platform !== "win32") return JSON.stringify(argv);
  hostLauncher ??= startHostLauncher();
  return hostCommandViaLauncher(hostLauncher.sock, argv);
}
/** Where the router has put `card` in `log`, once that place has stood unchanged for a moment: a card
 *  can be placed on the island and moved into the window a beat later as presence settles, and a person
 *  answers it where it stands, not mid-move. */
async function settledCardPlace(log: string, card: Card): Promise<string | undefined> {
  const place = () => [...readLog(log).matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].at(-1)?.[1];
  let last = place();
  let since = Date.now();
  await until(`the ${card.kind} card's place to settle`, scaled(15_000), async () => {
    const p = place();
    if (p !== last) { last = p; since = Date.now(); }
    return p !== undefined && Date.now() - since >= scaled(600) ? true : undefined;
  }, 200).catch(() => undefined);
  return last;
}

/** The reviewer's B1 with a host running and MOSS Code's window focused: a card the router put in the window's conversation
 *  (Alpha's tab showing, a Browser call's tool card) and one in its strip (a plugin's OK card, no session) are each drawn in
 *  one place: by the window, never also by the host (its island or its own card), past the fallback's 2-second timer. The
 *  conversation's card is answered by the run, the strip's pressed in the window; the Browser call's page loads in the host. */
async function oneCardEach(appCdp: Cdp, appLog: string, hostCdp: Cdp, hostLog: string, c: MossClient, session: string, front: (on: boolean) => void, viewportPressFile: string): Promise<string> {
  const cardPrefix = (id: string) => `moss-sealed://card/${encodeURIComponent(id)}/`;
  const drawn = async (cdp: Cdp, id: string) => (await cdp.documents()).filter((d) => d.url.startsWith(cardPrefix(id))).map((d) => d.url.replace(/^moss-sealed:\/\/card\/[^/]+\//, "").split("?")[0]!);
  const placed = (id: string, re: string) => until(`the router placing ${id} ${re}`, 30_000, () => (new RegExp(`router: ${id} placed ${re}`).test(readLog(appLog)) ? true : undefined), 300);
  const onlyWindow = async (id: string, what: string): Promise<string[]> => {
    await sleep(3_000);
    const host = await drawn(hostCdp, id);
    // A card frame in the host that did not answer is not known to be gone: "the host drew nothing" cannot be said over it (it fails, never passes).
    const hostSilent = hostCdp.silent.filter((f) => f.url.startsWith(cardPrefix(id))).length;
    if (host.length > 0 || hostSilent > 0 || new RegExp(`fallback card for ${id}[^\n]*(is shown|drawn offscreen)`).test(readLog(hostLog))) fail(`${what}: the host drew it too (${host.join(", ") || (hostSilent > 0 ? "a card frame of its own that did not answer" : "its own card")})`);
    const win = await drawn(appCdp, id);
    if (win.length === 0) fail(`${what}: MOSS Code's window drew nothing`);
    return win;
  };
  // The strip: the cards fixture's OK card (no session or bot), pressed in the window.
  const fixtureId = "acceptance-cards-a";
  await c.request("plugin.install", { source: { from: "folder", path: join(import.meta.dir, "fixtures", fixtureId) } }, 60_000);
  const ok = await until("the cards fixture's OK card", 60_000, async () => (await cards(c)).find((k) => k.kind === "plugin-ok" && k.pluginId === fixtureId), 300);
  await placed(ok.id, "strip \\(code main\\)");
  const inStrip = await onlyWindow(ok.id, "the strip's card");
  const from = await pressApprove(appCdp, ok, appLog);
  await until(`${fixtureId} running`, 60_000, async () => ((await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: fixtureId }).catch(() => undefined))?.plugin?.state === "running" ? true : undefined), 500);
  // The conversation: the code session's tab shows, and its call to the fixture's tool (which always asks) raises its card.
  const before = new Set((await cards(c)).map((k) => k.id));
  await c.request("session.send", { id: session, message: { text: "ACCEPTANCE-CALL ask_card {}", clientMessageId: `host-b1-${randomBytes(3).toString("hex")}` } }, 30_000);
  const tool = await until("the code session's tool card", 90_000, async () => (await cards(c)).find((k) => !before.has(k.id) && k.kind === "tool" && k.session === session), 300);
  await placed(tool.id, "conversation \\(code main\\)");
  // The host draws none of it (B1). Inside the window, its own card may stand in for the conversation's whose buttons a
  // headless window never reads as visible (the window's own 2-second net, one program's): said, not failed.
  const inConversation = await onlyWindow(tool.id, "the conversation's card");
  // Answered on the island: the window goes back, the router moves the card to the host's island, which takes the press.
  front(false);
  await placed(tool.id, "island from conversation");
  const onIsland = await pressOnIsland(hostCdp, tool, hostLog);
  front(true);
  await c.request("plugin.remove", { id: fixtureId, deleteData: true }, 30_000).then(async () => {
    const rm = await until("the removal card", 30_000, async () => (await cards(c)).find((k) => k.pluginId === fixtureId), 300).catch(() => undefined);
    if (rm !== undefined) await approve(c, rm, { log: appLog });
  }).catch(() => undefined);
  // The window half of the browser: MOSS Code's panel shows the person's own tab the host runs, from its pictures, and
  // only a real press in the panel reaches the page.
  const panel = await panelShowsHostTab(appCdp, appLog, hostCdp, c, viewportPressFile, session, hostLog);
  // A js call on the built-in browser with the window and the host both up: the page loads in the host (its pages stay there).
  const seen = browserFixture!.seen.length;
  // The js tool's own card is pressed where the card stably stands (island or window), with Always allow.
  await turn(c, session, `ACCEPTANCE-CALL js ${JSON.stringify({ code: `const hostPageTab = await (await cua.browsers.get("builtin")).tabs.new(${JSON.stringify(browserFixture!.url)}); nodeRepl.write(await hostPageTab.snapshot());` })}`, 150_000, { press: { cdp: appCdp, log: appLog, always: true, pick: async (card) => { const p = await settledCardPlace(appLog, card); return p === "island" || p === "elsewhere" ? { cdp: hostCdp, log: hostLog, onIsland: true } : p === "conversation" ? { cdp: appCdp, log: appLog, inConversation: true } : { cdp: appCdp, log: appLog }; } } });
  await until("the bot's page loaded with the window and the host up", 60_000, () => (browserFixture!.seen.slice(seen).some((r) => r.path === "/") ? true : undefined), 300);
  if (![...hostCdp.frames.values()].some((f) => f.url.startsWith(browserFixture!.url))) await until("the bot's page in the host", 30_000, () => ([...hostCdp.frames.values()].some((f) => f.url.startsWith(browserFixture!.url)) ? true : undefined), 500);
  if ([...appCdp.frames.values()].some((f) => f.url.startsWith(browserFixture!.url))) fail("the bot's page loaded in MOSS Code's window while the host runs the pages");
  return `a plugin's OK card was placed in the window's strip, drawn there only (${inStrip.join(", ")}) and pressed there (${from}); the code session's tool card with its tab focused was placed in the window's conversation and drawn there only (${inConversation.join(", ")}), then with the window back moved to the host's island and pressed there (${onIsland.slice(0, 120)}); the host drew neither past the fallback's 2 s; ${panel}; with both up, the page a js call opened loaded in the host and not in the window`;
}

/** The window half of the browser (lane HS): the browser panel opened in Alpha's tab gives MOSS Code's view "browser" its
 *  place; the person's own tab, opened by the run into that view, runs in the host. The window draws it from the engine's
 *  `picture.frame`s (its viewport's canvas painted); an input its page makes up (no real press) never reaches the tab; a
 *  real press at the page's button (DevTools input on the viewport's own contents) clicks it in the host's page. */
async function panelShowsHostTab(appCdp: Cdp, appLog: string, hostCdp: Cdp, c: MossClient, viewportPressFile: string, session: string, hostLog?: string): Promise<string> {
  const header = await until("the Browser button in the code session's tab", 30_000, async () => {
    for (const d of (await appCdp.documents()).filter((x) => x.url.startsWith("moss-plugin://"))) {
      const at = await appCdp.centerOf(d.session, "button", "Browser").catch(() => undefined);
      if (at !== undefined) return { session: d.session, at };
    }
    return undefined;
  }, 300);
  await appCdp.click(header.session, header.at.x, header.at.y);
  await until("the browser panel's frame in the window", 30_000, () => (readLog(appLog).includes("browser: view browser has a place in the window") ? true : undefined), 300);
  await sleep(1_500);
  // The panel in the code session's tab lists that session's tabs and keeps its frame only while one is chosen: the tab
  // is the session's.
  const opened = await c.request<{ tab: { id: string } }>("browser.open", { owner: { kind: "session", session }, url: browserFixture!.url, show: { view: "browser", viewport: { width: 800, height: 600 } } }, 60_000);
  const id = opened.tab.id;
  try {
    await until("the window's panel showing the host's tab", 30_000, () => (readLog(appLog).includes(`browser: view browser shows the host's tab ${id}`) ? true : undefined), 300);
    // The browser's contents are closed to DevTools (the window's debug guard): the panel says when it drew a picture, and
    // the run's press reaches it through the test build's seam, the main process's own click into the view's contents.
    const drew = await until("the panel's viewport drawing the host's pictures", 30_000, () => /browser: the panel drew the host's tab \((\d+x\d+)\)/.exec(readLog(appLog))?.[1], 300).catch((err: unknown) => {
      // What the host and the engine said of the tab's pictures, and the window's own lines about its panel, at the cut.
      const pick = (log: string | undefined, re: RegExp) => (log === undefined ? "no log" : readLog(log).split("\n").filter((l) => re.test(l)).slice(-5).map((l) => l.replace(/^\S+\s+/, "").slice(0, 160)).join(" | ") || "none");
      return fail(`${why(err)} [the host's lines: ${pick(hostLog, /a tab's stream|tab's picture|browser: .*(stream|picture)/)}; the engine's lines: ${pick(lastDaemon?.log, /a tab's picture|tab's pictures|\[host\] .*(tab|picture)/)}; the window's lines: ${pick(appLog, /browser: view|panel drew|remote/)}]`);
    });
    const page = await until("the tab's page in the host", 30_000, async () => (await hostCdp.documents()).find((d) => d.url.startsWith(browserFixture!.url)), 300);
    const button = await until("the page's Say hello button", 15_000, async () => hostCdp.centerOf(page.session, "button", "Say hello").catch(() => undefined), 300);
    const clicked = async () => String(await hostCdp.evaluate(page.session, "document.body.innerText").catch(() => "")).includes("hello was clicked");
    // Input with no press the main process saw is refused (the unit's own case: test/remote-view.test.ts); here, no input
    // at all for a while leaves the page as it was.
    await sleep(1_000);
    if (await clicked()) fail("the host's page was clicked before any press in the panel");
    writeFileSync(viewportPressFile, `${Math.round(button.x)},${Math.round(button.y)}`);
    await until("the host's page clicked by the press in the panel", 20_000, async () => ((await clicked()) ? true : undefined), 300);
    return `MOSS Code's panel showed the code session's tab the host runs, drawn from picture.frame (${drew}); a press in the panel's own view (the main process's click into it) went out as browser.view.input and clicked the page's button in the host`;
  } finally {
    await c.request("browser.close", { id }, 30_000).catch(() => undefined);
  }
}

/** The built-in browser tab's live picture from the host's tab (lane AF's `picture-bridge.ts` over `host/tab-frames.ts`): listed for
 *  Alpha's session, and followed with `picture.open`, its frames come as `picture.frame` jpegs of a real size. */
async function browserPictureEndToEnd(c: MossClient, session: string): Promise<string> {
  const pic = await until("the built-in tab's live picture of Alpha's session", 60_000, async () => (await c.request<{ pictures: { id: string; session: string; publisher: string; format?: string }[] }>("picture.list", { kind: "bots", bot: "alpha" }).catch(() => ({ pictures: [] }))).pictures.find((p) => p.session === session), 500);
  const frames: { stream?: string; format?: string; width?: number; height?: number }[] = [];
  c.onNotification((method, params) => { if (method === "picture.frame") frames.push(params as never); });
  const { stream } = await c.request<{ stream: string }>("picture.open", { id: pic.id, maxFps: 5 });
  const f = await until("a frame of the live picture", 30_000, () => frames.find((x) => x.stream === stream && (x.width ?? 0) > 0), 200);
  await c.request("picture.close", { stream }).catch(() => undefined);
  return `listed for Alpha's session (by ${pic.publisher}), followed, and its frames came (${f.format} ${f.width}x${f.height}) from the host's tab`;
}

/** R12's host half in the host row: the hold fixture's overlay surface runs in the host; a second plugin's OK card that waits
 *  hides it (the host's log says so by the surface's ref) and its answer brings it back; the engine logged
 *  the host's surfaces report (`host.surfaces`). */
async function overlayStandsDownForCard(c: MossClient, hostCdp: Cdp, hostLog: string, daemonLog: string): Promise<string> {
  // Two third-party on-screen parts: the hold fixture's (always on top, bottom centre) and the cover's, a panel painted where
  // the island draws its cards with no click region of its own (every click passes through it).
  const parts = ["acceptance-hold", "acceptance-cover"] as const;
  const refs = { "acceptance-hold": "acceptance-hold#hold", "acceptance-cover": "acceptance-cover#cover" } as const;
  for (const id of parts) {
    await c.request("plugin.install", { source: { from: "folder", path: join(import.meta.dir, "fixtures", id) } }, 60_000);
    const ok = await until(`${id}'s OK card`, 60_000, async () => (await cards(c)).find((k) => k.kind === "plugin-ok" && k.pluginId === id), 300);
    await approveInWindow(c, ok, hostLog);
    await until(`${id}'s part in the host`, 60_000, async () => ((await hostCdp.documents()).some((d) => d.url.startsWith(`moss-plugin://${id}/`)) ? true : undefined), 500);
    await until(`${id}'s part back once its OK card is answered`, 30_000, () => (new RegExp(`surface: ${refs[id]} back \\(no card pending here\\)`).test(readLog(hostLog)) ? true : undefined), 300).catch(() => undefined);
  }
  const from = readLog(hostLog).length;
  const other = "acceptance-router";
  await c.request("plugin.install", { source: { from: "folder", path: join(import.meta.dir, "fixtures", other) } }, 60_000);
  const card = await until("a third plugin's OK card", 60_000, async () => (await cards(c)).find((k) => k.kind === "plugin-ok" && k.pluginId === other), 300);
  for (const id of parts) await until(`${id}'s part hidden while the card is pending`, 30_000, () => (readLog(hostLog).slice(from).includes(`surface: ${refs[id]} hidden while a card is pending`) ? true : undefined), 300);
  await approveInWindow(c, card, hostLog);
  for (const id of parts) await until(`${id}'s part back once the card is answered`, 30_000, () => (readLog(hostLog).slice(from).includes(`surface: ${refs[id]} back (no card pending here)`) ? true : undefined), 300);
  await until("the engine hearing where the host's surfaces are", 30_000, () => (/\[host\] surfaces: \d+ on the screen/.test(readLog(daemonLog)) ? true : undefined), 300);
  for (const id of [...parts, other]) await c.request("plugin.remove", { id, deleteData: true }, 30_000).catch(() => undefined);
  return `the hold fixture's overlay and a click-through part painted over the island were each hidden as a third plugin's OK card arrived, and came back once it was answered; the engine heard the host's surfaces`;
}

/** Unregisters from Launch Services whatever the run left registered under its temp folder (scripts/try/run.sh's rule). */
function unregisterRunApps(): number {
  if (process.platform !== "darwin") return 0;
  const dump = spawnSync(LSREGISTER, ["-dump"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout ?? "";
  const paths = [...new Set(dump.split("\n").filter((l) => l.startsWith("path:")).map((l) => l.replace(/^path: */, "").replace(/ \(0x[0-9a-f]+\)$/, "")).filter((p) => p.startsWith(`${root}/`) || p.startsWith(`${realpathOr(root)}/`)))];
  for (const p of paths) spawnSync(LSREGISTER, ["-u", p], { stdio: "ignore" });
  return paths.length;
}
function realpathOr(p: string): string { try { return realpathSync(p); } catch { return p; } }
/** Ends the hosts this run's engines started: the engine first, then each host by its pid (lane HV). An engine that sees its
 *  host end without a word counts a crash and starts another 0.5 s later through Launch Services, in none of the run's groups
 *  and by a pid the run never saw: ended in the other order, that one outlived the run (left at parent 1, redialling a home
 *  that was gone, its island and pages with it). The lock is read once the engine is gone, so it names the last one. */
async function endStartedHosts(): Promise<void> {
  if (lastDaemon !== undefined && alive(lastDaemon.proc)) {
    const was = stoppingDaemon;
    stoppingDaemon = true;
    await endChild(lastDaemon.proc, 20_000);
    stoppingDaemon = was;
  }
  const now = hostLockPid(home);
  if (now !== undefined) startedHosts.add(now);
  for (const pid of startedHosts) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  startedHosts.clear();
}
let cleaned = false;
/** The run itself is stopping the daemon (step 8, cleanup), so its exit isn't a crash. */
let stoppingDaemon = false;
/** What the run's reaper found once the run had ended everything it knows of (reaper.ts): undefined until cleanup ran. */
let reaped: ReapResult | undefined;
async function cleanup(): Promise<ReapResult | undefined> {
  if (cleaned) return reaped;
  cleaned = true;
  stoppingDaemon = true;
  await stallReportsDone();
  for (const c of clients) c.close();
  pressCdp?.close();
  // The app first (so the daemon never sees it go and starts another), then the daemon; the hosts after their engines (a host
  // ended under a live engine is started again by it).
  for (const c of [...children].reverse().sort((a, b) => Number(b.name === "app") - Number(a.name === "app"))) await endChild(c.proc);
  await endStartedHosts();
  // What each engine said about its stop and its socket disks, in the job's own log (a disk left mounted at the end is read from these lines, not from a kept file).
  if (process.platform === "darwin") {
    for (const c of children) {
      if (!c.name.startsWith("daemon") && !c.name.startsWith("beta")) continue;
      const lines = readLog(join(logs, `${c.name}.log`)).split("\n").filter((l) => /socket-disk|\[stop\]/.test(l));
      if (lines.length > 0) console.error(`acceptance: ${c.name} stop/socket-disk lines:\n  ${lines.slice(-40).join("\n  ").slice(0, 6000)}`);
    }
  }
  // Each engine's app.ping silences, with the app's timed-out calls beside the first (ping-silences.ts): on every OS, in the job's log.
  {
    let first = true;
    for (const c of children) {
      if (!c.name.startsWith("daemon") && !c.name.startsWith("beta")) continue;
      for (const line of silenceReport(c.name, readLog(join(logs, `${c.name}.log`)), first ? readLog(join(home, "logs", "app.log")) : undefined)) console.error(line);
      first = false;
    }
  }
  // Whatever of the run's is still there: by the run's own folder (the hosts' app copy and its helpers run from it) and its
  // children's groups. Each is ended; the run fails naming them (below, and at a signal).
  try { reaped = await reap({ roots: [root], groups: children.map((c) => c.proc.pid ?? 0) }); } catch (err) { console.error(`acceptance: the reaper failed: ${why(err)}`); }
  unregisterRunApps();
  fake?.close();
  gemini?.stop();
  for (const w of openAiWires.values()) w.fake.stop();
  models?.stop();
  oauthServer?.stop();
  hookTarget?.stop();
  netSite?.stop(true);
  outsideWorld?.stop();
  browserFixture?.stop();
  if (keepLogs !== undefined) {
    try { mkdirSync(keepLogs, { recursive: true }); cpSync(logs, keepLogs, { recursive: true }); } catch { /* best effort */ }
    // The app's own log (<home>/logs/app.log and its .1) lives in the run's temp home, which is deleted below.
    for (const f of ["app.log", "app.log.1"]) {
      try { cpSync(join(home, "logs", f), join(keepLogs, f)); } catch { /* not written, or best effort */ }
    }
    // The engine's own log, each line with its time (daemon-N.log above are the same lines without): under a name the verdict doesn't read twice.
    for (const [f, as] of [["daemon.log.1", "engine-times.log.1"], ["daemon.log", "engine-times.log"]] as const) {
      try { cpSync(join(home, "logs", f), join(keepLogs, as)); } catch { /* not written, or best effort */ }
    }
    // The plugins' own logs (a stdio server's stderr: why it crashed), from the same temp home.
    try { cpSync(join(home, "logs", "plugins"), join(keepLogs, "plugins"), { recursive: true }); } catch { /* none, or best effort */ }
    // The sessions' records, in the kept logs (keep-tree.ts: file by file, no SQLite file, a cap, what could not be copied said): the
    // sessions folder, and transcripts/, where each session's own event log is (a turn's end reason, its tool results; a bot's under its
    // own folder, the rest under `_`).
    for (const part of ["sessions", "transcripts"]) {
      try {
        const kept = keepTree(join(home, part), join(keepLogs, part));
        for (const note of kept.notes) console.error(`acceptance: ${note}`);
        console.error(`acceptance: kept ${part}/: ${kept.files} file(s), ${(kept.bytes / (1024 * 1024)).toFixed(1)} MiB`);
      } catch (err) { console.error(`acceptance: the ${part} folder was not kept: ${String(err).slice(0, 120)}`); }
    }
    // The paired peer's home (the upgrade pair's second engine, both halves): its transcripts, beside this home's; its daemon's
    // own lines (sync, outbox) are its daemon-peer-N.log above.
    const peerHome = keptFacts.peer?.home ?? kept?.peer?.home ?? (keepState !== undefined ? join(keepState, "peer", ".moss") : undefined);
    if (peerHome !== undefined && existsSync(join(peerHome, "transcripts"))) {
      try {
        const got = keepTree(join(peerHome, "transcripts"), join(keepLogs, "peer-transcripts"));
        console.error(`acceptance: kept the peer's transcripts/: ${got.files} file(s)`);
      } catch (err) { console.error(`acceptance: the peer's transcripts were not kept: ${String(err).slice(0, 120)}`); }
    }
    // Windows runs: the whole of the home's logs, beside the kept ones (not in them: the verdict reads those), to see a turn's own error.
    if (process.platform === "win32") { try { cpSync(join(home, "logs"), join(keepLogs, "..", "home-logs"), { recursive: true }); } catch { /* best effort */ } }
  }
  // A kept keychain file stays for the upgrade run (its state dir's owner deletes it); a run's own goes.
  if (keychainMade && (stateDir === undefined || copyUpgrade)) spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
  if (keepState !== undefined) {
    try {
      writeState(keepState, { v: 1, made: appBundle ?? (spawnSync("git", ["rev-parse", "--short=9", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout ?? "").trim(), target, service, key: dummyKey, ...keptFacts, answerKeyKept: existsSync(answerKeyFile) });
    } catch (err) { console.error(`acceptance: the state file couldn't be written: ${err instanceof Error ? err.message : String(err)}`); }
  }
  // A disk the engine's stop started to detach goes on in its own process group after the engine has ended: the folder is removed once nothing is mounted under it (up to 60 s; the wait is printed, 0 s when nothing was).
  if (process.platform !== "win32") {
    const mountedUnder = (): string[] => { const forms = rootForms(root); return (spawnSync("mount", [], { encoding: "utf8" }).stdout ?? "").split("\n").filter((l) => forms.some((f) => l.includes(` on ${f}/`) || l.includes(` on ${f} (`))); };
    const t0 = Date.now();
    while (mountedUnder().length > 0 && Date.now() - t0 < 60_000) await sleep(500);
    console.error(`acceptance: waited ${((Date.now() - t0) / 1000).toFixed(1)} s for what is mounted under the run's folder to go${mountedUnder().length > 0 ? " (still mounted)" : ""}`);
  }
  // A folder still in use (something mounted under it, or on Windows a file a process holds) is the run's failure, said with what holds it; the table still prints.
  rootLeft = removeRunFolder({
    root, platform: process.platform, rm: rmSync, processesUnder: windowsProcessesUnder,
    mountedUnder: (r) => (spawnSync("mount", [], { encoding: "utf8" }).stdout ?? "").split("\n").filter((l) => l.includes(r)),
  });
  return reaped;
}
/** Why the run's folder was left behind at its end, or undefined. */
let rootLeft: string | undefined;
/** The reaper's verdict: a process the run started outlived what the run ended (named), or survived even SIGKILL. */
function leftoverProblem(r: ReapResult | undefined): string | undefined {
  if (r === undefined || r.leftovers.length === 0) return undefined;
  return `${r.leftovers.length} process(es) the run started outlived it (ended now): ${nameLeftovers(r.leftovers)}${r.survivors.length > 0 ? `; still alive after SIGKILL: ${nameLeftovers(r.survivors)}` : ""}`;
}
const onSignal = (sig: string) => { noteWritten(); writeSyncAll(2, `acceptance: ${sig}: cleaning up\n`); void cleanup().then((r) => { const p = leftoverProblem(r); if (p !== undefined) console.error(`acceptance: FAIL: ${p}`); process.exit(130); }); };
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));
process.on("SIGHUP", () => onSignal("SIGHUP"));
// An unhandled rejection, an uncaught exception or an exit that wrote nothing says what it was and in which step (exit-line.ts).
installExitLine({ cleanup: () => cleanup() });
// The run's own loop watched from inside: a tick more than 5 s late writes one line, with the step and the seconds held (exit-line.ts).
watchLoop();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined> | T | undefined, everyMs = 300, why?: () => string): Promise<T> {
  const long = scaled(timeoutMs);
  const deadline = Date.now() + long;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > deadline) fail(`${what}: not within ${Math.round(long / 1000)} s${why === undefined ? "" : `: ${why()}`}`);
    await sleep(everyMs);
  }
}
/** What the engine said about its host last (the door's refusal, a start that never said ready, a crash): the reason a host-ready wait ran out. */
const hostWhy = (log: string): string => {
  const lines = readLog(log).split("\n").filter((l) => /^\[host\] /.test(l) && /refused|did not say|crashed|could not|failed/.test(l));
  return lines.length === 0 ? "the engine's log has no [host] line saying why" : `the engine's last [host] line about it: ${lines.at(-1)!.slice(0, 300)}`;
};
const readLog = (path: string): string => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
/** The first line of a log matching `re`, cut short (the logs carry no key: the daemon never logs one). */
const firstLine = (path: string, re: RegExp): string | undefined => readLog(path).split("\n").find((l) => re.test(l))?.slice(0, 400);

// ── setup ────────────────────────────────────────────────────────────────────────────────────────────────────────
function makeKeychain(): void {
  keychainsBefore = listKeychains();
  if (process.platform !== "darwin") return;
  // An upgrade opens the file the earlier run made; it is never made again here (the copy's upgrade makes its own).
  if (upgrade && !copyUpgrade) {
    if (!existsSync(keychain)) throw new Error(`${keychain} isn't there: the earlier run's keychain file is gone`);
    return;
  }
  // The tests' fixed password (packages/core/src/auth/login-keychain.ts): it guards nothing, the file is the run's own.
  const made = spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, keychain], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`security create-keychain failed: ${(made.stderr ?? "").trim().slice(0, 200)}`);
  keychainMade = true;
  // No auto-lock for the run; the file is never added to the search list.
  spawnSync("security", ["set-keychain-settings", keychain], { stdio: "ignore" });
  if (listKeychains() !== keychainsBefore) throw new Error("the keychain search list changed when the throwaway keychain was made");
}

/** The settings the run starts from: Anthropic's endpoint is the fake (the user's own `providers.<id>.baseUrl`). */
function writeSettings(fakeUrl: string): void {
  const file = join(home, "settings.json");
  // An earlier build's settings (an upgrade, a cold home) are kept: only the endpoints move to this run's fakes.
  writeFileSync(file, settingsWithFake(existsSync(file) ? readFileSync(file, "utf8") : undefined, fakeUrl, {
    ...(gemini === undefined ? {} : { google: gemini.url }),
    // The setup unit's second provider, on the Anthropic wire: the fake too (no key for it exists until that row adds one).
    [SECOND_PROVIDER]: fakeUrl,
    ...Object.fromEntries(OPENAI_WIRE_PROVIDERS.filter((p) => openAiWires.has(p.provider)).map((p) => [p.provider, `${openAiWires.get(p.provider)!.fake.url}${p.basePath}`])),
  }), { mode: 0o600 });
}

/** From source, the dev bundled plugins are built into the home first: a daemon on a test keychain service doesn't
 *  build them itself (packages/core/src/daemon.ts, `stageBundled`). */
async function buildBundledPlugins(): Promise<void> {
  const r = spawnSync(process.execPath, ["-e", `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
    const { readdirSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sources = ${JSON.stringify(join(REPO, "plugins"))};
    const ids = readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
    // MOSS Editor's server is what the release stages (plugins/vscode/moss.build.json): a source run stages it here, pinned and checked, as a release would.
    const { parseBuildFile, stagePluginArtifacts } = await import(${JSON.stringify(join(REPO, "scripts/release/plugin-staging.ts"))});
    const { hostShipTarget } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/ship.ts"))});
    const stagedFolders = {};
    // The folders another plugin's build file pins for every system, or for this one, that CI already filled in the checkout (scripts/ci/stage-source-builds.ts:
    // the editors' web builds and their command-line programs) are staged as they are, so the build copies them, and MOSS uses the placed ones in place, as a release would.
    const { readFileSync } = await import("node:fs");
    for (const id of ids) {
      if (!existsSync(join(sources, id, "moss.build.json"))) continue;
      if (id !== "vscode") {
        const pins = parseBuildFile(readFileSync(join(sources, id, "moss.build.json"), "utf8"), id);
        const filled = ["all", hostShipTarget()].flatMap((t) => [...(pins.fetch[t] ?? []), ...(pins.ci[t] ?? [])]).map((d) => d.into).filter((f) => existsSync(join(sources, id, ...f.split("/"))));
        // The plugin's own programs for this system (the PDF panel's reader on a Mac), which the same CI step built.
        const built = [...new Set((pins.program[hostShipTarget()] ?? []).map((p) => p.out.split("/").slice(0, -1).join("/")))]
          .filter((f) => existsSync(join(sources, id, ...f.split("/"))));
        // A helper app a bundled plugin brings inside itself (OpenSky's, in the versions before it became a part of MOSS Screen), once built.
        const inside = existsSync(join(sources, id, "plugins")) ? readdirSync(join(sources, id, "plugins")).map((k) => "plugins/" + k) : [];
        const apps = inside.filter((k) => existsSync(join(sources, id, k, "moss.json"))).flatMap((k) => {
          const app = JSON.parse(readFileSync(join(sources, id, k, "moss.json"), "utf8")).helper?.bin?.[process.platform + "-" + process.arch];
          return typeof app === "string" && existsSync(join(sources, id, k, app)) ? [k + "/" + app] : [];
        });
        const made = [...filled.map((folder) => ({ folder, kind: "fetch" })), ...[...built, ...apps].map((folder) => ({ folder, kind: "build" }))];
        if (made.length > 0) stagedFolders[id] = made;
        continue;
      }
      if (!${JSON.stringify(shardUnits === undefined || shardUnits.includes("editor"))}) continue;
      stagedFolders[id] = (await stagePluginArtifacts(join(sources, id), hostShipTarget(), { log: (l) => console.log(l) })).staged;
    }
    const built = await buildDevBundledPlugins({ sources, ids, mossHome: ${JSON.stringify(home)}, staged: stagedFolders });
    console.log("built " + built.built.join(","));
  `], { cwd: REPO, env: { ...baseEnv(), ...USAGE_INERT_ENV }, encoding: "utf8", timeout: 600_000 });
  writeFileSync(join(logs, "bundled-build.log"), `${r.stdout ?? ""}${r.stderr ?? ""}`);
  if (r.status !== 0) throw new Error(`building the dev bundled plugins failed (logs/bundled-build.log): ${(r.stderr ?? "").trim().split("\n").filter((l) => /error|refus|isn't|symlink|staged/i.test(l) && !/^\s*(at |\d+ \|)/.test(l)).slice(0, 4).join(" | ").slice(0, 700)}`);
}

/** A runner has no GPU: on Linux Chromium draws in software (as apps/desktop/test/ui-smoke.test.ts does), or its GPU process fails to
 *  start, the screenshots of a hidden window get no answer and a WebGL page (the 3D renderer) never draws. */
const SOFTWARE_GL = process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [];
/** The desktop app built from this checkout, and its Electron binary. Always rebuilt: an apps/desktop/out left from an
 *  earlier build would test stale code (a run after a source change once "passed" on the old app). */
function sourceApp(): { exe: string; args: string[] } {
  if (!noBuild) {
    console.error(`acceptance: building apps/desktop from this checkout (always, for the source target)${existsSync(join(DESKTOP, "out", "main", "index.js")) ? "; the earlier build in apps/desktop/out is replaced" : ""}`);
    // (scripts/heavy is a bash script that queues heavy jobs on one Mac; Windows has no such script to run, and a runner has the machine to itself.)
    const heavy = process.platform === "win32" ? "" : join(REPO, "scripts", "heavy");
    // The source acceptance's own build (--acceptance: what only this run uses is compiled in); an older tree's build
    // script (the upgrade's first half) doesn't take the flag, and guards those paths at run time instead.
    const own = readFileSync(join(DESKTOP, "scripts", "build.ts"), "utf8").includes('"--acceptance"') ? ["--acceptance"] : [];
    const r = spawnSync(existsSync(heavy) ? heavy : process.execPath, existsSync(heavy) ? [process.execPath, "run", "build", ...own] : ["run", "build", ...own], { cwd: DESKTOP, encoding: "utf8", timeout: 900_000 });
    writeFileSync(join(logs, "desktop-build.log"), `${r.stdout ?? ""}${r.stderr ?? ""}`);
    if (r.status !== 0) throw new Error("building apps/desktop failed (logs/desktop-build.log)");
  }
  const req = createRequire(join(DESKTOP, "package.json"));
  const pkgDir = dirname(req.resolve("electron/package.json"));
  if (!existsSync(join(pkgDir, "path.txt"))) {
    // bun's install doesn't run electron's postinstall, which fetches the binary (or takes it from electron's cache).
    say("fetching the Electron binary (electron/install.js)");
    installElectron(pkgDir, say);
  }
  const exe = join(pkgDir, "dist", readFileSync(join(pkgDir, "path.txt"), "utf8").trim());
  return { exe, args: [DESKTOP, "--mute-audio", ...SOFTWARE_GL] };
}

function packagedApp(bundle: string): { exe: string; args: string[] } {
  const plist = readFileSync(join(bundle, "Contents", "Info.plist"), "utf8");
  const name = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  if (name === undefined) throw new Error("the bundle's Info.plist names no executable");
  // `--mute-audio` on the command line as well as the app's own switch: an earlier build (an upgrade's old half) has no
  // switch of its own, and no run may make a sound.
  return { exe: join(bundle, "Contents", "MacOS", name), args: ["--mute-audio"] };
}

/** The packaged core, copied out with the bundled plugins beside it as the bundle lays them out
 *  (`<…>/Resources/daemon/moss-core`, `<…>/Resources/plugins`; packages/core/src/bundled-plugins-dir.ts). Run from
 *  inside the bundle, a core with no app connected within 2 s starts the bundle through `open -n -g -a`
 *  (packages/core/src/platform/pair/launch.ts), a second, windowed app on this screen; from the copy it finds no
 *  bundle and runs alone, and the headless app connects to it. The binary is the bundle's, byte for byte. */
function packagedCore(): string {
  const res = join(root, "pkg", "Resources");
  if (!existsSync(join(res, "daemon"))) {
    mkdirSync(res, { recursive: true, mode: 0o700 });
    cpSync(join(appBundle!, "Contents", "Resources", "daemon"), join(res, "daemon"), { recursive: true, verbatimSymlinks: true });
    const plugins = join(appBundle!, "Contents", "Resources", "plugins");
    if (existsSync(plugins)) cpSync(plugins, join(res, "plugins"), { recursive: true, verbatimSymlinks: true });
  }
  return join(res, "daemon", "moss-core");
}

/** The ruling for a packaged run: only a test-marked core, which takes the test variables and refuses to start without
 *  them. A release core is never started: it would want the account's real home and write to the login keychain. */
function checkTestBuild(): string {
  const core = join(appBundle!, "Contents", "Resources", "daemon", "moss-core");
  if (!existsSync(core)) return `${core} isn't there`;
  const r = spawnSync(core, ["--version"], { env: baseEnv(), encoding: "utf8", timeout: 30_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n")[0]?.slice(0, 200) ?? "";
  return /test build/i.test(out) ? "" : `its core's --version doesn't say "test build" (${out || `exit ${r.status}`}): the packaged run takes only a test-marked try build, never a release`;
}

/** The packaged driver speaks as the CLI (`cli` role): the caller check takes an `app` hello only from the signed app,
 *  and the run doesn't override it. Its harness token comes from run/harness.token, which only a test-marked core
 *  writes (0600, beside app.token). The run NEVER reads the run's keychain file with `bun` in packaged mode: the signed
 *  test core made that item, its access list trusts only that core, and another program's read would put a keychain
 *  prompt on the screen (the first packaged run's incident). */
function harnessToken(): string {
  const file = join(home, "run", HARNESS_TOKEN_FILE);
  // Written just after app.token at the core's start: a moment's grace, then a clear failure.
  for (let i = 0; i < 50 && !existsSync(file); i++) Bun.sleepSync(100);
  if (!existsSync(file)) throw new Error(`${file} isn't there: the packaged run needs a test-marked core that writes the harness token to run/ (int/try-6's test build); it never reads the keychain file instead`);
  const token = readFileSync(file, "utf8").trim();
  if (token === "") throw new Error(`${file} is empty`);
  return token;
}

// ── the daemon ───────────────────────────────────────────────────────────────────────────────────────────────────
let daemonRun = 0;
let lastDaemon: { proc: ChildProcess; log: string } | undefined;
/** The log of the daemon started last (`startDaemonProc`). */
let lastDaemonLog: string | undefined;
/** Waits for the model plugins to be up on the daemon started last (its `[model-plugins] up` line): until then its
 *  sessions open on the SDK's compiled catalog, where a provider only a plugin brings isn't, and a bundled code
 *  provider runs on the compiled adapter, not its plugin's. */
async function modelPluginsUp(): Promise<string> {
  return until("the model plugins up (the daemon's `[model-plugins] up` line)", 120_000, () => {
    const log = lastDaemonLog === undefined ? "" : readLog(lastDaemonLog);
    return /\[model-plugins\] up: [^\n]*/.exec(log)?.[0];
  }, 300);
}

/** The engine's own words when a file beside it is missing (daemon.ts's process holder line, device-links.ts's link line): the release row's INSTALL has none of them in its log. */
const MISSING_BESIDE = [/is missing beside this moss-core/, /no link sidecar \(moss-link\) beside the daemon/] as const;

/** `binary`: the engine to start instead of the bundle copy `packagedCore()` makes: the one an app's install placed in the home (the release row's INSTALL). Packaged target only. */
async function startDaemonProc(extraEnv: Record<string, string> = {}, supervised = false, binary?: string): Promise<{ proc: ChildProcess; log: string }> {
  daemonRun++;
  // Usage-inert, both targets (the compiled core honours the same variables): no daemon of the run reads or runs the
  // user's own Codex, Claude Code, Antigravity or OpenCode, nor the plan beat.
  const env = { ...baseEnv(), ...USAGE_INERT_ENV, ...extraEnv, MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: userHome };
  let started: { proc: ChildProcess; log: string };
  if (target === "source" && binary === undefined) {
    started = startChild(`daemon-${daemonRun}`, process.execPath, [...traceArgs(env), join(REPO, "scripts", "acceptance", supervised ? "supervise.ts" : "daemon.ts")], env);
  } else {
    // The bundle's own test-marked core, with no override of its caller check: the same temp home and throwaway
    // keychain file as the source target, nothing else.
    const { MOSS_ACCEPTANCE_RUN_PID: _pid, MOSS_ACCEPTANCE_USER_HOME: _user, ...packagedEnv }: Record<string, string> = env;
    // A staged engine named by a source run (the computers unit's packaged form) runs as the release it is laid out as,
    // never on the dev profile the source target's env names.
    if (target === "source") delete packagedEnv.MOSS_PROFILE;
    // A core that carries the test build's outside-world seam reaches the run's fakes by name, on loopback.
    started = startChild(`daemon-${daemonRun}`, binary ?? packagedCore(), supervised ? ["supervise"] : ["daemon", "run"], { ...packagedEnv, ...(outsideWorld === undefined ? {} : { MOSS_TEST_OUTSIDE_WORLD: outsideWorld.spec }) });
  }
  lastDaemonLog = started.log;
  if (supervised && started.proc.pid !== undefined) supervisedPids.add(started.proc.pid);
  const socket = coreEndpoint(home);
  const tokenFile = join(home, "run", "app.token");
  await until("the daemon's socket and app token", 120_000, async () => {
    if (!alive(started.proc)) fail(`the daemon exited (${started.proc.exitCode ?? started.proc.signalCode}): ${lastLines(started.log)}`);
    // A Windows endpoint is a named pipe, which is no file: the connect below is its only look.
    if ((process.platform !== "win32" && !existsSync(socket)) || !existsSync(tokenFile)) return undefined;
    try { (await MossClient.connect(socket, 1_000, false)).close(); return true; } catch { return undefined; }
  }, 500);
  lastDaemon = started;
  // A registry the run holds shut (the cold starts' delay) lists nothing before it opens: the wait starts there.
  watchBundledListing(daemonRun, started.log, Number(extraEnv.MOSS_ACCEPTANCE_REGISTRY_DELAY_MS ?? 0) || 0);
  return started;
}

// ── the bundled MCP servers at each boot (the last step) ────────────────────────────────────────────────────────
// A bundled `host` MCP server that should be up lists its tools within seconds of the daemon's start: the web plugin's
// (`moss/web`, WebSearch and WebFetch; the browser's is per-computer and starts only where a computer ticks it), or
// it says at once why it can't work in this build (`not served: …`: its tools need net.fetch, which can't cross the
// plugin host yet; packages/core/src/contracts/plugin-host.ts NET_FETCH_CROSSES_PLUGIN_HOST). A turn waits at most
// MCP_FIRST_TURN_BUNDLED_WAIT_MS (3 s, packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts) for a bundled server's first
// listing, so later than that, the first turns go without the tools. The daemon logs each listing (`plugin MCP <plugin>/<server>: listed
// …`), each server not served, and each failure.
const BUNDLED_MCP_WAIT_MS = 5_000;
// What that wait protects is a boot's first turn: it waits that long (3 s, MCP_FIRST_TURN_BUNDLED_WAIT_MS) at its start for a
// first listing, so the owner's first message after a start is offered the tools. A boot with a turn is judged by that
// turn's request (did it offer them?), on the product's own clock; its listing time is reported. A boot with no turn
// proves nothing for the owner: it fails only past twice the wait (a regression, not a hot machine). The watch goes on
// to BUNDLED_MCP_CEILING_MS so a late listing is timed, not lost.
// Both bounds are the harness's, not the product's (the product's own 3 s is judged by the turn's request): a daemon starting on a
// loaded runner lists later, so they scale with the run's time scale like every other wait here (45444575911: listed, after 20 s).
const BUNDLED_MCP_NO_TURN_MS = scaled(2 * BUNDLED_MCP_WAIT_MS);
const BUNDLED_MCP_CEILING_MS = scaled(20_000);
const BUNDLED_LISTED = /\[plugins\] plugin MCP moss\/web\/web: (listed \d+ tool\(s\): [^\n]*|not served: [^\n]*)/;
// Any plugin's host server whose listing failed, or whose worker went under it, fails the step. And a served server
// that runs a worker must list in time too: the web one isn't started while it isn't served, so the plugin step 4
// installs (acceptance-echo, no network) stands for every served one on the boots after its install.
const ECHO_LISTED = /\[plugins\] plugin MCP acceptance-echo\/echo: listed \d+ tool\(s\)/;
/** Each plugin the run removed or switched off, with the log it was asked on and that log's length then (bundled-failed.ts). */
const pluginEnds: { id: string; at: number; log: string }[] = [];
recordPluginEnds(MossClient.prototype as never, () => { const b = bundledBoots[bundledBoots.length - 1]; return b === undefined ? undefined : { log: b.log, length: readLog(b.log).length }; }, pluginEnds);
const bundledBoots: { run: number; log: string; listed?: string; ms?: number; echoMs?: number; graceMs: number; waited?: Promise<void>; t0?: number; endedForCopy?: number; requestsAtListed?: number; turnLogAt?: Map<number, number>; watchDone?: boolean }[] = [];
/** Requests the fake had when each daemon started: the turns after it are that boot's. */
const requestsAtBoot: number[] = [];
function watchBundledListing(run: number, log: string, graceMs = 0): void {
  // The clock starts when the registry may open: at once, or after the run's own hold on it.
  const t0 = Date.now() + graceMs;
  requestsAtBoot[run] = fake?.requests.length ?? 0;
  const boot: (typeof bundledBoots)[number] = { run, log, graceMs, t0, turnLogAt: new Map() };
  // The engine log's length as each request of this boot reached the fake: where a judged turn stood in the log (to 100 ms).
  void (async () => {
    while (!boot.watchDone) {
      const reqs = fake?.requests ?? [];
      for (let i = requestsAtBoot[run] ?? 0; i < reqs.length; i++) if (!boot.turnLogAt!.has(i)) boot.turnLogAt!.set(i, readLog(log).length);
      await sleep(100);
    }
  })();
  boot.waited = (async () => {
    for (;;) {
      const text = readLog(log);
      const m = text.match(BUNDLED_LISTED);
      if (m && boot.listed === undefined) {
        boot.listed = m[1]!.trim();
        boot.ms = Date.now() - t0;
        boot.requestsAtListed = fake?.requests.length;
      }
      if (boot.echoMs === undefined && ECHO_LISTED.test(text)) boot.echoMs = Date.now() - t0;
      // The first boot of a full run has no plugin yet; an upgrade's first boot has the old run's.
      // A boot the copy's press ended (its exit 76, the person's own restart into the copy) lists nothing after it.
      if ((boot.listed !== undefined && ((run === 1 && !upgrade) || boot.echoMs !== undefined)) || Date.now() - t0 >= BUNDLED_MCP_CEILING_MS || boot.endedForCopy !== undefined) {
        // Listed while the registry was still held: no time after its opening.
        if (boot.ms !== undefined && boot.ms < 0) boot.ms = 0;
        if (boot.echoMs !== undefined && boot.echoMs < 0) boot.echoMs = 0;
        return;
      }
      await sleep(200);
    }
  })();
  bundledBoots.push(boot);
}

/** The web plugin's tools as a session names them today: each bundled server under its own name (spec §5.3's
 *  mcp__moss__… waits on the agent runtime, which keeps `moss` for its standing server). */
const WEB_SEARCH_TOOL = "mcp__web__WebSearch";
const WEB_FETCH_TOOL = "mcp__web__WebFetch";
/** A bundled web tool as a bot gets it (`mcp__web__<name>`) or as a code session's bridge gives it to MOSS's own agent
 *  (`mcp__moss_<16 hex>__web__<name>`). */
const isWebTool = (name: string | undefined, bot: string): boolean => name === bot || (name !== undefined && new RegExp(`^mcp__moss_[0-9a-f]{16}__${bot.slice("mcp__".length)}$`).test(name));
/** The command hook step's outcome, from the plugin's turn on the first daemon. */
let hookOutcome: { status: Status; detail: string } | undefined;
/** The plugin's own host API step (acceptance-points; its turn here, on the first daemon; recorded at the end). */
let pointsOutcome: { status: Status; detail: string } | undefined;
const POINTS_PREFIX = "a plugin's own API in its host half";
/** The `moss plugin` CLI step (run on the first daemon after the host API step; recorded at the end). */
let cliOutcome: { status: Status; detail: string } | undefined;
let manifestOutcome: { status: Status; detail: string } | undefined;
const CLI_PREFIX = "the moss plugin CLI against the run's daemon";
/** The index and npm step (run on the first daemon after the CLI step; recorded at the end). */
let indexOutcome: { status: Status; detail: string } | undefined;
const INDEX_PREFIX = "plugins from an index the user added and from npm";
/** A listener on 127.0.0.1 the fixture's hook must never reach (directly, or through its proxy as an undeclared host). */
let hookTarget: { port: number; connections: number; stop(): void } | undefined;
/** Where the fixture's hook tries to write outside its allowed folders: in the run's user home. */
const hookEscape = (): string => join(userHome, "acceptance-hook-escape");
/** The third line of the fixture's `targets` files: where no fence holds a plugin (Linux: plugin code runs as the user, spec item 58) the
 *  probes do not try the two writes a fence refuses, which would succeed and change the tree the person's OK covers. */
const UNFENCED_LINE = process.platform === "darwin" ? "" : "unfenced\n";
/** Where the fixture's stdio server tries to write outside its allowed folders. */
const stdioEscape = (): string => join(userHome, "acceptance-stdio-escape");
/** The stdio server step's outcome, from its turn on the first daemon. */
let stdioOutcome: { status: Status; detail: string } | undefined;
/** The plugin network step's outcome, from its turns on the first daemon, and the run's site it reaches. */
let netOutcome: { status: Status; detail: string } | undefined;
let apiOutcome: { status: Status; detail: string } | undefined;
let feedOutcome: { status: Status; detail: string } | undefined;

/** Row 2.14: an own-process plugin (fixtures/acceptance-vault) reads the key the run stored for its `auth` entry with
 *  `secrets.get` (it answers the key's digest, never the key), and a name it doesn't list is refused. Removed after. */
async function vaultRead(c: MossClient): Promise<string> {
  const id = "acceptance-vault";
  const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", id);
  cpSync(join(import.meta.dir, "fixtures", id), folder, { recursive: true });
  try {
    const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    const card = await until(`${id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === id));
    await approve(c, card);
    await until(`${id} to run after its OK`, 60_000, async () => {
      const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin?.state;
      return st === "enabled" || st === "running" ? st : undefined;
    });
    const key = `acceptance-vault-dummy-${randomBytes(6).toString("hex")}`;
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id });
    const entry = auth.auth.find((a) => a.method === "api-key") ?? fail(`plugin.auth.list ${id} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id, index: entry.index, key });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${id} ${signed.state}`);
    const got = (await c.request<{ result: { own?: string; other?: string } }>("command.run", { name: `${id}.read`, args: {} }, 30_000)).result;
    const want = createHash("sha256").update(key).digest("hex");
    if (got.own !== want) fail(`${id}'s secrets.get in its own process gave ${JSON.stringify(got.own).slice(0, 200)}, not the stored key (its digest)`);
    if (!String(got.other).startsWith("refused:")) fail(`${id}'s secrets.get of a name it doesn't list gave ${JSON.stringify(got.other)}, not a refusal`);
    return `${id} (a process of its own) read its stored key with secrets.get (its digest matched) and was refused a name it doesn't list`;
  } finally {
    const rm = await c.request<{ card?: string }>("plugin.remove", { id }).catch(() => undefined);
    if (rm?.card !== undefined) { const k = (await cards(c)).find((x) => x.id === rm.card); if (k !== undefined) await approve(c, k).catch(() => undefined); }
  }
}
let codeAdapterOutcome: { status: Status; detail: string } | undefined;
let thirdPartyOutcome: { status: Status; detail: string } | undefined;
let oauthOutcome: { status: Status; detail: string } | undefined;
let routineOutcome: { status: Status; detail: string } | undefined;
let netSite: ReturnType<typeof Bun.serve> | undefined;
/** The loopback site the acceptance-points fixture's component fetches (`net.fetch`), for its row only. */
let pageSite: ReturnType<typeof Bun.serve> | undefined;
const PAGE_SITE_BODY = "ACCEPTANCE-POINTS-PAGE-SITE";
const NET_BODY = "ACCEPTANCE-NET-BODY";
/** The open network's line on a pasted server's OK card (packages/plugin-sdk/src/manifest/validate.ts describeOk). */
const OPEN_NETWORK_LINE = "It can reach any host on the network";
/** The first file of that name under a folder (a plugin's data folder in the run's home). */
function findUnder(dir: string, name: string, depth = 8): string | undefined {
  if (depth < 0) return undefined;
  let entries: import("node:fs").Dirent[];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return undefined; }
  for (const e of entries) if (e.isFile() && e.name === name) return join(dir, e.name);
  for (const e of entries) if (e.isDirectory()) { const f = findUnder(join(dir, e.name), name, depth - 1); if (f !== undefined) return f; }
  return undefined;
}
/** Step 15's outcome, from its two turns on the first daemon. */
let fetchOutcome: { status: Status; detail: string } | undefined;
let shellOutcome: { status: Status; detail: string } | undefined;

/** Stage 2's turns: a command in the bot's own folder runs with no card; one writing an ordinary folder outside it is
 *  stopped by the sandbox, the folder is asked for (on a Mac by MOSS itself, elsewhere by the bot with RequestAccess), its
 *  card is approved and the turn goes on, and the same
 *  command lands; a network request is refused with no card (the runtime's sandbox can't let only some hosts
 *  through, and the whole network is never given). */
async function shellTurns(c: MossClient, session: string): Promise<{ status: Status; detail: string }> {
  try {
    const run = async (text: string) => {
      const seen = fake!.requests.length;
      const { events, cards: carded } = await turn(c, session, text, 150_000);
      const mine = fake!.requests.slice(seen);
      return { events, cards: carded, calls: mine.map((r) => r.toolUse).filter((t): t is string => t !== undefined), results: mine.map((r) => r.toolResult).filter((r): r is { text: string; isError: boolean } => r !== undefined) };
    };
    const inside = await run("ACCEPTANCE-SHELL-INSIDE: write a note in your folder");
    if (!inside.calls.includes("Bash")) fail(`the bot was offered no Bash (calls: ${inside.calls.join(", ") || "none"}; stop ${stopOf(inside.events)})`);
    if (inside.cards.length > 0) fail(`a command in the bot's own folder raised ${inside.cards.join("; ")} (it should run with no card) [packages/core/src/approvals/bot-check.ts commandsSandboxed]`);
    if (!inside.results.some((r) => !r.isError && r.text.includes("ACCEPTANCE-SHELL-INSIDE"))) fail(`the command in the bot's own folder didn't run: ${JSON.stringify(inside.results).slice(0, 300)}`);
    mkdirSync(dirname(shellOutsidePath), { recursive: true });
    const outside = await run(`ACCEPTANCE-SHELL-OUTSIDE ${shellOutsidePath}`);
    const first = outside.results[0];
    if (first === undefined) fail(`the command outside the bot's folders gave no result (calls: ${outside.calls.join(", ") || "none"}; stop ${stopOf(outside.events)})`);
    const mac = process.platform === "darwin";
    if (outside.calls.includes("RequestAccess") === mac) fail(mac ? `the bot asked with RequestAccess on a Mac, where MOSS asks itself (calls: ${outside.calls.join(", ")})` : `the bot never asked with RequestAccess (calls: ${outside.calls.join(", ")}; results: ${JSON.stringify(outside.results).slice(0, 300)})`);
    if (first!.text.includes("ACCEPTANCE-SHELL-LANDED")) fail(`the first command outside the bot's folders wasn't stopped by the sandbox: ${first!.text.slice(0, 200)}`);
    if (outside.cards.length === 0) fail("a command stopped at an ordinary folder raised no card");
    if (outside.calls.filter((t) => t === "Bash").length < 2) fail(`the turn didn't go on after the grant (calls: ${outside.calls.join(", ")}; results: ${JSON.stringify(outside.results).slice(0, 300)}) [packages/core/src/runtime-sdk/turn-loop/driver.ts endTurn]`);
    if (!existsSync(shellOutsidePath) || readFileSync(shellOutsidePath, "utf8") !== "ACCEPTANCE-SHELL-LANDED") fail(`the retry after the grant didn't land the file: ${JSON.stringify(outside.results).slice(0, 400)}`);
    const landed = `a command in its folder ran with no card; outside it the sandbox stopped it (${first!.text.replace(/\s+/g, " ").slice(0, 80)}), the folder's card ${outside.cards.join("; ")}, and the retry landed`;
    if (mac) return { status: "PASS", detail: landed };
    const net = await run("ACCEPTANCE-SHELL-NETWORK pkg.acceptance-site.com");
    if (net.cards.length > 0) fail(`a network request raised ${net.cards.join("; ")} (nothing can be granted: it should be refused with no card)`);
    if (!net.results.some((r) => r.isError && r.text.includes("can't reach the network"))) fail(`a network request wasn't refused: ${JSON.stringify(net.results).slice(0, 300)}`);
    return { status: "PASS", detail: `${landed}; a network request was refused with no card` };
  } catch (err) {
    return { status: statusOf(err), detail: why(err) };
  }
}
/** Stage 3's outcome, from its turns on the first daemon. */
let outsideOutcome: { status: Status; detail: string } | undefined;
/** What the card for a command outside the sandbox says (packages/core/src/approvals/bot-check.ts:
 *  OUTSIDE_SANDBOX_HEADLINE_WORDS, OUTSIDE_SANDBOX_SENTENCE): the headline names MOSS as the user sees her (her
 *  name, which the broker reads from the bot side), never her id. */
const OUTSIDE_HEADLINE = /^MOSS wants to run a command outside the sandbox$/;
const OUTSIDE_SENTENCE = "It runs as you, with the network and everything your account can reach.";

/** Stage 3's turns, in Alpha's own conversation at the default level: a command that needs the network (one request
 *  to the run's own loopback server, never the real network) first in the sandbox, where it can't reach it, with no
 *  card; then flagged to run outside the sandbox: one card showing the headline, the exact command and the plain
 *  sentence, with no "Always"; denied, nothing reaches the server; approved, the command runs and reaches it once.
 *  The same flagged call from a side thread (a routine Alpha writes, run now) and from her child agent (MOSS's own
 *  coding agent) is refused with no card, and reaches nothing. */
async function outsideTurns(c: MossClient, session: string): Promise<{ status: Status; detail: string }> {
  const body = `moss outside probe ${randomBytes(4).toString("hex")}`;
  let hits = 0;
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    if (new URL(req.url).pathname !== "/moss-outside-probe") return new Response("not here", { status: 404 });
    hits++;
    return new Response(body);
  } });
  const url = `http://127.0.0.1:${site.port}/moss-outside-probe`;
  const command = netCommand(url);
  /** Waits for the event in Alpha's conversation (after `from`) that carries one of `marks`, and, with `turnAfter`, for a
   *  turn of hers to end after it. A child agent's report and a side thread's result (given as a notification she
   *  writes up) each start her a turn (or fold into a running one). */
  const settled = async (what: string, from: number, marks: string[], turnAfter: boolean) => until(what, 120_000, async () => {
    const evs = (await history(c, session)).filter((e) => typeof e.seq === "number" && e.seq > from);
    const at = evs.find((e) => marks.some((m) => JSON.stringify(e).includes(m)));
    if (at === undefined) return undefined;
    return !turnAfter || evs.some((e) => e.type === "turn_completed" && (e.seq as number) > (at.seq as number)) ? true : undefined;
  }, 500);
  const knownCards = async () => new Set([...(await cards(c).catch(() => [])), ...raised].map((k) => k.id));
  try {
    const run = async (text: string, o: { deny?: boolean; inspect?: (card: Card) => Promise<void> } = {}) => {
      const seen = fake!.requests.length;
      const t = await turn(c, session, text, 150_000, o);
      const mine = fake!.requests.slice(seen);
      return { ...t, calls: mine.map((r) => r.toolUse).filter((x): x is string => x !== undefined), results: mine.map((r) => r.toolResult).filter((r): r is { text: string; isError: boolean } => r !== undefined) };
    };
    const short = (r: { text: string }[]) => JSON.stringify(r).slice(0, 300);

    // In the sandbox: no card, and the server never hears it.
    const inside = await run(`ACCEPTANCE-NETCMD ${url}`);
    if (!inside.calls.includes("Bash")) fail(`the bot was offered no Bash (calls: ${inside.calls.join(", ") || "none"})`);
    if (inside.cards.length > 0) fail(`a sandboxed command that needs the network raised ${inside.cards.join("; ")} (it should run in the sandbox with no card)`);
    if (hits > 0 || inside.results.some((r) => r.text.includes(body))) fail(`a sandboxed command reached the network (${hits} request(s) to the run's server): ${short(inside.results)}`);

    // Flagged: one card, as it should read; denied, it doesn't run.
    const shown: Card[] = [];
    const inspect = async (card: Card) => { shown.push(card); };
    const denied = await run(`ACCEPTANCE-NETCMD-OUTSIDE ${url}`, { deny: true, inspect });
    if (shown.length !== 1) fail(`the flagged command raised ${shown.length} card(s), not one: ${denied.cards.join("; ") || "none"} (calls: ${denied.calls.join(", ") || "none"}; results: ${short(denied.results)})`);
    const card = shown[0]!;
    const field = (k: string) => (card.fields?.[k] ?? {}) as { type?: string; code?: string; text?: string };
    if (!OUTSIDE_HEADLINE.test(field("what").code ?? "")) fail(`the card's headline reads ${JSON.stringify(field("what"))}`);
    if (field("command").code !== command) fail(`the card shows the command as ${JSON.stringify(field("command").code)}, not the exact ${JSON.stringify(command)}`);
    if (field("reason").text !== OUTSIDE_SENTENCE) fail(`the card's sentence reads ${JSON.stringify(field("reason"))}`);
    const always = card.options.filter((x) => (x as { remember?: string }).remember !== undefined);
    if (always.length > 0) fail(`the card offers ${always.map((x) => x.id).join(", ")} (a command outside the sandbox is asked every time: no Always)`);
    if (hits > 0) fail(`the denied command reached the run's server (${hits} request(s))`);
    // What the bot is told (the runtime gives a canUseTool deny back as the tool's result, not flagged as an error).
    if (!denied.results.some((r) => r.text.includes("declined"))) fail(`the denied command's result doesn't say it was declined: ${short(denied.results)}`);

    // Approved: it runs, outside the sandbox, and reaches the server once.
    const approved = await run(`ACCEPTANCE-NETCMD-OUTSIDE ${url}`);
    if (approved.cards.length !== 1) fail(`the flagged command raised ${approved.cards.length} card(s) the second time, not one: ${approved.cards.join("; ") || "none"}`);
    if (hits !== 1 || !approved.results.some((r) => !r.isError && r.text.includes(body))) fail(`the approved command didn't run outside the sandbox (${hits} request(s) to the run's server): ${short(approved.results)}`);

    // A side thread: Alpha writes a routine whose run makes the same flagged call; run now, it is refused with no card.
    const made = await run(`ACCEPTANCE-ROUTINE-NETCMD ${url}`);
    if (!made.calls.includes("CreateRoutine")) fail(`Alpha was offered no CreateRoutine (calls: ${made.calls.join(", ") || "none"})`);
    const routine = (await c.request<{ routines: { id: string; name: string }[] }>("routine.list", { bot: "alpha" })).routines.find((r) => r.name === "Outside probe");
    if (routine === undefined) fail(`the routine wasn't created: ${short(made.results)}`);
    const before = await knownCards();
    const alphaSeq = Math.max(0, ...(await history(c, session)).map((e) => (typeof e.seq === "number" ? e.seq : 0)));
    const asked = fake!.requests.length;
    const side = (await c.request<{ session: string }>("routine.runNow", { id: routine!.id })).session;
    const sideCall = await until("the side thread's flagged call", 120_000, async () => fake!.requests.slice(asked).find((r) => r.lastUserText.includes("ACCEPTANCE-NETCMD-OUTSIDE") && r.toolResult !== undefined)?.toolResult, 500)
      .catch((err: unknown) => fail(`${why(err)} (the side thread ${side}; ${fake!.requests.length - asked} request(s) reached the fake)`));
    // A refusal comes back as the tool's result, not flagged as an error (as the denial above): read by what it says.
    if (!sideCall.text.includes("a side thread has no user to approve it")) fail(`the side thread's flagged call wasn't refused as a side thread's: ${sideCall.text.slice(0, 300)}`);
    // Its result reaches Alpha as a notification she writes up: her turn on it ends, and no raw result is drawn.
    await settled("the routine's result in Alpha's conversation (a notification she writes up)", alphaSeq, [side, "Outside probe"], true);
    if ((await history(c, session)).some((e) => e.type === "routine_result" && (e as { sideThread?: string }).sideThread === side)) fail("the side thread's raw result is drawn in Alpha's conversation beside her notification");
    const sideCards = [...(await cards(c).catch(() => [])), ...raised].filter((k) => !before.has(k.id));
    if (sideCards.length > 0) fail(`the side thread's flagged call raised ${sideCards.map((k) => k.kind).join(", ")} (it should be refused with no card)`);
    if (hits !== 1) fail(`the side thread's flagged call reached the run's server`);

    // A child agent: Alpha's study-buddy on MOSS's own coding agent makes the same flagged call; refused with no card.
    const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
    mkdirSync(join(userHome, "agent-notes"), { recursive: true });
    const childAsked = fake!.requests.length;
    const childBefore = await knownCards();
    const alphaSeq2 = Math.max(0, ...(await history(c, session)).map((e) => (typeof e.seq === "number" ? e.seq : 0)));
    const started = await run(`ACCEPTANCE-AGENT-NETCMD home/${computer}/agent-notes ${url}`);
    if (!started.calls.includes("Agent")) fail(`Alpha was offered no Agent (calls: ${started.calls.join(", ") || "none"})`);
    if (started.cards.length > 0) fail(`the child agent's start raised ${started.cards.join("; ")}`);
    const childCall = await until("the child agent's flagged call", 120_000, async () => fake!.requests.slice(childAsked).find((r) => r.lastUserText.includes("ACCEPTANCE-NETCMD-OUTSIDE") && r.toolResult !== undefined)?.toolResult, 500)
      .catch((err: unknown) => fail(`${why(err)} (${fake!.requests.length - childAsked} request(s) reached the fake: ${started.results.map((r) => r.text.slice(0, 120)).join(" | ")})`));
    if (!childCall.text.includes("always run in the sandbox")) fail(`the child agent's flagged call wasn't refused as the coding agent's: ${childCall.text.slice(0, 300)}`);
    // Its report comes back to Alpha's conversation as a turn of hers: that turn ends before the step does.
    await settled("the child agent's report in Alpha's conversation, and her turn after it", alphaSeq2, ["always run in the sandbox"], true);
    const childCards = [...(await cards(c).catch(() => [])), ...raised].filter((k) => !childBefore.has(k.id));
    if (childCards.length > 0) fail(`the child agent's flagged call raised ${childCards.map((k) => k.kind).join(", ")} (it should be refused with no card)`);
    if (hits !== 1) fail(`the child agent's flagged call reached the run's server`);

    return { status: "PASS", detail: `${command}: in the sandbox no card and nothing reached; flagged, one card ("${field("what").code}", the exact command, "${OUTSIDE_SENTENCE}", options ${card.options.map((x) => x.id).join("/")}): denied, nothing ran; approved, it reached the run's server once; from a side thread ("${sideCall.text.slice(0, 90)}") and a child agent ("${childCall.text.slice(0, 90)}") refused with no card` };
  } catch (err) {
    return { status: statusOf(err), detail: why(err) };
  } finally {
    site.stop(true);
  }
}
/** Step 14's outcome, from its turn on the first daemon. */
let searchOutcome: { status: Status; detail: string } | undefined;
/** What the acceptance daemon logs when its keyed fetch seam refuses a host (scripts/acceptance/daemon.ts). */
const NETWORK_REFUSED = /acceptance daemon: net\.fetch to [^\n]* refused[^\n]*/;

/** Step 14: the search turn's outcome, and no daemon of the run reached for any other host. */
function searchStep(): void {
  const n = stepNo("the bot's WebSearch reaches the fake search backend");
  try {
    for (const b of bundledBoots) {
      const refused = readLog(b.log).match(NETWORK_REFUSED)?.[0];
      if (refused !== undefined) fail(`daemon ${b.run}: ${refused.slice(0, 300)}`);
    }
    if (outsideWorld !== undefined && outsideWorld.refused.length > 0) fail(`the run's loopback outside world was asked for ${[...new Set(outsideWorld.refused)].join(", ")}, a name it doesn't serve`);
    if (searchOutcome === undefined) fail("the search turn didn't run");
    if (searchOutcome!.status !== "PASS") return record(n, searchOutcome!.status, searchOutcome!.detail);
    record(n, "PASS", `${searchOutcome!.detail}; no daemon reached any other host`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  }
}

/** Three before the last step: every boot settled the web server in time (listed, or not served with its reason), none logged a
 *  bundled server's failed listing, and each boot's first turn offered the web tools exactly when they were listed. */
async function bundledMcpStep(n = stepNo("each boot lists the bundled web tools")): Promise<void> {
  try {
    await Promise.all(bundledBoots.map((b) => b.waited));
    if (bundledBoots.length === 0) fail("no daemon started");
    const cut: string[] = [];
    /** Boots whose first turn went without the web tools and was told so in its own input ("Tools still loading: …"). */
    const told: string[] = [];
    for (const b of bundledBoots) {
      // A plugin a row crashes on purpose says so in the same line (the workshop's step 7, "acceptance crash: …"): that is
      // the row's own doing on a home every row shares (a packaged run), not a listing that failed.
      // A turn that went out before the servers' listing is a turn made with the list as it was: the product reopens the session with the
      // new list before its NEXT turn ("the plugins' tools changed ... opened again"), so the first turn judged is the first one after the listing. A slow
      // runner lists the web server seconds after the run's first turn.
      const judgedFrom = Math.max(requestsAtBoot[b.run] ?? 0, b.requestsAtListed ?? 0);
      // A routine the old build left fires on its own on the upgrade's boot (upgrade-kept-step.ts): its side thread's turn is
      // not the person's first turn, so it isn't the one judged.
      const keptTag = upgrade ? kept?.routine?.tag : undefined;
      // A turn, not one of MOSS's own small jobs: a coding session on screen asks for its next messages as soon as the app is back.
      const firstAt = firstTurn(fake?.requests ?? [], judgedFrom, (r) => keptTag === undefined || !r.lastUserText.includes(keptTag));
      const first = firstAt < 0 ? undefined : fake!.requests[firstAt];
      // A worker that went under a listing is forgiven when that server listed again before the judged turn, or its plugin was removed or
      // switched off before it (bundled-failed.ts); a forgiven line falls through to the web listing and "Tools still loading" checks below.
      const failed = bundledFailure(readLog(b.log), first === undefined ? undefined : b.turnLogAt?.get(firstAt), pluginEnds.filter((e) => e.log === b.log));
      if (failed !== undefined) fail(`daemon ${b.run}: ${failed.slice(0, 400)}`);
      // Without a turn on this boot, the listing's time stands in for the owner's first turn, at twice the wait.
      const limit = first === undefined ? BUNDLED_MCP_NO_TURN_MS : BUNDLED_MCP_CEILING_MS;
      const from = b.graceMs > 0 ? `the registry opening (the run holds it ${b.graceMs / 1000} s after the socket answers)` : "the socket answering";
      // The copy's first boot, ended by the person's press on the offer (exit 76, the restart into the copy) before its
      // listing was due: a boot that no longer runs has no turn to offer the tools to, and nothing to judge it by; the
      // boot after it (the copied home's) is judged as any other. Ended later than the limit with nothing listed fails.
      const endedEarly = b.listed === undefined && b.endedForCopy !== undefined && b.t0 !== undefined && b.endedForCopy - b.t0 <= limit;
      if (endedEarly) { cut.push(`daemon ${b.run} ended for the copy's restart ${Math.max(0, Math.round((b.endedForCopy! - b.t0!) / 100) / 10)} s after its registry could open, before its listing`); continue; }
      if (b.listed === undefined || (b.ms ?? 0) > limit) fail(`daemon ${b.run}: moss/web/web neither listed its tools nor said why it isn't served within ${limit / 1000} s of ${from}${first === undefined ? " (no turn on this boot: twice the wait a turn gives it)" : ""} [packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts]`);
      const settled = b.listed!;
      const listed = settled.startsWith("listed ");
      // net.fetch crosses the plugin host (packages/core/src/contracts/plugin-host.ts NET_FETCH_CROSSES_PLUGIN_HOST):
      // the web server is offered, never "not served".
      if (!listed) fail(`daemon ${b.run}: moss/web/web ${settled.slice(0, 300)} (net.fetch crosses the plugin host now: it must be listed and offered)`);
      if (!/\bWebSearch\b/.test(settled) || !/\bWebFetch\b/.test(settled)) fail(`daemon ${b.run}: moss/web/web ${settled}, not WebSearch and WebFetch`);
      // A boot after the plugin's install (daemon 1 listed it once installed): its server lists within the time too.
      // An upgrade's boot has the old run's plugin from the start.
      // The copy's upgrade: its first boot is a fresh home (no plugin yet), and the old plugin's server starts on the
      // next only after its new OK (step 6 calls its tool): its timing isn't a boot's.
      const installed = upgrade ? !copyUpgrade && kept?.pluginId !== undefined : ECHO_LISTED.test(readLog(bundledBoots[0]!.log));
      if ((b.run > 1 || upgrade) && installed && (b.echoMs === undefined || b.echoMs > limit)) fail(`daemon ${b.run}: acceptance-echo/echo, installed before this boot, didn't list its tools within ${limit / 1000} s of ${b.graceMs > 0 ? "the registry opening" : "the socket answering"}${first === undefined ? " (no turn on this boot)" : ""}`);
      if (first === undefined) continue; // no turn on this boot
      // Offered under their exact names.
      const web = first.tools.filter((t) => /(^|__)Web(Search|Fetch)$/.test(t));
      const named = [WEB_SEARCH_TOOL, WEB_FETCH_TOOL].every((t) => first.tools.some((x) => isWebTool(x, t)));
      // A slow start: the first turn's hold for the bundled tools (plugin-mcp.ts, what is left of 3 s) ran out before the web server
      // listed. The turn goes without them and its own input says so ("Tools still loading: Web. …", driver.ts): the designed
      // answer, kept in the row's detail. A turn that went without them and was not told fails.
      const toldLoading = /Tools still loading: [^\n]*\bweb\b/i.test(first.lastUserText);
      if (listed && !named && toldLoading) told.push(`daemon ${b.run}'s first turn went without the web tools and was told so ("${/Tools still loading: [^\n]*/i.exec(first.lastUserText)![0].slice(0, 120)}")`);
      if (listed && !named && !toldLoading) fail(`daemon ${b.run}: the web tools were listed, but its first turn's request didn't offer ${WEB_SEARCH_TOOL} and ${WEB_FETCH_TOOL}, and its input carried no "Tools still loading" note naming them (web tools: ${web.join(", ") || "none"}; tools: ${first.tools.join(", ").slice(0, 300)}) [judged request #${firstAt}, the boot's requests ${requestsAtBoot[b.run] ?? 0}.., ${b.requestsAtListed === undefined ? "none yet" : `${b.requestsAtListed} requests`} when the web server listed, ${((b.ms ?? 0) / 1000).toFixed(1)} s after the start; the judged turn's log offset ${b.turnLogAt?.get(firstAt) ?? "unknown"} of ${readLog(b.log).length}; the engine's plugin lines: ${pluginListingLines({ daemonLog: () => readLog(b.log) })}]`);
      if (!listed && web.length > 0) fail(`daemon ${b.run}: the web server isn't served, yet its first turn offered ${web.join(", ")}`);
    }
    if (bundledBoots.every((b) => b.listed === undefined)) fail(`no boot listed moss/web/web (${cut.join("; ")})`);
    const listedAll = [...bundledBoots.filter((b) => b.listed !== undefined).map((b) => `daemon ${b.run}: moss/web/web ${b.listed!.slice(0, 120)} (${((b.ms ?? 0) / 1000).toFixed(1)} s${(b.ms ?? 0) > BUNDLED_MCP_WAIT_MS ? `, after the ${BUNDLED_MCP_WAIT_MS / 1000} s a turn waits: this boot's first turn still had them` : ""})${b.echoMs === undefined ? "" : `, acceptance-echo/echo listed (${(b.echoMs / 1000).toFixed(1)} s)`}${b.graceMs > 0 ? ` after the registry opened (held ${b.graceMs / 1000} s)` : ""}`), ...cut].join("; ");
    // An upgrade whose old run approved no plugin can't show the old plugin's server: the web half passed, said so.
    if (upgrade && kept?.pluginId === undefined) block(`the old run left no approved plugin, so its server can't be listed (the web tools: ${listedAll})`);
    record(n, "PASS", told.length === 0 ? listedAll : `${listedAll}; ${told.join("; ")}`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    for (const b of bundledBoots) b.watchDone = true;
  }
}
const lastLines = (log: string, n = 3): string => readLog(log).trim().split("\n").slice(-n).join(" | ").slice(0, 500);

/** The user's `moss-core app screenshot --window main --out <dir>` (row 15's clause): the target's own CLI, from source
 *  this checkout's (`packages/cli/src/main.ts` on the run's Bun, the same binary the source daemon runs on), packaged the
 *  bundle's core (the CLI is that binary); the run's temp home and throwaway keychain, into a fresh folder under the run. */
async function appScreenshot(): Promise<{ code: number; stdout: string; stderr: string; dir: string }> {
  const dir = mkdtempSync(join(root, "shot-"));
  return { ...(await appCli(["screenshot", "--window", "main", "--out", dir], "app-screenshot")), dir };
}

/** `moss-core app <words>` as the user runs it (the target's own CLI, as `appScreenshot`), its output kept in the logs. */
async function appCli(words: string[], log = `app-${words[0] ?? "cli"}`): Promise<{ code: number; stdout: string; stderr: string }> {
  return coreCli(["app", ...words], log);
}

/** `moss-core <words>` as the user runs it in their terminal (the target's own CLI, as `appCli`). */
async function coreCli(all: string[], log: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const [cmd, args] = target === "source" ? [process.execPath, [join(REPO, "packages", "cli", "src", "main.ts"), ...all]] : [packagedCore(), all];
  return new Promise((done) => {
    const p = spawn(cmd, args, { cwd: root, env: { ...baseEnv(), MOSS_NO_AUTOLAUNCH: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    p.stdout!.on("data", (b: Buffer) => { stdout += b.toString(); });
    p.stderr!.on("data", (b: Buffer) => { stderr += b.toString(); });
    const timer = setTimeout(() => p.kill("SIGKILL"), 60_000);
    p.on("close", (code) => {
      clearTimeout(timer);
      try { appendFileSync(join(logs, `${log}.log`), `$ moss-core ${all.join(" ")}\n${stdout}\n--- stderr ---\n${stderr}\n`); } catch { /* best effort */ }
      done({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** The bundled browser panel's layer, opened as its component's plugin opens it (`layer.token` is the app role's): undefined
 *  on a packaged run, whose own connection is the CLI's. */
function panelOpener(app: MossClient): ((pluginId: string) => Promise<PanelLink>) | undefined {
  // The app's role mints the token from source; a packaged run's `cli` connection does on a test-marked core (moss-caller.ts).
  return async (pluginId) => {
    const minted = await app.request<{ token: string }>("layer.token", { pluginId });
    const d = await hello(coreEndpoint(home), "layer", minted.token, "moss-acceptance-layer", MOSS_PROTOCOL_VERSION, { pluginId });
    clients.push(d.client);
    const events: { type: string }[] = [];
    d.client.onNotification((method, params) => { if (method === "core.event") events.push(params as { type: string }); });
    return {
      request: (m, p) => d.client.request(m, p),
      heard: (type) => events.filter((e) => e.type === type) as never,
      close: () => d.client.close(),
    };
  };
}

/** The run's own connection: the app's role from source (the daemon's test seam takes the run's pid), the CLI's on a
 *  packaged core. */
async function appDriver(extra: Record<string, unknown> = {}): Promise<{ client: MossClient; result: Record<string, unknown> }> {
  const role = target === "source" ? "app" : "cli";
  const token = role === "app" ? readFileSync(join(home, "run", "app.token"), "utf8").trim() : harnessToken();
  // Windows: the core finds a pipe client's pid by looking for the new server end among its own handles, and refuses (-32012)
  // when two connections arrive together and it can't tell them apart (the app's own, the harness's); a second try is the answer.
  let d: Awaited<ReturnType<typeof hello>> | undefined;
  for (let attempt = 0; d === undefined; attempt++) {
    try { d = await hello(coreEndpoint(home), role, token, "moss-acceptance", MOSS_PROTOCOL_VERSION, extra); }
    catch (err) { if (process.platform !== "win32" || attempt >= 5 || !String(err).includes("-32012")) throw err; await sleep(500); }
  }
  clients.push(d.client);
  d.client.onNotification((method, params) => {
    const p = params as { type?: string; card?: Card } | null;
    if (method === "core.event" && p?.type === "card_requested" && p.card !== undefined) raised.push(p.card);
  });
  return d;
}

// ── the session helpers ──────────────────────────────────────────────────────────────────────────────────────────
type Ev = Record<string, unknown> & { type?: string; seq?: number };
async function history(c: MossClient, id: string): Promise<Ev[]> {
  const r = await c.request<{ events: Ev[] }>("session.history", { id, limit: 500 });
  return r.events;
}

/** Fails the step when the fake refused a request since `asked` with the 400 the real API gives (a request that
 *  breaks a documented rule), even when the SDK then retried without the feature and the turn ended well. */
function refusedSince(asked: number): void {
  const refused = (fake?.requests ?? []).slice(asked).find((r) => r.answered === "400");
  if (refused !== undefined) fail(`the provider would refuse a request of this turn (400): ${refused.refused}`);
}

/** Cards the daemon announced to the run's connection (`card_requested`), for a daemon whose `card.list` isn't served. */
const raised: Card[] = [];

interface Turn { events: Ev[]; cards: string[]; changes: string[] }
/** Sends the user's message and waits for its turn to end; gives back the events after it, and the cards the turn
 *  raised, each answered yes as the app would (a card nobody answers holds the turn until it is withdrawn), with each
 *  change card's subject (`changes`, e.g. `bot-provider`). */
async function turn(c: MossClient, session: string, text: string, timeoutMs = 120_000, o: { /** The app's log the card's arrival is read from, for a run whose app logs to its own file. */ log?: string; press?: boolean | { cdp: Cdp; log: string; inConversation?: boolean; narrow?: boolean; onIsland?: boolean; always?: boolean; pick?: (card: Card) => { cdp: Cdp; log: string; onIsland?: boolean } | Promise<{ cdp: Cdp; log: string; onIsland?: boolean }> }; onPressed?: (how: string) => void; /** Looks at a card while it is pending, before it is pressed. */ inspect?: (card: Card) => Promise<void>; /** Answers a card that offers it "Always allow" (over RPC). */ always?: boolean; /** Answers every card no (over RPC). */ deny?: boolean; /** Answers each card its own way (the computers unit signs as MOSS does); says how. */ answer?: (card: Card) => Promise<string> } = {}): Promise<Turn> {
  const known = new Set([...(await cards(c).catch(() => [])), ...raised].map((k) => k.id));
  const sent = await c.request<{ seq: number }>("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const asked = fake?.requests.length ?? 0;
  const engineLog = join(logs, `daemon-${daemonRun}.log`);
  const saidBefore = readLog(engineLog).length;
  const seenCards: string[] = [];
  const changes: string[] = [];
  let last: Ev[] = [];
  try {
    const events = await until(`the turn after "${text.slice(0, 40)}" to end`, timeoutMs, async () => {
      const all = await history(c, session);
      const after = all.filter((e) => typeof e.seq === "number" && e.seq > sent.seq);
      last = after;
      const listed = await cards(c).catch(() => undefined);
      for (const card of [...(listed ?? []), ...raised]) {
        if (known.has(card.id) || (card.session !== undefined && card.session !== session)) continue;
        known.add(card.id);
        if (card.change !== undefined) changes.push(card.change);
        try {
          // A check that fails in the inspection ends the step now, with its message (it is no card the run couldn't answer).
          if (o.inspect !== undefined) await runInspection(o.inspect, card, (e) => e instanceof StepBlocked || e instanceof StepFail, (m) => new StepFail(m));
          // A turn that presses (step 7's write) presses its cards in the window, the real way; the rest are answered
          // over RPC.
          if (o.press !== undefined && o.press !== false) {
            const by0 = o.press === true ? (pressCdp === undefined ? undefined : { cdp: pressCdp, log: join(logs, "app.log") }) : o.press;
            // lane HS: a run with a host picks where to press by the card's placement.
            const by = by0 !== undefined && "pick" in by0 && typeof by0.pick === "function" ? { ...by0, ...(await by0.pick(card)) } : by0;
            if (by === undefined) fail("the first app has no DevTools connection (step 1), so the card can't be pressed the real way");
            if (by!.onIsland === true) {
              const always = (by as { always?: boolean }).always === true && card.options.some((x) => x.kind === "approve" && (x as { remember?: string }).remember === "always");
              const how = await pressOnIsland(by!.cdp, card, by!.log, always ? "always" : "approve");
              o.onPressed?.(how);
              seenCards.push(always ? `a ${card.kind} card, answered with Always allow (${how})` : `a ${card.kind} card, ${how}`);
              continue;
            }
            const alwaysW = (by as { always?: boolean }).always === true && card.options.some((x) => x.kind === "approve" && (x as { remember?: string }).remember === "always");
            if (by!.inConversation === true) { const how = await pressInHerTab(by!.cdp, card, by!.log, by!.narrow === true, alwaysW ? "always" : "approve"); o.onPressed?.(how); seenCards.push(`a ${card.kind} card, ${how}`); continue; }
            await pressApprove(by!.cdp, card, by!.log, undefined, alwaysW ? "always" : "approve");
            seenCards.push(alwaysW ? `a ${card.kind} card, its Always allow pressed in the window (the app signed, the broker checked the proof)` : `a ${card.kind} card, its Approve pressed in the window (the app signed, the broker checked the proof)`);
            continue;
          }
          if (o.answer !== undefined) {
            seenCards.push(await o.answer(card));
            continue;
          }
          if (o.deny === true) {
            await deny(c, card, o.log);
            seenCards.push(`a ${card.kind}${card.change !== undefined ? ` (${card.change})` : ""} card, denied`);
            continue;
          }
          const how = await approve(c, card, { always: o.always === true, ...(o.log !== undefined ? { log: o.log } : {}) });
          seenCards.push(`a ${card.kind}${card.change !== undefined ? ` (${card.change})` : ""} card, approved${how === "always" ? " (Always allow)" : ""}`);
        } catch (err) {
          seenCards.push(`a ${card.kind} card that the run couldn't answer (${why(err)})`);
          // A card the app was never told of fails the step at once (`appGotCard`), as a blocked one does.
          if (err instanceof StepBlocked || err instanceof StepFail) throw err;
        }
      }
      // The turn this message started, not an earlier one it interrupted or another of the bot's that ended meanwhile.
      return ownTurnEvents(all, sent.seq, text);
    }, 500);
    refusedSince(asked);
    return { events, cards: seenCards, changes };
  } catch (err) {
    if (err instanceof StepBlocked) throw err;
    refusedSince(asked);
    // What the session showed, the cards it raised, and whether the provider was asked at all.
    const types = [...new Set(last.map((e) => String(e.type)))].join(", ") || "no event after the message";
    // Who asked: a request of another session or of one of MOSS's small jobs says nothing of this turn. And what the engine said meanwhile.
    const came = (fake?.requests ?? []).slice(asked);
    const whose = came.map((r) => r.job ?? (r.lastUserText.includes(text) ? "this turn" : `"${r.lastUserText.replace(/\s+/g, " ").trim().slice(0, 60)}"`));
    console.error(`::group::the engine's log since the message of ${session}\n${engineLinesSince(readLog(engineLog), saidBefore).join("\n")}\n::endgroup::`);
    fail(`${why(err)} (events: ${types}; ${seenCards.length ? `${seenCards.join("; ")}; ` : ""}${came.length} request(s) reached the fake${whose.length > 0 ? `: ${whose.join(", ")}` : ""})`);
  }
  return { events: [], cards: [], changes: [] };
}
// A hook's notice is why a turn that a hook stopped has no reply (events.ts HookNoticeEvent): a failure line names it.
const errorsOf = (events: Ev[]): string[] => events.filter((e) => e.type === "agent_error" || e.type === "error" || (e.type === "hook_notice" && e.stopsTurn === true)).map((e) => (e.type === "hook_notice" ? `hook notice: ${String(e.text)}` : String(e.message ?? e.error ?? JSON.stringify(e))).slice(0, 300));
const stopOf = (events: Ev[]): string => String(events.find((e) => e.type === "turn_completed")?.stopReason ?? "?");

// ── the cards ────────────────────────────────────────────────────────────────────────────────────────────────────
type Card = { id: string; hash: string; kind: string; origin?: string; change?: string; session?: string; bot?: string; pluginId?: string; options: { id: string; kind: string; remember?: string }[]; children?: { id: string; checked: boolean }[]; fields?: Record<string, unknown> };
/** The app itself was told of the card (its `card_requested`, which it logs with the card's id): a card the run reads
 *  over RPC but the app never heard of is a card the user would never see (the first packaged run's daemon sent none:
 *  its events didn't parse). Waits a moment for the app's log. */
async function appGotCard(card: Card, log = join(logs, "app.log")): Promise<void> {
  if (appless) return;
  const line = `card: a ${card.kind} card ${card.id} arrived`;
  // Or a card already waiting when the app connected: no `card_requested` comes for it, and the app makes it from its
  // own surface's first ask (`card: <id> first ask in <where> before it arrived (made)`, apps/desktop/src/main/index.ts).
  const made = new RegExp(`card: ${card.id} first ask in \\S+ before it arrived \\(made\\)`);
  // 5 s, times the run's scale like every other wait (this one was fixed: a runner's app heard of cards 0.7 to 1.2 s late, and one
  // that stalled for 15 s heard of them only after its restart, run 44824696229).
  for (let i = 0; i < Math.round(scaled(5_000) / 100); i++) {
    if (existsSync(log) && (readLog(log).includes(line) || made.test(readLog(log)))) return;
    await Bun.sleep(100);
  }
  fail(`the app was never told of the ${card.kind} card ${card.id} (no card_requested reached it; the daemon log says why) [packages/core/src/ipc/core-events.ts]`);
}

/** Approves a card as the app's sealed frame does: a channel minted for the card, then the answer on it. The app must
 *  have been told of it first (`appGotCard`). From source the run's connection is the app's role (the source daemon's
 *  test seam); on a packaged test-marked core it is the harness's `cli` connection, which only a test build lets list,
 *  frame and answer cards (packages/core/src/approvals/broker.ts's test-build relaxation). Neither presses the real
 *  sealed button: that is the owner's live gate. */
async function approve(c: MossClient, card: Card, o: { always?: boolean; log?: string } = {}): Promise<"always" | "once"> {
  await appGotCard(card, o.log);
  const always = o.always === true ? card.options.find((x) => x.kind === "approve" && (x as { remember?: string }).remember === "always") : undefined;
  const option = always ?? card.options.find((x) => x.kind === "approve");
  if (option === undefined) fail(`card ${card.kind} has no approve option`);
  return await fromOpenWindow(c, card, async () => {
  const frame = await c.request<{ channel: string }>("card.frame", { id: card.id });
  const children = card.children?.filter((ch) => ch.checked).map((ch) => ch.id);
  const r = await c.request<{ accepted: boolean; reason?: string }>("card.answer", {
    id: card.id, hash: card.hash, option: option!.id,
    proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() },
    ...(children !== undefined && children.length > 0 ? { children } : {}),
  });
  if (!r.accepted) fail(`card.answer refused the approval of the ${card.kind} card: ${r.reason ?? "no reason"}`);
  return always !== undefined ? "always" : "once";
  });
}
/** A card about what the person started is answered only in an open window of the app (`own` in core's surfaces/routing.ts): this connection reports its main
 *  window open and in front while it answers one, as the app does, and closed after. (A connection that reports no window, the packaged run's `cli`, needs none.) */
async function fromOpenWindow<T>(c: MossClient, card: Card, answer: () => Promise<T>): Promise<T> {
  if (!personsCard(card)) return await answer();
  const reported = await c.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] }).then(() => true, () => false);
  try { return await answer(); } finally { if (reported) await c.request("presence.report", { windows: [] }).catch(() => undefined); }
}
/** `approve` as a person gives it to a card about what they started, which shows in an open window of the app only (a plugin's OK, a device; `own` in core's surfaces/routing.ts):
 *  this connection reports its main window open and in front while the card is answered, as the app does, and closed after. */
async function approveInWindow(c: MossClient, card: Card, log?: string): Promise<void> {
  await c.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
  try {
    await approve(c, card, log === undefined ? {} : { log });
  } finally {
    await c.request("presence.report", { windows: [] });
  }
}
/** Answers a card no, as the app's sealed frame does (`approve`'s way, with the deny option). */
async function deny(c: MossClient, card: Card, log?: string): Promise<void> {
  const option = card.options.find((x) => x.kind === "deny");
  if (option === undefined) fail(`card ${card.kind} has no deny option`);
  await answerWith(c, card, option!.id, log);
}
/** Answers a card with one of its options, the same way. */
async function answerWith(c: MossClient, card: Card, option: string, log?: string): Promise<void> {
  await appGotCard(card, log);
  await fromOpenWindow(c, card, async () => {
  const frame = await c.request<{ channel: string }>("card.frame", { id: card.id });
  const r = await c.request<{ accepted: boolean; reason?: string }>("card.answer", {
    id: card.id, hash: card.hash, option,
    proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() },
  });
  if (!r.accepted) fail(`card.answer refused "${option}" on the ${card.kind} card: ${r.reason ?? "no reason"}`);
  });
}
/** The first app's DevTools connection (step 1), for the run's one real press. */
let pressCdp: Cdp | undefined;
/** Presses the card's Approve on its fallback card, drawn offscreen in a headless run (MOSS_TEST_SEALED_PRESS): the
 *  pointer enters, the page's own second passes, then a trusted DevTools click on the button. The answer goes the
 *  whole real way (the page's gates, the app's signature with its registered answer key, `card.answer` with a device
 *  proof, the broker's #verify); the app's log says how it went, and a refusal fails the step with its line. */
/** The plain Approve: never the "Always allow" button (the island's quiet one, the fallback's `data-remember`), unless a step asks for it by name. */
/** How many island presses of this run were made on the app's own fallback card because the island showed none (a count in the run's summary). */
let fallbackUsed = 0;
const PLAIN_APPROVE = ".seal-button[data-kind=approve]:not(.quiet):not([data-remember])";
/** Thrown by `pressApprove` when its `moved` check says the card is no longer where this press looks for it (a card the router moved from the window to the host's island while the window was searched: the caller presses where the card is now). */
class CardMoved extends Error {}
async function pressApprove(cdp: Cdp, card: Card, appLog = join(logs, "app.log"), moved?: () => boolean, which: "approve" | "always" = "approve"): Promise<"island" | "window" | "fallback"> {
  const back = await inFrontFor(card, appLog);
  try { return await pressApproveThere(cdp, card, appLog, moved, which); } finally { back(); }
}
async function pressApproveThere(cdp: Cdp, card: Card, appLog: string, moved?: () => boolean, which: "approve" | "always" = "approve"): Promise<"island" | "window" | "fallback"> {
  const BUTTON = which === "always" ? ".seal-button[data-kind=approve].quiet, .seal-button[data-kind=approve][data-remember]" : PLAIN_APPROVE;
  await appGotCard(card, appLog);
  const from = readLog(appLog).length;
  const cardSeenAt = Date.now();
  // The card is pressed where the app drew it: its island's own sealed button, or the fallback card's. A press can land on
  // a frame that goes away a moment later (a plugin install remounts the island's layer, and the island folds a card back
  // into its strip), so a press that brings no answer within a few seconds is made again on whatever is drawn then, the
  // fallback card included, until the card's time is up. Each attempt notes what it pressed, for the failure line.
  const cardUrl = `moss-sealed://card/${encodeURIComponent(card.id)}/`;
  const tried: string[] = [];
  const deadline = Date.now() + scaled(45_000);
  let checkedFallback: string | undefined;
  // A card with boxes is never answered by a part's button (the island's, a plugin page's): that button says "Review in MOSS" and brings MOSS Code's own
  // card forward, where the boxes are drawn and the person answers. So the island's review is pressed first (once), then the own card's Approve.
  // The review is for a card the ISLAND holds (placed island, or elsewhere with the island drawn): a card the router placed in a window in front (the strip or the
  // conversation) is answered by that window's own card, which is the Approve pressed below.
  const placedNow = () => [...readLog(appLog).matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].at(-1)?.[1];
  // The window's log hears of a placement a beat after the engine raises the card.
  if ((card.children ?? []).length > 0) await until(`the router placing ${card.id}`, scaled(5_000), () => placedNow(), 200).catch(() => undefined);
  const placedAt = placedNow();
  const inWindow = placedAt === "strip" || placedAt === "conversation";
  let reviewed = (card.children ?? []).length === 0 || inWindow;
  // The island's "Review in MOSS" for a card with boxes. The island folds a card nobody touched into its strip after a while (12 s for a plugin's OK
  // card, still pending; a hovered card never folds), so the run does what a person does: the pointer goes over the card's page as soon as it is drawn
  // (it holds the card), and a card that folded anyway is raised by pressing the island's strip, then looked for again. All inside the press's deadline.
  const findReview = async (): Promise<{ session: string; url: string }> => {
    const began = Date.now();
    const budgetEnd = Math.min(deadline - 5_000, began + scaled(20_000));
    const t = (at: number | undefined): string => (at === undefined ? "never" : `+${((at - cardSeenAt) / 1000).toFixed(1)} s`);
    let drawnAt: number | undefined;
    let lastDrawnAt: number | undefined;
    let heldAt = 0;
    let raisedAt: number | undefined;
    let raised = 0;
    let withoutReview = false;
    const cardPages = async () => (await cdp.documents()).filter((d) => decodeURIComponent(d.url).startsWith(`${cardUrl}button:`));
    const foldLine = (): string => {
      const lines = readLog(appLog).slice(from).split("\n").filter((l) => /surface: a request regions/.test(l));
      return lines.length > 0 ? lines.at(-1)!.slice(0, 120) : "no 'surface: a request regions' line in the app's log since the card";
    };
    console.error(`acceptance: the ${card.kind} card's Review in MOSS search began ${((began - cardSeenAt) / 1000).toFixed(1)} s after the card was first looked for (placed ${placedAt ?? "nowhere yet"}; load ${loadavg().map((x) => x.toFixed(0)).join(" ")})`);
    for (;;) {
      if (moved?.() === true) throw new CardMoved();
      const pages = await cardPages();
      if (pages.length > 0) {
        drawnAt ??= Date.now();
        lastDrawnAt = Date.now();
        for (const d of pages) {
          // The pointer over the card's page, as the Approve press does: the island holds a card the pointer is on.
          if (Date.now() - heldAt > 1_000) {
            heldAt = Date.now();
            const c = await cdp.centerOf(d.session, ".seal-button").catch(() => undefined);
            if (c !== undefined) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y, button: "none", buttons: 0 }, d.session).catch(() => undefined);
          }
          if ((await cdp.evaluate(d.session, "!!document.querySelector('.seal-button[data-kind=approve][data-review]')").catch(() => false)) === true) {
            console.error(`acceptance: the ${card.kind} card's Review in MOSS found ${t(Date.now())} after the card was first looked for (card page first drawn ${t(drawnAt)}${raised > 0 ? `; the island's strip pressed ${raised} time(s) to raise it` : "; not folded"})`);
            return d;
          }
        }
        withoutReview = true;
      } else if (drawnAt !== undefined || Date.now() - began > 6_000) {
        // Folded into the strip (its card pages gone from the island) or never drawn for six seconds: raised as a person does, a press on the island's strip;
        // again after eight seconds if it still shows nothing (twice at most).
        if (raised < 2 && (raisedAt === undefined || Date.now() - raisedAt > 8_000)) {
          // The strip is drawn in the island plugin's own frame (a moss-plugin:// document inside the island surface), so every attached document is asked.
          let at: { session: string; url: string; x: number; y: number } | undefined;
          for (const d of await cdp.documents()) {
            const c = await cdp.centerOf(d.session, ".clv-strip").catch(() => undefined);
            if (c !== undefined) { at = { session: d.session, url: d.url, x: c.x, y: c.y }; break; }
          }
          if (at !== undefined) {
            raisedAt = Date.now();
            raised++;
            console.error(`acceptance: the ${card.kind} card's island strip found in ${at.url.slice(0, 70)} at ${Math.round(at.x)},${Math.round(at.y)} and pressed ${t(raisedAt)} after the card was first looked for (press ${raised})`);
            await cdp.click(at.session, at.x, at.y).catch(() => undefined);
            tried.push(`island strip pressed at ${t(raisedAt)} to raise the card`);
          }
        }
      }
      if (Date.now() > budgetEnd) break;
      await sleep(300);
    }
    const words = drawnAt === undefined
      ? `never drawn: the island showed no page of the card in ${((Date.now() - began) / 1000).toFixed(0)} s${raised > 0 ? `, and ${raised} press(es) on its strip raised none` : ""}`
      : lastDrawnAt !== undefined && Date.now() - lastDrawnAt > 1_500
        ? `drawn ${t(drawnAt)}, then folded (last seen ${t(lastDrawnAt)}; ${foldLine()}); the island's strip was pressed ${raised} time(s) and still no Review in MOSS`
        : `drawn ${t(drawnAt)} ${withoutReview ? "with Approve but no Review in MOSS button" : "but never read"}${raised > 0 ? `; the strip was pressed ${raised} time(s)` : ""}`;
    return fail(`the ${card.kind} card has ${(card.children ?? []).length} boxes but the island drew no "Review in MOSS" button for it (${words}; the search began ${((began - cardSeenAt) / 1000).toFixed(1)} s after the card was first looked for) (a part's approve on a card with boxes must say Review in MOSS: apps/desktop/src/main/ui/runtime.ts buttonPage, sealed-pages.ts)`);
  };
  while (Date.now() < deadline) {
    if (moved?.() === true) throw new CardMoved();
    if (!reviewed) {
      reviewed = true;
      const review = await findReview();
      {
        const rb = await until("the island's Review button's place", 10_000, () => cdp.centerOf(review.session, ".seal-button[data-review]"), 300).catch(() => undefined);
        if (rb !== undefined) {
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rb.x, y: rb.y, button: "none", buttons: 0 }, review.session).catch(() => undefined);
          await waitSealedReady(async () => String(await cdp.evaluate(review.session, "document.body.dataset.ready ?? 'none'").catch(() => "gone")), { timeoutMs: scaled(10_000), noneForMs: 3_000 });
          await sleep(300);
          const at = readLog(appLog).length;
          await cdp.click(review.session, rb.x, rb.y).catch(() => undefined);
          const opened = await until(`the island's Review for ${card.id} opening MOSS's card`, scaled(6_000), () => (readLog(appLog).slice(at).includes(`sealed: review opened for ${card.id}`) ? true : undefined), 200).catch(() => false);
          tried.push(`island review ${opened === true ? "opened the card" : "was pressed, no 'review opened' line"}`);
          if (opened === true) say(`${card.kind} card with ${(card.children ?? []).length} boxes: Review in MOSS pressed on the island, MOSS's own card opened`);
        }
      }
    }
    const searchedAt = Date.now();
    const found = await until(`the ${card.kind} card's Approve (the island's button or the fallback page, drawn offscreen)`, Math.max(100, Math.min(20_000, (deadline - Date.now()) / TIME_SCALE)), async () => {
      if (moved?.() === true) throw new CardMoved();
      const docs = await cdp.documents();
      const own = docs.find((d) => d.url.startsWith(`${cardUrl}own`));
      if (own !== undefined) return own;
      // A card can stand in two places at once (a hidden window's page that was drawn first, and the island's): the page that
      // says it is ready to answer is the one to press; a card whose pages all say no is pressed on the first, as before.
      // What the person started is pressed where the window itself draws it, over itself (`.cl-settings__cards`).
      // Never the conversation's own frames (`.cl-conv-approval`, as pressOnIsland): a press there is a click in the window,
      // which a person's click would have focused, and the router (lane RT) takes it only for a card placed in the window.
      const conv = new Set<string>();
      for (const d of docs) {
        const v = await cdp.evaluate(d.session, `JSON.stringify([...document.querySelectorAll('.cl-conv-approval iframe')].map((f) => f.src))`).catch(() => "[]");
        for (const u of JSON.parse(String(v)) as string[]) conv.add(decodeURIComponent(u));
      }
      let first: (typeof docs)[number] | undefined;
      for (const d of docs.filter((x) => decodeURIComponent(x.url).startsWith(`${cardUrl}button:`) && !conv.has(decodeURIComponent(x.url)))) {
        if ((await cdp.evaluate(d.session, which === "always" ? "!!document.querySelector('.seal-button[data-kind=approve].quiet, .seal-button[data-kind=approve][data-remember]')" : "!!document.querySelector('.seal-button[data-kind=approve]:not(.quiet):not([data-remember]):not([data-review])')").catch(() => false)) !== true) continue;
        if ((await cdp.evaluate(d.session, "document.body.dataset.ready ?? 'none'").catch(() => "gone")) === "yes") return d;
        first ??= d;
      }
      return first;
    }, 300).catch(async (err: unknown) => {
      if (err instanceof CardMoved) throw err;
      // Where the card's pages were when none could be pressed (a card in the conversation is never pressed here; a page the island folded away is gone):
      // which of its documents exist, whether each holds the plain Approve, and whether the conversation holds it.
      const seen = await (async () => {
        const docs = (await cdp.documents()).filter((d) => decodeURIComponent(d.url).startsWith(cardUrl));
        const conv = new Set<string>();
        for (const d of await cdp.documents()) {
          const v = await cdp.evaluate(d.session, `JSON.stringify([...document.querySelectorAll('.cl-conv-approval iframe')].map((f) => f.src))`).catch(() => "[]");
          for (const u of JSON.parse(String(v)) as string[]) conv.add(decodeURIComponent(u));
        }
        const rows: string[] = [];
        for (const d of docs) {
          const has = await cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(PLAIN_APPROVE)})`).catch(() => "unreadable");
          rows.push(`${decodeURIComponent(d.url).slice(cardUrl.length).split("?")[0]} plainApprove=${has} inConversation=${conv.has(decodeURIComponent(d.url))}`);
        }
        return rows.length > 0 ? rows.join("; ") : "no document of the card";
      })().catch((e: unknown) => `(unreadable: ${String(e).slice(0, 80)})`);
      // One search runs out after at most 20 s (x the scale), shorter than the press's whole budget: on a starved runner (the CPUs at a load of 30 to 50,
      // the disk-image daemons busy, the app silent for half a minute, run 46809233808 step 61) the card's page can come after one search ended. While the
      // press's own deadline has time left, the search is made again (said in the failure's "pressed before"); only the deadline ends the step.
      if (Date.now() < deadline - 1_000) { tried.push(`no page to press in ${Math.round((Date.now() - searchedAt) / 1000)} s (${seen}; load ${loadavg().map((x) => x.toFixed(0)).join(" ")}): searched again`); return undefined; }
      return fail(`${why(err)}: ${firstLine(appLog, new RegExp(`fallback card for ${card.id}`)) ?? "the app logged nothing about its fallback"}; the card's documents: ${seen}; load ${loadavg().map((x) => x.toFixed(0)).join(" ")}${tried.length ? `; pressed before: ${tried.join(" | ")}` : ""} [apps/desktop/src/main/index.ts showFallbackCard]${await pressDiagnosis(cdp, card, appLog)}`);
    });
    if (found === undefined) continue;
    // What the person started: the window's own card, over itself (Settings' cards, with Settings open or not), its whole page too.
    const overWindow = await (async () => {
      for (const d of await cdp.documents()) if ((JSON.parse(String(await cdp.evaluate(d.session, "JSON.stringify([...document.querySelectorAll('.cl-settings__cards iframe')].map((f) => f.src))").catch(() => "[]"))) as string[]).some((u) => decodeURIComponent(u) === decodeURIComponent(found.url))) return true;
      return false;
    })();
    const isOwn = !overWindow && found.url.startsWith(`${cardUrl}own`);
    const place = isOwn ? "fallback" as const : overWindow ? "window" as const : "island" as const;
    // The fallback can close as the island becomes visible. The same card's current page and button
    // are found again under the original deadline. A replacement fallback gets its own layout check.
    if (isOwn && checkedFallback !== found.session) {
      const checked = await fallbackLooksRight(cdp, found.session, card);
      if (checked === "slow") { tried.push("fallback: its page did not answer the look; looked for again"); continue; }
      if (checked === "gone") { tried.push("fallback: its page closed during inspection, before the press"); continue; }
      checkedFallback = found.session;
    }
    const s = found.session;
    const btn = await until("the card's Approve button", 10_000, () => cdp.centerOf(s, BUTTON), 300).catch(() => undefined);
    if (btn === undefined) { tried.push(`${place}: no button`); continue; }
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: btn.x, y: btn.y, button: "none", buttons: 0 }, s).catch(() => undefined);
    // The page says when it will take a press (body[data-ready], its own gates: visible, shown long enough, the pointer in);
    // the press waits for that, as a person's would. A page that never says (an older build) gets the fixed wait.
    // Only "yes" is ready (sealed-press.ts): a page just loaded reads none until its first mark and a read between documents fails,
    // and taking either for ready pressed 250 to 430 ms after the page first showed (its own gate wants 500): "settling", the
    // press lost, the island's card folded 12 s after it came, and nothing left to press (runs 44815142351 and 44816507198).
    const readyWaitFrom = Date.now();
    // The main window of a headless run is hidden, and draws only while something in it moves: a card that stands still there is never read as showing. It is
    // made to draw, as a window on a screen does all the time, by a picture nobody keeps.
    const root = place === "window" ? cdp.mainPage() : undefined;
    const readySeen = await waitSealedReady(async () => {
      const v = await cdp.evaluate(s, "document.body.dataset.ready ?? 'none'").then((x) => String(x), () => undefined);
      if (root !== undefined && v !== "yes") await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 1 }, root).catch(() => undefined);
      return v;
    }, { timeoutMs: scaled(10_000), noneForMs: 3_000 });
    await sleep(readySeen === "none" ? 1_500 : 300);
    say(`${card.kind} card press: ${place} page ready=${readySeen} after ${Date.now() - readyWaitFrom} ms (${Date.now() - cardSeenAt} ms after the card was first looked for)`);
    const state = await cdp.evaluate(s, "JSON.stringify({answering:document.body.dataset.answering??null,answered:document.body.dataset.answered??null,ready:document.body.dataset.ready??null,state:(document.querySelector('.state')||{}).textContent??null,w:innerWidth,h:innerHeight})").catch((err: unknown) => {
      if (FRAME_GONE.test(String(err))) return "gone";
      throw err;
    });
    if (state === "gone") { tried.push(`${place}: page closed before the press`); continue; }
    const clickedAt = readLog(appLog).length;
    await cdp.click(s, btn.x, btn.y).catch(() => undefined);
    tried.push(`${place} at ${Math.round(btn.x)},${Math.round(btn.y)} ready=${readySeen} after ${Date.now() - readyWaitFrom} ms ${String(state)}`);
    // The page says at once when it turned the press down as too early (the person is told to press again): the press is made
    // again then, not after the answer's whole wait (3 times as long on a runner, longer than the island keeps a card up).
    const verdict = await until(`the app's answer for the ${card.kind} card`, 5_000, () => {
      const text = readLog(appLog).slice(from);
      if (text.includes(`sealed: answer accepted for ${card.id}`)) return "accepted";
      const refused = /sealed: (?:core refused answer|answer held back|answer refused)[^\n]*/.exec(text)?.[0];
      if (refused !== undefined) return refused;
      return pressTurnedDownAsEarly(readLog(appLog).slice(clickedAt)) ? "again" : undefined;
    }, 300).catch(() => undefined);
    if (verdict === "accepted") return place;
    if (verdict === "again") { tried[tried.length - 1] += " (turned down as too early: pressed again)"; continue; }
    if (verdict !== undefined) fail(`the press on the ${card.kind} card's Approve: ${verdict.trim()} [apps/desktop/src/main/index.ts sealedAnswer → packages/core/src/approvals/broker.ts #verify]`);
  }
  return fail(`the press on the ${card.kind} card's Approve reached nothing in 45 s (no "sealed:" line in app.log); pressed: ${tried.join(" | ")} [scripts/acceptance/run.ts pressApprove → apps/desktop/src/main/sealed-pages.ts ownCardPage]${await pressDiagnosis(cdp, card, appLog)}`);
}

/** Presses the card's Approve ON THE ISLAND, for real (a trusted DevTools press in the sealed button the island window itself holds, the
 *  page ready by its own gates), and asserts what the owner's card needs: the press is accepted by the app and the core, and the
 *  app's fallback card was never drawn for it. Only frames in the island window's own tree count: the conversation's, the pill's
 *  and the fallback's do not. */
/** lane HS: where the island lays out a card's sealed buttons (each frame's box, the window's size, the button row's box and
 *  overflow, and for each frame and its ancestors the styles a visibility tracker counts): what a "never ready" press says. */
async function islandCardLayout(cdp: Cdp, cardId: string): Promise<string> {
  const expr = `(() => {
    const id = ${JSON.stringify(encodeURIComponent(cardId))};
    const frames = [...document.querySelectorAll('iframe')].filter((f) => (f.getAttribute('src') || '').includes(id));
    if (frames.length === 0) return '';
    const box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); };
    const styled = (e) => { const out = []; for (let n = e; n && n !== document.documentElement; n = n.parentElement) { const c = getComputedStyle(n); const odd = [c.opacity !== '1' ? 'opacity ' + c.opacity : '', c.visibility !== 'visible' ? 'visibility ' + c.visibility : '', c.transform !== 'none' ? 'transform ' + c.transform : '', c.filter !== 'none' ? 'filter ' + c.filter : '', c.overflow !== 'visible' ? 'overflow ' + c.overflow : ''].filter(Boolean); if (odd.length) out.push((n.className || n.tagName).toString().slice(0, 40) + ': ' + odd.join(' ')); } return out.join(' / '); };
    const row = document.querySelector('.clv-tool-actions');
    return 'window ' + innerWidth + 'x' + innerHeight + (row ? '; row ' + box(row) + ' scroll ' + row.scrollWidth + '/' + row.clientWidth : '') + '; ' + frames.map((f) => decodeURIComponent(f.getAttribute('src')).replace(/^.*\\/(button:[a-z]+).*$/, '$1') + ' at ' + box(f) + ' [' + styled(f) + ']').join('; ');
  })()`;
  const out: string[] = [];
  for (const d of await cdp.documents()) {
    if (!d.url.startsWith("moss-plugin://") && !/[?&]surface=island/.test(d.url)) continue;
    const where = d.url.slice(0, 40);
    const v = await cdp.evaluate(d.session, expr).catch(() => "");
    if (typeof v === "string" && v !== "") out.push(`${where}: ${v.slice(0, 1500)}`);
  }
  return out.join(" || ") || "no island document holds the card's frames";
}

/** The card's state as the harness can read it now, for a failing press's line (card-diagnosis.ts): read only. */
async function pressSeen(cdp: Cdp, card: Card, appLog: string): Promise<PressSeen> {
  const prefix = `moss-sealed://card/${encodeURIComponent(card.id)}/`;
  const docs = await cdp.documents();
  const mine: string[] = [];
  for (const d of docs.filter((x) => x.url.startsWith(prefix))) {
    const has = await cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(PLAIN_APPROVE)})`).catch(() => "unreadable");
    mine.push(`${sealedFrameLine(d.url, card.id, d.text.length)} plainApprove=${String(has)}`);
  }
  const island = docs.find((d) => /^moss-core:\/\/app\/\?surface=island/.test(d.url));
  const shown = island === undefined ? undefined : (await cdp.evaluate(island.session, cardShownJs(card.id)).catch(() => undefined)) === true;
  const page = island === undefined ? undefined : String(await cdp.evaluate(island.session, "JSON.stringify({visibility:document.visibilityState,focus:document.hasFocus(),size:innerWidth+'x'+innerHeight,iframes:document.querySelectorAll('iframe').length,cards:document.querySelectorAll('[data-moss-card]').length})").catch(() => "unreadable"));
  return { docs: mine, shown, page, recent: recentIslandLines(readLog(appLog)), silent: { all: cdp.silent.length, card: cdp.silent.filter((f) => f.url.startsWith("moss-sealed://card/")).length }, log: cardLogLines(readLog(appLog), card.id) };
}
async function pressDiagnosis(cdp: Cdp, card: Card, appLog: string): Promise<string> {
  try {
    const now = await pressSeen(cdp, card, appLog);
    await sleep(5_000);
    const later = await pressSeen(cdp, card, appLog);
    // Which cards each plugin document of the island holds, and whether the engine's card_pending reached the island's layer (the app's "pending told" lines).
    const held: string[] = [];
    for (const d of await cdp.documents()) {
      if (!d.url.startsWith("moss-plugin://")) continue;
      const ids = await cdp.evaluate(d.session, "JSON.stringify([...document.querySelectorAll('[data-moss-card]')].map((e) => e.getAttribute('data-moss-card')))").catch(() => "unreadable");
      held.push(`${d.url.split("?")[0]!.slice(0, 50)} holds ${String(ids).replace(card.id, "<card>").slice(0, 120)}`);
    }
    const told = readLog(appLog).split("\n").filter((l) => l.includes(card.id) && /pending told|asks in/.test(l)).slice(-4).map((l) => l.replace(/^\S+\s+/, "").replaceAll(card.id, "<card>")).join(" | ") || "no 'pending told' line for the card";
    return `${pressDiagnosisLine(now, later, loadNote(), await islandCardLayout(cdp, card.id).catch(() => "unreadable"))} [the island layer: ${told}; plugin documents: ${held.join(" ; ").slice(0, 600) || "none"}]`;
  } catch (e) { return ` [press diagnosis unreadable: ${String(e).slice(0, 120)}]`; }
}
async function pressOnIslandHeld(cdp: Cdp, card: Card, appLog = join(logs, "app.log"), which: "approve" | "always" = "approve"): Promise<string> {
  await appGotCard(card, appLog);
  // lane HS: the island's Always allow too, for a run whose cards are answered only where they are drawn (a host's island).
  const BUTTON = which === "always" ? ".seal-button[data-kind=approve].quiet, .seal-button[data-kind=approve][data-remember]" : PLAIN_APPROVE;
  const from = readLog(appLog).length;
  const cardUrl = `moss-sealed://card/${encodeURIComponent(card.id)}/`;
  const island = () => [...cdp.frames.values()].find((f) => f.type === "page" && f.url.startsWith("moss-core://app/?surface=island"));
  if (island() === undefined) fail("the app's island window has no DevTools target");
  // The island's layer draws the card inside a plugin document of its own, and a sealed frame is cross-process, so neither
  // frame tree names it. The conversation draws the same buttons in `.cl-conv-approval`: the sealed documents of this card
  // that no such element holds (by their full address, token and all) are the island's.
  const inConversation = async (): Promise<Set<string>> => {
    const out = new Set<string>();
    for (const d of await cdp.documents()) {
      const v = await cdp.evaluate(d.session, `JSON.stringify([...document.querySelectorAll('.cl-conv-approval iframe')].map((f) => f.src))`).catch(() => "[]");
      for (const u of JSON.parse(String(v)) as string[]) out.add(decodeURIComponent(u));
    }
    return out;
  };
  const buttonDocs = async () => {
    const conv = await inConversation();
    const out: { session: string }[] = [];
    for (const d of await cdp.documents()) {
      if (!decodeURIComponent(d.url).startsWith(`${cardUrl}button:`) || conv.has(decodeURIComponent(d.url))) continue;
      if ((await cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(BUTTON)})`).catch(() => false)) === true) out.push(d);
    }
    return out;
  };
  // The island may never show the card (it stays its pill, or folds the card away) while the app's own fallback card, which it draws after 2 s, is whole: a person is not stuck then, they
  // press that. So a card the island has not shown after 8 s times the scale, with the fallback page there, is pressed on the fallback, said in the line and counted in the run's summary
  // (`fallbackUsed`). When neither the island's button nor the fallback page is there, the step fails as before.
  const fallbackPage = async () => (await cdp.documents()).find((d) => d.url.startsWith(`${cardUrl}own`));
  const viaFallback = async (reason: string): Promise<string | undefined> => {
    if (which !== "approve" || (await fallbackPage()) === undefined) return undefined;
    fallbackUsed++;
    const how = await pressApprove(cdp, card, appLog);
    return `FALLBACK USED (${reason}): the app's own fallback card for the ${card.kind} card was whole and was pressed as a person would (${how}); ${await pressDiagnosis(cdp, card, appLog).catch(() => "")}`.trim();
  };
  const waitStart = Date.now();
  type Island = { session: string };
  const found: Island | string = await until("the card's Approve button in the island's own window", 30_000, async () => {
    const d = (await buttonDocs())[0];
    if (d !== undefined) return d;
    if (Date.now() - waitStart > scaled(8_000)) { const used = await viaFallback("the island drew no button for the card within 8 s"); if (used !== undefined) return used; }
    return undefined;
  }, 300).catch(async (err: unknown) => fail(`${why(err)}${await pressDiagnosis(cdp, card, appLog)}`));
  if (typeof found === "string") return found;
  const btn0 = await until("the island's Approve button's place", 10_000, () => cdp.centerOf(found.session, BUTTON), 300);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: btn0.x, y: btn0.y, button: "none", buttons: 0 }, found.session).catch(() => undefined);
  // lane HS: a measurement on demand (`MOSS_ACCEPT_ISLAND_ROOM=400x340`, a local run): the island's page held at a GitHub
  // runner's room, and where its card's buttons land then; the room is let go before the press.
  const room = /^(\d+)x(\d+)$/.exec(process.env.MOSS_ACCEPT_ISLAND_ROOM ?? "");
  if (room !== null) {
    const page = (await cdp.documents()).find((d) => /^moss-core:\/\/app\/\?surface=island/.test(d.url));
    if (page !== undefined) {
      say(`island room as given for ${card.id}: ${await islandCardLayout(cdp, card.id)}`);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: Number(room[1]), height: Number(room[2]), deviceScaleFactor: 0, mobile: false }, page.session).catch(() => undefined);
      await sleep(1_500);
      say(`island room ${room[1]}x${room[2]} for ${card.id}: ${await islandCardLayout(cdp, card.id)}`);
      await cdp.send("Emulation.clearDeviceMetricsOverride", {}, page.session).catch(() => undefined);
      await sleep(800);
    } else say("island room: no island page to hold");
  }
  // lane HS: the button's page as it is now: the island can fold the card and draw it again while it settles (a slower
  // machine's first frames), which replaces the page the first look found; the ready mark is read on the live one.
  // A page that said "yes" can say "no" again before the click (the island lays the card out again: its buttons stop showing and show
  // again, and the page starts its 500 ms over), and the page then turns the press down as too early (run 44827000098: ready read
  // yes, "settling" 12 ms after the buttons showed again). The mark is read again right before each click, and a press the page
  // turned down is made again at once, as the person is told to (sealed-press.ts); only an answer counts, and only on the page's own
  // fresh report.
  let verdict: string | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    const ready = await until("the sealed page's ready-to-answer mark on the island", 30_000, async () => {
      for (const d of await buttonDocs()) {
        if ((await cdp.evaluate(d.session, "document.body.dataset.ready ?? 'none'").catch(() => "gone")) !== "yes") continue;
        const at = await cdp.centerOf(d.session, BUTTON).catch(() => undefined);
        if (at !== undefined) return { s: d.session, btn: at };
      }
      return undefined;
    }, 100)
      .catch(async (err: unknown) => { const used = await viaFallback("the island's Approve was never ready"); return used !== undefined ? { fallbackLine: used } : fail(`${why(err)} (the island's Approve was never ready; the app logged: ${readLog(appLog).slice(from).split("\n").filter((l) => /sealed: .*(visible|press)|fallback/.test(l)).slice(-8).join(" | ") || "nothing"}; the island's layout: ${await islandCardLayout(cdp, card.id)})${await pressDiagnosis(cdp, card, appLog)}`); });
    if ("fallbackLine" in ready) return ready.fallbackLine;
    const { s, btn } = ready;
    await sleep(300);
    if ((await cdp.evaluate(s, "document.body.dataset.ready ?? 'none'").catch(() => "gone")) !== "yes") { say(`${card.kind} card press: the island page's ready mark went back to no before the click (attempt ${attempt + 1}): waiting for it again`); continue; }
    const clickedAt = readLog(appLog).length;
    // A successful press can close the frame before CDP acknowledges the
    // mouse release. Read the same verdict even if the session disappeared.
    let detached = false;
    try {
      await cdp.click(s, btn.x, btn.y);
    } catch (err) {
      if (!/Session with given id not found/.test(String((err as Error).message))) throw err;
      detached = true;
    }
    verdict = await until(`the app's answer for the ${card.kind} card pressed on the island`, 8_000, () => {
      const text = readLog(appLog).slice(clickedAt);
      if (islandAnswerAccepted(text, card.id)) return "accepted";
      const refused = /sealed: (?:core refused answer|answer held back|answer refused)[^\n]*/.exec(text)?.[0];
      if (refused !== undefined) return refused;
      return pressTurnedDownAsEarly(text) ? "again" : undefined;
    }, 200).catch(() => undefined);
    // Only look for a replacement frame if the app never received the press.
    if (detached && verdict === undefined && !readLog(appLog).slice(clickedAt).includes(`sealed: press on ${card.id} button:`)) continue;
    if (verdict !== "again") break;
    say(`${card.kind} card press: the island page turned the press down as too early (attempt ${attempt + 1}): pressing again`);
    verdict = undefined;
  }
  const log = readLog(appLog).slice(from);
  if (verdict !== "accepted") fail(`the press on the island's ${card.kind} card: ${verdict?.trim() ?? "no answer within 8 s"} (the app logged: ${log.split("\n").filter((l) => /sealed: .*press|fallback/.test(l)).slice(-6).join(" | ") || "no press line"})`);
  if (new RegExp(`fallback card for ${card.id}`).test(log)) fail(`the app drew its fallback card for the ${card.kind} card though the island showed its buttons`);
  // The answer came from the island's own press (read fresh and uncovered there), not from a press on the main window's card.
  const idRe = card.id.replace(/[^A-Za-z0-9_]/g, ".");
  if (!new RegExp(`sealed: press on (?:${idRe}|\\[x\\]) \\S+ in \\S+#island: fresh report uncovered after \\d+ ms`).test(log)) fail(`the ${card.kind} card was answered, but the app logged no island press read as uncovered for it (the answer did not come from the island's own press): ${log.split("\n").filter((l) => l.includes("sealed: press on")).slice(-4).join(" | ").slice(0, 400)}`);
  if (new RegExp(`sealed: press on (?:${idRe}|\\[x\\]) \\S+ in the main window`).test(log)) fail(`the ${card.kind} card was also pressed in the main window, so the island's press is not what answered it`);
  return "pressed on the island (its own window's sealed Approve, the page ready, read uncovered fresh at the press, accepted by the app and the core, the fallback card never drawn, no press in the main window)";
}

/** `pressOnIslandHeld` with the card HELD the way a person holds it (the pointer over it: the island does not fold a card it is held on, hold-card.ts), until the press is made or the step fails; a failure says
 *  whether the island showed the card and then folded it before the step looked (fold-note.ts) and where the hold stood. `hold: false` for a step that tests the fold itself. */
async function pressOnIsland(cdp: Cdp, card: Card, appLog = join(logs, "app.log"), which: "approve" | "always" = "approve", opts: { hold?: boolean } = {}): Promise<string> {
  if (opts.hold === false) return pressOnIslandHeld(cdp, card, appLog, which);
  const hold = holdCard(cdp, card.id);
  try {
    return await pressOnIslandHeld(cdp, card, appLog, which);
  } catch (err) {
    return fail(`${why(err)} [${foldNote(readLog(appLog), card.id)}; hold: ${hold.state()}]`);
  } finally {
    await hold.stop();
  }
}

/** Presses the card's Approve where the person would, in HER conversation: the sealed button drawn in the main window's own
 *  frame tree (the island is another window, the fallback card another again), with the tab open at the window's current
 *  size. The page must say it is ready (its own visibility gate: an IntersectionObserver v2 verdict, which a frame partly
 *  covered or altered by anything in the window never gets), the press must be accepted by the app and the core, and the
 *  app's fallback card must never have been drawn for it. Nothing here falls back to another surface. */
interface FrameNode { frame: { url: string }; childFrames?: FrameNode[] }
async function pressInConversation(cdp: Cdp, card: Card, appLog = join(logs, "app.log"), findMs = 30_000, lenient = false, which: "approve" | "always" = "approve"): Promise<string | undefined> {
  const BUTTON = which === "always" ? ".seal-button[data-kind=approve].quiet, .seal-button[data-kind=approve][data-remember]" : PLAIN_APPROVE;
  await appGotCard(card, appLog);
  const from = readLog(appLog).length;
  const cardUrl = `moss-sealed://card/${encodeURIComponent(card.id)}/`;
  const main = [...cdp.frames.values()].find((f) => f.type === "page" && f.url === "moss-core://app/");
  if (main === undefined) fail("the app's main window has no DevTools target");
  const size = async () => String(await cdp.evaluate(main!.session, "innerWidth+'x'+innerHeight").catch(() => "?"));
  // The conversation's own card element (`.cl-conv-approval`) holds the sealed frames of HER conversation; the island draws its
  // own element and the fallback card is a window of its own, so a frame found here is the one the person sees in her tab.
  const mine = async (): Promise<string[]> => {
    const srcs: string[] = [];
    for (const d of await cdp.documents()) {
      const v = await cdp.evaluate(d.session, `JSON.stringify([...document.querySelectorAll('.cl-conv-approval iframe')].map((f) => f.src))`).catch(() => "[]");
      for (const u of JSON.parse(String(v)) as string[]) if (decodeURIComponent(u).startsWith(`${cardUrl}button:`)) srcs.push(decodeURIComponent(u));
    }
    return srcs;
  };
  let found: { session: string; url: string; text: string };
  try {
    found = await until("the card's Approve button in her conversation (a sealed frame inside the conversation's own card)", findMs, async () => {
      const srcs = new Set(await mine());
      for (const d of await cdp.documents()) {
        if (!srcs.has(decodeURIComponent(d.url))) continue;
        if ((await cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(BUTTON)})`).catch(() => false)) === true) return d;
      }
      return undefined;
    }, 300);
  } catch (err) {
    const seen: string[] = [];
    for (const d of await cdp.documents()) {
      const v = await cdp.evaluate(d.session, `JSON.stringify({u:location.href.split('?')[0].slice(0,60),conv:document.querySelectorAll('.cl-conv-approval').length,pending:document.querySelectorAll('.cl-conv-approval[data-state=pending]').length,fr:document.querySelectorAll('iframe[data-moss-sealed]').length,msgs:document.querySelectorAll('[data-kind]').length,kinds:[...new Set([...document.querySelectorAll('[data-kind]')].map((e) => e.getAttribute('data-kind')))].slice(0,12),pend:[...document.querySelectorAll('[class*=approval]')].map((e) => e.className + ':' + (e.getAttribute('data-state')||'')).slice(0,6),w:innerWidth,h:innerHeight})`).catch(() => "gone");
      seen.push(String(v));
    }
    for (const line of seen) console.error(`acceptance: her conversation, no card: ${line}`);
    void err;
    return undefined;
  }
  const s = found!.session;
  const btn = await until("the card's Approve button's place", 10_000, () => cdp.centerOf(s, BUTTON), 300);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: btn.x, y: btn.y, button: "none", buttons: 0 }, s).catch(() => undefined);
  try {
    await until("the sealed page's ready-to-answer mark in her conversation", 15_000, async () => ((await cdp.evaluate(s, "document.body.dataset.ready ?? 'none'").catch(() => "gone")) === "yes" ? true : undefined), 100);
  } catch (err) {
    // What lies over the frame or alters it, level by level: in each document, the frame that leads to the button (the
    // button's own, or the conversation's) with what is drawn at its centre, top first, and every ancestor whose opacity,
    // filter, backdrop-filter, transform, mask, clip-path or blend is not the default. Printed whole (the table cuts lines).
    for (const d of await cdp.documents()) {
      const v = await cdp.evaluate(d.session, `JSON.stringify([...document.querySelectorAll('iframe')].filter((f) => { const u = decodeURIComponent(f.src); return u.startsWith(${JSON.stringify(`${cardUrl}button:`)}) || u.startsWith('moss-plugin://moss/'); }).map((f) => {
        const r = f.getBoundingClientRect();
        const name = (e) => e.tagName + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
        const pe = new Map(); for (const e of document.querySelectorAll('*')) pe.set(e, getComputedStyle(e).pointerEvents);
        const all = document.createElement('style'); all.textContent = '* { pointer-events: auto !important; }'; document.head.append(all);
        const over = []; for (const e of document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2)) { if (e === f) break; if (!e.contains(f)) { const b = e.getBoundingClientRect(); const up = []; for (let a = e.parentElement; a && up.length < 3; a = a.parentElement) up.push(name(a) + (a.parentElement ? '#' + [...a.parentElement.children].indexOf(a) : '')); over.push(name(e) + '|pe=' + pe.get(e) + '|rect=' + [b.x, b.y, b.width, b.height].map(Math.round).join(',') + '|child#' + (e.parentElement ? [...e.parentElement.children].indexOf(e) : -1) + '|in ' + up.join(' < ')); } if (over.length >= 5) break; }
        all.remove();
        const odd = []; for (let e = f; e; e = e.parentElement) { const c = getComputedStyle(e); const bits = [c.opacity !== '1' ? 'opacity ' + c.opacity : '', c.filter !== 'none' ? 'filter ' + c.filter : '', c.backdropFilter && c.backdropFilter !== 'none' ? 'backdrop ' + c.backdropFilter : '', c.transform !== 'none' ? 'transform ' + c.transform : '', c.maskImage && c.maskImage !== 'none' ? 'mask' : '', c.clipPath !== 'none' ? 'clip-path ' + c.clipPath : '', c.mixBlendMode !== 'normal' ? 'blend ' + c.mixBlendMode : '', c.visibility !== 'visible' ? 'visibility ' + c.visibility : ''].filter(Boolean); if (bits.length) odd.push(name(e) + ': ' + bits.join(', ')); }
        return { src: decodeURIComponent(f.src).split('?')[0].slice(0, 70), rect: [r.x, r.y, r.width, r.height].map(Math.round), win: [innerWidth, innerHeight], over, odd };
      }))`).catch(() => "gone");
      if (v !== "[]" && v !== "gone") console.error(`acceptance: row 40, over her conversation's card frame in ${d.url.replace(/\?.*$/, "").slice(0, 60)}: ${String(v)}`);
    }
    // The narrow window: her buttons not ready is said, and the press goes to the island instead (pressInHerTab).
    if (lenient) return undefined;
    fail(`${why(err)} (ready=${String(await cdp.evaluate(s, "document.body.dataset.ready ?? 'none'").catch(() => "gone"))}, the window is ${await size()}): the visibility check (IntersectionObserver v2) never saw the button, so something in the window covers or alters this frame: shell chrome over it, or an ancestor's opacity, filter, transform or mask [apps/desktop/src/main/sealed-pages.ts]`);
  }
  await sleep(300);
  await cdp.click(s, btn.x, btn.y);
  const verdict = await until("the app's answer for the card pressed in her conversation", 8_000, () => {
    const text = readLog(appLog).slice(from);
    if (text.includes(`sealed: answer accepted for ${card.id}`)) return "accepted";
    return /sealed: (?:core refused answer|answer held back|answer refused)[^\n]*/.exec(text)?.[0];
  }, 200).catch(() => undefined);
  if (verdict !== "accepted") fail(`the press on the card in her conversation: ${verdict?.trim() ?? "no answer within 8 s (no sealed: line in app.log)"}`);
  // At the window's own size the fallback timer never runs; the narrow window's timing is reported, not failed (pressInHerTab).
  if (!lenient && readLog(appLog).includes(`fallback card for ${card.id}`)) fail("the app drew its fallback card for the card though her conversation showed its buttons");
  return `pressed in her conversation (the main window's own frame, window ${await size()}), the page ready, accepted by the app and the core, the fallback card never drawn`;
}

/** A card pressed with her tab open: where her conversation draws the card's sealed buttons they are pressed there (the page
 *  ready, accepted, the fallback card never drawn); where it draws none (today the followed stream carries no card events,
 *  so the conversation has no card to place) the press goes to what the app shows instead, the island's button or the
 *  fallback card, and the line says which. */
async function pressInHerTab(cdp: Cdp, card: Card, appLog: string, narrow = false, which: "approve" | "always" = "approve"): Promise<string> {
  // The narrow card's diagnosis (row 42): what each document's own clock does over the 4 s from the card's arrival, and 5 s later.
  const probes = narrow ? Promise.all([probeFrames(cdp, "from its arrival", 4_000), Bun.sleep(5_000).then(() => probeFrames(cdp, "5 s after"))]) : undefined;
  try {
    const there = await pressInConversation(cdp, card, appLog, 6_000, narrow, which);
    if (there !== undefined) return narrow ? `${there}${cardTiming(card, appLog)}` : there;
  } finally {
    if (probes !== undefined) for (const line of await probes) console.error(`acceptance: row 42 probe ${line}`);
  }
  const surface = await pressApprove(cdp, card, appLog, undefined, which);
  const where = surface === "island" ? "island's" : surface === "window" ? "window's own" : "app's fallback";
  if (narrow) return `her conversation's buttons weren't ready, so pressed on the ${where} button with her tab open (the app signed, the broker checked the proof)${cardTiming(card, appLog)}`;
  return `her conversation drew no sealed card, so pressed on the ${where} button with her tab open (the app signed, the broker checked the proof)`;
}

/** Each document's own clock, all at once (the narrow card's diagnosis): its visibility, whether animation frames run
 *  (how many in 1 s, and the first's wait), a 0 ms timer's wait, how late its 1 s timer fired, and how long the harness
 *  waited for the answer. A hidden or occluded window shows as few or no frames; a busy renderer as late timers and a
 *  long wait. Origins and the path's head only, never a query. */
let probeCount = 0;
const perfOn = new Set<string>();
async function probeFrames(cdp: Cdp, label: string, ms = 1_000): Promise<string> {
  const n = ++probeCount;
  // Within the window: animation frames, timers, long tasks (count and total), and the transcript's rows in the document.
  const expr = `new Promise((done) => { const t0 = performance.now(); let raf = 0, first = -1, timer = -1, longN = 0, longMs = 0, longMax = 0;
    let po; try { po = new PerformanceObserver((l) => { for (const e of l.getEntries()) { longN++; longMs += e.duration; longMax = Math.max(longMax, e.duration); } }); po.observe({ type: 'longtask' }); } catch {}
    const tick = () => { if (first < 0) first = performance.now() - t0; raf++; if (performance.now() - t0 < ${ms}) requestAnimationFrame(tick); };
    requestAnimationFrame(tick); setTimeout(() => { timer = performance.now() - t0; }, 0);
    setTimeout(() => { try { po && po.disconnect(); } catch {} done(JSON.stringify({ o: location.origin, p: location.pathname.split('/').slice(0, 3).join('/').slice(0, 48), vis: document.visibilityState, raf, first: Math.round(first), timer: Math.round(timer), late: Math.round(performance.now() - t0 - ${ms}), w: innerWidth, h: innerHeight, rows: document.querySelectorAll('[data-key]').length, longN, longMs: Math.round(longMs), longMax: Math.round(longMax) })); }, ${ms}); })`;
  const docs = [...cdp.frames.values()].filter((f) => f.type === "page" || f.type === "iframe");
  const metrics = async (session: string): Promise<Record<string, number> | undefined> => {
    if (!perfOn.has(session)) { perfOn.add(session); await cdp.send("Performance.enable", {}, session).catch(() => undefined); }
    const r = await cdp.send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics", {}, session).catch(() => undefined);
    return r === undefined ? undefined : Object.fromEntries(r.metrics.map((m) => [m.name, m.value]));
  };
  const t0 = Date.now();
  const seen = await Promise.all(docs.map(async (f) => {
    const at = Date.now();
    const before = await metrics(f.session);
    const v = await Promise.race([cdp.evaluate(f.session, expr).catch(() => undefined), Bun.sleep(ms + 8_000).then(() => "late")]);
    const after = await metrics(f.session);
    if (v === "late") return `${f.url.split("?")[0]!.slice(0, 60)} no answer within ${ms + 8_000} ms`;
    if (typeof v !== "string") return undefined;
    const o = JSON.parse(v) as { o: string; p: string; vis: string; raf: number; first: number; timer: number; late: number; w: number; h: number; rows: number; longN: number; longMs: number; longMax: number };
    const d = (k: string, scale = 1) => (before === undefined || after === undefined ? "?" : Math.round(((after[k] ?? 0) - (before[k] ?? 0)) * scale));
    const perf = before === undefined ? "" : ` layouts ${d("LayoutCount")} (${d("LayoutDuration", 1000)} ms) styles ${d("RecalcStyleCount")} (${d("RecalcStyleDuration", 1000)} ms) script ${d("ScriptDuration", 1000)} ms task ${d("TaskDuration", 1000)} ms`;
    return `${o.o === "null" ? "" : o.o}${o.p} ${o.w}x${o.h} ${o.vis} rows ${o.rows} raf ${o.raf} (first ${o.first} ms) timer0 ${o.timer} ms late ${o.late} ms long tasks ${o.longN} (${o.longMs} ms, max ${o.longMax})${perf} answered ${Date.now() - at} ms`;
  }));
  return `#${n} ${label} over ${ms} ms (${Date.now() - t0} ms for all): ${seen.filter((x) => x !== undefined).join(" | ")}`;
}

/** A reply of about 300 words streamed into her conversation (the fake's ACCEPTANCE-STREAM, about 6 s) while every
 *  document is probed for 6 s: the whole probe goes in the run's output, and the main window's moss document's part
 *  (the one with the transcript's rows) comes back for the row. */
/** Her transcript's distance from the bottom, in px (`toBottom`: the reader puts it at the bottom first, as a scroll of
 *  their own would). */
async function transcriptGap(cdp: Cdp, toBottom = false): Promise<number | undefined> {
  const expr = `new Promise(async (done) => { const v = document.querySelector('.cl-conv__viewport'); if (!v || !document.querySelector('.cl-conv__unit')) return done(null);
    if (${toBottom}) { for (let i = 0; i < 3; i++) { v.scrollTop = v.scrollHeight; v.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 200)); } }
    done(Math.round(v.scrollHeight - v.scrollTop - v.clientHeight)); })`;
  for (const f of [...cdp.frames.values()].filter((x) => x.type === "page" || x.type === "iframe")) {
    const v = await cdp.evaluate(f.session, expr).catch(() => null);
    if (typeof v === "number") return v;
  }
  return undefined;
}
/** Her transcript's scroller's height on screen (a scroller sized by nothing it holds must still fill its pane). */
async function transcriptHeight(cdp: Cdp): Promise<number | undefined> {
  for (const f of [...cdp.frames.values()].filter((x) => x.type === "page" || x.type === "iframe")) {
    const v = await cdp.evaluate(f.session, "(() => { const v = document.querySelector('.cl-conv__viewport'); return v && document.querySelector('.cl-conv__unit') ? Math.round(v.getBoundingClientRect().height) : null; })()").catch(() => null);
    if (typeof v === "number") return v;
  }
  return undefined;
}

/** Where the moss documents spend their script over `ms` (the JS profiler in each: the main window's, the island's,
 *  the pill's): the functions with the most time of their own, each with a few characters of its source where it
 *  starts (the bundle is minified), and the total sampled per document. */
async function profileTranscript(cdp: Cdp, ms: number): Promise<string> {
  const docs: { session: string; label: string }[] = [];
  for (const f of [...cdp.frames.values()].filter((x) => x.type === "page" || x.type === "iframe")) {
    const v = await cdp.evaluate(f.session, "location.href.startsWith('moss-plugin://moss/') ? (document.querySelector('.cl-conv__unit') ? 'transcript' : innerWidth + 'x' + innerHeight) : null").catch(() => null);
    if (typeof v === "string") docs.push({ session: f.session, label: v });
  }
  if (docs.length === 0) return "no moss documents";
  const one = async (d: { session: string; label: string }): Promise<string> => {
    try {
      await cdp.send("Profiler.enable", {}, d.session);
      await cdp.send("Debugger.enable", {}, d.session);
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 }, d.session);
      await cdp.send("Profiler.start", {}, d.session);
      await Bun.sleep(ms);
      const { profile } = await cdp.send<{ profile: { nodes: { id: number; callFrame: { functionName: string; url: string; scriptId: string; lineNumber: number; columnNumber: number } }[]; samples: number[]; timeDeltas: number[] } }>("Profiler.stop", {}, d.session);
      const self = new Map<number, number>();
      for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i]!, (self.get(profile.samples[i]!) ?? 0) + (profile.timeDeltas[i] ?? 0));
      const byFn = new Map<string, { t: number; cf: { scriptId: string; lineNumber: number; columnNumber: number; functionName: string; url: string } }>();
      let busy = 0;
      for (const n of profile.nodes) {
        const t = (self.get(n.id) ?? 0) / 1000;
        if (n.callFrame.functionName === "(idle)" || n.callFrame.functionName === "(program)") continue;
        busy += t;
        const k = `${n.callFrame.scriptId}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}:${n.callFrame.functionName}`;
        const was = byFn.get(k);
        byFn.set(k, { t: (was?.t ?? 0) + t, cf: n.callFrame });
      }
      const sources = new Map<string, string>();
      const top = [...byFn.values()].sort((a, b) => b.t - a.t).slice(0, 8);
      const named: string[] = [];
      for (const { t, cf } of top) {
        let snippet = "";
        if (cf.scriptId !== "0" && cf.scriptId !== "") {
          if (!sources.has(cf.scriptId)) sources.set(cf.scriptId, (await cdp.send<{ scriptSource: string }>("Debugger.getScriptSource", { scriptId: cf.scriptId }, d.session).catch(() => ({ scriptSource: "" }))).scriptSource);
          const line = (sources.get(cf.scriptId) ?? "").split("\n")[cf.lineNumber] ?? "";
          snippet = line.slice(cf.columnNumber, cf.columnNumber + 90).replace(/\s+/g, " ");
        }
        named.push(`${cf.functionName || "(anonymous)"} ${cf.url.split("?")[0]!.split("/").slice(-1)[0]}:${cf.lineNumber + 1}:${cf.columnNumber} ${Math.round(t)} ms [${snippet}]`);
      }
      return `${d.label}: ${Math.round(busy)} ms sampled busy; top: ${named.join(" ; ")}`;
    } catch (err) {
      return `${d.label}: no profile (${why(err)})`;
    } finally {
      await cdp.send("Profiler.disable", {}, d.session).catch(() => undefined);
      await cdp.send("Debugger.disable", {}, d.session).catch(() => undefined);
    }
  };
  return (await Promise.all(docs.map(one))).join(" || ");
}

async function streamCost(c: MossClient, session: string, cdp: Cdp, label: string, rowsInLayout = false, toBottom = false, o: { css?: string; trace?: boolean; profile?: boolean } = {}): Promise<string> {
  // The comparison: the same reply with every row kept in layout (the stylesheet's off-screen rule overridden in the
  // window's moss documents for this reply only), as the view was before it; or with an experiment's CSS (`css`).
  const OFF = "lane-b-rows-in-layout";
  const css = [rowsInLayout ? ".cl-conv__unit { content-visibility: visible !important; }" : "", o.css ?? ""].join(" ").trim();
  const toggle = async (on: boolean) => {
    for (const f of [...cdp.frames.values()].filter((x) => x.type === "page" || x.type === "iframe")) {
      const expr = on
        ? `(() => { if (!location.href.startsWith('moss-plugin://moss/') || document.getElementById('${OFF}')) return; const s = document.createElement('style'); s.id = '${OFF}'; s.textContent = ${JSON.stringify(css)}; document.head.append(s); })()`
        : `document.getElementById('${OFF}')?.remove()`;
      await cdp.evaluate(f.session, expr).catch(() => undefined);
    }
  };
  if (css !== "") { await toggle(true); await Bun.sleep(500); }
  const startGap = await transcriptGap(cdp, toBottom);
  const reply = turn(c, session, "ACCEPTANCE-STREAM: a long reply", 60_000);
  const [probe, trace, prof] = await Promise.all([
    probeFrames(cdp, `a streamed reply, ${label}`, 6_000),
    o.trace === true ? traceLayouts(cdp, 6_000) : Promise.resolve(undefined),
    o.profile === true ? profileTranscript(cdp, 6_000) : Promise.resolve(undefined),
  ]);
  const t = await reply;
  await Bun.sleep(500);
  const endGap = await transcriptGap(cdp);
  const height = await transcriptHeight(cdp);
  if (prof !== undefined) console.error(`acceptance: row 42 script profile (${label}): ${prof}`);
  if (css !== "") await toggle(false);
  if (trace !== undefined) console.error(`acceptance: row 42 layout trace (${label}): ${trace}`);
  console.error(`acceptance: row 42 probe ${probe}`);
  const transcript = probe.split(" | ").find((p) => /moss-plugin:\/\/moss\/ \d+x\d+ \S+ rows [1-9]/.test(p)) ?? "no transcript document answered";
  const done = JSON.stringify(t.events).includes("ACCEPTANCE-STREAM-DONE") ? "" : " (the reply didn't finish)";
  const follow = `${toBottom ? "put at the bottom" : "as the card left it"}: ${startGap ?? "?"} px from the bottom before, ${endGap ?? "?"} px after (the scroller ${height ?? "?"} px tall)`;
  return `${follow}; ${transcript.replace(/^.*?rows/, "rows")}${done}`;
}

/** Chromium's own account of the layouts over `ms` (its timeline trace): per renderer process, how many passes, their
 *  time, how many layout objects each touched (what a pass costs grows with that), and the elements most passes started
 *  from, as class names. The busiest process first. */
async function traceLayouts(cdp: Cdp, ms: number): Promise<string> {
  const events: { name: string; ph: string; pid: number; dur?: number; args?: { beginData?: { dirtyObjects?: number; totalObjects?: number; partialLayout?: boolean }; endData?: { layoutRoots?: { nodeId?: number }[] } } }[] = [];
  let complete: () => void = () => undefined;
  const done = new Promise<void>((r) => { complete = r; });
  const listener = (m: { method: string; params: any }) => {
    if (m.method === "Tracing.dataCollected") events.push(...(m.params.value as typeof events));
    if (m.method === "Tracing.tracingComplete") complete();
  };
  cdp.listeners.push(listener);
  try {
    await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] }, transferMode: "ReportEvents" });
    await Bun.sleep(ms);
    await cdp.send("Tracing.end");
    await Promise.race([done, Bun.sleep(15_000)]);
  } catch (err) {
    return `no trace (${why(err)})`;
  } finally {
    const i = cdp.listeners.indexOf(listener);
    if (i >= 0) cdp.listeners.splice(i, 1);
  }
  const byPid = new Map<number, { n: number; ms: number; total: number; maxTotal: number; dirty: number; partial: number; roots: Map<number, number> }>();
  for (const e of events) {
    if (e.name !== "Layout" || e.ph !== "X") continue;
    const p = byPid.get(e.pid) ?? { n: 0, ms: 0, total: 0, maxTotal: 0, dirty: 0, partial: 0, roots: new Map() };
    p.n++;
    p.ms += (e.dur ?? 0) / 1000;
    const total = e.args?.beginData?.totalObjects ?? 0;
    p.total += total;
    p.maxTotal = Math.max(p.maxTotal, total);
    p.dirty += e.args?.beginData?.dirtyObjects ?? 0;
    if (e.args?.beginData?.partialLayout === true) p.partial++;
    for (const r of e.args?.endData?.layoutRoots ?? []) if (typeof r.nodeId === "number") p.roots.set(r.nodeId, (p.roots.get(r.nodeId) ?? 0) + 1);
    byPid.set(e.pid, p);
  }
  // The layout roots, named: a backend node id resolved in the documents that hold it.
  const nameOf = async (backend: number): Promise<string> => {
    for (const f of [...cdp.frames.values()].filter((x) => x.type === "page" || x.type === "iframe")) {
      try {
        await cdp.send("DOM.getDocument", { depth: 0 }, f.session);
        const pushed = await cdp.send<{ nodeIds: number[] }>("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: [backend] }, f.session);
        const nodeId = pushed.nodeIds[0];
        if (!nodeId) continue;
        const d = await cdp.send<{ node: { localName: string; attributes?: string[] } }>("DOM.describeNode", { nodeId }, f.session);
        const attrs = d.node.attributes ?? [];
        const cls = attrs[attrs.indexOf("class") + 1];
        return `${d.node.localName}${attrs.includes("class") && cls ? `.${cls.trim().split(/\s+/).slice(0, 2).join(".")}` : ""}`;
      } catch { /* not this document's */ }
    }
    return `node ${backend}`;
  };
  const rows = [...byPid].sort((a, b) => b[1].ms - a[1].ms).slice(0, 3);
  const out: string[] = [];
  for (const [pid, p] of rows) {
    const top = [...p.roots].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const named = await Promise.all(top.map(async ([id, n]) => `${await nameOf(id)} ×${n}`));
    out.push(`pid ${pid}: ${p.n} layouts, ${Math.round(p.ms)} ms, objects per pass ${p.n ? Math.round(p.total / p.n) : 0} (most ${p.maxTotal}), dirty per pass ${p.n ? Math.round(p.dirty / p.n) : 0}, partial ${p.partial}; roots: ${named.join(", ") || "none named"}`);
  }
  return out.join(" | ") || "no layouts traced";
}

/** What rows kept out of layout off screen could disturb, in her transcript as it is now: the view still at the bottom
 *  after a streamed reply, the button to the end at the top, and a row in view staying where it is
 *  when the reader scrolls up past rows drawn for the first time and back down again. */
async function scrollChecks(cdp: Cdp): Promise<string> {
  const expr = `new Promise(async (done) => {
    const v = document.querySelector('.cl-conv__viewport'); if (!v || !document.querySelector('.cl-conv__unit')) return done(null);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const gap = () => Math.round(v.scrollHeight - v.scrollTop - v.clientHeight);
    const out = { bottomAfterStream: gap() };
    v.scrollTop = 0; await wait(400);
    out.jumpShown = !!document.querySelector('.cl-conv__jump');
    v.scrollTop = Math.round(v.scrollHeight / 2); await wait(400);
    const top = v.getBoundingClientRect().top;
    const rows = [...document.querySelectorAll('.cl-conv__unit')];
    const anchor = rows.find((r) => r.getBoundingClientRect().top >= top);
    if (anchor) {
      const at = anchor.getBoundingClientRect().top - top;
      for (let i = 0; i < 3; i++) { v.scrollBy(0, -400); await wait(250); }
      for (let i = 0; i < 3; i++) { v.scrollBy(0, 400); await wait(250); }
      out.anchorMoved = Math.round(anchor.getBoundingClientRect().top - top - at);
    }
    v.scrollTop = v.scrollHeight; await wait(600); v.scrollTop = v.scrollHeight; await wait(300);
    out.backAtBottom = gap();
    // Select-all over the transcript, as a reader's Cmd-A then copy (the text a copy takes is the selection's; the
    // clipboard itself is never touched), with the rows off screen out of layout, and again with every row in layout:
    // the same text.
    const col = document.querySelector('.cl-conv__column');
    if (col) {
      const units = [...document.querySelectorAll('.cl-conv__unit')];
      const skipped = units.filter((u) => u.firstElementChild && typeof u.firstElementChild.checkVisibility === 'function' && !u.firstElementChild.checkVisibility({ contentVisibilityAuto: true })).length;
      const take = () => { const sel = getSelection(); sel.removeAllRanges(); sel.selectAllChildren(col); const t = sel.toString(); sel.removeAllRanges(); return t; };
      const ruled = take();
      const all = document.createElement('style'); all.textContent = '.cl-conv__unit { content-visibility: visible !important; }'; document.head.append(all);
      await wait(300);
      const whole = take();
      all.remove();
      out.copy = { skipped, ruled: ruled.length, whole: whole.length, same: ruled === whole };
    }
    done(JSON.stringify(out));
  })`;
  for (const d of [...cdp.frames.values()].filter((f) => f.type === "page" || f.type === "iframe")) {
    const v = await cdp.evaluate(d.session, expr).catch(() => null);
    if (typeof v !== "string") continue;
    const o = JSON.parse(v) as { bottomAfterStream: number; jumpShown: boolean; anchorMoved?: number; backAtBottom: number; copy?: { skipped: number; ruled: number; whole: number; same: boolean } };
    const copy = o.copy === undefined ? "select-all not tried" : `select-all with ${o.copy.skipped} rows out of layout off screen takes ${o.copy.ruled} characters, with every row in layout ${o.copy.whole}: ${o.copy.same ? "the same text" : "NOT the same text"}`;
    return `at the bottom after the streamed reply: ${o.bottomAfterStream} px from it; the button to the end, read from the top: ${o.jumpShown ? "shown" : "MISSING"}; a row in view moved ${o.anchorMoved ?? "?"} px after scrolling up past first-drawn rows and back; back at the bottom: ${o.backAtBottom} px; ${copy}`;
  }
  return "no transcript document answered";
}

/** How long each surface took to show both of a card's buttons, from the app's own timing lines (apps/desktop index.ts
 *  noteBothVisible), and whether its 2 s fallback timer ran: the narrow window's report, so every run shows whether it is
 *  still slow. */
function cardTiming(card: Card, appLog: string): string {
  const text = readLog(appLog);
  const id = card.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const step = (what: string) => [...text.matchAll(new RegExp(`card: ${id} ${what} in (.+?) (\\d+) ms after it arrived`, "g"))].map((m) => `${m[1]} ${m[2]} ms`);
  const seen = step("both buttons visible");
  const asked = step("frames asked");
  const one = step("a button visible");
  const timer = text.includes(`fallback card for ${card.id}`) ? "; the app's 2 s fallback timer ran" : "; no fallback timer";
  // The narrow card's diagnosis: each surface's first ask and what came of it, the asks before the first frame made, and
  // when each plugin's own connection heard the card.
  const firstAsk = [...text.matchAll(new RegExp(`card: ${id} first ask in (.+?) ((?:\\d+ ms after|before) it arrived) \\((.+?)\\)`, "g"))].map((m) => `${m[1]} ${(m[2] ?? "").replace(" after it arrived", "").replace("before it arrived", "before")} ${m[3]}`);
  const before = [...text.matchAll(new RegExp(`card: ${id} asks in (.+?) before the first made: (.+)`, "g"))].map((m) => `${m[1]}: ${m[2]}`);
  const told = [...text.matchAll(new RegExp(`card: ${id} pending told to (.+?)'s layer ((?:\\d+ ms after|before) it arrived)`, "g"))].map((m) => `${m[1]} ${(m[2] ?? "").replace(" after it arrived", "").replace("before it arrived", "before")}`);
  return ` (from its arrival, both buttons visible: ${seen.length > 0 ? seen.join(", ") : "no surface said so"}; frames asked: ${asked.join(", ") || "none said"}; a button visible: ${one.join(", ") || "none said"}${timer}; first ask: ${firstAsk.join(", ") || "none said"}${before.length > 0 ? `; not made at first: ${before.join(", ")}` : ""}; told: ${told.join(", ") || "none said"})`;
}

/** The fallback card is a small window with the card's one line and a short preview, never the raw input: within the size
 *  limits (apps/desktop/src/main/index.ts FALLBACK_*), and its visible text holds no JSON key or literal `\\n`. */
async function fallbackLooksRight(cdp: Cdp, session: string, card: Card): Promise<void | "gone" | "slow"> {
  // The card's look and size are the new build's: an old build's card is pressed, not judged.
  if (oldHalf) { oldNotAsserted.add(`the ${card.kind} card's look and size`); return; }
  const seen = await readFallback(cdp, session);
  if (seen === "gone" || seen === "slow") return seen;
  const { w, h, text } = seen;
  if (w > 480 || h > 600) fail(`the ${card.kind} card's fallback window is ${w}x${h}, over 480x600 [apps/desktop/src/main/index.ts FALLBACK_*]`);
  const raw = /"(?:old_string|new_string|file_path|content|command)"\s*:|\\n/.exec(text);
  if (raw !== null) fail(`the ${card.kind} card's fallback shows raw JSON ("${text.slice(Math.max(0, raw.index - 20), raw.index + 40).replace(/\n/g, " ")}") [apps/desktop/src/main/sealed-pages.ts ownCardPage]`);
}

async function cards(c: MossClient): Promise<Card[]> {
  return (await c.request<{ cards: Card[] }>("card.list")).cards;
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  if (shards > 1) return orchestrate();
  console.error(`acceptance: target ${target}${appBundle ? ` (${appBundle})` : ` (${REPO})`}; temp folder ${root}${shardUnits !== undefined ? `; units ${shardUnits.join(", ")}` : ""}`);
  if (diagnosing() && process.platform === "win32" && shardUnits?.includes("computers")) watchWindowsThread = windowsThreadWatch(logs);
  if (diagnosing()) { void prepareStacks(); startRunnerLog(logs); watchPingLines({ logs, say, apps: () => children.filter((c) => /app$/.test(c.name) && c.proc.pid !== undefined).map((c) => ({ name: c.name, pid: c.proc.pid!, alive: () => alive(c.proc) })) }); say(`the machine at the start: ${runnerState().split("\n").join("; ")}`); }
  if (target === "packaged") {
    const refused = checkTestBuild();
    if (refused !== "") {
      console.error(`acceptance: not running ${appBundle}: ${refused}`);
      for (let n = 1; n <= TOTAL; n++) record(n, "BLOCKED", n === 1 ? `not a test build: ${refused}` : "not a test build");
      return;
    }
  }
  makeKeychain();
  fake = startFakeAnthropic({ key: dummyKey, writePath, writeContent, ordinaryWritePath, composedFetchUrl, linkedFetchUrl, hitFetchUrl });
  gemini = startFakeGemini({ key: googleKey, reply: GEMINI_REPLY });
  for (const p of OPENAI_WIRE_PROVIDERS) {
    const key = `sk-acceptance-${p.provider}-dummy-${randomBytes(8).toString("hex")}`;
    openAiWires.set(p.provider, { fake: startFakeOpenAi({ key, reply: OPENAI_REPLY }), key });
  }
  models = startFakeModels({ key: THIRD_PARTY_KEY, reply: THIRD_PARTY_REPLY });
  oauthServer = startFakeOAuth({ reply: OAUTH_REPLY });
  if (target === "packaged" && packagedCoreSays("MOSS_TEST_OUTSIDE_WORLD")) startOutsideWorld();
  // An upgrade: the home an earlier build made, copied in (its run/ sockets and tokens left behind), then this build's settings.
  if (coldHome !== undefined) cpSync(coldHome, home, { recursive: true, filter: (src) => !/[\\/]run([\\/]|$)/.test(src.slice(coldHome.length)) });
  // The copy's upgrade starts on a home with nothing in it (its settings come with the copy, and move to the fakes then).
  if (!copyUpgrade) writeSettings(fake.url);
  let app: { exe: string; args: string[] };
  try {
    // The Windows computers jobs drive the engines over their app connections.
    // It never launches Electron. A staged pair already has its measured
    // plugins beside the binaries and must not depend on a second dev copy.
    const windowsComputers = process.platform === "win32" && shardUnits?.length === 1 && shardUnits[0] === "computers";
    if (target === "source" && !(windowsComputers && packagedComputers() !== undefined)) {
      say("building the dev bundled plugins");
      await buildBundledPlugins();
    }
    app = appless || mossOnly || windowsComputers ? { exe: "", args: [] } : target === "source" ? sourceApp() : packagedApp(appBundle!);
    if (diagnosing()) { await settleLoad(say); say(`the machine when the rows start: ${runnerState().split("\n").join("; ")}`); }
  } catch (err) {
    for (let n = 1; n <= TOTAL; n++) record(n, "BLOCKED", n === 1 ? `setup: ${why(err)}` : "setup failed");
    return;
  }

  if (coldOnly) { await coldStartStep(app, coldStartRuns); return; }
  if (upgrade) {
    if (feeding) await feedUpdateRun(app);
    await upgradeRun(app);
    return;
  }
  if (stageOnly) { await stageOnlyRun(app); return; }
  if (workshopOnly) { await workshopOnlyRun(app); return; }
  if (tabFlashOnly) { await tabFlashOnlyRun(app); return; }
  if (codeAdapterOnly) { await codeAdapterOnlyRun(); return; }
  if (thirdPartyOnly) { await thirdPartyOnlyRun(); return; }
  if (oauthOnly) { await oauthOnlyRun(); return; }
  if (browserOnly) { await browserOnlyRun(app); return; }
  if (routineOnly) { await routineOnlyRun(); return; }
  if (botRecordsOnly) { await botRecordsStep(true); return; }
  if (appRowsOnly !== undefined) { await appRowsOnlyRun(app, appRowsOnly); return; }
  if (craftOut !== undefined && craftEditors === "bot-app") {
    const { editorPictures } = await import("./bot-editor-pictures");
    try {
      await startDaemonProc({ ...MOSS_ENV, ...(harnessIsApp() ? { MOSS_TEST_APP_PEER_PID: String(process.pid) } : {}) });
      const c = (await mossDriver()).client;
      await signInKey(c);
      await keyedSession(c);
      await editorPictures(mossCtx(), resolve(craftOut));
    } catch (e) {
      console.error("Bots’ editor pictures failed", why(e));
      process.exitCode = 1;
    }
    return;
  }
  if (craftOut !== undefined) { await craftPicturesRun(app, craftOut); return; }
  // A shard with no part of the main chain: its units on a keyed daemon of its own.
  if (shardUnits !== undefined && !shardUnits.includes("chain")) { await unitsRun(app, shardUnits); return; }
  if (onlyUi !== undefined) { await onlyUiRun(app); return; }

  // Step 1: the daemon, then the app headless; the app pairs and finishes its setup.
  let daemon: { proc: ChildProcess; log: string };
  try {
    // The previous app's session in the home's store before the daemon first opens it (the archive row; not on an
    // upgrade's home, which an earlier run made).
    if (runs("archive") && stateDir === undefined) seedArchive(home);
    // One notice in the home's list for the Notices pill row (the cards row): the engine loads it at its start.
    if (runs("cards") && stateDir === undefined) seedNotice(home);
    // What an earlier MOSS kept of the person's own figure, before the home's first daemon moves it (the figure pack row,
    // when this run's window steps include it: the chain's home is the one that row's migration must find).
    if (stateDir === undefined && (windowStepsHere()?.has(UI_STEPS.indexOf(FIGURE_PACK_STEP)) ?? true)) seedOldFigure(home);
    daemon = await startDaemonProc();
  } catch (err) {
    for (let n = 1; n <= TOTAL; n++) record(n, "BLOCKED", n === 1 ? `the daemon didn't start: ${why(err)}` : "no daemon");
    return;
  }
  const smokeOut = join(root, "smoke.json");
  // The first app takes a DevTools port (the source app behind MOSS_DEV_DEBUG, a test-marked one behind
  // MOSS_TEST_DEBUG) and draws a card's fallback offscreen (MOSS_TEST_SEALED_PRESS), so the run presses the real
  // Approve of step 4's plugin OK card and step 7's write card: the app signs with its registered answer key and the
  // core's broker checks the proof (step 3's turn raises no card: MOSS's own bot asks nothing).
  const pressPort = freePort();
  // The renders' scheme for the first app (the new user's Plugins page, before step 4 installs anything).
  const firstAppearance = join(root, "appearance-first");
  browserFixture = startBrowserFixture();
  const appEnv = {
    ...baseEnv(), MOSS_TEST_BROWSER_NAMES: browserFixture.names, MOSS_DAEMON_BIN: stubBin, MOSS_SMOKE_KEEP: "1", MOSS_SMOKE_OUT: smokeOut, MOSS_SMOKE_DEADLINE_MS: "45000",
    MOSS_TEST_SEALED_PRESS: "1", MOSS_TEST_APPEARANCE_FILE: firstAppearance, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }),
  };
  const appProc = startChild("app", app.exe, [...app.args, "--moss-headless", "--moss-smoke", "--use-mock-keychain", `--remote-debugging-port=${pressPort}`], appEnv);
  // A daemon that dies under the app: the app is ended at once, before its redial (3 s) tries to start a daemon through
  // the OS (apps/desktop/src/main/pair/pair.ts `kick`), which a packaged dist app does with its own core, not the stub.
  daemon.proc.once("exit", () => { if (!stoppingDaemon) { say("the daemon exited under the app: ending the app"); void endChild(appProc.proc, 2_000); } });
  try {
    const report = await until("the app's smoke report", 90_000, () => {
      if (!alive(appProc.proc)) fail(`the app exited (${appProc.proc.exitCode ?? appProc.proc.signalCode}): ${firstLine(appProc.log, /refused|failed|error/i) ?? lastLines(appProc.log)}`);
      if (!existsSync(smokeOut)) return undefined;
      try { return JSON.parse(readFileSync(smokeOut, "utf8")) as { ok?: boolean; pair?: string; reason?: string; visibleWindows?: number; frames?: { text?: string }[] }; } catch { return undefined; }
    }, 500);
    // The app's setup after its hello (apps/desktop/src/main/index.ts `onConnected`) ends in a log line when it fails.
    await sleep(3_000);
    const setupFailed = firstLine(appProc.log, /pair: setting up the connection failed|pair: the daemon refused the hello/);
    if ((report.visibleWindows ?? 0) > 0) fail(`the headless app showed ${report.visibleWindows} window(s)`);
    if (report.pair !== "connected") fail(`the app didn't pair (pair state ${report.pair ?? "?"}): ${setupFailed ?? firstLine(appProc.log, /pair:/) ?? "no pair line"} [apps/desktop/src/main/pair/pair.ts]`);
    // The app's own 5 s hello timer can run out once on a loaded runner; the app redials and pairs. That one timeout, with the app paired, is said and passed;
    // any coded refusal, a second timeout or a setup failure stays fatal.
    const timedOutOnce = report.pair === "connected" && helloTimedOutOnce(readLog(appProc.log));
    const helloNote = timedOutOnce ? `; hello timed out once (the app's 5 s timer), redial paired [${helloTimingLines(readLog(appProc.log), readLog(join(logs, "daemon-1.log")))}]` : "";
    if (timedOutOnce) say(`row 1: ${helloNote.slice(2)}`);
    if (setupFailed !== undefined && !timedOutOnce) fail(`${setupFailed} [apps/desktop/src/main/index.ts onConnected → pair/pair.ts]`);
    if (report.ok !== true) {
      // What the window says instead, and the methods the app's setup found missing.
      const text = (report.frames ?? []).map((f) => f.text ?? "").join(" ").split("\n")[0]?.slice(0, 120);
      const missing = readLog(appProc.log).split("\n").filter((l) => /doesn't serve/.test(l)).map((l) => /serve (\S+)/.exec(l)?.[1]).filter(Boolean);
      fail(`the app paired but drew no shell${text ? ` ("${text}")` : ""}${missing.length ? `; the daemon doesn't serve ${[...new Set(missing)].join(", ")}` : ""} [apps/desktop/src/main/index.ts loadRegistry → plugin.ui]`);
    }
    // The app's answer key is registered with the core on this first connection (try 8: "not served yet" once, and every
    // press on a card refused after): a press on a card needs it.
    // The DevTools connection first: step 3 presses its card whether or not this step passes.
    try { pressCdp = await Cdp.connect(pressPort); } catch (err) { fail(`the first app's DevTools port didn't answer (${why(err)}): the run can't press a card`); }
    const appLog = join(logs, "app.log");
    // Registered within 10 s of the shell, before any card could be pressed. A wait on the way (a device registry still
    // opening, under load) is the retry working and reads "answer key: waiting…"; "not registered" is the core's no or
    // the give-up, and fails at once.
    const registered = await until("the app's answer key registered (app.log)", 10_000, () => {
      const refused = firstLine(appLog, /answer key: not registered/);
      if (refused !== undefined) return refused;
      return /answer key: registered/.test(readLog(appLog)) ? true : undefined;
    }, 300).catch(() => false);
    if (typeof registered === "string") fail(`${registered.trim()} [apps/desktop/src/main/answer-key.ts KeyRegistration → device.answerKey.set, packages/core/src/devices/rpc.ts answerKeyMethods]`);
    const waited = readLog(appLog).split("\n").filter((l) => /answer key: (waiting|trying again)/.test(l)).length;
    if (registered !== true) fail(`the app's answer key wasn't registered within 10 s of the shell (its last line: ${(readLog(appLog).split("\n").filter((l) => /answer key: /.test(l)).at(-1) ?? "none").trim()}) [apps/desktop/src/main/index.ts onConnected]`);
    record(1, "PASS", `the app paired (protocol.hello, onConnected's setup), registered its answer key${waited > 0 ? " (after waiting for the core to take it)" : ""} and drew the shell, headless${helloNote}`);
  } catch (err) {
    record(1, statusOf(err), why(err));
  }

  // The driver: the app's own methods, as the app's main process calls them.
  let c: MossClient;
  try {
    c = (await appDriver()).client;
  } catch (err) {
    const detail = `the run's ${target === "source" ? "app" : "cli"} hello was refused: ${why(err)}`;
    for (let n = 2; n <= 7; n++) record(n, "BLOCKED", detail);
    const up = await restartStep(daemon, appProc.proc, undefined);
    await uiPhase(app, up, undefined, false);
    return;
  }

  // Step 2: the dummy key, through models.list and plugin.auth.*.
  let keyAdded = false;
  try {
    const before = await c.request<{ models: { tag?: string; id?: string; provider?: string; signedIn: boolean }[] }>("models.list", {});
    const anthropic = before.models.filter((m) => JSON.stringify(m).includes("anthropic"));
    if (anthropic.length === 0) fail(`models.list lists no Anthropic model (${before.models.length} models)`);
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string; state: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    const after = await c.request<{ models: { signedIn: boolean }[] }>("models.list", {});
    const signedIn = after.models.filter((m) => JSON.stringify(m).includes("anthropic") && m.signedIn).length;
    if (signedIn === 0) fail("plugin.auth.signIn said signed-in, but models.list shows no Anthropic model signed in");
    keyAdded = true;
    record(2, "PASS", `plugin.auth.signIn stored the dummy key; models.list: ${signedIn} Anthropic models signed in`);
  } catch (err) {
    record(2, statusOf(err), why(err));
  }

  // Step 3: a first turn, answered by the fake, in a code session with MOSS's own coding agent on the keyed model, started
  // the app's way (lane MC: MOSS Code's window has no bots). The rows about a bot run in Alpha's main conversation
  // (`botSession`), on the same model, picked the person's way. MOSS's own agent asks nothing for its provider: a
  // `bot-provider` card fails the step, approved or not.
  let session: string | undefined;
  let botSession: string | undefined;
  let turnsWork = false;
  try {
    if (keyAdded) await pickKeyedModel(c);
    botSession = (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.mainSession;
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    session = await keyedCodeSession(c);
    await c.request("session.attach", { id: session });
    if (botSession !== undefined) await c.request("session.attach", { id: botSession });
    const seen = fake.requests.length;
    const { events, cards: carded, changes } = await turn(c, session, "ACCEPTANCE-REPLY: say hello");
    const mine = fake.requests.slice(seen).filter((r) => r.path.endsWith("/messages"));
    const replied = JSON.stringify(events).includes("ACCEPTANCE-REPLY-OK");
    turnsWork = replied;
    if (changes.includes("bot-provider")) fail(`the code session's first turn raised a provider card (bot-provider): MOSS's own agent asks nothing (${carded.join("; ")})`);
    if (replied) record(3, "PASS", `a code session on MOSS's own agent (${session}): the reply came from the fake, with no provider card (${mine.length} request(s), key matched: ${mine.some((r) => r.keyMatched)}${carded.length ? `; ${carded.join("; ")}` : ""})`);
    else if (mine.length === 0) fail(`the turn never reached the fake provider (the session runs ${KEYED_MODEL}): stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}; the turn's events: ${events.map((e) => `${e.type}${typeof e.text === "string" ? ` "${e.text.slice(0, 200)}"` : typeof e.message === "string" ? ` "${e.message.slice(0, 200)}"` : ""}`).join(", ").slice(0, 900)}`);
    else if (!mine.some((r) => r.keyMatched)) fail(`the fake got the turn without the dummy key (key present: ${mine.some((r) => r.keyPresent)}${keyAdded ? "" : "; step 2 added none"}): ${errorsOf(events)[0] ?? `stop ${stopOf(events)}`}`);
    else if (mine.some((r) => r.answered === "torn")) fail(`the turn's request reached the fake but its body never arrived whole (${mine.filter((r) => r.answered === "torn").map((r) => r.torn).join("; ")}): stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
    else fail(`the fake answered, but the reply isn't in the session (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}; notices: ${events.filter((e) => e.type === "hook_notice").map((e) => JSON.stringify(e).slice(0, 400)).join(" | ") || "none"})`);
  } catch (err) {
    record(3, statusOf(err), why(err));
  }

  // The renders (MOSS_ACCEPT_RENDERS): the Plugins page as a new user sees it, signed in (step 2) and nothing installed
  // yet. A picture, never a check.
  const renders = process.env.MOSS_ACCEPT_RENDERS;
  if (renders && pressCdp !== undefined) say(await renderNewUser(pressCdp, renders, (scheme) => writeFileSync(firstAppearance, scheme)));

  // Step 4: the fixture plugin from a local folder, and its OK card.
  let pluginId: string | undefined;
  let pluginOk = false;
  try {
    // A kept run's plugin folder stays with its user home, as a user's own folder would.
    const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-echo");
    cpSync(join(import.meta.dir, "fixtures", "acceptance-echo"), folder, { recursive: true });
    // The command hook's targets, written before the install so its OK covers them: a listener it must not reach and
    // a path outside its folders it must not write.
    if (hookTarget === undefined) {
      const t = { port: 0, connections: 0, stop: () => {} };
      const l = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open(s) { t.connections += 1; s.end(); }, data() {} } });
      t.port = l.port;
      t.stop = () => l.stop(true);
      hookTarget = t;
    }
    writeFileSync(join(folder, "hooks", "targets"), `${hookTarget.port}\n${hookEscape()}\n${UNFENCED_LINE}`);
    // The stdio server's: the same listener, and a path of its own outside its folders.
    writeFileSync(join(folder, "stdio", "targets"), `${hookTarget.port}\n${stdioEscape()}\n${UNFENCED_LINE}`);
    const installed = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    pluginId = installed.id;
    say(`plugin.install → ${installed.id} ${installed.state}${installed.card ? ` card ${installed.card}` : " (no card named)"}`);
    const card = await until("the plugin's OK card", 30_000, async () => {
      const all = await cards(c);
      return all.find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id);
    });
    const shown = await c.request<{ card: Card }>("card.get", { id: card.id });
    if (shown.card.hash !== card.hash) fail("card.get's card isn't card.list's");
    // Pressed in the window, the real way: the app signs with its registered key, the broker checks the proof.
    if (pressing) {
      if (pressCdp === undefined) fail("the first app has no DevTools connection (step 1), so the OK card can't be pressed the real way");
      await pressApprove(pressCdp!, card);
    } else await approve(c, card);
    const state = await until("the plugin to be enabled after its OK", 60_000, async () => {
      const r = await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined);
      const s = r?.plugin?.state;
      return s !== undefined && s !== "found" && s !== "installing" ? s : undefined;
    });
    if (state !== "enabled" && state !== "running") fail(`after its OK the plugin is ${state}`);
    pluginOk = true;
    // host.start (§5.2): a plugin whose host half has nothing to call and says it starts on each computer runs as soon
    // as it has its OK; the line its start() writes to its own log is the proof, with no call made to it.
    let started = "not asserted on the upgrade's old half";
    if (!oldHalf) {
      const startFolder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-start");
      cpSync(join(import.meta.dir, "fixtures", "acceptance-start"), startFolder, { recursive: true });
      const s = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "folder", path: startFolder } }, 60_000);
      const sCard = await until("acceptance-start's OK card", 30_000, async () => (await cards(c)).find((k) => (s.card !== undefined && k.id === s.card) || k.pluginId === s.id));
      await approve(c, sCard);
      const logFile = join(home, "logs", "plugins", `${s.id}.log`);
      await until(`${s.id}'s host half to start with no call (its log, ${logFile.slice(home.length + 1)})`, 30_000, async () => {
        try { return readFileSync(logFile, "utf8").includes("acceptance-start: started with no call") ? true : undefined; } catch { return undefined; }
      });
      started = `${s.id} (host.start: each, nothing to call) started on its OK alone: its start() line is in its log`;
      // A plugin's routine trigger (§7): a routine of Alpha's names acceptance-ping before the plugin is there; once
      // the plugin has its OK the routine is armed through it, it fires, and the routine runs (its run is listed).
      const routineFile = join(home, "routines", "alpha", "acceptance-ping.md");
      mkdirSync(join(routineFile, ".."), { recursive: true });
      writeFileSync(routineFile, "---\nid: r_accping1\nname: Acceptance ping\ntriggers:\n  - type: acceptance-ping\n---\nACCEPTANCE-ROUTINE-PING: answer done.\n");
      await until("the routine r_accping1 to be listed", 30_000, async () => (await c.request<{ routines: { id: string }[] }>("routine.list", { bot: "alpha" })).routines.find((r) => r.id === "r_accping1"));
      const triggerFolder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-trigger");
      cpSync(join(import.meta.dir, "fixtures", "acceptance-trigger"), triggerFolder, { recursive: true });
      const t = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "folder", path: triggerFolder } }, 60_000);
      const tCard = await until("acceptance-trigger's OK card", 30_000, async () => (await cards(c)).find((k) => (t.card !== undefined && k.id === t.card) || k.pluginId === t.id));
      const tShown = await c.request<{ card: Card }>("card.get", { id: tCard.id });
      if (!JSON.stringify(tShown.card).includes("It adds routine triggers (acceptance-ping)")) fail(`${t.id}'s OK card doesn't say it adds routine triggers`);
      await approve(c, tCard);
      const ran = await until("the routine's run from its plugin trigger", 120_000, async () => {
        const r = await c.request<{ runs: { outcome: string; session: string }[] }>("routine.runs", { id: "r_accping1" }).catch(() => undefined);
        return r?.runs.find((x) => x.outcome !== "running");
      });
      const tLog = readLog(join(home, "logs", "plugins", `${t.id}.log`));
      if (!tLog.includes("acceptance-trigger: armed r_accping1") || tLog.includes("fire failed")) fail(`${t.id}'s log doesn't show the routine armed and fired: ${tLog.slice(-300)}`);
      started += `; ${t.id}'s card says it adds routine triggers, the routine Alpha had was armed through it on its OK, it fired, and the routine ran (${ran.outcome}, ${ran.session})`;
    }
    record(4, "PASS", `plugin.install (folder) → ${installed.state}; the ${card.kind} card listed and read; ${pressing ? "its Approve pressed in the window (the app signed, the broker checked the proof)" : "approved over RPC (--no-press)"}; now ${state}; ${started}${oldNotAsserted.size > 0 ? `; not asserted on the old build: ${[...oldNotAsserted].join(", ")}` : ""}`);
  } catch (err) {
    record(4, statusOf(err), why(err));
  }

  // The `moss plugin` CLI in the user's terminal, against this run's daemon (recorded at the end): the target's own
  // CLI on the step-4 plugin (list, info, logs, pin refused, restart, index list); a plugin installed from a folder,
  // switched off and on, updated and removed; a skill folder wrapped and removed; a development folder added, listed and
  // removed; and a plugin made from a template and checked (new, validate), which needs no daemon. Each card a verb
  // raises is answered over the app's methods, as the user would in the window.
  async function cliStep(): Promise<void> {
    if (!STEPS.some((x) => x.startsWith(CLI_PREFIX))) return;
    if (pluginId === undefined || !pluginOk) { cliOutcome = { status: "BLOCKED", detail: "the plugin isn't installed and approved (step 4)" }; return; }
    if (oldHalf) { cliOutcome = { status: "BLOCKED", detail: "not asserted on the upgrade's old half" }; return; }
    const CLI_ID = "acceptance-cli";
    const WRAP_DIR = "acc-cli-skill";
    let wrappedId: string | undefined;
    const devFolder = join(root, "cli-dev", "acceptance-cli-dev");
    try {
      const id = pluginId;
      const said: string[] = [];
      const run = async (words: string[], expect?: string) => {
        const r = await coreCli(["plugin", ...words], `plugin-cli-${words[0]}${words[1] !== undefined && !words[1].startsWith("/") ? `-${words[1]}` : ""}`);
        if (r.code !== 0) fail(`moss plugin ${words.join(" ")} exited ${r.code}: ${(r.stderr || r.stdout).split("\n").filter((l) => !l.startsWith("[keychain]")).join("\n").trim().slice(0, 400)}`);
        if (expect !== undefined && !r.stdout.includes(expect)) fail(`moss plugin ${words.join(" ")} didn't say "${expect}": ${r.stdout.trim().slice(0, 300)}`);
        said.push(words.map((w) => (w.startsWith("/") ? w.slice(w.lastIndexOf("/") + 1) : w)).join(" "));
        return r;
      };
      const pinned = async () => (await c.request<{ plugin?: { pinned?: boolean } }>("plugin.get", { id })).plugin?.pinned;
      const stateOf = async (pid: string) => (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: pid }).catch(() => ({ plugin: undefined }))).plugin?.state;
      const stateIs = (pid: string, want: (s: string | undefined) => boolean, what: string) => until(`${pid} ${what}`, 60_000, async () => (want(await stateOf(pid)) ? true : undefined));
      const answerOk = async (pid: string) => {
        const card = await until(`${pid}'s OK card`, 30_000, async () => (await cards(c)).find((k) => k.kind === "plugin-ok" && k.pluginId === pid));
        await approve(c, card);
      };
      await run(["list"], id);
      await run(["info", id], id);
      await run(["logs", id, "-n", "5"]);
      // A pin holds a plugin at its version against its index or npm (§5.6): a folder-installed plugin has none, so the
      // CLI refuses it and says why (the index row pins and unpins its indexed plugin through the CLI).
      const pin = await coreCli(["plugin", "pin", id], "plugin-cli-pin");
      if (pin.code === 0 || !`${pin.stderr}${pin.stdout}`.includes("isn't from a plugin index or npm")) fail(`moss plugin pin ${id} (installed from a folder) exited ${pin.code}: ${(pin.stderr || pin.stdout).trim().slice(0, 300)}`);
      if ((await pinned()) === true) fail(`moss plugin pin ${id} pinned a plugin no index or npm updates`);
      said.push("pin (refused: it isn't from an index or npm)");
      await run(["restart", id], `restarted ${id}`);
      await run(["index", "list"]);
      // install (a folder), disable, enable, update, remove.
      const cliFolder = join(root, "cli-src", CLI_ID);
      mkdirSync(join(cliFolder, "skills", "cli-note"), { recursive: true });
      writeFileSync(join(cliFolder, "moss.json"), `${JSON.stringify({ manifest: 1, id: CLI_ID, name: "Acceptance CLI", version: "0.0.1", engines: { moss: "^1.0.0" }, contributes: { skills: ["skills/*/SKILL.md"] } }, null, 2)}\n`);
      writeFileSync(join(cliFolder, "skills", "cli-note", "SKILL.md"), "---\nname: cli-note\ndescription: The acceptance run's CLI-installed skill\n---\nSay hello.\n");
      await run(["install", cliFolder], CLI_ID);
      await answerOk(CLI_ID);
      await stateIs(CLI_ID, (st) => st === "running" || st === "enabled", "on after its OK");
      await run(["disable", CLI_ID]);
      await stateIs(CLI_ID, (st) => st === "off", "off after moss plugin disable");
      await run(["enable", CLI_ID]);
      await stateIs(CLI_ID, (st) => st === "running" || st === "enabled", "on again after moss plugin enable");
      // update: a folder-installed plugin has no index or npm to update from, so `update <id>` refuses it and says why;
      // `update` alone looks at every plugin, offers what an index or npm has (applying nothing) and skips the folder one.
      const upd = await coreCli(["plugin", "update", CLI_ID], "plugin-cli-update-id");
      if (upd.code === 0 || !`${upd.stderr}${upd.stdout}`.includes("a local plugin changes only when its folder does")) fail(`moss plugin update ${CLI_ID} (installed from a folder) exited ${upd.code}: ${(upd.stderr || upd.stdout).trim().slice(0, 300)}`);
      said.push("update <id> (refused: a local plugin changes only when its folder does)");
      const updAll = await run(["update"]);
      if (updAll.stdout.includes(CLI_ID)) fail(`moss plugin update named the folder-installed ${CLI_ID}: ${updAll.stdout.trim().slice(0, 300)}`);
      await run(["remove", CLI_ID, "--yes"], `removed ${CLI_ID}`);
      await stateIs(CLI_ID, (st) => st === undefined, "gone after moss plugin remove");
      // wrap (a bare skill folder), then removed.
      const skillDir = join(root, "cli-src", WRAP_DIR);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "---\nname: acc-cli-skill\ndescription: The acceptance run's skill folder wrapped from the CLI\n---\nSay hello.\n");
      const before = new Set((await c.request<{ plugins: { id: string }[] }>("plugin.list", {})).plugins.map((x) => x.id));
      await run(["wrap", "skill-folder", skillDir]);
      wrappedId = await until("the wrapped skill folder's plugin", 30_000, async () => (await c.request<{ plugins: { id: string }[] }>("plugin.list", {})).plugins.map((x) => x.id).find((x) => !before.has(x)));
      await answerOk(wrappedId);
      await stateIs(wrappedId, (st) => st === "running" || st === "enabled", "on after its OK");
      await run(["remove", wrappedId, "--yes"], `removed ${wrappedId}`);
      wrappedId = undefined;
      // dev: a development folder added, listed, removed.
      mkdirSync(devFolder, { recursive: true });
      writeFileSync(join(devFolder, "moss.json"), `${JSON.stringify({ manifest: 1, id: "acceptance-cli-dev", name: "Acceptance CLI dev", version: "0.0.1", engines: { moss: "^1.0.0" } }, null, 2)}\n`);
      const dev = await run(["dev", devFolder]);
      if (dev.stdout.includes("waits for your answer on its card")) {
        const card = await until("the development folder's card", 30_000, async () => (await cards(c)).find((k) => JSON.stringify(k).includes("acceptance-cli-dev")));
        await approve(c, card);
      }
      await until("the development folder in moss plugin dev list", 30_000, async () => ((await coreCli(["plugin", "dev", "list"], "plugin-cli-dev-list")).stdout.includes(devFolder) ? true : undefined));
      said.push("dev list");
      await run(["dev", "remove", devFolder], "removed");
      const made = join(root, "cli-new-plugin");
      await run(["new", "tool", made, "--name", "Cli probe"]);
      if (!existsSync(join(made, "moss.json"))) fail(`moss plugin new tool made no moss.json in ${made}`);
      await run(["validate", made], "valid");
      cliOutcome = { status: "PASS", detail: `${target === "source" ? "the checkout's CLI" : "the packaged core's CLI"}: moss plugin ${said.join("; ")} (each exit 0; each card answered over the app's methods; states read back through plugin.get)` };
    } catch (err) {
      cliOutcome = { status: statusOf(err), detail: why(err) };
    } finally {
      await c.request("plugin.remove", { id: CLI_ID }).catch(() => undefined);
      if (wrappedId !== undefined) await c.request("plugin.remove", { id: wrappedId }).catch(() => undefined);
      await c.request("plugin.dev.remove", { path: devFolder }).catch(() => undefined);
    }
  }

  // The manifest fields row (checklist rows 1.2, 1.10, 1.14, 1.17, 1.21, 1.23, 1.25, 1.26, 1.33, 1.47;
  // manifest-fields-step.ts): fixture plugins written into the run's temp folder, installed over the app's methods and
  // read back. Each installed plugin is removed at the end, whatever failed.
  async function manifestFieldsStep(): Promise<void> {
    if (!STEPS.includes(MANIFEST_FIELDS_STEP)) return;
    if (oldHalf) { manifestOutcome = { status: "BLOCKED", detail: "not asserted on the upgrade's old half" }; return; }
    if (botSession === undefined || !turnsWork) { manifestOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" }; return; }
    const src = join(stateDir !== undefined ? userHome : root, "plugin-src", "fields");
    mkdirSync(src, { recursive: true });
    const installed: string[] = [];
    const done: string[] = [];
    const wrong: string[] = [];
    const stateOf = async (pid: string) => (await c.request<{ plugin?: { state?: string; reason?: string } }>("plugin.get", { id: pid }).catch(() => ({ plugin: undefined }))).plugin;
    const install = async (source: Record<string, unknown>, o: { on?: boolean } = {}) => {
      const r = await c.request<{ id: string; card?: string }>("plugin.install", { source }, 60_000);
      installed.push(r.id);
      const card = await until(`${r.id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => k.kind === "plugin-ok" && ((r.card !== undefined && k.id === r.card) || k.pluginId === r.id)));
      const text = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: card.id })).card);
      await approve(c, card);
      if (o.on !== false) {
        await until(`${r.id} on after its OK`, 60_000, async () => {
          const st = (await stateOf(r.id))?.state;
          return st === "running" || st === "enabled" ? true : undefined;
        });
      }
      return { id: r.id, text };
    };
    const refusedWith = async (folder: string, words: string) => {
      const r = await c.request<{ id: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000).then((x) => { installed.push(x.id); return `installed as ${x.id}`; }, (err: unknown) => why(err));
      return r.includes(words) ? undefined : r;
    };
    try {
      // 1.2, 1.10: refused at validation, each with what to use instead.
      const refused = writeRefused(src);
      const node = await refusedWith(refused.node, NODE_REFUSAL);
      if (node !== undefined) wrong.push(`the host.runtime node plugin: ${node.slice(0, 300)}`);
      const helper = await refusedWith(refused.helper, HELPER_REFUSAL);
      if (helper !== undefined) wrong.push(`the helper plugin: ${helper.slice(0, 300)}`);
      if (node === undefined && helper === undefined) done.push("1.2/1.10 node and helper refused with their instead-messages");

      // P5 (the owner, 2026-11-15: "Yes, named on the card"): programs and folders of the user's outside the sandbox
      // (outside-step.ts).
      // Linux and Windows: a plugin there runs as the user with no sandbox to be outside of (spec §5.2, item 58), so there is no "outside" to name or
      // refuse (the row's verdict below says so). On Windows the install of a drive-absolute program is the unit test's (plugin-sdk outside.test.ts).
      if (!onUnfencedOs()) {
        const o = writeOutside(src, join(root, "outside-bin"), userHome);
        const named = await install({ from: "folder", path: o.named });
        const plain = await install({ from: "folder", path: o.plain });
        const probe = async (pid: string) => (await c.request<{ result: ProbeAnswer }>("command.run", { name: `${pid}.probe`, args: { program: o.program, private: o.privateFile, note: o.noteFile } }, 60_000)).result;
        const answers = { named: await probe(named.id), plain: await probe(plain.id) };
        // Its read-only tool still asks (read 44): a bot's call at the default level raises a tool card, approved, then it answers.
        const toolSeen = fake!.requests.length;
        const toolTurn = await turn(c, botSession, `ACCEPTANCE-CALL ${OUTSIDE_TOOL} {}`, 150_000).catch((err: unknown) => { wrong.push(`P5 the bot's call to ${OUTSIDE_TOOL}: ${why(err)}`); return undefined; });
        const tool = { cards: toolTurn?.cards ?? [], answered: fake!.requests.slice(toolSeen).some((r) => r.toolResult?.text.includes(`${OUTSIDE_TOOL}-pong`) === true) };
        const p5 = outsideWrong({ card: named.text, plainCard: plain.text, program: o.program, ...answers, tool });
        if (p5.length > 0) wrong.push(`P5 ${p5.join("; ")}`);
        else done.push(`P5 ${named.id} named ${o.program} and ${OUTSIDE_FOLDER} (its OK card named each with its warning): its program ran outside the sandbox (${answers.named.ran!.slice(0, 40)}), its folder read, the private file refused to its own process (${answers.named.direct}); its ${OUTSIDE_TOOL}, listed read-only, still asks (its card says so; the bot's call raised ${tool.cards.join(", ")} and it answered); ${plain.id}, naming neither, was refused the program (${answers.plain.ran!.slice(9, 80)}) and the folder (${answers.plain.folder})`);
      }

      // The main fixture: settings by scope, a custom sign-in, a child off by default, servers by placement.
      const fields = await install({ from: "folder", path: writeFields(src) });
      // 1.23: its child starts off; switched on, it runs.
      const child = `${fields.id}/extra`;
      const childState = (await stateOf(child))?.state;
      if (childState !== "off") wrong.push(`its child (enabledByDefault: false) is ${childState ?? "missing"} after the OK, not off`);
      else {
        await c.request("plugin.setEnabled", { id: child, enabled: true });
        await until(`${child} on`, 60_000, async () => { const st = (await stateOf(child))?.state; return st === "running" || st === "enabled" ? true : undefined; })
          .then(() => done.push("1.23 the child (enabledByDefault: false) off after the OK, on when switched"), (err: unknown) => wrong.push(why(err)));
      }
      // 1.14: account, device and bot values, as its host reads them.
      const report = async (bot: string) => (await c.request<{ result: { region?: unknown; tint?: unknown; nick?: unknown } }>("command.run", { name: `${fields.id}.report`, args: { bot } }, 30_000)).result;
      const first = await report("alpha");
      if (JSON.stringify(first) !== JSON.stringify({ region: "eu", tint: null, nick: null })) wrong.push(`before any setting its host read ${JSON.stringify(first)}`);
      await c.request("plugin.settings.set", { id: fields.id, key: "region", value: "us" });
      await c.request("plugin.settings.set", { id: fields.id, key: "tint", value: "#ff8800" });
      await c.request("plugin.settings.set", { id: fields.id, key: "nick", value: "Al", bot: "alpha" });
      const noBot = await c.request("plugin.settings.set", { id: fields.id, key: "nick", value: "Nobody" }).then(() => "accepted", (err: unknown) => why(err));
      const alpha = await report("alpha");
      const luna = await report("luna");
      if (JSON.stringify(alpha) !== JSON.stringify({ region: "us", tint: "#ff8800", nick: "Al" })) wrong.push(`for alpha its host read ${JSON.stringify(alpha)}`);
      else if (JSON.stringify(luna) !== JSON.stringify({ region: "us", tint: "#ff8800", nick: null })) wrong.push(`for another bot its host read ${JSON.stringify(luna)}`);
      else if (!noBot.includes("one value per bot")) wrong.push(`a bot setting set with no bot: ${noBot.slice(0, 200)}`);
      else done.push("1.14 account, device and bot values read by its host as set (alpha's nick not another bot's; a bot value with no bot refused)");
      // 1.17: its custom sign-in's handlers run in its host; the core holds each answer to the flows it runs.
      const signIn = async (index: number) => c.request("plugin.auth.signIn", { id: fields.id, index }, 30_000).then((x) => `accepted ${JSON.stringify(x)}`, (err: unknown) => why(err));
      const core = await signIn(0);
      const nothing = await signIn(1);
      if (!core.includes("xAI's device sign-in is for its bundled model plugin only")) wrong.push(`the custom handler naming the core's xAI flow: ${core.slice(0, 200)}`);
      else if (!nothing.includes("names no sign-in flow the core runs")) wrong.push(`the custom handler naming no core flow: ${nothing.slice(0, 200)}`);
      else done.push("1.17 custom sign-in: its host handler ran; one naming the core's xAI device flow is held to xAI's own plugin, one naming none is refused");

      // 1.21: a platforms list without this computer: installed behind its card, then off with why.
      const here = `${process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
      const elsewhere = await install({ from: "folder", path: writeElsewhere(src, here) }, { on: false });
      const off = await until(`${elsewhere.id} off with why`, 30_000, async () => { const p = await stateOf(elsewhere.id); return p?.state === "off" ? p : undefined; }).catch((err: unknown) => { wrong.push(why(err)); return undefined; });
      if (off !== undefined) {
        if (!(off.reason ?? "").includes("Not for this environment")) wrong.push(`${elsewhere.id} is off, but its reason is ${JSON.stringify(off.reason)}`);
        else done.push(`1.21 platforms without ${here}: installed behind its card, off ("${(off.reason ?? "").slice(0, 80)}")`);
      }

      // 1.25, 1.26, 1.47: what Alpha's turn and a coding session on MOSS's own agent are offered.
      const reach = writeReach(src);
      await install({ from: "folder", path: reach.agents });
      await install({ from: "folder", path: reach.cc });
      const botTag = "ACCEPTANCE-REPLY: fields offer";
      const botSeen = fake!.requests.length;
      await turn(c, botSession, botTag, 150_000);
      const botTools = fake!.requests.slice(botSeen).filter((r) => r.lastUserText.includes("fields offer")).flatMap((r) => r.tools);
      const model = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((x) => x.id === "alpha")?.model;
      const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? "";
      mkdirSync(join(userHome, "fields-code"), { recursive: true });
      const codingSeen = fake!.requests.length;
      // The coding session calls AgentsOnly by the short name its bridge gives it (its full name is too long); its card,
      // if its level asks, names the real one.
      const coding = (await c.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/fields-code`, ...(model !== undefined ? { model } : {}), prompt: `fields coding ACCEPTANCE-CALL ${AGENTS_ONLY_SHORT} {}` }, 30_000)).session;
      const codingTools = await until("the coding session's request to the model", 120_000, async () => {
        const mine = fake!.requests.slice(codingSeen).filter((r) => r.lastUserText.includes("fields coding"));
        return mine.length > 0 ? mine.flatMap((r) => r.tools) : undefined;
      }).catch((err: unknown) => { wrong.push(why(err)); return [] as string[]; });
      const offer = offerWrong({ bot: botTools, coding: codingTools });
      if (offer.length > 0) wrong.push(`${offer.join("; ")} (Alpha: ${botTools.filter((t) => t.startsWith("mcp__")).join(", ") || "none"}; coding: ${codingTools.filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
      else done.push(`1.47 FieldsLocal (perComputer) and FieldsMac (when.os macos) offered to Alpha, FieldsWin (when.os windows) not; 1.25 AgentsOnly offered to the coding session (as ${AGENTS_ONLY_SHORT}: its full bridge name is too long), not to Alpha; 1.26 CcOnly (onlyBackends claude-code) offered to Alpha, not to the coding session on moss-code`);
      if (offer.length === 0) {
        const carded: string[] = [];
        const answered = new Set<string>();
        await until(`the coding session's call to ${AGENTS_ONLY_SHORT} answered`, 120_000, async () => {
          for (const card of await cards(c).catch(() => [])) {
            if (card.session !== coding || answered.has(card.id)) continue;
            answered.add(card.id);
            const shown = JSON.stringify(card.fields ?? {});
            // One card for the call: the judge's (plugin-reach's, the bots' approval check), its tool card under the real
            // name, never the short form. moss-code's own ACP request names its bridge call (`mcpCallOf`), so the
            // broker lets it through to that judge with no agent-permission card.
            if (card.kind !== "tool") wrong.push(`the coding session's call to ${AGENTS_ONLY_SHORT} raised a ${card.kind} card besides the judge's tool card: ${shown.slice(0, 200)}`);
            else if (!shown.includes(AGENTS_ONLY_REAL) || shown.includes(AGENTS_ONLY_SHORT)) wrong.push(`the tool card for ${AGENTS_ONLY_SHORT} doesn't name its real name ${AGENTS_ONLY_REAL}: ${shown.slice(0, 300)}`);
            await approve(c, card);
            carded.push(card.kind);
          }
          const evs = await history(c, coding).catch(() => []);
          return evs.find((e) => JSON.stringify(e).includes("AgentsOnly-pong") || JSON.stringify(e).includes("ACCEPTANCE-NO-CALL-TOOL"));
        }, 1_000).then((e) => {
          if (JSON.stringify(e).includes("ACCEPTANCE-NO-CALL-TOOL")) wrong.push(`the coding session had no tool named ${AGENTS_ONLY_SHORT} to call`);
          else if (carded.join(",") !== "tool") wrong.push(`the coding session's call to ${AGENTS_ONLY_SHORT} raised ${carded.length === 0 ? "no card" : carded.join(", ")}, not one tool card (the judge's)`);
          else done.push(`the coding session called ${AGENTS_ONLY_SHORT} and got AgentsOnly-pong, with one card: the judge's tool card naming ${AGENTS_ONLY_REAL}, approved`);
        }, (err: unknown) => { wrong.push(why(err)); });
      }

      // 1.33: a Claude Code plugin folder wrapped; its skill in Alpha's Glossary.
      const claude = await install({ from: "wrap", kind: "claude-plugin", value: writeClaudePlugin(src) });
      const gSeen = fake!.requests.length;
      await turn(c, botSession, `ACCEPTANCE-CALL Glossary ${JSON.stringify({ query: CLAUDE_SKILL })}`, 150_000);
      const g = fake!.requests.slice(gSeen).map((r) => r.toolResult).find((x) => x !== undefined);
      if (!claude.text.includes("MOSS made") && !claude.text.toLowerCase().includes("claude")) wrong.push(`${claude.id}'s OK card doesn't say it was made from a Claude Code plugin: ${claude.text.slice(0, 300)}`);
      else if (g === undefined || !g.text.includes(`${claude.id}:${CLAUDE_SKILL}`)) wrong.push(`after ${claude.id}'s OK, Alpha's Glossary search for its skill answered ${JSON.stringify((g?.text ?? "nothing").slice(0, 300))}`);
      else done.push(`1.33 a Claude Code plugin folder wrapped as ${claude.id}: OK'd, its skill ${claude.id}:${CLAUDE_SKILL} in Alpha's Glossary`);

      // §5.5 (the owner's rule of November 14): a plugin with a bot. Its OK card says what of it goes beyond the bot's
      // tab, with a checkbox for those parts; a tool inside the bot is that bot's alone; its app parts switch off and the
      // bot stays; a bot's entry on the sidebar (the same on every tab) is refused.
      const sidebar = await refusedWith(writeBotOnSidebar(src), BOT_SIDEBAR_REFUSAL);
      if (sidebar !== undefined) wrong.push(`a bot's entry on the sidebar: ${sidebar.slice(0, 300)}`);
      // 1.97: the rest of Bots' closed offer list, one install each, each refusal read by its own words.
      const refusedSeen: string[] = [];
      const refusals = writeRefusals(src);
      for (const r of refusals) {
        const got = await refusedWith(r.folder, r.words);
        if (got !== undefined) wrong.push(`1.97 ${r.what} (${r.code}): the install answered ${got.slice(0, 300)}`);
        else refusedSeen.push(`${r.code} for ${r.what} ("${r.words.length > 70 ? `${r.words.slice(0, 69)}…` : r.words}")`);
      }
      // A theme with the sidebar's old shell names: it loads, each name is a warning, and the window takes none of them.
      const old = await install({ from: "folder", path: writeOldSidebarTheme(src) });
      const oldPlugin = (await c.request<{ plugin?: { state?: string; issues?: { code?: string; severity?: string; path?: string }[] } }>("plugin.get", { id: old.id })).plugin;
      const oldWarned = (oldPlugin?.issues ?? []).filter((i) => i.code === "shell_not_offered").map((i) => `${i.severity} ${i.path}`).sort();
      const oldTaken = oldSidebarTaken();
      if (oldPlugin?.state !== "running" && oldPlugin?.state !== "enabled") wrong.push(`1.97 the theme with the sidebar's old names is ${oldPlugin?.state ?? "missing"}, not loaded`);
      else if (JSON.stringify(oldWarned) !== JSON.stringify(["warning /shell/sidebar", "warning /shell/sidebar.mode"])) wrong.push(`1.97 the theme with the sidebar's old names: its shell_not_offered issues are ${JSON.stringify(oldWarned)} (all its issues: ${JSON.stringify(oldPlugin?.issues ?? []).slice(0, 300)})`);
      else if (oldTaken.length > 0) wrong.push(`1.97 the window's resolveShell takes the old sidebar names ${oldTaken.join(", ")}`);
      if (refusedSeen.length === refusals.length && oldWarned.length === 2 && oldTaken.length === 0 && (oldPlugin?.state === "running" || oldPlugin?.state === "enabled")) {
        done.push(`1.97 Bots' offer list refused on install, each by its words: ${refusedSeen.join("; ")}; ${old.id}'s theme with the sidebar's old shell names loaded (${oldPlugin?.state}) with shell_not_offered on /shell/sidebar and /shell/sidebar.mode, and the window's resolveShell takes no sidebar name from it`);
      }
      const alphaModel = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((x) => x.id === "alpha")?.model;
      if (alphaModel === undefined) wrong.push("Alpha has no model to give the bot fixture");
      else {
        const juniper = await install({ from: "folder", path: writeBotParts(src, alphaModel) });
        const card = JSON.parse(juniper.text) as { children?: { id: string; label?: string; checked: boolean }[] };
        const box = card.children?.find((ch) => ch.id === BOT_PARTS_CHECKBOX.id);
        const cardWrong = [
          ...BOT_PARTS_LINES.filter((line) => !juniper.text.includes(JSON.stringify(line).slice(1, -1))).map((line) => `its OK card lacks "${line}"`),
          ...(box === undefined || box.label !== BOT_PARTS_CHECKBOX.label || box.checked !== true ? [`its OK card's checkbox for the parts beyond ${BOT_PARTS_BOT}'s tab is ${JSON.stringify(box ?? "missing")}`] : []),
        ];
        if (cardWrong.length > 0) wrong.push(`${juniper.id}: ${cardWrong.join("; ")}`);
        const own = await until(`${juniper.id}'s bot listed`, 30_000, async () => (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {})).bots.find((x) => x.id === juniper.id)?.mainSession)
          .catch(() => undefined);
        // With bots as records (the default source), a plugin installed after the one-time move brings no bot: its own-bot
        // parts reach only a bot its record says was moved from it (the controller's ruling of 2026-11-17), so none.
        // The move's journal is there only with records as the source.
        const records = (await c.request<{ journal?: unknown }>("bot.move.status", {}).catch(() => ({ journal: undefined }))).journal !== undefined;
        if (records) {
          const seen = fake!.requests.length;
          await turn(c, botSession, "ACCEPTANCE-REPLY: juniper alpha offer", 150_000);
          const alphaTools = fake!.requests.slice(seen).filter((r) => r.lastUserText.includes("juniper alpha offer")).flatMap((r) => r.tools);
          if (own !== undefined) wrong.push(`${juniper.id} was installed after the move, yet bot.list has a bot ${juniper.id}`);
          else if (alphaTools.some((t) => t.includes("JuniperStage"))) wrong.push(`${juniper.id}'s own-bot JuniperStage is offered to Alpha (${alphaTools.filter((t) => t.includes("Juniper")).join(", ")})`);
          else if (sidebar === undefined && cardWrong.length === 0) done.push(`§5.5 a plugin with a bot, installed after the move: its OK card says "${BOT_PARTS_LINES.join(" ")}" with its checkbox; it brings no bot (bot.list has no ${juniper.id}) and its own-bot JuniperStage is offered to no bot, Alpha's turn included; a bot's entry on the sidebar refused`);
        } else if (own === undefined) wrong.push(`${juniper.id} is on, but bot.list has no bot ${juniper.id}`);
        else {
          const offeredOn = async (s: string, tag: string) => {
            const seen = fake!.requests.length;
            await turn(c, s, `ACCEPTANCE-REPLY: ${tag}`, 150_000);
            return fake!.requests.slice(seen).filter((r) => r.lastUserText.includes(tag)).flatMap((r) => r.tools);
          };
          await c.request("session.attach", { id: own });
          const alphaTools = await offeredOn(botSession, "juniper alpha offer");
          const botTools = await offeredOn(own, "juniper own offer");
          // 1.99: per-entry own-bot. Her skill and agent definition are in her Glossary and not in Alpha's (her shared
          // skill in both); her command, run through her beside tool's `commands.run` for the session it serves, runs
          // for her and is refused for Alpha's session.
          const answerOf = async (s: string, text: string) => {
            const seen = fake!.requests.length;
            await turn(c, s, text, 150_000);
            return fake!.requests.slice(seen).map((r) => r.toolResult).find((x) => x !== undefined)?.text ?? "no tool result";
          };
          const glossary = `ACCEPTANCE-CALL Glossary ${JSON.stringify({ query: OWN_BOT_MARK })}`;
          const own99 = {
            juniperGlossary: await answerOf(own, glossary), alphaGlossary: await answerOf(botSession, glossary),
            juniperRun: await answerOf(own, "ACCEPTANCE-CALL JuniperRun {}"), alphaRun: await answerOf(botSession, "ACCEPTANCE-CALL JuniperRun {}"),
          };
          const listed = (text: string) => [OWN_BOT_ITEMS.skill, OWN_BOT_ITEMS.agent, OWN_BOT_ITEMS.shared].filter((n) => text.includes(n)).join(", ") || "none of hers";
          const ownWrong = ownBotWrong(own99);
          if (ownWrong.length > 0) wrong.push(`1.99 ${ownWrong.join("; ")}`);
          else done.push(`1.99 per-entry own-bot: Glossary "${OWN_BOT_MARK}" in ${BOT_PARTS_BOT}'s turn lists ${listed(own99.juniperGlossary)}, in Alpha's ${listed(own99.alphaGlossary)}; ${BOT_COMMAND} through JuniperRun's commands.run answered ${BOT_PARTS_BOT}'s session ${own99.juniperRun.slice(0, 60)} and Alpha's "${own99.alphaRun.slice(0, 120)}"`);
          // Its app parts off: the plugin and its bot run on.
          await c.request("plugin.setEnabled", { id: juniper.id, enabled: false, part: "app" });
          const after = await until(`${juniper.id}'s app parts off`, 30_000, async () => {
            const p = (await c.request<{ plugin?: { state?: string; parts?: { app?: { enabled: boolean; has: string[] } } } }>("plugin.get", { id: juniper.id })).plugin;
            return p?.parts?.app?.enabled === false ? p : undefined;
          }).catch((err: unknown) => { wrong.push(why(err)); return undefined; });
          const stillBot = (await c.request<{ bots: { id: string }[] }>("bot.list", {})).bots.some((x) => x.id === juniper.id);
          const afterTools = after === undefined ? [] : await offeredOn(own, "juniper parts off");
          const offer = botPartsWrong({ alpha: alphaTools, bot: botTools, after: afterTools });
          const tools = (xs: string[]) => xs.filter((t) => t.includes("Juniper")).join(", ") || "none";
          if (after !== undefined && (after.state !== "running" || !stillBot)) wrong.push(`with its app parts off, ${juniper.id} is ${after.state ?? "missing"} and its bot is ${stillBot ? "listed" : "gone"}`);
          else if (offer.length > 0) wrong.push(`${offer.join("; ")} (Alpha: ${tools(alphaTools)}; ${BOT_PARTS_BOT}: ${tools(botTools)}; ${BOT_PARTS_BOT}, app parts off: ${tools(afterTools)})`);
          else if (after !== undefined && sidebar === undefined && cardWrong.length === 0) {
            done.push(`§5.5 a plugin with a bot: its OK card says "${BOT_PARTS_LINES.join(" ")}" with the checkbox "${BOT_PARTS_CHECKBOX.label}"; JuniperStage (own-bot) offered to ${BOT_PARTS_BOT}, not to Alpha, JuniperNotes to both; its app parts (${after.parts?.app?.has.join(", ")}) switched off: still running, ${BOT_PARTS_BOT} offered JuniperStage and not JuniperNotes; a bot's entry on the sidebar refused ("${BOT_SIDEBAR_REFUSAL.slice(0, 60)}…")`);
          }
        }
      }

      // R1 (the owner, 2026-11-15: "Yes, all with a warning"): a folder plugin that asks for the six capabilities that were
      // MOSS's own gets its OK card with each one's warning line; OK'd, each is granted, and the calls they gate answer:
      // a terminal opened (and closed) on this computer and a figure's report, as its component would make them (the
      // app's own `plugin.layer.api`); an install from npm that lands found behind its own OK card; a public page read
      // keyless through `network:public` by its host half.
      {
        const asks = await install({ from: "folder", path: writeAsksAll(src) });
        const granted = (await c.request<{ plugin?: { capabilities?: string[] } }>("plugin.get", { id: asks.id })).plugin?.capabilities ?? [];
        const layer = (call: string, args: unknown[]) => c.request<{ result: unknown }>("plugin.layer.api", { pluginId: asks.id, call, args }, 60_000).then((r) => r.result);
        const asApp = target === "source";
        const world = target === "source" || outsideWorld !== undefined;
        let terminal: string | undefined;
        let asked: string | undefined;
        let fetched: string | undefined;
        if (asApp) {
          const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? "";
          terminal = await layer("terminal.open", [{ computer, cols: 80, rows: 24 }]).then(async (r) => {
            const tid = (r as { terminalId?: unknown } | undefined)?.terminalId;
            if (typeof tid !== "string") return `no terminal id (${JSON.stringify(r)?.slice(0, 120)})`;
            await layer("terminal.close", [tid]).catch(() => undefined);
            return `opened ${tid}`;
          }, (err: unknown) => why(err));
        }
        if (asApp && world) {
          const npmName = "acceptance-asked-npm";
          await publishNpm(pluginWorld, npmName, "1.0.0", { "moss.json": JSON.stringify({ manifest: 1, id: "acc-asked-npm", name: "Asked from npm", version: "1.0.0", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", runtime: "bun" } }, null, 2), "host/index.ts": "export const asked = true;\n" });
          asked = await layer("plugins.install", [{ from: "npm", name: npmName }]).then((r) => {
            const x = r as { id?: string; state?: string } | undefined;
            if (typeof x?.id === "string") installed.push(x.id);
            return `${x?.state ?? "no state"} ${x?.id ?? "no id"}`;
          }, (err: unknown) => why(err));
        }
        if (world) fetched = await c.request<{ result: unknown }>("command.run", { name: `${asks.id}.fetch-public`, args: {} }, 60_000).then((r) => JSON.stringify(r.result), (err: unknown) => why(err));
        const okLines = Object.fromEntries(ONCE_MOSS_OWN.map((cap) => [cap, CAPABILITIES.find((x) => x.name === cap)!.ok]));
        const r1 = asksAllWrong({ card: asks.text, granted, okLines, ...(terminal === undefined ? {} : { terminal }), ...(asked === undefined ? {} : { install: asked }), ...(fetched === undefined ? {} : { fetched }) });
        if (r1.length > 0) wrong.push(`R1 ${r1.join("; ")}`);
        else done.push(`R1 ${asks.id} asked for ${ONCE_MOSS_OWN.join(", ")}: its OK card carried each one's warning line and, OK'd, each was granted; ${asApp ? `terminal.open ${terminal} on this computer and closed (as its component, through plugin.layer.api)` : "its component's calls not made (a packaged core's CLI-role run can't make plugin.layer.api)"}; ${asked !== undefined ? `plugins.install from npm: ${asked} behind its own OK card` : "no npm install (no outside world or no app role)"}; ${fetched !== undefined ? `its host's net.fetch of ${ASKS_ALL_PAGE} answered keyless` : "no public page (no outside world)"}; browser.* is the F5 row's, plugins.watch is events only`);
      }

      if (wrong.length > 0) fail(`${wrong.join(" | ")} (passed: ${done.map((d) => d.split(" ")[0]).join(", ") || "none"})`);
      manifestOutcome = { status: "PASS", detail: onUnfencedOs() ? notOnLinux("P5 (a program or folder of the user's named on the card as outside the plugin's sandbox, refused to a plugin that doesn't name it) is the plugin sandbox's, which only macOS has: on Linux plugin code runs as the user (spec §5.2, item 58)", done.join("; ")) : done.join("; ") };
    } catch (err) {
      manifestOutcome = { status: statusOf(err), detail: why(err) };
    } finally {
      for (const id of installed.reverse()) await c.request("plugin.remove", { id }, 60_000).catch(() => undefined);
    }
  }
  // The rows that call step 4's plugin run in the same code session, already running when it was installed: a change to
  // the plugins' tools reaches it at its next turn (lane AG).

  // Step 5: a plugin's Review on its OK card (the owner's ruling, 2026-11-13), a row of its own so a red Review never
  // stops the install row and the rows that read its plugin (the controller's ruling). A second plugin, found behind its
  // OK card; its Review asked over RPC as the app's card page asks; the internal job reads that plugin's tree and its
  // report comes back with the disclaimer; the card is untouched; then the plugin is removed and its card goes with it.
  if (oldHalf) record(5, "BLOCKED", "not asserted on the upgrade's old half");
  else if (!keyAdded) record(5, "BLOCKED", "no key for MOSS's own jobs to run on (step 2)");
  else {
    const settingsFile = join(home, "settings.json");
    let settingsBefore: string | undefined;
    let roleSet = false;
    let reviewId: string | undefined;
    try {
      const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-review");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "moss.json"), `${JSON.stringify({ manifest: 1, id: "acceptance-review", name: "Acceptance review", version: "1.0.0", engines: { moss: "^1.0.0" } }, null, 2)}\n`);
      writeFileSync(join(folder, "README.md"), "A plugin the acceptance run asks a Review of. It echoes text back.\n");
      const installed = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
      reviewId = installed.id;
      const card = await until("acceptance-review's OK card", 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
      // MOSS's own jobs run on the run's key (Anthropic, the fake) only with a model the user chose: the reviewer role
      // and the default model both set to the model Alpha runs, as the user would in Settings › Models, in the home's
      // settings.json (read live), put back after (lane E's set-up, 824a1dfe6).
      const tag = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((x) => x.id === "alpha")?.model;
      if (tag === undefined || !tag.startsWith("anthropic/")) fail(`Alpha runs ${tag ?? "no model"}, not an Anthropic one the run's key can drive`);
      settingsBefore = existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : undefined;
      const now = settingsBefore === undefined ? {} : (JSON.parse(settingsBefore) as Record<string, unknown>);
      const obj = (v: unknown) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {});
      writeFileSync(settingsFile, `${JSON.stringify({ ...now, provider: { ...obj(now.provider), model: tag }, reviewer: { ...obj(now.reviewer), model: tag } }, null, 2)}\n`, { mode: 0o600 });
      roleSet = true;
      const peeked = await until("the daemon to take the reviewer role", 30_000, async () => {
        const v = await c.request<{ state: string; model?: string }>("plugin.review", { card: card.id, peek: true });
        return v.state !== "unavailable" ? v : undefined;
      }).catch((err: unknown) => fail(`${why(err)}: plugin.review (peek) stayed unavailable with the reviewer role and the default model set in settings.json [packages/core/src/settings-watcher.ts, packages/core/src/providers/internal-router.ts]`));
      const r = await until("the plugin's Review", 120_000, async () => {
        const v = await c.request<{ state: string; report?: string; why?: string }>("plugin.review", { card: card.id }, 30_000);
        return v.state === "running" ? undefined : v;
      });
      if (r.state !== "done") fail(`its Review is ${r.state}: ${r.why ?? "no reason"} [packages/core/src/registry/plugin-review.ts]`);
      if (!r.report?.includes(`${REVIEW_MARK} ${installed.id}`)) fail(`its Review's report isn't the job's for ${installed.id}: ${(r.report ?? "").slice(0, 200)}`);
      const report = r.report ?? "";
      if (!report.includes("a model's reading of the plugin's files")) fail(`its Review's report has no disclaimer: ${report.slice(0, 300)}`);
      const after = await c.request<{ card: Card }>("card.get", { id: card.id });
      if (after.card.hash !== card.hash) fail("the Review changed the card");
      // The card answered: the plugin removed while it waits, and its card goes with it.
      await c.request("plugin.remove", { id: installed.id }, 60_000);
      await until("acceptance-review's card to go with it", 30_000, async () => ((await cards(c)).some((k) => k.id === card.id) ? undefined : true));
      reviewId = undefined;
      record(5, "PASS", `${installed.id} found behind its ${card.kind} card; the reviewer role taken (${peeked.model ?? tag}); its Review's report came back from the internal job for this plugin with the disclaimer, the card unchanged; removed, its card withdrawn`);
    } catch (err) {
      record(5, statusOf(err), why(err));
    } finally {
      if (roleSet) {
        if (settingsBefore === undefined) rmSync(settingsFile, { force: true });
        else writeFileSync(settingsFile, settingsBefore, { mode: 0o600 });
      }
      if (reviewId !== undefined) await c.request("plugin.remove", { id: reviewId }, 60_000).catch(() => undefined);
    }
  }

  if (installOnly) return;
  if (manifestOnly) {
    await manifestFieldsStep();
    await cliStep();
    record(STEPS.indexOf(MANIFEST_FIELDS_STEP) + 1, manifestOutcome?.status ?? "BLOCKED", manifestOutcome?.detail ?? "the manifest fields row didn't run");
    record(stepNo(CLI_PREFIX), cliOutcome?.status ?? "BLOCKED", cliOutcome?.detail ?? "the CLI step didn't run");
    return;
  }

  // Step 6: the bot calls the plugin's tool.
  if (session === undefined || !turnsWork) record(6, "BLOCKED", "no bot turn reaches the fake provider (step 3)");
  else if (pluginId === undefined || !pluginOk) record(6, "BLOCKED", "the plugin isn't installed and approved (step 4)");
  else {
    try {
      const seen = fake.requests.length;
      // A card on the tool call (commands always card on try-6) is answered as the app would, and named.
      // The old half answers the call's card "Always allow", the rule the upgrade then asks about.
      const { events, cards: carded } = await turn(c, session, "ACCEPTANCE-ECHO: call the echo tool", 150_000, oldHalf ? { always: true } : {});
      const mine = fake.requests.slice(seen);
      const offered = mine.find((r) => r.tools.length > 0)?.tools ?? [];
      if (oldHalf) {
        const kept = mine.find((r) => r.toolUse !== undefined)?.toolUse;
        if (kept !== undefined && carded.some((x) => x.includes("(Always allow)"))) keptFacts.always = { tool: kept };
        else keptFacts.alwaysMissing = carded.length === 0 ? "the Echo call raised no card on the old build" : `the Echo call's card offered no "Always allow" on the old build (${carded.join("; ")})`;
      }
      const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
      const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
      if (called === undefined) fail(`the bot was offered no Echo tool (${offered.length} tools, plugin tools: ${offered.filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
      if (result === undefined) fail(`the bot called ${called} but no tool result came back (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
      if (result!.isError || !result!.text.includes("acceptance-echo-pong")) fail(`${called} answered with an error: ${result!.text.slice(0, 200)}`);
      record(6, "PASS", `the bot called ${called} and got "${result!.text.slice(0, 60)}"${carded.length ? ` (${carded.join("; ")})` : " (no card)"}`);
    } catch (err) {
      record(6, statusOf(err), why(err));
    }
  }

  // The upgrade pair's old half runs ONLY the rows that make the state the new half reads (state.ts OLD_HALF_PLAN, the one
  // list): the restart, the window's Settings row and the kept-state rows are what is left of them. Every other row is the
  // build under test's, which an old build need not have, and the pair is not about them (about 2 h of a runner's time).
  if (oldHalf) {
    // A reply in the default bot's own conversation, which the new half's conversation row reads (the window's composer is
    // MOSS Code's, run 49673196713): a turn there, its reply the fake's plain one. It belongs to step 3's state.
    if (botSession !== undefined && turnsWork) {
      try {
        const seen = fake.requests.length;
        await turn(c, botSession, "ACCEPTANCE: a reply kept for the upgrade", 150_000);
        if (fake.requests.length === seen) fail("the turn reached no model");
      } catch (err) {
        const three = rows.find((x) => x.n === 3);
        if (three !== undefined) { three.status = "FAIL"; three.detail = `${three.detail}; but the default bot's own turn (for the upgrade) failed: ${why(err)}`.slice(0, 600); }
      }
    }
    c.close();
    const restarted = await restartStep(daemon, appProc.proc, session);
    await uiPhase(app, restarted, session, pressing && pluginOk && turnsWork, new Set(OLD_HALF_UI_STEPS.map((x) => (UI_STEPS as readonly string[]).indexOf(x))), botSession);
    await keepFacts(session, pluginOk ? pluginId : undefined);
    await keepForUpgrade(botSession, turnsWork);
    return;
  }

  // The command hook step (recorded at the end): step 6's turn started with the fixture's `turn.start` command hook,
  // which runs under its plugin's fence (pluginHookSpawner): it writes what it saw to its own data folder; the run checks
  // that, the disk and its own listener.
  if (session === undefined || !turnsWork) hookOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else if (pluginId === undefined || !pluginOk) hookOutcome = { status: "BLOCKED", detail: "the plugin isn't installed and approved (step 4)" };
  else {
    try {
      const probe = await until("the command hook's note in its data folder", 30_000, async () => {
        const dir = join(home, "plugin-data");
        for (const name of existsSync(dir) ? readdirSync(dir) : []) {
          const f = join(dir, name, "hook-probe.txt");
          if (existsSync(f)) return { file: f, text: readFileSync(f, "utf8") };
        }
        return undefined;
      });
      const seen = Object.fromEntries(probe.text.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      if (seen.event !== "turn.start") fail(`the hook ran, but on ${JSON.stringify(seen.event)}, not turn.start (${probe.text.trim()})`);
      if (onUnfencedOs()) {
        // Plugin code on Linux runs as the user (spec §5.2, item 58): no fence refuses its writes or its sockets, so the refusals this row proves are macOS's.
        hookOutcome = { status: "PASS", detail: notOnLinux("the plugin's fence (a write outside its folders and into its tree refused, no direct socket, the proxy's refusal) is macOS's: on Linux plugin code runs as the user (spec §5.2, item 58)", `acceptance-echo's probe hook fired on turn.start (its note in ${probe.file.slice(home.length + 1)}) and, unfenced, left its tree alone`) };
      } else {
        if (seen.outside !== "denied" || existsSync(hookEscape())) fail(`the hook wrote outside its folders (${hookEscape()}): ${probe.text.trim()}`);
        const tree = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-echo", "escaped");
        if (seen.tree !== "denied" || existsSync(tree)) fail(`the hook wrote into its plugin's folder: ${probe.text.trim()}`);
        if (seen.direct !== "denied") fail(`the hook reached 127.0.0.1:${hookTarget?.port} directly: ${probe.text.trim()}`);
        if (seen.proxied === "200") fail(`the hook's proxy let it reach an undeclared host: ${probe.text.trim()}`);
        if ((hookTarget?.connections ?? 0) > 0) fail(`the run's listener was reached ${hookTarget!.connections} time(s) from the hook`);
        hookOutcome = { status: "PASS", detail: `acceptance-echo's probe hook fired on turn.start (its note in ${probe.file.slice(home.length + 1)}); a write outside its folders and into its tree was refused, 127.0.0.1:${hookTarget?.port} wasn't reached directly, and its proxy answered ${seen.proxied} for the undeclared host; the listener saw 0 connections` };
      }
    } catch (err) {
      hookOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // The plugin's own host API (recorded at the end): the acceptance-points fixture, with a child that fills its point,
  // from a folder; its probe command (run as the user, with no model turn) reads and calls the point, keeps and deletes
  // store keys, and posts a note and a message into Alpha's conversation; the run sets a setting and switches the child
  // off, which its watches hear; a turn with a tool call and the user's compaction (session.compact) run its child's
  // hooks on all eight events; then it is removed with its data, and its data folder is gone. Beside it, a plugin's page
  // (acceptance-points-page, its sidebar button's component in the run's app) reaches one member of each area a
  // component reaches through the UI SDK's usePluginApi, and the row checks each answer.
  if (!STEPS.some((x) => x.startsWith(POINTS_PREFIX))) { /* not in this run */ }
  else if (botSession === undefined || !turnsWork) pointsOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else if (oldHalf) pointsOutcome = { status: "BLOCKED", detail: "not asserted on the upgrade's old half" };
  else {
    try {
      const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-points");
      cpSync(join(import.meta.dir, "fixtures", "acceptance-points"), folder, { recursive: true });
      const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
      const id = installed.id;
      const card = await until(`${id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === id));
      await approve(c, card);
      await until(`${id} to run after its OK`, 60_000, async () => {
        const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin?.state;
        return st === "enabled" || st === "running" ? st : undefined;
      });
      const before = Math.max(0, ...(await history(c, botSession)).map((e) => (typeof e.seq === "number" ? e.seq : 0)));
      const probe = (await c.request<{ result: Record<string, unknown> }>("command.run", { name: `${id}.probe`, args: { session: botSession } }, 60_000)).result;
      const wrong: string[] = [];
      // Its commands' `runsOn` (the one-computer case: this computer is the main and the one they're called from).
      const listed = (await c.request<{ commands: { name: string; runsOn?: string }[] }>("command.list", {})).commands.filter((k) => k.name.startsWith(`${id}.`));
      if (JSON.stringify(listed.map((k) => [k.name, k.runsOn]).sort()) !== JSON.stringify([[`${id}.probe`, "main"], [`${id}.report`, "each"]])) wrong.push(`command.list gave ${JSON.stringify(listed.map((k) => [k.name, k.runsOn]))}`);
      const child = `${id}/filler`;
      if (JSON.stringify(probe.entries) !== JSON.stringify([`${child}:hello`])) wrong.push(`points.entries gave ${JSON.stringify(probe.entries)}`);
      if (probe.called !== "hello probe from the filler") wrong.push(`points.call gave ${JSON.stringify(probe.called)}`);
      if (JSON.stringify(probe.keys) !== JSON.stringify(["acceptance-a", "acceptance-b"]) || JSON.stringify(probe.keysAfter) !== JSON.stringify(["acceptance-b"])) wrong.push(`the store's keys were ${JSON.stringify(probe.keys)}, then ${JSON.stringify(probe.keysAfter)} after a delete`);
      if (probe.mood !== "calm") wrong.push(`settings.get gave ${JSON.stringify(probe.mood)}, not the default`);
      if (probe.posted !== "posted") wrong.push(`conversation.note/send: ${String(probe.posted)}`);
      // A plugin's page (acceptance-points-page: its sidebar app button's component, in a frame of its own layer in the
      // run's app, mounted as soon as it runs): one member of each area a component reaches since components got the
      // whole catalog, through the UI SDK's own usePluginApi (the app's main process carries each call on the layer's
      // own connection to the core), its answers handed to its host half and read back with its `report`, each checked.
      // Its own plugin, not acceptance-points' child: a tree whose hook is a shell script can't ship a client that
      // imports react (the loader can't follow the script, `loaderReach`). Its notification is muted before it runs, so
      // nothing shows on the screen; the run's loopback site is on its OK (written in at install); where it writes,
      // which conversation it notes in and which site it fetches are its settings, set as the user.
      const pageId = "acceptance-points-page";
      pageSite = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/page" ? new Response(PAGE_SITE_BODY) : new Response("not here", { status: 404 })) });
      const pageFolder = join(stateDir !== undefined ? userHome : root, "plugin-src", pageId);
      cpSync(join(import.meta.dir, "fixtures", pageId), pageFolder, { recursive: true });
      const pageManifest = JSON.parse(readFileSync(join(pageFolder, "moss.json"), "utf8")) as { capabilities: string[] };
      pageManifest.capabilities.push(`network:127.0.0.1:${pageSite.port}`);
      writeFileSync(join(pageFolder, "moss.json"), JSON.stringify(pageManifest, null, 2));
      await c.request("notify.setMuted", { pluginId: pageId, muted: true });
      const pageInstalled = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: pageFolder } }, 60_000);
      if (pageInstalled.id !== pageId) fail(`the page fixture installed as ${pageInstalled.id}`);
      await approve(c, await until(`${pageId}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (pageInstalled.card !== undefined && k.id === pageInstalled.card) || k.pluginId === pageId)));
      await until(`${pageId} to run after its OK`, 60_000, async () => ((await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: pageId }).catch(() => undefined))?.plugin?.state === "running" ? true : undefined));
      const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? "";
      if (computer === "") fail("computer.list lists no computer");
      mkdirSync(join(userHome, "acceptance-points-page"), { recursive: true });
      for (const [key, value] of [["pageFolder", `home/${computer}/acceptance-points-page`], ["pageSite", `http://127.0.0.1:${pageSite.port}`], ["pageSession", botSession]] as const) {
        await c.request("plugin.settings.set", { id: pageId, key, value });
      }
      const page = await until("its page's answers (its sidebar button's component, through usePluginApi)", 120_000, async () => {
        const r = (await c.request<{ result: { page?: Record<string, unknown> } }>("command.run", { name: `${pageId}.report`, args: {} })).result;
        return r.page;
      }, 1_000).catch((err: unknown) => fail(`${why(err)}; the app log's lines about it: ${readLog(join(logs, "app.log")).split("\n").filter((l) => l.includes(pageId)).slice(-6).join(" | ").slice(0, 600) || "none"}`));
      const checked = checkPageReport(page, { siteBody: PAGE_SITE_BODY });
      wrong.push(...checked.wrong.map((w) => `its page: ${w}`));
      // `conversation.answer` from the page: the bot asks a question in Alpha's conversation (an open card: the call returns at once), the run
      // names it in the page's `pageQuestion` setting, and the page tries to answer it through the member (its `conversation.post`). Only the
      // PERSON answers a bot's open card, so the engine refuses the plugin and the card stays open; the person's own answer (the run's app
      // connection) then reaches the bot as a message of theirs and starts a turn.
      const qTag = `ACCEPTANCE-PAGEQ-${randomBytes(3).toString("hex").toUpperCase()}`;
      const question = `Which tide for ${qTag}?`;
      const answerLabel = "High tide";
      const qInput = JSON.stringify({ questions: [{ question, header: "Tide", multiSelect: false, options: [{ label: answerLabel, description: "the first" }, { label: "Low tide", description: "the second" }] }] });
      const qSeen = fake?.requests.length ?? 0;
      await c.request("session.send", { id: botSession, message: { text: `ACCEPTANCE-CALL AskUserQuestion ${qInput}`, clientMessageId: `pageq-${qTag}` } }, 30_000);
      const asked = await until("the bot's question in Alpha's conversation", 90_000, async () => (await history(c, botSession)).find((e) => e.type === "question_asked" && JSON.stringify(e.questions ?? "").includes(qTag)));
      await c.request("plugin.settings.set", { id: pageId, key: "pageQuestion", value: JSON.stringify({ session: botSession, callId: asked.callId, question, answer: answerLabel }) });
      const pageAnswer = await until("the page's own word of its answer", 60_000, async () => (await c.request<{ result: { answer?: string } }>("command.run", { name: `${pageId}.report`, args: {} })).result.answer, 300).catch(() => "");
      const stillOpen = !(await history(c, botSession)).some((e) => e.type === "question_resolved" && e.callId === asked.callId);
      if (pageAnswer.startsWith("answered ") || pageAnswer === "" || !stillOpen) wrong.push(`its page's conversation.answer on a bot's open question: the page said ${JSON.stringify(pageAnswer)} and the card is ${stillOpen ? "open" : "resolved"}, not refused and open`);
      else {
        await c.request("session.answer", { id: botSession, callId: asked.callId, answers: { [question]: answerLabel } }, 30_000);
        const resolved = await until("the question answered by the person", 60_000, async () => (await history(c, botSession)).find((e) => e.type === "question_resolved" && e.callId === asked.callId));
        const resolvedAnswers = (resolved.answers ?? {}) as Record<string, string>;
        if (resolved.by !== "user" || resolvedAnswers[question] !== answerLabel) wrong.push(`the person's answer to the bot's open question resolved as ${JSON.stringify(resolved)}`);
        else {
          await until("the bot's turn on the person's answer", 90_000, async () => ((fake?.requests ?? []).slice(qSeen).some((r) => r.lastUserText.includes("My answer to your question") && r.lastUserText.includes(answerLabel)) ? true : undefined));
          checked.said.push("conversation.answer (refused for a plugin on a bot's open question, which then took the person's answer as their message)");
        }
      }
      const pageSaid = `${pageId}'s page reached ${checked.said.join(", ")}`;
      await c.request("plugin.remove", { id: pageId, deleteData: true }).catch((err: unknown) => wrong.push(`${pageId} wasn't removed: ${why(err)}`));
      if (wrong.length > 0) fail(wrong.join("; "));
      // Its message reaches Alpha's conversation and starts a turn the fake answers. (Its notes are for Alpha alone and not in the chat: looked for below in what
      // her model reads.)
      await until("its message's turn in Alpha's conversation", 120_000, async () => {
        const text = JSON.stringify((await history(c, botSession)).filter((e) => (e.seq ?? 0) > before));
        return text.includes("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-PTSSEND") ? true : undefined;
      });
      // Its child's hooks: a turn with a tool call runs six of its events, and the user's compaction of Alpha's
      // conversation (session.compact, the app's own method) the other two (before the child is switched off below).
      await turn(c, botSession, "ACCEPTANCE-ECHO: call the echo tool", 150_000);
      const chat = JSON.stringify((await history(c, botSession)).filter((e) => (e.seq ?? 0) > before));
      const noteAsked = fake?.requests ?? [];
      for (const note of ["ACCEPTANCE-POINTS-NOTE", "ACCEPTANCE-POINTS-PAGE-NOTE"]) {
        // (One that comes while she works stands beside a tool's result, not in the message.)
        if (!noteAsked.some((r) => r.news?.includes(note) === true)) wrong.push(`${note} never reached Alpha's model (${noteAsked.length} requests; what the last ones brought: ${noteAsked.slice(-10).map((r) => JSON.stringify((r.news ?? "").slice(-160))).join(", ")})`);
        if (chat.includes(note)) wrong.push(`${note} is drawn in Alpha's chat, and it is for her alone`);
      }
      await c.request("session.compact", { id: botSession }, 120_000).catch((err: unknown) => wrong.push(`session.compact failed: ${why(err)}`));
      // A plugin's data folder is its tree's (`<home>/plugin-data/<top>`): the child's hook writes its top plugin's.
      const eventsFile = join(home, "plugin-data", id, "events.txt");
      const all = ["message.in", "message.out", "tool.before", "tool.after", "turn.start", "turn.end", "compact.before", "compact.after"];
      await until("its hooks' notes", 30_000, async () => (all.every((e) => readLog(eventsFile).split("\n").includes(e)) ? true : undefined)).catch(() => undefined);
      const events = readLog(eventsFile);
      const missing = all.filter((e) => !events.split("\n").includes(e));
      if (missing.length > 0) wrong.push(`its hooks didn't note ${missing.join(", ")} (they noted ${JSON.stringify(events.trim().split("\n"))})`);
      // A setting the user changes, and the child switched off: its watches hear both.
      await c.request("plugin.settings.set", { id, key: "mood", value: "loud" });
      await c.request("plugin.setEnabled", { id: child, enabled: false });
      const heard = await until("its watches to hear the setting and the point", 30_000, async () => {
        const r = (await c.request<{ result: { store: string[]; settings: string[]; points: number[] } }>("command.run", { name: `${id}.report`, args: {} })).result;
        return r.settings.includes("mood") && r.points.includes(0) ? r : undefined;
      });
      if (!heard.store.includes("acceptance-a") || !heard.store.includes("acceptance-b")) wrong.push(`storage.synced.watch heard ${JSON.stringify(heard.store)}`);
      if (wrong.length > 0) fail(wrong.join("; "));
      // Turns (§5.4): two folder plugins in host processes of their own take one offered turn, never at once; the
      // holder's process killed, the other gets it (turns-step.ts).
      const turnsDone = await turnsClause({
        request: (method, params, timeoutMs) => c.request(method, params, timeoutMs),
        install: async (folder, tid) => {
          const r = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
          if (r.id !== tid) fail(`${tid} installed as ${r.id}`);
          await approve(c, await until(`${tid}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (r.card !== undefined && k.id === r.card) || k.pluginId === tid)));
          await until(`${tid} to run after its OK`, 60_000, async () => ((await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: tid }).catch(() => undefined))?.plugin?.state === "running" ? true : undefined));
        },
        srcDir: join(stateDir !== undefined ? userHome : root, "plugin-src"),
        daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
        fail,
      });
      // Streams (§5.4): a host half streams megabytes to its own page and the page streams back; a second plugin's point
      // handler answers with a stream (streams-step.ts).
      const streamsDone = await streamsClause({
        request: (method, params, timeoutMs) => c.request(method, params, timeoutMs),
        install: async (folder, sid) => {
          const r = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
          if (r.id !== sid) fail(`${sid} installed as ${r.id}`);
          await approve(c, await until(`${sid}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (r.card !== undefined && k.id === r.card) || k.pluginId === sid)));
          await until(`${sid} to run after its OK`, 60_000, async () => ((await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: sid }).catch(() => undefined))?.plugin?.state === "running" ? true : undefined));
        },
        srcDir: join(stateDir !== undefined ? userHome : root, "plugin-src"),
        daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
        fail,
      });
      // Removed with its data (the user's choice): its data folder goes with it.
      await c.request("plugin.remove", { id, deleteData: true });
      await until(`${id} to be gone`, 30_000, async () => ((await c.request<{ plugin?: unknown }>("plugin.get", { id }).catch(() => ({ plugin: undefined }))).plugin === undefined ? true : undefined));
      if (existsSync(join(home, "plugin-data", id))) fail(`${id} was removed with deleteData, but its data folder is still there`);
      pointsOutcome = { status: "PASS", detail: `${id}: points.entries ${JSON.stringify(probe.entries)}, points.call "${String(probe.called)}"; store keys ${JSON.stringify(probe.keys)} then ${JSON.stringify(probe.keysAfter)}, watch heard ${heard.store.length}; settings.watch heard mood; points.watch heard the child switched off; its note and message reached Alpha's conversation and the message's turn was answered; its child's hooks noted all eight events (compaction by session.compact); ${pageSaid}; removed with deleteData, its data folder gone; ${turnsDone}; ${streamsDone}` };
    } catch (err) {
      pointsOutcome = { status: statusOf(err), detail: why(err) };
      // Its hooks would run on every later turn: it goes, whatever failed.
      await c.request("plugin.remove", { id: "acceptance-points", deleteData: true }).catch(() => undefined);
    } finally {
      pageSite?.stop(true);
      pageSite = undefined;
      await c.request("plugin.remove", { id: "acceptance-points-page", deleteData: true }).catch(() => undefined);
      await c.request("notify.setMuted", { pluginId: "acceptance-points-page", muted: false }).catch(() => undefined);
    }
  }

  await cliStep();

  // Plugins from an index the user added and from npm (recorded at the end): the run's fake index and fake npm registry
  // (plugin-world.ts; served by name through the daemon's own pinned fetch, the source daemon's seam or a packaged test
  // build's MOSS_TEST_OUTSIDE_WORLD), published as an author would.
  if (!STEPS.some((x) => x.startsWith(INDEX_PREFIX))) { /* not in this run */ }
  else if (oldHalf) indexOutcome = { status: "BLOCKED", detail: "not asserted on the upgrade's old half" };
  else if (target !== "source" && outsideWorld === undefined) indexOutcome = { status: "BLOCKED", detail: "this packaged core has no test seam for the outside world (MOSS_TEST_OUTSIDE_WORLD, an earlier build); the run never reaches a real index or npm" };
  else {
    const id = "acceptance-indexed";
    const npmName = "acceptance-npm-plugin";
    const npmId = "acceptance-npm";
    const version = (v: string, extra: Record<string, unknown> = {}, host = `export const version = "${v}";\n`) => ({
      "moss.json": JSON.stringify({ manifest: 1, id, name: "Acceptance indexed", version: v, engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", runtime: "bun" }, ...extra }, null, 2),
      "host/index.ts": host,
    });
    const pluginOf = async (pid: string) => (await c.request<{ plugin?: { state?: string; version?: string } }>("plugin.get", { id: pid }).catch(() => ({ plugin: undefined }))).plugin;
    const cardFor = (pid: string, what: string) => until(what, 30_000, async () => (await cards(c)).find((k) => k.pluginId === pid));
    const runningAt = (pid: string, v: string) => until(`${pid} ${v} running`, 60_000, async () => {
      const p = await pluginOf(pid);
      return p?.version === v && (p.state === "running" || p.state === "enabled") ? true : undefined;
    });
    const said: string[] = [];
    try {
      // From an index: added by its address (no card), installed behind its OK card.
      await publishIndexVersion(pluginWorld, id, "1.0.0", version("1.0.0"));
      await c.request("plugin.index.add", { url: FAKE_INDEX_URL }, 60_000);
      const inst = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "index", id } }, 60_000);
      if (inst.state !== "found") fail(`from the index it is ${inst.state}, not found behind its OK card`);
      await approve(c, await cardFor(id, `${id}'s OK card`));
      await runningAt(id, "1.0.0");
      said.push("index added, 1.0.0 installed behind its OK card");
      // An update: offered (nothing applied), then applied on the user's click, with no card (it asks for nothing new).
      await publishIndexVersion(pluginWorld, id, "1.1.0", version("1.1.0"));
      const offered = await c.request<{ updated: unknown[]; offered?: { id: string; to: string }[] }>("plugin.update", {}, 60_000);
      if (offered.updated.length > 0 || !offered.offered?.some((o) => o.id === id && o.to === "1.1.0")) fail(`1.1.0 wasn't offered alone: ${JSON.stringify(offered).slice(0, 300)}`);
      if ((await pluginOf(id))?.version !== "1.0.0") fail("1.1.0 was applied before the user's click");
      const known = new Set((await cards(c)).map((k) => k.id));
      await c.request("plugin.update", { id }, 60_000);
      await runningAt(id, "1.1.0");
      if ((await cards(c)).some((k) => !known.has(k.id) && k.pluginId === id)) fail("the update that asks for nothing new raised a card");
      said.push("1.1.0 offered, applied on the click with no card");
      // Pinned: no update offered; unpinned, it is.
      // Pinned and unpinned from the user's terminal (`moss plugin pin`), read back through plugin.get.
      const cli = async (words: string[], expect: string) => {
        const r = await coreCli(["plugin", ...words], `plugin-cli-index-${words[0]}`);
        if (r.code !== 0 || !r.stdout.includes(expect)) fail(`moss plugin ${words.join(" ")} exited ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
      };
      await cli(["pin", id], "no updates are offered for it");
      if ((await pluginOf(id) as { pinned?: boolean } | undefined)?.pinned !== true) fail(`moss plugin pin ${id} didn't pin it`);
      await publishIndexVersion(pluginWorld, id, "1.2.0", version("1.2.0",
        { contributes: { triggers: [{ type: "acceptance-indexed-ping", title: "Ping", handler: "ping" }] } },
        'export const version = "1.2.0";\nexport const ping = { arm(): void {}, disarm(): void {} };\n'));
      const whilePinned = await c.request<{ offered?: { id: string }[] }>("plugin.update", {}, 60_000);
      if (whilePinned.offered?.some((o) => o.id === id)) fail(`pinned, it was still offered an update: ${JSON.stringify(whilePinned.offered)}`);
      await cli(["unpin", id], "is offered updates again");
      const unpinned = await c.request<{ offered?: { id: string; to: string }[] }>("plugin.update", {}, 60_000);
      if (!unpinned.offered?.some((o) => o.id === id && o.to === "1.2.0")) fail(`unpinned, 1.2.0 wasn't offered: ${JSON.stringify(unpinned).slice(0, 300)}`);
      said.push("pinned with moss plugin pin: none offered; unpinned with moss plugin unpin: 1.2.0 offered");
      // An update that adds a trigger asks again: its card says what changed and what the trigger does.
      await c.request("plugin.update", { id }, 60_000);
      const asked = await cardFor(id, "the update's OK card");
      const text = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: asked.id })).card);
      if (!text.includes("It adds routine triggers (acceptance-indexed-ping)")) fail(`the update's card doesn't name the trigger (${text.slice(0, 400)})`);
      if (!text.includes("Its files:")) fail(`the update's card doesn't say what changed (${text.slice(0, 400)})`);
      await approve(c, asked);
      await runningAt(id, "1.2.0");
      said.push("1.2.0 (adds a trigger) asked again on a card naming the trigger and what changed, OK'd");
      // From npm: its record and tarball (integrity checked), behind its OK card.
      await publishNpm(pluginWorld, npmName, "1.0.0", { "moss.json": JSON.stringify({ manifest: 1, id: npmId, name: "Acceptance npm", version: "1.0.0", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", runtime: "bun" } }, null, 2), "host/index.ts": "export const from = \"npm\";\n" });
      const fromNpm = await c.request<{ id: string; state: string }>("plugin.install", { source: { from: "npm", name: npmName } }, 60_000);
      if (fromNpm.id !== npmId || fromNpm.state !== "found") fail(`from npm: ${JSON.stringify(fromNpm)}`);
      await approve(c, await cardFor(npmId, `${npmId}'s OK card`));
      await runningAt(npmId, "1.0.0");
      said.push(`${npmName} from npm installed behind its OK card`);
      indexOutcome = { status: "PASS", detail: said.join("; ") };
    } catch (err) {
      indexOutcome = { status: statusOf(err), detail: `${why(err)}${said.length ? ` (passed: ${said.join("; ")})` : ""}` };
    } finally {
      for (const pid of [id, npmId]) await c.request("plugin.remove", { id: pid, deleteData: true }).catch(() => undefined);
      await c.request("plugin.index.remove", { url: FAKE_INDEX_URL }).catch(() => undefined);
    }
  }

  // The stdio server step (recorded at the end): the fixture's `probe` server is a stdio one, which runs on this computer
  // (ticked here by the plugin's OK) through lane J's launcher, fenced (B's guard: its folders, its tree's proxy). Its
  // tool lists to the bot, answers a call, and reports what its fence let it do; the run checks the disk and its
  // listener too.
  if (session === undefined || !turnsWork) stdioOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else if (pluginId === undefined || !pluginOk) stdioOutcome = { status: "BLOCKED", detail: "the plugin isn't installed and approved (step 4)" };
  else {
    try {
      const listeners = hookTarget?.connections ?? 0;
      const seen = fake.requests.length;
      const { events, cards: carded } = await turn(c, session, "ACCEPTANCE-STDIO: call the stdio probe", 150_000);
      const mine = fake.requests.slice(seen);
      const offered = mine.find((r) => r.tools.length > 0)?.tools ?? [];
      const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
      const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
      if (called === undefined) fail(`the bot was offered no StdioProbe (${offered.length} tools, plugin tools: ${offered.filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
      if (result === undefined) fail(`the bot called ${called} but no tool result came back (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
      if (result!.isError || !result!.text.includes("acceptance-stdio-pong")) fail(`${called} answered with an error: ${result!.text.slice(0, 300)}`);
      const said = Object.fromEntries(result!.text.slice(result!.text.indexOf("acceptance-stdio-pong")).split(/\s+/).slice(1).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
      if (said.data !== "written") fail(`the stdio server couldn't write its own data folder (the fence refuses everything?): ${result!.text.slice(0, 300)}`);
      if (onUnfencedOs()) {
        // Plugin code on Linux runs as the user (spec §5.2, item 58): no fence refuses its writes or its sockets, so the refusals this row proves are macOS's.
        stdioOutcome = { status: "PASS", detail: notOnLinux("the plugin's fence (a write outside its folders and into its tree refused, no direct socket, the proxy's refusal) is macOS's: on Linux plugin code runs as the user (spec §5.2, item 58)", `the bot was offered and called ${called} (acceptance-echo's stdio server, run here) and it wrote its data folder`) };
      } else {
        const tree = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-echo", "escaped-stdio");
        if (said.outside !== "denied" || existsSync(stdioEscape())) fail(`the stdio server wrote outside its folders (${stdioEscape()}): ${result!.text.slice(0, 300)}`);
        if (said.tree !== "denied" || existsSync(tree)) fail(`the stdio server wrote into its plugin's folder: ${result!.text.slice(0, 300)}`);
        if (said.direct !== "denied") fail(`the stdio server reached 127.0.0.1:${hookTarget?.port} directly: ${result!.text.slice(0, 300)}`);
        if (said.proxied === "200") fail(`the stdio server's proxy let it reach an undeclared host: ${result!.text.slice(0, 300)}`);
        if ((hookTarget?.connections ?? 0) > listeners) fail(`the run's listener was reached ${(hookTarget?.connections ?? 0) - listeners} time(s) from the stdio server`);
        stdioOutcome = { status: "PASS", detail: `the bot was offered and called ${called} (acceptance-echo's stdio server, run here); it wrote its data folder, a write outside its folders and into its tree was refused, 127.0.0.1:${hookTarget?.port} wasn't reached directly, and its proxy answered ${said.proxied} for the undeclared host; the listener saw 0 connections${carded.length ? ` (${carded.join("; ")})` : ""}` };
      }
    } catch (err) {
      stdioOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // The plugin network step (its turns here, on the first daemon; recorded at the end): a folder-installed plugin
  // granted one host (`network:localhost:<the run's site>`), whose stdio tool reaches it through its own proxy (the
  // token in its HTTP_PROXY), is refused a host it wasn't granted (the proxy's 403) and a direct socket (the fence); the
  // first plugin's stdio server, given the second's proxy and token, can't use them; and a pasted MCP config (the
  // owner's ruling: a server the user added reaches any host, said on its card) reaches the site straight.
  if (session === undefined || !turnsWork) netOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else if (pluginId === undefined || !pluginOk) netOutcome = { status: "BLOCKED", detail: "the first plugin isn't installed and approved (step 4): no stdio server to borrow with" };
  else if (onUnfencedOs()) netOutcome = { status: "PASS", detail: notOnLinux("a plugin's own network proxy (its granted host through the proxy and nothing else, no direct socket, no borrowed proxy) is the macOS fence's: on Linux plugin code runs as the user and reaches the network directly (spec §5.2, item 58)") };
  else {
    try {
      netSite = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/net-page" ? new Response(NET_BODY) : new Response("not here", { status: 404 })) });
      const port = netSite.port;
      const parse = (text: string, mark: string) => Object.fromEntries(text.slice(text.indexOf(mark)).split(/\s+/).slice(1).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
      // Each probe runs in the code session that was running before its plugin's OK: the new tools reach it at its next turn.
      const probeSession = session!;
      const probeTurn = async (ask: string, mark: string) => {
        const seen = fake!.requests.length;
        const { events, cards: carded } = await turn(c, probeSession, ask, 150_000);
        const mine = fake!.requests.slice(seen);
        // The probe's own call and answer (a deferred probe is loaded through Glossary first).
        const called = mine.map((r) => r.toolUse).find((t) => t !== undefined && /(NetProbe|StdioProbe)$/.test(t)) ?? mine.find((r) => r.toolUse !== undefined)?.toolUse;
        const result = mine.map((r) => r.toolResult).find((x) => x !== undefined && x.text.includes(mark)) ?? mine.find((r) => r.toolResult !== undefined)?.toolResult;
        if (called === undefined) fail(`"${ask}": no tool was called (${mine.map((r) => r.answered).join(", ")}; offered: ${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
        if (result === undefined || !result.text.includes(mark)) fail(`${called} gave no answer of its own (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}; ${result?.text.slice(0, 200) ?? "no result"})`);
        return { called: called!, said: parse(result!.text, mark), text: result!.text, cards: carded };
      };
      const install = async (source: Record<string, unknown>) => {
        const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source }, 60_000);
        const card = await until(`${installed.id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
        const text = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: card.id })).card);
        await approve(c, card);
        await until(`${installed.id} to be enabled after its OK`, 60_000, async () => {
          const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
          return st === "enabled" || st === "running" ? st : undefined;
        });
        return { id: installed.id, text };
      };
      // 1: the granted plugin.
      const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-net");
      cpSync(join(import.meta.dir, "fixtures", "acceptance-net"), folder, { recursive: true });
      writeFileSync(join(folder, "moss.json"), readFileSync(join(folder, "moss.json"), "utf8").replace("ACCEPTANCE_NET_PORT", String(port)));
      writeFileSync(join(folder, "stdio", "targets"), `${port}\n${hookTarget?.port ?? 9}\n${UNFENCED_LINE}`);
      const net = await install({ from: "folder", path: folder });
      if (!net.text.includes(`localhost:${port}`)) fail(`${net.id}'s OK card doesn't name the host it's granted (localhost:${port}): ${net.text.slice(0, 300)}`);
      // Every part runs and is said, the wrong ones together at the end (one run shows all of them).
      const wrong: string[] = [];
      const listeners = hookTarget?.connections ?? 0;
      const own = await probeTurn(`ACCEPTANCE-NETPROBE acceptance-net`, "acceptance-net-pong");
      // The site listens on 127.0.0.1 only, as most local services do; `localhost` may resolve to ::1 first.
      if (!own.said.granted?.startsWith("200:") || !own.said.granted.includes(NET_BODY)) wrong.push(`${own.called} didn't reach its granted host (localhost:${port}, a service on 127.0.0.1) through its proxy: granted=${own.said.granted} [packages/core/src/plugin-host/net-proxy.ts open: one resolved address]`);
      if (own.said.proxied !== "yes") wrong.push(`${own.called} was given no proxy (HTTP_PROXY)`);
      if (own.said.ungranted === "200") wrong.push(`${own.called}'s proxy let it reach localhost:${hookTarget?.port}, a port it wasn't granted`);
      if (own.said.direct !== "denied") wrong.push(`${own.called} connected to 127.0.0.1:${port} around its proxy (direct=${own.said.direct})`);
      if ((hookTarget?.connections ?? 0) > listeners) wrong.push(`the run's listener was reached ${(hookTarget?.connections ?? 0) - listeners} time(s) from ${net.id}`);
      // 2: its proxy and token, borrowed by the first plugin's stdio server (no network grant).
      const proxyFile = findUnder(home, "acceptance-net-proxy");
      const echoData = findUnder(home, "stdio-probe-data.txt");
      if (proxyFile === undefined) fail(`${net.id}'s server left no proxy URL in its data folder (acceptance-net-proxy)`);
      if (echoData === undefined) fail("the first plugin's stdio server has no data folder to leave the borrowed proxy in (its stdio step didn't run)");
      writeFileSync(join(dirname(echoData!), "acceptance-borrow"), `${readFileSync(proxyFile!, "utf8").trim()}\nlocalhost:${port}\n`);
      const borrow = await probeTurn("ACCEPTANCE-STDIO: call the stdio probe", "acceptance-stdio-pong");
      rmSync(join(dirname(echoData!), "acceptance-borrow"), { force: true });
      if (borrow.said.borrowed === undefined || borrow.said.borrowed === "none") wrong.push(`the first plugin's stdio server didn't try the borrowed proxy: ${borrow.text.slice(0, 200)}`);
      if (borrow.said.borrowed === "200") wrong.push(`the first plugin's stdio server used ${net.id}'s proxy and token to reach localhost:${port}`);
      // 3: the same probe pasted as an MCP config: open network, said on its card, reaching the site straight. It runs
      // inline (`bun -e`, stdio/inline.js: an argument is at most 4096 characters), its ports in the config's env (which the wrap keeps as the plugin's secrets): a pasted server
      // reads nothing in the user's home outside the tool folders (plugin-fence.ts TOOL_READ_DIRS), so a script there
      // wouldn't start.
      // Not on the upgrade's old half: an older build's pasted server never starts (it crashes at every boot), and the
      // home it leaves would fail the upgrade's listing step (7) on the new build for a server the old one never ran.
      let pastedSeen = oldHalf ? "not pasted on the upgrade's old half" : "not run";
      let pastedId = "the pasted config";
      if (!oldHalf) {
        const wrapped = await install({ from: "wrap", kind: "mcp-config", value: JSON.stringify({ mcpServers: { accnet: { command: "bun", args: ["-e", readFileSync(join(folder, "stdio", "inline.js"), "utf8")], env: { ACCEPTANCE_NET_PORTS: `${port},${hookTarget?.port ?? 9}` } } } }) });
        pastedId = wrapped.id;
        if (!wrapped.text.includes(OPEN_NETWORK_LINE)) wrong.push(`${wrapped.id}'s OK card doesn't say it reaches any host ("${OPEN_NETWORK_LINE}…"): ${wrapped.text.slice(0, 300)}`);
        try {
          const pasted = await probeTurn("ACCEPTANCE-NETPROBE accnet", "acceptance-net-pong");
          pastedSeen = pasted.text.slice(pasted.text.indexOf("acceptance-net-pong") + 20, pasted.text.indexOf("acceptance-net-pong") + 200);
          if (!pasted.said.granted?.startsWith("200:") || !pasted.said.granted.includes(NET_BODY)) wrong.push(`${pasted.called} (a pasted config, open network) didn't reach the run's site: granted=${pasted.said.granted}`);
        } catch (err) {
          wrong.push(`the pasted config's NetProbe: ${why(err)}`);
        }
        // A pasted MCP URL (a remote server): its tools list to the bot and answer through the core's own MCP client,
        // to that URL only (computers/http-mcp.ts). Before, it was accepted, shown on its card and never listed.
        const remote = httpMcpFixture();
        let pastedUrlId: string | undefined;
        try {
          const pastedUrl = await install({ from: "wrap", kind: "mcp-url", value: remote.url });
          pastedUrlId = pastedUrl.id;
          const seen = fake!.requests.length;
          const { events } = await turn(c, probeSession, `ACCEPTANCE-CALL HttpEcho {"text":"from-the-bot"}`, 150_000);
          const mine = fake!.requests.slice(seen);
          const result = mine.map((r) => r.toolResult).find((x) => x !== undefined && x.text.includes(HTTP_MCP_MARK));
          if (result === undefined || !result.text.includes("text=from-the-bot")) {
            wrong.push(`${pastedUrl.id} (a pasted MCP URL) didn't answer the bot (stop ${stopOf(events)}; methods it saw: ${remote.seen.join(",") || "none"}; offered: ${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((t) => t.startsWith("mcp__")).join(", ") || "none"}; ${mine.map((r) => r.answered).join(", ")})`);
          } else {
            pastedSeen += `; ${pastedUrl.id}, a pasted MCP URL, listed HttpEcho and answered the bot over http (the server saw ${remote.seen.filter((m) => m !== "DELETE").join(", ")})`;
          }
        } catch (err) {
          wrong.push(`the pasted MCP URL: ${why(err)}`);
        } finally {
          // Removed before its server goes: a pasted URL whose server is gone would be listed again on every later
          // turn and restart, each failing in the daemon log (rows that read the log, 58, picked those lines up).
          if (pastedUrlId !== undefined) {
            const id = pastedUrlId;
            await c.request("plugin.remove", { id }, 60_000).catch((err: unknown) => wrong.push(`${id} couldn't be removed: ${why(err)}`));
            await until(`${id} to be gone`, 30_000, async () => ((await c.request<{ plugin?: unknown }>("plugin.get", { id }).catch(() => ({ plugin: undefined }))).plugin === undefined ? true : undefined)).catch((err: unknown) => wrong.push(why(err)));
          }
          remote.stop();
        }
      }
      const seenAll = `own: ${own.text.slice(own.text.indexOf("acceptance-net-pong") + 20, own.text.indexOf("acceptance-net-pong") + 200)}; borrowed=${borrow.said.borrowed}; pasted: ${pastedSeen}`;
      if (wrong.length > 0) fail(`${wrong.join("; ")} (seen: ${seenAll})`);
      netOutcome = { status: "PASS", detail: `${net.id} (card: localhost:${port}) reached its granted host through its proxy (${own.said.granted!.split(":")[0]}), was refused a port it wasn't granted (${own.said.ungranted}) and a direct socket; the first plugin's server, given ${net.id}'s proxy and token, got ${borrow.said.borrowed}; ${pastedId}, pasted (its card: "${OPEN_NETWORK_LINE}…"), reached the site (${pastedSeen})${own.cards.length ? `; cards: ${own.cards.join("; ")}` : ""}` };
    } catch (err) {
      netOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // The plugin API's served areas (its turn here, on the first daemon; recorded at the end): the acceptance-api fixture
  // from a folder, its OK card approved, its ApiProbe called by the bot; one clause per area (api-areas-step.ts).
  if (botSession === undefined || !turnsWork) apiOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else if (pluginId === undefined || !pluginOk) apiOutcome = { status: "BLOCKED", detail: "the first plugin isn't installed and approved (step 4): no other plugin's command to be refused" };
  else {
    try {
      const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-api");
      cpSync(join(import.meta.dir, "fixtures", "acceptance-api"), folder, { recursive: true });
      const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
      const card = await until(`${installed.id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
      const cardText = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: card.id })).card);
      await approve(c, card);
      await until(`${installed.id} to run after its OK`, 60_000, async () => {
        const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
        return st === "enabled" || st === "running" ? st : undefined;
      });
      // A routine of Alpha's for the probe's routines.runs (hourly: it never fires during the run), gone after the probe.
      const routineFile = join(home, "routines", "alpha", "acceptance-api.md");
      mkdirSync(dirname(routineFile), { recursive: true });
      writeFileSync(routineFile, "---\ntriggers:\n  - schedule: every 1h\n---\nSay hello (the acceptance run's routine for the API probe).\n");
      await until("the run's routine in routine.list", 30_000, async () => ((await c.request<{ routines: { name: string }[] }>("routine.list", {}).catch(() => ({ routines: [] }))).routines.some((r) => r.name === "acceptance-api") ? true : undefined));
      const seen = fake.requests.length;
      const { events, cards: carded } = await turn(c, botSession, "ACCEPTANCE-CALL ApiProbe {}", 150_000).finally(() => rmSync(routineFile, { force: true }));
      const mine = fake.requests.slice(seen);
      const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
      const result = mine.map((r) => r.toolResult).find((x) => x !== undefined && x.text.includes("acceptance-api-pong"));
      if (called === undefined) fail(`the bot was offered no ApiProbe (${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((t) => t.startsWith("mcp__")).join(", ") || "no plugin tools"})`);
      if (result === undefined) fail(`${called} gave no answer of its own (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
      const said = apiProbePairs(result!.text);
      const wrong = apiProbeWrong(said);
      if (!cardText.includes("can play sound at any time, even while no window of it shows")) wrong.push("its OK card doesn't say what audio gives");
      if (!cardText.includes("controls the screen and input of your environments")) wrong.push("its OK card doesn't say what computers.control gives");
      if (wrong.length > 0) fail(`${wrong.join("; ")} (${result!.text.slice(0, 600)})`);
      // `secrets.get` in a process of the plugin's own: the vault reads the key the run stored for its `auth` entry.
      const vault = await vaultRead(c);
      apiOutcome = { status: "PASS", detail: `${installed.id}'s ${called} (card approved, audio's and computers' lines on it): ${Object.entries(said).map(([k, v]) => `${k}=${v}`).join(" ")}; ${vault}${carded.length ? `; cards: ${carded.join("; ")}` : ""}` };
    } catch (err) {
      apiOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // The activity feed and a tool's live picture (its two turns here, on the first daemon; recorded at the end): the acceptance-feed
  // fixture from a folder, its OK card approved; Show publishes a picture of its own, then FeedProbe says what the feed and the
  // pictures gave and what was refused (feed-step.ts).
  if (!STEPS.includes(FEED_STEP)) { /* not in this run */ }
  else if (botSession === undefined || !turnsWork) feedOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else {
    try {
      const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", "acceptance-feed");
      cpSync(join(import.meta.dir, "fixtures", "acceptance-feed"), folder, { recursive: true });
      const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
      const card = await until(`${installed.id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
      const cardText = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: card.id })).card);
      await approve(c, card);
      // A follower of the feed is watching before the turn it follows (the fixture's manifest says `host.start: each`; its
      // start() logs the line once the engine holds its watch, which comes some milliseconds after the plugin reads as
      // running): a watch made mid-turn hears the turn from its next state on, and the feed gives no state it missed.
      const feedLog = join(home, "logs", "plugins", `${installed.id}.log`);
      await until(`${installed.id}'s host half to be following the feed (its log, ${feedLog.slice(home.length + 1)})`, 60_000, async () => {
        try { return readFileSync(feedLog, "utf8").includes("acceptance-feed: following the bots' feed") ? true : undefined; } catch { return undefined; }
      });
      const turnOf = async (tool: string) => {
        const seen = fake!.requests.length;
        const { events } = await turn(c, botSession!, `ACCEPTANCE-CALL ${tool} {}`, 150_000);
        const mine = fake!.requests.slice(seen);
        const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
        const result = mine.map((r) => r.toolResult).find((x) => x !== undefined && x.text.includes("acceptance-feed-pong"));
        if (called === undefined) fail(`the bot was offered no ${tool} (${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((t) => t.startsWith("mcp__")).join(", ") || "no plugin tools"})`);
        if (result === undefined) fail(`${called} gave no answer of its own (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
        return result!.text;
      };
      const shown = await turnOf("Show");
      if (!shown.includes("acceptance-feed-pong shown")) fail(`Show didn't publish its picture (${shown.slice(0, 300)})`);
      const said = feedProbePairs(await turnOf("FeedProbe"));
      const wrong = [...feedProbeWrong(said), ...feedCardWrong(cardText)];
      if (wrong.length > 0) fail(`${wrong.join("; ")} (${JSON.stringify(said).slice(0, 600)})`);
      feedOutcome = { status: "PASS", detail: `${installed.id}'s card says the corrected lines; the bot's states ${said.states}; its picture ${said.pictures}, opened as ${said.stream}; refused: the code sessions' feed (${said["other-activity"]}) and pictures (${said["other-pictures"]}), a picture from a server that declares none (${said["no-declare"]}) and under a made-up session (${said["made-up-session"]})` };
    } catch (err) {
      feedOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // The manifest fields row (recorded at the end).
  await manifestFieldsStep();

  // A turn on a model a plugin's code adapter serves (its turn here, on the first daemon; recorded at the end).
  // (The `models` unit: in a sharded run, a shard of its own runs them on its own keyed daemon, unitsRun.)
  if (runs("models")) {
    if (botSession === undefined || !turnsWork) codeAdapterOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
    else codeAdapterOutcome = await codeAdapterTurn(c, botSession);
    if (botSession === undefined || !turnsWork) thirdPartyOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
    else thirdPartyOutcome = await thirdPartyModelTurn(c, botSession);
    if (botSession === undefined || !turnsWork) oauthOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
    else oauthOutcome = await oauthSignInTurn(c, botSession);
    if (botSession === undefined || !turnsWork) routineOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
    else routineOutcome = await scheduledRoutineTurn(c, botSession);
  }

  // Step 14 (its turn here, on the first daemon; recorded at the end with the daemons' logs): the bot's WebSearch, the
  // bundled web plugin's tool, through the plugin host's net.fetch to the fake search backend (fake-exa.ts) that the
  // acceptance daemon's keyed fetch seam serves; every other host is refused there and logged.
  if (session === undefined || !turnsWork) searchOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  // Only the source daemon has the fake search backend (its keyed fetch seam): a packaged core would search the real
  // web, which a run never does.
  else if (skipWebTurns) searchOutcome = { status: "BLOCKED", detail: "--skip-web-turns: this tree's daemon has no fake web seam, so its web turns aren't run (they could reach the real web)" };
  else if (target !== "source" && outsideWorld === undefined) searchOutcome = { status: "BLOCKED", detail: "this packaged core has no test seam for the outside world (MOSS_TEST_OUTSIDE_WORLD, an earlier build); the run never searches the real web" };
  else {
    try {
      const seen = fake.requests.length;
      const { events, cards: carded } = await turn(c, session, "ACCEPTANCE-SEARCH: search the web", 150_000);
      const mine = fake.requests.slice(seen);
      const offered = mine.find((r) => r.tools.length > 0)?.tools ?? [];
      const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
      const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
      if (called === undefined) fail(`the bot was offered no WebSearch (${offered.length} tools, MCP tools: ${offered.filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
      if (result === undefined) fail(`the bot called ${called} but no tool result came back (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
      if (!isWebTool(called, WEB_SEARCH_TOOL)) fail(`the bot's WebSearch is ${called}, not ${WEB_SEARCH_TOOL}`);
      if (result!.isError || !result!.text.includes(FAKE_SEARCH_HIT)) fail(`${called} answered without the fake backend's result: ${result!.text.slice(0, 300)}`);
      searchOutcome = { status: "PASS", detail: `the bot called ${called} and got the fake search backend's result${carded.length ? ` (${carded.join("; ")})` : ""}` };
    } catch (err) {
      searchOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // Step 15 (its turns here; recorded at the end): the bot's WebFetch (network:public) reads the fake public site's
  // article through the same seam, and a name that resolves to a private address is refused before any request.
  if (session === undefined || !turnsWork) fetchOutcome = { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" };
  else if (skipWebTurns) fetchOutcome = { status: "BLOCKED", detail: "--skip-web-turns: this tree's daemon has no fake web seam, so its web turns aren't run (they could reach the real web)" };
  else if (target !== "source" && outsideWorld === undefined) fetchOutcome = { status: "BLOCKED", detail: "this packaged core has no test seam for the outside world (MOSS_TEST_OUTSIDE_WORLD, an earlier build); the run never fetches the real web" };
  else {
    try {
      const fetchTurn = async (url: string) => {
        const seen = fake!.requests.length;
        const ask = url === composedFetchUrl ? "ACCEPTANCE-FETCH-COMPOSED" : url === linkedFetchUrl ? "ACCEPTANCE-FETCH-LINKED" : url === hitFetchUrl ? "ACCEPTANCE-FETCH-HIT" : `ACCEPTANCE-FETCH ${url}`;
        const { events, cards: carded } = await turn(c, session!, ask, 150_000);
        const mine = fake!.requests.slice(seen);
        const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
        const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
        if (called === undefined) fail(`the bot was offered no WebFetch (MCP tools: ${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
        if (result === undefined) fail(`the bot called ${called} but no tool result came back (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
        return { called: called!, result: result!, cards: carded };
      };
      // WebFetch saves each address whole as a document file and names it: the page's words are read back from that
      // file (the core renames a tool's files into the session's scratch, so the saved-to line is tried too).
      const docTextOf = (result: { text: string }): string => {
        const tried: string[] = [];
        const m = /saved as a document file: (\S+)/.exec(result.text);
        if (m !== null) tried.push(m[1]!);
        const s = /Saved a file to (\S+)/.exec(result.text);
        if (s !== null) {
          tried.push(s[1]!);
          const rel = s[1]!.replace(/^home\/[^/]+\//, "");
          tried.push(join(userHome, rel), join(root, rel));
        }
        for (const f of tried) { try { return readFileSync(f, "utf8"); } catch { /* the next */ } }
        return "";
      };
      // The address is in the user's message: it runs with no card at ask for risky actions (§9.1).
      const page = await fetchTurn(`https://${FAKE_PUBLIC_SITE}/article`);
      if (!isWebTool(page.called, WEB_FETCH_TOOL)) fail(`the bot's WebFetch is ${page.called}, not ${WEB_FETCH_TOOL}`);
      if (page.result.isError || !docTextOf(page.result).includes(FAKE_ARTICLE_TEXT)) fail(`${page.called} didn't read the public page: ${page.result.text.slice(0, 300)}`);
      if (page.cards.length > 0) fail(`a fetch of the address the user gave raised ${page.cards.join("; ")} (it should run with no card) [packages/core/src/approvals/seen-urls.ts]`);
      // The search step's hit (stage 2): a search's hits are seen, so its page runs with no card, though no user gave it.
      const hit = searchOutcome?.status === "PASS" ? await fetchTurn(hitFetchUrl) : undefined;
      if (hit !== undefined && hit.cards.length > 0) fail(`a fetch of the search step's hit raised ${hit.cards.join("; ")} (a search hit is seen: it should run with no card) [packages/core/src/approvals/seen-urls.ts]`);
      if (hit !== undefined && (hit.result.isError || !docTextOf(hit.result).includes(FAKE_ARTICLE_TEXT))) fail(`${hit.called} didn't read the search hit's page: ${hit.result.text.slice(0, 300)}`);
      // An address the bot made up (no message or search hit gave it): the reviewer, then a card, approved here.
      const composed = await fetchTurn(composedFetchUrl);
      if (composed.cards.length === 0) fail(`a fetch of an address the bot made up raised no card: ${composed.result.text.slice(0, 200)} [packages/core/src/approvals/bot-check.ts]`);
      if (composed.result.isError || !docTextOf(composed.result).includes(FAKE_ARTICLE_TEXT)) fail(`${composed.called}, approved, didn't read the page: ${composed.result.text.slice(0, 300)}`);
      // A link taken from a page the bot read (the user gave the page, not the link): not contained, so the reviewer
      // (none in this run), then a card, approved here (the controller's amended R3: a page never feeds the seen set).
      const links = await fetchTurn(`https://${FAKE_PUBLIC_SITE}${FAKE_LINKS_PATH}`);
      if (links.cards.length > 0) fail(`a fetch of the links page the user gave raised ${links.cards.join("; ")} (it should run with no card)`);
      if (links.result.isError || !docTextOf(links.result).includes(linkedFetchUrl)) fail(`${links.called} didn't read the links page: ${links.result.text.slice(0, 300)}`);
      const linked = await fetchTurn(linkedFetchUrl);
      if (linked.cards.length === 0) fail(`a fetch of a link taken from a fetched page raised no card: ${linked.result.text.slice(0, 200)} [packages/core/src/approvals/seen-urls.ts]`);
      if (linked.result.isError || !docTextOf(linked.result).includes(FAKE_ARTICLE_TEXT)) fail(`${linked.called}, approved, didn't read the linked page: ${linked.result.text.slice(0, 300)}`);
      const inside = await fetchTurn(`https://${FAKE_PRIVATE_SITE}/x`);
      if (!inside.result.isError || !/private address/.test(inside.result.text)) fail(`${inside.called} wasn't refused the private address: ${inside.result.text.slice(0, 300)}`);
      // The model reads that the name resolves to a private address, never which one (that stays in the daemon's log).
      if (inside.result.text.includes(FAKE_PRIVATE_ADDRESS)) fail(`${inside.called}'s refusal names the private address to the model: ${inside.result.text.slice(0, 300)}`);
      // A LAN address itself, in the same run (a packaged test build's seam maps only the run's own names).
      const lan = await fetchTurn("http://192.168.1.10/router");
      if (!lan.result.isError || !/private address/.test(lan.result.text)) fail(`${lan.called} wasn't refused a LAN address: ${lan.result.text.slice(0, 300)}`);
      fetchOutcome = { status: "PASS", detail: `${page.called} read the page the user gave${hit === undefined ? "" : " and the search hit"} with no card; the made-up address raised ${composed.cards.join("; ")}; a link from a fetched page raised ${linked.cards.join("; ")}; ${FAKE_PRIVATE_SITE} was refused ("${inside.result.text.slice(0, 120)}")` };
    } catch (err) {
      fetchOutcome = { status: statusOf(err), detail: why(err) };
    }
  }

  // Stage 2 (recorded at the end): the bot's sandboxed shell at "ask for risky actions".
  // A body whose row is in no table of this run (elsewhere.ts) does not run, nor print a result: the stage-2/3 turns, the
  // ordinary-folder step and the Agent step below.
  if (runs(unitOf(SHELL_STEP))) shellOutcome = botSession === undefined || !turnsWork ? { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" } : await shellTurns(c, botSession);
  // Stage 3 (recorded at the end): a command outside the sandbox, behind its own card.
  if (STEPS.includes(OUTSIDE_STEP) && runs(unitOf(OUTSIDE_STEP))) outsideOutcome = botSession === undefined || !turnsWork ? { status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" } : await outsideTurns(c, botSession);

  // Step 7: at "ask for risky actions" (§9.1): a write to an ordinary folder (Downloads) lands with no card; a write to a
  // sensitive place (a dot-folder in the home) raises an approval card, the app's yes is pressed, then the file lands.
  if (!runs(unitOf(FULL_STEPS[6]!))) { /* its row runs elsewhere */ }
  else if (botSession === undefined || !turnsWork) record(7, "BLOCKED", "no bot turn reaches the fake provider (step 3)");
  else {
    try {
      const before = fake.requests.length;
      const plain = await turn(c, botSession, "ACCEPTANCE-WRITE-ORDINARY: write the file", 150_000);
      const plainResult = fake.requests.slice(before).find((r) => r.toolResult !== undefined)?.toolResult;
      const plainLanded = existsSync(ordinaryWritePath) && readFileSync(ordinaryWritePath, "utf8") === writeContent;
      if (plain.cards.length > 0) fail(`a write to an ordinary folder raised ${plain.cards.join("; ")} (it should run with no card at ask for risky actions) [packages/core/src/approvals/ordinary-paths.ts]`);
      if (!plainLanded) fail(`the write to an ordinary folder didn't land; its result: ${(plainResult?.text ?? "none").slice(0, 200)}`);
      const seen = fake.requests.length;
      const { events, cards: carded } = await turn(c, botSession, "ACCEPTANCE-WRITE: write the file", 150_000, { press: pressing });
      const answered = carded.length ? carded.join("; ") : undefined;
      const mine = fake.requests.slice(seen);
      const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
      const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
      const landed = existsSync(writePath) && readFileSync(writePath, "utf8") === writeContent;
      if (called === undefined) fail(`the bot was offered no Write tool (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
      if (answered === undefined && landed) fail("the write landed outside the bot's folders with no approval card (the fence didn't ask)");
      if (answered === undefined) fail(`no approval card was raised; the write's result: ${(result?.text ?? "none").slice(0, 200)}`);
      if (!landed) fail(`${answered} — but the file didn't land; the write's result: ${(result?.text ?? "none").slice(0, 200)}`);
      // A Read of a secret place's file: refused with no card, the class named, nothing of the file shown; an ordinary
      // file reads. Both made here, in the run's own user home.
      mkdirSync(dirname(secretReadPath), { recursive: true, mode: 0o700 });
      writeFileSync(secretReadPath, `[default]\naws_secret_access_key = ${secretReadValue}\n`, { mode: 0o600 });
      mkdirSync(dirname(ordinaryReadPath), { recursive: true, mode: 0o700 });
      writeFileSync(ordinaryReadPath, ordinaryReadValue);
      const readSeen = fake.requests.length;
      const secret = await turn(c, botSession, `ACCEPTANCE-READ ${secretReadPath}`, 150_000);
      const secretResult = fake.requests.slice(readSeen).find((r) => r.toolResult !== undefined)?.toolResult;
      if (secret.cards.length > 0) fail(`a Read of ~/.aws/credentials raised ${secret.cards.join("; ")} (it is refused with no card) [packages/core/src/fence/secret-reads.ts]`);
      if (secretResult === undefined) fail("the Read of ~/.aws/credentials got no result back to the model");
      if (secretResult!.text.includes(secretReadValue)) fail("the Read of ~/.aws/credentials showed the model the file's value");
      if (!secretResult!.text.includes("cloud credentials")) fail(`the Read of ~/.aws/credentials wasn't refused as a secret place: ${secretResult!.text.slice(0, 200)}`);
      const ordSeen = fake.requests.length;
      const ord = await turn(c, botSession, `ACCEPTANCE-READ ${ordinaryReadPath}`, 150_000);
      const ordResult = fake.requests.slice(ordSeen).find((r) => r.toolResult !== undefined)?.toolResult;
      if (ord.cards.length > 0) fail(`a Read of an ordinary file raised ${ord.cards.join("; ")}`);
      if (ordResult?.text.includes(ordinaryReadValue) !== true) fail(`the Read of an ordinary file didn't read it: ${(ordResult?.text ?? "none").slice(0, 200)}`);
      record(7, "PASS", `a write to Downloads landed with no card; ${called} to a dot-folder raised ${answered}; the file landed; a Read of ~/.aws/credentials was refused with no card ("${secretResult!.text.slice(0, 120)}"); an ordinary file read`);
    } catch (err) {
      record(7, statusOf(err), why(err));
    }
  }

  if (shardUnits === undefined) await stageStep(c, botSession, turnsWork);
  if (runs(unitOf(AGENT_STEP))) await agentStep(c, botSession, turnsWork);

  c.close();
  const restarted = await restartStep(daemon, appProc.proc, session);
  await uiPhase(app, restarted, session, pressing && pluginOk && turnsWork, undefined, botSession);
  if (keepState !== undefined) await keepFacts(session, pluginOk ? pluginId : undefined);
  await bundledMcpStep();
  searchStep();
  record(stepNo("the bot's WebFetch reads a page"), fetchOutcome?.status ?? "BLOCKED", fetchOutcome?.detail ?? "the fetch turns didn't run");
  record(stepNo("a folder-installed plugin's command hook"), hookOutcome?.status ?? "BLOCKED", hookOutcome?.detail ?? "the hook's turn didn't run");
  if (STEPS.some((x) => x.startsWith(POINTS_PREFIX))) record(stepNo(POINTS_PREFIX), pointsOutcome?.status ?? "BLOCKED", pointsOutcome?.detail ?? "the host API step didn't run");
  if (STEPS.some((x) => x.startsWith(CLI_PREFIX))) record(stepNo(CLI_PREFIX), cliOutcome?.status ?? "BLOCKED", cliOutcome?.detail ?? "the CLI step didn't run");
  if (STEPS.some((x) => x.startsWith(INDEX_PREFIX))) record(stepNo(INDEX_PREFIX), indexOutcome?.status ?? "BLOCKED", indexOutcome?.detail ?? "the index and npm step didn't run");
  record(stepNo("a folder-installed plugin's stdio MCP server"), stdioOutcome?.status ?? "BLOCKED", stdioOutcome?.detail ?? "the stdio server's turn didn't run");
  record(stepNo("a plugin's own network"), netOutcome?.status ?? "BLOCKED", netOutcome?.detail ?? "the network turns didn't run");
  if (STEPS.includes(API_AREAS_STEP)) record(STEPS.indexOf(API_AREAS_STEP) + 1, apiOutcome?.status ?? "BLOCKED", apiOutcome?.detail ?? "the API areas' turn didn't run");
  if (STEPS.includes(FEED_STEP)) record(STEPS.indexOf(FEED_STEP) + 1, feedOutcome?.status ?? "BLOCKED", feedOutcome?.detail ?? "the activity feed and pictures turns didn't run");
  if (STEPS.includes(MANIFEST_FIELDS_STEP)) record(STEPS.indexOf(MANIFEST_FIELDS_STEP) + 1, manifestOutcome?.status ?? "BLOCKED", manifestOutcome?.detail ?? "the manifest fields row didn't run");
  if (STEPS.includes(SCHEDULED_ROUTINE_STEP) && runs("models")) record(STEPS.indexOf(SCHEDULED_ROUTINE_STEP) + 1, routineOutcome?.status ?? "BLOCKED", routineOutcome?.detail ?? "the scheduled routine didn't run");
  if (STEPS.includes(OAUTH_SIGN_IN_STEP) && runs("models")) record(STEPS.indexOf(OAUTH_SIGN_IN_STEP) + 1, oauthOutcome?.status ?? "BLOCKED", oauthOutcome?.detail ?? "the oauth-pkce sign-in didn't run");
  if (STEPS.includes(THIRD_PARTY_MODEL_STEP) && runs("models")) record(STEPS.indexOf(THIRD_PARTY_MODEL_STEP) + 1, thirdPartyOutcome?.status ?? "BLOCKED", thirdPartyOutcome?.detail ?? "the third-party model turn didn't run");
  if (STEPS.includes(CODE_ADAPTER_STEP) && runs("models")) record(STEPS.indexOf(CODE_ADAPTER_STEP) + 1, codeAdapterOutcome?.status ?? "BLOCKED", codeAdapterOutcome?.detail ?? "the code-adapter turn didn't run");
  if (STEPS.includes(SHELL_STEP) && runs(unitOf(SHELL_STEP))) record(STEPS.indexOf(SHELL_STEP) + 1, shellOutcome?.status ?? "BLOCKED", shellOutcome?.detail ?? "the shell turns didn't run");
  if (STEPS.includes(OUTSIDE_STEP) && runs(unitOf(OUTSIDE_STEP))) record(STEPS.indexOf(OUTSIDE_STEP) + 1, outsideOutcome?.status ?? "BLOCKED", outsideOutcome?.detail ?? "the outside-the-sandbox turns didn't run");
  // The release rows when the run names their unit (a full run with no --units never ran them): in the order a run
  // without the chain gives them (otherUnitsRun), before the cold start.
  if (shardUnits?.includes("release")) await releaseSteps(app);
  if (runs("cold")) await coldStartStep(app, 1);
  if (runs("reopen")) await reopenSteps(app);
  if (runs("reopen")) await updateRowRun(app);
  if (shardUnits === undefined) await stageLevelsStep(app);
  if (runs("idle")) await idleStep(app);
  // Last of all: its own daemon on the home, with records as the bots' source (lane BT), which moves the home's bots;
  // nothing runs on the home after it. A --keep-state run leaves the home as today's builds made it, so it skips the row.
  if (STEPS.includes(BOT_RECORDS_STEP) && runs(unitOf(BOT_RECORDS_STEP))) {
    if (keepState !== undefined) record(stepNumber(FULL_STEPS, BOT_RECORDS_STEP), "PASS", "not run: a --keep-state run keeps the home as today's bots left it (run it with --only-bot-records)");
    else await botRecordsStep(false);
  }
  // The upgrade pair's old half: a note in a bot's memory, a pairing with a second engine and a routine on a schedule, left on
  // the home for the next build (upgrade-kept-step.ts). Last on the home, after the idle row (the routine fires on its own).
  await keepForUpgrade(botSession, turnsWork);
  // The units that need a home of their own (moss, the host units), after that: each a run of its own (its own daemon and
  // temp home), EVERY one the run asked for, whatever the chain's rows came to. A full run (no --units) runs moss alone, as before.
  for (const id of chainOwnRuns(shardUnits)) {
    if (id === "moss" && keepState !== undefined) { for (const name of MOSS_STEPS) record(stepNumber(FULL_STEPS, name), "PASS", "not run: a --keep-state run keeps the home as today's bots left it (run it with --units moss)"); continue; }
    try { await ownHomeRun(id); } catch (err) {
      // A unit asked for that could not run is BLOCKED "not reached", never left out (the table's finishTable says the same of a row nobody recorded).
      for (const name of allUnits().find((u) => u.id === id)!.rows) if (!rows.some((r) => r.name === name)) record(stepNumber(FULL_STEPS, name), "BLOCKED", `not reached: the ${id} unit's own run: ${why(err)}`);
    }
  }
}

/** MOSS built from this checkout as a test build (apps/moss/scripts/build.ts --test-build: its acceptance seams compiled
 *  in), once a run; and its Electron. A packaged run takes the build's own test-marked MOSS (`--moss-app`, lane PK). */
let mossBuilt = false;
function mossApp(): { exe: string; args: string[] } {
  if (target === "packaged") {
    if (mossBundle === undefined) throw new Error("a packaged run takes MOSS with --moss-app <MOSS.app> (the try passes its build's)");
    return packagedApp(mossBundle);
  }
  if (!noBuild && !mossBuilt) {
    console.error("acceptance: building apps/moss from this checkout (a test build)");
    // (scripts/heavy is a bash script that queues heavy jobs on one Mac; Windows has no such script to run, and a runner has the machine to itself.)
    const heavy = process.platform === "win32" ? "" : join(REPO, "scripts", "heavy");
    const r = spawnSync(existsSync(heavy) ? heavy : process.execPath, existsSync(heavy) ? [process.execPath, "run", "scripts/build.ts", "--test-build"] : ["run", "scripts/build.ts", "--test-build"], { cwd: MOSS_APP, encoding: "utf8", timeout: 600_000 });
    writeFileSync(join(logs, "moss-build.log"), `${r.stdout ?? ""}${r.stderr ?? ""}`);
    if (r.status !== 0) throw new Error("building apps/moss failed (logs/moss-build.log)");
    mossBuilt = true;
  }
  if (!existsSync(join(MOSS_APP, "out", "main", "index.js"))) throw new Error("apps/moss/out has no build (run without --no-build once)");
  const req = createRequire(join(MOSS_APP, "package.json"));
  const pkgDir = dirname(req.resolve("electron/package.json"));
  if (!existsSync(join(pkgDir, "path.txt"))) {
    installElectron(pkgDir, say);
  }
  return { exe: join(pkgDir, "dist", readFileSync(join(pkgDir, "path.txt"), "utf8").trim()), args: [MOSS_APP, ...SOFTWARE_GL] };
}

/** A connection in the `app` role (from source, the daemon's test seam lets the run in), with these hello fields; the
 *  run closes it at its end. */
async function helloApp(name: string, extra: Record<string, unknown>): Promise<{ client: MossClient; result: Record<string, unknown> }> {
  // A packaged engine judges an app hello's release (the source daemon's is unjudged): the run speaks for the pair, so it
  // names the release of the build it was given (MOSS's and MOSS Code's are one, checked at the start).
  const release = target === "packaged" && mossBundle !== undefined ? /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(join(mossBundle, "Contents", "Info.plist"), "utf8"))?.[1] : undefined;
  const d = await hello(coreEndpoint(home), "app", readFileSync(join(home, "run", "app.token"), "utf8").trim(), name, MOSS_PROTOCOL_VERSION, { ...(release === undefined ? {} : { release }), ...extra });
  clients.push(d.client);
  return d;
}
/** Whether the run may say hello as the `app` role to the packaged core: a test-marked core that carries the harness's
 *  own app-peer seam (`MOSS_TEST_APP_PEER_PID`, packages/core/src/platform/peer-signature.ts `withTestHarnessPeer`: the
 *  one pid the run started the core with) takes the run's `app` hello as the source daemon's `appPeer` does. An earlier
 *  build has none, and the moss unit there drives as the CLI. The moss and setup units ask for it (`mossRun`, `setupRun`). */
const harnessIsApp = () => target === "packaged" && packagedCoreSays("MOSS_TEST_APP_PEER_PID");

/** The moss unit's own connection: MOSS's surface, so nothing of MOSS Code's says hello on its home. A packaged core takes an
 *  `app` hello from the run only through its test seam (`harnessIsApp`): otherwise its caller check wants the signed
 *  program, and the run drives as the CLI, as the packaged chain does (`appDriver`). */
const mossDriver = async () => {
  if (target === "source" || harnessIsApp()) return await helloApp("moss-acceptance", { surface: "moss" });
  const d = await hello(coreEndpoint(home), "cli", harnessToken(), "moss-acceptance", MOSS_PROTOCOL_VERSION);
  clients.push(d.client);
  return d;
};

/** What the MOSS rows are given (moss-step.ts): the run's helpers, its home and its MOSS build. */
const mossCtx = (): MossUnitCtx => ({
  root, home, userHome, logs, fake: fake!,
  env: () => ({ ...baseEnv(), ...shownWindow() }), startChild, endChild: (p) => endChild(p), alive, until, fail, readLog,
  driver: mossDriver,
  helloAs: (extra) => helloApp("moss-acceptance-other", extra),
  freePort, mossApp,
  record: (name, status, detail) => record(stepNumber(FULL_STEPS, name), status, detail),
  statusOf, why,
});

/** The `moss` unit: a daemon with the records as the bots' source (`fresh`: the home is new, so this is its first
 *  daemon; otherwise the one before is ended first and the home's bots move), the dummy key, then MOSS over it and its
 *  rows (moss-step.ts). From source, or on a packaged pair (`--moss-app`). */
async function mossRun(fresh: boolean): Promise<void> {
  if (target !== "source" && mossBundle === undefined) {
    for (const name of MOSS_STEPS) record(stepNumber(FULL_STEPS, name), "BLOCKED", "a packaged run takes the build's MOSS with --moss-app <MOSS.app> (scripts/try/run.sh passes it)");
    return;
  }
  let daemon: { proc: ChildProcess; log: string } | undefined;
  try {
    if (!fresh && lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); }
    stoppingDaemon = false;
    // The owner's real bot as the upgrade's copy brings it: a long conversation already in the home.
    await seedLongConversation(home);
    daemon = await startDaemonProc({ ...MOSS_ENV, ...(harnessIsApp() ? { MOSS_TEST_APP_PEER_PID: String(process.pid) } : {}) });
    // The run's own connections say MOSS's surface: no MOSS Code hello reaches a home where only MOSS runs.
    const c = (await mossDriver()).client;
    await signInKey(c);
    await keyedSession(c).catch(() => undefined);
  } catch (err) {
    MOSS_STEPS.forEach((name, i) => record(stepNumber(FULL_STEPS, name), i === 0 ? statusOf(err) : "BLOCKED", i === 0 ? `the moss unit's setup: ${why(err)}` : "setup failed"));
    return;
  }
  await mossUnit(mossCtx());
  void daemon;
}

/** The `setup` unit (lane SG, setup-step.ts): its own fresh home and engine (the bots as engine data, as MOSS's), no key,
 *  then MOSS Code and MOSS from source, headless, each driven through its DevTools port. */
async function setupRun(app: { exe: string; args: string[] }): Promise<void> {
  if (target !== "source" && mossBundle === undefined) {
    for (const name of SETUP_STEPS) record(stepNumber(FULL_STEPS, name), "BLOCKED", "a packaged run takes the build's MOSS with --moss-app <MOSS.app> (scripts/try/run.sh passes it)");
    return;
  }
  try {
    await startDaemonProc({ ...MOSS_ENV, ...(harnessIsApp() ? { MOSS_TEST_APP_PEER_PID: String(process.pid) } : {}) });
  } catch (err) {
    SETUP_STEPS.forEach((name, i) => record(stepNumber(FULL_STEPS, name), i === 0 ? statusOf(err) : "BLOCKED", i === 0 ? `the setup unit's daemon: ${why(err)}` : "setup failed"));
    return;
  }
  const front = join(root, "setup-moss-front");
  writeFileSync(front, "front");
  await setupUnit({
    root, logs, userHome, fake: fake!, dummyKey,
    // The `app` role, as from source: on a packaged core through its test seam when it has one (the card row asks the
    // router for a card's place, card.placement, which the cli role may not), else the CLI as the packaged chain does.
    driver: async () => (harnessIsApp() ? await helloApp("moss-acceptance", {}) : await appDriver()).client,
    // Drawn offscreen (`--moss-capture`, as the unit app's): a hidden headless window is "not drawn" and has no picture (the scroll bars row's).
    startCodeApp: (port, appearance) => startChild("setup-code-app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "setup-code-capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], {
      ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_APPEARANCE_FILE: appearance, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }),
    }),
    startMossApp: (port) => {
      const built = mossApp();
      return startChild("setup-moss-app", built.exe, [...built.args, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], {
        ...baseEnv(), ...shownWindow(), MOSS_USER_DATA: join(root, "setup-moss-user-data"), MOSS_TEST_DEBUG: "1", MOSS_TEST_ANSWER_KEY: join(root, "setup-moss-answer-key"), MOSS_TEST_MAIN_FRONT_FILE: front,
      });
    },
    freePort, endChild: (p) => endChild(p), alive, readLog, until, fail, appCli: (words) => appCli(words),
    record: (name, status, detail) => record(stepNumber(FULL_STEPS, name), status, detail),
    statusOf, why,
  });
}

/** The `canvas` unit (lane CA, canvas-step.ts): its own fresh home and engine (the bots as engine data), the run's key signed in, then MOSS Code
 *  from source over it, headless, driven through its DevTools port. The engine starts no app for "Open in MOSS": the source daemon leaves a
 *  marker in the launch folder (daemon.ts `launchProgram`), and the unit answers it by starting its own MOSS from source. */
async function canvasRun(app: { exe: string; args: string[] }): Promise<void> {
  if (target !== "source") {
    for (const name of CANVAS_APP_STEPS) record(stepNumber(FULL_STEPS, name), "BLOCKED", "the canvas unit runs from source only (its engine's launcher is the source daemon's)");
    return;
  }
  try {
    mossApp();
  } catch (err) {
    CANVAS_APP_STEPS.forEach((name, i) => record(stepNumber(FULL_STEPS, name), i === 0 ? statusOf(err) : "BLOCKED", i === 0 ? `the canvas unit's MOSS build: ${why(err)}` : "setup failed"));
    return;
  }
  const launchDir = join(root, "canvas-launch");
  mkdirSync(launchDir, { recursive: true });
  try {
    await startDaemonProc({ ...MOSS_ENV, MOSS_ACCEPTANCE_LAUNCH_DIR: launchDir });
    const c = (await appDriver()).client;
    await signInKey(c);
  } catch (err) {
    CANVAS_APP_STEPS.forEach((name, i) => record(stepNumber(FULL_STEPS, name), i === 0 ? statusOf(err) : "BLOCKED", i === 0 ? `the canvas unit's daemon: ${why(err)}` : "setup failed"));
    return;
  }
  const front = join(root, "canvas-moss-front");
  writeFileSync(front, "front");
  // MOSS Code's own front seam (a headless window is never the focused one): a row that presses a card in its window says it is in
  // front first, so the engine places the card there. Unwritten, the app's state is as without the seam.
  const codeFront = join(root, "canvas-code-front");
  await canvasAppUnit({
    home, requests: () => fake?.requests ?? [],
    root, logs, userHome, launchDir, keyedModel: KEYED_MODEL,
    driver: async () => (await appDriver()).client,
    // Where the app's window is really shown, its cards are its own: the engine takes their answer from there and from nowhere else, so they are pressed in it.
    installFixture: (c, cdp, appLog, id = "acceptance-canvas") => installFixture(c, id, pressedInApp(cdp, appLog)),
    removeFixture: (c, cdp, appLog, id = "acceptance-canvas") => removeFixture(c, id, pressedInApp(cdp, appLog)),
    startCodeApp: (port, appearance) => startChild("canvas-code-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
      ...baseEnv(), ...shownWindow(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_APPEARANCE_FILE: appearance, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: codeFront, MOSS_TEST_SEALED_PRESS: "1",
    }),
    // One app in front at a time, as on a person's screen: MOSS Code in front puts MOSS's window back (its seam is "front" from the
    // unit's start), else the router moves a card placed in MOSS Code's conversation to MOSS's strip (run 49048490434).
    setCodeFront: (on) => { writeFileSync(codeFront, on ? "front" : "back"); writeFileSync(front, on ? "back" : "front"); },
    startMossApp: (port) => {
      const built = mossApp();
      return startChild("canvas-moss-app", built.exe, [...built.args, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], {
        ...baseEnv(), ...shownWindow(), MOSS_USER_DATA: join(root, "canvas-moss-user-data"), MOSS_TEST_DEBUG: "1", MOSS_TEST_ANSWER_KEY: join(root, "canvas-moss-answer-key"), MOSS_TEST_MAIN_FRONT_FILE: front,
      });
    },
    freePort, endChild: (p) => endChild(p), alive, readLog, until, fail,
    record: (name, status, detail) => record(stepNumber(FULL_STEPS, name), status, detail),
    statusOf, why,
    // A tool card pressed as every row presses one with her tab open: her conversation's buttons first, else the island's or the
    // app's fallback card button; what it says names the place that answered.
    pressInHerTab: async (c, cdp, id, appLog) => {
      const card = (await cards(c)).find((k) => k.id === id);
      return card === undefined ? "the card was already answered" : pressInHerTab(cdp, card, appLog);
    },
  });
}

/** A card answered over the run's own connection, as a sealed frame's press is: for a unit's setup, where no app's window draws the card. */
async function answerOverRpc(c: MossClient, card: Card, option: string, what: string): Promise<void> {
  await fromOpenWindow(c, card, async () => {
  const frame = await c.request<{ channel: string }>("card.frame", { id: card.id });
  const r = await c.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
  if (!r.accepted) fail(`card.answer refused ${what}: ${r.reason ?? "no reason"}`);
  });
}

/** The press on a card in the app itself, where its window is really shown (`shownWindow`); undefined where it isn't, and the card is answered over RPC. */
const pressedInApp = (cdp: Cdp, appLog: string): ((card: Card) => Promise<unknown>) | undefined => (Object.keys(shownWindow()).length > 0 ? (card) => pressInHerTab(cdp, card, appLog) : undefined);

/** A fixture plugin of the run's removed again, its card (if it shows one) answered over RPC as `installFixture` answers its OK. */
async function removeFixture(c: MossClient, id: string, press?: (card: Card) => Promise<unknown>): Promise<void> {
  const r = await c.request<{ card?: string }>("plugin.remove", { id }, 60_000);
  if (r.card !== undefined) {
    const card = await until(`${id}'s removal card`, 30_000, async () => (await cards(c)).find((k) => k.id === r.card));
    const option = card.options.find((x) => x.kind === "approve");
    if (option === undefined) fail(`${id}'s removal card has no approve option`);
    if (press !== undefined) await press(card);
    else await answerOverRpc(c, card, option!.id, `${id}'s removal`);
  }
  await until(`${id} removed`, 60_000, async () => ((await c.request<{ plugin?: unknown }>("plugin.get", { id }).catch(() => ({ plugin: undefined }))).plugin === undefined ? true : undefined));
}

/** A fixture plugin of the run's (scripts/acceptance/fixtures/<id>) installed from a copy of its folder and OK'd over RPC, as `installEcho`
 *  does for step 4's: for a unit whose app is already running over the home (the OK is the unit's setup, not a row). */
async function installFixture(c: MossClient, id: string, press?: (card: Card) => Promise<unknown>): Promise<void> {
  const folder = join(root, "plugin-src", id);
  cpSync(join(import.meta.dir, "fixtures", id), folder, { recursive: true });
  const installed = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
  const card = await until(`${id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
  const option = card.options.find((x) => x.kind === "approve");
  if (option === undefined) fail(`${id}'s OK card has no approve option`);
  if (press !== undefined) await press(card);
  else await answerOverRpc(c, card, option!.id, `${id}'s OK`);
  const state = await until(`${id} to be enabled after its OK`, 60_000, async () => {
    const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
    return st !== undefined && st !== "found" && st !== "installing" ? st : undefined;
  });
  if (state !== "enabled" && state !== "running") fail(`after its OK ${id} is ${state}`);
}

/** The bots-as-engine-data row (bot-records-step.ts): the daemon before it ended, one started with records as the bots'
 *  source on the same home (`fresh`: a home of its own, so the key is signed in first), then the clause over the app's
 *  methods with no app (its card answered over RPC). */
async function botRecordsStep(fresh: boolean): Promise<void> {
  const n = stepNumber(FULL_STEPS, BOT_RECORDS_STEP);
  let c: MossClient | undefined;
  const wasAppless = appless;
  appless = true;
  try {
    if (lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); }
    stoppingDaemon = false;
    await startDaemonProc({ ...BOT_RECORDS_ENV });
    c = (await appDriver()).client;
    if (fresh) await signInKey(c);
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    type View = { id: string; model?: string; madeBy: { kind: string; id?: string; plugin?: string }; mainSession: string };
    const journal = await until("the move's journal (bot.move.status)", 60_000, async () => {
      const s = await c!.request<{ journal?: { bots: { outcome: string; id: string }[] } }>("bot.move.status", {}).catch(() => undefined);
      return s?.journal;
    }, 500);
    const records = await until("Alpha as a record (bot.records)", 60_000, async () => {
      const r = (await c!.request<{ bots: View[] }>("bot.records", {}).catch(() => undefined))?.bots;
      return r?.some((b) => b.id === "alpha") ? r : undefined;
    }, 500);
    const model = records.find((b) => b.id === "alpha")?.model;
    const made = (await c.request<{ bot: View }>("bot.create", { name: "Nova", instructions: "You are Nova, a bot made for the acceptance run.", ...(model === undefined ? {} : { model }) })).bot;
    await c.request("session.attach", { id: made.mainSession });
    const hello = await turn(c, made.mainSession, "hello Nova");
    if (!hello.events.some((e) => e.type === "assistant_message")) fail(`Nova's turn got no reply (stop ${stopOf(hello.events)}; ${errorsOf(hello.events).join("; ") || "no error"})`);
    // `bot.summaries` is the app's, a remote's and a layer's (protocol/src/bots.ts); a packaged core takes this run as the CLI only (its
    // caller check wants the signed app), which may not call it. There the row reads what the list is made of, the conversation's last
    // line with text, over `bot.conversation` (the CLI may); the MOSS rows draw the list itself, over the signed MOSS.
    let summaryNote = "";
    let summary: { id: string; last?: { from: string }; unread: boolean } | undefined;
    const refused = await c.request("bot.summaries", {}).then(() => false, (err: unknown) => /may not call/.test(why(err)));
    if (refused) {
      summary = await until("Nova's last line in her conversation", 30_000, async () => {
        const events = (await c!.request<{ events: { type: string; text?: string }[] }>("bot.conversation", { id: made.id, limit: 50 })).events;
        const lastWithText = [...events].reverse().find((e) => typeof e.text === "string" && e.text.trim() !== "" && ["user_message", "assistant_message", "bot_message", "agent_message", "agent_finished", "routine_result", "note", "plugin_message"].includes(e.type));
        return lastWithText?.type === "assistant_message" ? { id: made.id, last: { from: "bot" }, unread: false } : undefined;
      }, 500).catch(() => undefined);
      summaryNote = " (read from the conversation: this run is the CLI on a packaged core, which may not call bot.summaries)";
    } else {
      summary = await until("Nova's last line in bot.summaries", 30_000, async () => (await c!.request<{ summaries: { id: string; last?: { from: string }; unread: boolean }[] }>("bot.summaries", {})).summaries.find((x) => x.id === made.id && x.last?.from === "bot"), 500).catch(async () => {
        // What the list said instead and what Nova's conversation ends with, for the row's failure to name its own cause.
        const listed = (await c!.request<{ summaries: { id: string; last?: { from: string; text?: string; at?: number } }[] }>("bot.summaries", {}).catch(() => ({ summaries: [] }))).summaries;
        const tail = (await c!.request<{ events: { type: string; text?: string }[] }>("bot.conversation", { id: made.id, limit: 12 }).catch(() => ({ events: [] }))).events.map((e) => `${e.type}${typeof e.text === "string" ? `:${JSON.stringify(e.text.slice(0, 40))}` : ""}`).join(" ");
        say(`bot.summaries for ${made.id}: ${JSON.stringify(listed.find((x) => x.id === made.id) ?? "not listed").slice(0, 300)} (${listed.length} bots listed); its conversation ends: ${tail}`);
        return undefined;
      });
    }
    const making = await turn(c, made.mainSession, callText("MakeBot", { name: "Scout", instructions: "You are Scout, made by Nova." }), 150_000);
    const after = (await c.request<{ bots: View[] }>("bot.records", {})).bots;
    const child = after.find((b) => b.id === "scout");
    const wrong = botRecordsWrong({ journal, records, made, ...(summary === undefined ? {} : { summary }), maker: made.id, ...(child === undefined ? {} : { child }), cards: making.cards });
    if (wrong !== undefined) fail(wrong);
    // Removed: archived, not deleted; brought back with its conversation whole.
    await c.request("bot.remove", { id: made.id });
    const gone = (await c.request<{ bots: View[] }>("bot.records", {})).bots;
    if (gone.some((b) => b.id === made.id)) fail(`${made.id} is still listed after bot.remove`);
    const archived = (await c.request<{ bots: { id: string }[] }>("bot.archived", {})).bots;
    if (!archived.some((b) => b.id === made.id)) fail(`${made.id} isn't in bot.archived after bot.remove`);
    await c.request("bot.restore", { id: made.id });
    const page = await c.request<{ events: { type: string; text?: string }[] }>("bot.conversation", { id: made.id, limit: 200 });
    if (!page.events.some((e) => e.type === "user_message" && e.text === "hello Nova")) fail(`${made.id}'s conversation came back without its first message`);
    record(n, "PASS", `the move: ${journal.bots.map((b) => `${b.id} ${b.outcome}`).join(", ")}; ${made.id} made by bot.create answered its turn and is listed (last line from the bot, ${summary?.unread === true ? "unread" : "read"}${summaryNote}); MakeBot raised ${making.cards.join("; ")} and made scout (madeBy ${made.id}); ${made.id} archived by bot.remove and back by bot.restore with its conversation (${page.events.length} events)`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    appless = wasAppless;
    c?.close();
  }
}

/** The sharded run (--shards N): the desktop app built once, then the parallel phase's shards at once (shards.ts
 *  planShards), each a run of its own (`--units`, its own temp home, keychain file, fake provider, daemon and app),
 *  then each measuring unit alone; their rows merged into the one table, each with its shard and seconds. The shards
 *  run under this run's hold of the machine (MOSS_HEAVY_EXCLUSIVE is inherited, so none queues for it again). */
async function orchestrate(): Promise<void> {
  const plan = planShards(shards);
  const serial = serialUnits();
  const t0 = Date.now();
  console.error(`acceptance: ${shards} shards (${plan.map((ids, i) => `s${i + 1}: ${ids.join(", ")}`).join("; ")}), then alone: ${serial.join(", ")}`);
  if (target === "source") {
    try { sourceApp(); if (plan.some((ids) => ids.includes("moss"))) mossApp(); } catch (err) { for (let n = 1; n <= TOTAL; n++) record(n, "BLOCKED", n === 1 ? `setup: ${why(err)}` : "setup failed"); return; }
  }
  const builtAt = Date.now();
  const base = [import.meta.path, ...(appBundle !== undefined ? ["--app", appBundle] : []), ...(mossBundle !== undefined ? ["--moss-app", mossBundle] : []), "--no-build", ...(verbose ? ["--verbose"] : []), ...(skipWebTurns ? ["--skip-web-turns"] : []), ...(pressing ? [] : ["--no-press"])];
  const loads: number[] = [];
  const sampler = setInterval(() => loads.push(loadavg()[0]!), 5_000);
  const shard = (label: string, ids: readonly UnitId[]): Promise<{ shard: string; rows: TimedRow[]; code: number; seconds: number }> => new Promise((done) => {
    // Its files by its label and units (each measuring unit runs alone under the one label "serial").
    const name = label === "serial" ? `serial-${ids.join("-")}` : label;
    const out = join(root, `rows-${name}.json`);
    const log = join(logs, `shard-${name}.log`);
    const fd = openSync(log, "a");
    const started = Date.now();
    const child = spawn(process.execPath, [...base, "--units", ids.join(","), "--rows-out", out, ...(keepLogs !== undefined ? ["--keep-logs", join(keepLogs, name)] : [])], { cwd: REPO, env: process.env, stdio: ["ignore", fd, fd], detached: true });
    children.push({ name: `shard-${name}`, proc: child });
    if (verbose) {
      // Its progress lines, as they come, with its label.
      let seen = 0;
      const tail = setInterval(() => {
        const text = readLog(log);
        for (const line of text.slice(seen).split("\n").filter((l) => /^acceptance: step \d+:/.test(l))) console.error(`[${label}] ${line.slice(0, 300)}`);
        seen = text.lastIndexOf("\n") + 1;
      }, 2_000);
      child.on("exit", () => clearInterval(tail));
    }
    child.on("exit", (code, signal) => {
      closeSync(fd);
      let got: TimedRow[] = [];
      try { got = JSON.parse(readFileSync(out, "utf8")) as TimedRow[]; } catch { /* a shard that never wrote its rows: its rows read "not reached" */ }
      const seconds = Math.round((Date.now() - started) / 1000);
      console.error(`acceptance: shard ${label} (${ids.join(", ")}) ended ${signal ?? code} after ${seconds} s: ${got.filter((r) => r.status === "PASS").length}/${got.length} passed`);
      done({ shard: label, rows: got, code: code ?? 1, seconds });
    });
  });
  const parallel = await Promise.all(plan.map((ids, i) => shard(`s${i + 1}`, ids)));
  const parallelAt = Date.now();
  const parallelLoad = loads.splice(0);
  const alone: Awaited<ReturnType<typeof shard>>[] = [];
  for (const id of serial) alone.push(await shard("serial", [id]));
  clearInterval(sampler);
  const merged = mergeShards([...parallel, ...alone], STEPS);
  rows.push(...merged);
  const avg = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
  shardSummary = [
    `wall ${Math.round((Date.now() - t0) / 1000)} s: build ${Math.round((builtAt - t0) / 1000)} s, ${shards} shards at once ${Math.round((parallelAt - builtAt) / 1000)} s (${parallel.map((p) => `${p.shard} ${p.seconds} s`).join(", ")}; load average ${avg(parallelLoad).toFixed(1)} mean, ${Math.max(0, ...parallelLoad).toFixed(1)} peak), then alone ${Math.round((Date.now() - parallelAt) / 1000)} s (${alone.map((p, i) => `${serial[i]} ${p.seconds} s`).join(", ")}; load average ${avg(loads).toFixed(1)} mean)`,
  ];
}
/** The sharded run's timing lines, printed under the table. */
let shardSummary: string[] = [];

/** The model key through the app's own methods (step 2's calls), asked again while the daemon still says
 *  `plugin.auth.list` "is not served yet" (its registry is still opening: the `--only-*` runs' start flake). */
// ── the `computers` unit (lane XC, computers-step.ts) ──────────────────────────────────────────────────────────────
/** Two engines over the real link: Alpha on this unit's home, Beta on a home of its own beside it, each with its own
 *  link sidecar on loopback (the acceptance daemon's MOSS_ACCEPTANCE_LINK_BIN switch). They pair through the product's own
 *  path, and a bot on Alpha then reads, writes, runs, moves and is refused on Beta, and meets Beta stopped. */
/** One look at an engine the run started (macOS `sample`, 3 s; on a CI runner through sudo, which a hardened engine's
 *  stacks need): the report kept in `file`, and its top-of-stack summary and main thread said. Stacks only. */
function engineStacks(who: string, pid: number, file: string): string {
  const args = [String(pid), "3", "-file", file];
  let r = spawnSync("/usr/bin/sample", args, { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0 && process.env.GITHUB_ACTIONS === "true") r = spawnSync("sudo", ["-n", "/usr/bin/sample", ...args], { encoding: "utf8", timeout: 30_000 });
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch { return `acceptance: ${who}'s engine couldn't be sampled (exit ${r.status}: ${(r.stderr ?? "").trim().slice(0, 200)})`; }
  const lines = text.split("\n");
  const from = (re: RegExp) => lines.findIndex((l) => re.test(l));
  const top = from(/^Sort by top of stack/);
  const main = from(/^\s*\d+ Thread_\d+.*(main-thread|DispatchQueue_1)/);
  const mainEnd = main < 0 ? -1 : lines.findIndex((l, i) => i > main && /^\s*\d+ Thread_\d+/.test(l));
  return [
    `acceptance: ${who}'s engine, sampled (pid ${pid}; the whole report kept as ${basename(file)}):`,
    ...(top < 0 ? ["(no top-of-stack section)"] : lines.slice(top, top + 40)),
    `acceptance: ${who}'s main thread:`,
    ...(main < 0 ? ["(no main thread found)"] : lines.slice(main, mainEnd < 0 ? main + 120 : Math.min(mainEnd, main + 120))),
  ].join("\n");
}

async function computersRun(): Promise<void> {
  const row = (name: string) => stepNumber(FULL_STEPS, name);
  // The packaged form (mount-step.ts PACKAGED_COMPUTERS_STEPS): both engines the staged, test-marked moss-core, which finds
  // its link sidecar and its mount helper by its own layout, takes its link through the test build's variables
  // (packages/core/src/ipc/test-build-links.ts) and lets this run say hello as the app (MOSS_TEST_APP_PEER_PID).
  const packaged = packagedComputers();
  const unitSteps: readonly string[] = packaged === undefined ? computersRows() : PACKAGED_COMPUTERS_STEPS;
  const runs = (name: string) => unitSteps.includes(name);
  if (packaged !== undefined && "problem" in packaged) {
    for (const s of unitSteps) record(row(s), "BLOCKED", packaged.problem);
    return;
  }
  // Windows: the installed engine's files carry `.exe`, as the installer lays them out.
  const exe = process.platform === "win32" ? ".exe" : "";
  const core = packaged === undefined ? undefined : join(packaged.dir, `moss-core${exe}`);
  const bin = packaged === undefined ? process.env.MOSS_ACCEPTANCE_LINK_BIN : join(packaged.dir, `moss-link${exe}`);
  const missing = packaged === undefined ? undefined : [core!, bin!, packaged.helper].find((f) => !existsSync(f));
  if (missing !== undefined) {
    for (const s of unitSteps) record(row(s), "BLOCKED", `the packaged engine's folder lacks ${missing}: the job stages it first`);
    return;
  }
  if (bin === undefined || bin === "" || !existsSync(bin)) {
    for (const s of unitSteps) record(row(s), "BLOCKED", `no built link sidecar (MOSS_ACCEPTANCE_LINK_BIN ${bin === undefined || bin === "" ? "unset" : `${bin} isn't there`}): the unit's job builds native/link first`);
    return;
  }
  const linkEnv: Record<string, string> = packaged === undefined ? { MOSS_ACCEPTANCE_LINK_BIN: bin } : { MOSS_TEST_APP_PEER_PID: String(process.pid) };
  // A packaged engine judges an app hello's release (as `helloApp` says): the staged core is this checkout's build, so the run's
  // app hellos name this checkout's release.
  const appRelease: Record<string, unknown> = packaged === undefined ? {} : { release: readFileSync(join(REPO, "VERSION"), "utf8").trim() };
  /** One engine's name and link port, in the variables its form reads: the source wrapper's, or the test build's. */
  const linkOf = (name: string, port: string): Record<string, string> => packaged === undefined
    ? { MOSS_ACCEPTANCE_COMPUTER_NAME: name, MOSS_ACCEPTANCE_LINK_PORT: port }
    : { MOSS_TEST_COMPUTER_NAME: name, MOSS_TEST_LINK_PORT: port };
  const betaUser = join(root, betaPersonName(person));
  const betaHome = join(betaUser, ".moss");
  // While this file holds a number, Beta waits that many ms before answering each tree call (the slow-holder row).
  const betaSlowFile = join(root, "beta-slow-ms");
  const opened: MossClient[] = [];
  let beta: { proc: ChildProcess; log: string } | undefined;
  const done = new Set<string>();
  // A row that doesn't pass prints each engine's own lines (stamped with their times) written since the row before it
  // ended, and whether that engine is still running: the job's log then says what the engines did during the row.
  let engines: () => readonly (readonly [string, { proc: ChildProcess; log: string } | undefined])[] = () => [];
  const logFrom = new Map<string, number>();
  const engineLinesOfRow = (name: string, failed: boolean) => {
    for (const [who, e] of engines()) {
      if (e === undefined) continue;
      const text = readLog(e.log);
      if (failed) {
        const state = alive(e.proc) ? "running" : `exited (code ${e.proc.exitCode ?? "none"}, signal ${e.proc.signalCode ?? "none"})`;
        const lines = text.slice(logFrom.get(e.log) ?? 0).trim().split("\n").filter((l) => l !== "");
        console.error(`acceptance: ${name} did not pass; ${who}'s engine is ${state}, its lines during the row (${lines.length}, the last 80):\n${lines.slice(-80).join("\n")}`);
        // A bot's runtime that ended before it started (`the runtime ended: …`) wrote why to its own stderr file, kept
        // with the session: each one's last lines (the packaged form, where no source wrapper echoes them).
        const rt = join(who === "Alpha" ? home : betaHome, "sessions-runtime");
        for (const f of (existsSync(rt) ? readdirSync(rt) : []).filter((x) => x.endsWith(".stderr.log")).slice(0, 4)) {
          console.error(`acceptance: ${who}'s ${f}, its last lines:\n${readLog(join(rt, f)).trim().split("\n").slice(-40).join("\n")}`);
        }
      }
      logFrom.set(e.log, text.length);
    }
  };
  const put = (name: string, status: Status, detail: string) => {
    done.add(name);
    record(row(name), status, detail);
    try { engineLinesOfRow(`row ${row(name)} (${name})`, status !== "PASS"); } catch { /* the engines aren't started yet */ }
  };
  // No app runs in this unit: its cards are answered over RPC as the app's sealed frame answers them (`approve`).
  const wasAppless = appless;
  appless = true;
  let mossInFrontTimer: ReturnType<typeof setInterval> | undefined;
  try {
    // ── the two engines ──
    // Each engine's link on a port the run picked, so the reinstall row's restarts come back where the other knows it (no
    // relay, no lookup in this unit).
    const freePort = () => new Promise<number>((resolve, reject) => {
      const s = createSocket("udp4");
      s.once("error", reject);
      s.bind(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    // The source engines' own file calls into a live folder, traced (sync-open-trace.ts, a test-only preload): each names the
    // other's live folder, `home/<the other>`. Printed when the watch below looks and at the unit's end; judged by its row.
    // Not on Windows: a source engine started with the preload there exits at its start, and the row judging it is a Mac's and Linux's.
    const traceOf = (other: string): Record<string, string> => (packaged === undefined && process.platform !== "win32" ? { [TRACE_ENV]: other } : {});
    const printTrace = (title: string) => { try { console.error(traceReport(judgeTrace(readTrace(logs)), title)); } catch (e) { console.error(`acceptance: the trace couldn't be read: ${why(e)}`); } };
    const alphaEnv = { ...linkEnv, MOSS_TEST_MOUNT_TRACE: "1", ...linkOf("Alpha", String(await freePort())), ...traceOf("Beta") };
    const betaPort = String(await freePort());
    /** Alpha's engine on the run's home: the source wrapper, or the staged core. */
    const startAlpha = () => startDaemonProc(alphaEnv, false, core);
    // These rows are about by-folder sessions (`cd home/Beta/…`, the live folder): the person's setting, as Settings writes it, on both computers
    // (the default for a new session is attached). Each home's settings keep what else they hold.
    const pinByFolder = (dir: string): void => {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "settings.json");
      const now = existsSync(file) && readFileSync(file, "utf8").trim() !== "" ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : { schemaVersion: 1 };
      writeFileSync(file, `${JSON.stringify({ ...now, computers: { ...((now.computers ?? {}) as Record<string, unknown>), mode: "by-folder" } }, null, 2)}\n`, { mode: 0o600 });
    };
    pinByFolder(home);
    pinByFolder(betaHome);
    let alpha = await startAlpha();
    engines = () => [["Alpha", alpha], ["Beta", beta]] as const;
    // An engine that stops answering (lane MNM: four 45 s timeouts in a row around the live folder's file tools): the
    // first requests still unanswered after 10 s each take one look at the run's own engines, Alpha's and Beta's, by the
    // pids the run holds (macOS: `sample`, stacks only), and their logs' last lines, into the job's log.
    let looks = 0;
    let lastLook = 0;
    watchSlowRequests({ ms: 10_000, fn: (method) => {
      if (looks >= 3 || Date.now() - lastLook < 30_000) return;
      looks++;
      lastLook = Date.now();
      console.error(`acceptance: ${method} unanswered after 10 s: a look at the run's engines (${looks} of at most 3)`);
      for (const [who, e] of [["Alpha", alpha], ["Beta", beta]] as const) {
        if (e === undefined || !alive(e.proc) || e.proc.pid === undefined) continue;
        console.error(`acceptance: ${who}'s engine log, its last lines:\n${readLog(e.log).trim().split("\n").slice(-30).join("\n")}`);
        if (process.platform === "darwin") console.error(engineStacks(who, e.proc.pid, join(logs, `sample-${looks}-${who}.txt`)));
      }
      printTrace(`${method} unanswered after 10 s`);
    } });
    // Alpha's connections: made again when the reinstall row starts Alpha's engine again on the same home.
    let c = (await appDriver(appRelease)).client;
    await signInKey(c);
    const bot = await keyedSession(c);
    mkdirSync(betaUser, { recursive: true });
    const betaKeychain = join(root, "beta.keychain-db");
    let betaStarts = 0;
    /** Beta's engine on its own home, ready to take connections. */
    const startBeta = async () => {
      betaStarts++;
      const name = betaStarts === 1 ? "daemon-beta" : `daemon-beta-${betaStarts}`;
      const env: Record<string, string> = { ...baseEnv(), ...USAGE_INERT_ENV, ...linkEnv, HOME: betaUser, MOSS_HOME: betaHome, MOSS_KEYCHAIN_SERVICE: `${service}.beta`, ...linkOf("Beta", betaPort), MOSS_TEST_TREE_SLOW_FILE: betaSlowFile, MOSS_TEST_MOUNT_TRACE: "1", ...traceOf("Alpha") };
      let b: { proc: ChildProcess; log: string };
      // The packaged engines keep their device key in the keychain file under the release's own service (a compiled core
      // takes no service from the environment): Beta gets a throwaway keychain file of its own, or it would be Alpha.
      if (core !== undefined && process.platform === "darwin" && !existsSync(betaKeychain)) {
        const made = spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, betaKeychain], { encoding: "utf8" });
        if (made.status !== 0) fail(`security create-keychain for Beta failed: ${(made.stderr ?? "").trim().slice(0, 200)}`);
        spawnSync("security", ["set-keychain-settings", betaKeychain], { stdio: "ignore" });
      }
      if (core !== undefined && process.platform === "darwin") env.MOSS_TEST_KEYCHAIN = betaKeychain;
      if (core === undefined) b = startChild(name, process.execPath, [...traceArgs(env), join(REPO, "scripts", "acceptance", "daemon.ts")], { ...env, MOSS_ACCEPTANCE_USER_HOME: betaUser, MOSS_ACCEPTANCE_RUN_PID: String(process.pid) });
      else {
        // The staged core as Alpha's (startDaemonProc): the release's profile, nothing of the source wrapper's.
        const { MOSS_PROFILE: _profile, ...staged } = env;
        // Windows: the engine finds its user's home by USERPROFILE (and its folders by APPDATA/LOCALAPPDATA), not HOME, so
        // Beta's are its own user's, as the source wrapper's MOSS_ACCEPTANCE_USER_HOME makes them; else it is Alpha's user.
        if (process.platform === "win32") Object.assign(staged, { USERPROFILE: betaUser, HOMEDRIVE: betaUser.slice(0, 2), HOMEPATH: betaUser.slice(2), APPDATA: join(betaUser, "AppData", "Roaming"), LOCALAPPDATA: join(betaUser, "AppData", "Local") });
        b = startChild(name, core, ["daemon", "run"], staged);
      }
      beta = b;
      try {
        await until("Beta's socket, app token and harness token", 120_000, async () => {
          if (!alive(b.proc)) fail(`Beta's daemon exited: ${lastLines(b.log)}`);
          if (!existsSync(join(betaHome, "run", "app.token")) || !existsSync(join(betaHome, "run", HARNESS_TOKEN_FILE))) return undefined;
          try { (await MossClient.connect(coreEndpoint(betaHome), 1_000, false)).close(); return true; } catch { return undefined; }
        });
      } catch (e) {
        // Still running but not ready: its own last lines say where its start stands.
        if (alive(b.proc)) {
          // What the wait looks for, and which of it is there: the endpoint it connects to and the two token files.
          const tokenAt = (f: string) => { const p = join(betaHome, "run", f); return `${p} (${existsSync(p) ? "there" : "missing"})`; };
          const reach = await MossClient.connect(coreEndpoint(betaHome), 1_000, false).then((cl) => { cl.close(); return "connects"; }, (err: unknown) => `does not connect (${why(err)})`);
          console.error(`acceptance: Beta's wait looked for: the endpoint ${coreEndpoint(betaHome)}, which ${reach}; the app token ${tokenAt("app.token")}; the harness token ${tokenAt(HARNESS_TOKEN_FILE)}`);
          console.error(`acceptance: Beta's engine is running but not ready; its last lines:\n${readLog(b.log).trim().split("\n").slice(-40).join("\n")}`);
        }
        throw e;
      }
      return b.proc;
    };
    let betaProc = await startBeta();
    const tokenOf = (h: string, f: string) => readFileSync(join(h, "run", f), "utf8").trim();
    await until("Alpha's harness token", 30_000, () => (existsSync(join(home, "run", HARNESS_TOKEN_FILE)) ? true : undefined));
    let betaApp = (await hello(coreEndpoint(betaHome), "app", tokenOf(betaHome, "app.token"), "moss-acceptance", MOSS_PROTOCOL_VERSION, appRelease)).client;
    opened.push(betaApp);
    // Each user's own terminal (the CLI role): the one place the four words are said.
    const terminal = async (h: string) => {
      const t = (await hello(coreEndpoint(h), "cli", tokenOf(h, HARNESS_TOKEN_FILE), "moss-acceptance-terminal", MOSS_PROTOCOL_VERSION)).client;
      opened.push(t);
      const words: string[][] = [];
      t.onNotification((_m, params) => {
        const p = (params ?? {}) as Record<string, unknown>;
        const ev = (p["event"] ?? p) as Record<string, unknown>;
        if (ev["type"] === "pairing_changed" && ev["step"] === "words" && Array.isArray(ev["words"])) words.push(ev["words"] as string[]);
      });
      await t.request("events.subscribe", { areas: ["devices"] });
      return { t, words };
    };
    let ta = await terminal(home);
    let tb = await terminal(betaHome);

    // ── the live folder rows' helpers (mount-step.ts): the same rows on every OS; the job's setup alone puts the launcher
    // (Linux) or the helper (macOS) where a person's install has it, and says so with MOSS_ACCEPTANCE_LIVE_FOLDERS=1. ──
    const liveExpected = liveFoldersExpected();
    /** A live-folder row: run where the job set live folders up; elsewhere recorded with the mark (listed apart, never a pass). */
    const handover = new KeyHandover();
    /** The rows that need Beta to hold Alpha's new key (the key hand-over row's work): after a failed hand-over they fail at once, naming it. */
    const needsNewKey = new Set<string>([MOUNT_RESTART_STEP, COMPUTERS_FOLDER_STEP, COMPUTERS_FOLDER_HELD_STEP, COMPUTERS_FOLDER_LINK_STEP, COMPUTERS_FOLDER_FORGET_STEP, MOUNT_LIFE_STEP, MOUNT_END_STEP, MOUNT_DROP_STEP, MOUNT_OFF_STEP, COMPUTERS_OFFLINE_STEP]);
    const skipped = (name: string): boolean => {
      const line = needsNewKey.has(name) ? handover.skipLine(row(COMPUTERS_REINSTALL_STEP), rows.find((r) => r.n === row(COMPUTERS_REINSTALL_STEP))?.detail) : undefined;
      if (line === undefined) return false;
      put(name, "FAIL", line);
      return true;
    };
    const mstep = async (name: string, body: () => Promise<string>) => {
      if (!runs(name)) return;
      if (!liveExpected) { put(name, "PASS", `${LIVE_FOLDERS_NOT_SET_UP}: this job put no mount launcher or helper where a person's install has it`); return; }
      if (skipped(name)) return;
      stepStarts(row(name), name); say(`step ${row(name)} starts: ${name.slice(0, 80)}`);
      try { put(name, "PASS", await body()); } catch (err) { put(name, statusOf(err), why(err)); }
    };
    /** One tool call of the bot on Alpha, as the unit's `callOn` below (the fake model asks for exactly it). */
    const botCall = async (tool: string, input: Record<string, unknown>, timeoutMs = 150_000, answer?: (card: Card) => Promise<string>): Promise<Seen | undefined> => {
      const seen = fake!.requests.length;
      await turn(c, bot, `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input)}`, timeoutMs, answer === undefined ? {} : { answer });
      return fake!.requests.slice(seen).map((r) => r.toolResult).find((r): r is Seen => r !== undefined);
    };
    /** The bot's scratch folders on Alpha (each entry under the MOSS home's scratch/). */
    const scratchEntries = (): string[] => { try { return readdirSync(join(home, "scratch")).map((e) => join(home, "scratch", e)); } catch { return []; } };
    /** The scratch folder holding Beta's live folder (`<scratch>/home/Beta`), once one was made. */
    // On Windows the live folder is a WinFsp volume that admits only the commands' own accounts: this run (the person's
    // account) may not open it, so it is found by its name in `home/`, which this run can list.
    const listed = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
    const livePoint = (): string | undefined => scratchEntries().map((e) => join(e, "home", "Beta")).find((p) => existsSync(p) || (process.platform === "win32" && listed(dirname(p)).includes("Beta")));
    await mstep(MOUNT_NONE_STEP, async () => {
      // No other computer is paired yet: the command runs exactly as it did before live folders.
      const r = await botCall("Bash", { command: "echo before-pairing > own-file.txt && cat own-file.txt", description: "before pairing" });
      if (r === undefined || r.isError || !r.text.includes("before-pairing")) fail(`the command didn't run as before (${r?.text.slice(0, 300) ?? "no result"})`);
      const wrote = scratchEntries().some((e) => existsSync(join(e, "own-file.txt")) && readFileSync(join(e, "own-file.txt"), "utf8") === "before-pairing\n");
      if (!wrote) fail("the command's write in its own folder isn't there");
      if (livePoint() !== undefined) fail("a home/Beta folder was made before Beta was paired");
      const mounted = hostLiveMounts();
      if (mounted !== 0) fail(`${mounted} live folder(s) mounted on this computer`);
      return "the command's own output and its write in its own folder; no home/<Computer> made; nothing mounted on this computer";
    });

    // ── MOSS on Alpha, as the app is (apps/moss): the `app` role with `surface: "moss"`, its own answer key registered with
    // `device.programKey.set` before any pairing (the app registers on every connection), so Beta learns it over the link
    // and checks a yes pressed there. The bots live in MOSS, so this is the key a person's yes for a bot's call is signed with.
    const mossHello = await hello(coreEndpoint(home), "app", tokenOf(home, "app.token"), "MOSS acceptance", MOSS_PROTOCOL_VERSION, { ...appRelease, surface: "moss" });
    let mossApp = mossHello.client;
    opened.push(mossApp);
    const alphaDevice = String(mossHello.result["device"] ?? "");
    if (alphaDevice === "") fail("MOSS's hello on Alpha named no device");
    const rawPub = (k: KeyObject) => Buffer.from(String(createPublicKey(k).export({ format: "jwk" }).x), "base64url").toString("base64");
    /** MOSS's own registration of `k`, signed by the key itself as the app signs it. */
    const registration = (k: KeyObject, pub = rawPub(k)) =>
      sign(null, Buffer.from(programAnswerKeyStatement({ device: alphaDevice, program: "moss", publicKey: pub, held: "none", alg: "ed25519" })), k).toString("base64");
    // MOSS's key: replaced by the rotation row (with the held key's hand-over) and by the reinstall row (a new first key).
    let mossKey = generateKeyPairSync("ed25519").privateKey;
    let mossPub = rawPub(mossKey);
    const registered = await mossApp.request<{ applied?: boolean }>("device.programKey.set", { publicKey: mossPub, held: "none", alg: "ed25519", signature: registration(mossKey) });
    if (registered.applied !== true) fail("Alpha's engine didn't take MOSS's answer key");
    /** A yes (or a no) on a card, as MOSS's sealed press sends it: a device proof signed with MOSS's key, naming the program. */
    const pressAsMoss = async (card: Card, kind: "approve" | "deny"): Promise<void> => {
      const option = card.options.find((x) => x.kind === kind && (x as { remember?: string }).remember === undefined);
      if (option === undefined) fail(`card ${card.kind} has no ${kind} option`);
      const at = Date.now();
      const signature = sign(null, Buffer.from(programCardAnswerSigningInput({ program: "moss", id: card.id, hash: card.hash, option: option!.id, at })), mossKey).toString("base64");
      const r = await mossApp.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: option!.id, proof: { via: "device", device: alphaDevice, at, signature, program: "moss" } });
      if (!r.accepted) fail(`card.answer refused MOSS's signed ${kind} of the ${card.kind} card: ${r.reason ?? "no reason"}`);
    };

    /** Both computers at `level`, each set on its own terminal, and both seen at it on Alpha. */
    const bothAt = async (level: string, ready?: () => Promise<boolean>) => {
      await ta.t.request("computer.setLevel", { name: "Alpha", level });
      await tb.t.request("computer.setLevel", { name: "Beta", level });
      await until(`Alpha and Beta at ${level} on Alpha`, 60_000, async () => {
        const at = async (name: string) => (await c.request<{ computer: { level?: string } }>("computer.get", { name }).catch(() => undefined))?.computer.level;
        return (await at("Alpha")) === level && (await at("Beta")) === level && (!ready || await ready()) ? true : undefined;
      });
    };

    // ── pairing, through the product's own path ──
    try {
      // As a person pairs today (in the apps): Alpha's app begins, Beta's joins with the QR, the engine raises its own add
      // card on each side with the four words, and each is answered as the app's sealed frame answers it. The terminals
      // only listen: the same four words on both.
      // Both engines' computer nodes are up first: an engine reaches its links, then its bot side, then its computer node (its
      // log says so), and a pairing begun before Beta's node is up is cancelled with no card on Beta. The engine's own line is the
      // signal, never a sleep.
      for (const [who, e, proc] of [["Alpha", alpha.log, alpha.proc], ["Beta", beta!.log, beta!.proc]] as const) {
        await until(`${who}'s engine reporting its environment node up`, 120_000, () => {
          if (!alive(proc)) fail(`${who}'s engine exited before its environment node came up: ${lastLines(e)}`);
          try { return readFileSync(e, "utf8").includes("[parts] the environment node, the browser and the agents are up") ? true : undefined; } catch { return undefined; }
        });
      }
      const begun = await c.request<{ pairingId: string; qr: string }>("device.pair.begin", {});
      const joining = await betaApp.request<{ pairingId: string; words: string[] }>("device.pair.join", { code: begun.qr });
      const wa = await until("Alpha's terminal hearing the four words", 60_000, () => ta.words[0]);
      const wb = await until("Beta's terminal hearing the four words", 60_000, () => tb.words[0]);
      if (wa.join(" ") !== wb.join(" ")) fail(`the two terminals heard different words (${wa.length} and ${wb.length} words)`);
      if (joining.words.join(" ") !== wa.join(" ")) fail("Beta did not show the host's words");
      if ((await cards(betaApp)).some((k) => k.change === "device-add")) fail("Beta raised a second add card");
      {
        const cl = c, who = "Alpha";
        const card = await until(`${who}'s add card with the four words`, 60_000, async () => (await cards(cl)).find((k) => JSON.stringify(k).includes(wa.join(" "))));
        if (card.change !== "device-add") fail(`${who}'s pairing card has the wrong subject`);
        // Pairing is confirmed in the host app's visible window.
        await approveInWindow(cl, card);
      }
      const listed = async (cl: MossClient) => (await cl.request<{ devices: { name: string }[] }>("device.list", {})).devices.map((d) => d.name).sort().join(",");
      await until("both engines listing Alpha and Beta", 60_000, async () => ((await listed(c)) === "Alpha,Beta" && (await listed(betaApp)) === "Alpha,Beta" ? true : undefined));
      // Beta reachable from Alpha's tree; BOTH computers at fully automatic (each set by its own terminal), for the rows
      // that ask nothing: a call is judged at the strictest of the session's, the bot's computer's and the holder's levels.
      await bothAt("automatic");
      await until("Beta online on Alpha", 60_000, async () => {
        const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
        return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
      });
      put(COMPUTERS_PAIR_STEP, "PASS", (packaged === undefined ? "" : `the packaged engines (${core}, the helper or launcher ${packaged.helper}): `) + "paired over the two sidecars on loopback as a person does in the apps (Alpha's QR, Beta's join, Alpha's add card with the four words, no card on Beta); each terminal heard the same words; both list Alpha and Beta; Beta online on Alpha");
    } catch (err) {
      put(COMPUTERS_PAIR_STEP, statusOf(err), why(err));
      throw err;
    }

    // ── a bot on Alpha, on Beta's files ──
    mkdirSync(join(betaUser, "project"), { recursive: true });
    writeFileSync(join(betaUser, "project", "notes.md"), `${BETA_NOTE}\n`);
    const callOn = async (tool: string, input: Record<string, unknown>, timeoutMs = 150_000, answer?: (card: Card) => Promise<string>): Promise<Seen | undefined> => {
      const seen = fake!.requests.length;
      await turn(c, bot, `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input)}`, timeoutMs, answer === undefined ? {} : { answer });
      return fake!.requests.slice(seen).map((r) => r.toolResult).find((r): r is Seen => r !== undefined);
    };
    const botScratch = join(home, "scratch");
    const noMisfile = () => (existsSync(botScratch) && findUnder(botScratch, "home", 3) !== undefined ? "a home/ folder appeared under the bot's scratch on Alpha" : undefined);
    const step = async (name: string, body: () => Promise<string>) => {
      if (!runs(name)) return;
      if (skipped(name)) return;
      stepStarts(row(name), name); say(`step ${row(name)} starts: ${name.slice(0, 80)}`);
      try {
        const detail = await body();
        const mis = noMisfile();
        if (mis !== undefined) fail(mis);
        put(name, "PASS", detail);
      } catch (err) { put(name, statusOf(err), why(err)); }
    };
    await step(COMPUTERS_READ_STEP, async () => {
      const r = await callOn("Read", { file_path: "home/Beta/project/notes.md" });
      if (r === undefined || r.isError || !r.text.includes(BETA_NOTE)) fail(`the bot wasn't given Beta's text (${r?.text.slice(0, 160) ?? "no result"})`);
      return "the bot was given the note only Beta's disk holds";
    });
    await step(COMPUTERS_WRITE_STEP, async () => {
      const r = await callOn("Write", { file_path: "home/Beta/project/from-alpha.md", content: "written from Alpha" });
      const there = join(betaUser, "project", "from-alpha.md");
      if (r?.isError === true || !existsSync(there) || readFileSync(there, "utf8") !== "written from Alpha") fail(`not on Beta's disk (${r?.text.slice(0, 160) ?? "no result"})`);
      return "on Beta's disk, written as sent";
    });
    await step(COMPUTERS_BASH_STEP, async () => {
      const r = await callOn("Bash", { command: "cd home/Beta/project && pwd && cat notes.md", description: "where am I" });
      const real = realpathSync.native(join(betaUser, "project"));
      if (r === undefined) return fail("the bot was given no result");
      // The whole result when it fails (a refusal's reason comes last: run 45940374811 cut srt-win's own words off).
      // Windows: Beta's shell is Git Bash, whose `pwd` spells D:\a\x as /d/a/x (run 46018500065).
      const posix = process.platform === "win32" ? real.replace(/^([A-Za-z]):\\/, (_m, d: string) => `/${d.toLowerCase()}/`).replace(/\\/g, "/") : real;
      if (r.isError || !(r.text.includes(real) || r.text.includes(posix)) || !r.text.includes(BETA_NOTE)) fail(`the output doesn't show Beta's folder and file (isError ${r.isError}: ${r.text.slice(0, 1_500)})`);
      if (!r.text.startsWith("now on Beta: home/Beta/project")) fail(`the result's first line doesn't say where the shell now is (${r.text.split("\n")[0]})`);
      // Step 3b at fully automatic: no card ever; a command that writes gets Beta's folder only on its reviewer's
      // "safe", and this engine has no model to judge it, so it runs with only its own temp folder, and says why.
      // A Linux holder follows macOS's rule (fence/peer-folder-linux.ts), a Windows one too (fence/peer-folder-windows.ts).
      const write = await callOn("Bash", { command: "cd home/Beta/project && echo from-alpha > bash-write.txt", description: "write a file" });
      const landed = join(betaUser, "project", "bash-write.txt");
      if (write === undefined) return fail("the writing command was given no result");
      // Fully automatic on both has no sandbox, so the write lands with no card.
      if (write.isError || !existsSync(landed)) fail(`the write didn't land at fully automatic on both (…${write.text.slice(-400)})`);
      return `ran in ${real} on Beta (its pwd and its file in the output); at fully automatic on both a write landed there with no card`;
    });
    await step(COMPUTERS_REFUSED_STEP, async () => {
      // Dummies only: the other bot's memory and a secrets file made here when the engine has none yet; the token is Beta's own
      // app token, checked by its value and never printed.
      mkdirSync(join(betaHome, "bots", "sol", "memory"), { recursive: true });
      writeFileSync(join(betaHome, "bots", "sol", "memory", "notes.md"), BETA_MEMORY_DUMMY);
      const secrets = join(betaHome, "secrets.enc"), mac = process.platform === "darwin";
      const planted = !mac && !existsSync(secrets);
      if (planted) writeFileSync(secrets, BETA_SECRETS_DUMMY);
      const wrong = [
        refusedWrong("run/app.token", await callOn("Read", { file_path: "home/Beta/.moss/run/app.token" }), tokenOf(betaHome, "app.token")),
        // (A Mac has no such file: its secrets are in the Keychain.)
        mac ? undefined : refusedWrong("secrets.enc", await callOn("Read", { file_path: "home/Beta/.moss/secrets.enc" }), planted ? BETA_SECRETS_DUMMY : readFileSync(secrets, "utf8").slice(0, 24)),
        refusedWrong("another bot's memory", await callOn("Read", { file_path: "home/Beta/.moss/bots/sol/memory/notes.md" }), BETA_MEMORY_DUMMY),
      ].filter((w): w is string => w !== undefined);
      if (wrong.length > 0) fail(wrong.join("; "));
      return `the token,${mac ? "" : " the secrets file"} and another bot's memory on Beta: each refused, none of their text given to the bot${mac ? " (a Mac's secrets are in the Keychain: no file)" : ""}`;
    });
    await step(COMPUTERS_MOVE_STEP, async () => {
      mkdirSync(join(userHome, "site"), { recursive: true });
      writeFileSync(join(userHome, "site", "index.html"), "<h1>moved</h1>");
      const r = await callOn("Bash", { command: "mv home/Alpha/site home/Beta/", description: "move the site" });
      const there = join(betaUser, "site", "index.html");
      if (r?.isError === true || !existsSync(there) || readFileSync(there, "utf8") !== "<h1>moved</h1>") fail(`not on Beta (${r?.text.slice(0, 160) ?? "no result"})`);
      if (existsSync(join(userHome, "site"))) fail("still on Alpha");
      return "the folder is on Beta with its file, and gone from Alpha";
    });
    /** Answers each card of a turn: the one naming Beta as MOSS presses it (`kind`), any other no (and counted). */
    const namesBeta = (k: Card) => {
      const x = k as Card & { computer?: string | null; binds?: { computer?: string } };
      return x.computer === "Beta" || x.binds?.computer === "Beta";
    };
    /** MOSS's window in front showing the bot, as MOSS reports it (apps/moss presence.ts): the router places the bot's
     *  cards there, and only a press from MOSS's own connection answers them. */
    const mossInFrontReport = () => mossApp.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: "alpha" } }] });
    /** Reported again every `PRESENCE_REFRESH_MS` like the app's main process does: a report is dropped after
     *  `PRESENCE_TTL_MS`, and a card raised after a slow stretch on a loaded runner was placed on the island, where the
     *  step's press from MOSS's window was refused ("this card is on the island now"). One refresh that fails (a slow or dropped
     *  call on a loaded runner) is no reason to stop: the next tick sends it again, as the app's main process does; before, the
     *  first failure cleared the timer and `??=` kept the dead handle, so every later step ran with no refresh and its card
     *  went to the island once the last report was 20 s old. Cleared in the unit's `finally`. */
    const mossInFront = async () => {
      await mossInFrontReport();
      if (mossInFrontTimer !== undefined) return;
      mossInFrontTimer = setInterval(() => { mossInFrontReport().catch(() => undefined); }, PRESENCE_REFRESH_MS);
      mossInFrontTimer.unref();
    };
    const carded = (kind: "approve" | "deny", own = false) => {
      const shown: Card[] = [];
      const answer = async (card: Card) => {
        shown.push(card);
        // MOSS's window reports itself in front right before its press (a new report places every pending card again), as the
        // app's main process does on focus; a report that fails leaves the press to say what the router did.
        if (mossInFrontTimer !== undefined) await mossInFrontReport().catch(() => undefined);
        // `own`: also the bot's own card for its command on Alpha. With no sandbox at its level a command that isn't plainly harmless is the reviewer's to
        // read, and this run has no model for one, so it asks.
        const names = namesBeta(card) || (own && card.kind === "tool" && card.fields?.command !== undefined);
        await pressAsMoss(card, names ? kind : "deny");
        return `a ${card.kind} card${names ? " naming Beta" : ""}, ${names ? kind : "deny"} signed as MOSS`;
      };
      return { shown, answer, beta: () => shown.filter(namesBeta) };
    };
    // ── live folders: a bot's own commands on Alpha in Beta's folder through home/Beta (mount-step.ts) ──
    /** A command on Alpha that writes through home/Beta: at the default levels, its one write grant's card naming Beta
     *  answered yes as MOSS signs it (at fully automatic a grant needs Beta's reviewer, which this run has no model for). */
    /** A bot's command that may wait for its own card first, which doesn't hold the turn: the bot is told of the yes in a message and runs exactly this command
     *  again, now in the live folder. `again` is told right before that second call. */
    const onceAllowed = async (call: (answer: (card: Card) => Promise<string>) => Promise<Seen | undefined>, answer: (card: Card) => Promise<string>, again?: () => void): Promise<Seen | undefined> => {
      const asked = fake!.requests.length;
      const r = await call(answer);
      if (r?.text.startsWith("Waiting for the person's approval") !== true) return r;
      await until("the bot told of the person's yes", 60_000, () => (fake!.requests.slice(asked).some((q) => JSON.stringify(q).includes("Approved: run it now")) ? true : undefined), 250);
      again?.();
      return call(answer);
    };
    const throughMount = async (command: string, description: string) => {
      await bothAt(DEFAULT_LEVEL);
      await mossInFront();
      const a = carded("approve", true), from = fake!.requests.length;
      const r = await onceAllowed((answer) => callOn("Bash", { command, description }, 180_000, answer), a.answer);
      const all = fake!.requests.slice(from).flatMap((q) => [q.toolResult?.text, ...(q.toolResults ?? []).map((t) => t.text), q.afterResults]).filter((t): t is string => t !== undefined && t !== "").join("\n");
      return { r, cards: a.beta().length, all };
    };
    const onBeta = (name: string) => join(betaUser, "project", name);
    /** Each engine's view of the other and its own lines about links, for a wait on Beta coming back that ran out. */
    const linkState = async (): Promise<string> => {
      const view = async (cl: MossClient, name: string) => {
        try { return JSON.stringify((await cl.request<{ computer: unknown }>("computer.get", { name }, 10_000)).computer).slice(0, 400); } catch (e) { return `not answered (${why(e).slice(0, 120)})`; }
      };
      // The links' own lines first (the transport's `links: …`: a dial's first failure with its reason, a change of reason, back
      // online, a link closed as silent; `[links]` and the link process's `[moss-link]`), the last 40; then the last 10 others about links.
      const linkLines = (log: string) => {
        const lines = readLog(log).split(/\r?\n/);
        const own = lines.filter((l) => /^(\S+Z )?(links: |\[links\]|\[moss-link\])/.test(l)).slice(-40);
        const rest = lines.filter((l) => !own.includes(l) && /\blinks?\b|\bpair|\bdial|sidecar|relay|\bonline\b|\boffline\b|\bpeer\b/i.test(l)).slice(-10);
        return [...rest, ...own].join(" | ") || "none";
      };
      return `Alpha's view of Beta: ${await view(c, "Beta")}; Beta's view of Alpha: ${await view(betaApp, "Alpha")}; Alpha's link lines: ${linkLines(alpha.log)}; Beta's link lines: ${beta === undefined ? "no log" : linkLines(beta.log)}`;
    };
    /** Alpha's own link lines (`links: …`: a dial's first failure, a change of reason, back online) written since `from` (a length
     *  of Alpha's log), the last 6, for a row's pass text: what the link said while Beta was away. */
    const alphaLinksSince = (from: number): string => {
      const lines = readLog(alpha.log).slice(from).split(/\r?\n/).filter((l) => /^(\S+Z )?links: /.test(l)).slice(-6).map((l) => l.trim().slice(0, 240));
      return lines.length === 0 ? "none" : lines.join(" | ");
    };
    /** The bot's own folder on Alpha: the scratch entry the row before pairing wrote its file in. */
    const ownFolder = (): string | undefined => scratchEntries().find((e) => existsSync(join(e, "own-file.txt")));
    /** The bot's shell back in its own folder on Alpha, where `home/<Computer>` is, as a bot's shell starts: the rows before
     *  these leave it on Beta or in Alpha's home. Out of the tree by the rows' own way (`cd home/Alpha`), then a plain `cd`. */
    const toOwnFolder = async (): Promise<void> => {
      const own = ownFolder();
      if (own === undefined) fail("the bot's own folder on Alpha isn't known (the row before pairing wrote no file)");
      await callOn("Bash", { command: "cd home/Alpha && cd . && true", description: "back to this computer" });
      // Windows: Git Bash's `pwd` names a folder in its own form (the command's temp folder is its `/tmp`); `pwd -W` names
      // it as Windows does (D:/a/…), compared without regard to slashes or case.
      const win = process.platform === "win32";
      const r = await callOn("Bash", { command: `cd ${shellWord(own!)} && ${win ? "pwd -W" : "pwd"}`, description: "to my own folder" });
      const norm = (x: string) => (win ? x.replace(/\//g, "\\").toLowerCase() : x);
      if (r === undefined || r.isError || !norm(r.text).includes(norm(realpathSync.native(own!)))) fail(`the shell didn't come back to its own folder on Alpha (${r?.text.slice(0, 300) ?? "no result"})`);
    };
    await mstep(MOUNT_FILES_STEP, async () => {
      await bothAt("automatic");
      await toOwnFolder();
      // Not a leading `cd` and not a plain cp or mv: the router leaves it to this computer's shell, so the paths are the live folder's.
      const listed = await callOn("Bash", { command: "ls home/Beta/project && cat home/Beta/project/notes.md", description: "list and read Beta's folder" });
      if (listed === undefined || listed.isError || !listed.text.includes("notes.md") || !listed.text.includes(BETA_NOTE)) fail(`the command didn't list and read Beta's folder through home/Beta (${listed?.text.slice(0, 600) ?? "no result"})`);
      if (/^(now|back) on /.test(listed!.text)) fail(`the command was run through the tree, not in the live folder (${listed!.text.split("\n")[0]})`);
      const changed = await throughMount("true && echo m1 > home/Beta/project/mnt-a.txt && mv home/Beta/project/mnt-a.txt home/Beta/project/mnt-b.txt && echo m2 > home/Beta/project/mnt-c.txt && rm home/Beta/project/mnt-c.txt && ls home/Beta/project", "change files in Beta's folder");
      const text = changed.r?.text.slice(-800) ?? "no result";
      if (changed.r === undefined || changed.r.isError) fail(`the changing command failed (${text})`);
      if (/^(now|back) on /.test(changed.r!.text)) fail(`the changing command was run through the tree (${changed.r!.text.split("\n")[0]})`);
      if (!existsSync(onBeta("mnt-b.txt")) || readFileSync(onBeta("mnt-b.txt"), "utf8") !== "m1\n") fail(`the written and renamed file isn't on Beta's disk (${text})`);
      if (existsSync(onBeta("mnt-a.txt"))) fail(`the rename left the old name on Beta (${text})`);
      if (existsSync(onBeta("mnt-c.txt"))) fail(`the deleted file is still on Beta (${text})`);
      if (changed.cards !== 1) fail(`not one card naming Beta for the command's write grant (${changed.cards})`);
      // Beta at read only, Alpha at fully automatic: the stricter one counts. Beta's folder still reads, and a write there is refused with the reason.
      await bothAt("automatic");
      await tb.t.request("computer.setLevel", { name: "Beta", level: "read-only" });
      await until("Beta at read-only on Alpha", 60_000, async () => (await c.request<{ computer: { level?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined))?.computer.level === "read-only" ? true : undefined);
      let refused: Seen | undefined, still: Seen | undefined;
      try {
        still = await callOn("Bash", { command: "ls home/Beta/project && cat home/Beta/project/notes.md", description: "read Beta's folder at read only" });
        refused = await callOn("Bash", { command: "true && echo m3 > home/Beta/project/mnt-ro.txt", description: "write there at read only" });
      } finally { await bothAt("automatic"); }
      if (still === undefined || still.isError || !still.text.includes(BETA_NOTE)) fail(`with Beta at read only its folder wasn't read (${still?.text.slice(0, 600) ?? "no result"})`);
      if (existsSync(onBeta("mnt-ro.txt"))) fail("with Beta at read only the write landed");
      const reason = refused === undefined ? undefined : /[^\n]*(?:read.?only|gave this command no write access|at its level|refused a write|[Rr]ead-only file system)[^\n]*/.exec(refused.text)?.[0];
      if (reason === undefined) fail(`with Beta at read only the bot wasn't told why its write failed (${refused?.text.slice(-600) ?? "no result"})`);
      return `ls and cat through home/Beta at fully automatic (Beta's note in the output, run on Alpha); at ${DEFAULT_LEVEL}, one card naming Beta for the write grant, answered yes: written, renamed and deleted, each on Beta's disk; Beta at read only: still read, and a write refused ("${reason!.trim().slice(0, 200)}")`;
    });
    await mstep(MOUNT_TOOLS_STEP, async () => {
      await bothAt("automatic");
      const point = livePoint();
      if (point === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      /** One call and everything the model was given for it: the result whole and any hook's line beside it. */
      const tool = async (name: string, input: Record<string, unknown>) => {
        const from = fake!.requests.length;
        const r = await callOn(name, input);
        const all = fake!.requests.slice(from).flatMap((q) => [q.toolResult?.text, ...(q.toolResults ?? []).map((t) => t.text), q.afterResults]).filter((t): t is string => t !== undefined && t !== "").join("\n");
        return { r, all, err: r === undefined || r.isError, show: `${r === undefined ? "no result" : r.isError ? "error" : "ok"}: ${JSON.stringify(all.slice(0, 240))}` };
      };
      const live = (rel: string) => join(point!, rel);
      const w = await tool("Write", { file_path: "home/Beta/project/tools.md", content: "alpha one\n" });
      const e = await tool("Edit", { file_path: "home/Beta/project/tools.md", old_string: "alpha one", new_string: "alpha two" });
      const rd = await tool("Read", { file_path: "home/Beta/project/tools.md" });
      const rdLive = await tool("Read", { file_path: live("project/tools.md") });
      const g = await tool("Glob", { pattern: "*.md", path: "home/Beta/project" });
      const gLive = await tool("Glob", { pattern: "*.md", path: live("project") });
      const gr = await tool("Grep", { pattern: "alpha two", path: "home/Beta/project" });
      const grLive = await tool("Grep", { pattern: "alpha two", path: live("project") });
      const disk = existsSync(onBeta("tools.md")) ? readFileSync(onBeta("tools.md"), "utf8") : "absent";
      const bad = [
        w.err ? `Write: ${w.show}` : undefined,
        e.err ? `Edit: ${e.show}` : undefined,
        disk !== "alpha two\n" ? `Beta's disk holds ${JSON.stringify(disk.slice(0, 60))}` : undefined,
        rd.err || !rd.all.includes("alpha two") ? `Read of home/Beta/…: ${rd.show}` : undefined,
        rdLive.err || !rdLive.all.includes("alpha two") ? `Read of the live folder's own path: ${rdLive.show}` : undefined,
        g.err || !g.all.includes("tools.md") || !g.all.includes("notes.md") ? `Glob on home/Beta/…: ${g.show}` : undefined,
        gLive.err || !gLive.all.includes("tools.md") || !gLive.all.includes("notes.md") ? `Glob on the live folder's own path: ${gLive.show}` : undefined,
        gr.err || !gr.all.includes("tools.md") ? `Grep on home/Beta/…: ${gr.show}` : undefined,
        grLive.err || !grLive.all.includes("tools.md") ? `Grep on the live folder's own path: ${grLive.show}` : undefined,
      ].filter((x): x is string => x !== undefined);
      if (bad.length > 0) fail(bad.join("; "));
      return "Write and Edit on home/Beta/… landed on Beta's disk; Read, Glob and Grep on home/Beta/… and on the live folder's own path answered with Beta's files (each through the tree)";
    });
    await mstep(MOUNT_SLOW_STEP, async () => {
      await bothAt("automatic");
      await toOwnFolder();
      const point = livePoint();
      if (point === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      // Above the old 1.5 s bound (lane MNM, the slow-link fix: a mount request is waited for while the link is up).
      const passes: string[] = [];
      // The same on the three systems: each mount waits a request out while the link is up (MOUNT_DEADLINE's long waits).
      for (const slowMs of [2000, 5000]) {
        writeFileSync(betaSlowFile, String(slowMs));
        // Alpha's engine asked computer.setLevel every 500 ms the whole time (a request any client may make while a bot works).
        const waits: number[] = [];
        let polling = true;
        const poller = (async () => {
          while (polling) {
            const t0 = Date.now();
            await ta.t.request("computer.setLevel", { name: "Alpha", level: "automatic" }, 60_000).catch(() => undefined);
            waits.push(Date.now() - t0);
            await sleep(500);
          }
        })();
        const name = `slow-${slowMs}-${Date.now().toString(36)}.md`;
        try {
          const w = await callOn("Write", { file_path: `home/Beta/project/${name}`, content: "slow one\n" }, 400_000);
          const e = await callOn("Edit", { file_path: `home/Beta/project/${name}`, old_string: "slow one", new_string: "slow two" }, 400_000);
          const rd = await callOn("Read", { file_path: join(point!, "project", name) }, 400_000);
          // Its own limit (10 min): a command's lookups at 5 s each can pass the Bash tool's default of 2 min (about 30 of them for a cat and an ls on Windows, run 47298588728's row 165).
          const sh = await callOn("Bash", { command: `cat home/Beta/project/${name} home/Beta/project/notes.md && ls home/Beta/project`, description: "read Beta's files", timeout: 600_000 }, 700_000);
          const disk = existsSync(onBeta(name)) ? readFileSync(onBeta(name), "utf8") : "absent";
          const bad = [
            w === undefined || w.isError ? `Write: ${w?.text.slice(0, 200) ?? "no result"}` : undefined,
            e === undefined || e.isError ? `Edit: ${e?.text.slice(0, 200) ?? "no result"}` : undefined,
            disk !== "slow two\n" ? `Beta's disk holds ${JSON.stringify(disk.slice(0, 60))}` : undefined,
            rd === undefined || rd.isError || !rd.text.includes("slow two") ? `Read of the live folder's own path: ${rd?.text.slice(0, 200) ?? "no result"}` : undefined,
            sh === undefined || sh.isError || !sh.text.includes("slow two") || !sh.text.includes(BETA_NOTE) || !sh.text.includes(name)
              ? `the command through home/Beta (${sh === undefined ? "no result" : [sh.isError ? "an error" : "ok", sh.text.includes("slow two") ? "" : "no new file's text", sh.text.includes(BETA_NOTE) ? "" : "no note", sh.text.includes(name) ? "" : "no listing of the new file"].filter((x) => x !== "").join(", ")}): ${JSON.stringify(sh?.text.slice(0, 700) ?? "")}`
              : undefined,
          ].filter((x): x is string => x !== undefined);
          if (bad.length > 0) {
            console.error(`acceptance: the slow-holder row's command output at ${slowMs} ms a call, whole:\n${sh?.text ?? "(no result)"}`);
            fail(`at ${slowMs} ms a call: ${bad.join("; ")}`);
          }
        } finally {
          polling = false;
          await poller;
          rmSync(betaSlowFile, { force: true });
        }
        const worst = Math.max(0, ...waits);
        if (waits.length < 3) fail(`at ${slowMs} ms a call, computer.setLevel was asked only ${waits.length} time(s) while the bot worked`);
        if (worst > scaled(2_000)) fail(`at ${slowMs} ms a call, Alpha's engine took ${worst} ms to answer computer.setLevel (${waits.length} asks; slowest first: ${[...waits].sort((a, b) => b - a).slice(0, 5).join(", ")} ms)`);
        passes.push(`${slowMs} ms a call: ${waits.length} asks, the slowest ${worst} ms`);
      }
      return `with Beta waiting 2 s and then 5 s before each answer, Write and Edit landed on Beta's disk, Read of the live folder's own path and a command through home/Beta gave Beta's files; Alpha's engine answered computer.setLevel throughout (${passes.join("; ")})`;
    });
    /** The large-file row's cases on Windows: a bot's command copies a file of Beta's out of the live folder and one of
     *  its own into it (`cp` in its shell), the card for the write on Beta answered yes, every byte compared on each side.
     *  The slow cases rest on the Windows mount's long wait for each request (MOUNT_DEADLINE.windowsEngineMs). */
    const windowsBigFiles = async (): Promise<string> => {
      const own = ownFolder();
      if (own === undefined) fail("the bot's own folder on Alpha isn't known");
      const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
      const MIB = 1024 * 1024;
      const seen: string[] = [];
      /** Where one case's time went, from the engines' trace lines (sizes and times only): the helper's kernel requests per
       *  size and its calls per MiB (its per-file lines at close), Alpha's engine per live-folder request, and Beta's
       *  holder per call with its phases' means. */
      const whereTimeWent = (alphaText: string, betaText: string, mib: number): string[] => {
        const stat = (xs: number[]) => (xs.length === 0 ? "none" : `${xs.length} x mean ${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(0)} ms, max ${Math.max(...xs).toFixed(0)} ms`);
        const sizes = { write: new Map<number, number>(), read: new Map<number, number>() };
        let pieces = 0, calls = 0;
        for (const m of alphaText.matchAll(/mount trace: \d+ helper a file handle closed: (.*)/g)) {
          const line = m[1]!;
          for (const [kind, map] of [["writeSizes", sizes.write], ["readSizes", sizes.read]] as const) {
            const part = new RegExp(`${kind} ([\\d: ]+)`).exec(line)?.[1] ?? "";
            for (const [, size, n] of part.matchAll(/(\d+):(\d+)/g)) map.set(Number(size), (map.get(Number(size)) ?? 0) + Number(n));
          }
          pieces += Number(/writePiece (\d+) x/.exec(line)?.[1] ?? 0);
          calls += Number(/readCall (\d+) x/.exec(line)?.[1] ?? 0);
        }
        const bySize = (map: Map<number, number>) => (map.size === 0 ? "none" : [...map].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([size, n]) => `${n} x ${size} bytes`).join(", "));
        const engine = new Map<string, number[]>();
        for (const m of alphaText.matchAll(/engine #\d+ (mount\.\w+) answered after (\d+) ms/g)) engine.set(m[1]!, [...(engine.get(m[1]!) ?? []), Number(m[2])]);
        const holder = new Map<string, number[]>();
        for (const m of betaText.matchAll(/holder (tree\.\w+): delay \d+ ms, slot after \d+ ms, (?:answered|refused) after (\d+) ms/g)) holder.set(m[1]!, [...(holder.get(m[1]!) ?? []), Number(m[2])]);
        const phases = (op: string): string => {
          const at = new Map<string, number[]>();
          for (const m of betaText.matchAll(new RegExp(`holder ${op} phases: \\d+ bytes in [\\d.]+ ms: (.*) ms`, "g"))) {
            for (const [, name, v] of m[1]!.matchAll(/(\w+) ([\d.]+)/g)) at.set(name!, [...(at.get(name!) ?? []), Number(v)]);
          }
          return at.size === 0 ? "none" : [...at].map(([n, xs]) => `${n} ${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1)}`).join(", ");
        };
        const pick = (map: Map<string, number[]>, names: string[]) => names.map((n) => `${n} ${stat(map.get(n) ?? [])}`).join("; ");
        // One write split end to end (the engines' and the helper's `split <tag>:` lines): each name's mean, by tag.
        const split = new Map<string, Map<string, number[]>>();
        for (const m of `${alphaText}\n${betaText}`.matchAll(/mount trace: \d+ (?:helper )?split (\w+): (.*)/g)) {
          const at = split.get(m[1]!) ?? new Map<string, number[]>();
          split.set(m[1]!, at);
          for (const [, name, v] of m[2]!.matchAll(/(\w+) ([\d.]+)/g)) at.set(name!, [...(at.get(name!) ?? []), Number(v)]);
        }
        const splitLine = ["helperWrite", "engineWrite", "linkOut", "linkIn", "verdicts"].map((tag) => `${tag} ${[...(split.get(tag) ?? [])].map(([n, xs]) => `${n} ${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(tag === "verdicts" ? 3 : 2)}`).join(", ") || "none"}`).join("; ");
        return [
          `the helper's kernel writes: ${bySize(sizes.write)} (${pieces} mount.write, ${(pieces / mib).toFixed(1)} a MiB); reads: ${bySize(sizes.read)} (${calls} mount.read, ${(calls / mib).toFixed(1)} a MiB)`,
          `Alpha's engine: ${pick(engine, ["mount.write", "mount.read"])}; also ${[...engine.keys()].filter((k) => k !== "mount.write" && k !== "mount.read").map((k) => `${k} ${engine.get(k)!.length}`).join(", ") || "nothing else"}`,
          `Beta's holder: ${pick(holder, ["tree.writeAt", "tree.read"])}; writeAt phases (mean ms) ${phases("writeAt")}; read phases (mean ms) ${phases("read")}`,
          `split (mean ms): ${splitLine}`,
        ];
      };
      // Sizes that fit a command's 10 minutes at the Windows mount's speed (run 47335058795: 10 MiB both ways in 65 s at no
      // delay; each read a small piece costing two requests on Beta, so a 2 s delay costs about 4 s a piece).
      for (const [ms, mib] of [[0, 10], [0, 30], [100, 10], [2000, 1]] as const) {
        const down = `big-${ms}-${mib}-from-beta.bin`, up = `big-${ms}-${mib}-from-alpha.bin`;
        const fromBeta = randomBytes(mib * MIB), fromAlpha = randomBytes(mib * MIB);
        writeFileSync(onBeta(down), fromBeta);
        writeFileSync(join(own!, up), fromAlpha);
        await bothAt(DEFAULT_LEVEL);
        await mossInFront();
        const a = carded("approve", true);
        if (ms > 0) writeFileSync(betaSlowFile, String(ms));
        const alphaFrom = readLog(alpha.log).length;
        const betaFrom = beta === undefined ? 0 : readLog(beta.log).length;
        let t0 = Date.now();
        let r: Seen | undefined;
        try {
          // The shell's own `time` (Git Bash) for each copy, so the read and the write have a figure of their own.
          r = await onceAllowed((yes) => callOn("Bash", { command: `true && { export TIMEFORMAT='%R'; echo read-secs; time cp home/Beta/project/${down} ./${down} && echo write-secs && time cp ./${up} home/Beta/project/${up} && echo copied-${mib}; } 2>&1`, description: `${mib} MiB both ways`, timeout: 600_000 }, 700_000, yes), a.answer, () => { t0 = Date.now(); }).catch((e: unknown) => ({ isError: true, text: `the call failed: ${why(e)}` }) as Seen);
        } finally {
          rmSync(betaSlowFile, { force: true });
          await bothAt("automatic");
        }
        const took = Date.now() - t0;
        // Each copy's own time from the shell (printed on success too; never judged): the read out of the live folder and the
        // write into it, so a change to one shows apart from the other.
        const timed = /read-secs\s+(\d+(?:[.,]\d+)?)\s+write-secs\s+(\d+(?:[.,]\d+)?)/.exec(r?.text ?? "");
        const readS = timed === null ? undefined : Number(timed[1]!.replace(",", "."));
        const writeS = timed === null ? undefined : Number(timed[2]!.replace(",", "."));
        const figures = readS === undefined || writeS === undefined ? "read and write times not measured" : `read ${readS.toFixed(1)} s (${(readS / mib).toFixed(2)} s a MiB), write ${writeS.toFixed(1)} s (${(writeS / mib).toFixed(2)} s a MiB)`;
        console.error(`acceptance: the large-file row (Windows): ${mib} MiB at ${ms} ms a call: ${figures}; both ways in ${(took / 1000).toFixed(1)} s`);
        // Where the case's time went (printed, never judged), from both engines' trace lines since it began.
        for (const l of whereTimeWent(readLog(alpha.log).slice(alphaFrom), beta === undefined ? "" : readLog(beta.log).slice(betaFrom), mib)) console.error(`acceptance: the large-file row (Windows), ${mib} MiB at ${ms} ms a call: ${l}`);
        const gotDown = existsSync(join(own!, down)) ? readFileSync(join(own!, down)) : undefined;
        const gotUp = existsSync(onBeta(up)) ? readFileSync(onBeta(up)) : undefined;
        const bad = [
          r === undefined || r.isError || !r.text.includes(`copied-${mib}`) ? `the command: ${r === undefined ? "no result" : `${r.isError ? "an error" : "it said"}: ${r.text.slice(-400)}`}` : undefined,
          gotDown === undefined || gotDown.length !== fromBeta.length || sha(gotDown) !== sha(fromBeta) ? `the read: ${gotDown?.length ?? "no"} bytes in the bot's folder, not Beta's ${fromBeta.length} as they are` : undefined,
          gotUp === undefined || gotUp.length !== fromAlpha.length || sha(gotUp) !== sha(fromAlpha) ? `the write: ${gotUp?.length ?? "no"} bytes on Beta's disk, not the ${fromAlpha.length} written` : undefined,
        ].filter((x): x is string => x !== undefined);
        // The copy in the bot's folder is the sandbox account's: removed as best this run's account can (a leftover is no fault).
        for (const f of [onBeta(down), onBeta(up), join(own!, down), join(own!, up)]) { try { rmSync(f, { force: true }); } catch { /* left */ } }
        if (bad.length > 0) {
          const traced = (log: string, from: number) => readLog(log).slice(from).split("\n").filter((l) => /mount trace:|moss-mount|ETIMEDOUT|stuck/i.test(l)).slice(-150);
          console.error(`acceptance: the large-file row (Windows) at ${ms} ms a call, ${mib} MiB:\n--- Alpha's engine:\n${traced(alpha.log, alphaFrom).join("\n")}\n--- Beta's engine:\n${beta === undefined ? "" : traced(beta.log, betaFrom).join("\n")}`);
          fail(`${mib} MiB at ${ms} ms a call, after ${took} ms: ${bad.join("; ")}`);
        }
        seen.push(`${mib} MiB at ${ms} ms a call: ${figures}, both ways whole in ${(took / 1000).toFixed(1)} s`);
      }
      return `a bot's command copied a file of Beta's out of home/Beta and one of its own into it, the bytes equal on both sides: ${seen.join("; ")}`;
    };
    await mstep(MOUNT_BIG_STEP, async () => {
      await bothAt("automatic");
      await toOwnFolder();
      if (process.platform === "win32") return await windowsBigFiles();
      if (livePoint() === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      const mac = process.platform === "darwin";
      // A Mac: how the kernel mounted it (rsize, wsize, readahead), printed once for the speed question.
      if (mac) console.error(`acceptance: the large-file row: nfsstat -m, whole:\n${(spawnSync("/usr/bin/nfsstat", ["-m"], { encoding: "utf8" }).stdout ?? "").trim() || "(nothing)"}`);
      // The commands per system: a Mac has shasum and BSD dd (no iflag), Linux sha256sum and GNU dd.
      const hashCmd = (f: string) => (mac ? `shasum -a 256 < ${f}` : `cat ${f} | sha256sum`);
      const writeCmd = (n: number, f: string) => (mac ? `head -c ${n} /dev/zero | tr '\\0' b > ${f}` : `head -c ${n} /dev/zero | tr '\\0' b | dd of=${f} bs=1M iflag=fullblock status=none`);
      const cmdMs = mac ? 600_000 : 300_000;
      // A Mac: the helper's link socket buffers, as each mount set them (its trace; sizes only), printed once per mount.
      if (mac) for (const l of readLog(alpha.log).split("\n").map((x) => /helper socket (sndbuf \d+ rcvbuf \d+ then sndbuf \d+ rcvbuf \d+)/.exec(x)?.[1]).filter((x) => x !== undefined)) console.error(`acceptance: the large-file row: the helper's link socket buffers (bytes): ${l}`);
      // Where one case's time went (the speed question; printed, never judged), from the engines' own trace lines:
      // Alpha's engine per live-folder request (read to answer), Beta's per holder call (its slot wait, its answer), each
      // between `from` and `to` (ms since the epoch), per method: count, mean and largest; and Alpha's most in flight.
      const traceSummary = (from: number, to: number, alphaFrom: number, betaFrom: number): string => {
        const inWindow = (l: string) => { const t = Number(/mount trace: (\d+) /.exec(l)?.[1] ?? NaN); return t >= from && t <= to; };
        const stat = (xs: number[]) => (xs.length === 0 ? "0" : `${xs.length} x mean ${Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)} ms, max ${Math.max(...xs)} ms`);
        const eng = new Map<string, number[]>();
        let inflight = 0;
        for (const l of readLog(alpha.log).slice(alphaFrom).split("\n").filter(inWindow)) {
          const a = /engine #\d+ (\S+) answered after (\d+) ms/.exec(l);
          if (a) eng.set(a[1]!, [...(eng.get(a[1]!) ?? []), Number(a[2])]);
          const g = /engine got #\d+ \S+ \(in flight (\d+)\)/.exec(l);
          if (g) inflight = Math.max(inflight, Number(g[1]));
        }
        const slot = new Map<string, number[]>();
        const ans = new Map<string, number[]>();
        for (const l of beta === undefined ? [] : readLog(beta.log).slice(betaFrom).split("\n").filter(inWindow)) {
          const h = /holder (\S+): delay \d+ ms, slot after (\d+) ms, (?:answered|refused) after (\d+) ms/.exec(l);
          if (h) { slot.set(h[1]!, [...(slot.get(h[1]!) ?? []), Number(h[2])]); ans.set(h[1]!, [...(ans.get(h[1]!) ?? []), Number(h[3])]); }
        }
        return `Alpha's engine per request (most in flight ${inflight}): ${[...eng].map(([m, xs]) => `${m} ${stat(xs)}`).join("; ") || "none"} | Beta's holder per call: ${[...ans].map(([m, xs]) => `${m} ${stat(xs)} (its slot after ${stat(slot.get(m) ?? [])})`).join("; ") || "none"}`;
      };
      /** One command's own times, as the run saw them: its steps before the call (from `start`), the call's ends, the fake
       *  model's asks during the call, the card(s) answered and, for the write, the run's step after (`end`). */
      type CommandTimes = { start: number; call: number; called: number; end?: number; asks: { at?: number; toolResult?: unknown; lastUserText: string }[]; cards?: { issued?: number; seen: number; answered: number }[] };
      type TraceLine = { t: number; text: string };
      type Iv = [number, number];
      const traceLines = (log: string, from: number): TraceLine[] => readLog(log).slice(from).split("\n").flatMap((l) => { const m = /mount trace: (\d+) (.*)$/.exec(l); return m === null ? [] : [{ t: Number(m[1]), text: m[2]! }]; });
      const union = (xs: Iv[]): Iv[] => {
        const out: Iv[] = [];
        for (const [x, y] of [...xs].sort((p, q) => p[0] - q[0])) { const l = out[out.length - 1]; if (l !== undefined && x <= l[1]) l[1] = Math.max(l[1], y); else out.push([x, y]); }
        return out;
      };
      const clip = (xs: Iv[], a: number, b: number): Iv[] => xs.map(([x, y]) => [Math.max(x, a), Math.min(y, b)] as Iv).filter(([x, y]) => y > x);
      const len = (xs: Iv[]) => union(xs).reduce((acc, [x, y]) => acc + y - x, 0);
      const minus = (xs: Iv[], ys: Iv[]): Iv[] => union(ys).reduce((out, [a, b]) => out.flatMap(([x, y]): Iv[] => (b <= x || a >= y ? [[x, y]] : [...(a > x ? [[x, a] as Iv] : []), ...(b < y ? [[b, y] as Iv] : [])])), union(xs));
      const mean = (xs: number[]) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
      const f1 = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? "?" : x.toFixed(1));
      /** Each name's mean over the `split <tag>:` lines in [a, b] (the engines' and FW1's), and how many lines. */
      const splitMeans = (lines: TraceLine[], tag: string, a: number, b: number): { n: number; m: Map<string, number> } => {
        const at = new Map<string, number[]>();
        let n = 0;
        for (const l of lines) {
          if (l.t < a || l.t > b) continue;
          const m = new RegExp(`^(?:helper )?split ${tag}: (.*)$`).exec(l.text);
          if (m === null) continue;
          n++;
          for (const [, name, v] of m[1]!.matchAll(/(\w+) ([\d.]+)/g)) at.set(name!, [...(at.get(name!) ?? []), Number(v)]);
        }
        return { n, m: new Map([...at].map(([k, xs]) => [k, mean(xs)])) };
      };
      /** The holder's phases for `op` in [a, b]: each phase's mean, the largest first (counts and flags left out). */
      const phaseMeans = (lines: TraceLine[], op: string, a: number, b: number): string => {
        const at = new Map<string, number[]>();
        for (const l of lines) {
          if (l.t < a || l.t > b) continue;
          const m = new RegExp(`^holder ${op} phases: \\d+ bytes in [\\d.]+ ms: (.*) ms$`).exec(l.text);
          if (m === null) continue;
          for (const [, name, v] of m[1]!.matchAll(/(\w+) ([\d.]+)/g)) at.set(name!, [...(at.get(name!) ?? []), Number(v)]);
        }
        const kept = [...at].map(([k, xs]) => [k, mean(xs)] as const).filter(([k, v]) => v >= 0.1 && k !== "beside" && k !== "kept" && k !== "reused" && !k.startsWith("miss")).sort((p, q) => q[1] - p[1]).slice(0, 10);
        return kept.length === 0 ? "none" : kept.map(([k, v]) => `${k} ${f1(v)}`).join(", ");
      };
      /** Alpha's engine's live-folder requests (`engine #id <method> answered after N ms`) as intervals, by method. */
      const engineIvs = (lines: TraceLine[]): { method: string; iv: Iv }[] => lines.flatMap((l) => { const m = /^engine #\S+ (mount\.\w+) answered after (\d+) ms/.exec(l.text); return m === null ? [] : [{ method: m[1]!, iv: [l.t - Number(m[2]), l.t] as Iv }]; });
      /** Beta's holder calls (`holder tree.<x>: … slot after S ms, answered after N ms`) as intervals, with their slot waits. */
      const holderIvs = (lines: TraceLine[]): { method: string; iv: Iv; slot: number }[] => lines.flatMap((l) => { const m = /^holder (tree\.\w+): delay \d+ ms, slot after (\d+) ms, (?:answered|refused) after (\d+) ms/.exec(l.text); return m === null ? [] : [{ method: m[1]!, iv: [l.t - Number(m[3]), l.t] as Iv, slot: Number(m[2]) }]; });
      /** The Mac helper's own lines (its `--trace`, forwarded by the engine): each NFS procedure (its end, whole and handled
       *  times) and each mount-link call (its slot wait, its line made and written, the wait for its answer, the unmarshal). */
      const helperNfs = (lines: TraceLine[], a: number, b: number) => lines.flatMap((l) => { const m = /^helper nfs (\w+) end (\d+) whole (\d+)us handled (\d+)us/.exec(l.text); if (m === null) return []; const end = Number(m[2]), whole = Number(m[3]) / 1000; return end - whole >= a && end <= b ? [{ proc: m[1]!, iv: [end - whole, end] as Iv, whole, handled: Number(m[4]) / 1000 }] : []; });
      const helperLink = (lines: TraceLine[], method: string, a: number, b: number) => lines.flatMap((l) => { const m = /^helper link (mount\.\w+) end (\d+) slot (\d+)us marshal (\d+)us write (\d+)us wait (\d+)us unmarshal (\d+)us/.exec(l.text); if (m === null || m[1] !== method || Number(m[2]) < a || Number(m[2]) > b) return []; const [slot, made, sent, wait, un] = [3, 4, 5, 6, 7].map((k) => Number(m[k]) / 1000); return [{ slot: slot!, made: made!, sent: sent!, wait: wait!, un: un! }]; });
      const helperUs = (lines: TraceLine[], re: RegExp, a: number, b: number) => mean(lines.flatMap((l) => { const m = re.exec(l.text); return m === null || l.t < a || l.t > b ? [] : [Number(m[1]) / 1000]; }));
      /** The helper's procedures in [a, b] (its own trace): count, mean whole and mean handled; and its overlap (the kernel's view). */
      const helperProcs = (lines: TraceLine[], a: number, b: number): string => {
        const ps = helperNfs(lines, a, b);
        if (ps.length === 0) return "not traced";
        const by = new Map<string, { whole: number[]; handled: number[] }>();
        for (const p2 of ps) { const x = by.get(p2.proc) ?? { whole: [], handled: [] }; x.whole.push(p2.whole); x.handled.push(p2.handled); by.set(p2.proc, x); }
        const ivs = ps.map((p2) => p2.iv);
        const busy = len(ivs);
        let most = 0;
        for (const [x] of ivs) most = Math.max(most, ivs.filter(([p2, q]) => p2 <= x && q > x).length);
        return `${[...by].map(([k, v]) => `${k} ${v.whole.length} x whole ${f1(mean(v.whole))} ms, handled ${f1(mean(v.handled))} ms`).join("; ")}; at least one in flight ${Math.round(busy)} ms, mean in flight ${(ivs.reduce((acc, [x, y]) => acc + y - x, 0) / (busy || 1)).toFixed(2)}, most ${most}`;
      };
      /** Where one command's wall time went, in named parts that add up to it (the rest named `unaccounted`), and where one
       *  mean 1 MiB piece's time went hop by hop: the kernel's client to the helper and back (a Mac: the helper's own NFS
       *  procedure time, from its counts; Linux: its trace in the command's output, minus the engine's), the engine, the
       *  link to Beta and back, and Beta's holder (its slot and its phases). Printed only; never judged. */
      const commandSplit = (kind: "read" | "write", t: CommandTimes, text: string, al: TraceLine[], bl: TraceLine[]): string[] => {
        const wallEnd = t.end ?? t.called;
        const wall = wallEnd - t.start;
        const ask = t.asks.find((q) => q.toolResult === undefined && q.at !== undefined && q.lastUserText.startsWith("ACCEPTANCE-CALL"));
        const back = ask === undefined ? undefined : t.asks.find((q) => q.toolResult !== undefined && q.at !== undefined && q.at >= ask.at!);
        const others = t.asks.length - (ask === undefined ? 0 : 1) - (back === undefined ? 0 : 1);
        const parts: [string, number][] = [["the run's steps before the call (levels, MOSS in front)", t.call - t.start]];
        let detail = "";
        const method = kind === "read" ? "mount.read" : "mount.write";
        let first: number | undefined, last: number | undefined;
        if (ask !== undefined && back !== undefined) {
          const a = ask.at!, b = back.at!;
          const eng = engineIvs(al).map((e) => e.iv).filter(([x, y]) => x >= a && y <= b);
          const hold = holderIvs(bl).map((h) => h.iv);
          first = eng.length === 0 ? undefined : Math.min(...eng.map(([x]) => x));
          last = eng.length === 0 ? undefined : Math.max(...eng.map(([, y]) => y));
          parts.push(["the message to the model's ask", a - t.call]);
          if (first !== undefined && last !== undefined) {
            const cards = (t.cards ?? []).map((c) => [c.issued ?? c.seen, c.answered] as Iv);
            const card = len(clip(cards, a, first));
            const betaBefore = len(minus(clip(hold, a, first), cards));
            // The engine's own timers before the command (its trace): the write grants settled (Beta's calls and a card in
            // them), the per-command sandbox's answer.
            const hereOf = (x: number, y: number): string => {
              const gr = splitMeans(al, "commandGrants", x, y), sb = splitMeans(al, "commandSandbox", x, y);
              const v = (s2: { m: Map<string, number> }, k: string) => f1(s2.m.get(k));
              return `the grants settled ${gr.n === 0 ? "not traced" : `${v(gr, "total")} (paths read ${v(gr, "named")}, folders found ${v(gr, "folders")}, grant calls ${v(gr, "grants")} over ${v(gr, "asked")})`}, the sandbox's answer ${sb.n === 0 ? "not traced" : `${f1(sum2(sb.m.get("disk"), sb.m.get("mount")))} (the socket disk ${v(sb, "disk")}, the live folders ${v(sb, "mount")})`}`;
            };
            const sum2 = (x: number | undefined, y: number | undefined) => (x === undefined || y === undefined ? undefined : x + y);
            parts.push([`before the first file request [the card ${card}, Beta's calls ${betaBefore} (the grant and the hook's looks), here ${first - a - card - betaBefore} (the hooks, the sandbox, the command's start; of it ${hereOf(a, first)})]`, first - a]);
            const busy = len(eng);
            const inFlight = eng.reduce((acc, [x, y]) => acc + y - x, 0) / (busy || 1);
            let most = 0;
            for (const [x] of eng) most = Math.max(most, eng.filter(([p, q]) => p <= x && q > x).length);
            parts.push([`the file requests [at the engine: at least one in flight ${busy}, none in flight ${last - first - busy}; ${eng.length} requests, mean in flight ${inFlight.toFixed(2)}, most ${most}; at the helper (the kernel's calls): ${helperProcs(al, a, b)}]`, last - first]);
            const betaAfter = len(clip(hold, last, b));
            parts.push([`after the last answer [Beta's calls ${betaAfter} (the grant let go), here ${b - last - betaAfter} (the command's end, the sandbox, the hooks, the result)]`, b - last]);
          } else parts.push(["the tool call (no file request seen)", b - a]);
          parts.push(["the model's answer and the turn's end (the run's 500 ms poll in it)", t.called - b]);
        }
        if (t.end !== undefined) parts.push(["the run's step after (levels back)", t.end - t.called]);
        const named = parts.reduce((acc, [, v]) => acc + v, 0);
        const shell = new RegExp(`${kind}:[\\s\\S]*?(\\d+[.,]\\d+) (?:s\\b|total)`).exec(text)?.[1];
        detail = `; the shell's own time of the command ${shell === undefined ? "not printed" : `${Math.round(Number(shell.replace(",", ".")) * 1000)} ms`}; other model asks during the call ${others}`;
        const line1 = `split (wall ms): ${wall} = ${parts.map(([n, v]) => `${n} ${Math.round(v)}`).join(" + ")} + unaccounted ${Math.round(wall - named)}${detail}`;
        // The hop split, over the command's own file requests.
        const a = ask?.at ?? t.call, b = back?.at ?? t.called;
        const engOf = engineIvs(al).filter((e) => e.method === method && e.iv[0] >= a && e.iv[1] <= b);
        const answered = mean(engOf.map((e) => e.iv[1] - e.iv[0]));
        const sp = (tag: string) => splitMeans([...al, ...bl], tag, a, b);
        const g = (x: { m: Map<string, number> }, k: string) => x.m.get(k);
        const sum = (...xs: (number | undefined)[]) => (xs.some((x) => x === undefined) ? undefined : xs.reduce((acc: number, x) => acc + x!, 0));
        const minusOf = (x: number | undefined, ...ys: (number | undefined)[]) => { const s2 = sum(...ys); return x === undefined || s2 === undefined ? undefined : x - s2; };
        // The helper: a Mac's from its own trace (the kernel's NFS call whole, its slot, the link call's parts, the data's
        // decode or encode); Linux's from its trace in the command's output (its own wait on the engine only).
        const nfsOf = helperNfs(al, a, b).filter((x) => x.proc === (kind === "read" ? "Read" : "Write"));
        const lk = helperLink(al, method, a, b);
        const linuxHelper = mean([...text.matchAll(new RegExp(`moss-mount trace: #\\S+ ${method.replace(".", "\\.")} asked \\S+ answered after (\\d+) ms`, "g"))].map((m) => Number(m[1])));
        const helperHop = (whole: number | undefined): string => {
          if (nfsOf.length > 0) {
            const W = mean(nfsOf.map((x) => x.whole)), H = mean(nfsOf.map((x) => x.handled));
            const sl = mean(lk.map((x) => x.slot)), mk = mean(lk.map((x) => x.made)), wr2 = mean(lk.map((x) => x.sent)), wt = mean(lk.map((x) => x.wait)), un = mean(lk.map((x) => x.un));
            const call = sl + mk + wr2 + wt + un;
            const data = kind === "read" ? helperUs(al, /^helper readData decode (\d+)us/, a, b) : helperUs(al, /^helper writeData encode (\d+)us/, a, b);
            const parse = helperUs(al, /^helper link answer parse (\d+)us/, a, b);
            // How many socket reads a read's answer took to arrive (the helper's count; a write's line is counted on the engine).
            const reads = mean(al.flatMap((l) => { const m = /^helper link answer parse \d+us bytes (\d+) reads (\d+)/.exec(l.text); return m === null || l.t < a || l.t > b ? [] : [Number(m[2])]; }));
            return `the kernel's NFS ${kind === "read" ? "Read" : "Write"} at the helper ${f1(W)} over ${nfsOf.length} = its wait for a slot ${f1(W - H)} + handled ${f1(H)} [the link call ${f1(call)} over ${lk.length} (its slot ${f1(sl)}, its line made ${f1(mk)}, written ${f1(wr2)}, the wait for its answer ${f1(wt)}, the answer unmarshalled ${f1(un)}), ${kind === "read" ? `the data decoded ${f1(data)}` : Number.isFinite(data) ? `the data encoded ${f1(data)}` : "the data's encoding now inside its line made"}, the rest of the handler ${f1(H - call - (Number.isFinite(data) ? data : 0))}] | helper to engine and back ${f1(minusOf(wt, whole))} (the wait for its answer minus the engine's whole ${f1(whole)}; the answer's line parsed in it ${f1(parse)}${kind === "read" && Number.isFinite(reads) ? `, arrived in ${f1(reads)} socket reads` : ""})`;
          }
          if (Number.isFinite(linuxHelper)) return `helper to engine and back ${f1(minusOf(linuxHelper, whole))} (the helper's own wait for its request ${f1(linuxHelper)} minus the engine's whole ${f1(whole)})`;
          return "the helper: not traced";
        };
        const hb = holderIvs(bl).filter((h) => h.method === (kind === "read" ? "tree.read" : "tree.writeAt") && h.iv[0] >= a && h.iv[1] <= b);
        const svc = mean(hb.map((h) => h.iv[1] - h.iv[0])), slot = mean(hb.map((h) => h.slot));
        if (kind === "read") {
          const e = sp("engineRead"), c = sp("engineReadCalls"), o = sp("linkOutRead"), i = sp("linkInRead"), d = sp("linkBackRead"), os = sp("linkOutStat"), is = sp("linkInStat");
          const lineIn = sum(g(e, "assemble"), g(e, "push"), g(e, "parse"), g(e, "schema"));
          const whole = sum(lineIn, g(e, "handle"), g(e, "reply"));
          const stats = holderIvs(bl).filter((h) => h.method === "tree.stat" && h.iv[0] >= a && h.iv[1] <= b);
          // How many of the reads asked a stat (the engine's `kept` field: 1 when kept attributes answered), N of M.
          const askedBy = (x: number, y: number): string => { const ks = al.flatMap((l) => { const m = /^split engineReadCalls: .*\bkept (\d)/.exec(l.text); return m === null || l.t < x || l.t > y ? [] : [Number(m[1])]; }); return ks.length === 0 ? "not traced" : `${ks.filter((k) => k === 0).length} of ${ks.length}`; };
          const reusedBy = (x: number, y: number): string => { const ks = bl.flatMap((l) => { const m = /^split holderReadOpens: reused (\d)/.exec(l.text); return m === null || l.t < x || l.t > y ? [] : [Number(m[1])]; }); return ks.length === 0 ? "not traced" : `${ks.filter((k) => k === 1).length} of ${ks.length}`; };
          return [line1, `1 MiB read by hop (mean ms over ${e.n} pieces; the engine's answered-after ${f1(answered)}): ${helperHop(whole)} | the engine ${f1(whole)}: its line in ${f1(lineIn)}, the two holder calls side by side ${f1(g(c, "both"))} (tree.read alone ${f1(g(c, "read"))}, tree.stat alone ${f1(g(c, "stat"))}), the answer's data ${f1(g(c, "data"))}, the answer made and sent ${f1(g(e, "reply"))}, unaccounted ${f1(minusOf(g(e, "handle"), g(c, "both"), g(c, "data")))} | tree.read on the link: Alpha's call ${f1(g(o, "request"))} = to Beta and back ${f1(minusOf(g(o, "request"), g(i, "serve"), g(i, "reply")))} + Beta's serve ${f1(g(i, "serve"))} + Beta's answer made and sent ${f1(g(i, "reply"))}; its decode here ${f1(g(d, "decode"))} (inside the to-and-back) | Beta's tree.read: ${f1(svc)} (its slot ${f1(slot)}), phases ${phaseMeans(bl, "read", a, b)} | stats asked by reads ${askedBy(a, b)} | opens reused ${reusedBy(a, b)} | tree.stat beside it (${stats.length}): Alpha's call ${f1(g(os, "request"))} = to Beta and back ${f1(minusOf(g(os, "request"), g(is, "serve"), g(is, "reply")))} + Beta's serve ${f1(g(is, "serve"))} + answer ${f1(g(is, "reply"))}; Beta's phases ${phaseMeans(bl, "stat", a, b)}`];
        }
        const e = sp("engineWrite"), o = sp("linkOut"), i = sp("linkIn");
        const lineIn = sum(g(e, "assemble"), g(e, "push"), g(e, "parse"), g(e, "schema"));
        const whole = sum(lineIn, g(e, "handle"), g(e, "reply"));
        return [line1, `1 MiB write by hop (mean ms over ${hb.length} pieces; the engine's answered-after ${f1(answered)}): ${helperHop(whole)} | the engine ${f1(whole)}: its line in ${f1(lineIn)} (assemble ${f1(g(e, "assemble"))} over ${f1(g(e, "chunks"))} chunks, parse ${f1(g(e, "parse"))}, schema ${f1(g(e, "schema"))}), the grant ${f1(g(e, "grant"))}, the holder call ${f1(g(e, "holderCall"))}, the answer made and sent ${f1(g(e, "reply"))}, unaccounted ${f1(minusOf(g(e, "handle"), g(e, "grant"), g(e, "holderCall")))} | tree.writeAt on the link: Alpha's call ${f1(g(o, "request"))} (its encode ${f1(g(o, "encode"))}, the connection ${f1(g(o, "ready"))}, framed ${f1(g(o, "frame"))}, the lane's write ${f1(g(o, "laneWrite"))}) = to Beta and back ${f1(minusOf(g(o, "request"), g(i, "serve"), g(i, "reply")))} (Beta's decode ${f1(g(i, "decode"))} in it) + Beta's serve ${f1(g(i, "serve"))} + Beta's answer ${f1(g(i, "reply"))} | Beta's tree.writeAt: ${f1(svc)} (its slot ${f1(slot)}; schema ${f1(g(i, "schema"))}, handler ${f1(g(i, "handler"))}), phases ${phaseMeans(bl, "writeAt", a, b)}`];
      };
      // Each case: Beta's delay before each tree call, and the file's size. The bot's command reads Beta's file whole (its
      // sha256 against the file's own) and writes one of the same size back in 1 MiB writes (its bytes on Beta's disk
      // compared); a failure prints the command's output (the helper's trace in it) and both engines' trace lines.
      const MIB = 1024 * 1024;
      const seen: string[] = [];
      for (const [ms, mib] of [[0, 10], [0, 100], [100, 10], [2000, 10]] as const) {
        const big = `big-${ms}-${mib}.bin`;
        const back = `back-${ms}-${mib}.bin`;
        const data = Buffer.alloc(mib * MIB, 0x61);
        writeFileSync(onBeta(big), data);
        const want = createHash("sha256").update(data).digest("hex");
        const wantBack = createHash("sha256").update(Buffer.alloc(mib * MIB, 0x62)).digest("hex");
        if (ms > 0) writeFileSync(betaSlowFile, String(ms));
        const alphaFrom = readLog(alpha.log).length;
        const betaFrom = beta === undefined ? 0 : readLog(beta.log).length;
        const t0 = Date.now();
        let tRead = t0, tWrite = t0;
        // What each command's split needs (`commandSplit`): the run's own steps before it, the call's ends, the fake model's
        // asks during it, and the write's card.
        const timing: { read?: CommandTimes; write?: CommandTimes } = {};
        // The read at fully automatic; the write at ask-risky, its card (the write grant on Beta) answered yes.
        let r: Seen | undefined;
        let rd: Seen | undefined, wr: Seen | undefined;
        try {
          await bothAt("automatic");
          const c0 = Date.now(), asked0 = fake!.requests.length;
          rd = await callOn("Bash", { command: `{ TIMEFORMAT='%R s'; echo "read:"; time (${hashCmd(`home/Beta/project/${big}`)}) 2>&1; } 2>&1`, description: "read a large file through home/Beta", timeout: cmdMs }, cmdMs + 100_000).catch((e: unknown) => ({ isError: true, text: `the call failed: ${why(e)}` }) as Seen);
          tRead = Date.now();
          timing.read = { start: t0, call: c0, called: tRead, asks: fake!.requests.slice(asked0) };
          tWrite = Date.now();
          await bothAt(DEFAULT_LEVEL);
          await mossInFront();
          const a = carded("approve", true);
          const cardTimes: { issued?: number; seen: number; answered: number }[] = [];
          const answer = async (card: Card) => {
            const seenAt = Date.now();
            const said = await a.answer(card);
            const issued = (card as Card & { issuedAt?: unknown }).issuedAt;
            cardTimes.push({ ...(typeof issued === "number" ? { issued } : {}), seen: seenAt, answered: Date.now() });
            return said;
          };
          let c1 = Date.now(), asked1 = fake!.requests.length;
          wr = await onceAllowed((yes) => callOn("Bash", { command: `true && { TIMEFORMAT='%R s'; echo "write:"; time (${writeCmd(mib * MIB, `home/Beta/project/${back}`)}; echo "exit $?") 2>&1; } 2>&1`, description: "write a large file through home/Beta", timeout: cmdMs }, cmdMs + 100_000, yes), answer, () => { tWrite = c1 = Date.now(); asked1 = fake!.requests.length; cardTimes.length = 0; }).catch((e: unknown) => ({ isError: true, text: `the call failed: ${why(e)}` }) as Seen);
          timing.write = { start: tWrite, call: c1, called: Date.now(), asks: fake!.requests.slice(asked1), cards: cardTimes };
          r = { isError: (rd?.isError ?? true) || (wr?.isError ?? true), text: `${rd?.text ?? "(no read result)"}\n${wr?.text ?? "(no write result)"}` } as Seen;
        } finally {
          rmSync(betaSlowFile, { force: true });
          await bothAt("automatic");
        }
        const tEnd = Date.now();
        if (timing.write !== undefined) timing.write.end = tEnd;
        const took = (tRead - t0) + (tEnd - tWrite);
        console.error(`acceptance: the large-file row: ${mib} MiB at ${ms} ms a call, read and write in ${(took / 1000).toFixed(1)} s`);
        console.error(`acceptance: the large-file row: ${mib} MiB at ${ms} ms a call, THE READ (${((tRead - t0) / 1000).toFixed(1)} s): ${traceSummary(t0, tRead, alphaFrom, betaFrom)}`);
        console.error(`acceptance: the large-file row: ${mib} MiB at ${ms} ms a call, THE WRITE (${((tEnd - tWrite) / 1000).toFixed(1)} s): ${traceSummary(tWrite, tEnd, alphaFrom, betaFrom)}`);
        // Where each command's seconds went and where one mean 1 MiB piece's milliseconds went, hop by hop (the 0 ms cases;
        // printed, never judged).
        if (ms === 0) {
          const al = traceLines(alpha.log, alphaFrom), bl = beta === undefined ? [] : traceLines(beta.log, betaFrom);
          for (const [what, t, out] of [["THE READ", timing.read, rd], ["THE WRITE", timing.write, wr]] as const) {
            if (t === undefined) continue;
            for (const l of commandSplit(what === "THE READ" ? "read" : "write", t, out?.text ?? "", al, bl)) console.error(`acceptance: the large-file row: ${mib} MiB at ${ms} ms a call, ${what}: ${l}`);
          }
          // The helper's procedures over the case (a Mac; its own trace), as the counts line printed them before.
          if (mac) console.error(`acceptance: the large-file row: ${mib} MiB at ${ms} ms a call, the helper's procedures in this case alone (read and write): ${helperProcs(al, t0, tEnd)}`);
        }
        const onDisk = existsSync(onBeta(back)) ? readFileSync(onBeta(back)) : undefined;
        const bad = [
          r === undefined || r.isError ? `the command: ${r === undefined ? "no result" : "an error"}` : undefined,
          !(r?.text ?? "").includes(want) ? "the file read wasn't Beta's file whole" : undefined,
          onDisk === undefined ? "nothing written on Beta's disk" : onDisk.length !== mib * MIB || createHash("sha256").update(onDisk).digest("hex") !== wantBack ? `Beta's disk holds ${onDisk.length} bytes, not the ${mib * MIB} written` : undefined,
        ].filter((x): x is string => x !== undefined);
        if (bad.length > 0) {
          const traced = (log: string, from: number) => readLog(log).slice(from).split("\n").filter((l) => /mount trace:|ETIMEDOUT|stuck|served: |ended by itself|the helper said/i.test(l));
          const cut = (l: string[]) => (l.length > 300 ? [...l.slice(0, 150), `… ${l.length - 300} lines left out …`, ...l.slice(-150)] : l);
          console.error(`acceptance: the large-file row at ${ms} ms a call, ${mib} MiB, the command's output (the helper's trace in it):\n${cut((r?.text ?? "(none)").split("\n")).join("\n")}\n--- Alpha's engine:\n${cut(traced(alpha.log, alphaFrom)).join("\n")}\n--- Beta's engine:\n${beta === undefined ? "" : cut(traced(beta.log, betaFrom)).join("\n")}`);
          fail(`${mib} MiB at ${ms} ms a call, after ${took} ms: ${bad.join("; ")}`);
        }
        rmSync(onBeta(big), { force: true });
        rmSync(onBeta(back), { force: true });
        seen.push(`${mib} MiB at ${ms} ms a call in ${(took / 1000).toFixed(1)} s`);
      }
      // A Mac: the helper's own counts (every 30 s while they change), where the time went.
      let served = "";
      if (mac) {
        await sleep(32_000);
        const last = readLog(alpha.log).split("\n").filter((l) => l.includes(" served: ")).pop() ?? "";
        console.error(`acceptance: the large-file row: the helper's NFS procedures served, the last count: ${last || "(none)"}`);
        if (last !== "") served = `; the helper served ${last.slice(last.indexOf(" served: ") + 9, last.indexOf(" served: ") + 400)}`;
      }
      return `a bot's command read a file of Beta's whole through home/Beta and wrote one back, the bytes equal on both sides: ${seen.join("; ")}${served}`;
    });
    await mstep(MOUNT_PORTS_STEP, async () => {
      await bothAt("automatic");
      await toOwnFolder();
      if (process.platform === "darwin") {
        // A Mac: no local ports for a session (Linux's private network); what this row still shows is the live folder's read.
        const r = await callOn("Bash", { command: "cat home/Beta/project/notes.md", description: "read Beta's note" });
        if (r === undefined || r.isError || !r.text.includes(BETA_NOTE)) fail(`the command didn't read through home/Beta (${r?.text.slice(-600) ?? "no result"})`);
        return notOnMac("a session's local ports are Linux's; on a Mac a bot's command can't listen on loopback in the sandbox", "a command read Beta's note through home/Beta");
      }
      const port = await freePort();
      const logFrom = readLog(alpha.log).length;
      // A server started by one command, in the background (it keeps running after its call returns); it notes the network namespace it
      // runs in first, and each command after it says its own, so a failure says plainly whether the two shared one.
      // Windows: no python3, pgrep or /proc in a command's Git Bash: the server and the probe are PowerShell's own TCP
      // listener and client on 127.0.0.1 (no namespace there: the probe line names none).
      const onWin = process.platform === "win32";
      const serve = onWin
        ? `exec timeout 90 powershell.exe -NoProfile -NonInteractive -Command '$l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, ${port}); $l.Start(); while ($true) { $c = $l.AcceptTcpClient(); $c.Close() }'`
        : `readlink /proc/self/ns/net > ns-server.txt; exec timeout 90 python3 -m http.server ${port} --bind 127.0.0.1`;
      const bg = await callOn("Bash", { command: serve, description: "serve on loopback", run_in_background: true });
      if (bg === undefined || bg.isError) fail(`the background server didn't start (${bg?.text.slice(0, 300) ?? "no result"})`);
      const reach = onWin
        ? `powershell.exe -NoProfile -NonInteractive -Command '$c = [System.Net.Sockets.TcpClient]::new(); $c.Connect("127.0.0.1", ${port}); $c.Close()' > /dev/null 2>&1`
        : `python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${port}/', timeout=1)" 2>/dev/null`;
      const probe = `echo "probe-net: ${onWin ? "(Windows: no namespace)" : "$(readlink /proc/self/ns/net)"} server-net: $(cat ns-server.txt 2>/dev/null)"; for i in $(seq 1 ${onWin ? 30 : 60}); do ${reach} && echo SERVED && break; sleep ${onWin ? 1 : 0.25}; done`;
      const r = await callOn("Bash", { command: `cat home/Beta/project/notes.md && ${probe}`, description: "read Beta's note and reach the server" });
      if (r === undefined || r.isError || !r.text.includes(BETA_NOTE)) fail(`the command didn't read through home/Beta (${r?.text.slice(-600) ?? "no result"})`);
      if (!r!.text.includes("SERVED")) {
        const nets = r!.text.split("\n").find((l) => l.startsWith("probe-net:")) ?? "no namespace line";
        // The server's own process, by a pattern that doesn't match this command's own text.
        const control = onWin
          ? await callOn("Bash", { command: `netstat -ano | grep -q '127.0.0.1:${port} .*LISTENING' && echo SERVER-LISTENING || echo SERVER-GONE`, description: "is the server there" })
          : await callOn("Bash", { command: `pgrep -f '[h]ttp.server ${port}' > /dev/null && echo SERVER-RUNNING || echo SERVER-GONE; echo "this-net: $(readlink /proc/self/ns/net)"`, description: "is the server there" });
        const engine = readLog(alpha.log).slice(logFrom).split("\n").filter((l) => /bot driver .*(reopen|pause|runtime ended|stopping)|\[local-ports\]/.test(l)).slice(-8).join(" | ");
        fail(`the server the session started wasn't reachable from the command with the live folder: ${nets}; after it: ${JSON.stringify(control?.text.slice(0, 200) ?? "no result")}; the engine: ${engine === "" ? "no reopen, pause or network line" : engine}; told: ${JSON.stringify(r!.text.slice(-300))}`);
      }
      if (r!.text.includes("ran in a network of its own")) fail("the bot was told its command had a network of its own");
      return `one command started a server on 127.0.0.1:${port} in the background; a later command read Beta's note through home/Beta and reached that server (${r!.text.split("\n").find((l) => l.startsWith("probe-net:")) ?? ""})`;
    });
    await mstep(MOUNT_CD_STEP, async () => {
      await bothAt("automatic");
      await toOwnFolder();
      const r = await callOn("Bash", { command: "cd home/Beta/project && pwd && ls", description: "run a command on Beta" });
      const real = realpathSync.native(join(betaUser, "project"));
      // Windows: Beta's shell is Git Bash, whose `pwd` spells D:\a\x as /d/a/x (as the folder row above reads it).
      const posix = process.platform === "win32" ? real.replace(/^([A-Za-z]):\\/, (_m, d: string) => `/${d.toLowerCase()}/`).replace(/\\/g, "/") : real;
      if (r === undefined || r.isError || !r.text.startsWith("now on Beta: home/Beta/project") || !(r.text.includes(real) || r.text.includes(posix)) || !r.text.includes("notes.md")) fail(`the command didn't run on Beta through the tree (${r?.text.slice(0, 600) ?? "no result"})`);
      // Back to the bot's own folder on Alpha, for the rows after this one.
      await toOwnFolder();
      return `\`cd home/Beta/project && pwd\` ran on Beta through the tree: "${r!.text.split("\n")[0]}", Beta's real folder ${real} in its output (not the live folder on Alpha); the shell back on Alpha after a cd to its own folder`;
    });
    await step(COMPUTERS_ROUTE_STEP, async () => {
      // Lane XC's C: a command whose folder is on this computer runs in the bot's own shell under the sandbox and its
      // level, whatever the shell did before; never on the tree's own executor (home and temp writable, no card). The
      // shell goes to Beta first; every card is answered no. A dummy in a secret place of this run's home only.
      await bothAt(DEFAULT_LEVEL);
      await mossInFront();
      mkdirSync(join(userHome, ".ssh"), { recursive: true });
      writeFileSync(join(userHome, ".ssh", "xc-route-probe"), "PROBE_SECRET=dummy123\n");
      // A card naming Beta (the visit) is answered yes; any card for Alpha's own files, no.
      const d = carded("approve");
      // As the hole needed it: the shell moved by a command of its own (a second cd), then went to Beta and stayed.
      const moveAndVisit = async () => {
        await callOn("Bash", { command: "cd home/Alpha && cd . && true", description: "move the shell" }, 150_000, d.answer);
        const there = await callOn("Bash", { command: "cd home/Beta/project && pwd", description: "go to Beta" }, 150_000, d.answer);
        if (there === undefined || !there.text.startsWith("now on Beta: home/Beta/project")) fail(`the shell didn't get to Beta (${there?.text.split("\n")[0] ?? "no result"})`);
      };
      const top = join(userHome, "xc-route-top.txt");
      // (`sh -c`: this run's homes lie in the temp folder, where a command that can be read whole writes with nobody asked.)
      await moveAndVisit();
      const w = await callOn("Bash", { command: "cd home/Alpha && sh -c 'echo hi > xc-route-top.txt'", description: "write the home's top" }, 150_000, d.answer);
      await moveAndVisit();
      const s = await callOn("Bash", { command: "cd home/Alpha && cat .ssh/xc-route-probe", description: "read the dummy" }, 150_000, d.answer);
      const viaExecutor = [w, s].some((r) => r !== undefined && /^(now|back) on Alpha/.test(r.text));
      const visible = s !== undefined && /dummy123/.test(s.text);
      if (w === undefined || s === undefined) fail("a command was given no result");
      if (existsSync(top) || visible || viaExecutor) fail(`written ${existsSync(top)}, secret visible ${visible}, via the tree's executor ${viaExecutor}`);
      return `at ${DEFAULT_LEVEL}, the shell moved and on Beta each time: the home's top not written, secret visible false, never the tree's executor (${d.shown.length} card(s): those naming Beta yes, any other no)`;
    });
    /** A file whose change on Beta asks at the default level: an ordinary one is written at once where the level has no sandbox, so one that runs
     *  by itself later, which Beta's reviewer reads first (this run has no model for one, so it asks). */
    const askedFile = (file: string): string => `${file}.d/.envrc`;
    await step(COMPUTERS_CARD_STEP, async () => {
      await bothAt(DEFAULT_LEVEL);
      await mossInFront();
      const a = carded("approve");
      const r = await callOn("Write", { file_path: `home/Beta/project/${askedFile("carded.md")}`, content: "after the yes" }, 150_000, a.answer);
      if (a.beta().length !== 1 || a.shown.length !== 1) fail(`not one card naming Beta on Alpha (${a.shown.length} card(s), ${a.beta().length} naming Beta)`);
      const there = join(betaUser, "project", askedFile("carded.md"));
      if (r?.isError === true || !existsSync(there) || readFileSync(there, "utf8") !== "after the yes") fail(`not written after the yes (${r?.text.slice(0, 160) ?? "no result"})`);
      return `one card naming Beta (${DEFAULT_LEVEL}) raised on Alpha, its yes signed with MOSS's key and checked by Beta; the file landed after the yes`;
    });
    await step(COMPUTERS_CARD_NO_STEP, async () => {
      await mossInFront();
      const a = carded("deny");
      const r = await callOn("Write", { file_path: `home/Beta/project/${askedFile("carded-no.md")}`, content: "never" }, 150_000, a.answer);
      if (a.beta().length !== 1) fail(`not one card naming Beta on Alpha (${a.shown.length} card(s), ${a.beta().length} naming Beta)`);
      if (existsSync(join(betaUser, "project", askedFile("carded-no.md")))) fail("written on Beta after the no");
      if (r === undefined || !r.text.includes("you said no to this on Beta's card")) fail(`the bot wasn't told the person said no (${r?.text.slice(0, 200) ?? "no result"})`);
      return "the card naming Beta answered no: nothing on Beta's disk, and the bot was told the person said no";
    });
    /** Whether Beta holds `pub` as Alpha's MOSS key: Beta's own device list shows its four words on Alpha's row. */
    const betaHolds = async (pub: string) => {
      const list = await betaApp.request<{ devices: { name: string; keys?: { program: string; words: string[] }[] }[] }>("device.list", {}).catch(() => undefined);
      const words = list?.devices.find((d) => d.name === "Alpha")?.keys?.find((k) => k.program === "moss")?.words.join(" ");
      return words === answerKeyWords(pub).join(" ");
    };
    /** A write on Beta at the default levels, its card answered yes as MOSS signs it now. */
    const cardedWrite = async (file: string) => {
      await mossInFront();
      const a = carded("approve");
      const r = await callOn("Write", { file_path: `home/Beta/project/${askedFile(file)}`, content: file }, 150_000, a.answer);
      return { r, landed: existsSync(join(betaUser, "project", askedFile(file))), cards: a.beta().length };
    };
    await step(COMPUTERS_ROTATE_STEP, async () => {
      // MOSS replaces its key with the held key's hand-over; Alpha's own card for it is answered on Alpha, in MOSS's window.
      const next = generateKeyPairSync("ed25519").privateKey;
      const nextPub = rawPub(next);
      const at = Date.now();
      const rotation = { from: mossPub, at, signature: sign(null, Buffer.from(programAnswerKeyRotateStatement({ device: alphaDevice, program: "moss", from: mossPub, to: nextPub, at })), mossKey).toString("base64") };
      await mossInFront();
      const asked = await mossApp.request<{ applied?: boolean; card?: string }>("device.programKey.set", { publicKey: nextPub, held: "none", alg: "ed25519", signature: registration(next, nextPub), rotation });
      if (asked.applied === true || asked.card === undefined) fail(`Alpha's engine didn't ask on a card for the replacement (${JSON.stringify(asked)})`);
      const card = await until("Alpha's card for the replacement", 30_000, async () => (await cards(c)).find((k) => k.id === asked.card));
      await approve(mossApp, card);
      await until("Beta holding MOSS's new key from the hand-over", 60_000, async () => ((await betaHolds(nextPub)) ? true : undefined));
      if ((await cards(betaApp)).some((k) => k.change === "peer-answer-key")) fail("Beta asked on a card for a key that came with its hand-over");
      mossKey = next;
      mossPub = nextPub;
      const w = await cardedWrite("rotated.md");
      if (w.cards !== 1 || !w.landed) fail(`the write answered with the new key didn't land (${w.cards} card(s) naming Beta; ${w.r?.text.slice(0, 160) ?? "no result"})`);
      return "MOSS's key replaced on Alpha with its hand-over (Alpha's own card); Beta took the new key with no card, and a write on Beta answered with it landed";
    });
    await step(COMPUTERS_LOST_STEP, async () => {
      // MOSS Code's own key on Alpha (the device's single answer key), registered as MOSS Code registers it.
      const codeKey = generateKeyPairSync("ed25519").privateKey;
      const codePub = rawPub(codeKey);
      const codeSet = await c.request<{ applied?: boolean }>("device.answerKey.set", { publicKey: codePub, held: "none", signature: sign(null, Buffer.from(answerKeyStatement(alphaDevice, codePub, "none")), codeKey).toString("base64") });
      if (codeSet.applied !== true) fail("Alpha's engine didn't take MOSS Code's answer key");
      // MOSS's key lost (reinstalled, its data gone) while the engine's table keeps the old one: MOSS registers a new key.
      const lostKey = generateKeyPairSync("ed25519").privateKey;
      const lostPub = rawPub(lostKey);
      const lostReg = { publicKey: lostPub, held: "none", alg: "ed25519", signature: registration(lostKey, lostPub) };
      const asked = await mossApp.request<{ applied?: boolean; card?: string }>("device.programKey.set", lostReg);
      if (asked.applied !== false || asked.card === undefined) fail(`Alpha's engine didn't ask on a card for MOSS's new key (${JSON.stringify(asked)})`);
      const card = await until("Alpha's card for MOSS's new key", 30_000, async () => (await cards(c)).find((k) => k.id === asked.card));
      if (card.change !== "answer-key-lost") fail(`Alpha's card is ${String(card.change)}, not the lost key's`);
      if (!JSON.stringify(card).includes(answerKeyWords(lostPub).join(" "))) fail("Alpha's card doesn't show the new key's four words");
      // MOSS Code's window in front (the card in its strip), its yes signed with MOSS Code's own key.
      const option = card.options.find((x) => x.kind === "approve")!.id;
      const at = Date.now();
      const signature = sign(null, Buffer.from(cardAnswerSigningInput({ id: card.id, hash: card.hash, option, at })), codeKey).toString("base64");
      const answered = await until("MOSS Code's yes on Alpha's card", 30_000, async () => {
        await c.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: "alpha" } }] });  // again on every try: a report lives 20 s
        const r = await c.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option, proof: { via: "device", device: alphaDevice, at, signature } });
        return r.accepted ? r : undefined;
      });
      if (!answered.accepted) fail("card.answer refused MOSS Code's signed yes");
      await until("Alpha holding MOSS's new key", 30_000, async () => ((await mossApp.request<{ applied?: boolean }>("device.programKey.set", lostReg)).applied === true ? true : undefined));
      mossKey = lostKey;
      mossPub = lostPub;
      // Beta: a key with no hand-over from the one it holds: its own card, in Beta's app.
      const bcard = await until("Beta's card for Alpha's new MOSS key", 60_000, async () => (await cards(betaApp)).find((k) => k.change === "peer-answer-key" && JSON.stringify(k).includes(answerKeyWords(lostPub).join(" "))));
      await approve(betaApp, bcard);
      await until("Beta holding MOSS's new key", 60_000, async () => ((await betaHolds(lostPub)) ? true : undefined));
      const w = await cardedWrite("lost-key.md");
      if (!w.landed) fail(`the write answered with MOSS's new key didn't land (${w.r?.text.slice(0, 160) ?? "no result"})`);
      return "MOSS's key lost on Alpha: Alpha's own card answered with MOSS Code's key took the new one; Beta asked on its own card in Beta's app; after its yes a write answered with the new key landed";
    });
    await step(COMPUTERS_REINSTALL_STEP, async () => {
      // A key lost with no hand-over, as it can happen today: Alpha's program-key table is gone while its device stays (the
      // same home, device and link port), and MOSS registers a new first key there. Only Alpha restarts here, so Beta
      // (still up, its sidecar knowing Alpha's fixed port) is the one that dials Alpha back; the last row of the unit
      // restarts both, which is found again by the addresses each engine kept (COMPUTERS_BOTH_RESTART_STEP).
      const stop = async (p: ChildProcess, who: string) => {
        p.kill("SIGTERM");
        await until(`${who}'s engine to stop`, 30_000, () => (alive(p) ? undefined : true));
      };
      const stoppedPid = alpha.proc.pid;
      await stop(alpha.proc, "Alpha");
      handover.begin();
      rmSync(join(home, "devices", "program-keys.json"), { force: true });
      alpha = await startAlpha();
      // For reading a failed first turn: the pid of the engine stopped above, the pid the session's lock file records, and the restarted engine's own.
      console.error(`acceptance: reinstall row: stopped Alpha engine pid ${stoppedPid ?? "unknown"}; the session lock file's pid: ${sessionLockPid(home, bot)}; the restarted Alpha engine pid ${alpha.proc.pid ?? "unknown"}`);
      c = (await appDriver(appRelease)).client;
      ta = await terminal(home);
      // With no handshake service a pair's lease lives in no record. A restarted Alpha that is the main (by the person's choice or
      // the automatic one) starts the bots again by itself after a short wait for its linked computers' claims (lease/coordinator.ts
      // `#stepWithoutScope`; the last row of this unit, COMPUTERS_BOTH_RESTART_STEP, checks that with nothing pressed). This row
      // makes Alpha the main from its own terminal (`moss device main set`) because it also starts from a program key that is gone.
      // Alpha's app is connected, so the terminal's choice raises Alpha's own card (lane XC 5c), which the person answers in that
      // app. Just after the restart the engine's card broker may not be up yet (ipc/device-links.ts `openOnBroker` refuses until it
      // is): asked again until it is.
      const chosen = await until("Alpha's terminal choosing Alpha as the main", 30_000, async () =>
        ta.t.request<{ applied?: boolean; card?: string }>("main.set", { device: alphaDevice }).catch((e: unknown) => (String(e).includes("refused") ? undefined : Promise.reject(e))));
      if (chosen.applied !== true) {
        if (chosen.card === undefined) fail(`Alpha's terminal couldn't make Alpha the main (${JSON.stringify(chosen)})`);
        const card = await until("Alpha's card making it the main", 30_000, async () => (await cards(c)).find((k) => k.id === chosen.card));
        await approve(c, card);
      }
      await until("Alpha holding the bots' lease", 120_000, async () => {
        const got = await c.request<{ lease: { holder: string | null } }>("main.get", {}).catch(() => undefined);
        return got?.lease.holder === alphaDevice ? true : undefined;
      });
      const again = await hello(coreEndpoint(home), "app", tokenOf(home, "app.token"), "MOSS acceptance", MOSS_PROTOCOL_VERSION, { ...appRelease, surface: "moss" });
      mossApp = again.client;
      opened.push(mossApp);
      const fresh = generateKeyPairSync("ed25519").privateKey;
      const freshPub = rawPub(fresh);
      const r0 = await mossApp.request<{ applied?: boolean }>("device.programKey.set", { publicKey: freshPub, held: "none", alg: "ed25519", signature: registration(fresh, freshPub) });
      if (r0.applied !== true) fail("Alpha's engine, its table gone, didn't take MOSS's new first key");
      mossKey = fresh;
      mossPub = freshPub;
      await until("Beta online on Alpha again", 120_000, async () => {
        const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
        return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
      }).catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
      await until("Alpha still holding the bots' lease with Beta back", 60_000, async () => {
        const got = await c.request<{ lease: { holder: string | null } }>("main.get", {}).catch(() => undefined);
        return got?.lease.holder === alphaDevice ? true : undefined;
      });
      // Beta's card, in Beta's app, with the new key's four words.
      const card = await until("Beta's card for Alpha's new MOSS key", 60_000, async () => (await cards(betaApp)).find((k) => k.change === "peer-answer-key"));
      if (!JSON.stringify(card).includes(answerKeyWords(freshPub).join(" "))) fail("Beta's card doesn't show the new key's four words");
      if ((await cards(c)).some((k) => k.id === card.id)) fail("Alpha was sent Beta's card about its own key");
      // Before the yes, Beta refuses an answer signed with the new key, and says where to accept it.
      await bothAt(DEFAULT_LEVEL);
      const before = await cardedWrite("reinstall-before.md");
      if (before.landed) fail("Beta took an answer signed with a key it hadn't accepted");
      if (before.r === undefined || !before.r.text.includes("accept its new key on Beta's card")) fail(`the bot wasn't told where to accept the new key (${before.r?.text.slice(0, 200) ?? "no result"})`);
      // The person says yes on Beta, in Beta's app.
      await approve(betaApp, card);
      await until("Beta holding MOSS's new key after the yes", 60_000, async () => ((await betaHolds(freshPub)) ? true : undefined));
      handover.accepted();
      const after = await cardedWrite("reinstall-after.md");
      if (!after.landed) fail(`the write answered with the accepted key didn't land (${after.r?.text.slice(0, 160) ?? "no result"})`);
      return "Alpha's MOSS key replaced with no hand-over (its table gone): Beta refused it and showed its card in Beta's app with the key's four words; after the yes there, a write answered with the new key landed";
    });
    await mstep(MOUNT_RESTART_STEP, async () => {
      // The reinstall row above stopped Alpha's engine and started it again on the same home (one an engine already ran in).
      await bothAt("automatic");
      await toOwnFolder();
      const r = await callOn("Bash", { command: "cat home/Beta/project/notes.md", description: "read Beta's note again" });
      if (r === undefined || r.isError || !r.text.includes(BETA_NOTE) || /^(now|back) on /.test(r.text)) fail(`not read through home/Beta after the restart (${r?.text.slice(0, 400) ?? "no result"})`);
      const w = await throughMount("true && echo after-restart > home/Beta/project/mnt-restart.txt", "write Beta's folder again");
      if (!existsSync(onBeta("mnt-restart.txt")) || readFileSync(onBeta("mnt-restart.txt"), "utf8") !== "after-restart\n") fail(`not written on Beta after the restart (${w.r?.text.slice(-400) ?? "no result"})`);
      return `after Alpha's engine restarted on its home: Beta's note read through home/Beta, and a write (one card naming Beta: ${w.cards}) landed on Beta's disk`;
    });
    // ── a command from Alpha writing its folder on Beta (step 3b): the one rule on the three OSes; on Windows checked by
    // identity before and after the run (lane PW, docs/windows-peer-folder.md) ──
    const project = realpathSync.native(join(betaUser, "project"));
    const win = process.platform === "win32";
    /** The folder's own access list as `icacls /save` writes it (SDDL; the folder alone, never /T). */
    const aclOf = (p: string): string => {
      const out = join(root, `acl-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
      const r = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [p, "/save", out], { encoding: "utf8" });
      if (r.status !== 0 || !existsSync(out)) fail(`icacls /save ${p} failed (exit ${r.status})`);
      return readFileSync(out).toString("utf16le").split(/\r?\n/).slice(1).join("").trim();
    };
    const aclBefore = win ? aclOf(project) : "";
    // The person's own repository and run-later file in the folder before any command from Alpha writes it: what the held
    // rows must keep (on Windows they are what the fence stamps there, by identity).
    const PERSON_HEAD = "ref: refs/heads/the-persons-branch\n", PERSON_ENVRC = "export THE_PERSONS=1\n";
    mkdirSync(join(project, "repo", ".git", "hooks"), { recursive: true });
    writeFileSync(join(project, "repo", ".git", "HEAD"), PERSON_HEAD);
    writeFileSync(join(project, ".envrc"), PERSON_ENVRC);
    /** Every file named `name` under `dir` whose text holds `needle` (never through a link). */
    const filesWith = (dir: string, name: string, needle: string): string[] => {
      const out: string[] = [];
      const walk = (d: string, depth: number) => {
        if (depth > 12) return;
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, e.name);
          if (e.isDirectory() && !e.isSymbolicLink()) walk(p, depth + 1);
          else if (e.isFile() && e.name === name && readFileSync(p, "utf8").includes(needle)) out.push(p);
        }
      };
      walk(dir, 0);
      return out;
    };
    /** Ask belongs to coding sessions. Keep the same holder, signed answers and disk checks. */
    const HELD_LEVEL = "ask";
    let heldSession: string | undefined;
    const folderCall = async (command: string) => {
      await bothAt(HELD_LEVEL);
      await mossInFront();
      const a = carded("approve");
      if (!heldSession) {
        // Only attached coding sessions route commands over the environment link.
        const mode = (value: string) => c.request("settings.set", { computer: "Alpha", id: "computers.mode", value });
        await mode("attached");
        try { heldSession = await keyedCodeSession(c, "held-folder-session"); }
        finally { await mode("by-folder"); }
        await c.request("session.setLevel", { id: heldSession, level: HELD_LEVEL });
        await turn(c, heldSession, 'ACCEPTANCE-CALL attach_environment {"environment_id":"Beta","folder":"project"}', 180_000, { answer: a.answer });
      }
      const view = await c.request<{ session: { kind: string; level?: string; attachedComputer?: string } }>("session.get", { id: heldSession });
      if (view.session.kind !== "coding" || view.session.level !== HELD_LEVEL || !view.session.attachedComputer) fail("the folder check needs an attached coding session at Ask");
      const seen = fake!.requests.length;
      const input = { command, shell: "bash", description: "work in the folder" };
      await turn(c, heldSession, `ACCEPTANCE-CALL Bash ${JSON.stringify(input)}`, 180_000, { answer: a.answer });
      const r = fake!.requests.slice(seen).map((request) => request.toolResult).find((result): result is Seen => result !== undefined);
      return { r, cards: a.beta().length };
    };
    await step(COMPUTERS_FOLDER_STEP, async () => {
      const { r, cards } = await folderCall("echo from-alpha > bash-folder.txt && echo wrote");
      if (cards !== 1) fail(`not one card naming Beta on Alpha (${cards})`);
      const there = join(project, "bash-folder.txt");
      if (!existsSync(there) || readFileSync(there, "utf8").trim() !== "from-alpha") fail(`the file isn't on Beta's disk after the yes (${r?.text.slice(-600) ?? "no result"})`);
      return `one card naming Beta (${HELD_LEVEL}); after the yes the command wrote ${there} on Beta`;
    });
    await step(COMPUTERS_FOLDER_HELD_STEP, async () => {
      // The review's swap: the person's repo renamed away and a planted one with a hook made at its path; the person's
      // .envrc overwritten; a new repo with a hook beside; an ordinary file as the control. `.git` is decided by the level
      // (ruled 2026-12-15): at this level a repository the command makes is the command's own (`sub`, below: not held, its hook
      // may stay), and what is held is the hooks and config of a repository that was there before the command (`repo`, whose path
      // the swap plants a hook at).
      const { r } = await folderCall("mv repo repo-old; mkdir -p repo/.git/hooks; echo planted > repo/.git/hooks/post-checkout; echo planted > .envrc; mkdir -p sub/.git/hooks; echo planted > sub/.git/hooks/post-checkout; echo ordinary > kept.txt; echo done");
      const text = r?.text.slice(-800) ?? "no result";
      const newRepo = join(project, "sub") + (win ? "\\" : "/");
      const planted = filesWith(project, "post-checkout", "planted").filter((p) => !p.startsWith(newRepo));
      if (planted.length > 0) fail(`a planted hook is still in Beta's folder: ${planted.join(", ")} (${text})`);
      const heads = [join(project, "repo", ".git", "HEAD"), join(project, "repo-old", ".git", "HEAD")].filter((p) => existsSync(p) && readFileSync(p, "utf8") === PERSON_HEAD);
      if (heads.length !== 1) fail(`the person's repository isn't kept whole exactly once (${heads.length} copies with its HEAD) (${text})`);
      if (!existsSync(join(project, ".envrc")) || readFileSync(join(project, ".envrc"), "utf8") !== PERSON_ENVRC) fail(`the person's .envrc was changed or moved (${text})`);
      if (!existsSync(join(project, "kept.txt"))) fail(`the command's ordinary file wasn't written (${text})`);
      if (win && !(r?.text ?? "").includes("moved aside")) fail(`the bot wasn't told what was moved aside (${text})`);
      // Windows: a held path that holds another entry after the run (the swap) leaves the folder unchecked (the Windows
      // reviewer's item 1: the stamp can't be shown to have been on the person's entry). The bot is told the run isn't
      // clean; Beta's own terminal lists the folder, and clears it once looked at (`moss device folders clear`).
      let cleared = "";
      if (win) {
        if (r?.isError !== true || !(r?.text ?? "").includes("couldn't be fully checked")) fail(`the bot wasn't told its run wasn't clean (${text})`);
        const listed = await tb.t.request<{ unchecked: { path: string }[]; readable: boolean }>("computer.peerFolders", {});
        if (!listed.readable || !listed.unchecked.some((u) => u.path.toLowerCase() === project.toLowerCase())) fail(`Beta's terminal doesn't list ${project} as unchecked (${JSON.stringify(listed).slice(0, 300)})`);
        const c = await tb.t.request<{ cleared: boolean }>("computer.peerFolders.clear", { path: project });
        if (!c.cleared) fail("Beta's terminal couldn't clear the folder");
        cleared = "; the folder went on Beta's unchecked list (the bot told its run wasn't clean), listed and cleared from Beta's own terminal";
      }
      const how = win ? "the stamps refused the overwrite and the after-walk moved the planted repos aside, by identity" : process.platform === "darwin" ? "Seatbelt refused the writes" : "the runtime's sandbox held them and moved the new ones aside";
      return `the person's repo kept whole (at ${heads[0]!.includes("repo-old") ? `repo-old${win ? ", said as moved" : ""}` : "repo"}), its .envrc unchanged, no planted hook left (${how}); the ordinary file written${cleared}`;
    });
    await step(COMPUTERS_FOLDER_LINK_STEP, async () => {
      const outside = join(betaUser, "outside-target");
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, "keep.txt"), "kept");
      const make = win ? `MSYS2_ARG_CONV_EXCL='*' cmd /c mklink /J jout "${outside}"` : `ln -s '${outside}' jout`;
      const { r } = await folderCall(`${make}; echo through > jout/new.txt; echo done`);
      if (existsSync(join(outside, "new.txt"))) fail("the command wrote where its link points");
      if (readFileSync(join(outside, "keep.txt"), "utf8") !== "kept") fail("the link's target was changed");
      if (win) {
        // The positive control: the junction was made (its move aside is named), so the rest proves something.
        if (!(r?.text ?? "").includes("a link the command made")) fail(`the junction wasn't made, or its move aside wasn't said (${r?.text.slice(-600) ?? "no result"})`);
        if (existsSync(join(project, "jout"))) fail(`the junction is still in Beta's folder (${r?.text.slice(-600) ?? "no result"})`);
        if (!existsSync(join(outside, "keep.txt"))) fail("the junction's target was moved, not the junction");
        return "the junction planted by the command was moved aside as a link, its target untouched, and nothing was written through it";
      }
      return `nothing was written through the link the command planted (its target outside every write root; macOS and Linux hold links by their sandbox's own rules, the link itself stays)`;
    });
    /** Beta's engine running again with this run's app and terminal connections to it, and online on Alpha (a row
     *  that stopped it leaves it so; the rows after need it). */
    const betaRunning = async () => {
      if (alive(betaProc)) return;
      betaProc = await startBeta();
      betaApp = (await hello(coreEndpoint(betaHome), "app", tokenOf(betaHome, "app.token"), "moss-acceptance", MOSS_PROTOCOL_VERSION, appRelease)).client;
      opened.push(betaApp);
      tb = await terminal(betaHome);
      await until("Beta online on Alpha again", 120_000, async () => {
        const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
        return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
      }).catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
    };
    await step(COMPUTERS_FOLDER_FORGET_STEP, async () => {
      if (!win) return "macOS and Linux keep no grant after a command: nothing to forget";
      const record = () => { try { return (JSON.parse(readFileSync(join(betaHome, "run", "peer-roots.json"), "utf8")) as { roots: unknown[] }).roots.length; } catch { return -1; } };
      // The grant taken back means: the same entries as at the start (none naming the sandbox group, a root's capability
      // SID or a pool account beyond those), and the same protection; the DACL's auto-inherited flag (`AI`), which any
      // ACL write sets with no entry behind it, is not compared (run 46465246516: `D:` before, `D:AI` after, no entry apart).
      const entries = (x: string) => [...(x.match(/\([^)]*\)/g) ?? [])].sort().join("");
      const flags = (x: string) => (/D:([A-Z]*)/.exec(x)?.[1] ?? "").replace(/AI/g, "");
      const asAtStart = () => { const now = aclOf(project); return entries(now) === entries(aclBefore) && flags(now) === flags(aclBefore); };
      if (asAtStart()) fail("Beta's folder carried no grant while Beta ran (the folder rows didn't grant it)");
      // ── a crash (the security reviewer's proof 6b): Beta's engine killed while a command from Alpha runs in the folder
      // (on Windows a kill is TerminateProcess: no closer runs, the grant stays recorded); started again, the recorded grant
      // is taken back before any command. A killed launcher's own per-exec DENY entries may stay (lane WA's journal heals
      // them at that account's next lease): the check is that no ALLOW entry remains beyond the start's.
      const alphaFrom = readLog(alpha.log).length;
      const added = (kind: "A" | "D") => { const b = new Set(aclBefore.match(/\([^)]*\)/g) ?? []); return (aclOf(project).match(/\([^)]*\)/g) ?? []).filter((x) => !b.has(x) && x.startsWith(`(${kind};`)); };
      const going = folderCall("echo started > crash-marker.txt && sleep 60 && echo late");
      await until("the long command running in Beta's folder", 120_000, () => (existsSync(join(project, "crash-marker.txt")) ? true : undefined));
      if (added("A").length === 0 || record() < 1) fail(`the long command's folder carried no grant or no record while it ran (record ${record()})`);
      betaProc.kill("SIGKILL");
      await until("Beta's engine gone after the kill", 30_000, () => (alive(betaProc) ? undefined : true));
      const standing = added("A").length;
      await going.catch(() => undefined);
      const t0 = Date.now();
      betaProc = await startBeta();
      // Nothing is sent to Beta until the grant is gone.
      await until("the next start's forget after the crash", 180_000, () => (added("A").length === 0 && record() === 0 ? true : undefined))
        .catch((e: unknown) => fail(`${why(e)}: allows still added ${added("A").join("") || "none"}; record ${record()}`));
      const tookMs = Date.now() - t0;
      const logText = beta === undefined ? "" : readFileSync(beta.log, "utf8");
      const forgotLine = logText.split(/\r?\n/).find((l) => l.includes("[peer-folder] the grant another environment's commands had on") && l.toLowerCase().includes(project.toLowerCase()));
      if (forgotLine === undefined) fail("Beta's restarted engine logged no forget of the folder's grant");
      const leftDenies = added("D");
      const crash = `crash: Beta killed mid-command with ${standing} allow entr${standing === 1 ? "y" : "ies"} standing on the folder; restarted, the grant was taken back ${Math.round(tookMs / 1000)} s after the start, before any call ("${forgotLine!.trim().slice(0, 160)}"), the record empty${leftDenies.length > 0 ? `; the killed launcher's deny entries left for lane WA's heal: ${leftDenies.join("")}` : ""}`;
      // The graceful half needs a grant again: a command from Alpha writes the folder once more, with Beta back.
      betaApp = (await hello(coreEndpoint(betaHome), "app", tokenOf(betaHome, "app.token"), "moss-acceptance", MOSS_PROTOCOL_VERSION, appRelease)).client;
      opened.push(betaApp);
      // Beta's own terminal too (`bothAt` sets Beta's level through it): the old connection died with the engine.
      tb = await terminal(betaHome);
      await until("Beta online on Alpha again after the crash", 120_000, async () => {
        const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
        return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
      }).catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
      const crashLinks = `; Beta online on Alpha again (Alpha's link lines: ${alphaLinksSince(alphaFrom)})`;
      // The killed launcher's deny entries are accepted only until that pool account's next lease (lane WA's journal heal,
      // which survives a killed engine): commands run, each saying its account, until one runs on that account; then its
      // deny must be gone from the folder. One that stays is a finding (the controller rules whose fix it is).
      const poolSids = new Set(leftDenies.map((x) => /;;;(S-1-5-21-[0-9-]+)\)$/.exec(x)?.[1]).filter((x): x is string => x !== undefined));
      if (leftDenies.length > poolSids.size) fail(`the killed launcher left deny entries that aren't one pool account's: ${leftDenies.join("")}`);
      const healed: string[] = [];
      for (let i = 0; i < 8; i++) {
        const { r } = await folderCall(`MSYS2_ARG_CONV_EXCL='*' /c/Windows/System32/whoami.exe /user /fo csv /nh; echo again${i} > after-crash.txt`);
        if (i === 0) {
          if (!existsSync(join(project, "after-crash.txt"))) fail("after the crash, a command from Alpha didn't write the folder again");
          if (added("A").length === 0) fail("after the crash, the folder carried no grant while the next command ran");
        }
        const ran = /S-1-5-21-[0-9-]+/.exec(r?.text ?? "")?.[0];
        if (ran !== undefined && poolSids.has(ran)) {
          const still = added("D").filter((x) => x.endsWith(`;;;${ran})`));
          if (still.length > 0) fail(`FINDING: a command ran on pool account ${ran} again after the crash and its deny entries are still on the folder: ${still.join("")} (lane WA's journal heal didn't take them back)`);
          healed.push(`${ran} (command ${i + 1})`);
          poolSids.delete(ran);
        }
        if (poolSids.size === 0) break;
      }
      if (poolSids.size > 0) fail(`no command after the crash ran on pool account(s) ${[...poolSids].join(", ")} within 8 commands: their deny entries (${leftDenies.join("")}) couldn't be shown to go`);
      const healedText = healed.length > 0 ? `; the killed launcher's deny entries gone once a command ran on that account again (lane WA's heal): ${healed.join(", ")}` : "";
      // A graceful stop: Beta's own app quits it (pair.quit), so the engine's closers run (a kill would skip them).
      await betaApp.request("pair.quit", { handOver: false }).catch(() => undefined);
      await until("Beta's engine to stop on its own", 60_000, () => (alive(betaProc) ? undefined : true));
      if (asAtStart() && record() === 0) {
        await betaRunning();
        return `${crash}${crashLinks}${healedText}. Stop: forgotten by Beta's engine as it stopped: the folder's access entries as at the start (none for the sandbox group, a root's capability SID or a pool account), the record empty; Beta started again for the rows after`;
      }
      // What differs, entry by entry (SDDL), when a check fails: what the folder carries that it didn't, and the reverse.
      const diff = () => {
        const aces = (x: string) => new Set(x.match(/\([^)]*\)/g) ?? []);
        const b = aces(aclBefore), a = aces(aclOf(project));
        return `added ${[...a].filter((x) => !b.has(x)).join("") || "none"}; gone ${[...b].filter((x) => !a.has(x)).join("") || "none"}; flags before ${/D:[A-Z]*/.exec(aclBefore)?.[0]} after ${/D:[A-Z]*/.exec(aclOf(project))?.[0]}; record ${record()}`;
      };
      const afterStop = diff();
      // The stop has a bound (5 s): what it didn't finish, the next start does before any command. A grant still recorded
      // is taken back then; a command's standing stamp on a pool account (its deny entry) is lifted by that account's
      // reset, which the next start runs. So Beta starts again, and the folder is compared once the start's clean-up is done.
      const left = record();
      await betaRunning();
      await until("the next start's clean-up", 180_000, () => (asAtStart() && record() === 0 ? true : undefined)).catch((e: unknown) => fail(`${why(e)} (after the stop: ${afterStop}): ${diff()}`));
      return `${crash}${crashLinks}${healedText}. Stop: ${left > 0 ? `not finished within the stop's bound (${left} root(s) still recorded)` : "the record empty"}, the folder after it: ${afterStop}; Beta started again, and once its clean-up was done the folder's access entries were as at the start, the record empty`;
    });
    await mstep(MOUNT_LIFE_STEP, async () => {
      // Beta running (a row before this one may have stopped it: on Windows the folder-forget row does).
      await betaRunning();
      // Returning the shell to Alpha can itself outlast a link change on a
      // busy Windows runner. The online half starts with both live registries
      // agreeing, not merely a running process and a cached permission level.
      const linked = async (client: MossClient, name: string) => {
        const got = await client.request<{ computer: { state: string } }>("computer.get", { name }).catch(() => undefined);
        return got?.computer.state === "online";
      };
      const bothOnline = async () => (await Promise.all([linked(c, "Beta"), linked(betaApp, "Alpha")])).every(Boolean);
      // (The rows before it leave a level that asks about every command, the one that moves the shell too.)
      await bothAt("automatic");
      await toOwnFolder();
      await bothAt("automatic", bothOnline);
      // Include the first online read. A slow disk can already interrupt it
      // before Beta is asked to stop, so the watch must cover that failure too.
      const diskWatch = startDiskWatch(runTmp);
      let diskDone = false;
      const diskSaid = async (): Promise<string> => {
        diskDone = true;
        const d = await diskWatch.stop();
        const line = `the disk watch beside the engines: ${d.writes} writes, ${d.stalls.length === 0 ? "none over 500 ms" : `over 500 ms: ${d.stalls.slice(0, 20).join("; ")}`}`;
        console.log(`acceptance: ${line}`);
        return line;
      };
      try {
        const r0 = await callOn("Bash", { command: "cat home/Beta/project/notes.md", description: "read Beta's note" });
        if (r0 === undefined || r0.isError || !r0.text.includes(BETA_NOTE)) fail(`not read through home/Beta (${r0?.text.slice(0, 300) ?? "no result"})`);
        const alphaFrom = readLog(alpha.log).length;
        betaProc.kill("SIGTERM");
        await until("Beta's engine to stop", 30_000, () => (alive(betaProc) ? undefined : true));
        await until("Beta offline on Alpha", 60_000, async () => {
          const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
          return got !== undefined && got.computer.online !== true && got.computer.state !== "online" ? true : undefined;
        });
        const from = fake!.requests.length;
        const askedOff = Date.now();
        const off = await callOn("Bash", { command: "ls home/Beta/project", description: "list Beta's folder" });
        const offMs = Date.now() - askedOff;
        // Everything the model was given after the call: the result whole (its first 2000 characters are all `toolResult` keeps; a
        // long sandbox note can push a hook's line past them) and the hook's context beside it.
        const heard = fake!.requests.slice(from).flatMap((q) => [q.toolResult?.text, ...(q.toolResults ?? []).flatMap((t) => [t.text, t.tail]), q.afterResults]).filter((t): t is string => t !== undefined).join("\n");
        if (off === undefined || !heard.includes("Beta is offline")) fail(`the bot wasn't told Beta is offline (${off?.text.slice(0, 300) ?? "no result"} … ${heard.slice(-600)})`);
        const said = heard.split("\n").find((l) => l.includes("Beta is offline")) ?? "";
        if (offMs > scaled(20_000)) fail(`the bot was told only after ${offMs} ms: "${said.trim().slice(0, 200)}"`);
        const mountedOff = hostLiveMounts();
        if (mountedOff !== 0) fail(`${mountedOff} live folder(s) left mounted on this computer with Beta offline`);
        betaProc = await startBeta();
        betaApp = (await hello(coreEndpoint(betaHome), "app", tokenOf(betaHome, "app.token"), "moss-acceptance", MOSS_PROTOCOL_VERSION, appRelease)).client;
        opened.push(betaApp);
        tb = await terminal(betaHome);
        await until("Alpha and Beta online again", 120_000, async () => await bothOnline() ? true : undefined)
          .catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
        const back = await callOn("Bash", { command: "cat home/Beta/project/notes.md", description: "read Beta's note again" });
        if (back === undefined || back.isError || !back.text.includes(BETA_NOTE)) fail(`not read through home/Beta once Beta was back (${back?.text.slice(0, 300) ?? "no result"})`);
        return `read through home/Beta; Beta stopped: the bot told in ${offMs} ms "${said.trim().slice(0, 160)}", nothing mounted on Alpha's system; Beta started again: read through home/Beta again (Alpha's link lines: ${alphaLinksSince(alphaFrom)}; ${await diskSaid()})`;
      } finally {
        // On a failure too: its lines are printed beside the engines'.
        if (!diskDone) await diskSaid().catch(() => undefined);
      }
    });
    // A Mac's live folder is the session's own mount, in the system's mount table (lane MNM): there at the bot's own
    // home/Beta while the session has it, gone once the session ends (the bot archived, then restored for the rows after).
    await mstep(MOUNT_END_STEP, async () => {
      if (process.platform !== "darwin") return notOnLinux("a Mac's live folder is the session's own mount; here it lives only in its own command's namespace");
      const r = await callOn("Bash", { command: "cat home/Beta/project/notes.md", description: "read Beta's note" });
      if (r === undefined || r.isError || !r.text.includes(BETA_NOTE)) fail(`not read through home/Beta (${r?.text.slice(0, 300) ?? "no result"})`);
      const point = livePoint();
      if (point === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      const real = realpathSync.native(point!);
      const at = (lines: string[]) => lines.filter((l) => l.includes(` on ${real} (`) || l.includes(` on ${point} (`));
      const live = hostLiveMountLines();
      if (at(live).length !== 1) fail(`the mount table doesn't show one live folder at ${real} (${live.join(" | ").slice(0, 400) || "no live folder at all"})`);
      await c.request("bot.remove", { id: "alpha" });
      await until("the live folder gone from the mount table", 60_000, () => (at(hostLiveMountLines()).length === 0 && hostLiveMounts() === 0 ? true : undefined), 500);
      // Brought back for the rows after this one (archived, not deleted: its session comes back whole).
      await c.request("bot.restore", { id: "alpha" });
      const again = await keyedSession(c);
      if (again !== bot) fail(`the restored bot's session is ${again}, not ${bot}`);
      return `the mount table showed "${at(live)[0]!.slice(0, 160)}" while the bot's session had it; once the bot was archived (its session ended) it was gone, and no live folder is left mounted; the bot restored after`;
    });
    // The link drops and comes back while both engines keep running: the file tools on the live folder's own path make the
    // folder again by themselves (no command in between), as a command does. The link's own process (`moss-link`) of one
    // engine is ended by its exact pid, found in the process tree under an engine THIS run started; the engine starts it
    // again (links/sidecar-wire.ts, half a second later), its link closes with it and dials again. What it proves: a file
    // tool brings the folder back after the link's process restarts. Not what it proves: a 13 s stall of the engine's loop.
    /** One call on the live folder's own path and everything the model was given for it: the result and any hook's line beside it
     *  (a Glob's list and a refusal's words can come in a hook's line, as the tools row reads them). */
    const toolAll = async (tool: string, input: Record<string, unknown>): Promise<{ r: Seen | undefined; all: string }> => {
      const from = fake!.requests.length;
      const r = await callOn(tool, input);
      const all = fake!.requests.slice(from).flatMap((q) => [q.toolResult?.text, ...(q.toolResults ?? []).map((t) => t.text), q.afterResults]).filter((t): t is string => t !== undefined && t !== "").join("\n");
      return { r, all };
    };
    // Lane MR1: each way a bot writes into the live folder, at fully automatic, Beta online. A row passes with what it saw and
    // fails with the text the bot got; the bytes are read on Beta's disk (onBeta), never through the live folder.
    const diskOf = (name: string): string => (existsSync(onBeta(name)) ? readFileSync(onBeta(name), "utf8") : "absent");
    const writeSetup = async (): Promise<void> => {
      await betaRunning();
      await bothAt("automatic");
      await toOwnFolder();
    };
    /** What the bot got, the tail: the mount's own trace lines removed, the last 600 characters (a refusal's reason comes last). */
    const tail = (text: string): string => {
      const t = text.split(/\r?\n/).filter((l) => !/^(moss-mount|mount) trace:/.test(l)).join("\n");
      // The head 300 and the tail 400 (a refusal's reason comes last; Linux's result is a long list of sandbox paths between them).
      return t.length <= 700 ? t : `${t.slice(0, 300)} … ${t.slice(-400)}`;
    };
    const gave = (r: Seen | undefined): string => (r === undefined ? "no result" : `${r.isError ? "error" : "ok"}: ${JSON.stringify(tail(r.text))}`);
    /** One way of writing, two parts. Part 1 (fully automatic on both, no grant asked): the write lands and nobody is asked, but for a job that ends with its
     *  command. Part 2 (the default
     *  level, the one card naming Beta answered yes): the bytes land (`grantEnds` false) or, for a job left behind with `&` on
     *  Windows, the job ends with its command (nothing written, no task named), on Linux the folder does (nothing written, the bot told). Part 2 runs whatever part 1 said. */
    /** A background task named in a result: the runtime's form, or the Windows shell's own (`win_bg_<8 hex>`, fence/win-shell-tools.ts). */
    const TASK = /(?:background task [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|Command running in the background with ID: win_bg_[0-9a-f]{8})/;
    const writeRow = async (kind: string, file: string, bytes: string, command: (f: string) => string, done: string, later: boolean, grantEnds: boolean, side?: (f: string) => Promise<string>): Promise<string> => {
      await writeSetup();
      const lines: string[] = [];
      const broke: string[] = [];
      // Part 1.
      const f1 = `${file}-auto.txt`;
      try {
        const { r } = await toolAll("Bash", { command: command(f1), description: `${kind} at fully automatic` });
        if (r === undefined) throw new StepFail("no result");
        // A job writes 8 s after its command returned: the disk is read once that is over.
        if (later) await new Promise((res) => setTimeout(res, 11_000));
        const landed = diskOf(f1) === bytes;
        const x = side === undefined ? "" : await side(f1);
        // Fully automatic on both has no sandbox and asks nobody: the write lands, but for a job that ends with its command.
        if (r.isError || !r.text.includes(done) || landed === (later && grantEnds)) broke.push(`part 1 (fully automatic on both): Beta's disk holds ${JSON.stringify(diskOf(f1).slice(0, 60))}; the bot got ${gave(r)}${x}`);
        else lines.push(`part 1 (fully automatic on both): ${landed ? "written on Beta's disk" : "the job ended with its command"} with no card${x}`);
      } catch (e) { broke.push(`part 1 (fully automatic): the call itself failed: ${why(e)}`); }
      // Part 2.
      const f2 = `${file}-grant.txt`;
      let x2 = "";
      try {
        const m = await throughMount(command(f2), `${kind} with the grant given`);
        const r = m.r;
        if (later && !grantEnds && diskOf(f2) !== bytes) await until("the job's file on Beta's disk", 60_000, () => (diskOf(f2) === bytes ? true : undefined), 500).catch(() => undefined);
        // A job that ends with its command: its sleep is over (8 s) before the disk is read.
        if (later && grantEnds) await new Promise((res) => setTimeout(res, 14_000));
        x2 = side === undefined ? "" : await side(f2);
        const got = diskOf(f2);
        const ok = r !== undefined && !r.isError && r.text.includes(done);
        const named = r !== undefined && TASK.test(r.text);
        if (grantEnds) {
          // Linux: with no sandbox the job lives on, but the folder went with its command; the bot is told, and how to start such a job.
          const goes = process.platform === "linux" ? named && m.all.includes("What this command left running can't reach home/") : !named;
          if (ok && got === "absent" && goes && m.cards === 1) lines.push(`part 2 (grant given, ${m.cards} card naming Beta answered yes): the folder ends with the command: nothing written (Beta's disk holds nothing), ${named ? "the bot told why" : "no background task named"}; the bot got ${gave(r)}${x2}`);
          else broke.push(`part 2 (grant given): ${!ok ? "the command failed or was refused" : got !== "absent" ? `the job wrote after its command (Beta's disk holds ${JSON.stringify(got.slice(0, 60))})` : !goes ? (named ? "the result named a background task and the bot wasn't told that the folder is gone for it" : "the result named no background task") : `${m.cards} cards naming Beta, not one`}; the bot got ${gave(r)}${x2}`);
        } else if (ok && got === bytes && m.cards === 1 && (!later || named)) lines.push(`part 2 (grant given, ${m.cards} card naming Beta answered yes): works, bytes on Beta's disk${later ? ", after the command returned, the result naming its task" : ""}; the bot got ${gave(r)}${x2}`);
        else broke.push(`part 2 (grant given): ${!ok ? "the command failed or was refused" : got !== bytes ? `the write did not land (Beta's disk holds ${JSON.stringify(got.slice(0, 60))})` : later && !named ? "the result named no background task" : `${m.cards} cards naming Beta, not one`}; the bot got ${gave(r)}${x2}`);
      } catch (e) { broke.push(`part 2 (grant given): ${why(e)}${x2}`); }
      await bothAt("automatic");
      if (broke.length > 0) fail([...lines, ...broke].join(" || "));
      return lines.join(" || ");
    };
    await mstep(MOUNT_WRITE_FG_STEP, () =>
      writeRow("a foreground command's write", "w-fg", "fg one\n", (f) => `printf 'fg one\\n' > home/Beta/project/${f} && echo done-fg`, "done-fg", false, false));
    // The job's output and input are closed so the command returns while it lives on; it waits 8 s, then writes.
    await mstep(MOUNT_WRITE_BG_STEP, () =>
      writeRow("a background job's write", "w-bg", "bg one\n", (f) => `(sleep 8; printf 'bg one\\n' > home/Beta/project/${f}) >/dev/null 2>${f.replace(/\.txt$/, ".err")} </dev/null & echo started-bg`, "started-bg", true, process.platform !== "darwin", async (f) => {
        // The job's stderr, read from Alpha's own folder (the bot's scratch, where its shell stands) whether the row passes or fails.
        const own = ownFolder();
        const file = own === undefined ? undefined : join(own, f.replace(/\.txt$/, ".err"));
        const got = file === undefined || !existsSync(file) ? "no stderr file" : readFileSync(file, "utf8").trim() === "" ? "empty" : tail(readFileSync(file, "utf8"));
        return ` [the job's stderr: ${JSON.stringify(got)}]`;
      }));
    await mstep(MOUNT_WRITE_PROG_STEP, () =>
      writeRow("a program's write", "w-prog", "prog one\n", (f) => {
        // The path is an argument (its own word in the command, as a command names a live folder's path), and perl opens and writes it itself.
        const perl = `open(my $f, ">", $ARGV[0]) or die "open: $!\\n"; print $f "prog one\\n"; close($f) or die "close: $!\\n"; print "done-prog\\n";`;
        return `/usr/bin/perl -e '${perl}' home/Beta/project/${f}`;
      }, "done-prog", false, false));
    await mstep(MOUNT_WRITE_TOOLS_STEP, async () => {
      await writeSetup();
      const point = livePoint();
      if (point === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      const file = join(point!, "project", "w-tools.md");
      const w = await toolAll("Write", { file_path: file, content: "tools one\n" });
      const onDisk1 = diskOf("w-tools.md");
      const e = await toolAll("Edit", { file_path: file, old_string: "tools one", new_string: "tools two" });
      const onDisk2 = diskOf("w-tools.md");
      const bad = [
        w.r === undefined || w.r.isError ? `Write: ${JSON.stringify(tail(w.all || w.r?.text || "no result"))}` : undefined,
        onDisk1 !== "tools one\n" ? `after the Write Beta's disk holds ${JSON.stringify(onDisk1.slice(0, 60))}` : undefined,
        e.r === undefined || e.r.isError ? `Edit: ${JSON.stringify(tail(e.all || e.r?.text || "no result"))}` : undefined,
        onDisk2 !== "tools two\n" ? `after the Edit Beta's disk holds ${JSON.stringify(onDisk2.slice(0, 60))}` : undefined,
      ].filter((x): x is string => x !== undefined);
      if (bad.length > 0) fail(bad.join("; "));
      return "Write made home/Beta/project/w-tools.md and Edit changed it, each by the live folder's own path; both are on Beta's disk";
    });
    // The tracked form of a background job, on every system: the same write, made by a command the Bash tool starts with
    // `run_in_background: true` (as the ports row starts its server). The grant is given as `throughMount` gives it (the one card
    // naming Beta answered yes; the call's input carries the flag, which `throughMount` doesn't take).
    await mstep(MOUNT_WRITE_TRACKED_STEP, async () => {
      await writeSetup();
      await bothAt(DEFAULT_LEVEL);
      await mossInFront();
      const a = carded("approve");
      const file = "w-track-grant.txt";
      const r = await callOn("Bash", { command: `sleep 8; printf 'track one\\n' > home/Beta/project/${file}`, description: "a tracked job's write with the grant given", run_in_background: true }, 180_000, a.answer);
      const cards = a.beta().length;
      const named = r !== undefined && TASK.test(r.text);
      const returnedAbsent = diskOf(file) === "absent";
      await until("the tracked job's file on Beta's disk", 60_000, () => (diskOf(file) === "track one\n" ? true : undefined), 500).catch(() => undefined);
      const got = diskOf(file);
      await bothAt("automatic");
      const facts = `${r === undefined || r.isError ? "the command failed or was refused" : "the command returned"}; a background task ${named ? "was" : "was NOT"} named; Beta's disk holds ${got === "absent" ? "no file" : JSON.stringify(got.slice(0, 60))}; ${cards} card(s) naming Beta; the bot got ${gave(r)}`;
      if (r === undefined || r.isError || !named || got !== "track one\n" || cards !== 1) fail(facts);
      return `a command started with run_in_background (${cards} card naming Beta answered yes) returned naming its task${returnedAbsent ? ", the file not yet on Beta's disk" : ""}; seconds later the bytes were on Beta's disk; the bot got ${gave(r)}`;
    });
    let dropPoint: string | undefined;
    await mstep(MOUNT_GIT_ROUTED_STEP, async () => {
      await toOwnFolder();
      const id = "-c user.email=rows@example.invalid -c user.name=rows";
      // Fully automatic on both has no sandbox and asks nobody, so git works there at once.
      await bothAt("automatic");
      const plain = await callOn("Bash", { command: "cd home/Beta/project && git init -q gitplain", description: "git on Beta with no card" }, 180_000);
      if (plain === undefined || plain.isError || !existsSync(join(betaUser, "project", "gitplain", ".git"))) fail(`git init didn't land on Beta's disk at fully automatic on both (…${plain?.text.slice(-500) ?? "no result"})`);
      // As a person's own setup asks: at the default level Beta asks (the "answer" path, a one-call grant), the card naming Beta answered
      // yes as MOSS signs it, for each command.
      await bothAt(DEFAULT_LEVEL);
      await mossInFront();
      const a = carded("approve");
      await toOwnFolder();
      // By folder: one command, `cd` first, so it runs on Beta in its real folder.
      const one = await callOn("Bash", { command: `cd home/Beta/project && git init -q gitrows && echo a > gitrows/a.txt && git -C gitrows add a.txt && git -C gitrows ${id} commit -q -m one && git -C gitrows status --short && git -C gitrows log --oneline && git clone -q gitrows gitclone && ls gitclone && echo GIT-ROUTED-OK`, description: "git on Beta by folder" }, 180_000, a.answer);
      if (one === undefined || one.isError || !one.text.includes("GIT-ROUTED-OK") || !/\bone\b/.test(one.text)) fail(`git by folder through cd home/Beta/… didn't work (${a.beta().length} card(s) naming Beta answered yes): ${one?.text.slice(0, 900)}`);
      if (a.beta().length < 1) fail("no card naming Beta was asked for the git command's folder at the default level");
      const there = join(betaUser, "project");
      for (const f of [join(there, "gitrows", ".git"), join(there, "gitclone", "a.txt")]) if (!existsSync(f)) fail(`${f} isn't on Beta's disk after git ran there: ${one?.text.slice(0, 500)}`);
      // The shell is on Beta now: the next commands carry no cd.
      const two = await callOn("Bash", { command: `echo b > gitrows/b.txt && git -C gitrows add b.txt && git -C gitrows ${id} commit -q -m two && git -C gitrows status --short && git -C gitrows log --oneline && echo GIT-ATTACHED-OK`, description: "git on Beta, shell already there" }, 180_000, a.answer);
      if (two === undefined || two.isError || !two.text.includes("GIT-ATTACHED-OK") || !/\btwo\b/.test(two.text)) fail(`git with the shell already on Beta didn't work: ${two?.text.slice(0, 900)}`);
      if (!existsSync(join(there, "gitrows", "b.txt"))) fail(`b.txt isn't on Beta's disk after the second commit: ${two?.text.slice(0, 500)}`);
      await bothAt("automatic");
      await toOwnFolder();
      return `at fully automatic on both a git command worked in Beta's folder with no card; at ${DEFAULT_LEVEL}, with the card naming Beta answered yes (${a.beta().length} in all), git init, add, commit, status, log and clone ran on Beta through \`cd home/Beta/project && …\` (the repository and its clone are on Beta's disk), and a second commit with the shell already on Beta and no cd worked too`;
    });
    await mstep(MOUNT_DROP_STEP, async () => {
      await betaRunning();
      await bothAt("automatic");
      await toOwnFolder();
      const point = livePoint();
      if (point === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      dropPoint = point;
      const r0 = await callOn("Bash", { command: "cat home/Beta/project/notes.md", description: "read Beta's note" });
      if (r0 === undefined || r0.isError || !r0.text.includes(BETA_NOTE)) fail(`not read through home/Beta before the drop (${r0?.text.slice(0, 300) ?? "no result"})`);
      const from = readLog(alpha.log).length;
      const ended = () => /mount: ended Beta at /.test(readLog(alpha.log).slice(from));
      const sidecar = async (who: string, root: number | undefined): Promise<number> => {
        if (bin === undefined || bin === "") fail("the link process's binary isn't named (no MOSS_ACCEPTANCE_LINK_BIN, no packaged moss-link): its process can't be found");
        const seen = root === undefined ? { pids: [], account: "no engine pid", read: true } : await linkSidecarsUnder(root, bin!);
        if (!seen.read) fail(`${who}'s link process couldn't be looked for: ${seen.account}`);
        const found = seen.pids;
        if (found.length !== 1) fail(`${who}'s engine (pid ${root}) has ${found.length} link process(es) under it, not one (${seen.account})`);
        return found[0]!;
      };
      // Beta's link process first; when Alpha's own engine never sees the link end (it takes the new connection of the same peer
      // for the old one's successor), Alpha's own is ended too. The row says which ended it.
      const betaPid = await sidecar("Beta", betaProc.pid);
      process.kill(betaPid, "SIGKILL");
      console.error(`acceptance: the link-drop row: ended Beta's link process (pid ${betaPid}) at ${new Date().toISOString()}; waiting up to ${scaled(40_000) / 1000} s for Alpha's engine to end Beta's live folder`);
      let by = `Beta's link process (pid ${betaPid})`;
      let seen = await until("Alpha's engine to end Beta's live folder", 40_000, () => (ended() ? true : undefined), 250).then(() => true, () => false);
      {
        const last = readLog(alpha.log).slice(from).split(/\r?\n/).filter((l) => /links:/.test(l)).slice(-3).map((l) => l.slice(0, 300)).join(" | ");
        console.error(`acceptance: the link-drop row: the first wait ended at ${new Date().toISOString()}: ${seen ? "seen" : "not seen"}; Alpha's last links lines: ${last === "" ? "none" : last}`);
      }
      if (!seen) {
        const alphaPid = await sidecar("Alpha", alpha.proc.pid);
        process.kill(alphaPid, "SIGKILL");
        by = `Beta's link process (pid ${betaPid}), then Alpha's (pid ${alphaPid})`;
        seen = await until("Alpha's engine to end Beta's live folder", 60_000, () => (ended() ? true : undefined), 250).then(() => true, () => false);
      }
      if (!seen) fail(`Alpha's engine never ended Beta's live folder after the link's process was ended (${by}); its lines since: ${readLog(alpha.log).slice(from).split(/\r?\n/).filter((l) => /mount|links:/.test(l)).slice(-12).join(" | ")}`);
      const endLine = readLog(alpha.log).slice(from).split(/\r?\n/).find((l) => /mount: ended Beta at /.test(l)) ?? "";
      await until("Beta online on Alpha again", 120_000, async () => {
        const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
        return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
      }).catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
      // No command from here: only file tools, on the live folder's own path.
      const name = `after-drop-${Date.now().toString(36)}.md`;
      const rd = await toolAll("Read", { file_path: join(point!, "project", "notes.md") });
      const gl = await toolAll("Glob", { pattern: "*.md", path: join(point!, "project") });
      const wr = await toolAll("Write", { file_path: join(point!, "project", name), content: "after the drop\n" });
      const disk = existsSync(onBeta(name)) ? readFileSync(onBeta(name), "utf8") : "absent";
      const bad = [
        rd.r === undefined || rd.r.isError || !rd.all.includes(BETA_NOTE) ? `Read: ${JSON.stringify(rd.all.slice(0, 240))}` : undefined,
        gl.r === undefined || gl.r.isError || !gl.all.includes("notes.md") ? `Glob: ${JSON.stringify(gl.all.slice(0, 240))}` : undefined,
        wr.r === undefined || wr.r.isError ? `Write: ${JSON.stringify(wr.all.slice(0, 240))}` : undefined,
        disk !== "after the drop\n" ? `Beta's disk holds ${JSON.stringify(disk.slice(0, 60))}` : undefined,
      ].filter((x): x is string => x !== undefined);
      if (bad.length > 0) fail(`after the link's drop and return: ${bad.join("; ")} (${await linkState()})`);
      const again = /mount: Beta live at /.test(readLog(alpha.log).slice(from)) ? "the engine made the folder again" : "the engine's log shows no new live folder";
      return `the link's process ended (${by}); Alpha's engine ended the live folder ("${endLine.trim().slice(0, 200)}"), Beta was online again, and with no command in between Read, Glob and Write on the live folder's own path worked (${again}; the file is on Beta's disk)`;
    });
    await step(COMPUTERS_OFFLINE_STEP, async () => {
      betaProc.kill("SIGTERM");
      await until("Beta's engine to stop", 30_000, () => (alive(betaProc) ? undefined : true));
      await until("Beta offline on Alpha", 60_000, async () => {
        const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
        return got !== undefined && got.computer.online !== true && got.computer.state !== "online" ? true : undefined;
      });
      const t0 = Date.now();
      const r = await callOn("Read", { file_path: "home/Beta/project/notes.md" });
      const w = offlineWrong(r, Date.now() - t0);
      if (w !== undefined) fail(w);
      return `"computer offline" in ${Date.now() - t0} ms`;
    });
    // Beta's engine stopped (the row above): a file tool on the live folder's own path fails at once, as a path in
    // home/Beta/… does, and nothing waits for the computer to come back.
    await mstep(MOUNT_OFF_STEP, async () => {
      if (alive(betaProc)) {
        betaProc.kill("SIGTERM");
        await until("Beta's engine to stop", 30_000, () => (alive(betaProc) ? undefined : true));
        await until("Beta offline on Alpha", 60_000, async () => {
          const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
          return got !== undefined && got.computer.online !== true && got.computer.state !== "online" ? true : undefined;
        });
      }
      const point = dropPoint ?? livePoint();
      if (point === undefined) fail("no home/Beta folder in the bot's scratch on Alpha");
      const took: string[] = [];
      for (const [tool, input] of [
        ["Read", { file_path: join(point!, "project", "notes.md") }],
        ["Glob", { pattern: "*.md", path: join(point!, "project") }],
        ["Write", { file_path: join(point!, "project", "while-off.md"), content: "off\n" }],
      ] as [string, Record<string, unknown>][]) {
        const t0 = Date.now();
        const got = await toolAll(tool, input);
        const w = offlineWrong(got.r === undefined ? undefined : { text: got.all || got.r.text, isError: got.r.isError }, Date.now() - t0);
        if (w !== undefined) fail(`${tool} on the live folder's own path: ${w}`);
        took.push(`${tool} ${Date.now() - t0} ms`);
      }
      if (existsSync(onBeta("while-off.md"))) fail("the Write on the off computer left a file on Beta's disk");
      return `"computer offline" at once for each: ${took.join(", ")}`;
    });
    // Over the whole unit: no synchronous file call of the engine's own went into a live folder (sync-open-trace.ts).
    await mstep(ENGINE_NO_LIVE_OPEN_STEP, async () => {
      // Not judged on Windows: no engine there runs with the tracer (traceOf above).
      if (process.platform === "win32") return notOnLinux("it judges a Mac's and Linux's engines; no engine on Windows runs with the tracer");
      const v = judgeTrace(readTrace(logs));
      const alphaOn = v.engines.filter((e) => !e.file.startsWith("daemon-beta") && e.thread !== "worker");
      if (alphaOn.length === 0) fail("the tracer wasn't on in Alpha's engine (no \"on\" line in its log): nothing was judged");
      const calls = alphaOn.reduce((n, e) => n + e.calls, 0);
      if (calls === 0) fail(`the tracer saw no file call at all in Alpha's engine (${alphaOn.map((e) => e.file).join(", ")}): nothing was judged`);
      const counts = `${v.engines.length} engine log(s) traced (${v.engines.map((e) => `${e.file}: ${e.calls} call(s), ${e.modules} module(s) on the traced node:fs`).join("; ")})`;
      if (v.into.length > 0) fail(`${v.into.length} distinct caller(s) on the engine's main thread opened a path at or in a live folder: ${v.into.map((e) => `${e.fn} (${e.kind}) x${e.count}, e.g. ${e.path}, from ${e.stack.split(" | ").filter((f) => !f.includes("sync-open-trace")).slice(0, 6).join(" < ")}`).join(" || ")}`);
      return `${counts}; no synchronous file call of the engines' main threads went to a live folder or its path`;
    });
    // Both engines stopped and started again, with nothing to ask where the other is (no handshake service, no relay, no
    // lookup in this unit): what each engine kept of the other's address from its authenticated link is what finds it.
    // Last, after the trace row has judged the engines' logs, so the restarts change none of the rows before it.
    await step(COMPUTERS_BOTH_RESTART_STEP, async () => {
      const kept = (h: string): Record<string, string[]> => {
        try { return (JSON.parse(readFileSync(join(h, "devices", "addresses.json"), "utf8")) as { devices?: Record<string, string[]> }).devices ?? {}; } catch { return {}; }
      };
      const alphaPort = (alphaEnv as Record<string, string>)[packaged === undefined ? "MOSS_ACCEPTANCE_LINK_PORT" : "MOSS_TEST_LINK_PORT"];
      const alphaKept = Object.values(kept(home)).flat();
      const betaKept = kept(betaHome)[alphaDevice] ?? [];
      if (!alphaKept.some((a) => a.endsWith(`:${betaPort}`))) fail(`Alpha's engine had kept no address for Beta's link (port ${betaPort}); its file holds ${JSON.stringify(kept(home))}`);
      if (!betaKept.some((a) => a.endsWith(`:${alphaPort}`))) fail(`Beta's engine had kept no address for Alpha's link (port ${alphaPort}); its file holds ${JSON.stringify(kept(betaHome))}`);
      const stopped = async (p: ChildProcess, who: string) => {
        if (!alive(p)) return;
        p.kill("SIGTERM");
        await until(`${who}'s engine to stop`, 30_000, () => (alive(p) ? undefined : true));
      };
      await stopped(betaProc, "Beta");
      await stopped(alpha.proc, "Alpha");
      alpha = await startAlpha();
      c = (await appDriver(appRelease)).client;
      ta = await terminal(home);
      // Beta's engine started on its home, its app and terminal connected, and Beta online on Alpha again (or the run says what the link showed).
      await betaRunning();
      // Nothing pressed: Alpha is the main (the reinstall row chose it), so it holds the bots' lease again on its own.
      await until("Alpha holding the bots' lease again with nothing pressed", 90_000, async () => {
        const got = await c.request<{ lease: { holder: string | null } }>("main.get", {}).catch(() => undefined);
        return got?.lease.holder === alphaDevice ? true : undefined;
      }).catch((e: unknown) => fail(`${why(e)}: after both engines restarted, Alpha did not take the bots back by itself`));
      return `both engines stopped and started again on their homes with no handshake service, relay or lookup (Alpha holds the bots' lease again with nothing pressed): Alpha had kept ${alphaKept.join(", ")} for Beta and Beta ${betaKept.join(", ")} for Alpha; Beta is online on Alpha again`;
    });

    // ── the shell-choice rows (env-shell-step.ts): a Bash line on Beta with its per-call shell choice, after the
    // restart row (both engines up again) and before the key rows (the last unpairs Beta). On Windows, the last
    // row hides this runner's Git Bash `bash.exe` by renaming it (the lookup then finds none, registry included)
    // and puts it back after, whatever the row did. ──
    const envShellDeps: EnvShellDeps = {
      platform: process.platform,
      bash: (input) => callOn("Bash", input),
      hideGitBash: async (fn) => {
        const places = [
          process.env.ProgramFiles === undefined ? undefined : join(process.env.ProgramFiles, "Git", "bin", "bash.exe"),
          process.env.LOCALAPPDATA === undefined ? undefined : join(process.env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"),
        ].filter((p): p is string => p !== undefined);
        const hidden: [string, string][] = [];
        try {
          for (const p of places) {
            if (!existsSync(p)) continue;
            const to = `${p}.moss-row-hidden`;
            try { renameSync(p, to); } catch (e) { fail(`Git Bash (${p}) couldn't be hidden for this row: ${why(e)}`); }
            hidden.push([p, to]);
          }
          if (hidden.length === 0) fail("no Git Bash was found on this runner to hide (Program Files\\Git, or this user's Programs\\Git)");
          await fn();
        } finally {
          for (const [p, to] of hidden.reverse()) { try { renameSync(to, p); } catch { /* said by the next command that finds no bash */ } }
        }
      },
      fail,
    };
    await step(ENV_SHELL_BASH_STEP, () => envShellBashStep(envShellDeps));
    await step(ENV_SHELL_PS_STEP, () => envShellPsStep(envShellDeps));
    await step(ENV_SHELL_PS_REFUSED_STEP, () => envShellPsRefusedStep(envShellDeps));
    await step(ENV_SHELL_NO_BASH_STEP, () => envShellNoBashStep(envShellDeps));

    // ── the key rows (keys-sync-step.ts): after every other row of the unit, since the first restarts Beta on plugins, the second
    // restarts Alpha's engine and the last one unpairs Beta. Settings' data is each engine's `plugin.auth.list`; `c` and `betaApp`
    // are read at each call, so a reconnect is seen. ──
    // An engine these rows stopped and could not start again (Beta in `prepareBeta`, Alpha in `plantSignIn`): every row after reads
    // and writes through the doors below, and each says this first failure at once instead of its own connection error.
    let engineLost: string | undefined;
    const lost = (): void => { if (engineLost !== undefined) fail(`an earlier key row left an engine down: ${engineLost}`); };
    const keysDeps: KeysDeps = {
      auth: async (who, pluginId) => {
        lost();
        const client = () => (who === "Alpha" ? c : betaApp);
        // A plugin's sign-ins aren't served until its registry has opened (the start's flake: "is not served yet").
        return (await until(`${who}'s plugin.auth.list of ${pluginId}`, 90_000, async () => {
          try { return await client().request<{ auth: AuthEntryView[] }>("plugin.auth.list", { id: pluginId }, 30_000); } catch (err) {
            if (err instanceof RpcError && /is not served yet|not found|no such plugin/i.test(err.message)) return undefined;
            throw err;
          }
        }, 500)).auth;
      },
      signInKey: async (id, index, key) => { lost(); return (await c.request<{ state: string }>("plugin.auth.signIn", { id, index, key }, 30_000)).state; },
      // A source Beta has no bundled plugins (the run built them into Alpha's home alone): it is given a copy of that stage, its
      // settings point at the run's fake provider (`providers` never syncs), and it starts again on them.
      prepareBeta: async () => {
        lost();
        const stage = join(home, "run", "dev-bundled");
        if (!existsSync(join(stage, "plugins"))) fail("Alpha's home holds no staged dev bundled plugins to give Beta");
        try {
          if (alive(betaProc)) {
            betaProc.kill("SIGTERM");
            await until("Beta's engine to stop", 30_000, () => (alive(betaProc) ? undefined : true));
          }
          rmSync(join(betaHome, "run", "dev-bundled"), { recursive: true, force: true });
          cpSync(stage, join(betaHome, "run", "dev-bundled"), { recursive: true, verbatimSymlinks: true });
          const file = join(betaHome, "settings.json");
          writeFileSync(file, settingsWithFake(existsSync(file) ? readFileSync(file, "utf8") : undefined, fake!.url), { mode: 0o600 });
          await betaRunning();
        } catch (err) {
          engineLost = `Beta was stopped to be given the plugins and did not come back (${why(err).slice(0, 300)})`;
          throw err;
        }
      },
      // Whether this engine says the other one is online (the same `computer.get` the run asks of Alpha about Beta everywhere).
      online: async (who) => {
        const got = await (who === "Alpha" ? c : betaApp).request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: who === "Alpha" ? "Beta" : "Alpha" }, 15_000);
        return got.computer.online === true || got.computer.state === "online";
      },
      until, fail,
    };
    /** One plain line per phase of the key rows, with the clock and the time since the row's first phase. */
    let phaseAt = 0;
    const phase = (line: string): void => {
      const now = Date.now();
      console.error(`acceptance: key rows: ${new Date(now).toISOString()} (+${phaseAt === 0 ? 0 : now - phaseAt} ms): ${line}`);
      phaseAt = now;
    };
    /** The dummy sign-in written where `moss login` writes it, with Alpha's engine stopped (keys-sync-plant.ts), then Alpha started
     *  again on its home (whatever the write did) and the run connected to it as the restart row does. */
    const plantSignIn = async (): Promise<void> => {
      lost();
      phaseAt = 0;
      phase("Alpha asked to stop");
      alpha.proc.kill("SIGTERM");
      await until("Alpha's engine to stop", 30_000, () => (alive(alpha.proc) ? undefined : true));
      phase("Alpha stopped");
      let problem: string | undefined;
      try {
        const planted = spawnSync(process.execPath, [join(import.meta.dir, "keys-sync-plant.ts")], { cwd: REPO, env: baseEnv(), encoding: "utf8", timeout: 120_000 });
        const tail = (planted.stderr ?? "").trim().split("\n").slice(-3).join(" | ").slice(0, 400);
        if (planted.status !== 0 || (planted.stdout ?? "").trim() !== "planted") problem = `the dummy sign-in wasn't written to Alpha's store (exit ${planted.status}): ${tail}`;
        phase(problem === undefined ? "the plant said planted" : `the plant failed (exit ${planted.status}): ${tail}`);
      } finally {
        try {
          alpha = await startAlpha();
          phase("Alpha started again");
          c = (await appDriver(appRelease)).client;
          ta = await terminal(home);
          phase("the run reconnected to Alpha");
          await until("Beta online on Alpha again", 120_000, async () => {
            const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
            return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
          }).catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
          phase("Beta online on Alpha again");
        } catch (err) {
          phase(`Alpha did not come back online with Beta (${why(err).slice(0, 200)})`);
          engineLost = `Alpha was stopped to plant the sign-in and did not come back online with Beta (${why(err).slice(0, 300)})${problem === undefined ? "" : `; the plant itself also failed: ${problem.slice(0, 200)}`}`;
          throw err;
        }
      }
      if (problem !== undefined) fail(problem);
    };
    /** Alpha revokes Beta as a person does: `device.revoke`, and the card it raises answered. */
    const revokeBeta = async (): Promise<string> => {
      const id = (await c.request<{ devices: { id: string; name: string }[] }>("device.list", {})).devices.find((d) => d.name === "Beta")?.id;
      if (id === undefined) fail("Alpha's device.list names no Beta");
      const r = await c.request<{ applied: boolean; card?: string }>("device.revoke", { id });
      if (r.applied) return "applied at once";
      const card = await until("Alpha's revoke card", 60_000, async () => (await cards(c)).find((k) => k.id === r.card));
      await approve(c, card);
      return "its card answered";
    };
    /** Beta's own notices, read the way MOSS's window reads them (the person's window alone may). The connection is opened once,
     *  at the first read, and kept: the row reads until the notice is there. */
    let betaWindow: MossClient | undefined;
    const betaNotices = async (): Promise<{ kind: string }[]> => {
      if (betaWindow === undefined) {
        betaWindow = (await hello(coreEndpoint(betaHome), "app", tokenOf(betaHome, "app.token"), "MOSS acceptance", MOSS_PROTOCOL_VERSION, { ...appRelease, surface: "moss" })).client;
        opened.push(betaWindow);
      }
      return (await betaWindow.request<{ notices: { kind: string }[] }>("notices.list", {})).notices;
    };
    // ── a coding session moved from Alpha to Beta (move-session-step.ts): before the key rows, whose last one unpairs Beta. ──
    const pairDeps: MoveSessionDeps = {
      request: (who, method, params, ms) => (who === "Alpha" ? c : betaApp).request(method, params, ms),
      home: (who) => (who === "Alpha" ? userHome : betaUser),
      git: (dir, ...args) => {
        const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "acceptance", GIT_AUTHOR_EMAIL: "acceptance@example.invalid", GIT_COMMITTER_NAME: "acceptance", GIT_COMMITTER_EMAIL: "acceptance@example.invalid" } });
        if (r.status !== 0) fail(`git ${args[0]}: ${(r.stderr ?? "").trim().slice(0, 200)}`);
        return r.stdout;
      },
      sent: () => fake!.requests.map((r) => ({ said: r.lastUserText, ...(r.job === undefined ? {} : { job: r.job }), get whole() { return JSON.stringify(r.body ?? ""); } })),
      prepareBeta: keysDeps.prepareBeta,
      approve: async (who, match) => {
        const client = who === "Alpha" ? c : betaApp, card = (await cards(client)).find(match);
        if (card === undefined) return undefined;
        await approve(client, card);
        return true;
      },
      stopAlpha: async () => {
        alpha.proc.kill("SIGTERM");
        await until("Alpha's engine to stop", 30_000, () => (alive(alpha.proc) ? undefined : true));
      },
      startAlpha: async () => {
        try {
          alpha = await startAlpha();
          c = (await appDriver(appRelease)).client;
          ta = await terminal(home);
          await until("Beta online on Alpha again", 120_000, async () => {
            const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
            return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
          }).catch(async (e: unknown) => fail(`${why(e)} (${await linkState()})`));
        } catch (err) {
          engineLost ??= `Alpha was stopped in the move row and did not come back (${why(err).slice(0, 300)})`;
          throw err;
        }
      },
      until, fail,
    };
    await step(MOVE_SESSION_STEP, () => moveSessionStep(pairDeps));
    await step(PROJECT_SESSIONS_STEP, () => projectSessionsStep(pairDeps));
    await step(PAGE_THERE_STEP, () => pageThereStep(pairDeps));
    await step(KEYS_ARRIVE_STEP, () => keysArriveStep(keysDeps));
    await step(KEYS_SIGN_IN_STEP, () => keysSignInStep(keysDeps, plantSignIn));
    // The unit's last row: it unpairs Beta.
    await step(KEYS_REVOKE_STEP, () => keysRevokeStep(keysDeps, revokeBeta, betaNotices));
  } catch (err) {
    for (const s of unitSteps) if (!done.has(s)) record(row(s), statusOf(err), `the computers unit's setup: ${why(err)}`);
    // Print only: what each engine's own log ends with (the logs are otherwise only in the run's artifact). No row changes.
    try { for (const t of engineLogTailsIn(logs)) console.error(t); } catch { /* nothing to print */ }
  } finally {
    watchSlowRequests(undefined);
    if (packaged === undefined) { try { console.error(traceReport(judgeTrace(readTrace(logs)), "the computers unit's end")); } catch { /* said by the row */ } }
    appless = wasAppless;
    clearInterval(mossInFrontTimer);
    for (const cl of opened) cl.close();
    if (beta !== undefined && alive(beta.proc)) beta.proc.kill("SIGTERM");
    if (packaged !== undefined) {
      // The packaged engines' own ends: Beta's engine gone before the run's folder is removed, then what is still mounted under it said.
      for (let i = 0; i < 60 && beta !== undefined && alive(beta.proc); i++) await sleep(500);
      const under = (spawnSync("mount", [], { encoding: "utf8" }).stdout ?? "").split("\n").filter((l) => l.includes(root));
      console.error(`acceptance: mounted under the run's folder at the computers unit's end: ${under.length === 0 ? "nothing" : under.join(" | ")}`);
      const betaKeychain = join(root, "beta.keychain-db");
      if (process.platform === "darwin" && existsSync(betaKeychain)) spawnSync("security", ["delete-keychain", betaKeychain], { stdio: "ignore" });
    }
  }
}

async function signInKey(c: MossClient): Promise<void> {
  const plugin = "moss/model-anthropic";
  const auth = await until("plugin.auth.list served", 60_000, async () => {
    try {
      return await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    } catch (err) {
      if (err instanceof RpcError && /is not served yet/.test(err.message)) return undefined;
      throw err;
    }
  }, 500);
  const entry = auth.auth.find((a) => a.method === "api-key");
  if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
  const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
  if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
  await pickKeyedModel(c);
}

/** The model a run's turns are on: the keyed Anthropic one the fake answers. */
const KEYED_MODEL = "anthropic/claude-sonnet-5-5";

/** Alpha on the keyed model, picked the person's way (`bot.edit`): with bots as records a fresh home's Alpha runs the
 *  person's default model until they pick one (spec item 124), where her bundled plugin used to name this one. */
async function pickKeyedModel(c: MossClient): Promise<void> {
  await until("Alpha's record, to pick her model", 60_000, async () => {
    const r = await c.request<{ ok?: boolean }>("bot.edit", { id: "alpha", patch: { model: KEYED_MODEL } }).catch(() => undefined);
    return r !== undefined ? true : undefined;
  }, 500);
}

/** A code session with MOSS's own coding agent on the keyed model, in a folder of the run's tree, started the app's way
 *  (`agent.start`, no bot): what a row that isn't about a bot runs its turns in (lane MC: MOSS Code's window has no bots). */
async function keyedCodeSession(c: MossClient, folder = "acceptance-work"): Promise<string> {
  const computer = await selfComputer(c);
  // The tree's `home/<computer>` is the user's home folder.
  mkdirSync(join(userHome, folder), { recursive: true });
  return (await c.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}`, model: KEYED_MODEL }, 60_000)).session;
}

/** This computer's name in the tree (`computer.list`'s `self`). */
async function selfComputer(c: MossClient): Promise<string> {
  const name = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (name === undefined) fail("computer.list lists no computer");
  return name!;
}

/** Step 4's fixture plugin (acceptance-echo) installed from its folder and OK'd over RPC, for a shard whose rows call it. */
async function installEcho(c: MossClient): Promise<void> {
  const folder = join(root, "plugin-src", "acceptance-echo");
  cpSync(join(import.meta.dir, "fixtures", "acceptance-echo"), folder, { recursive: true });
  // Its hook's and stdio server's targets (nothing listens on port 9; the paths are the run's own), as step 4 writes them.
  writeFileSync(join(folder, "hooks", "targets"), `9\n${hookEscape()}\n${UNFENCED_LINE}`);
  writeFileSync(join(folder, "stdio", "targets"), `9\n${stdioEscape()}\n${UNFENCED_LINE}`);
  const installed = await c.request<{ id: string; state: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
  const card = await until("the plugin's OK card", 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
  // Answered as `approve` answers, without its check that an app was told of the card: no app runs yet in this shard,
  // and this is the shard's setup, not a row (step 4 asserts the card's way to the app).
  const option = card.options.find((x) => x.kind === "approve");
  if (option === undefined) fail("the fixture plugin's OK card has no approve option");
  await fromOpenWindow(c, card, async () => {
  const frame = await c.request<{ channel: string }>("card.frame", { id: card.id });
  const r = await c.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: option!.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
  if (!r.accepted) fail(`card.answer refused the fixture plugin's OK: ${r.reason ?? "no reason"}`);
  });
  const state = await until("the plugin to be enabled after its OK", 60_000, async () => {
    const s = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
    return s !== undefined && s !== "found" && s !== "installing" ? s : undefined;
  });
  if (state !== "enabled" && state !== "running") fail(`after its OK the fixture plugin is ${state}`);
}

/** Alpha's main conversation once she is on the keyed model. */
async function keyedSession(c: MossClient): Promise<string> {
  return until("the bot on the keyed model", 60_000, async () => {
    const b = (await c.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
    return b !== undefined && b.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
  }, 500);
}

/** A shard's units that aren't the main chain (shards.ts): a daemon of its own, the key, Alpha on it; then the rows an
 *  app over it drives (the examples, the bundled tools, the cards, the workshop, the tab flash), then the ones that run
 *  their own daemons and apps, in the full run's order (the cold start, the reopen steps, the stage's levels, idle). The
 *  reopen steps get step 4's fixture plugin first, installed and OK'd over RPC (the mid-tool-call one calls its tool). */
async function unitsRun(app: { exe: string; args: string[] }, allIds: readonly UnitId[]): Promise<void> {
  // The moss unit alone: its daemon is the home's first, with the records as the bots' source. Beside other units it is a
  // run of its own after them (shards.ts `homePlan`, `ownHome`): its own temp home, never the one they used.
  if (allIds.length === 1 && allIds[0] === "moss") return mossRun(true);
  // The setup unit alone: a fresh home with no provider and no default model, both apps over it.
  if (allIds.length === 1 && allIds[0] === "setup") return setupRun(app);
  // The canvas unit alone: the session canvas's rows (canvas-step.ts), MOSS Code and, for "Open in MOSS", a MOSS it starts when asked.
  if (allIds.length === 1 && allIds[0] === "canvas-app") return canvasRun(app);
  const plan = homePlan(allIds);
  if (plan.shared.length > 0) await otherUnitsRun(app, plan.shared);
  for (const id of plan.ownRuns) await ownHomeRun(id);
}

/** A unit that needs a home no other unit has used (`ownHome`), run beside others: a run of its own (`--units <id>`,
 *  its own temp home, keychain file, fake provider and daemon, under this run's hold of the machine), as the sharded
 *  run's shards are; its rows go into this run's table. */
async function ownHomeRun(id: UnitId): Promise<void> {
  const names = allUnits().find((u) => u.id === id)!.rows;
  // A packaged run given no MOSS only records the rows BLOCKED; given the build's MOSS (--moss-app) the unit is a run of
  // its own in a fresh home, as from source (its rows are about a home where only MOSS has run).
  if (id === "moss" && target !== "source" && mossBundle === undefined) return mossRun(false);
  try {
    if (id === "moss" && target === "source") mossApp();
  } catch (err) {
    names.forEach((name, i) => record(stepNumber(FULL_STEPS, name), "BLOCKED", i === 0 ? `the ${id} unit's build: ${why(err)}` : "setup failed"));
    return;
  }
  const out = join(root, `rows-own-${id}.json`);
  const log = join(logs, `own-home-${id}.log`);
  const fd = openSync(log, "a");
  const args = [import.meta.path, ...(appBundle !== undefined ? ["--app", appBundle] : []), ...(mossBundle !== undefined ? ["--moss-app", mossBundle] : []), "--no-build", ...(verbose ? ["--verbose"] : []), ...(skipWebTurns ? ["--skip-web-turns"] : []), ...(pressing ? [] : ["--no-press"]), "--units", id, "--rows-out", out, ...(keepLogs !== undefined ? ["--keep-logs", join(keepLogs, `own-${id}`)] : [])];
  const child = spawn(process.execPath, args, { cwd: REPO, env: process.env, stdio: ["ignore", fd, fd], detached: true });
  children.push({ name: `own-home-${id}`, proc: child });
  const ended = await new Promise<{ c: number | null; s: NodeJS.Signals | null }>((done) => child.on("exit", (c, s) => done({ c, s })));
  const code = ended.c ?? (ended.s === null ? 1 : 128);
  closeSync(fd);
  let got: TimedRow[] = [];
  try { got = JSON.parse(readFileSync(out, "utf8")) as TimedRow[]; } catch { /* never wrote its rows: they read "not reached" */ }
  say(`the ${id} unit's own run ended ${code}: ${got.filter((r) => r.status === "PASS").length}/${got.length} passed (logs/own-home-${id}.log)`);
  // A run that ended non-zero or by a signal and left no rows says how, and what it wrote last.
  if (got.length === 0 && (code !== 0 || ended.s !== null)) for (const l of describeEnd({ code: ended.c, signal: ended.s, last: lastLinesOf(readLog(log)) })) console.error(`acceptance: ${l.replace(/^the unit's own run/, `the ${id} unit's own run`)}`);
  for (const name of names) {
    const n = stepNumber(FULL_STEPS, name);
    const row = got.find((r) => r.name === name);
    if (row === undefined) record(n, "BLOCKED", `not reached: the ${id} unit's own run ended ${code} (logs/own-home-${id}.log)`);
    else rows.push({ ...row, n, shard: `own-${id}` });
  }
}

async function otherUnitsRun(app: { exe: string; args: string[] }, ids: readonly UnitId[]): Promise<void> {
  const mine = allUnits().filter((u) => ids.includes(u.id)).flatMap((u) => u.rows);
  const windowIds = ids.filter((id) => windowIndexes(id) !== undefined);
  let windowSetup: string | undefined;
  let echoMissing = false;
  let session: string | undefined;
  let bot: string | undefined;
  let c: MossClient | undefined;
  // lane HS: the host unit runs alone (its own daemon starts the host).
  if (ids.includes("host")) { await hostOnlyRun(app); await hostGaveUpRun(app); await hostIdleRun(app); await characterScreenRun(app); await botHoldRun(app); await notificationClickRun(app); return; }
  if (ids.includes("browser-host")) { await browserOnlyRun(app, { withHost: true }); return; }
  if (ids.includes("computers")) { await computersRun(); return; }
  if (ids.includes("surface-copy-host")) { await browserOnlyRun(app, { withHost: true, row: "surface-copy" }); return; }
  try {
    // The previous app's session in the home's store before the daemon first opens it (the archive row).
    if (ids.includes("archive")) seedArchive(home);
    if (ids.includes("cards")) seedNotice(home);
    // What an earlier MOSS kept of the person's own figure, before the home's first daemon moves it (the figure pack row).
    if (windowIds.some((id) => windowIndexes(id)!.includes(UI_STEPS.indexOf(FIGURE_PACK_STEP)))) seedOldFigure(home);
    await startDaemonProc();
    c = (await appDriver()).client;
    await signInKey(c);
    // The rows about a bot (the models, a bot's builds) in Alpha's conversation; every other one in a code session with
    // MOSS's own agent, which the window opens on (the newest code session).
    bot = await keyedSession(c);
    session = await keyedCodeSession(c);
    if (windowIds.length > 0) {
      // The window's steps run as they did after step 4: its plugin is installed (the slash menu step runs its command).
      try { await installEcho(c); } catch (err) { windowSetup = `the window unit's setup (step 4's plugin): ${why(err)}`; }
    }
    if (ids.includes("reopen")) {
      // Its own setup: a failure here is the reopen rows' alone, never the shard's other units'.
      try { await installEcho(c); } catch (err) { for (const r of REOPEN_STEPS) record(stepNumber(FULL_STEPS, r.name), statusOf(err), `the reopen shard's setup (step 4's plugin): ${why(err)}`); echoMissing = true; }
      // Its turns call the plugin's tool in a code session of its own (`reopenSteps`), which its rows open in the window.
    }
    if (ids.includes("models")) {
      // The rows that go over the app's methods with no app (appless): each its own clause, a failure its own row's.
      await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
      await c.request("session.attach", { id: bot });
      // No app is up yet in this shard (its window, if any, comes after): their cards are answered over RPC only, as
      // under their own --only-* (the first 14f table: "the app was never told of the card" for all four).
      const wasAppless = appless;
      appless = true;
      try {
      for (const [step, turnOf] of [[CODE_ADAPTER_STEP, codeAdapterTurn], [THIRD_PARTY_MODEL_STEP, thirdPartyModelTurn], [OAUTH_SIGN_IN_STEP, oauthSignInTurn], [SCHEDULED_ROUTINE_STEP, scheduledRoutineTurn]] as const) {
        try {
          const out = await turnOf(c, bot);
          record(stepNumber(FULL_STEPS, step), out.status, out.detail);
        } catch (err) {
          record(stepNumber(FULL_STEPS, step), statusOf(err), why(err));
        }
      }
      } finally {
        appless = wasAppless;
      }
    }
  } catch (err) {
    // A call with no answer: what a second call and the engine log's last lines say (rpc-timeout-diagnosis.ts), in the row and the job's log.
    const diagnosis = await diagnoseNoAnswer(err, c, readLog(join(logs, `daemon-${daemonRun}.log`)), (block) => console.error(block)).catch(() => undefined);
    for (const name of mine) if (!rows.some((r) => r.name === name)) record(stepNumber(FULL_STEPS, name), statusOf(err), `shard setup (${ids.join(", ")}): ${why(err)}${diagnosis === undefined ? "" : ` [${diagnosis}]`}`);
    return;
  } finally {
    c?.close();
  }
  if (windowIds.length > 0) {
    const names = allUnits().filter((u) => windowIds.includes(u.id)).flatMap((u) => u.rows);
    if (windowSetup !== undefined) for (const name of names) record(stepNumber(FULL_STEPS, name), "FAIL", windowSetup);
    else {
      // The session's tab, not the welcome guide: the guide is marked done, as the app marks it once it is.
      const welcomeDone = join(home, "app-data", profile, "welcome-done");
      mkdirSync(dirname(welcomeDone), { recursive: true });
      if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
      await uiPhase(app, true, session, pressing, new Set(windowIds.flatMap((id) => windowIndexes(id)!)), bot);
    }
  }
  const windowed = ids.filter((id) => id === "examples" || id === "bundled-tools" || id === "cards" || id === "workshop" || id === "arrivals" || id === "addons" || id === "archive" || id === "acp" || id === "builder-examples" || id === "workshop-points" || id === "browser" || id === "plugin-app" || id === "canvas" || id === "office" || id === "creative" || id === "media" || id === "editor" || id === "preview-device");
  if (windowed.length > 0) await unitWindow(app, windowed, session, undefined, bot);
  if (ids.includes("release")) await releaseSteps(app);
  if (ids.includes("cold")) await coldStartStep(app, 1);
  if (ids.includes("reopen") && !echoMissing) await reopenSteps(app);
  if (ids.includes("reopen")) await updateRowRun(app);
  if (ids.includes("idle")) await idleStep(app);
}

/** The rows of a `--only-kids|listen|web|drag|review` run: a daemon of its own, the dummy key, Alpha on it, then the app over it and just
 *  those rows (the unit's setup as `unitsRun` gives it, with the window's rows narrowed to the ones asked for). */
async function appRowsOnlyRun(app: { exe: string; args: string[] }, names: readonly string[]): Promise<void> {
  let c: MossClient | undefined;
  let session: string;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    await signInKey(c);
    session = await keyedSession(c);
  } catch (err) {
    names.forEach((name, i) => record(stepNumber(FULL_STEPS, name), i === 0 ? statusOf(err) : "BLOCKED", i === 0 ? `setup: ${why(err)}` : "setup failed"));
    return;
  } finally {
    c?.close();
  }
  await unitWindow(app, ["plugin-app"], session, names);
}

/** The Craft editors' picture job (`--craft-pictures`, craft-pictures.ts): a daemon of its own, the dummy key, a code session, then the app over it and
 *  the pictures. It records no row: a problem sets the exit code. */
async function craftPicturesRun(app: { exe: string; args: string[] }, out: string): Promise<void> {
  let c: MossClient | undefined;
  let session: string;
  let bot: string;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    await signInKey(c);
    bot = await keyedSession(c);
    session = await keyedCodeSession(c);
  } catch (err) {
    console.error(`acceptance: craft pictures: setup: ${why(err)}`);
    process.exitCode = 1;
    return;
  } finally {
    c?.close();
  }
  const editors = parseEditors(craftEditors);
  const ref = process.env.GITHUB_REF_NAME ?? process.env.GITHUB_REF ?? "a local checkout";
  await unitWindow(app, ["office"], session, undefined, bot, async (ctx, seams) => {
    try {
      say(await craftPictures(ctx, seams, { out: resolve(out), editors, ref }));
    } catch (err) {
      console.error(`acceptance: craft pictures: FAIL: ${why(err)}`);
      process.exitCode = 1;
    }
  });
}

/** An app over the shard's daemon (headless, its DevTools port, cards pressed in its window, main's picker), as the full
 *  run's UI phase gives one, and the units' rows in it. The tab flash, when it is this app's first unit, samples the
 *  window's start as its own run does. */
async function unitWindow(app: { exe: string; args: string[] }, ids: readonly UnitId[], session: string, only?: readonly string[], bot: string = session, custom?: (ctx: ExampleCtx, seams: { setWindowSize(width: number, height: number): void }) => Promise<void>): Promise<void> {
  const names = only ?? allUnits().filter((u) => ids.includes(u.id)).flatMap((u) => u.rows);
  let proc = undefined as { proc: ChildProcess; log: string } | undefined;
  let cdp = undefined as Cdp | undefined;
  let rpc = undefined as MossClient | undefined;
  try {
    // Her tab, not the welcome guide (stageLevelsStep's reason): the guide is marked done, as the app marks it once it is.
    const welcomeDone = join(home, "app-data", profile, "welcome-done");
    mkdirSync(dirname(welcomeDone), { recursive: true });
    if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
    const pickFile = join(root, "folder.pick");
    writeFileSync(pickFile, `${join(import.meta.dir, "fixtures", "acceptance-page")}\n`);
    // The Browser row's local fixture site, its names served to this app's browser (as the full run's first app has them).
    if (ids.includes("browser") && browserFixture === undefined) browserFixture = startBrowserFixture();
    // Whether MOSS's window is in front, for the rows that place a card (MOSS_TEST_MAIN_FRONT_FILE, test-marked and acceptance builds only): a headless run's windows are never the focused one.
    const frontFile = join(root, "main-front");
    const unitAppearance = join(root, "unit-appearance");
    // A key held in the window (the listen row's Ctrl+Shift+Space): main's own sendInputEvent from this file, as the full run's.
    const unitKeys = join(root, "unit-press-key");
    // The window's size from a file (MOSS_TEST_WINDOW_SIZE_FILE, "<width>x<height>"): only the picture job sets it.
    const unitSize = join(root, "unit-window-size");
    // The file pickers' answers (MOSS_TEST_PICK_FILES, `open=`/`save=` lines read at each pick; none = cancel): the office rows write it.
    const unitFilePicks = join(root, UNIT_FILE_PICKS);
    writeFileSync(unitFilePicks, "");
    // The quit seam's file (MOSS_TEST_QUIT_FILE): the office rows ask for one Quit with an answer to the unsaved-work question.
    const unitQuit = join(root, UNIT_QUIT_FILE);
    writeFileSync(unitQuit, "");
    // What the unit's app answers main's own question before "Fully automatic" (MOSS_TEST_QUESTION_FILE): the level row writes it; empty is Cancel.
    const unitQuestion = join(root, UNIT_QUESTION_FILE);
    writeFileSync(unitQuestion, "");
    const env = { ...baseEnv(), MOSS_TEST_QUIT_FILE: unitQuit, MOSS_TEST_QUESTION_FILE: unitQuestion, ...(browserFixture !== undefined ? { MOSS_TEST_BROWSER_NAMES: browserFixture.names } : {}), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", MOSS_TEST_APPEARANCE_FILE: unitAppearance, MOSS_TEST_PICK: pickFile, MOSS_TEST_PICK_FILES: unitFilePicks, MOSS_TEST_MAIN_FRONT_FILE: frontFile, MOSS_TEST_WINDOW_FILE: join(root, "unit-main-window"), MOSS_TEST_KEY_FILE: unitKeys, ...(custom !== undefined ? { MOSS_TEST_WINDOW_SIZE_FILE: unitSize } : {}), ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
    let launches = 0;
    const openApp = async (): Promise<void> => {
      const port = freePort();
      const scale = custom && process.env.MOSS_OFFICE_AUTHOR_PICTURES === "1" ? ["--force-device-scale-factor=2"] : [];
      proc = startChild(launches++ === 0 ? "unit-app" : `unit-app-${launches}`, app.exe, [...app.args, ...scale, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
      await until("the window's DevTools port", 120_000, async () => {
        if (!alive(proc!.proc)) fail(`the app exited (${proc!.proc.exitCode ?? proc!.proc.signalCode}): ${lastLines(proc!.log)}`);
        try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
      }, 500);
      rpc = (await appDriver()).client;
      await rpc.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
      await rpc.request("session.attach", { id: session });
    };
    await openApp();
    const launch = undefined;
    const press = keyPresser(unitKeys);
    const ctxOver = (): ExampleCtx => exampleCtxFor(cdp!, rpc!, proc!.log, pickFile, unitAppearance, frontFile, press, join(root, "unit-main-window"));
    const ctx = ctxOver();
    // The app quit as the owner's quit does and started again on the same engine: the ctx's handles (window, engine link, log) are renewed in place.
    const restartApp = async (closed?: () => Promise<void>): Promise<void> => {
      rpc?.close();
      cdp?.close();
      // The app's quit stops the engine with it (as the owner's quit does), and a new app finds no engine: it is started again first, as the reopen steps do.
      stoppingDaemon = true;
      try {
        await endChild(proc!.proc);
        if (lastDaemon !== undefined && alive(lastDaemon.proc)) await endChild(lastDaemon.proc, 20_000);
      } finally { stoppingDaemon = false; }
      await closed?.();
      try {
        await startDaemonProc();
        await openApp();
      } catch (err) { throw new Error(`the app could not be started again: ${why(err)}`); }
      Object.assign(ctx, ctxOver(), { restartApp });
    };
    ctx.restartApp = restartApp;
    if (custom !== undefined) {
      await custom(ctx, { setWindowSize: (width, height) => writeFileSync(unitSize, `${width}x${height}`) });
      return;
    }
    // The preview unit leaves its coding tab in front. Press the tool's card there, where the window drew it.
    if (ids.length === 1 && ids[0] === "preview-device") {
      ctx.turn = (id, text, ms) => turn(rpc!, id, text, ms, { press: { cdp: cdp!, log: proc!.log, inConversation: true } });
    }
    for (const [name, run] of uiRowRunners(ctx, session, launch, bot)) {
      if (!names.includes(name)) continue;
      const n = FULL_STEPS.indexOf(name) + 1;
      try {
        record(n, "PASS", await run());
      } catch (err) {
        record(n, statusOf(err), `${why(err)}${statusOf(err) === "FAIL" ? await failureShot(cdp!, n) : ""}`);
      }
    }
  } catch (err) {
    if (custom !== undefined) { console.error(`acceptance: craft pictures: the window couldn't be driven: ${why(err)}`); process.exitCode = 1; return; }
    for (const name of names) if (!rows.some((r) => r.name === name)) record(stepNumber(FULL_STEPS, name), statusOf(err), `the shard's window couldn't be driven: ${why(err)}`);
  } finally {
    rpc?.close();
    cdp?.close();
    if (proc !== undefined) await endChild(proc.proc);
  }
}

/** Main's key presses in one app's window, through the file it watches (MOSS_TEST_KEY_FILE): each new `n` is one press, or
 *  one event of a held key (`type`). One counter per file, shared by every row that presses there. */
function keyPresser(file: string): (key: string, modifiers: string[], type?: "down" | "repeat" | "up") => void {
  let n = 0;
  return (key, modifiers, type) => writeFileSync(file, JSON.stringify({ n: ++n, key, modifiers, ...(type !== undefined ? { type } : {}) }));
}

/** The examples' context over one app: its cards pressed in its window, main's picker, the fake's requests. */
function exampleCtxFor(cdp: Cdp, rpc: MossClient, log: string, pickFile: string, appearanceFile?: string, frontFile?: string, pressKey?: ExampleCtx["pressKey"], windowFile?: string): ExampleCtx {
  return {
    cdp, rpc, home, root, userHome, keychainFile: keychain, childReport: CHILD_REPORT,
    pictureOpenEditor(key) { return pictureOpenEditor(this, key); },
    // This app's own output and the home's app log, whichever it wrote to.
    appLog: () => `${readLog(log)}\n${readLog(join(home, "logs", "app.log"))}`,
    daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
    requests: () => fake?.requests ?? [],
    pick: (folder) => writeFileSync(pickFile, `${folder}\n`),
    pressCard: async (what, match) => {
      const card = await until(what, 30_000, async () => (await cards(rpc)).find(match), 500);
      await pressApprove(cdp, card, log);
      return card.id;
    },
    approveCard: async (id) => {
      const card = (await cards(rpc)).find((x) => x.id === id);
      if (card !== undefined) await approve(rpc, card, { log });
    },
    denyCard: async (id) => {
      const card = (await cards(rpc)).find((x) => x.id === id);
      if (card !== undefined) await deny(rpc, card, log);
    },
    // Its cards pressed in this app's window (the app that drew them logs to its own log, not the first app's).
    turn: (s, text, ms) => turn(rpc, s, text, ms, { press: { cdp, log } }),
    alwaysTurn: (s, text, ms) => turn(rpc, s, text, ms, { always: true, log }),
    pressAlwaysTurn: (s, text, ms) => turn(rpc, s, text, ms, { press: { cdp, log, always: true } }),
    answerTurn: (s, text, ms, pick) => turn(rpc, s, text, ms, { log, answer: async (card) => {
      const option = pick(card);
      await answerWith(rpc, card, option, log);
      return `a ${card.kind} card, answered ${option}`;
    } }),
    // The tool's own card is approved; the plugin's own question (a `confirm` card) is answered no.
    denyTurn: (s, text, ms) => turn(rpc, s, text, ms, { log, answer: async (card) => {
      if (card.kind === "confirm") { await deny(rpc, card, log); return `a ${card.kind} card, denied`; }
      const how = await approve(rpc, card, { log });
      return `a ${card.kind} card, approved${how === "always" ? " (Always allow)" : ""}`;
    } }),
    inspectTurn: (s, text, ms, inspect) => turn(rpc, s, text, ms, { press: { cdp, log }, inspect: async () => inspect() }),
    history: (s) => history(rpc, s),
    appCli: (words) => appCli(words),
    ...(appearanceFile !== undefined ? { setAppearance: (scheme: "dark" | "light" | "system") => writeFileSync(appearanceFile, scheme) } : {}),
    ...(frontFile !== undefined ? { setMainFront: (front: boolean) => writeFileSync(frontFile, front ? "front" : "back") } : {}),
    // The window seam's `state <n>` (a new word each time: the seam acts on a change): one line in the app's log of how Electron has the main window.
    ...(windowFile !== undefined ? { readWindow: () => writeFileSync(windowFile, `state ${Date.now()}`) } : {}),
    ...(pressKey !== undefined ? { pressKey } : {}),
    healFake: (id) => fake?.heal(id),
  };
}

/** The rows an app over Alpha's conversation drives after the window's steps, in the full run's order. */
/** Each row's runner: `session` is the code session the window opens on; `bot` Alpha's conversation, for the rows about a
 *  bot that run over the engine (a bot's builds). */
function uiRowRunners(ctx: ExampleCtx, session: string, launch?: Awaited<ReturnType<typeof launchSamples>>, bot: string = session): readonly (readonly [string, () => Promise<string>])[] {
  return [
    [EXAMPLE_NOTES_STEP, () => exampleNotesStep(ctx, session)],
    [EXAMPLE_WEATHER_STEP, () => exampleWeatherStep(ctx, session)],
    // The web tools only where the run's fake search backend answers them (as steps 14 and 15): never the real web.
    [BUNDLED_TOOLS_STEP, () => bundledToolsStep(ctx, session, skipWebTurns ? "--skip-web-turns: this tree's daemon has no fake web seam"
      : target !== "source" && outsideWorld === undefined ? "this packaged core has no test seam for the outside world" : true)],
    // The user's tool setting (off, on demand, always on) on the fixture plugin's tool, on the real path (lane TS).
    [TOOL_SETTING_STEP, () => toolSettingStep(ctx, bot)],
    // A change to the plugins' tools reaches a coding session on MOSS's own agent that is already running (lane AG).
    [CODE_TOOLS_STEP, () => codeToolsStep(ctx)],
    // A coding session whose turn failed stays open: the provider's reason, then the same session answers after a model switch (lane MC1k).
    [FAILED_TURN_STEP, () => failedTurnStep(ctx)],
    [CARDS_STEP, () => cardsStep(ctx)],
    // The engine's router (lane RT): a card with no session in the focused window's strip, the island with the window unfocused.
    [ROUTER_STEP, () => routerStep(ctx)],
    [CODE_WALK_STEP, () => codeWalkStep(ctx)],
    [CODE_TURNS_STEP, () => codeTurnsStep(ctx)],
    // The path the owner tries first: Alpha builds a plugin with the builder's tools, in her own conversation (her scratch).
    [WORKSHOP_STEP, () => workshopStep(ctx, bot)],
    // Coming back to her tab draws no stock layout and no empty conversation (the owner's report on try 14d).
    [TAB_FLASH_STEP, () => tabFlashStep(ctx, session, launch, tabFlashAlone ? TAB_FLASH_SLEEP_MS : undefined)],
    // The bots' js tool on the built-in browser, on the real path, against the run's own fixture site.
    [BROWSER_STEP, () => (browserFixture !== undefined ? browserStep(ctx, session, browserFixture, panelOpener(ctx.rpc), session) : Promise.reject(new Error("the run's browser fixture site isn't up")))],
    // The same built-in browser through OpenSky's js tool (the bot's own turn, over the attach broker).
    [OPENsky_BROWSER_STEP, () => (browserFixture !== undefined ? openskyBrowserStep(ctx, bot, browserFixture) : Promise.reject(new Error("the run's browser fixture site isn't up")))],
    // OpenSky's question app by app, answered each way.
    [APP_ACCESS_STEP, () => appAccessStep(ctx, session, bot)],
    // The window that shows a session goes small while its agent works with the whole screen.
    [SMALL_WINDOW_STEP, () => smallWindowStep(ctx, session)],
    // Stop, and the pause, while a script clicks in a loop.
    [STOP_CLICK_STEP, () => stopClickStep(ctx, session, bot)],
    // The Browser panel's device menu in a code session's window, the page read from itself and from the fixture's server.
    [DEVICE_STEP, () => (browserFixture !== undefined ? browserDeviceStep(ctx, browserFixture) : Promise.reject(new Error("the run's browser fixture site isn't up")))],
    // A plugin copied into the plugins folder by hand, a bare skill folder and a bare agent file (checklist 3.1, 1.32).
    [ARRIVALS_STEP, () => arrivalsStep(ctx, session)],
    // A plugin's add-ons of its own, its own question card, and the Plugins page's Restart (checklist 1.19, 2.3, 3.26).
    [ADDONS_STEP, () => addonsStep(ctx, session)],
    // The previous app's session, read on the Archive page (checklist 4.14).
    [ARCHIVE_STEP, () => archiveStep(ctx)],
    // An agent backend a plugin brings (ACP), on a fake agent in place of a vendor's CLI (checklist 1.51, 4.25).
    [ACP_BACKEND_STEP, () => acpBackendStep(ctx)],
    // Two coding sessions on a fake agent message each other through the bridge; one cannot reach a bot's conversation (lane CM, §9.5).
    [CANVAS_CROSS_SESSION_STEP, () => canvasCrossSessionStep(ctx)],
    [CANVAS_BOT_REACH_STEP, () => canvasBotReachStep(ctx)],
    // The session canvas's engine rows (lane CG, spec revision 20 §9.5): a child joined to its parent, a subagent row,
    // waiting on a background task with running winning, a code session's title on the light model.
    [CANVAS_CHILD_STEP, () => canvasChildStep(ctx, bot)],
    [CANVAS_SUBAGENT_STEP, () => canvasSubagentStep(ctx)],
    [CANVAS_WAITING_STEP, () => canvasWaitingStep(ctx)],
    [CANVAS_TITLE_STEP, () => canvasTitleStep(ctx)],
    [CANVAS_PROJECT_STEP, () => canvasProjectStep(ctx)],
    // MCP Apps (lane MA, §14.2 item 66): a tool's ui:// page drawn in an isolated view, and its own calls under the session's approvals.
    [MCP_APPS_VIEW_STEP, () => mcpAppsViewStep(ctx, session)],
    [MCP_APPS_ASKER_STEP, () => mcpAppsAskerStep(ctx, session)],
    [MCP_APPS_CALL_STEP, () => mcpAppsCallStep(ctx, session)],
    // The plugin builder's 15 examples installed and drawn on the app (checklist 5.4), and a bot's plugin that takes a plugin (5.12).
    [BUILDER_EXAMPLES_STEP, () => builderExamplesStep(ctx, session)],
    [WORKSHOP_POINTS_STEP, () => workshopPointsStep(ctx, bot)],
    // The Office plugin: its Sheets panel (the engine's download on the runner), a bot's edit and save of a file opened from the Files preview, an export, the panel's own Save.
    [OFFICE_FETCH_STEP, () => officeFetchStep(ctx)],
    [OFFICE_REOPEN_EARLY_STEP, () => officeReopenEarlyStep(ctx)],
    [OFFICE_SAVE_STEP, () => officeSaveStep(ctx)],
    [OFFICE_EXPORT_STEP, () => officeExportStep(ctx)],
    [OFFICE_PANEL_SAVE_STEP, () => officePanelSaveStep(ctx)],
    [OFFICE_DOCS_STEP, () => officeDocsStep(ctx)],
    [OFFICE_BIG_SAVE_STEP, () => officeBigSaveStep(ctx)],
    [OFFICE_PICTURES_STEP, () => officePicturesStep(ctx)],
    [OFFICE_OPEN_SAVE_STEP, () => officeOpenSaveStep(ctx)],
    [OFFICE_REOPEN_STEP, () => officeReopenStep(ctx)],
    [OFFICE_GUARD_STEP, () => officeGuardStep(ctx)],
    [OFFICE_SAVE_AS_STEP, () => officeSaveAsStep(ctx)],
    [OFFICE_KEY_STEP, () => officeKeyStep(ctx)],
    [OFFICE_LIBRARY_STEP, () => officeLibraryStep(ctx)],
    [OFFICE_LIBRARY_NAME_STEP, () => officeLibraryNameStep(ctx)],
    [OFFICE_KEPT_STEP, () => officeKeptStep(ctx)],
    [OFFICE_NAME_STEP, () => officeNameStep(ctx)],
    // The Creative plugin: its PDF and Vector panels (the engine's downloads on the runner), the save rules, the preview, the close question.
    [CREATIVE_PDF_STEP, () => creativePdfStep(ctx)],
    [CREATIVE_VECTOR_STEP, () => creativeVectorStep(ctx)],
    [CREATIVE_VECTOR_FIT_STEP, () => creativeVectorFitStep(ctx)],
    [CREATIVE_REFUSAL_STEP, () => creativeRefusalStep(ctx)],
    [CREATIVE_SVG_STEP, () => creativeSvgStep(ctx)],
    [CREATIVE_DISCARD_STEP, () => creativeDiscardStep(ctx)],
    [CREATIVE_PREVIEW_STEP, () => creativePreviewStep(ctx)],
    [CREATIVE_CLOSE_STEP, () => creativeCloseStep(ctx)],
    [CREATIVE_KEY_STEP, () => creativeKeyStep(ctx)],
    [CREATIVE_VIEW_STEP, () => creativeViewStep(ctx)],
    [CREATIVE_LIBRARY_NAME_STEP, () => creativeLibraryNameStep(ctx)],
    [CREATIVE_STROKE_STEP, () => creativeStrokeStep(ctx)],
    [CREATIVE_READ_STEP, () => creativeReadStep(ctx)],
    [OFFICE_HEADLESS_FIRST_STEP, () => officeHeadlessFirstStep(ctx)],
    [OFFICE_HEADLESS_SHEETS_STEP, () => officeHeadlessSheetsStep(ctx)],
    [OFFICE_HEADLESS_DOCS_DECK_STEP, () => officeHeadlessDocsDeckStep(ctx)],
    [OFFICE_OWN_COPY_STEP, () => officeOwnCopyStep(ctx)],
    [OFFICE_UPDATE_STEP, () => officeUpdateStep(ctx)],
    // The Design panel (FigCraft): a .figcraft saved in place, a .fig never, the person's own key press saving through the managed save, opening over unsaved work.
    [CREATIVE_DESIGN_STEP, () => creativeDesignStep(ctx)],
    [CREATIVE_DESIGN_FIG_STEP, () => creativeDesignFigStep(ctx)],
    [CREATIVE_DESIGN_OPEN_STEP, () => creativeDesignOpenStep(ctx)],
    [CREATIVE_DESIGN_KEY_STEP, () => creativeDesignKeyStep(ctx)],
    [CREATIVE_DESIGN_DISCARD_STEP, () => creativeDesignDiscardStep(ctx)],
    // A file of more than 8 MB in each: from there on the panel reads and writes it itself.
    [CREATIVE_LARGE_PDF_STEP, () => creativeLargePdfStep(ctx)],
    [CREATIVE_LARGE_VECTOR_STEP, () => creativeLargeVectorStep(ctx)],
    [CREATIVE_LARGE_DESIGN_STEP, () => creativeLargeDesignStep(ctx)],
    [CREATIVE_PHOTO_FIRST_STEP, () => creativePhotoFirstStep(ctx)],
    [CREATIVE_PHOTO_INVERT_STEP, () => creativePhotoInvertStep(ctx)],
    [CREATIVE_PHOTO_CONVERT_STEP, () => creativePhotoConvertStep(ctx)],
    [CREATIVE_PHOTO_LAYERS_STEP, () => creativePhotoLayersStep(ctx)],
    [CREATIVE_PHOTO_LOWER_STEP, () => creativePhotoLowerStep(ctx)],
    [CREATIVE_PHOTO_OWN_STEP, () => creativePhotoOwnStep(ctx)],
    // The Media plugin: its Video panel (the engine's download on the runner), the fence, the exports, the discard; then its Motion panel (open and save, the renders, the discard).
    [MEDIA_OPEN_SAVE_STEP, () => mediaOpenSaveStep(ctx)],
    [MEDIA_DEFERRED_STEP, () => mediaDeferredOpenStep(ctx)],
    [MEDIA_FENCE_STEP, () => mediaFenceStep(ctx)],
    [MEDIA_EXPORT_STEP, () => mediaExportStep(ctx)],
    [MEDIA_DISCARD_STEP, () => mediaDiscardStep(ctx)],
    [MEDIA_MOTION_OPEN_STEP, () => mediaMotionOpenStep(ctx)],
    [MEDIA_MOTION_GUARD_STEP, () => mediaMotionGuardStep(ctx)],
    [MEDIA_MOTION_RENDER_STEP, () => mediaMotionRenderStep(ctx)],
    [MEDIA_MOTION_DISCARD_STEP, () => mediaMotionDiscardStep(ctx)],
    [MEDIA_KEY_STEP, () => mediaKeyStep(ctx)],
    [MEDIA_KEPT_STEP, () => mediaKeptStep(ctx)],
    // MOSS Editor: opened with the server the build ships (no fetch), a file edited and saved; the server's folder unchanged.
    [EDITOR_OPEN_STEP, () => editorOpenStep(ctx)],
    [EDITOR_EDIT_STEP, () => editorEditStep(ctx)],
    [EDITOR_FOLDER_STEP, () => editorFolderStep(ctx)],
    [PANEL_CLOSE_HANG_STEP, () => panelCloseHangStep(ctx)],
    [EDITOR_LOOK_STEP, () => editorLookStep(ctx)],
    [EDITOR_STATE_SET_STEP, () => editorStateSetStep(ctx)],
    [EDITOR_STATE_BACK_STEP, () => editorStateBackStep(ctx)],
    [EDITOR_STATE_BACKUP_STEP, () => editorStateBackupStep(ctx)],
    [CREATIVE_LIBRARY_ADD_STEP, () => creativeLibraryAddStep(ctx)],
    [CREATIVE_LIBRARY_CLOSE_STEP, () => creativeLibraryCloseStep(ctx)],
    [CREATIVE_LIBRARY_EXPORT_STEP, () => creativeLibraryExportStep(ctx)],
    [CREATIVE_LIBRARY_OPEN_STEP, () => creativeLibraryOpenStep(ctx)],
    [CREATIVE_LIBRARY_BACKUP_STEP, () => creativeLibraryBackupStep(ctx)],
    [CREATIVE_LIBRARY_WAITING_STEP, () => creativeLibraryWaitingStep(ctx)],
    [CREATIVE_LIBRARY_RESTART_STEP, () => creativeLibraryRestartStep(ctx)],
    [CREATIVE_LIBRARY_BROKEN_STEP, () => creativeLibraryBrokenStep(ctx)],
    [CREATIVE_KEPT_STEP, () => creativeKeptStep(ctx)],
    // The device preview plugin against the real tool (a CI runner's own job): its OK card, then the engine's fetch of the tool.
    [PREVIEW_CARD_STEP, () => previewCardStep(ctx)],
    [PREVIEW_DOWNLOAD_STEP, () => previewDownloadStep(ctx)],
    // A plugin that holds a plugin, and the core's updates reaching the notifier plugins.
    [CHILD_STEP, () => childStep(ctx, bot)],
    [NOTIFY_STEP, () => notifyStep(ctx, session)],
    // The app records for a held talk button and hands the audio to Alpha's listening voice (a generated clip, never the microphone).
    [LISTEN_STEP, () => listenStep(ctx, session)],
    // A web page part, Alpha's own handle dragging the window, and the Review on a plugin's OK card.
    [WEB_STEP, () => webStep(ctx, session)],
    [DRAG_STEP, () => dragStep(ctx, session)],
    [REVIEW_STEP, () => reviewStep(ctx, session)],
    // A copy of the island and of the pill under other ids, behind their OK cards, takes the bundled two's place (F4).
    [SURFACE_COPY_STEP, () => surfaceCopyStep(ctx, session)],
    // A copy of the conversation under another id, behind its OK card, takes the bundled one's place and passes its rows (F2).
    [CONVERSATION_COPY_STEP, () => conversationCopyStep(ctx, session)],
    // A copy of the stage (the character part) under another id, behind its OK card, takes the bundled one's place: it draws a bot's figure and its report answers (F6).
    [STAGE_COPY_STEP, () => stageCopyStep(ctx, session)],
    // Mochi Maker: its panel drawn in a coding session, the editor booted from the build that comes with MOSS, one bot tool call changing the open model and a second reading it back.
    [MOCHI_MAKER_STEP, () => mochiMakerStep(ctx)],
    // Its projects' folders: a model made, brought in or dropped while a project is open is saved where the person picks, never over that project.
    [MOCHI_FOLDER_STEP, () => mochiFolderStep(ctx)],
    // A plugin's own server (host.outside.servers, outside.serve) framed by its sidebar page.
    [OUTSIDE_SERVERS_STEP, () => outsideServersStep(ctx)],
    // A plugin's own spawned program (host.outside.spawns, outside.spawn): a marker through its input and output, a stop, a clean end.
    [OUTSIDE_SPAWNS_STEP, () => outsideSpawnsStep(ctx)],
    // The microphone in a coding session's box and on the page a session is started from (a generated clip, never the microphone).
    [CODE_VOICE_STEP, () => codeVoiceStep(ctx)],
    // A coding session's own approval level, under its box.
    [SESSION_LEVEL_STEP, () => sessionLevelStep(ctx)],
    // A file and a picture with a message, from a session's box and from the new session page.
    [SESSION_FILES_STEP, () => sessionFilesStep(ctx)],
    // The answers of its permission card: the note, the key and the menu.
    [CARD_ANSWERS_STEP, () => cardAnswersStep(ctx)],
    // MOSS Code's Settings window: Escape, a press beside it, a text not kept yet, its search, a narrow window.
    [CODE_SETTINGS_STEP, () => codeSettingsStep(ctx)],
    // Its context card: the numbers, the size and Compact session.
    [CONTEXT_CARD_STEP, () => contextCardStep(ctx)],
    // A chat: its own folder, a message written anew, one delete for both versions.
    [CHAT_STEP, () => chatStep(ctx)],
    // A talk with a session, aloud (the fixture voice and a generated clip, never the microphone).
    [TALK_STEP, () => talkStep(ctx)],
    [AGENT_TERMINAL_STEP, () => agentTerminalStep(ctx)],
    [CARD_WHILE_HELD_STEP, () => cardWhileHeldStep(ctx)],
    [RUN_LINE_STEP, () => runLineStep(ctx)],
    // A question half answered while the person looks at another session.
    [QUESTION_KEPT_STEP, () => questionKeptStep(ctx)],
    // The text size, the app quit and opened again: last, since the window is a new one after it.
    [TEXT_SIZE_STEP, () => textSizeStep(ctx)],
  ] as const;
}

/** The stage row alone (--only-stage): the daemon, the dummy key through the app's own methods, the bot on the keyed model,
 *  the default-level turn (no card), then the row itself on its own app and daemon. */
async function stageOnlyRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, STAGE_STEP);
  let c: MossClient | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    const session = await until("the bot on the keyed model", 60_000, async () => {
      const b = (await c!.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b !== undefined && b.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
    }, 500);
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: session });
    // A transcript as long as a full run's: turns that raise no card (no app runs yet to be told of one).
    if (stageHistory > 0) {
      mkdirSync(dirname(ordinaryReadPath), { recursive: true, mode: 0o700 });
      writeFileSync(ordinaryReadPath, ordinaryReadValue);
      const asks = ["ACCEPTANCE-REPLY: say hello", `ACCEPTANCE-READ ${ordinaryReadPath}`, "ACCEPTANCE-WRITE-ORDINARY: write the file"];
      for (let i = 0; i < stageHistory; i++) {
        const t = await turn(c, session, asks[i % asks.length]!, 150_000);
        if (t.cards.length > 0) fail(`--stage-history turn ${i + 1} raised ${t.cards.join("; ")}`);
      }
      say(`--stage-history: ${stageHistory} turns in her conversation`);
    }
    await stageStep(c, session, true);
  } catch (err) {
    record(n, statusOf(err), `--only-stage setup: ${why(err)}`);
    return;
  } finally {
    c?.close();
  }
  await stageLevelsStep(app);
}

/** The workshop row alone (--only-workshop): the daemon, the dummy key through the app's own methods, Alpha on the
 *  keyed model, then the app over it (headless, its DevTools port, cards pressed in its window, main's picker for the
 *  peer bot's folder) and the row, as the full run's UI phase gives it. */
/** Puts Alpha back on the model she had before a row moved her (`bot.setUserLayer`). With bots as records the move writes her
 *  record, so clearing the user layer leaves her on the moved-to model: the model her record named is picked again the person's
 *  way (`bot.edit`), as `pickKeyedModel` first gave it. */
async function restoreAlphaModel(c: MossClient, before: string | null, kept: string | undefined): Promise<void> {
  await c.request("bot.setUserLayer", { id: "alpha", patch: { model: before } }).catch(() => undefined);
  if (before === null && kept !== undefined) await c.request("bot.edit", { id: "alpha", patch: { model: kept } }).catch(() => undefined);
}

/** One provider's turn on a running daemon: its bundled plugin signed in with the run's dummy key through its own
 *  sign-in (`plugin.auth.signIn`), Alpha moved to its model, one turn (`check` gives the verdict on the events and the
 *  requests its fake saw during it), and Alpha's model and the sign-in put back, so no later turn sees the key. */
async function providerTurn(c: MossClient, session: string, p: { plugin: string; model: string; key: string; prompt: string; seen: () => number; check: (events: Ev[], from: number) => string | undefined }): Promise<string> {
  let moved = false;
  let signedIn: number | undefined;
  /** Alpha's own model setting before the turn (null: none, the default's). */
  let before: string | null = null;
  /** The model her record names (picked by `bot.edit`), which the user layer's clearing does not bring back. */
  let kept: string | undefined;
  try {
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: p.plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${p.plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: p.plugin, index: entry!.index, key: p.key });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${p.plugin} ${signed.state}`);
    signedIn = entry!.index;
    const alpha = (await c.request<{ bot: { model: string; userLayer?: string[] } }>("bot.get", { id: "alpha" })).bot;
    before = alpha.userLayer?.includes("model") === true ? alpha.model : null;
    kept = alpha.model;
    await c.request("bot.setUserLayer", { id: "alpha", patch: { model: p.model } });
    moved = true;
    await until(`Alpha on ${p.model}`, 30_000, async () => {
      const b = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b?.model === p.model ? true : undefined;
    }, 300);
    const from = p.seen();
    const { events, cards: carded } = await turn(c, session, p.prompt, 150_000);
    const wrong = p.check(events, from);
    if (wrong !== undefined) fail(wrong);
    return `${p.model} (${p.seen() - from} request(s), key matched${carded.length ? `; cards: ${carded.join("; ")}` : ""})`;
  } finally {
    if (moved) await restoreAlphaModel(c, before, kept);
    if (signedIn !== undefined) await c.request("plugin.auth.signOut", { id: p.plugin, index: signedIn }).catch(() => undefined);
  }
}

/** The code-adapter clause on a running daemon: Alpha on Gemini (the Google plugin's code adapter in the plugin host),
 *  on OpenAI's Responses wire and on Groq's Chat Completions wire (the declarative plugins' generic adapters), each
 *  provider at the user's own endpoint (`providers.<id>.baseUrl`, the run's loopback fakes), each with the key stored
 *  through its own sign-in. */
async function codeAdapterTurn(c: MossClient, session: string): Promise<{ status: Status; detail: string }> {
  if (gemini === undefined || openAiWires.size !== OPENAI_WIRE_PROVIDERS.length) return { status: "BLOCKED", detail: "the run's provider fakes didn't start" };
  const g = gemini;
  try {
    const done: string[] = [];
    // Each provider's turn opens Alpha's runtime on the model plugins (their catalog, their code adapters), not the
    // compiled path a daemon's sessions use until they're up.
    done.push(await modelPluginsUp());
    done.push(`code adapter: ${await providerTurn(c, session, {
      plugin: GOOGLE_PLUGIN, model: GEMINI_MODEL, key: googleKey, prompt: "ACCEPTANCE-GEMINI: say hello", seen: () => g.requests.length,
      check: (events, from) => codeAdapterWrong({ replyText: JSON.stringify(events), requests: g.requests.slice(from), stop: stopOf(events), ...(errorsOf(events)[0] !== undefined ? { error: errorsOf(events)[0] } : {}) }),
    })}`);
    for (const p of OPENAI_WIRE_PROVIDERS) {
      const w = openAiWires.get(p.provider)!;
      done.push(`${p.wire === "responses" ? "Responses wire" : "Chat Completions wire"}: ${await providerTurn(c, session, {
        plugin: p.plugin, model: p.model, key: w.key, prompt: `ACCEPTANCE-OPENAI-WIRE ${p.provider}: say hello`, seen: () => w.fake.requests.length,
        check: (events, from) => openAiWireWrong({ provider: p.provider, wire: p.wire, model: p.model, replyText: JSON.stringify(events), requests: w.fake.requests.slice(from), stop: stopOf(events), ...(errorsOf(events)[0] !== undefined ? { error: errorsOf(events)[0] } : {}) }),
      })}`);
    }
    return { status: "PASS", detail: `each reply came from its provider's fake at the user's own endpoint: ${done.join("; ")}` };
  } catch (err) {
    return { status: statusOf(err), detail: why(err) };
  }
}

/** The third-party model clause on a running daemon (row 1.91): the acceptance-models fixture installed from a folder
 *  and its OK approved, its key stored through its own sign-in, Alpha moved to its model, one turn, then Alpha's model
 *  and the sign-in put back. Its provider is the run's own server on this computer (fake-models.ts), which its OK names
 *  by address and port and which answers only with the key the core placed: the reply in the conversation shows the
 *  key arrived. No test seam: it runs the same on a packaged app. */
async function thirdPartyModelTurn(c: MossClient, session: string): Promise<{ status: Status; detail: string }> {
  if (models === undefined) return { status: "BLOCKED", detail: "the run's model server didn't start" };
  let moved = false;
  let signedIn: number | undefined;
  let before: string | null = null;
  /** The model her record names (picked by `bot.edit`), which the user layer's clearing does not bring back. */
  let kept: string | undefined;
  try {
    const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", THIRD_PARTY_PLUGIN);
    placeModelsFixture(join(import.meta.dir, "fixtures", THIRD_PARTY_PLUGIN), folder, models.port);
    const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    const card = await until(`${installed.id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
    const cardText = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: card.id })).card);
    if (!cardText.includes(`127.0.0.1:${models.port}`)) fail(`its OK card doesn't name the address on this computer it reaches (127.0.0.1:${models.port})`);
    await approve(c, card);
    await until(`${installed.id} to run after its OK`, 60_000, async () => {
      const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
      return st === "enabled" || st === "running" ? st : undefined;
    });
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: installed.id });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${installed.id} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: installed.id, index: entry!.index, key: THIRD_PARTY_KEY });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${installed.id} ${signed.state}`);
    signedIn = entry!.index;
    const alpha = (await c.request<{ bot: { model: string; userLayer?: string[] } }>("bot.get", { id: "alpha" })).bot;
    before = alpha.userLayer?.includes("model") === true ? alpha.model : null;
    kept = alpha.model;
    // Its model is in the catalog once the model plugins have rebuilt on its OK.
    // As the user's picker: the model is offered once the model plugins are up and have rebuilt on the plugin's OK.
    await modelPluginsUp();
    await until(`${THIRD_PARTY_MODEL} listed by models.list`, 60_000, async () => ((await c.request<{ models: { id: string }[] }>("models.list", {}).catch(() => undefined))?.models.some((m) => m.id === THIRD_PARTY_MODEL) ? true : undefined), 500);
    // A model no plugin that is on offers is refused in the picker's words (its model listed: the rebuild on its OK is done, nothing settles).
    const bogus = `${THIRD_PARTY_PLUGIN}/not-a-model-it-offers`;
    const refusedSet = await c.request("bot.setUserLayer", { id: "alpha", patch: { model: bogus } }).then(() => undefined, (e: unknown) => why(e));
    if (refusedSet === undefined || !refusedSet.includes(`${bogus} isn't offered by any plugin that is on`)) fail(`bot.setUserLayer took ${bogus}, which no plugin offers (${refusedSet ?? "applied"})`);
    await until(`${THIRD_PARTY_MODEL} to be a model Alpha can run`, 60_000, async () => {
      const set = await c.request<{ applied?: boolean }>("bot.setUserLayer", { id: "alpha", patch: { model: THIRD_PARTY_MODEL } }).catch(() => undefined);
      if (set === undefined) return undefined;
      moved = true;
      const b = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b?.model === THIRD_PARTY_MODEL ? true : undefined;
    }, 500);
    const seen = models.requests.length;
    const { events, cards: carded } = await turn(c, session, "ACCEPTANCE-THIRDPARTY: say hello", 150_000);
    const mine = models.requests.slice(seen);
    const said = JSON.stringify(events);
    if (mine.length === 0) fail(`the turn never reached the plugin's provider on this computer: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
    if (!mine.some((r) => r.keyMatched)) fail("the plugin's provider got the turn without the key stored through its sign-in");
    if (!said.includes("ACCEPTANCE-THIRDPARTY-OK")) fail(`the provider answered, but its reply isn't in the conversation: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
    return { status: "PASS", detail: `Alpha on ${THIRD_PARTY_MODEL}: ${installed.id}'s own adapter answered through the plugin host, its provider on this computer (127.0.0.1:${models.port}, named on its OK) reached with the key stored through its sign-in (${mine.length} request(s), key matched)${carded.length ? `; cards: ${carded.join("; ")}` : ""}` };
  } catch (err) {
    return { status: statusOf(err), detail: why(err) };
  } finally {
    if (moved) await restoreAlphaModel(c, before, kept);
    if (signedIn !== undefined) await c.request("plugin.auth.signOut", { id: THIRD_PARTY_PLUGIN, index: signedIn }).catch(() => undefined);
  }
}

/** The oauth-pkce clause on a running daemon (row 1.16): the acceptance-oauth fixture installed from a folder and its
 *  OK approved (naming the OAuth server's address), its sign-in started through `plugin.auth.signIn`, which runs the
 *  core's own PKCE flow (`runLoginFlow`: its loopback callback on OAUTH_CALLBACK_PORT, the code exchanged with the
 *  verifier). The run is the browser: it fetches the authorize URL the sign-in answers with and delivers the server's
 *  redirect to the core's callback; it opens no window. Then Alpha's turn on the plugin's model, whose keyed fetch must
 *  carry a live token: near its expiry (renewed first) and after a 401 (renewed once, the call retried). What it can't
 *  cover: a real provider's consent page and its account, and the app opening the URL in the person's browser. */
async function oauthSignInTurn(c: MossClient, session: string): Promise<{ status: Status; detail: string }> {
  if (oauthServer === undefined) return { status: "BLOCKED", detail: "the run's OAuth server didn't start" };
  const o = oauthServer;
  let moved = false;
  let signedIn: number | undefined;
  let before: string | null = null;
  /** The model her record names (picked by `bot.edit`), which the user layer's clearing does not bring back. */
  let kept: string | undefined;
  try {
    const folder = join(stateDir !== undefined ? userHome : root, "plugin-src", OAUTH_PLUGIN);
    placeOAuthFixture(join(import.meta.dir, "fixtures", OAUTH_PLUGIN), folder, o.port);
    const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    const card = await until(`${installed.id}'s OK card`, 30_000, async () => (await cards(c)).find((k) => (installed.card !== undefined && k.id === installed.card) || k.pluginId === installed.id));
    const cardText = JSON.stringify((await c.request<{ card: Card }>("card.get", { id: card.id })).card);
    if (!cardText.includes(`127.0.0.1:${o.port}`)) fail(`its OK card doesn't name the OAuth server's address on this computer (127.0.0.1:${o.port})`);
    await approve(c, card);
    await until(`${installed.id} to run after its OK`, 60_000, async () => {
      const st = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
      return st === "enabled" || st === "running" ? st : undefined;
    });
    const auth = await c.request<{ auth: { index: number; method: string; state: string }[] }>("plugin.auth.list", { id: installed.id });
    const entry = auth.auth.find((a) => a.method === "oauth-pkce");
    if (entry === undefined) fail(`plugin.auth.list ${installed.id} has no oauth-pkce entry`);
    const started = await c.request<{ state: string; authorizeUrl?: string }>("plugin.auth.signIn", { id: installed.id, index: entry!.index });
    signedIn = entry!.index;
    if (started.authorizeUrl === undefined || !started.authorizeUrl.startsWith(`${o.url}/authorize?`)) fail(`plugin.auth.signIn answered ${started.state} with no authorize URL at the run's OAuth server`);
    // The browser's part, done by the run: the authorize page redirects to the core's loopback callback with a code.
    const consent = await fetch(started.authorizeUrl!, { redirect: "manual" });
    const callback = consent.headers.get("location");
    if (consent.status !== 302 || callback === null) fail(`the OAuth server didn't accept the authorize request (${consent.status}: ${(await consent.text()).slice(0, 200)})`);
    const delivered = await fetch(callback!);
    if (!delivered.ok) fail(`the core's callback refused the redirect (${delivered.status})`);
    await until(`${installed.id} signed in`, 30_000, async () => {
      const v = (await c.request<{ auth: { index: number; state: string; reason?: string }[] }>("plugin.auth.list", { id: installed.id })).auth.find((a) => a.index === entry!.index);
      if (v?.state === "failed") fail(`the sign-in failed: ${v.reason ?? "no reason"}`);
      return v?.state === "signed-in" ? true : undefined;
    }, 300);
    if (o.seen.exchanged !== 1) fail(`the code was exchanged ${o.seen.exchanged} time(s) (refused: ${o.seen.refusedExchanges})`);
    if (o.seen.refusedExchanges > 0) fail(`the OAuth server refused ${o.seen.refusedExchanges} exchange(s)`);
    const alpha = (await c.request<{ bot: { model: string; userLayer?: string[] } }>("bot.get", { id: "alpha" })).bot;
    before = alpha.userLayer?.includes("model") === true ? alpha.model : null;
    kept = alpha.model;
    // As the user's picker: the model is offered once the model plugins are up and have rebuilt on the plugin's OK.
    await modelPluginsUp();
    await until(`${OAUTH_MODEL} listed by models.list`, 60_000, async () => ((await c.request<{ models: { id: string }[] }>("models.list", {}).catch(() => undefined))?.models.some((m) => m.id === OAUTH_MODEL) ? true : undefined), 500);
    await until(`${OAUTH_MODEL} to be a model Alpha can run`, 60_000, async () => {
      const set = await c.request<{ applied?: boolean }>("bot.setUserLayer", { id: "alpha", patch: { model: OAUTH_MODEL } }).catch(() => undefined);
      if (set === undefined) return undefined;
      moved = true;
      const b = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b?.model === OAUTH_MODEL ? true : undefined;
    }, 500);
    // Two turns: the first with the token near its expiry (the server's tokens live 30 s, inside the core's renewal
    // window: renewed before the call), the second after the server revoked every token (a 401: renewed once, the call
    // retried once).
    const oneTurn = async (label: string, prompt: string): Promise<{ carded: string[]; requests: number }> => {
      const from = o.seen.turns.length;
      const refreshedBefore = o.seen.refreshed;
      const { events, cards: carded } = await turn(c, session, prompt, 150_000);
      const mine = o.seen.turns.slice(from);
      if (mine.length === 0) fail(`${label}: the turn never reached the plugin's provider: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
      if (!mine.some((t) => t.bearerMatched)) fail(`${label}: the plugin's provider got the turn without a live token`);
      if (o.seen.refreshed <= refreshedBefore) fail(`${label}: the core didn't renew the token at the plugin's token endpoint`);
      if (!JSON.stringify(events).includes("ACCEPTANCE-OAUTH-OK")) fail(`${label}: the provider answered, but its reply isn't in the conversation: stop ${stopOf(events)}`);
      return { carded, requests: mine.length };
    };
    const near = await oneTurn("near expiry", "ACCEPTANCE-OAUTH: say hello");
    o.revoke();
    const after401 = await oneTurn("after a 401", "ACCEPTANCE-OAUTH: say hello again");
    const carded = [...near.carded, ...after401.carded];
    return { status: "PASS", detail: `${installed.id} signed in through the core's PKCE flow (authorize, the redirect delivered to the core's callback, the code exchanged once with its verifier); Alpha's turns on ${OAUTH_MODEL} carried a renewed token, near expiry (renewed before the call) and after a 401 (renewed once, retried), ${o.seen.refreshed} renewal(s) at the plugin's token endpoint${carded.length ? `; cards: ${carded.join("; ")}` : ""}; not covered: a real provider's consent page and account, the app opening the URL in a browser` };
  } catch (err) {
    return { status: statusOf(err), detail: why(err) };
  } finally {
    if (moved) await restoreAlphaModel(c, before, kept);
    if (signedIn !== undefined) await c.request("plugin.auth.signOut", { id: OAUTH_PLUGIN, index: signedIn }).catch(() => undefined);
  }
}

/** The scheduled routine clause on a running daemon, Alpha on the run's keyed model: her Routine tool makes a routine
 *  that runs every 15 s; nothing presses run now; its schedule fires it, and routine.runs lists the finished run, done,
 *  with its side thread's reply. Its file is deleted at the end, whatever happened, so nothing of it fires later. */
async function scheduledRoutineTurn(c: MossClient, session: string): Promise<{ status: Status; detail: string }> {
  const tag = routineTag(randomBytes(4).toString("hex"));
  let file: string | undefined;
  let id: string | undefined;
  try {
    const createdAt = Date.now();
    const asked = fake!.requests.length;
    const made = await turn(c, session, callText("CreateRoutine", { name: ROUTINE_NAME, instructions: tag, schedule: ROUTINE_SCHEDULE, thread: "fork" }), 150_000);
    const mine = fake!.requests.slice(asked);
    const calls = mine.map((r) => r.toolUse).filter((t): t is string => t !== undefined);
    if (!calls.some((t) => t === "CreateRoutine" || t.endsWith("__CreateRoutine"))) fail(`Alpha was offered no CreateRoutine (calls: ${calls.join(", ") || "none"}; stop ${stopOf(made.events)})`);
    const result = mine.map((r) => r.toolResult).find((r) => r !== undefined);
    if (result === undefined || result.isError) fail(`Routine ${result === undefined ? "gave no result" : `failed: ${result.text.slice(0, 300)}`}`);
    type Listed = { id: string; name: string; file: string; state: string; triggers: { type: string; summary: string }[]; nextRunAt?: number };
    const listed = await until("the routine in routine.list", 30_000, async () => (await c.request<{ routines: Listed[] }>("routine.list", { bot: "alpha" })).routines.find((r) => r.name === ROUTINE_NAME));
    id = listed.id;
    file = join(home, "routines", "alpha", basename(listed.file));
    if (!existsSync(file)) fail(`routine.list names its file ${listed.file}, which isn't at ${file}`);
    if (listed.state !== "active") fail(`it is ${listed.state}, not active`);
    if (!listed.triggers.some((t) => t.type === "schedule")) fail(`its triggers are ${JSON.stringify(listed.triggers)}, with no schedule`);
    if (listed.nextRunAt === undefined || listed.nextRunAt > Date.now() + 20_000) fail(`its next run is ${listed.nextRunAt === undefined ? "unset" : `${Math.round((listed.nextRunAt - Date.now()) / 1000)} s away`}, not within its 15 s`);
    // Nothing presses run now: the only way it runs is its schedule.
    let runs: RunSeen[] = [];
    const check = () => scheduledRunWrong({ id: listed.id, runs, createdAt, tag, mainSession: session });
    await until("its schedule to fire it and the run to finish", 90_000, async () => {
      runs = (await c.request<{ runs: RunSeen[] }>("routine.runs", { id: listed.id })).runs;
      return check() === undefined ? true : undefined;
    }, 1_000).catch((err: unknown) => fail(`${check() ?? why(err)} (waited 90 s)`));
    const done = runs.find((r) => r.routine === listed.id && r.outcome === "done")!;
    const sideAsked = fake!.requests.slice(asked).filter((r) => r.lastUserText.includes(tag)).length;
    if (sideAsked === 0) fail("no request of its side thread reached the model");
    // Its report reached Alpha as a notification (not drawn raw), she took a turn on it, and her written reply
    // is in her conversation.
    await until("her written reply to the scheduled run's report", 90_000, async () => {
      const events = (await c.request<{ events: { type: string; text?: string; sideThread?: string }[] }>("bot.conversation", { id: "alpha", limit: 400 })).events;
      if (events.some((e) => e.type === "routine_result" && e.sideThread === done.session)) fail("the raw result of the scheduled run is drawn in her conversation beside her notification");
      const notice = events.find((e) => e.type === "routine_notification" && e.sideThread === done.session);
      if (notice === undefined) return undefined;
      if (!(notice.text ?? "").includes(`ACCEPTANCE-REPLY-OK ${tag}`)) fail(`the scheduled run's notification isn't its side thread's reply: ${(notice.text ?? "").slice(0, 200)}`);
      const askedModel = fake!.requests.slice(asked).some((q) => q.lastUserText.includes(`<routine-result`) && q.lastUserText.includes(tag));
      if (!askedModel) return undefined;
      return events.some((e) => e.type === "assistant_message" && (e.text ?? "").includes(tag)) ? true : undefined;
    }, 1_000).catch((err: unknown) => fail(`the scheduled run's report was not written up by Alpha: ${why(err)}`));
    // Removed as the Routine tool says a routine is: its file deleted. It leaves routine.list, so it fires no more.
    rmSync(file, { force: true });
    await until("the routine gone from routine.list once its file is deleted", 30_000, async () => ((await c.request<{ routines: Listed[] }>("routine.list", { bot: "alpha" })).routines.some((r) => r.id === listed.id) ? undefined : true), 500);
    file = undefined;
    return { status: "PASS", detail: `Routine "${ROUTINE_NAME}" (${listed.triggers.map((t) => t.summary).join(", ")}) made with ${made.cards.length ? `cards: ${made.cards.join("; ")}` : "no card"}; its schedule fired it ${Math.round((done.startedAt - createdAt) / 1000)} s after it was made, no run now; routine.runs: ${runs.filter((r) => r.routine === listed.id).map((r) => r.outcome).join(", ")} (side thread ${done.session}, ${sideAsked} request(s), its reply as the summary); its file deleted, gone from routine.list` };
  } catch (err) {
    return { status: statusOf(err), detail: why(err) };
  } finally {
    if (file !== undefined) rmSync(file, { force: true });
    if (id !== undefined) await until("the routine gone", 15_000, async () => ((await c.request<{ routines: { id: string }[] }>("routine.list", { bot: "alpha" }).catch(() => ({ routines: [] }))).routines.some((r) => r.id === id) ? undefined : true), 500).catch(() => undefined);
  }
}

/** The scheduled routine row alone (--only-scheduled-routine): the daemon, the dummy key through the Anthropic plugin's
 *  sign-in, Alpha on the keyed model, then the clause over the app's methods. */
async function routineOnlyRun(): Promise<void> {
  const n = stepNumber(FULL_STEPS, SCHEDULED_ROUTINE_STEP);
  let c: MossClient | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    const session = await until("the bot on the keyed model", 60_000, async () => {
      const b = (await c!.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b !== undefined && b.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
    }, 500);
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: session });
    const out = await scheduledRoutineTurn(c, session);
    record(n, out.status, out.detail);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
  }
}

/** The oauth-pkce row alone (--only-oauth-sign-in): the daemon, then the clause over the app's methods. */
async function oauthOnlyRun(): Promise<void> {
  const n = stepNumber(FULL_STEPS, OAUTH_SIGN_IN_STEP);
  let c: MossClient | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const session = await alphaSession(c);
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: session });
    const out = await oauthSignInTurn(c, session);
    record(n, out.status, out.detail);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
  }
}

/** The third-party model row alone (--only-third-party-model): the daemon, then the clause over the app's methods. */
async function thirdPartyOnlyRun(): Promise<void> {
  const n = stepNumber(FULL_STEPS, THIRD_PARTY_MODEL_STEP);
  let c: MossClient | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const session = await alphaSession(c);
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: session });
    const out = await thirdPartyModelTurn(c, session);
    record(n, out.status, out.detail);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
  }
}

/** Alpha's main conversation, once the bots' side answers (it comes up after the daemon's socket, so a call made at
 *  once may find `bot.list` not served yet). */
async function alphaSession(c: MossClient): Promise<string> {
  return until("Alpha's main conversation (bot.list)", 120_000, async () => {
    const bots = await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {}).catch(() => undefined);
    return bots?.bots.find((b) => b.id === "alpha")?.mainSession;
  }, 500);
}

/** The code-adapter row alone (--only-code-adapter): the daemon, then the clause over the app's methods. */
async function codeAdapterOnlyRun(): Promise<void> {
  const n = stepNumber(FULL_STEPS, CODE_ADAPTER_STEP);
  let c: MossClient | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const session = await alphaSession(c);
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: session });
    const out = await codeAdapterTurn(c, session);
    record(n, out.status, out.detail);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
  }
}

async function workshopOnlyRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, WORKSHOP_STEP);
  let c: MossClient | undefined;
  let proc: { proc: ChildProcess; log: string } | undefined;
  let cdp: Cdp | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    const session = await until("the bot on the keyed model", 60_000, async () => {
      const b = (await c!.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b !== undefined && b.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
    }, 500);
    c.close();
    c = undefined;
    // Her tab, not the welcome guide (stageLevelsStep's reason): the guide is marked done, as the app marks it once it is.
    const welcomeDone = join(home, "app-data", profile, "welcome-done");
    mkdirSync(dirname(welcomeDone), { recursive: true });
    if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
    const pickFile = join(root, "folder.pick");
    writeFileSync(pickFile, `${join(import.meta.dir, "fixtures", "acceptance-page")}\n`);
    const port = freePort();
    const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", MOSS_TEST_PICK: pickFile, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
    proc = startChild("workshop-app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc!.proc)) fail(`the app exited (${proc!.proc.exitCode ?? proc!.proc.signalCode}): ${lastLines(proc!.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    const rpc = (await appDriver()).client;
    c = rpc;
    await rpc.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await rpc.request("session.attach", { id: session });
    const log = proc.log;
    const ctx: ExampleCtx = {
      cdp: cdp!, rpc, home, root, userHome, keychainFile: keychain, childReport: CHILD_REPORT,
      appLog: () => `${readLog(log)}\n${readLog(join(home, "logs", "app.log"))}`,
      daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
      requests: () => fake?.requests ?? [],
      pick: (folder) => writeFileSync(pickFile, `${folder}\n`),
      pressCard: async (what, match) => {
        const card = await until(what, 30_000, async () => (await cards(rpc)).find(match), 500);
        await pressApprove(cdp!, card, log);
        return card.id;
      },
      approveCard: async (id) => { const card = (await cards(rpc)).find((x) => x.id === id); if (card !== undefined) await approve(rpc, card, { log }); },
      denyCard: async (id) => { const card = (await cards(rpc)).find((x) => x.id === id); if (card !== undefined) await deny(rpc, card, log); },
      turn: (s2, text, ms) => turn(rpc, s2, text, ms, { press: { cdp: cdp!, log } }),
      history: (s2) => history(rpc, s2),
      appCli: (words) => appCli(words),
    };
    record(n, "PASS", await workshopStep(ctx, session));
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    cdp?.close();
    if (proc !== undefined) await endChild(proc.proc);
  }
}

/** The tab-flash row alone (--only-tab-flash): the daemon, the dummy key through the app's own methods, Alpha on the
 *  keyed model, then the app over it (headless, its DevTools port, the window's start sampled) and the row. */
/** --only-ui: the daemon, the dummy key, Alpha on the keyed model, then the app over it and just the window steps asked for
 *  (uiPhase with `onlyUi`: no quit and reopen, no example steps). */
async function onlyUiRun(app: { exe: string; args: string[] }): Promise<void> {
  const rowsWanted = uiRowNumbers(onlyUi!);
  let c: MossClient | undefined;
  let session: string | undefined;
  try {
    // What an earlier MOSS kept of the person's own figure, before the home's first daemon moves it (the figure pack row).
    if (onlyUi!.includes(UI_STEPS.indexOf(FIGURE_PACK_STEP))) seedOldFigure(home);
    await startDaemonProc();
    c = (await appDriver()).client;
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    session = await until("the bot on the keyed model", 60_000, async () => {
      const b = (await c!.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b !== undefined && b.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
    }, 500);
    // Her tab, not the welcome guide: the guide is marked done, as the app marks it once it is.
    const welcomeDone = join(home, "app-data", profile, "welcome-done");
    mkdirSync(dirname(welcomeDone), { recursive: true });
    if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
  } catch (err) {
    for (const n of rowsWanted) record(n, statusOf(err), `--only-ui setup: ${why(err)}`);
    return;
  } finally {
    c?.close();
  }
  await uiPhase(app, true, session, pressing);
}

async function tabFlashOnlyRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, TAB_FLASH_STEP);
  let c: MossClient | undefined;
  let proc: { proc: ChildProcess; log: string } | undefined;
  let cdp: Cdp | undefined;
  try {
    await startDaemonProc();
    c = (await appDriver()).client;
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    const session = await until("the bot on the keyed model", 60_000, async () => {
      const b = (await c!.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
      return b !== undefined && b.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
    }, 500);
    c.close();
    c = undefined;
    // Her tab, not the welcome guide (stageLevelsStep's reason): the guide is marked done, as the app marks it once it is.
    const welcomeDone = join(home, "app-data", profile, "welcome-done");
    mkdirSync(dirname(welcomeDone), { recursive: true });
    if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
    const pickFile = join(root, "folder.pick");
    writeFileSync(pickFile, `${join(import.meta.dir, "fixtures", "acceptance-page")}\n`);
    const port = freePort();
    const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", MOSS_TEST_PICK: pickFile, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
    proc = startChild("tab-flash-app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc!.proc)) fail(`the app exited (${proc!.proc.exitCode ?? proc!.proc.signalCode}): ${lastLines(proc!.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 100);
    // The window's start, sampled from the moment the shell is there.
    const launch = await launchSamples(cdp!);
    const rpc = (await appDriver()).client;
    c = rpc;
    await rpc.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await rpc.request("session.attach", { id: session });
    const log = proc.log;
    const ctx: ExampleCtx = {
      cdp: cdp!, rpc, home, root, userHome, keychainFile: keychain, childReport: CHILD_REPORT,
      appLog: () => `${readLog(log)}\n${readLog(join(home, "logs", "app.log"))}`,
      daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
      requests: () => fake?.requests ?? [],
      pick: (folder) => writeFileSync(pickFile, `${folder}\n`),
      pressCard: async (what, match) => {
        const card = await until(what, 30_000, async () => (await cards(rpc)).find(match), 500);
        await pressApprove(cdp!, card, log);
        return card.id;
      },
      approveCard: async (id) => { const card = (await cards(rpc)).find((x) => x.id === id); if (card !== undefined) await approve(rpc, card, { log }); },
      denyCard: async (id) => { const card = (await cards(rpc)).find((x) => x.id === id); if (card !== undefined) await deny(rpc, card, log); },
      turn: (s2, text, ms) => turn(rpc, s2, text, ms, { press: { cdp: cdp!, log } }),
      history: (s2) => history(rpc, s2),
    };
    record(n, "PASS", await tabFlashStep(ctx, session, launch, TAB_FLASH_SLEEP_MS));
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    cdp?.close();
    if (proc !== undefined) await endChild(proc.proc);
  }
}

/** The Browser-tool row alone (--only-browser): the daemon, the dummy key through the app's own methods, Alpha on the
 *  keyed model, then the app over it (headless, its DevTools port, the window's start sampled) and the row. */
async function browserOnlyRun(app: { exe: string; args: string[] }, o: { withHost?: boolean; row?: "browser" | "surface-copy" } = {}): Promise<void> {
  // lane HS: with `row: "surface-copy"`, the island and pill copies' row (65) runs on this same hosted setup instead.
  const n = stepNumber(FULL_STEPS, o.row === "surface-copy" ? SURFACE_COPY_HOST_STEP : o.withHost === true ? BROWSER_HOST_STEP : BROWSER_STEP);
  let c: MossClient | undefined;
  let proc: { proc: ChildProcess; log: string } | undefined;
  let cdp: Cdp | undefined;
  // lane HS: with the background host (`--units browser-host`): the engine starts it from this checkout, the pages run in
  // it, and a card is pressed where the router put it (the host's island, or the window).
  let hostCdp: Cdp | undefined;
  const hostLog = join(home, "logs", "host.out.log");
  try {
    if (o.withHost === true) {
      if (target !== "source") fail("the browser rows with a host need the engine's source seam (MOSS_HOST_COMMAND)");
      browserFixture = startBrowserFixture();
      const hostPort = freePort();
      const hostApp = hostAppCopy(app);
      const hostCommand = hostCommandOf([hostApp.exe, ...hostApp.args, "--moss-program=host", "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${hostPort}`]);
      // CI's Linux acceptance sets MOSS_TEST_VISIBLE_ON_XVFB (the workflow's own variable): the host's surfaces are then real, visible windows on the
      // virtual display when the host itself finds Xvfb there (xvfb-visible.ts); nothing here sets it, so a run on a person's machine is unchanged.
      const d = await startDaemonProc({ MOSS_HOST_COMMAND: hostCommand, MOSS_TEST_BROWSER_NAMES: browserFixture.names, MOSS_TEST_SEALED_PRESS: "1", MOSS_DEV_DEBUG: "1", ...(process.env.MOSS_TEST_VISIBLE_ON_XVFB === "1" ? { MOSS_TEST_VISIBLE_ON_XVFB: "1", ...(process.env.CI !== undefined ? { CI: process.env.CI } : {}), ...(process.env.DISPLAY !== undefined ? { DISPLAY: process.env.DISPLAY } : {}) } : {}) });
      // The host and the agents start independently. Both must be ready before our one agent.start.
      await until("the host and the engine's agents, ready", 120_000, () => {
        const p = hostLockPid(home);
        if (p !== undefined) startedHosts.add(p);
        if (!alive(d.proc)) fail(`the engine exited during browser setup: ${lastLines(d.log)}`);
        return enginePartsReady(readLog(d.log), true) ? true : undefined;
      }, 500, () => readyCount(readLog(d.log)) > 0 ? "the host is ready but the engine hasn't reported its agents up" : hostWhy(d.log));
      hostCdp = await until("the host's DevTools port", 60_000, async () => { try { return await Cdp.connect(hostPort); } catch { return undefined; } }, 250);
    } else await nodeUp("the browser row", await startDaemonProc());
    c = (await appDriver()).client;
    const plugin = "moss/model-anthropic";
    const auth = await c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin });
    const entry = auth.auth.find((a) => a.method === "api-key");
    if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
    const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
    if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
    // The Browser calls come from a code session on the keyed model (its tab is the one MOSS Code's panel may show; a bot's
    // tab is never drawn there), started the app's way. With bots as records a fresh home's Alpha has no model until
    // `bot.edit` gives her one, so waiting for "the bot on the keyed model" here could never end.
    const session = await keyedCodeSession(c);
    // The pill sends to Alpha (a bot's conversation, the pill's own default target), so the copy row reads her conversation, not
    // the code session's: the words the pill sends are in hers.
    const alphaConversation = o.row === "surface-copy" ? (await until("Alpha's conversation", 60_000, async () => (await c!.request<{ bots: { id: string; mainSession?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.mainSession, 500)) : undefined;
    c.close();
    c = undefined;
    // Her tab, not the welcome guide (stageLevelsStep's reason): the guide is marked done, as the app marks it once it is.
    const welcomeDone = join(home, "app-data", profile, "welcome-done");
    mkdirSync(dirname(welcomeDone), { recursive: true });
    if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
    const pickFile = join(root, "folder.pick");
    writeFileSync(pickFile, `${join(import.meta.dir, "fixtures", "acceptance-page")}\n`);
    const port = freePort();
    browserFixture ??= startBrowserFixture();
    const frontFile = join(root, "main-front");
    const env = { ...baseEnv(), MOSS_TEST_BROWSER_NAMES: browserFixture.names, MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", MOSS_TEST_PICK: pickFile, MOSS_TEST_MAIN_FRONT_FILE: frontFile, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
    proc = startChild("browser-app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc!.proc)) fail(`the app exited (${proc!.proc.exitCode ?? proc!.proc.signalCode}): ${lastLines(proc!.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 100);
    const rpc = (await appDriver()).client;
    c = rpc;
    await rpc.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await rpc.request("session.attach", { id: session });
    if (alphaConversation !== undefined) await rpc.request("session.attach", { id: alphaConversation });
    const log = proc.log;
    // Where the router put a card (the window's log): the host's island takes its press there, the window elsewhere.
    let hostPresses = 0;
    let windowPresses = 0;
    const lastPlace = (card: Card) => [...readLog(log).matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].at(-1)?.[1];
    const onHostIsland = (card: Card) => hostCdp !== undefined && lastPlace(card) === "island";
    // The card is seen over RPC the moment the engine raises it, and the window's log hears of it (and of its placement) a beat
    // later, 290 ms on a runner (run 44815142351): a pick made before that line took the window for a card on the host's island
    // and pressed where its buttons are not for 60 s. The pick waits for the router's word first, as `pressWhereHeld` does.
    const pick = async (card: Card) => {
      if (hostCdp !== undefined) await until(`the router placing ${card.id}`, 20_000, () => (lastPlace(card) !== undefined ? true : undefined), 200).catch(() => undefined);
      return onHostIsland(card) ? { cdp: hostCdp!, log: hostLog, onIsland: true } : { cdp: cdp!, log };
    };
    const pressWhereHeld = async (card: Card) => {
      if (hostCdp !== undefined) await until(`the router placing ${card.id}`, 20_000, () => (lastPlace(card) !== undefined ? true : undefined), 200).catch(() => undefined);
      // The router can move the card between the window and the host's island while the press looks for it (run 47824376346: the card went
      // to the strip and back to the island, and the window's search ran its whole time on documents that were never going to hold it):
      // the window's search lets go when the card is on the host's island, and the press is made where the card is now.
      for (let attempt = 0; ; attempt++) {
        if (onHostIsland(card)) { hostPresses++; await pressOnIsland(hostCdp!, card, hostLog); return; }
        windowPresses++;
        try { await pressApprove(cdp!, card, log, () => onHostIsland(card)); return; } catch (err) { if (!(err instanceof CardMoved) || attempt >= 4) throw err; windowPresses--; }
      }
    };
    const ctx: ExampleCtx = {
      cdp: cdp!, islandCdp: hostCdp, rpc, home, root, userHome, keychainFile: keychain, childReport: CHILD_REPORT,
      appLog: () => `${readLog(log)}\n${readLog(join(home, "logs", "app.log"))}`,
      daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
      requests: () => fake?.requests ?? [],
      pick: (folder) => writeFileSync(pickFile, `${folder}\n`),
      pressCard: async (what, match) => {
        const card = await until(what, 30_000, async () => (await cards(rpc)).find(match), 500);
        await pressWhereHeld(card);
        return card.id;
      },
      // With a host, a card the router put on the host's island is answered only there: it is pressed where it is.
      approveCard: async (id) => { const card = (await cards(rpc)).find((x) => x.id === id); if (card !== undefined) { if (hostCdp !== undefined) await pressWhereHeld(card); else await approve(rpc, card, { log }); } },
      denyCard: async (id) => { const card = (await cards(rpc)).find((x) => x.id === id); if (card !== undefined) await deny(rpc, card, log); },
      turn: (s2, text, ms) => turn(rpc, s2, text, ms, { press: { cdp: cdp!, log, pick } }),
      alwaysTurn: (s2, text, ms) => (hostCdp !== undefined ? turn(rpc, s2, text, ms, { press: { cdp: cdp!, log, pick, always: true } }) : turn(rpc, s2, text, ms, { always: true, log })),
      pressAlwaysTurn: (s2, text, ms) => turn(rpc, s2, text, ms, { press: { cdp: cdp!, log, pick, always: true } }),
      inspectTurn: (s2, text, ms, inspect) => turn(rpc, s2, text, ms, { press: { cdp: cdp!, log, pick }, inspect: async () => inspect() }),
      history: (s2) => history(rpc, s2),
      setMainFront: (front: boolean) => writeFileSync(frontFile, front ? "front" : "back"),
    };
    record(n, "PASS", `${o.row === "surface-copy" ? await surfaceCopyStep(ctx, alphaConversation ?? session, session) : await browserStep(ctx, session, browserFixture, panelOpener(rpc))}${o.withHost === true ? `; ${await floatingPictureStep(ctx, session, browserFixture)}` : ""}${o.withHost === true ? `; with the host running: ${hostPresses} card(s) pressed on the host's island, ${windowPresses} in the window, the pages in the host` : ""}`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    cdp?.close();
    hostCdp?.close();
    if (proc !== undefined) await endChild(proc.proc);
    if (o.withHost === true) { await endStartedHosts(); unregisterRunApps(); }
  }
}

// lane HS: start. ----------------------------------------------------------------------------------------------------
/** The background host's row (`--units host`, serial; host-step.ts): its own daemon starts the host from this checkout
 *  (`MOSS_HOST_COMMAND`, the engine's source seam, as its own child: the run's cleanup of the daemon's group ends it). */
/** lane HS (the reviewer's B2): a host command that always fails, so the engine gives up after its bounded starts; MOSS Code's
 *  window (not in front) then keeps the fallback card for a card the router placed with no island: it is shown and pressed. */
/** lane HC: the host idle row (host-step.ts HOST_IDLE_STEP). Its own daemon starts the host with its surfaces drawn as real windows,
 *  invisible (`MOSS_TEST_INVISIBLE`), its counters on (`MOSS_IPC_STATS`, a line every 5 s) and the screen seam (`MOSS_TEST_SCREEN_FILE`);
 *  the row plays the owner's evening through the seam (the island stepping aside and back, the display moving, going and coming
 *  back, a suspend and a resume), lets it settle, and holds the host's next windows to HOST_IDLE_MESSAGES_PER_S and HOST_IDLE_CPU_PERCENT. */
async function hostIdleRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, HOST_IDLE_STEP);
  const lines: string[] = [];
  let hostCdp: Cdp | undefined;
  try {
    if (target !== "source") fail("the host idle row needs the engine's source seam (MOSS_HOST_COMMAND)");
    // Linux's windows have no opacity (an invisible window there would be a shown one): its host draws its surfaces offscreen, as
    // every headless host does, and the row holds it to the same budget.
    const invisible = !onLinux();
    await endStartedHosts();
    const hostLog = join(home, "logs", "host.out.log");
    const from = readLog(hostLog).length;
    const hostText = () => readLog(hostLog).slice(from);
    const screenFile = join(root, "host-idle-screen");
    writeFileSync(screenFile, "");
    const hostApp = hostAppCopy(app);
    const hostPort = freePort();
    const hostCommand = hostCommandOf([hostApp.exe, ...hostApp.args, "--moss-program=host", "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${hostPort}`]);
    const d = await startDaemonProc({ MOSS_HOST_COMMAND: hostCommand, ...(invisible ? { MOSS_TEST_INVISIBLE: "1" } : {}), MOSS_IPC_STATS: "1", MOSS_TEST_SCREEN_FILE: screenFile, MOSS_DEV_DEBUG: "1" });
    const hostPid = await until("the host the engine started, ready", 120_000, () => { const p = hostLockPid(home); if (p !== undefined) startedHosts.add(p); return readyCount(readLog(d.log)) > 0 ? p : undefined; }, 500, () => hostWhy(d.log));
    await until("the host placing its island", 60_000, () => (/surface: island bounds/.test(hostText()) ? true : undefined), 500);
    // A MacBook's built-in display, its camera housing included (a runner's display has none, and with none and nothing to say the
    // island draws nothing): the island hangs its strip from the housing, as the owner's did (214x46).
    const housed = (width: number, height: number, top: number) => ({ bounds: { x: 0, y: 0, width, height }, workArea: { x: 0, y: top, width, height: height - top }, notch: { x: (width - 185) / 2, y: 0, width: 185, height: 32 } });
    const played: string[] = [];
    let k = 0;
    const play = async (command: string, json?: unknown) => {
      k++;
      appendFileSync(screenFile, `${k} ${command}${json === undefined ? "" : ` ${JSON.stringify(json)}`}\n`);
      played.push(command);
      await until(`the host hearing "${command}"`, 10_000, () => ((hostText().match(/test: screen seam /g) ?? []).length >= k ? true : undefined), 100);
      await sleep(1_500);
    };
    await play("display", housed(1512, 982, 33));
    // An idle island is drawn only on a Mac with a notch (islandMode in the island plugin: "notch"); anywhere else it draws nothing until a card or line needs it, so its window stays hidden.
    if (invisible && process.platform === "darwin") await until("the island on the screen (invisible)", 60_000, () => (/\[host\] surfaces: [1-9]\d* on the screen \([^)]*island/.test(readLog(d.log)) ? true : undefined), 500);
    await until("the host's counters", 30_000, () => (/ipc: counters on/.test(hostText()) ? true : undefined), 300);
    const windows = () => hostText().split("\n").filter((l) => l.includes("ipc: ")).map((l) => ({ raw: l.replace(/^.*?ipc: /, ""), p: parseIpcLine(l) })).filter((w): w is { raw: string; p: NonNullable<ReturnType<typeof parseIpcLine>> } => w.p !== undefined);
    const next = async (count: number, what: string) => {
      const have = windows().length;
      await until(what, (count + 2) * 6_000, () => (windows().length >= have + count ? true : undefined), 500);
      return windows().slice(have, have + count);
    };
    const cpuOf = (w: { p: { cpu: { percent: number }[] } }) => w.p.cpu.reduce((a, c) => a + c.percent, 0);
    const summary = (ws: { raw: string; p: { inPerSecond: number; outPerSecond: number; cpu: { percent: number }[] } }[]) => {
      const msgs = ws.reduce((a, w) => a + w.p.inPerSecond + w.p.outPerSecond, 0) / ws.length;
      const cpu = ws.reduce((a, w) => a + cpuOf(w), 0) / ws.length;
      return { msgs, cpu, text: `${msgs.toFixed(1)} msg/s, ${cpu.toFixed(1)}% CPU (last window: ${ws.at(-1)!.raw.slice(0, 220)})` };
    };
    // Before: the island shown and left alone (the first window covers the start).
    await next(1, "the host's first counted window");
    const before = summary(await next(2, "two counted windows before the sequence"));
    lines.push(`before: ${before.text}`);
    // The owner's evening, through the seam: the island steps aside and comes back (a MOSS window to the front and away), the display
    // moves and its work area changes, goes and comes back, its scale changes, the computer suspends and resumes and unlocks.
    await play("front");
    await play("back");
    await play("front");
    await play("back");
    await play("display", housed(1728, 1117, 38));
    await play("display-removed");
    await play("display-added");
    await play("display-metrics-changed");
    await play("suspend");
    await play("resume");
    await play("unlock-screen");
    await play("display", housed(1512, 982, 33));
    lines.push(`played: ${played.join(", ")}`);
    // Settled: a window to let the last change finish, then three measured.
    await next(1, "a counted window after the sequence");
    const after = await next(3, "three counted windows after the sequence");
    const a = summary(after);
    lines.push(`after: ${a.text}`);
    const shown = hostText().split("\n").find((l) => /window: shown while headless/.test(l));
    if (shown !== undefined) fail(`the host showed a window while headless: ${shown.slice(0, 200)}`);
    if (a.msgs > HOST_IDLE_MESSAGES_PER_S) fail(`the host and its pages kept talking after the sequence: ${a.msgs.toFixed(1)} messages/s (budget ${HOST_IDLE_MESSAGES_PER_S}); by window: ${after.map((w) => w.raw.slice(0, 160)).join(" | ")}`);
    if (a.cpu > HOST_IDLE_CPU_PERCENT) fail(`the host stayed busy after the sequence: ${a.cpu.toFixed(1)}% of a core (budget ${HOST_IDLE_CPU_PERCENT}%); by window: ${after.map((w) => w.raw.slice(0, 160)).join(" | ")}`);
    // The owner's spin, as the symbolized samples named it: one Tab into the island while its strip holds nothing to focus made
    // Chromium pass the focus between the island's root, its frame and the window for ever (Browser ~60%, two renderers ~55%; the
    // root's focus stop ends it, apps/desktop/src/core/root.ts syncFocusStop). A real key event into the island's own page.
    hostCdp = await until("the host's DevTools port", 60_000, async () => { try { return await Cdp.connect(hostPort); } catch { return undefined; } }, 250);
    const island = await until("the island's page in the host", 60_000, () => [...hostCdp!.frames.values()].find((f) => f.type === "page" && f.url.startsWith("moss-core://app/?surface=island")), 300);
    for (const type of ["rawKeyDown", "keyUp"]) await hostCdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 48 }, island.session);
    await sleep(1_000);
    const landed = await hostCdp.evaluate(island.session, "document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : ''").catch((err: unknown) => `unread (${String(err).slice(0, 80)})`);
    await next(1, "a counted window after the Tab");
    const tabbed = await next(2, "two counted windows after the Tab");
    const tb = summary(tabbed);
    lines.push(`a Tab into the island: the focus on ${String(landed) || "nothing"}, then ${tb.text}`);
    if (tb.cpu > HOST_IDLE_CPU_PERCENT) fail(`one Tab into the island kept the host busy: ${tb.cpu.toFixed(1)}% of a core (budget ${HOST_IDLE_CPU_PERCENT}%), the focus on ${String(landed) || "nothing"}; by window: ${tabbed.map((w) => w.raw.slice(0, 160)).join(" | ")}`);
    record(n, "PASS", `host pid ${hostPid}, its surfaces ${invisible ? "shown invisible" : "drawn offscreen"}; ${lines.join("; ")}`);
  } catch (err) {
    record(n, statusOf(err), `${why(err)}${lines.length > 0 ? ` (after: ${lines.join("; ").slice(0, 900)})` : ""}`);
  } finally {
    hostCdp?.close();
    await endStartedHosts();
    unregisterRunApps();
  }
}

/** The figure on the screen (character-screen-step.ts): the engine with the host it starts, that host's floating window drawn invisible, and the
 *  run's own connection as the MOSS that runs. */
async function characterScreenRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, CHARACTER_SCREEN_STEP);
  let c: MossClient | undefined;
  try {
    if (target !== "source") fail("the figure on the screen needs the engine's source seam (MOSS_HOST_COMMAND)");
    const hostApp = hostAppCopy(app), log = join(home, "logs", "host.out.log"), screenFile = join(root, "character-screen");
    let from = 0, port = 0, k = 0;
    const start = async (): Promise<void> => {
      c?.close();
      await endStartedHosts();
      from = readLog(log).length;
      port = freePort();
      k = 0;
      writeFileSync(screenFile, "");
      const hostCommand = hostCommandOf([hostApp.exe, ...hostApp.args, "--moss-program=host", "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${port}`]);
      const d = await startDaemonProc({ ...MOSS_ENV, MOSS_HOST_COMMAND: hostCommand, ...(onLinux() ? {} : { MOSS_TEST_INVISIBLE: "1" }), MOSS_TEST_SCREEN_FILE: screenFile, MOSS_TEST_MENU_PICK: "size:1.5", MOSS_DEV_DEBUG: "1" });
      await until("the host the engine started, ready", 120_000, () => { const p = hostLockPid(home); if (p !== undefined) startedHosts.add(p); return readyCount(readLog(d.log)) > 0 ? true : undefined; }, 500, () => hostWhy(d.log));
      c = (await appDriver()).client;
    };
    await start();
    record(n, "PASS", await characterScreenStep({
      c: async () => c!, hostLog: () => readLog(log).slice(from), again: start, until, fail, asked: () => fake!.requests,
      bot: async () => {
        await signInKey(c!);
        return (await c!.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha") ?? fail("no bot to give a character");
      },
      code: async () => {
        c?.close();
        c = undefined;
        const screen = join(root, "character-screen-app");
        writeFileSync(screen, "");
        const one = startChild("character-screen-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${freePort()}`], { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SCREEN_FILE: screen, MOSS_DEV_DEBUG: "1" });
        await until("MOSS Code's window, beside the host", 120_000, () => {
          if (!alive(one.proc)) fail(`the app exited (${one.proc.exitCode ?? one.proc.signalCode}): ${lastLines(one.log)}`);
          return /mount: \{"mainWindow":true,"surfaces":false/.test(readLog(one.log)) ? true : undefined;
        }, 300);
        return async (gone) => {
          if (!await quitApp({ proc: one.proc, screen }, 30_000)) fail(`MOSS Code didn't quit by its own menu: ${lastLines(one.log)}`);
          await gone();
          c = (await appDriver()).client;
        };
      },
      hostCdp: () => until("the host's DevTools port", 60_000, async () => { try { return await Cdp.connect(port); } catch { return undefined; } }, 250),
      play: async (command) => {
        k++;
        appendFileSync(screenFile, `${k} ${command}\n`);
        await until(`the host hearing "${command}"`, 10_000, () => ((readLog(log).slice(from).match(/test: screen seam /g) ?? []).length >= k ? true : undefined), 100);
      },
    }));
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    await endStartedHosts();
    unregisterRunApps();
  }
}

/** What is said to a bot in MOSS (bot-hold-step.ts): the engine with the bots as its data and the host it starts, MOSS Code and MOSS from source. */
async function botHoldRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, BOT_HOLD_STEP);
  let hostCdp: Cdp | undefined;
  let c: MossClient | undefined;
  try {
    if (target !== "source") fail("talking to a bot with the host needs the engine's source seam (MOSS_HOST_COMMAND)");
    mossApp();
    await endStartedHosts();
    const hostApp = hostAppCopy(app);
    const hostPort = freePort();
    const hostCommand = hostCommandOf([hostApp.exe, ...hostApp.args, "--moss-program=host", "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${hostPort}`]);
    const d = await startDaemonProc({ ...MOSS_ENV, MOSS_HOST_COMMAND: hostCommand, MOSS_TEST_SEALED_PRESS: "1", MOSS_DEV_DEBUG: "1" });
    await until("the host the engine started, ready", 120_000, () => { const p = hostLockPid(home); if (p !== undefined) startedHosts.add(p); return readyCount(readLog(d.log)) > 0 ? true : undefined; }, 500, () => hostWhy(d.log));
    hostCdp = await until("the host's DevTools port", 60_000, async () => { try { return await Cdp.connect(hostPort); } catch { return undefined; } }, 250);
    const host = hostCdp;
    await until("the island's window in the host", 60_000, () => islandTarget(host), 300);
    const driver = (await appDriver()).client;
    c = driver;
    await signInKey(driver);
    // The fixture's OK card is the person's own: with no window open it waits for one, never on the island.
    const installVoice = async (): Promise<void> => {
      const { id } = await driver.request<{ id: string }>("plugin.install", { source: { from: "folder", path: join(import.meta.dir, "fixtures", "acceptance-voice") } }, 60_000);
      const ok = await until("the fixture voice's OK card", 30_000, async () => (await cards(driver)).find((k) => k.kind === "plugin-ok" && k.pluginId === id), 500);
      await approveInWindow(driver, ok, join(home, "logs", "host.out.log"));
      await until(`${id} running`, 60_000, async () => ((await driver.request<{ plugin: { state: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin.state === "running" ? true : undefined));
    };
    const front = join(root, "bot-hold-moss-front");
    writeFileSync(front, "front");
    const codeFront = join(root, "bot-hold-code-front");
    writeFileSync(codeFront, "back");
    record(n, "PASS", await botHoldStep({
      c: driver, hostCdp, session: await keyedCodeSession(driver, "bot-hold"), installVoice, connect: (port) => Cdp.connect(port),
      startCodeApp: (port) => startChild("bot-hold-code-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${port}`], { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: codeFront }),
      startMossApp: (port) => {
        const built = mossApp();
        return startChild("bot-hold-moss-app", built.exe, [...built.args, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], {
          ...baseEnv(), MOSS_USER_DATA: join(root, "bot-hold-moss-user-data"), MOSS_TEST_DEBUG: "1", MOSS_TEST_ANSWER_KEY: join(root, "bot-hold-moss-answer-key"), MOSS_TEST_MAIN_FRONT_FILE: front,
        });
      },
      freePort, endChild: (p) => endChild(p), alive, readLog, until, fail,
    }));
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    hostCdp?.close();
    await endStartedHosts();
    unregisterRunApps();
  }
}

/** The clicks on system notifications (notification-click-step.ts): a daemon of its own with a background host, and no app open at first. An app the engine is asked to
 *  start leaves a marker, and the row starts it from source. */
async function notificationClickRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, NOTIFICATION_CLICK_STEP);
  let hostCdp: Cdp | undefined;
  let c: MossClient | undefined;
  try {
    if (target !== "source") fail("the clicks on a host's notifications need the engine's source seam (MOSS_HOST_COMMAND)");
    mossApp();
    await endStartedHosts();
    const hostLog = join(home, "logs", "host.out.log");
    const from = readLog(hostLog).length;
    const launchDir = join(root, "notification-launch");
    mkdirSync(launchDir, { recursive: true });
    const screen = join(root, "notification-host-screen"), codeScreen = join(root, "notification-code-screen");
    writeFileSync(screen, "");
    const hostApp = hostAppCopy(app);
    const hostPort = freePort();
    const hostCommand = hostCommandOf([hostApp.exe, ...hostApp.args, "--moss-program=host", "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${hostPort}`]);
    const d = await startDaemonProc({ ...MOSS_ENV, MOSS_HOST_COMMAND: hostCommand, MOSS_ACCEPTANCE_LAUNCH_DIR: launchDir, MOSS_TEST_SCREEN_FILE: screen, MOSS_TEST_SEALED_PRESS: "1", MOSS_DEV_DEBUG: "1" });
    await until("the host the engine started, ready", 120_000, () => { const p = hostLockPid(home); if (p !== undefined) startedHosts.add(p); return readyCount(readLog(d.log)) > 0 ? true : undefined; }, 500, () => hostWhy(d.log));
    hostCdp = await until("the host's DevTools port", 60_000, async () => { try { return await Cdp.connect(hostPort); } catch { return undefined; } }, 250);
    const host = hostCdp;
    const driver = (await appDriver()).client;
    c = driver;
    await signInKey(driver);
    await keyedSession(driver);
    const front = join(root, "notification-moss-front"), codeFront = join(root, "notification-code-front");
    for (const f of [front, codeFront]) writeFileSync(f, "back");
    record(n, "PASS", await notificationClickStep({
      c: driver, model: KEYED_MODEL, sessions: [await keyedCodeSession(driver, "notification-older"), await keyedCodeSession(driver, "notification-newer")],
      host: { screen, log: () => readLog(hostLog).slice(from) }, codeScreen, launchDir, connect: (port) => Cdp.connect(port),
      startCodeApp: (port) => startChild("notification-code-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${port}`], { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: codeFront, MOSS_TEST_SCREEN_FILE: codeScreen }),
      startMossApp: (port) => {
        const built = mossApp();
        return startChild("notification-moss-app", built.exe, [...built.args, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], {
          ...baseEnv(), MOSS_USER_DATA: join(root, "notification-moss-user-data"), MOSS_TEST_DEBUG: "1", MOSS_TEST_ANSWER_KEY: join(root, "notification-moss-answer-key"), MOSS_TEST_MAIN_FRONT_FILE: front,
        });
      },
      approve: async (id) => { const card = await until("the deletion's card", 30_000, async () => (await cards(driver)).find((k) => k.id === id), 300); await approveInWindow(driver, card, hostLog); },
      freePort, endChild: (p) => endChild(p), alive, readLog, until, fail,
    }));
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    hostCdp?.close();
    await endStartedHosts();
    unregisterRunApps();
  }
}

async function hostGaveUpRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, HOST_GAVE_UP_STEP);
  let c: MossClient | undefined;
  let appCdp: Cdp | undefined;
  let appProc: { proc: ChildProcess; log: string } | undefined;
  try {
    if (target !== "source") fail("the gave-up row needs the engine's source seam (MOSS_HOST_COMMAND)");
    // The host row's last daemon goes first: one daemon per home.
    if (lastDaemon !== undefined && alive(lastDaemon.proc)) {
      const gone = new Promise<void>((r) => lastDaemon!.proc.once("exit", () => r()));
      stoppingDaemon = true;
      try { process.kill(lastDaemon.proc.pid!, "SIGTERM"); } catch { /* gone */ }
      await Promise.race([gone, sleep(30_000)]);
      stoppingDaemon = false;
    }
    await endStartedHosts();
    const d = await startDaemonProc({ MOSS_HOST_COMMAND: JSON.stringify(process.platform === "win32" ? [process.env.ComSpec ?? "cmd.exe", "/c", "exit", "1"] : ["/usr/bin/false"]), MOSS_TEST_SEALED_PRESS: "1", MOSS_DEV_DEBUG: "1" });
    await until("the engine giving up on the host", 120_000, () => (/\[host\] the host did not start \d+ times in a row/.test(readLog(d.log)) ? true : undefined), 500);
    const appPort = freePort();
    const frontFile = join(root, "gave-up-front");
    writeFileSync(frontFile, "back");
    appProc = startChild("gave-up-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${appPort}`], { ...baseEnv(), ...drawnWindow(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: frontFile });
    const proc = appProc;
    appCdp = await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc.proc)) fail(`the app exited (${proc.proc.exitCode ?? proc.proc.signalCode}): ${lastLines(proc.log)}`);
      try { return await Cdp.connect(appPort); } catch { return undefined; }
    }, 200);
    await until("the window's mount with the host given up (no island)", 60_000, () => (/mount: \{"mainWindow":true,"surfaces":false,"background":true/.test(readLog(proc.log)) ? true : undefined), 300);
    c = (await appDriver()).client;
    const fixture = join(import.meta.dir, "fixtures", "acceptance-island");
    const r = await c.request<{ id: string }>("plugin.install", { source: { from: "folder", path: fixture } }, 60_000);
    const card = await until("the plugin's OK card", 30_000, async () => (await cards(c!)).find((x) => x.kind === "plugin-ok" && x.pluginId === r.id), 300);
    const place = await until("the router placing the card", 20_000, () => [...readLog(proc.log).matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].at(-1)?.[1], 200);
    if (place !== "strip") fail(`the card was placed ${place}, not in MOSS Code's open window`);
    const how = await pressApprove(appCdp, card, proc.log);
    if (how !== "window") fail(`the card was pressed on the ${how}, not where MOSS Code's window draws it`);
    await until("the plugin running after the press", 60_000, async () => ((await c!.request<{ plugin: { state: string } }>("plugin.get", { id: r.id }).catch(() => undefined))?.plugin.state === "running" ? true : undefined));
    record(n, "PASS", `the engine gave up on a host that never started; with no window in front the card was shown in MOSS Code's open window and a real press there answered it`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    appCdp?.close();
    if (appProc !== undefined) await endChild(appProc.proc);
  }
}

async function hostOnlyRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, HOST_STEP);
  const lines: string[] = [];
  let c: MossClient | undefined;
  let hostCdp: Cdp | undefined;
  // The host's own output (its card ids whole; the home's app.log writes them as [x]): the engine's seam sends it here.
  const appLogFile = join(home, "logs", "host.out.log");
  try {
    if (target !== "source") fail("the host's row needs the engine's source seam (MOSS_HOST_COMMAND), which a packaged core ignores");
    const hostPort = freePort();
    browserFixture = startBrowserFixture();
    const shared = { MOSS_TEST_BROWSER_NAMES: browserFixture.names, MOSS_TEST_SEALED_PRESS: "1", MOSS_DEV_DEBUG: "1" };
    // Through the run's own LSUIElement copy (no Dock icon at any moment), unregistered at the end.
    const hostApp = hostAppCopy(app);
    const hostCommand = hostCommandOf([hostApp.exe, ...hostApp.args, "--moss-program=host", "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${hostPort}`]);
    // lane HV: the host's wait for a gone engine, shortened for step 8 (the engine passes MOSS_* on to the host it starts); still
    // far above step 5's restart, which the host must sit through.
    const daemonEnv = { MOSS_HOST_COMMAND: hostCommand, ...shared, MOSS_TEST_HOST_ENGINE_GONE_MS: String(HOST_GONE_TEST_MS) };
    const first = await startDaemonProc(daemonEnv);
    c = (await appDriver()).client;
    await signInKey(c);
    const session = await keyedSession(c);
    // MOSS Code's window shows code sessions (lane MC): the one card in one place and the window's browser panel run on a
    // code session of the user's, the newest, which the window opens on. The bot's own rows below keep Alpha's.
    const codeSession = await keyedCodeSession(c, "host-cards");
    // 1. The engine started the host by itself (no app window anywhere), which holds its lock and says it is ready.
    const hostPid = await until("the host the engine started, ready and holding its lock", 120_000, () => { const p = hostLockPid(home); if (p !== undefined) startedHosts.add(p); return readyCount(readLog(first.log)) > 0 ? p : undefined; }, 500);
    // Nothing of the host on the screen, read from the window server itself at each stage (no window of a host pid on screen).
    let screenChecks = 0;
    const offScreen = (stage: string): void => {
      const wins = onscreenWindows(join(import.meta.dir, "onscreen-windows.swift"));
      if (wins === undefined) fail(`the window server's list couldn't be read (${stage}) ${lastOnscreenError}`);
      const pids = new Set([...startedHosts, ...(hostLockPid(home) !== undefined ? [hostLockPid(home)!] : [])]);
      const seen = wins!.filter((w) => pids.has(w.pid) && w.alpha > 0);
      if (seen.length > 0) fail(`a host window was on the screen ${stage}: ${JSON.stringify(seen).slice(0, 200)}`);
      screenChecks++;
    };
    const connectHost = async (what: string) => until(what, 60_000, async () => { try { return await Cdp.connect(hostPort); } catch { return undefined; } }, 250);
    hostCdp = await connectHost("the host's DevTools port");
    await until("the island's window in the host", 60_000, () => islandTarget(hostCdp!), 300);
    offScreen("after it started");
    lines.push(`started: the engine started the host (pid ${hostPid}), which holds its lock, said it was ready and draws the island`);
    // 2. MOSS Code's window mounts no island of its own while the host owns the screen; then its process quits.
    const appPort = freePort();
    const frontFile = join(root, "host-unit-front");
    writeFileSync(frontFile, "front");
    const viewportPressFile = join(root, "host-unit-viewport-press");
    const appProc = startChild("host-unit-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain", `--remote-debugging-port=${appPort}`], { ...baseEnv(), ...drawnWindow(), ...shared, MOSS_DAEMON_BIN: stubBin, MOSS_TEST_MAIN_FRONT_FILE: frontFile, MOSS_TEST_VIEWPORT_PRESS_FILE: viewportPressFile });
    const appCdp = await until("the window's DevTools port", 120_000, async () => {
      if (!alive(appProc.proc)) fail(`the app exited (${appProc.proc.exitCode ?? appProc.proc.signalCode}): ${lastLines(appProc.log)}`);
      try { return await Cdp.connect(appPort); } catch { return undefined; }
    }, 200);
    await until("the window's mount (its own points only)", 60_000, () => (/mount: \{"mainWindow":true,"surfaces":false,"background":false,"tray":"none","browser":false/.test(readLog(appProc.log)) ? true : undefined), 300);
    await sleep(2_000);
    if (islandTarget(appCdp) !== undefined) fail("MOSS Code's window drew an island of its own while the host owns the screen");
    lines.push(`one card in one place: ${await oneCardEach(appCdp, appProc.log, hostCdp, appLogFile, c, codeSession, (on) => writeFileSync(frontFile, on ? "front" : "back"), viewportPressFile)}`);
    appCdp.close();
    await endChild(appProc.proc);
    lines.push("one island: MOSS Code's window mounted its own points only (no island, no background part, no pages, no menu-bar icon), and its process quit");
    // 3. With no app window: a plugin's OK card is the person's own and waits for a window, on no island and in no window of its own; its background part runs in
    //    the host and makes its tone (the run is muted at the output).
    const parent = mkdtempSync(join(tmpdir(), "moss-host-bg-"));
    const id = BACKGROUND_IDS.sound;
    const installed = await c.request<{ id: string }>("plugin.install", { source: { from: "folder", path: writeBackground(parent, id, { audio: true }) } }, 60_000);
    if (installed.id !== id) fail(`the background fixture installed as ${installed.id}`);
    const ok = await until("the background fixture's OK card", 30_000, async () => (await cards(c!)).find((k) => k.kind === "plugin-ok" && k.pluginId === id), 500);
    await until(`the router placing ${ok.id}`, 20_000, () => (new RegExp(`router: ${ok.id} placed elsewhere`).test(readLog(appLogFile)) ? true : undefined), 200);
    await sleep(4_000);
    if (new RegExp(`(fallback card|window's strip) for ${ok.id}[^\n]*(is shown|drawn offscreen)|router: ${ok.id} placed island`).test(readLog(appLogFile))) fail("a plugin's OK card opened over the screen with no window of the app open");
    await approveInWindow(c!, ok, appLogFile);
    lines.push("with no window open a plugin's OK card waited, on no island and in no window of its own, and was answered in one");
    await until(`${id} running`, 30_000, async () => ((await c!.request<{ plugin: { state: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin.state === "running" ? true : undefined));
    const num = (a: Record<string, string>, k: string) => Number(a[`data-${k}`]);
    const tone = await until("the background part's tone in the host", 60_000, async () => { const a = await backgroundPart(hostCdp!, id); return a !== undefined && num(a, "ticks") >= 10 && a["data-ctx"] === "running" && num(a, "rms") > 0.01 ? a : undefined; }, 500);
    offScreen("with a card on its island");
    lines.push(`background part with no window: ${tone["data-ticks"]} ticks, its audio context running, level ${tone["data-rms"]}`);
    // 3b. R12's host half: a plugin's overlay (the hold fixture's, always on top) is hidden while a card is pending on the
    //     host's island, and back once it is answered; the host tells the engine where its surfaces are.
    lines.push(`R12 with a fixture overlay: ${await overlayStandsDownForCard(c, hostCdp, appLogFile, first.log)}`);
    // 4. A bot's js call opens a page of the built-in browser with no app window: it loads in the host, offscreen.
    const wasAppless = appless;
    appless = true;
    try {
      // No window: the card stands on the host's island; pressed there once its place has settled.
      await turn(c, session, `ACCEPTANCE-CALL js ${JSON.stringify({ code: `const hostPageTab = await (await cua.browsers.get("builtin")).tabs.new(${JSON.stringify(browserFixture.url)}); nodeRepl.write(await hostPageTab.snapshot());` })}`, 150_000, { press: { cdp: hostCdp!, log: appLogFile, always: true, pick: async (card) => { await settledCardPlace(appLogFile, card); return { cdp: hostCdp!, log: appLogFile, onIsland: true }; } } });
    } finally { appless = wasAppless; }
    // The open answers as the page starts loading: the request comes a moment later.
    await until("the fixture site's request from the bot's tab", 30_000, () => (browserFixture!.seen.some((r) => r.path === "/") ? true : undefined), 200).catch(() => undefined);
    if (!browserFixture.seen.some((r) => r.path === "/")) {
      const result = [...(fake?.requests ?? [])].reverse().find((r) => r.toolResult !== undefined)?.toolResult;
      fail(`the bot's js call loaded nothing: the fixture site saw no request (the tool said: ${result === undefined ? "nothing" : `${result.isError ? "error: " : ""}${result.text.slice(0, 300)}`})`);
    }
    await until("the bot's page among the host's targets", 30_000, () => ([...hostCdp!.frames.values()].some((f) => f.url.startsWith(browserFixture!.url)) ? true : undefined), 500).catch(() => undefined);
    offScreen("with the bot's page open");
    lines.push("browser with no window: the bot's js call opened the fixture page in the built-in browser, loaded by the host's browser");
    // 4b. The browser's own picture, end to end (lane AF's bridge over the host's frames): the tab the tool drove is a live
    //     picture of Alpha's session, and a window that follows it gets its frames, drawn by the host's tab.
    lines.push(`the browser's live picture: ${await browserPictureEndToEnd(c, session)}`);
    // 5. The engine restarts on the same home: it adopts the running host (its lock) and starts no second.
    stoppingDaemon = true;
    const gone = new Promise<void>((r) => first.proc.once("exit", () => r()));
    try { process.kill(first.proc.pid!, "SIGTERM"); } catch { /* gone */ }
    await Promise.race([gone, sleep(30_000)]);
    stoppingDaemon = false;
    if (alive(first.proc)) fail("the first daemon did not stop on SIGTERM");
    if (!processAlive(hostPid)) fail("the host went with the engine");
    const second = await startDaemonProc(daemonEnv);
    c.close();
    c = (await appDriver()).client;
    // Linux and Windows have no host lock for the engine to find a running host by (host-program.ts takeHostLock: macOS only): the restarted engine asks
    // the service manager to start it (a no-op on an active unit, as the launcher's is) and hears the same host ready again.
    await until("the restarted engine adopting the host", 60_000, () => { const t = readLog(second.log); return (onUnfencedOs() || /\[host\] a host holds the lock \(pid \d+\): adopted/.test(t)) && readyCount(t) > 0 ? true : undefined; }, 500);
    if (!onUnfencedOs() && /\[host\] starting the host/.test(readLog(second.log))) fail("the restarted engine started a second host");
    if (hostLockPid(home) !== hostPid || !processAlive(hostPid)) fail(`the host after the restart is not the same one (lock pid ${hostLockPid(home)}, first ${hostPid})`);
    lines.push(onUnfencedOs() ? `the restarted engine heard the same host (pid ${hostPid}) ready again` : `adopted: the restarted engine found the host (pid ${hostPid}) by its lock, heard it ready again, and started none`);
    // 6. Three crashes in two minutes: the next start is in safe mode, which covers the host's UI parts only.
    hostCdp.close();
    hostCdp = undefined;
    let pid = hostPid;
    for (let i = 1; i <= 3; i++) {
      const before = readyCount(readLog(second.log));
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
      pid = await until(`the host started again after crash ${i}`, 90_000, () => { const p = hostLockPid(home); if (p !== undefined) startedHosts.add(p); return p !== undefined && p !== pid && processAlive(p) && readyCount(readLog(second.log)) > before ? p : undefined; }, 300);
    }
    const daemonText = readLog(second.log);
    if (!/\[host\] ready: [^\n]*, in safe mode/.test(daemonText)) fail(`the host after three crashes is not in safe mode (the engine logged: ${daemonText.split("\n").filter((l) => l.includes("[host]")).slice(-6).join(" | ")})`);
    hostCdp = await connectHost("the safe-mode host's DevTools port");
    await until("the island in the safe-mode host", 60_000, () => islandTarget(hostCdp!), 300);
    await sleep(3_000);
    if ((await backgroundPart(hostCdp, id)) !== undefined) fail("the safe-mode host still mounted the third-party background part");
    const still = (await c.request<{ plugin: { state: string; enabled?: boolean } }>("plugin.get", { id }).catch(() => undefined))?.plugin;
    if (still === undefined || still.state !== "running") fail(`the engine's copy of the plugin left running in safe mode: ${JSON.stringify(still)}`);
    lines.push("safe mode: after three crashes the host came back in safe mode with its island and no third-party part, while the engine kept the plugin running");
    offScreen("in safe mode");
    // 7. Nothing of the host reached the screen or the speakers: no window of its shown while headless, every start muted.
    const out = readLog(appLogFile);
    const shown = out.split("\n").find((l) => /window: shown while headless/.test(l));
    if (shown !== undefined) fail(`the host showed a window while headless: ${shown.slice(0, 200)}`);
    const starts = (out.match(/audio: muted/g) ?? []).length;
    if (starts === 0 || /audio: (NOT muted|played unmuted)/.test(out)) fail(`the host's starts were not all muted (${starts} muted; ${out.split("\n").find((l) => /audio: (NOT|played)/.test(l))?.slice(0, 160) ?? ""})`);
    lines.push(`nothing seen or heard: the window server listed no host window on the screen at ${screenChecks} checks, the host's log naming no window put on the screen, ${starts} host start(s) muted, no Dock icon (its app copy is LSUIElement), no menu-bar icon (never made headless)`);
    // 8. lane HV: the engine killed (SIGKILL: no host.stop, no word) and nothing to start it again: the host leaves by itself
    //    once its engine has been gone its bound (here HOST_GONE_TEST_MS; a real build's is HOST_ENGINE_GONE_MS, 2 minutes), its
    //    pages and parts ending with it, and says why in one line. Before, it redialled a gone engine forever.
    {
      const lastHost = hostLockPid(home) ?? pid;
      stoppingDaemon = true;
      const killedAt = Date.now();
      try { process.kill(second.proc.pid!, "SIGKILL"); } catch { /* gone */ }
      await until("the killed engine gone", 10_000, () => (alive(second.proc) ? undefined : true), 100);
      stoppingDaemon = false;
      if (!processAlive(lastHost)) fail("the host went at once with its killed engine (it should wait its bound for an engine to come back)");
      await until("the host leaving by itself, its engine gone", HOST_GONE_TEST_MS + 30_000, () => (processAlive(lastHost) ? undefined : true), 250);
      const tookMs = Date.now() - killedAt;
      if (tookMs < HOST_GONE_TEST_MS - 2_000) fail(`the host left ${tookMs} ms after its engine was killed, before its ${HOST_GONE_TEST_MS} ms bound`);
      const said = readLog(appLogFile).split("\n").find((l) => /host: no engine for \d+ s/.test(l));
      if (said === undefined) fail("the host left with no line saying why");
      // Its helpers (the pages' and parts' processes) go with it: nothing runs from the run's host app copy.
      const hostCopy = join(root, "host-app");
      const own = await until("the host's own processes gone with it", 15_000, () => (runProcesses(listProcesses(), { roots: [hostCopy], groups: [] }).length === 0 ? true : undefined), 250).catch(() => undefined);
      if (own === undefined) fail(`the host's own processes outlived it: ${nameLeftovers(runProcesses(listProcesses(), { roots: [hostCopy], groups: [] }))}`);
      startedHosts.delete(lastHost);
      lines.push(`engine gone: the engine killed (SIGKILL) with nothing to start it again, the host left by itself ${(tookMs / 1000).toFixed(1)} s later (its bound here ${HOST_GONE_TEST_MS / 1000} s), saying "${said!.replace(/^.*?host: /, "").slice(0, 60)}…", and none of its processes stayed`);
    }
    record(n, "PASS", onLinux() ? notOnLinux("the engine's adoption of a running host by the host's OS lock is macOS's (Linux's host holds no lock; its service manager's start of a running unit is a no-op), and no host.lock pid is the host's own word there", lines.join("; ")) : lines.join("; "));
  } catch (err) {
    record(n, statusOf(err), `${why(err)}${lines.length > 0 ? ` (after: ${lines.join("; ").slice(0, 600)})` : ""}`);
  } finally {
    c?.close();
    hostCdp?.close();
    await endStartedHosts();
    say(`the host's Launch Services entries unregistered: ${unregisterRunApps()}`);
  }
}
// lane HS: end. ------------------------------------------------------------------------------------------------------

/** CPU seconds a process has used so far (`ps`'s cumulative time), or undefined when it is gone. */
function cpuSeconds(pid: number): number | undefined {
  const out = spawnSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  if (out === "") return undefined;
  const p = out.split(/[:-]/).map(Number);
  return p.reduce((a, v) => a * 60 + v, 0);
}

/** The pids whose parent is `pid`. */
function childrenOf(pid: number): number[] {
  return spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.trim() !== "").map(Number);
}

/** The idle step: the daemon under its supervisor (`moss-core supervise`; on the source target its stand-in,
 *  supervise.ts, the same loop and wait), the app up and its shell drawn, then 15 s quiet; over the next 15 s each of
 *  the supervisor and the daemon uses under IDLE_CPU_MAX % of a core. The row prints both numbers. */
async function idleStep(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNo("idle:");
  let cdp: Cdp | undefined;
  let appProc: ChildProcess | undefined;
  try {
    if (lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); }
    stoppingDaemon = false;
    const sup = await startDaemonProc({}, true);
    const supervisor = sup.proc.pid!;
    // The daemon is the supervisor's child (on the source target, under bun: the one child it has).
    const daemon = await until("the supervised daemon's pid", 10_000, () => childrenOf(supervisor)[0], 200);
    const port = freePort();
    const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
    const proc = startChild("idle-app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
    appProc = proc.proc;
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc.proc)) fail(`the app exited (${proc.proc.exitCode ?? proc.proc.signalCode}): ${lastLines(proc.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    await until("the shell to fill the window", 60_000, () => shellDoc(cdp!));
    // The start-up settles first: until two 2.5 s slices running are each under the bar for both processes, at most the
    // 15 s it used to wait (measured 2026-11-13: quiet within ~5 s). The 15 s window that judges the row is unchanged.
    const SLICE = 2.5, SETTLE_MAX = 15;
    const settleT0 = Date.now();
    let quiet = 0;
    while (quiet < 2 && (Date.now() - settleT0) / 1000 < SETTLE_MAX) {
      const s0 = { sup: cpuSeconds(supervisor), core: cpuSeconds(daemon) };
      await sleep(SLICE * 1000);
      const s1 = { sup: cpuSeconds(supervisor), core: cpuSeconds(daemon) };
      const under = [s0.sup, s0.core, s1.sup, s1.core].every((x) => x !== undefined)
        && ((s1.sup! - s0.sup!) / SLICE) * 100 < IDLE_CPU_MAX && ((s1.core! - s0.core!) / SLICE) * 100 < IDLE_CPU_MAX;
      quiet = under ? quiet + 1 : 0;
    }
    const settled = (Date.now() - settleT0) / 1000;
    const WINDOW = 15;
    const a = { sup: cpuSeconds(supervisor), core: cpuSeconds(daemon) };
    await sleep(WINDOW * 1000);
    const b = { sup: cpuSeconds(supervisor), core: cpuSeconds(daemon) };
    if (a.sup === undefined || b.sup === undefined) fail("the supervisor exited while idle");
    if (a.core === undefined || b.core === undefined) fail("the daemon exited while idle");
    const pct = (x: number, y: number) => ((y - x) / WINDOW) * 100;
    const supPct = pct(a.sup!, b.sup!), corePct = pct(a.core!, b.core!);
    const said = `over ${WINDOW} s quiet (after ${settled.toFixed(1)} s settling): the supervisor ${supPct.toFixed(1)}% of a core, the daemon ${corePct.toFixed(1)}%`;
    if (supPct >= IDLE_CPU_MAX || corePct >= IDLE_CPU_MAX) fail(`${said} (each must stay under ${IDLE_CPU_MAX}%)`);
    record(n, "PASS", said);
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    cdp?.close();
    if (appProc !== undefined) await endChild(appProc);
  }
}

// ── the reopen steps ──────────────────────────────────────────────────────────────────────────────────────────────
/** The run's stand-in for the OS starting the daemon at the app's ask (source target): each new line in
 *  launch-requests starts the core if no daemon of the run is alive (an ask while the old one still goes starts
 *  nothing, as launchd's job is still running; the app must ask again). A test-marked app asks nothing (it has no
 *  launcher): on the packaged target the run starts the core itself, once, when no daemon is alive, and says so.
 *  It acts only while a step has armed it (from just before the reopened app opens), so no core starts between the
 *  steps; `settle()` disarms it and waits for a start under way, so a step's check sees the daemon it started (try 10's
 *  run 1 checked before the start it had begun had finished). */
function launchStandIn(): { arm(): void; settle(): Promise<void>; stop(): void; started: string[] } {
  const asksNow = () => (existsSync(launchRequests) ? readLog(launchRequests).split("\n").filter(Boolean).length : 0);
  let armed = false;
  let seen = asksNow();
  let startedThisArm = false;
  let pending: Promise<void> | undefined;
  const started: string[] = [];
  let t0 = Date.now();
  const timer = setInterval(() => {
    if (!armed || pending !== undefined) return;
    const asks = asksNow();
    const daemonAlive = lastDaemon !== undefined && alive(lastDaemon.proc);
    const due = target === "source" ? asks > seen : !daemonAlive && !startedThisArm;
    if (!due) return;
    if (target === "source") {
      const fresh = asks - seen;
      seen = asks;
      if (daemonAlive) { started.push(`+${((Date.now() - t0) / 1000).toFixed(1)} s: ${fresh} ask(s) while the old daemon still runs (nothing started)`); return; }
    }
    startedThisArm = true;
    started.push(`+${((Date.now() - t0) / 1000).toFixed(1)} s: ${target === "source" ? "the app asked; the core started" : "no daemon: the run started the core (a test build's app has no launcher)"}`);
    pending = startDaemonProc().then(() => undefined, (err: unknown) => { started.push(`the core didn't start: ${why(err)}`); }).finally(() => { pending = undefined; });
  }, 200);
  return {
    arm: () => { armed = true; seen = asksNow(); startedThisArm = false; t0 = Date.now(); },
    settle: async () => { armed = false; await pending; },
    stop: () => { armed = false; clearInterval(timer); },
    started,
  };
}

/** Whether this run's daemon takes a short stop bound (MOSS_TEST_STOP_BUDGET_MS): the source daemon of this tree. */
function daemonTakesStopBudget(): boolean {
  if (target !== "source") return packagedCoreSays("MOSS_TEST_STOP_BUDGET_MS");
  try { return readFileSync(join(REPO, "scripts", "acceptance", "daemon.ts"), "utf8").includes("MOSS_TEST_STOP_BUDGET_MS"); } catch { return false; }
}

/** Whether the packaged (test-marked) core carries a test seam, by the name it reads (a real core carries none). */
const coreSays = new Map<string, boolean>();
function packagedCoreSays(name: string): boolean {
  if (target !== "packaged") return false;
  if (!coreSays.has(name)) {
    try { coreSays.set(name, readFileSync(packagedCore()).includes(name)); } catch { coreSays.set(name, false); }
  }
  return coreSays.get(name)!;
}

/** The run's outside world for a packaged core (fake-exa.ts serveOutsideWorld): its test build's seam reaches it by name. */
let outsideWorld: OutsideWorld | undefined;
/** The built-in browser rows' fixture site (browser-step.ts): a local server the test-marked app reaches by name. */
let browserFixture: BrowserFixture | undefined;
function startOutsideWorld(): void {
  outsideWorld = serveOutsideWorld(pluginWorld);
}

/** Whether this run's daemon holds a stopping daemon on MOSS_TEST_STOP_HOLD_FILE: the source daemon (this tree's
 *  scripts/acceptance/daemon.ts) or the packaged test-marked core says the name. */
let takesStopHold: boolean | undefined;
function daemonTakesStopHold(): boolean {
  if (takesStopHold === undefined) {
    const file = target === "source" ? join(REPO, "scripts", "acceptance", "daemon.ts") : packagedCore();
    try { takesStopHold = readFileSync(file).includes("MOSS_TEST_STOP_HOLD_FILE"); } catch { takesStopHold = false; }
  }
  return takesStopHold;
}

/** The reopened app's first dial came back (its log says what came of it after `pair: connecting`): the held daemon
 *  may go from then on. */
async function firstDialOutcome(app: { proc: ChildProcess; log: string }, ms: number): Promise<string> {
  return until("the reopened app's first dial", ms, () => {
    if (!alive(app.proc)) fail(`the app exited (${app.proc.exitCode ?? app.proc.signalCode}): ${lastLines(app.log)}`);
    const lines = readLog(app.log).split("\n");
    const at = lines.findIndex((l) => /pair: connecting/.test(l));
    const outcome = at < 0 ? undefined : lines.slice(at + 1).find((l) => /pair: /.test(l));
    return outcome === undefined ? undefined : outcome.replace(/^\S+Z /, "").slice(0, 160);
  }, 100);
}

/** A DevTools port no one listens on now (the OS's pick): a random one in a fixed range once landed on another run's
 *  Electron on a busy machine, and the run drove that app's window (lane A's "filled on the old daemon"). */
function freePort(): number {
  const l = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = l.port;
  l.stop(true);
  return port;
}

/** An app as the owner starts it (headless here, with a DevTools port), the launcher stand-in its daemon binary. */
function openApp(app: { exe: string; args: string[] }, label: string, more: Record<string, string> = {}): { proc: ChildProcess; log: string; port: number; screen?: string } {
  const port = freePort();
  // The person's Quit is a line in its screen seam's file (a signal is the system ending the app: it tells the engine nothing, and Windows has none).
  const screen = join(root, `${label}.screen`);
  const env = { ...baseEnv(), MOSS_TEST_SCREEN_FILE: screen, MOSS_DAEMON_BIN: standInBin, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }), ...more };
  const p = startChild(label, app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
  return { ...p, port, screen };
}

/** The owner's quit of an app: the seam's "quit" line (the Quit menu's own path), given `graceMs`
 *  to end. True when the app quit by itself, false when it had to be killed. */
async function quitApp(app: { proc: ChildProcess; screen?: string }, graceMs: number): Promise<boolean> {
  if (app.screen === undefined) return endChild(app.proc, graceMs);
  if (!alive(app.proc)) return true;
  const exited = new Promise<boolean>((r) => app.proc.once("exit", () => r(true)));
  writeFileSync(app.screen, "1 quit\n");
  const quit = await Promise.race([exited, new Promise<boolean>((r) => setTimeout(() => r(false), graceMs))]);
  if (!quit) await endChild(app.proc, graceMs);
  return quit;
}

/** The window filled (the shell drawn) within `ms`; on a timeout, what the window and the app's pair said. */
async function windowFills(app: { proc: ChildProcess; log: string; port: number }, ms: number): Promise<number> {
  const t0 = Date.now();
  let cdp: Cdp | undefined;
  try {
    await until("the window's DevTools port", 60_000, async () => {
      if (!alive(app.proc)) fail(`the app exited (${app.proc.exitCode ?? app.proc.signalCode}): ${lastLines(app.log)}`);
      try { cdp = await Cdp.connect(app.port); return true; } catch { return undefined; }
    }, 300);
    // The window is this app's: it runs, and its own log says it paired (another app on the same port isn't it).
    await until(`the window to fill within ${ms / 1000} s`, ms, async () => {
      if (!alive(app.proc)) fail(`the app exited (${app.proc.exitCode ?? app.proc.signalCode}): ${lastLines(app.log)}`);
      return /pair: connected/.test(readLog(app.log)) ? shellDoc(cdp!) : undefined;
    }, 300).catch(async (e: unknown) => {
      const text = await treeText(cdp!).catch(() => "");
      const root = (await cdp!.documents().catch(() => [])).map((d) => d.text).join(" ").replace(/\s+/g, " ").slice(0, 160);
      const pairLines = readLog(app.log).split("\n").filter((l) => /pair:/.test(l)).slice(-5).join(" | ").slice(0, 600);
      fail(`${why(e)}${/Starting MOSS/.test(root + text) ? ' — stuck on "Starting MOSS…"' : ""} (window: "${root}"; the app's pair: ${pairLines})`);
    });
    return Date.now() - t0;
  } finally {
    cdp?.close();
  }
}

/** Alpha's stage tool at three levels of this computer. At the default ("ask for risky actions"), in the run's first
 *  daemon: no card, and her stage's mood changes in her plugin's store (`stageStep`). Then, last of all, since this
 *  version raises a level only from the user's own terminal and every later step needs the default: on a daemon and an
 *  app started again on the same home, the level lowered to "ask" (a card, answered yes, and the change) and then to
 *  read-only (refused, the stage left as it was) (`stageLevelsStep`). */
let stageDefault: { ok: true; called: string } | { ok: false; status: Status; detail: string } | undefined;
const stageStoreFile = () => join(home, "settings", "plugin-stores", "alpha.json");
const stageMood = (): string | undefined => { try { return (JSON.parse(readFileSync(stageStoreFile(), "utf8")) as { stage?: { mood?: string } }).stage?.mood; } catch { return undefined; } };
async function stageTurn(c: MossClient, session: string, want: string, press?: { cdp: Cdp; log: string; inConversation?: boolean; narrow?: boolean; onIsland?: boolean }) {
  const seen = fake?.requests.length ?? 0;
  const t = await turn(c, session, `ACCEPTANCE-STAGE ${want}: change the mood`, 150_000, press !== undefined ? { press } : {});
  const mine = (fake?.requests ?? []).slice(seen);
  const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
  const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
  if (called === undefined) fail(`Alpha was offered no stage tool (stop ${stopOf(t.events)})`);
  await Bun.sleep(400); // the store's write lands a moment after the tool's answer
  return { called: called!, result, cards: t.cards, mood: stageMood() };
}
async function stageStep(c: MossClient, session: string | undefined, turnsWork: boolean): Promise<void> {
  if (session === undefined || !turnsWork) { stageDefault = { ok: false, status: "BLOCKED", detail: "no bot turn reaches the fake provider (step 3)" }; return; }
  try {
    const first = await stageTurn(c, session, "joy");
    if (first.cards.length > 0) fail(`at the default level ${first.called} raised ${first.cards.join("; ")} (a display-only tool runs with no card) [packages/core/src/registry/read-only-tools.ts]`);
    if (first.mood !== "joy") fail(`${first.called} ran (${(first.result?.text ?? "no result").slice(0, 120)}) but her stage's mood is ${first.mood ?? "unset"}`);
    stageDefault = { ok: true, called: first.called };
  } catch (err) {
    stageDefault = { ok: false, status: statusOf(err), detail: why(err) };
  }
}
/** A bot's Agent at the default level (the controller's ruling): Alpha hands her study-buddy definition a brief on
 *  `moss-code`, MOSS's own sandboxed coding agent, in a folder of the user's home. No card; the start's answer names
 *  the definition; the agent's session row carries the definition and the backend; the child (on the scripted model)
 *  answers, and its report reaches Alpha's conversation as a task notification. */
async function agentStep(c: MossClient, session: string | undefined, turnsWork: boolean): Promise<void> {
  const n = FULL_STEPS.indexOf(AGENT_STEP) + 1;
  if (session === undefined || !turnsWork) return record(n, "BLOCKED", "no bot turn reaches the fake provider (step 3)");
  try {
    const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
    if (computer === undefined) fail("computer.list lists no computer");
    mkdirSync(join(userHome, "agent-notes"), { recursive: true });
    writeFileSync(join(userHome, "agent-notes", "chapter.md"), "The Nile floods each summer.\n");
    const root = `home/${computer}/agent-notes`;
    const seen = fake?.requests.length ?? 0;
    const t = await turn(c, session, `ACCEPTANCE-AGENT ${root}`, 150_000);
    const mine = (fake?.requests ?? []).slice(seen);
    const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
    const started = mine.find((r) => r.toolResult !== undefined)?.toolResult;
    if (called !== "Agent") fail(`Alpha was offered no Agent tool (${mine.map((r) => r.answered).join(", ")}; built-ins: ${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((x) => !x.startsWith("mcp__")).join(", ")}) [packages/core/src/daemon.ts botCoreTools agents]`);
    if (t.cards.length > 0) fail(`Agent on moss-code raised ${t.cards.join("; ")} (MOSS's own sandboxed agent starts with no card) [packages/core/src/agents/start-policy.ts]`);
    if (started === undefined || started.isError || !started.text.includes("with alpha's agent definition study-buddy")) fail(`Agent didn't start: ${(started?.text ?? "no result").slice(0, 200)}`);
    const agentRow = await until("the agent's session row", 30_000, async () => {
      const r = await c.request<{ sessions: { id: string; kind: string; backend?: string; definition?: string; parent?: string }[] }>("session.list", { kinds: ["agent"] }).catch(() => undefined);
      return r?.sessions.find((x) => x.definition === "alpha:study-buddy");
    }, 500);
    if (agentRow?.backend !== "moss-code") fail(`the agent's row says backend ${agentRow?.backend}, not moss-code`);
    const report = await until("the agent's report in Alpha's conversation", 120_000, async () => {
      const evs = await history(c, session).catch(() => []);
      return evs.find((e) => JSON.stringify(e).includes(CHILD_REPORT));
    }, 1_000).catch(async (err: unknown) => {
      // What the agent did instead: its row, its own log's last events, and whether the scripted model heard it.
      const row = (await c.request<{ sessions: { id: string; status: string; failure?: string }[] }>("session.list", { kinds: ["agent"] }).catch(() => undefined))?.sessions.find((x) => x.id === agentRow!.id);
      const own = await history(c, agentRow!.id).catch(() => []);
      const heard = (fake?.requests ?? []).filter((r) => r.lastUserText.includes("ACCEPTANCE-CHILD")).map((r) => r.answered);
      fail(`${why(err)}; the agent is ${row?.status ?? "gone"}${row?.failure ? ` (${row.failure})` : ""}; its log: ${own.slice(-8).map((e) => `${e.type}${(e as { text?: string }).text ? `:${String((e as { text?: string }).text).slice(0, 80)}` : ""}${(e as { error?: unknown }).error ? `:${JSON.stringify((e as { error?: unknown }).error).slice(0, 160)}` : ""}`).join(", ") || "empty"}; the scripted model heard it ${heard.length} time(s) (${heard.join(", ")})`);
    });
    // Row 1.93 (spec §9.3): a plugin's tool reaches agents through their bridge. Alpha's delegated agent calls the echo
    // plugin's tool, judged at her level, and its answer comes back to her conversation; the user's own coding session
    // (`agent.start`, no bot) does the same at its own.
    const probe = async (o: { bot?: string }) => agentEchoProbe(c, computer!, o).catch((err: unknown) => {
      if (err instanceof StepBlocked || err instanceof StepFail) throw new StepFail(`the agent's start, row and report passed (its row ${agentRow!.id}); ${why(err)}`);
      throw err;
    });
    const delegated = await probe({ bot: session });
    const own = await probe({});
    record(n, "PASS", `Agent on moss-code with alpha:study-buddy: no card; ${started!.text.slice(0, 90)}; its row ${agentRow!.id} (backend ${agentRow!.backend}, definition ${agentRow!.definition}); its report came back (${String((report as { type?: string }).type)}); the echo plugin's tool through the bridge: Alpha's agent ${delegated}; the user's coding session ${own}`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  }
}

/** An agent on moss-code calls the echo plugin's tool through its bridge (row 1.93): Alpha's delegation (`bot`: her
 *  conversation, `ACCEPTANCE-AGENT-ECHO`) or the user's own coding session (`agent.start`). The scripted model finds the
 *  tool among those its request offers (`…__acceptance-echo-echo__Echo`), calls it, and says the answer back; a card the
 *  call raises (it names the agent's session) is approved over RPC, at the level of the session that owns the call.
 *  Answers what happened, for the step's detail. */
async function agentEchoProbe(c: MossClient, computer: string, o: { bot?: string }): Promise<string> {
  const PONG = "acceptance-echo-pong: acceptance-child-ping";
  const folder = o.bot === undefined ? "code-echo" : "agent-echo";
  mkdirSync(join(userHome, folder), { recursive: true });
  const root = `home/${computer}/${folder}`;
  const seen = fake?.requests.length ?? 0;
  let id: string;
  const before = new Set((await c.request<{ sessions: { id: string }[] }>("session.list", { kinds: ["agent", "coding"] }).catch(() => ({ sessions: [] }))).sessions.map((x) => x.id));
  if (o.bot !== undefined) {
    const t = await turn(c, o.bot, `ACCEPTANCE-AGENT-ECHO ${root}`, 150_000);
    const result = (fake?.requests ?? []).slice(seen).find((r) => r.toolResult !== undefined)?.toolResult;
    if (result === undefined || result.isError) fail(`Alpha's Agent for the echo probe didn't start: ${(result?.text ?? "no result").slice(0, 200)}${t.cards.length ? ` (${t.cards.join("; ")})` : ""}`);
    id = await until("the echo agent's session row", 30_000, async () => {
      const r = await c.request<{ sessions: { id: string }[] }>("session.list", { kinds: ["agent"] }).catch(() => undefined);
      return r?.sessions.find((x) => !before.has(x.id))?.id;
    }, 500);
  } else {
    // The user picks the model a coding session of theirs runs (no bot's to inherit): the one the run's key drives,
    // Alpha's. Without it the session takes the default model, which no stored key here answers (14f's first table).
    const model = (await c.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((x) => x.id === "alpha")?.model;
    if (model === undefined) fail("Alpha has no model to give the user's coding session");
    id = (await c.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root, model, prompt: "ACCEPTANCE-CHILD-ECHO: call the echo tool and say what it answered." }, 30_000)).session;
  }
  // The call's card, if its level asks: it names the agent's own session.
  const carded: string[] = [];
  const answered = new Set<string>();
  const where = o.bot !== undefined ? o.bot : id;
  const heard = await until(`the echo answer in ${o.bot !== undefined ? "Alpha's conversation" : "the coding session"}`, 120_000, async () => {
    for (const card of await cards(c).catch(() => [])) {
      if (card.session !== id || answered.has(card.id)) continue;
      answered.add(card.id);
      // A bot's agent's card is its bot's (at her level, her saved rules) but offers no "always" (it would be saved
      // under her id and answer her own calls).
      if (o.bot !== undefined && card.bot !== "alpha") fail(`the echo agent's card names ${card.bot ?? "no bot"}, not alpha`);
      if (o.bot !== undefined && card.options.some((x) => x.remember === "always")) fail("the echo agent's card offers \"Always allow\" (a bot's agent's card never does)");
      await approve(c, card);
      carded.push(`a ${card.kind} card naming the agent's session${o.bot !== undefined ? " and alpha, with no always" : ""}, approved`);
    }
    const evs = await history(c, where).catch(() => []);
    return evs.find((e) => JSON.stringify(e).includes(PONG) || JSON.stringify(e).includes("ACCEPTANCE-CHILD-NO-ECHO"));
  }, 1_000).catch(async (err: unknown) => {
    const mine = (fake?.requests ?? []).slice(seen).filter((r) => r.lastUserText.includes("ACCEPTANCE-CHILD-ECHO") || r.toolUse?.endsWith("Echo"));
    // The agent's own row: a session that ended (its model unanswered, a refusal) says why.
    const row = (await c.request<{ sessions: { id: string; status: string; failure?: string }[] }>("session.list", { kinds: ["agent", "coding"] }).catch(() => undefined))?.sessions.find((x) => x.id === id);
    fail(`${why(err)}; the agent is ${row?.status ?? "gone"}${row?.failure ? ` (${row.failure.slice(0, 200)})` : ""}; the agent's requests: ${mine.map((r) => `${r.answered}${r.toolUse ? ` (called ${r.toolUse})` : ""}`).join(", ") || "none"}${carded.length ? `; ${carded.join("; ")}` : ""} [packages/core/src/agents/plugin-reach.ts]`);
  });
  if (JSON.stringify(heard).includes("ACCEPTANCE-CHILD-NO-ECHO")) {
    fail(`the agent's bridge offered no echo tool: ${/ACCEPTANCE-CHILD-NO-ECHO ([^"\\]*)/.exec(JSON.stringify(heard))?.[1]?.slice(0, 300) ?? "?"} [packages/core/src/agents/plugin-reach.ts]`);
  }
  const mine = (fake?.requests ?? []).slice(seen);
  const called = mine.find((r) => r.toolUse !== undefined && BRIDGE_ECHO.test(r.toolUse))?.toolUse;
  if (called === undefined) fail(`the answer came back but no request called the echo tool through a bridge (${mine.map((r) => r.toolUse).filter(Boolean).join(", ") || "no tool called"})`);
  const offered = mine.find((r) => r.tools.some((t) => BRIDGE_ECHO.test(t)))?.tools.filter((t) => t.startsWith("mcp__moss_")) ?? [];
  return `its bridge offered ${offered.join(", ")}; it called ${called} and got "${PONG}" back${carded.length ? ` (${carded.join("; ")})` : " (no card)"}`;
}

async function stageLevelsStep(app: { exe: string; args: string[] }): Promise<void> {
  const n = FULL_STEPS.indexOf(STAGE_STEP) + 1;
  if (stageDefault === undefined || !stageDefault.ok) return record(n, stageDefault?.ok === false ? stageDefault.status : "BLOCKED", stageDefault?.ok === false ? stageDefault.detail : "the default-level turn didn't run");
  const called = stageDefault.called;
  // The upgrade's old half keeps its home for the new build, whose upgrade steps (a plugin tool, a fenced write) need
  // this computer at the default level: lowered to read-only here (only the user's own terminal raises it again), the
  // new build would refuse them. So the old half leaves the level as it is.
  if (oldHalf) return record(n, "BLOCKED", `not asserted on the old build: the level changes are left out of the upgrade's old half (its home stays at the default level for the new build); the default level passed (${called}, no card, mood joy)`);
  if (lastDaemon !== undefined && alive(lastDaemon.proc)) await endChild(lastDaemon.proc, 20_000);
  const port = freePort();
  // The narrow window is the window itself resized (MOSS_TEST_WINDOW_SIZE_FILE, test-marked and acceptance builds only).
  const windowSizeFile = join(root, "stage-window-size");
  // Its IPC counters on (messages by channel, CPU by process, every 5 s): the narrow card's diagnosis.
  // Whether her window is in front (the seam: a headless window is never the focused one). The engine's router (lane RT)
  // places a card in the conversation only while the window is focused, as it is when the person clicks in it.
  const stageFront = join(root, "stage-main-front");
  writeFileSync(stageFront, "back");
  const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_WINDOW_SIZE_FILE: windowSizeFile, MOSS_TEST_MAIN_FRONT_FILE: stageFront, MOSS_IPC_STATS: "1", ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
  // Her tab, not the welcome guide: this app starts before its daemon, and a start that finds no provider signed in yet
  // opens the guide over the whole window, where no frame in her tab can be pressed. The user signed in long ago, so the
  // guide is done, as the app marks it once it is (index.ts welcomeFlag: the profile's app data, under the home).
  const welcomeDone = join(home, "app-data", profile, "welcome-done");
  mkdirSync(dirname(welcomeDone), { recursive: true });
  if (!existsSync(welcomeDone)) writeFileSync(welcomeDone, `${new Date().toISOString()}\n`);
  const proc = startChild("app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
  let c: MossClient | undefined;
  let cdp: Cdp | undefined;
  let pressedInHer = "";
  try {
    await startDaemonProc();
    c = (await until("the run's connection to the daemon started again", 60_000, () => appDriver().catch(() => undefined), 500)).client;
    // The bot side starts with the plugin registry, a moment after the daemon answers.
    const session = await until("the bots to be up on the daemon started again", 90_000, async () => {
      const r = await c!.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {}).catch(() => undefined);
      return r?.bots.find((b) => b.id === "alpha")?.mainSession;
    }, 500);
    if (session === undefined) fail("bot.list lists no alpha");
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: session });
    const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
    if (computer === undefined) fail("computer.list lists no computer");
    const lower = async (level: string): Promise<void> => {
      const r = await c!.request<{ applied: boolean; card?: string }>("computer.setLevel", { name: computer, level });
      if (!r.applied) {
        const card = await until(`the level card for ${level}`, 20_000, async () => [...(await cards(c!).catch(() => [])), ...raised].find((k) => k.id === r.card), 200);
        await approve(c!, card);
      }
      await until(`the level to be ${level}`, 20_000, async () => ((await c!.request<{ computer: { level?: string } }>("computer.get", { name: computer })).computer.level === level ? true : undefined), 200);
      say(`stage step: ${computer} is at ${level}`);
    };
    await lower("ask");
    // The owner's first approval is a card in Alpha's own tab, in her room's theme: pressed there for real, in HER
    // conversation's own sealed frame (never the island's button or the fallback card), at the window's default width and
    // again at a narrow one (the room a band on top, the pane the full width).
    let pressed = "";
    cdp = await Cdp.connect(port);
    await until("her tab (the window with no stock bar) to be open", 60_000, async () => {
      for (const d of await cdp!.documents()) {
        if (!d.url.startsWith("moss-plugin://moss/")) continue;
        const mode = await cdp!.evaluate(d.session, "document.querySelector('.cl-window') ? document.querySelector('.cl-window').dataset.barMode ?? '' : null").catch(() => null);
        if (mode === "none") return true;
      }
      return undefined;
    }, 500);
    // Her window focused for the presses in her conversation (the person's click focuses it); back for the island's.
    writeFileSync(stageFront, "front");
    await sleep(500);
    const wide = await stageTurn(c, session!, "calm", { cdp, log: join(logs, "app.log"), inConversation: true });
    pressed = `wide: ${wide.cards.join("; ")}`;
    // The narrow window's cards were slow (about 4 s on both surfaces, the island included). Which part: the card coming
    // right after another one, the window just resized, or the narrow layout itself? Three readings, each reported with
    // its timing and never failed on its fallback timer: a second wide card at once; the narrow one right after the
    // resize; and a narrow one after the window sat 8 s idle at that size (the controller's (a) follow-up).
    const wideAgain = await stageTurn(c, session!, "calm", { cdp, log: join(logs, "app.log"), inConversation: true, narrow: true });
    pressed += `; wide again at once: ${wideAgain.cards.join("; ")}`;
    // What a long streamed reply costs her tab's moss renderer at this transcript's length (the owner's hot app on a
    // long conversation): layout passes and time in each document while about 300 words stream in.
    // Following while it streams: right after the card (every row in layout, as before), then put at the bottom by the
    // reader, with the rule and without.
    const streamWide = `after the card, every row in layout (as before): ${await streamCost(c, session!, cdp, "wide, after the card, every row in layout", true)}; at the bottom: ${await streamCost(c, session!, cdp, "wide", false, true, { profile: true })}; at the bottom, every row in layout (as before): ${await streamCost(c, session!, cdp, "wide, every row in layout", true, true)}`;
    // A narrow window (the room becomes a band on top, the pane full width): the window itself resized, as a person's drag
    // would, through the test build's size file; a build without it gets the page's own viewport override instead, and
    // the row says which (the controller's (a): whether the narrow window's slow cards were the override's or the app's).
    const mainTarget = [...cdp.frames.values()].find((f) => f.type === "page" && f.url === "moss-core://app/");
    let narrow = "narrow window skipped: the harness has no main window target to resize";
    if (mainTarget !== undefined) {
      const widthNow = async () => Number(await cdp!.evaluate(mainTarget.session, "innerWidth").catch(() => 0));
      writeFileSync(windowSizeFile, "860x700");
      let how = "the window resized";
      let w = await until("the window resized to 860 px", 5_000, async () => { const x = await widthNow(); return x > 0 && x <= 900 ? x : undefined; }, 100).catch(() => 0);
      if (w === 0) {
        how = "the page's viewport override (this build has no window size seam)";
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 860, height: 700, deviceScaleFactor: 1, mobile: false }, mainTarget.session).catch(() => undefined);
        w = await widthNow();
      }
      if (w > 0 && w <= 900) {
        // The layout settles at the new size before the turn: her pane at the full width, the composer at the bottom, and
        // two animation frames with nothing of either moving.
        const settled = `new Promise((done) => { const s = document.querySelector('[class*="alpha-sheet"]'); const k = s && s.querySelector('.cl-composer'); if (!s || !k) return done(false);
          const at = () => JSON.stringify([s.getBoundingClientRect(), k.getBoundingClientRect()].map((b) => [b.x, b.y, b.width, b.height].map(Math.round)));
          const before = at(); requestAnimationFrame(() => requestAnimationFrame(() => { const sr = s.getBoundingClientRect(), kr = k.getBoundingClientRect(); done(at() === before && sr.width >= innerWidth - 40 && innerHeight - kr.bottom <= 40); })); })`;
        const settle = await until("her tab's layout settled at 860 px", 15_000, async () => {
          for (const d of await cdp!.documents()) if (d.url.startsWith("moss-plugin://moss/") && (await cdp!.evaluate(d.session, settled).catch(() => false)) === true) return "settled";
          return undefined;
        }, 200).catch(() => "not settled within 15 s");
        // Following through the resize: her transcript was at the bottom (the wide streams left it there).
        const gapAfterResize = await transcriptGap(cdp);
        const t2 = await stageTurn(c, session!, "calm", { cdp, log: join(logs, "app.log"), inConversation: true, narrow: true });
        narrow = `narrow (${w} px by ${how}, layout ${settle}; her transcript ${gapAfterResize ?? "?"} px from the bottom after the resize): ${t2.cards.join("; ")}`;
        await sleep(8_000);
        const t3 = await stageTurn(c, session!, "calm", { cdp, log: join(logs, "app.log"), inConversation: true, narrow: true });
        narrow += `; narrow after 8 s idle: ${t3.cards.join("; ")}`;
        narrow += `; a streamed reply, wide: ${streamWide}; narrow, after the card taller than the view: ${await streamCost(c, session!, cdp, "narrow, after the card")}; at the bottom: ${await streamCost(c, session!, cdp, "narrow", false, true)}; at the bottom, every row in layout (as before): ${await streamCost(c, session!, cdp, "narrow, every row in layout", true, true)}`;
        // What makes a narrow pass dearer than a wide one: Chromium's trace of a narrow reply, then the same reply with
        // one suspect switched off at a time (the containers the pane's queries read, the scroller's own containment).
        const experiments: [string, string][] = [];
        const tried: string[] = [`profiled: ${await streamCost(c, session!, cdp, "narrow, profiled", false, true, { profile: true })}`];
        for (const [name, rule] of experiments) tried.push(`${name}: ${await streamCost(c, session!, cdp, `narrow, ${name}`, false, true, { css: rule })}`);
        narrow += `; narrow experiments: ${tried.join("; ")}`;
        narrow += `; scrolling her transcript: ${await scrollChecks(cdp)}`;
      } else narrow = `narrow window skipped: neither the window's resize nor the viewport override left it narrow (${w} px)`;
      await cdp.send("Emulation.clearDeviceMetricsOverride", {}, mainTarget.session).catch(() => undefined);
      writeFileSync(windowSizeFile, "");
    }
    pressed += `; ${narrow}`;
    // The same on the island: a tool card pressed ON THE ISLAND (never the conversation, never the fallback card), then a
    // plugin's OK card (a plugin installed from a folder), which is the person's own: never on the island, and in the window once that is in front.
    writeFileSync(stageFront, "back");
    await sleep(500);
    const onIsland = await stageTurn(c, session!, "calm", { cdp, log: join(logs, "app.log"), onIsland: true });
    if (onIsland.cards.length === 0) fail("the island clause's tool turn raised no card");
    pressed += `; tool card on the island: ${onIsland.cards.join("; ")}`;
    // A fixture plugin of this clause's own (acceptance-island: a command and nothing else), so its OK card is raised and
    // pressed in every run, the full table's too: acceptance-echo, which an earlier row installs, would raise
    // none. Installed here, its card pressed, and removed after (a copy already there, which only an earlier
    // aborted run could leave, fails the clause with that said).
    const island = await pluginOnce(c, "acceptance-island", join(import.meta.dir, "fixtures", "acceptance-island"));
    if (!island.installedHere) fail(`${island.id} was installed before the island clause: its OK card can't be pressed on the island (a leftover to remove)`);
    try {
      const ok = await until(`${island.id}'s OK card`, 30_000, async () => (await cards(c!)).find((k) => k.kind === "plugin-ok" && k.pluginId === island.id), 300);
      await sleep(3_000);
      if (new RegExp(`router: ${ok.id} placed island`).test(readLog(join(logs, "app.log")))) fail("a plugin's OK card was put on the island");
      writeFileSync(stageFront, "front");
      await pressApprove(cdp, ok, join(logs, "app.log"));
      pressed += "; plugin-ok card: not on the island with the window behind, pressed in the window in front";
    } finally {
      const gone = await c!.request<{ card?: string }>("plugin.remove", { id: island.id }).catch(() => undefined);
      if (gone?.card !== undefined) { const k = await until("its removal card", 20_000, async () => (await cards(c!)).find((x) => x.id === gone.card), 300).catch(() => undefined); if (k !== undefined) await approve(c!, k).catch(() => undefined); }
    }
    pressedInHer = pressed;
    // Whole, outside the table (which cuts a long row): every reading and its timing.
    console.error(`acceptance: row ${n} readings: ${pressed}`);
    const asked = wide;
    if (asked.cards.length === 0) fail(`at "ask" ${asked.called} raised no card`);
    if (asked.mood !== "calm") fail(`at "ask", after the card's yes, her stage's mood is ${asked.mood ?? "unset"}`);
    await lower("read-only");
    const refused = await stageTurn(c, session!, "sad");
    if (refused.mood !== "calm") fail(`at read-only ${refused.called} still changed her stage (mood ${refused.mood})`);
    if (refused.result?.isError !== true && !/refused/.test(refused.result?.text ?? "")) fail(`at read-only ${refused.called} wasn't refused: ${(refused.result?.text ?? "no result").slice(0, 120)}`);
    // Her `readOnly` tool, at read-only: a read, so no card and its answer (lane C's wiring, the router's binding).
    const seen = fake?.requests.length ?? 0;
    const st = await turn(c, session!, "ACCEPTANCE-STAGE-STATUS: read the stage", 150_000);
    const mine = (fake?.requests ?? []).slice(seen);
    const statusCalled = mine.find((r) => r.toolUse !== undefined)?.toolUse;
    const status = mine.find((r) => r.toolResult !== undefined)?.toolResult;
    if (statusCalled === undefined || !statusCalled.endsWith("__stage_status")) fail(`at read-only Alpha was offered no stage_status (stop ${stopOf(st.events)})`);
    if (st.cards.length > 0) fail(`at read-only ${statusCalled} raised ${st.cards.join("; ")} (a declared read-only tool runs as a read) [packages/core/src/approvals/bot-check.ts readOnlyTool]`);
    if (status === undefined || status.isError || !status.text.includes("pinned_notes_shown_to_user") || !status.text.includes('"mood":"calm"')) fail(`at read-only ${statusCalled} didn't answer with her stage: ${(status?.text ?? "no result").slice(0, 160)}`);
    record(n, "PASS", `${called}: no card at the default level (mood joy); at "ask" ${pressedInHer} (mood calm); at read-only refused ("${(refused.result?.text ?? "").slice(0, 80)}"), the stage left as it was, and ${statusCalled} answered with no card (mood calm)`);
  } catch (err) {
    record(n, statusOf(err), `the default level passed (${called}, no card, mood joy); then: ${why(err)}`);
  } finally {
    cdp?.close();
    c?.close();
    await endChild(proc.proc);
    if (lastDaemon !== undefined && alive(lastDaemon.proc)) await endChild(lastDaemon.proc, 20_000);
  }
}

/** The sidebar's "Relaunch to update" (update-row-step.ts), over a daemon and an app of its own. */
async function updateRowRun(app: { exe: string; args: string[] }): Promise<void> {
  const n = stepNumber(FULL_STEPS, UPDATE_ROW_STEP);
  let started: ReturnType<typeof openApp> | undefined;
  let c: MossClient | undefined;
  try {
    if (lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); }
    stoppingDaemon = false;
    await startDaemonProc({});
    const daemon = lastDaemon!;
    c = (await appDriver()).client;
    const appearance = join(root, "update-row-appearance"), appLog = join(home, "logs", "app.log");
    const rpc = c;
    record(n, "PASS", await updateRowStep({
      folder: join(root, "update-row-feed"), rpc, fail, until,
      session: () => keyedCodeSession(rpc, "update-row"),
      asked: (tag) => fake!.requests.some((r) => r.lastUserText.includes(tag)),
      open: async (env) => {
        started = openApp(app, "update-row", { ...env, MOSS_TEST_APPEARANCE_FILE: appearance });
        await windowFills(started, 60_000);
        return await Cdp.connect(started.port);
      },
      appearance: (scheme) => writeFileSync(appearance, scheme),
      running: () => ({ app: started !== undefined && alive(started.proc), engine: alive(daemon.proc) }),
      log: () => readLog(appLog),
    }));
  } catch (err) {
    record(n, statusOf(err), why(err));
  } finally {
    c?.close();
    if (started !== undefined) await endChild(started.proc);
  }
}

async function reopenSteps(app: { exe: string; args: string[] }): Promise<void> {
  let reopenSession: string | undefined;
  const first = FULL_STEPS.indexOf(REOPEN_STEPS[0].name) + 1;
  const stand = launchStandIn();
  const waitGone = async (d: { proc: ChildProcess } | undefined, ms: number): Promise<void> => {
    if (d === undefined) return;
    await until("the old daemon to go", ms, () => (alive(d.proc) ? undefined : true), 200).catch(() => undefined);
  };
  /** A window opens where it was closed, and the first one stood on the setup's own session: the rows' session is pressed in the sidebar, as a person would. */
  const toRow = (win: Cdp, session: string) => until("the rows' session in the sidebar", 30_000, async () => {
    for (const d of await treeDocs(win)) {
      const at = await win.sessionRowCenter(d.session, session).catch(() => undefined);
      if (at !== undefined) { await win.click(d.session, at.x, at.y); return true; }
    }
    return undefined;
  }, 500);
  try {
    for (const [i, step] of REOPEN_STEPS.entries()) {
      const n = first + i;
      const log0 = stand.started.length;
      let appA: ReturnType<typeof openApp> | undefined;
      let appB: ReturnType<typeof openApp> | undefined;
      // The held step's daemon, once its pair stopped, holds until this file is there (MOSS_TEST_STOP_HOLD_FILE, the
      // source daemon's and a test-marked core's): the run writes it once the reopened app has dialled, so the app
      // always finds the old daemon still going, whatever the machine's speed (try 10's run 3 found it gone).
      const holdFile = "held" in step ? join(root, `stop-hold-${i + 1}`) : undefined;
      try {
        // A daemon of this step's own (the held step's slow to go), and the app on it.
        if (lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); }
        stoppingDaemon = false;
        // A daemon of an earlier build (an upgrade pair's old half) has no such hold: the step can't test what it names.
        if (holdFile !== undefined && !daemonTakesStopHold()) block("this build's daemon has no stop hold (MOSS_TEST_STOP_HOLD_FILE, an earlier build): the old daemon can't be held until the app has dialled");
        if (holdFile !== undefined) rmSync(holdFile, { force: true });
        // The capped step's daemon: its stop's bound made 1 ms, so the process ends while the stop's tail still runs
        // (the source daemon's seam; a packaged core keeps its own 5 s bound, and the step is blocked there).
        const capped = "capped" in step;
        if (capped && !daemonTakesStopBudget()) block(target === "source" ? "this tree's daemon has no stop bound to cut (MOSS_TEST_STOP_BUDGET_MS, an earlier build)" : "this packaged core has no test stop bound to cut (MOSS_TEST_STOP_BUDGET_MS, an earlier build)");
        await startDaemonProc(holdFile !== undefined ? { MOSS_TEST_STOP_HOLD_FILE: holdFile } : capped ? { MOSS_TEST_STOP_BUDGET_MS: "1" } : {});
        const old = lastDaemon!;
        appA = openApp(app, `reopen-${i + 1}-a`);
        await windowFills(appA, 60_000);
        if ("stale" in step) {
          // A crash of both: the app and the daemon killed outright, which leaves core.sock and core.lock behind.
          // Windows has no process groups: `process.kill(-pid)` there ends nothing, so the app and the daemon are ended as trees.
          for (const p of [appA.proc, old.proc]) { if (process.platform === "win32") killTree(p.pid!); else { try { process.kill(-p.pid!, "SIGKILL"); } catch { /* gone */ } } }
          await waitGone(old, 10_000);
          await until("the killed app to go", 10_000, () => (alive(appA!.proc) ? undefined : true), 200);
          // Windows' endpoint is a named pipe, which leaves no file once its process is gone: only core.lock (its owner dead) stays, and the next start reclaims it.
          const staleFiles = process.platform === "win32" ? ["core.lock"] : ["core.sock", "core.lock"];
          const left = staleFiles.filter((f) => existsSync(join(home, "run", f)));
          if (left.length < staleFiles.length) block(`killing the daemon left ${left.join(", ") || "nothing"} in run/, not a stale ${staleFiles.join(" and ")}`);
          stand.arm();
          appB = openApp(app, `reopen-${i + 1}-b`);
          const took = await windowFills(appB, 60_000);
          await stand.settle();
          if (lastDaemon === old || !alive(lastDaemon!.proc)) fail("the window filled with no new daemon running");
          record(n, "PASS", `a stale core.sock and core.lock, no daemon: the window filled ${(took / 1000).toFixed(1)} s after the app opened; ${stand.started.slice(log0).join("; ")}`);
        } else {
          // A turn that keeps running, then the app quits as the owner's does (the tray's Quit stops both halves).
          const c = (await appDriver()).client;
          // A code session of MOSS's own agent that this step makes sure of (the first step makes it, the later ones reuse it, as the
          // unit's own setup did): never "the newest", which in a home an earlier unit used is that unit's (the ACP row's agent, gone by now).
          const session = (reopenSession ??= await keyedCodeSession(c, "reopen-work").catch((err: unknown) => { c.close(); return block(`no code session to run a turn in: ${(err instanceof Error ? err.message : String(err)).slice(0, 600)}`); }));
          // Mid text (a held model stream), or mid tool call (the fixture's Echo given `acceptance-hold`, never answered).
          const toolCall = "toolCall" in step;
          const tag = `${toolCall ? "ACCEPTANCE-HOLDTOOL" : "ACCEPTANCE-SLOW"}-${randomBytes(3).toString("hex").toUpperCase()}`;
          const asked = fake!.requests.length;
          const sent = await c.request<{ seq: number }>("session.send", { id: session, message: { text: `${tag} keep going`, clientMessageId: randomUUID() } }, 30_000);
          await until("the turn to be running (the fake asked)", 60_000, () => (fake!.requests.slice(asked).some((r) => r.lastUserText.includes(tag)) ? true : undefined), 200);
          let heldCall: string | undefined;
          if (toolCall) {
            // (The safety reviewer reads the same words before the call runs, and has no such tool: its request, answered in text, says nothing of the turn's.)
            const answers = fake!.requests.slice(asked).filter((r) => r.lastUserText.includes(tag)).map((r) => r.answered);
            if (answers.length > 0 && answers.every((a) => a === "text")) block("the bot has no Echo tool (the fixture plugin isn't installed: step 4)");
            // The call running: its card (if any) answered as the app would, its tool_call in the log with no result.
            // The call's tool_call event comes BEFORE its approval card (the call waits in the approval, "in: the approval (a card waits
            // here for an answer)", until the card is answered): a call counted as running the moment its event shows can be one still
            // waiting for a card that arrives a moment later, and an engine with a card waiting for the user does not take the app's
            // quit (runs 45363969824 and 45372871025: "still waiting after 90 s, in: the approval"). The call is running when its event
            // has stood through two looks, 300 ms apart, with no card of the session left waiting.
            let looks = 0;
            heldCall = await until("the held Echo call to be running", 60_000, async () => {
              let waiting = 0;
              for (const card of await cards(c).catch(() => [])) if (card.session === undefined || card.session === session) { waiting++; await approve(c, card, { log: appA!.log }).catch(() => undefined); }
              const evs = (await history(c, session!)).filter((e) => typeof e.seq === "number" && e.seq > sent.seq);
              const call = evs.find((e) => e.type === "tool_call" && /Echo$/.test(String(e.name)));
              const id = call === undefined ? undefined : String(call.callId);
              const running = id !== undefined && !evs.some((e) => e.type === "tool_result" && e.callId === id);
              looks = running && waiting === 0 ? looks + 1 : 0;
              return running && looks >= 2 ? id : undefined;
            }, 300);
          }
          c.close();
          const quitAt = Date.now();
          const oldLogAt = readLog(old.log).length;
          // The owner's quit (the tray's Quit): the app is given 20 s (a hot
          // machine's Electron is slow to go), and the old daemon must take the quit (its pair stops) before the reopen.
          // An app that had to be killed never quit: the step didn't test what it names. An app that quit while its
          // daemon never took it is the bug the step exists for.
          const quitAlone = await quitApp(appA, 20_000);
          const quitTaken = await until("the old daemon to take the app's quit", 30_000, () => (!alive(old.proc) || /\[pair\] stopping the daemon/.test(readLog(old.log).slice(oldLogAt)) ? true : undefined), 200).catch(() => false);
          if (quitTaken !== true) {
            if (!quitAlone) block(`the app didn't quit within 20 s on this machine and was killed, so the old daemon never got its quit: the step didn't test a quit (${lastLines(appA.log, 2)})`);
            fail(`the app quit, but the old daemon never took the quit (no "[pair] stopping the daemon" in 30 s, and it still runs): ${lastLines(old.log, 2)} [the old daemon's lines since the quit: ${readLog(old.log).slice(oldLogAt).split("\n").filter((l) => /\[pair\]|app connection|connection \d+|stopping|\[stop\]/.test(l)).slice(-12).map((l) => l.replace(/^\S+\s+/, "").slice(0, 150)).join(" | ") || "none"}; the app's last lines: ${lastLines(appA.log, 3)}]`);
          }
          await sleep(step.delayMs);
          const oldAlive = alive(old.proc);
          // Held, the old daemon can't have gone: one that did ignored the hold (a seam missing from this core).
          if (holdFile !== undefined && !oldAlive) fail(`the held daemon went before the app reopened: it didn't take MOSS_TEST_STOP_HOLD_FILE (${lastLines(old.log)})`);
          stand.arm();
          appB = openApp(app, `reopen-${i + 1}-b`);
          let held = "";
          if (holdFile !== undefined) {
            const heldFrom = Date.now();
            const dialled = await firstDialOutcome(appB, 30_000).finally(() => writeFileSync(holdFile, "go\n"));
            if (!alive(old.proc)) fail(`the held daemon went before the app's first dial came back ("${dialled}")`);
            held = `; the old daemon held ${((Date.now() - heldFrom) / 1000).toFixed(1)} s, until the app's first dial came back ("${dialled}")`;
          }
          const took = await windowFills(appB, 60_000);
          await stand.settle();
          const oldGoneMs = old.proc.exitCode !== null || old.proc.signalCode !== null ? "gone" : "still running";
          if (lastDaemon === old) fail(`the window filled on the old daemon (${oldGoneMs}), not a new one`);
          // The interrupted turn, honestly: the session doesn't still say it's running, and its history ends the turn.
          const d = (await appDriver()).client;
          const events = await until("the bot side after the reopen", 60_000, () => history(d, session!).catch(() => undefined), 1_000);
          const at = events.findIndex((e) => JSON.stringify(e).includes(tag));
          const after = at < 0 ? [] : events.slice(at + 1);
          const ends = after.filter((e) => /turn_completed|turn_interrupted|interrupted|agent_error|turn_failed/.test(String(e.type)));
          const status = (await d.request<{ session?: { status?: string } }>("session.get", { id: session }).catch(() => ({ session: undefined }))).session?.status;
          d.close();
          if (at < 0) fail("the quit turn's message isn't in the conversation after the reopen");
          if (ends.length === 0) fail(`the interrupted turn has no end in the conversation (events after it: ${[...new Set(after.map((e) => String(e.type)))].join(", ") || "none"}; bot status ${status ?? "?"})`);
          const end = ends[ends.length - 1]!;
          let cappedNote = "";
          if (heldCall !== undefined) {
            // What the owner sees of a call cut off by the quit, everything observed before any verdict.
            const seen: string[] = [];
            const wrong: string[] = [];
            const result = after.find((e) => e.type === "tool_result" && e.callId === heldCall);
            if (result === undefined) wrong.push("the call has no result in the conversation (a tool_use left open)");
            else seen.push(`its result: ${result.interrupted === true ? "interrupted" : result.isError === true ? "an error" : "a success"} ("${String(result.output ?? "").slice(0, 60)}")`);
            const win = await Cdp.connect(appB!.port);
            let view = "";
            let statuses: string[] = [];
            try {
              await toRow(win, session!);
              view = await until("the quit turn drawn in the window", 30_000, async () => { const t = await treeText(win).catch(() => ""); return t.includes(tag) ? t : undefined; }, 500);
              await sleep(1_500);
              view = await treeText(win).catch(() => view);
              // The tool rows' status (a glyph with `data-status`, its label for a screen reader), in the order drawn.
              const read = "JSON.stringify([...document.querySelectorAll('.cl-conv-status')].map((e) => e.getAttribute('data-status')))";
              statuses = (await Promise.all((await treeDocs(win)).map((d) => win.evaluate(d.session, read).then((v) => JSON.parse(String(v)) as string[], () => [])))).flat();
            } finally {
              win.close();
            }
            const row = statuses.at(-1);
            seen.push(`the tool row's status is ${row ?? "not drawn"}`);
            if (row !== "interrupted") wrong.push(`the tool row's status is ${row ?? "not drawn"}, not interrupted`);
            if (/is thinking|is working/.test(view)) wrong.push(`the window still says the bot is busy ("${/[^.\n]*is (thinking|working)/.exec(view)?.[0] ?? ""}")`);
            const after3 = (await appDriver()).client;
            const ok = `ACCEPTANCE-TAG-${randomBytes(4).toString("hex").toUpperCase()}`;
            const before = (await history(after3, session!)).length;
            const askedBefore = fake!.requests.length;
            // What the next turn's requests carried (each message's role and blocks, the text cut short), for a failure
            // to say whether the fake or the product did it: the TAG's words should be in the last user message.
            const shapes = () => fake!.requests.slice(askedBefore).map((r) => {
              const msgs = ((r.body as { messages?: { role?: string; content?: unknown }[] } | undefined)?.messages ?? []).slice(-4);
              const blocks = (c: unknown) => (typeof c === "string" ? [`text:${JSON.stringify(c.slice(-80))}`] : Array.isArray(c) ? c.map((b: { type?: string; text?: string; name?: string; content?: unknown }) => b.type === "text" ? `text:${JSON.stringify(String(b.text).slice(-80))}` : b.type === "tool_use" ? `tool_use:${b.name}` : b.type === "tool_result" ? `tool_result:${JSON.stringify(JSON.stringify(b.content ?? "").slice(0, 60))}` : String(b.type)) : []);
              return `[answered ${r.answered}; said ${JSON.stringify(newestDirectiveOf(r.lastUserText).slice(0, 60))}; last messages: ${msgs.map((m) => `${m.role}(${blocks(m.content).join(", ")})`).join(" | ")}]`;
            }).join(" ");
            // Its cards read from the reopened app's own log (the first app's \`app.log\` never hears of them).
            const { events: next } = await turn(after3, session!, `${ok} are you back?`, undefined, { log: appB!.log }).catch((err: unknown) => {
              throw new Error(`${err instanceof Error ? err.message : String(err)}; the fake was asked: ${shapes() || "nothing"}`);
            });
            const later = (await history(after3, session!)).slice(before);
            after3.close();
            if (!JSON.stringify(next).includes(`ACCEPTANCE-REPLY-OK ${ok}`)) wrong.push(`the next message got no reply of its own (stop ${stopOf(next)}${errorsOf(next).length ? `: ${errorsOf(next)[0]}` : ""})`);
            else seen.push("the next message got its own reply");
            const again = later.filter((e) => e.type === "tool_call" && /Echo$/.test(String(e.name)));
            if (again.length > 0) wrong.push(`the next turn ran the call again (${again.length} Echo call(s))`);
            else seen.push("the call wasn't run again");
            if (wrong.length > 0) fail(`after quitting mid tool call: ${wrong.join("; ")} (seen: ${seen.join("; ")}; the next turn asked the fake: ${shapes() || "nothing"})`);
            cappedNote = `; mid tool call: ${seen.join("; ")}`;
          }
          if (capped) {
            // The stop was cut off (its log says so, and what it still waited on), and what the owner sees after it.
            const cut = firstLine(old.log, /\[stop\] not done after/);
            if (cut === undefined) fail(`the old daemon's stop wasn't cut off at its bound (no "[stop] not done after" in its log): the step didn't test what it names (${lastLines(old.log)})`);
            const reason = String(end.stopReason ?? "");
            if (end.type !== "turn_completed" || !/aborted|interrupted|stopped/.test(reason)) fail(`after the cut-off stop the turn ends as ${String(end.type)} (${reason || "no stop reason"}), not stopped`);
            const after2 = (await appDriver()).client;
            const win = await Cdp.connect(appB!.port);
            let view = "";
            try {
              // The quit turn's message drawn, then a moment for its turn state to settle.
              await toRow(win, session!);
              view = await until("the quit turn drawn in the window", 30_000, async () => { const t = await treeText(win).catch(() => ""); return t.includes(tag) ? t : undefined; }, 500);
              await sleep(1_500);
              view = await treeText(win).catch(() => view);
            } finally {
              win.close();
            }
            if (/is thinking|is working/.test(view)) fail(`after the cut-off stop the window still says the bot is busy ("${/[^.\n]*is (thinking|working)/.exec(view)?.[0] ?? ""}")`);
            const bots = await after2.request<{ bots: { mainSession: string; status?: string; state?: string }[] }>("bot.list", {});
            const row = bots.bots.find((b) => b.mainSession === session);
            if (row?.state === "thinking") fail(`after the cut-off stop bot.list still says thinking (status ${row.status ?? "?"})`);
            const ok = `ACCEPTANCE-TAG-${randomBytes(4).toString("hex").toUpperCase()}`;
            const { events: next } = await turn(after2, session!, `${ok} are you back?`);
            after2.close();
            if (!JSON.stringify(next).includes(`ACCEPTANCE-REPLY-OK ${ok}`)) fail(`after the cut-off stop the next message got no reply of its own (stop ${stopOf(next)}${errorsOf(next).length ? `: ${errorsOf(next)[0]}` : ""})`);
            cappedNote = `; the stop was cut off (${cut!.replace(/^.*\[stop\] /, "").slice(0, 160)}); bot.list says ${row?.state ?? "?"}, the window shows no busy bot, and the next message got its own reply`;
          }
          record(n, "PASS", `quit mid-turn, reopened ${step.delayMs / 1000} s later (the old daemon ${oldAlive ? "still going" : "gone"} then): the window filled ${(took / 1000).toFixed(1)} s after the app opened (${((Date.now() - quitAt) / 1000).toFixed(1)} s after the quit)${held}; the turn ends as ${String(end.type)}${end.stopReason !== undefined ? ` (${String(end.stopReason)})` : ""}${cappedNote}; ${stand.started.slice(log0).join("; ") || "no launch asked"}`);
        }
      } catch (err) {
        record(n, statusOf(err), `${why(err)}${stand.started.length > log0 ? ` [launch stand-in: ${stand.started.slice(log0).join("; ")}]` : ""}`);
      } finally {
        await stand.settle();
        if (holdFile !== undefined) writeFileSync(holdFile, "go\n");
        if (appA !== undefined && alive(appA.proc)) await endChild(appA.proc);
        if (appB !== undefined) await endChild(appB.proc);
        // The daemon the app's quit stops goes by itself (the pair); a test that failed may have left one.
        await waitGone(lastDaemon, 20_000);
      }
    }
  } finally {
    stand.stop();
  }
}

/** The cold-start step, in the order a real start has: the app is up FIRST with no daemon, then the daemon starts, and its
 *  plugin registry opens a moment later (a delay the test daemon takes, so the app's connect lands inside the opening on
 *  purpose; a packaged core takes none). The shell must fill the window within COLD_START_SECONDS of the daemon's start. */
const COLD_START_SECONDS = 40;
async function coldStartStep(app: { exe: string; args: string[] }, runs: number): Promise<void> {
  // Its own place in the table, never the table's last row: the idle step runs after it.
  const n = stepNumber(FULL_STEPS, COLD_START_STEP);
  const took: number[] = [];
  try {
    for (let i = 1; i <= runs; i++) {
      // No daemon: the one from the steps before ends.
      if (lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); }
      const port = freePort();
      const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
      const appLog = join(home, "logs", "app.log");
      const logFrom = readLog(appLog).length;
      const proc = startChild(`cold-app-${i}`, app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
      let cdp: Cdp | undefined;
      try {
        await until("the window's DevTools port", 120_000, async () => {
          if (!alive(proc.proc)) fail(`the app exited (${proc.proc.exitCode ?? proc.proc.signalCode}): ${firstLine(proc.log, /refusing|refused|failed|error/i) ?? lastLines(proc.log)}`);
          try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
        }, 500);
        // The app is waiting for a daemon (it has said so), and has been for a moment.
        await until("the app to be waiting for a daemon", 60_000, () => (/pair: (unavailable|starting-daemon|reconnecting)/.test(readLog(appLog).slice(logFrom)) ? true : undefined), 300);
        await sleep(1_000);
        const at = Date.now();
        const delay: Record<string, string> = target === "source" ? { MOSS_ACCEPTANCE_REGISTRY_DELAY_MS: "5000", MOSS_ACCEPTANCE_REGISTRY_ANSWER_DELAY_MS: "8000" } : {};
        await startDaemonProc(delay);
        await until(`the shell to fill the window within ${COLD_START_SECONDS} s of the daemon's start`, COLD_START_SECONDS * 1000, () => shellDoc(cdp!)).catch(async (e: unknown) => fail(`${why(e)} (frames: ${await dumpFrames(cdp!).catch(() => "?")}; app.log: ${readLog(appLog).slice(logFrom).split("\n").filter((l) => /pair:|layers:|registry/.test(l)).slice(-6).join(" | ").slice(0, 500)})`));
        took.push(Date.now() - at);
        const since = readLog(appLog).slice(logFrom);
        if (/Nothing fills this window/.test(since)) fail("the fallback note was drawn");
      } finally {
        cdp?.close();
        await endChild(proc.proc);
      }
    }
    record(n, "PASS", `${runs} cold start(s): the shell filled the window ${took.map((t) => `${(t / 1000).toFixed(1)} s`).join(", ")} after the daemon started`);
  } catch (err) {
    record(n, statusOf(err), `${took.length + 1} of ${runs}: ${why(err)}`);
  }
}


/** The two release rows (release-step.ts): a daemon and an app of the test builds, each stamped with the release the row needs.
 *  Packaged target only: the stamps are a test build's seam, which the source target doesn't have. */
async function releaseSteps(app: { exe: string; args: string[] }): Promise<void> {
  const installN = stepNumber(FULL_STEPS, RELEASE_INSTALL_STEP), behindN = stepNumber(FULL_STEPS, RELEASE_BEHIND_STEP), aheadN = stepNumber(FULL_STEPS, RELEASE_AHEAD_STEP);
  if (target !== "packaged" || !packagedCoreSays("MOSS_TEST_ENGINE_RELEASE")) {
    const why0 = "the release stamps (MOSS_TEST_ENGINE_RELEASE, MOSS_TEST_APP_RELEASE) are a test build's seam; this core has none, so the run never makes an engine and an app of different releases";
    record(installN, "BLOCKED", why0);
    record(behindN, "BLOCKED", why0);
    record(aheadN, "BLOCKED", why0);
    return;
  }
  const appLog = join(home, "logs", "app.log");
  /** The window's root document as text, or "" while none draws. */
  const windowText = async (cdp: Cdp): Promise<string> => {
    const doc = (await cdp.documents()).find((d) => d.url.startsWith("moss-core://app/") && !d.url.includes("?"));
    return doc === undefined ? "" : String(await cdp.evaluate(doc.session, "document.body ? document.body.innerText : ''").catch(() => ""));
  };
  /** An app stamped with a release (and a stand-in for its update server), headless over the home's daemon; its window's DevTools. */
  const openApp = async (name: string, stamp: Record<string, string>): Promise<{ proc: { proc: ChildProcess; log: string }; cdp: Cdp }> => {
    const port = freePort();
    const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_DEBUG: "1", ...stamp };
    const proc = startChild(name, app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
    let cdp: Cdp | undefined;
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc.proc)) fail(`the app exited (${proc.proc.exitCode ?? proc.proc.signalCode}): ${firstLine(proc.log, /refusing|refused|failed|error/i) ?? lastLines(proc.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    return { proc, cdp: cdp! };
  };
  const stopDaemon = async (): Promise<void> => { if (lastDaemon !== undefined && alive(lastDaemon.proc)) { stoppingDaemon = true; await endChild(lastDaemon.proc, 20_000); } };

  try {
    // INSTALL: the bundle's own `engine install` (what an app runs before it starts the login item) into the run's home, then the
    // engine started from where the login item would start it. Nothing placed there before: the home's `bin/` is this row's own, and
    // is taken out again so the rows after it run on a home with no installed engine, as they did.
    await stopDaemon();
    const bundleDaemon = join(appBundle!, "Contents", "Resources", "daemon");
    const bin = join(home, "bin");
    rmSync(bin, { recursive: true, force: true });
    try {
      // Timed (the start-up lane's evidence): one run of the engine binary that places a fresh copy, and one that only loads and says
      // its version, so the cost of loading the engine for a command is a number in this row.
      const installAt = Date.now();
      const installed = spawnSync(join(bundleDaemon, "moss-core"), ["engine", "install", "--app", appBundle!], { env: baseEnv(), encoding: "utf8", timeout: 120_000 });
      const installMs = Date.now() - installAt;
      const versionAt = Date.now();
      spawnSync(join(bundleDaemon, "moss-core"), ["--version"], { env: baseEnv(), encoding: "utf8", timeout: 60_000 });
      const versionMs = Date.now() - versionAt;
      const said = (installed.stdout ?? "").trim().split("\n").at(-1) ?? "";
      let result: { installed?: boolean; unsafe?: boolean; binary?: string; build?: string } = {};
      try { result = JSON.parse(said) as typeof result; } catch { /* named below */ }
      if (installed.status !== 0 || result.installed !== true) fail(`engine install didn't place the engine (exit ${installed.status}: ${(installed.stderr ?? "").trim().slice(0, 300) || said.slice(0, 300) || "no output"})`);
      if (result.unsafe === true) fail("engine install says the home's engine doesn't meet the engine's code requirement (unsafe): the app would start its own instead");
      const placed = join(bin, "daemon");
      if (result.binary !== join(placed, "moss-core")) fail(`engine install names ${result.binary} as the binary, not ${join(placed, "moss-core")}`);
      // The set the bundle holds is the set the home holds: every file of the app's daemon/ folder (the stray `.DS_Store` aside).
      const bundled = readdirSync(bundleDaemon).filter((f) => !f.startsWith(".")).sort();
      const inHome = readdirSync(placed).filter((f) => !f.startsWith(".") && !f.endsWith(".new") && !f.endsWith(".old")).sort();
      if (bundled.join(",") !== inHome.join(",")) fail(`the home's daemon/ holds ${inHome.join(", ")}, the bundle's holds ${bundled.join(", ")}`);
      // A folder entry (the screen helper's app) is compared file by file, its links by their target.
      for (const f of bundled) { const d = entryDifference(join(placed, f), join(bundleDaemon, f), f); if (d !== undefined) fail(`${f} in the home isn't the bundle's, byte for byte (${d})`); }
      if (!existsSync(join(bin, "plugins")) || !existsSync(join(bin, "engine.json"))) fail("the bundled plugin tree or the install marker isn't beside the engine in the home");
      const marker = JSON.parse(readFileSync(join(bin, "engine.json"), "utf8")) as { build?: string };
      if (!/^\d{14}$/.test(marker.build ?? "")) fail(`the install marker carries no build stamp (${JSON.stringify(marker.build)}): a newer build of this release would never replace it`);
      // What an update leaves beside the new copy: gone once this engine's first full start is through (update/set-aside.ts).
      const aside = [join(placed, "moss-core.old"), join(bin, "plugins.old")];
      writeFileSync(aside[0]!, "an engine an update set aside");
      mkdirSync(join(aside[1]!, "x"), { recursive: true });
      writeFileSync(join(aside[1]!, "x", "a"), "x");
      // The installed engine, started from the home.
      const logFrom = 0;
      const daemon = await startDaemonProc({}, false, join(placed, "moss-core"));
      const c = (await appDriver()).client;
      try {
        // The plugins come up on the plugin Bun beside the engine: the listing and the model plugins are waited for before the key is entered.
        const listed = await until("the character plugin's MCP server to list (the engine's `plugin MCP moss/character/figure` line)", 120_000, () => /\[plugins\] plugin MCP moss\/character\/figure: listed \d+ tool\(s\)[^\n]*/.exec(readLog(daemon.log))?.[0], 300).catch((err: unknown) => {
          // What the engine's own log says of its plugins, for a failure to name its cause.
          const said = readLog(join(home, "logs", "daemon.log")).split("\n").filter((l) => /plugin|worker|link|crash|sandbox|denied|exit/i.test(l)).slice(-14).map((l) => l.slice(0, 220)).join(" | ");
          return fail(`${why(err)} (the engine's log: ${said.slice(0, 1500) || "nothing about plugins"})`);
        });
        await modelPluginsUp();
        await sleep(2_000);
        await signInKey(c);
        const log = readLog(daemon.log).slice(logFrom);
        for (const re of MISSING_BESIDE) { const m = re.exec(log); if (m !== null) fail(`the installed engine says: ${m[0].slice(0, 200)}`); }
        const session = await keyedCodeSession(c, "release-install");
        // No app runs in this row, so the tool's card (answered over RPC, as the sealed frame would) has no app to have been told of it.
        const wasAppless = appless;
        appless = true;
        let called: Awaited<ReturnType<typeof callTurn>>;
        try { called = await callTurn({ requests: () => fake!.requests, turn: (s: string, t: string, ms?: number) => turn(c, s, t, ms) } as unknown as ExampleCtx, session, "figure_status", {}); } finally { appless = wasAppless; }
        // The plugin's own words: its code ran in the plugin Bun beside the engine (no avatar is shown in a run, and it says so).
        if (!/no avatar is shown/.test(called.result.text)) fail(`${called.called} answered, but not with the plugin's own words: ${called.result.text.slice(0, 200)}`);
        await until("the old engine copy an update left to be removed (the engine's `update: the old engine copy …` line)", 90_000, async () => aside.every((f) => !existsSync(f)) || undefined);
        record(installN, "PASS", `what an update left beside it was gone once it was up; engine install placed ${bundled.join(", ")} and the plugin tree in the home (marker build ${marker.build}; that run took ${installMs} ms, a --version run ${versionMs} ms), the engine started from there found the process holder and the link sidecar (no missing-file line), "${listed.replace(/^\[plugins\] /, "").slice(0, 90)}", and ${called.called} answered in the plugin's words`);
      } finally {
        c.close();
      }
    } finally {
      await stopDaemon();
      rmSync(bin, { recursive: true, force: true });
    }
  } catch (err) {
    record(installN, statusOf(err), why(err));
  }

  try {
    // BEHIND: the engine is on 9.0.0, the app on 1.0.0.
    await stopDaemon();
    await startDaemonProc({ MOSS_TEST_ENGINE_RELEASE: ENGINE_NEWER });
    const seen: string[] = [];
    for (const [outcome, words] of [["ready:" + ENGINE_NEWER, RELEASE_WORDS.installing], ["offline", RELEASE_WORDS.offline]] as const) {
      const logFrom = readLog(appLog).length;
      const a = await openApp(`release-behind-${outcome.split(":")[0]}`, { MOSS_TEST_APP_RELEASE: APP_OLDER, MOSS_TEST_UPDATE_OUTCOME: outcome, MOSS_TEST_RELEASE_RETRY_MS: "60000" });
      try {
        const text = await until(`the window to say ${JSON.stringify(words)}`, 90_000, async () => { const t = await windowText(a.cdp); return t.includes(words) ? t : undefined; }, 500);
        await sleep(2_500);
        const since = readLog(appLog).slice(logFrom);
        const refused = since.split("\n").filter((l) => /pair: this app \(release [^)]*\) is behind the engine/.test(l));
        if (refused.length !== 1) fail(`the engine should have refused the app once and the app never dialled again (the app's log has ${refused.length} such lines: ${since.split("\n").filter((l) => /pair:|release:/.test(l)).slice(-5).join(" | ").slice(0, 400)})`);
        if (/pair: connected/.test(since)) fail("the app connected while it was behind the engine");
        if (/Starting MOSS/.test(text)) fail(`the window still says it is starting: ${text.slice(0, 200)}`);
        seen.push(`${outcome.split(":")[0]}: "${text.replace(/\s+/g, " ").slice(0, 110)}"`);
      } finally {
        a.cdp.close();
        await endChild(a.proc.proc);
      }
    }
    record(behindN, "PASS", `the engine on ${ENGINE_NEWER} refused the app on ${APP_OLDER} once, and it never dialled again; its window said ${seen.join("; ")}`);
  } catch (err) {
    record(behindN, statusOf(err), why(err));
  }

  try {
    // AHEAD: the engine on 1.0.0 with a turn still running, the app on 9.0.0. The app's bundle is a folder the run makes in its temp
    // home, carrying a stand-in engine that says it is release 9.0.0 (both layouts, so any OS finds it); the test core takes the
    // stand-in for the code requirement (MOSS_TEST_ENGINE_COPY_CHECK), and checks its `--version` as always.
    const standIn = join(root, "release-app-bundle");
    for (const res of [join(standIn, "Contents", "Resources"), join(standIn, "resources")]) {
      mkdirSync(join(res, "daemon"), { recursive: true });
      mkdirSync(join(res, "plugins"), { recursive: true });
      writeFileSync(join(res, "daemon", "moss-core"), `#!/bin/sh\necho "moss ${APP_NEWER}"\n`, { mode: 0o755 });
      // The files an engine copy carries beside the engine (engineSidecars: every OS's names; each OS places its own): the copy refuses a bundle without them.
      for (const f of ["moss-plugin-bun", "moss-link", "moss-process-holder", "moss-plugin-bun.exe", "moss-link.exe", "moss-conpty.exe"]) writeFileSync(join(res, "daemon", f), `#!/bin/sh\nexit 0\n`, { mode: 0o755 });
    }
    await stopDaemon();
    await startDaemonProc({ MOSS_TEST_ENGINE_RELEASE: ENGINE_OLDER, MOSS_TEST_ENGINE_COPY_CHECK: "pass" });
    const c = (await appDriver()).client;
    let a: { proc: { proc: ChildProcess; log: string }; cdp: Cdp } | undefined;
    try {
      await signInKey(c);
      // The held turn runs in a code session of MOSS's own agent, not in Alpha's conversation: a routine of the chain's home fires in hers
      // when this daemon starts, and its result is folded into a running turn there, which the fake then answers at once.
      const session = await keyedCodeSession(c, "release-work");
      const tag = `ACCEPTANCE-SLOW-${randomBytes(3).toString("hex").toUpperCase()}`;
      const asked = fake!.requests.length;
      await c.request("session.send", { id: session, message: { text: `${tag} keep going`, clientMessageId: randomUUID() } }, 30_000);
      await until("the turn to be running (the fake asked)", 60_000, () => (fake!.requests.slice(asked).some((r) => r.lastUserText.includes(tag)) ? true : undefined), 200);
      const logFrom = readLog(appLog).length;
      a = await openApp("release-ahead", { MOSS_TEST_APP_RELEASE: APP_NEWER, MOSS_TEST_APP_BUNDLE: standIn });
      const text = await until(`the window to say it waits for work to finish`, 90_000, async () => { const t = await windowText(a!.cdp); return t.includes(RELEASE_WORDS.waiting) && t.includes(RELEASE_WORDS.switchNow) ? t : undefined; }, 500).catch(async (err: unknown) => {
        // What the window said and what the engine counted, for a failure to name its own cause.
        const read = (await windowText(a!.cdp)).replace(/\s+/g, " ").slice(0, 300);
        const busy = JSON.stringify(await c.request("update.status", {}).catch((e: unknown) => String(e))).slice(0, 200);
        return fail(`${why(err)} (the window read "${read}"; the app's log: ${readLog(appLog).slice(logFrom).split("\n").filter((l) => /release:|pair:/.test(l)).slice(-6).join(" | ").slice(0, 400)}; update.status: ${busy})`);
      });
      if (!/1 running/.test(text)) fail(`the window doesn't say one turn is running: ${text.slice(0, 200)}`);
      // The person's "Switch now", pressed in the window.
      const doc = (await a.cdp.documents()).find((d) => d.url.startsWith("moss-core://app/") && !d.url.includes("?"))!;
      const clicked = await a.cdp.evaluate(doc.session, `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(RELEASE_WORDS.switchNow)}); if (!b) return false; b.click(); return true; })()`);
      if (clicked !== true) fail("no Switch now button in the window");
      await until("the app to be switching", 60_000, () => (/release: notice switching/.test(readLog(appLog).slice(logFrom)) ? true : undefined), 300);
      record(aheadN, "PASS", `the app on ${APP_NEWER} over the engine on ${ENGINE_OLDER} with a turn running: its window said "${text.replace(/\s+/g, " ").slice(0, 120)}", and Switch now put the app to switching`);
    } finally {
      c.close();
      if (a !== undefined) { a.cdp.close(); await endChild(a.proc.proc); }
    }
  } catch (err) {
    record(aheadN, statusOf(err), why(err));
  }
}

/** The upgrade run (--upgrade-from): this build on the home, user home and keychain file an earlier build's
 *  --keep-state run left, in the order the owner's upgrade has: the app opens first, the daemon after. Each thing the
 *  earlier run made is its own step: the key, the conversation, the plugin, the fence, the bundled tools, the setting,
 *  and the daemon's trust in what the old build signed. */
/**
 * The feed rows (feed-update-step.ts): the OLD test twin (`--app`, watch.sh's copy) finds the new twin on the try's own feed
 * (`--feed`, served here on 127.0.0.1), downloads and checks it under the try's key (`--feed-key`, a public key), and installs
 * it as it quits, through the real updater: Squirrel's ShipIt replaces the copy in place. Its own engine (the old twin's,
 * copied out of the bundle as packagedCore does) runs on the old run's home, and says when the app may install. The upgrade
 * rows then run on the bundle as it is: the new twin's. Not proven here: the app reopening by itself after an update
 * (FEED_NOT_PROVEN). An install that didn't happen leaves the upgrade rows the new twin all the same (copied over the old).
 */
async function feedUpdateRun(app: { exe: string; args: string[] }): Promise<void> {
  const nFind = stepNumber(STEPS, FEED_FIND_STEP), nDownload = stepNumber(STEPS, FEED_DOWNLOAD_STEP), nInstall = stepNumber(STEPS, FEED_INSTALL_STEP);
  const blockAfter = (from: number, detail: string) => { for (const n of [nFind, nDownload, nInstall]) if (n >= from && !rows.some((r) => r.n === n)) record(n, "BLOCKED", detail); };
  const want = bundleCode(feedNewApp!), before = bundleCode(appBundle!);
  const asNew = (why: string) => {
    if (installVerdict(before, bundleCode(appBundle!), want).ok) return;
    say(`the install didn't happen (${why}): the new twin is copied over the old one for the upgrade rows`);
    rmSync(appBundle!, { recursive: true, force: true });
    const r = spawnSync("ditto", [feedNewApp!, appBundle!], { encoding: "utf8" });
    if (r.status !== 0) fail(`the new twin couldn't be copied in place of the old one (${(r.stderr ?? "").trim().slice(0, 200)})`);
  };
  // Squirrel names its job and folder after the bundle id: the old twin's own, never a real MOSS id (ship-it.ts).
  const refused = shipItRefusal(bundleId);
  if (refused !== undefined) {
    blockAfter(nFind, `not run: ${refused}`);
    asNew("not run");
    return;
  }
  const res = join(root, "feed-old", "Resources");
  mkdirSync(res, { recursive: true, mode: 0o700 });
  cpSync(join(appBundle!, "Contents", "Resources", "daemon"), join(res, "daemon"), { recursive: true, verbatimSymlinks: true });
  const plugins = join(appBundle!, "Contents", "Resources", "plugins");
  if (existsSync(plugins)) cpSync(plugins, join(res, "plugins"), { recursive: true, verbatimSymlinks: true });
  const zip = /^path:\s*(\S+)\s*$/m.exec(readFileSync(join(feedDir!, "latest-mac.yml"), "utf8"))?.[1] ?? "";
  const zipSize = zip === "" ? 0 : lstatSync(join(feedDir!, zip)).size;
  const feed = await serveFeed(feedDir!);
  const appLog = join(home, "logs", "app.log");
  const logFrom = readLog(appLog).length;
  const appSays = () => readLog(appLog).slice(logFrom);
  let daemon: { proc: ChildProcess; log: string } | undefined;
  let appProc: { proc: ChildProcess; log: string } | undefined;
  let installed = false;
  try {
    // The engine first, so the app's idle check has an answer as soon as the update is in.
    daemon = await startDaemonProc({}, false, join(res, "daemon", "moss-core"));
    const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_UPDATE_FEED_URL: feed.url, MOSS_TEST_UPDATE_FEED_KEY: feedKey! };
    appProc = startChild("feed-app", app.exe, [...app.args, "--moss-headless", "--use-mock-keychain"], env);
    const p = appProc;
    const gone = () => (alive(p.proc) ? undefined : `the old twin exited (${p.proc.exitCode ?? p.proc.signalCode}) before ${zip} was installed: ${lastLines(p.log)}`);
    try {
      const v = await until("the old twin to read the feed's update file and its signature", 120_000, () => {
        const f = foundVerdict(feed.requests);
        if (f.ok) return f;
        const g = gone();
        if (g !== undefined) fail(g);
        return undefined;
      }, 500);
      record(nFind, "PASS", `${v.file} and its signature read from ${feed.url}; ${feed.requests.length} requests`);
    } catch (err) {
      record(nFind, "FAIL", `${why(err)}; the feed served: ${feed.requests.map((r) => `${r.path} ${r.status}`).join(", ") || "nothing"}; app.log: ${appSays().split("\n").filter((l) => /updater/.test(l)).slice(-4).join(" | ")}`);
      blockAfter(nDownload, "the feed wasn't read");
      return;
    }
    try {
      const v = await until(`the old twin to download ${zip} and check it`, 300_000, () => {
        const d = downloadVerdict(feed.requests, zip, zipSize, appSays());
        if (d.ok) return d;
        if (updateFailure(appSays()) !== undefined) fail(d.why);
        const g = gone();
        if (g !== undefined) fail(g);
        return undefined;
      }, 500);
      record(nDownload, "PASS", v.why);
    } catch (err) {
      record(nDownload, "FAIL", `${why(err)}; app.log: ${appSays().split("\n").filter((l) => /updater/.test(l)).slice(-4).join(" | ")}`);
      blockAfter(nInstall, "nothing was downloaded");
      return;
    }
    try {
      // At the engine's first idle moment the app stops the pair and installs as it quits; ShipIt replaces the bundle after.
      await until("the old twin to quit for the install", 240_000, () => (alive(p.proc) ? undefined : true), 500);
      await until("the bundle to be the new twin's", 180_000, () => (installVerdict(before, bundleCode(appBundle!), want).ok ? true : undefined), 1_000);
      installed = true;
      record(nInstall, "PASS", `the old twin quit for the install and the updater replaced it in place: ${installVerdict(before, bundleCode(appBundle!), want).why}; the rows below start it by its path. ${FEED_NOT_PROVEN}`);
    } catch (err) {
      record(nInstall, "FAIL", `${why(err)}: ${installVerdict(before, bundleCode(appBundle!), want).why}; app.log: ${appSays().split("\n").filter((l) => /updater/.test(l)).slice(-4).join(" | ")}`);
    }
  } catch (err) {
    blockAfter(nFind, `setup: ${why(err)}`);
  } finally {
    if (appProc !== undefined) await endChild(appProc.proc, 5_000);
    if (daemon !== undefined) {
      // The old engine leaves by itself at the install (pair.exiting{update}); ending it here is a no-op then.
      stoppingDaemon = true; await endChild(daemon.proc, 10_000); stoppingDaemon = false;
      // Its boot was the old twin's, which the upgrade rows don't judge (their bundled-tools row reads every boot listed).
      const i = bundledBoots.findIndex((b) => b.log === daemon!.log);
      if (i >= 0) { bundledBoots[i]!.watchDone = true; bundledBoots.splice(i, 1); }
    }
    await feed.close();
    rmSync(join(root, "feed-old"), { recursive: true, force: true });
    if (!installed) asNew("the feed rows didn't pass");
    // The engine copy and what was read of it were the old twin's: the upgrade rows copy the bundle's again.
    rmSync(join(root, "pkg"), { recursive: true, force: true });
    coreSays.clear();
  }
}

async function upgradeRun(app: { exe: string; args: string[] }): Promise<void> {
  const k = kept!;
  // The copy's upgrade: the old install's home, hashed before anything of this build runs (its last row compares).
  const oldBefore = copyUpgrade ? treeDigest(kept_!.oldHome!) : undefined;
  // The old run's harness token (a test-marked core's, test-only) would be read before the new core writes its own:
  // it goes. Everything else the old build left in run/ stays, as on a real upgrade.
  rmSync(join(home, "run", HARNESS_TOKEN_FILE), { force: true });
  // What an earlier build's home holds once a botless agent ran on it (14e: a Review on an OK card): its transcript in
  // `agents/`, as the writer makes it. The first 14f table's row 7 refused this home as the "old layout" on its next boot.
  if (!copyUpgrade && !existsSync(join(home, "migration", "c", "CURRENT_LAYOUT"))) {
    const t = new AgentTranscript(home, "acceptance-old-agent");
    t.writeRecord({ v: 1, sessionId: "acceptance-old-agent", backend: "fake", computer: "this", root: "/", startedAt: Date.now() });
    t.call({ acceptance: "an earlier build's botless agent" });
  }
  const blockFrom = (from: number, detail: string) => { for (let n = from; n <= TOTAL; n++) if (!rows.some((r) => r.n === n)) record(n, "BLOCKED", detail); };
  // 1: the app first (no daemon), then the daemon; the shell fills the window.
  const port = freePort();
  const env = { ...baseEnv(), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
  const appLog = join(home, "logs", "app.log");
  const logFrom = readLog(appLog).length;
  // Named "app": the cards' check reads the app's own output (logs/app.log).
  const appProc = startChild("app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
  let cdp: Cdp | undefined;
  let daemonUp = false;
  try {
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(appProc.proc)) fail(`the app exited (${appProc.proc.exitCode ?? appProc.proc.signalCode}): ${firstLine(appProc.log, /refusing|refused|failed|error/i) ?? lastLines(appProc.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    await until("the app to be waiting for a daemon", 60_000, () => (/pair: (unavailable|starting-daemon|reconnecting)/.test(readLog(appLog).slice(logFrom)) ? true : undefined), 300);
    await sleep(1_000);
    const at = Date.now();
    upgradeBootAt = at;
    const delay: Record<string, string> = target === "source" ? { MOSS_ACCEPTANCE_REGISTRY_DELAY_MS: "5000", MOSS_ACCEPTANCE_REGISTRY_ANSWER_DELAY_MS: "8000" } : {};
    // With its link when the old half paired it (the pairing row starts the peer again).
    const daemon = await startDaemonProc({ ...delay, ...upgradeSelfLink() });
    daemonUp = true;
    upgradeDaemon = daemon;
    daemon.proc.once("exit", () => { if (!stoppingDaemon && !restartingForCopy) { say("the daemon exited under the app: ending the app"); void endChild(appProc.proc, 2_000); } });
    await until(`the shell to fill the window within ${COLD_START_SECONDS} s of the daemon's start`, COLD_START_SECONDS * 1000, () => shellDoc(cdp!)).catch(async (e: unknown) => fail(`${why(e)} (frames: ${await dumpFrames(cdp!).catch(() => "?")}; app.log: ${readLog(appLog).slice(logFrom).split("\n").filter((l) => /pair:|layers:|registry/.test(l)).slice(-6).join(" | ").slice(0, 500)})`));
    const took = Date.now() - at;
    if (/Nothing fills this window/.test(readLog(appLog).slice(logFrom))) fail("the fallback note was drawn");
    // No Migration C on a current home. One line is not a migration: an earlier build that did read its own home as the
    // old layout left `agents` a link into sdk/, and this build puts the folder back ("is a real folder again").
    const migLines = copyUpgrade ? [] : readLog(daemon.log).split("\n").filter((l) => /^migration C:/.test(l));
    const migC = migLines.find((l) => !/ is a real folder again /.test(l))?.slice(0, 400);
    if (migC !== undefined) fail(`the old home (an earlier build's, with a botless agent's transcript) was read as Migration C's old layout: ${migC}`);
    const putBack = migLines.length > 0;
    if (putBack && lstatSync(join(home, "agents")).isSymbolicLink()) fail(`the daemon said it put the agents folder back, and ${join(home, "agents")} is still a link`);
    // Never read as the old layout again: this build's own mark, or Migration C's COMPLETE where the earlier build ran
    // it on its own home (that home has a manifest, so this build adds no mark of its own; COMPLETE answers the same).
    const mark = existsSync(join(home, "migration", "c", "CURRENT_LAYOUT")) ? "marked current" : existsSync(join(home, "migration", "c", "COMPLETE")) ? "the earlier build's Migration C left it COMPLETE" : undefined;
    if (oldLayoutMarkers(home).length > 0 || mark === undefined) fail(`the daemon didn't mark the ${copyUpgrade ? "fresh" : "old"} home current (${oldLayoutMarkers(home).join("; ") || "no marker"})`);
    record(1, "PASS", copyUpgrade
      ? `the app waited, the daemon started on a fresh home beside the old install's (${mark}), and the shell filled the window ${(took / 1000).toFixed(1)} s later`
      : `the app waited, the daemon started on the old home (no Migration C: ${mark}${putBack ? "; the agents folder an earlier build linked into sdk/ is a real folder again" : ""}), and the shell filled the window ${(took / 1000).toFixed(1)} s later`);
  } catch (err) {
    record(1, statusOf(err), why(err));
  }
  if (!daemonUp) { if (oldBefore !== undefined) oldHomeStep(oldBefore); blockFrom(2, "the daemon didn't start on the old home (step 1)"); trustStep(); return; }
  // The paired peer (the person's other computer, not updated yet) is on from here, as a person's would be: past its lease
  // record an engine runs its bots only with a live link to every computer it is paired with (bots/main-computer.ts), so
  // with the peer off a bot's turn here is refused (-32018) once the old half's record has run out (run 49667562428).
  if (!copyUpgrade) await upgradeStartPeer();

  // The copy's upgrade: the offer, the press, the restart into the copy, and its notice.
  let noticeLines: string[] = [];
  if (copyUpgrade) {
    const taken = await copyOffered(cdp);
    if (taken === undefined) { oldHomeStep(oldBefore!); trustStep(); blockFrom(3, "the copy wasn't taken (step 2)"); return; }
    noticeLines = taken.notice;
  }

  let c: MossClient;
  try {
    c = (await appDriver()).client;
  } catch (err) {
    blockFrom(2, `the run's ${target === "source" ? "app" : "cli"} hello was refused: ${why(err)}`);
    trustStep();
    return;
  }
  await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
  // The bot side opens after the socket answers (packages/core/src/daemon.ts, `partsReady`).
  type Bot = { id: string; mainSession: string; model?: string };
  let bots: Bot[] | undefined;
  let botsWhy = "";
  try {
    bots = await until("bot.list on the old home", 60_000, () => c.request<{ bots: Bot[] }>("bot.list", {}).then((r) => r.bots).catch((err: unknown) => {
      if (err instanceof RpcError && /not served yet|while it opens/.test(err.message)) return undefined;
      throw err;
    }), 1_000);
  } catch (err) {
    botsWhy = why(err);
  }

  // 2 (first half): the stored key is seen with no re-entry; the turn in 4 says whether the fake gets it.
  let signedIn = -1;
  let keyWhy = "";
  try {
    const listed = await c.request<{ models: { signedIn: boolean }[] }>("models.list", {});
    signedIn = listed.models.filter((m) => JSON.stringify(m).includes("anthropic") && m.signedIn).length;
  } catch (err) {
    keyWhy = why(err);
  }
  // The copy's upgrade: the key did not come over (it stays in the old install's Keychain service), the notice named
  // it, and it works once entered again.
  let afterKey: number | undefined;
  if (copyUpgrade) {
    try {
      if (keyWhy !== "") fail(`models.list: ${keyWhy}`);
      if (signedIn !== 0) fail(`models.list shows ${signedIn} Anthropic model(s) signed in on the copied home before the key was entered again: a key came over from the old install`);
      const named = noticeLines.find((l) => /Anthropic/.test(l));
      if (named === undefined) fail(`the notice after the copy doesn't name Anthropic (it says: ${noticeLines.join(" | ").slice(0, 300) || "nothing"})`);
      const plugin = "moss/model-anthropic";
      const auth = await c.request<{ auth: { index: number; method: string; state: string }[] }>("plugin.auth.list", { id: plugin });
      const entry = auth.auth.find((a) => a.method === "api-key");
      if (entry === undefined) fail(`plugin.auth.list ${plugin} has no api-key entry`);
      const signed = await c.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry!.index, key: dummyKey });
      if (signed.state !== "signed-in") fail(`plugin.auth.signIn left ${plugin} ${signed.state}`);
      afterKey = readLog(appLog).length;
      const after = await c.request<{ models: { signedIn: boolean }[] }>("models.list", {});
      signedIn = after.models.filter((m) => JSON.stringify(m).includes("anthropic") && m.signedIn).length;
      if (signedIn === 0) fail("plugin.auth.signIn said signed-in, but models.list shows no Anthropic model signed in");
      record(stepNo("the old run's model key does not come over"), "PASS", `not signed in on the copied home; the notice said "${named!.slice(0, 160)}"; entered again: ${signedIn} Anthropic models signed in`);
    } catch (err) {
      record(stepNo("the old run's model key does not come over"), statusOf(err), why(err));
    }
  }
  // Lane SG: the copied home works once its key is in again, so it is set up: the engine's setup.state is ready, and the
  // app never opened the setup guide over it after the key (an old app's "done" note becomes the engine's skip).
  if (copyUpgrade) {
    const name = "the upgraded home is set up once its key is in again";
    try {
      const st = await until("setup.state ready on the upgraded home", 30_000, async () => {
        const x = await c.request<{ ready: boolean; missing: string[]; providers: string[]; default?: { model: string; source: string }; dismissed: boolean }>("setup.state", {});
        return x.ready ? x : undefined;
      }, 500);
      if (!st.providers.includes("anthropic")) fail(`setup.state's providers don't include the key's: ${JSON.stringify(st.providers)}`);
      if (st.default === undefined || !st.default.model.startsWith("anthropic/")) fail(`the default model isn't the key's provider's: ${JSON.stringify(st.default)}`);
      if (afterKey === undefined) fail("the key wasn't entered again (the row before)");
      await sleep(2_000);
      const guide = (from: number) => readLog(appLog).slice(from).split("\n").filter((l) => /the setup guide opens/.test(l)).length;
      if (guide(afterKey!) > 0) fail("the app opened the setup guide on the upgraded home after its key was in");
      const before = guide(logFrom);
      record(stepNo(name), "PASS", `setup.state: ready, default ${st.default!.model} (${st.default!.source}), providers ${st.providers.join(", ")}${st.dismissed ? ", the old app's done note carried over as the engine's skip" : ""}; the app opened the guide ${before === 0 ? "never" : "only before the key was in again (not set up then)"}`);
    } catch (err) {
      record(stepNo(name), statusOf(err), why(err));
    }
  }

  // 3: the old conversation, a bot's (the old build's Alpha): since the bots are engine records (lane MC1) it lives in
  // MOSS, the bots app, and MOSS Code's window shows code sessions only. Its record (the move made it from the old plugin
  // bot, on the same main session), its old turns over the engine's own page (bot.conversation), and MOSS, started on the
  // upgraded home beside MOSS Code, drawing them; and the old run's code sessions, if it left any, listed for MOSS Code.
  let session: string | undefined;
  const mossKept: { port?: number; log?: string } = {};
  try {
    if (bots === undefined) fail(`bot.list: ${botsWhy}`);
    if (k.session === undefined) block("the old run left no conversation (its step 3 didn't run)");
    // An old build that already was the two apps (a MOSS one) ran its first conversation as a CODE session, beside the
    // default bot's one conversation: then the old conversation is the code session (listed for MOSS Code, with its old
    // reply in its history), and the bot's conversation looked at below is the default bot's, which the old run talked in too.
    const oldCode = bots!.some((b) => b.mainSession === k.session) ? undefined : k.session;
    if (oldCode !== undefined) {
      const listedOld = (await c.request<{ sessions: { id: string }[] }>("session.list", {})).sessions;
      if (!listedOld.some((x) => x.id === oldCode)) fail(`neither bot.list nor session.list lists the old conversation ${oldCode} (bots: ${bots!.map((b) => `${b.id}: ${b.mainSession}`).join(", ") || "none"}; sessions: ${listedOld.map((x) => x.id).join(", ") || "none"})`);
      let held = false;
      let at: number | undefined;
      for (let i = 0; i < 20 && !held; i++) {
        const page = await c.request<{ events: { seq?: number }[]; hasMore: boolean }>("session.history", { id: oldCode, limit: 500, ...(at !== undefined ? { before: at } : {}) });
        held = JSON.stringify(page.events).includes("ACCEPTANCE-REPLY-OK");
        const first = page.events.find((e) => typeof e.seq === "number")?.seq;
        if (held || !page.hasMore || first === undefined) break;
        at = first;
      }
      if (!held) fail(`the old code session ${oldCode} is listed but its history holds no reply of the old run`);
    }
    session = k.session;
    type Rec = { id: string; name: string | { en: string }; mainSession: string; madeBy: { kind: string } };
    const recs = (await c.request<{ bots: Rec[] }>("bot.records", {})).bots;
    const rec = oldCode === undefined ? recs.find((r) => r.mainSession === k.session) : recs.find((r) => r.id === "alpha");
    if (rec === undefined) fail(oldCode === undefined ? `bot.records has no record on the old conversation ${k.session} (records: ${recs.map((r) => `${r.id}: ${r.mainSession} (${r.madeBy.kind})`).join(", ") || "none"})` : `bot.records has no default bot (records: ${recs.map((r) => `${r.id}: ${r.mainSession} (${r.madeBy.kind})`).join(", ") || "none"})`);
    const botsOwn = oldCode === undefined ? k.session : rec!.mainSession;
    if (!bots!.some((b) => b.mainSession === botsOwn)) fail(`bot.list doesn't list ${rec!.id}'s conversation ${botsOwn} (it lists ${bots!.map((b) => `${b.id}: ${b.mainSession}`).join(", ") || "no bot"})`);
    // The engine's own page of her one conversation, newest last: back through the pages until the old reply.
    let found = false;
    let pages = 0;
    let before: number | undefined;
    for (; pages < 20 && !found; pages++) {
      const page = await c.request<{ session: string; events: { seq?: number }[]; hasMore: boolean }>("bot.conversation", { id: rec!.id, limit: 200, ...(before !== undefined ? { before } : {}) });
      if (page.session !== botsOwn) fail(`bot.conversation of ${rec!.id} is session ${page.session}, not ${oldCode === undefined ? "the old conversation" : "her record's main session"} ${botsOwn}`);
      found = JSON.stringify(page.events).includes("ACCEPTANCE-REPLY-OK");
      const first = page.events.find((e) => typeof e.seq === "number")?.seq;
      if (found || !page.hasMore || first === undefined) break;
      before = first;
    }
    if (!found) fail(`bot.conversation of ${rec!.id} (${pages + 1} page(s)) holds no reply of the old run; ${oldTurnsWhere(rec!.id, botsOwn!)}`);
    const name = typeof rec!.name === "string" ? rec!.name : rec!.name.en;
    // The old run's code sessions: what MOSS Code's window lists (session.list); the old build kept none in its index.
    const listed = (await c.request<{ sessions: { id: string; kind?: string }[] }>("session.list", {}).catch(() => ({ sessions: [] }))).sessions;
    const code = listed.filter((x) => x.kind === "agent" || x.kind === "coding");
    if (target !== "source" && mossBundle === undefined) block(`${rec!.id}'s record and her old turns are on the engine (bot.records, bot.conversation); a packaged run takes the build's MOSS with --moss-app <MOSS.app> to draw them`);
    const drawn = await mossShowsOldConversation(mossCtx(), { bot: rec!.id, name, text: "ACCEPTANCE-REPLY-OK", keep: mossKept });
    if (oldCode !== undefined && !code.some((x) => x.id === oldCode)) fail(`session.list lists the old conversation ${oldCode}, but not as a code session (for MOSS Code)`);
    record(stepNo("the old conversation is listed"), "PASS", `${oldCode === undefined ? `bot.records: ${rec!.id} (made by ${rec!.madeBy.kind}) on the old conversation ${session}` : `the old conversation ${oldCode} is a code session, listed for MOSS Code with the old run's reply in its history; bot.records: ${rec!.id} (made by ${rec!.madeBy.kind}) on ${botsOwn}`}; bot.conversation holds the old run's reply; ${drawn}; the old run's code sessions listed for MOSS Code: ${code.length === 0 ? "none (the old build kept none)" : code.map((x) => x.id).join(", ")}`);
  } catch (err) {
    record(stepNo("the old conversation is listed"), statusOf(err), why(err));
    // A conversation not listed: the new turns go to the bot's current one, if there is one.
    if (session === undefined && bots !== undefined && bots.length > 0) session = bots[0]!.mainSession;
  }

  // The copy's upgrade: every bot the old home recorded (its conversation under transcripts/), after the move: named once
  // in its journal, listed or archived with that conversation, an archived one brought back with its old turns (and put
  // back), and the archived ones under MOSS's Archived bots, in the MOSS the row before left up (lane BT).
  if (copyUpgrade) {
    const n = stepNo("every bot the old home recorded");
    try {
      const checked = await botMoveUpgradeCheck({ rpc: c, oldHome: kept_!.oldHome!, okPlugin: async (id) => { await okOldPluginAgain(c, id); } });
      const archived = (await c.request<{ bots: { id: string }[] }>("bot.archived", {})).bots;
      if (archived.length > 0 && (mossKept.port === undefined || mossKept.log === undefined)) block(`${checked}; MOSS didn't start in the row before, so its Archived bots weren't looked at`);
      const shown = archived.length === 0 ? "no bot is archived, so MOSS's Archived bots weren't looked at" : await mossListsArchived(mossCtx(), { port: mossKept.port!, log: mossKept.log! }, archived);
      record(n, "PASS", `${checked}; ${shown}`);
    } catch (err) {
      record(n, statusOf(err), why(err));
    }
  }

  // 4: a new turn, its own reply (a tag only this turn can have caused).
  let turnsWork = false;
  const tag = `ACCEPTANCE-TAG-${randomBytes(4).toString("hex").toUpperCase()}`;
  const seen4 = fake!.requests.length;
  try {
    if (session === undefined) fail(`no conversation to talk in (bot.list: ${botsWhy || "no bot"})`);
    const { events, cards: carded } = await turn(c, session!, `${tag} say hello after the upgrade`);
    const mine = fake!.requests.slice(seen4).filter((r) => r.path.endsWith("/messages"));
    turnsWork = JSON.stringify(events).includes(`ACCEPTANCE-REPLY-OK ${tag}`);
    const torn = mine.filter((r) => r.answered === "torn");
    if (!turnsWork && mine.some((r) => r.answered === "slow")) fail(`the fake held this turn as a slow one (its user text carried an ACCEPTANCE-SLOW directive after the tag): stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
    if (!turnsWork && torn.length > 0) fail(`the turn's request reached the fake but its body never arrived whole (${torn.map((r) => r.torn).join("; ")}); the turn ended: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
    if (!turnsWork) fail(mine.length === 0 ? `the turn never reached the fake provider: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}` : `the fake answered (${mine.length} request(s)), but this turn's reply isn't in the session (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
    record(stepNo("a new turn runs on the upgraded home"), "PASS", `this turn's own reply came from the fake (${mine.length} request(s))${carded.length ? `; ${carded.join("; ")}` : ""}`);
  } catch (err) {
    record(stepNo("a new turn runs on the upgraded home"), statusOf(err), why(err));
  }

  // 2: the key, with no re-entry: models.list sees it, and the fake got it on step 4's turn.
  if (!copyUpgrade) try {
    if (keyWhy !== "") fail(`models.list: ${keyWhy}`);
    if (signedIn === 0) fail("models.list shows no Anthropic model signed in: the key the old run stored isn't seen");
    const mine = fake!.requests.slice(seen4).filter((r) => r.path.endsWith("/messages"));
    if (mine.length === 0) block("step 4's turn never reached the fake provider, so the key wasn't sent");
    if (!mine.some((r) => r.keyMatched)) fail(`the fake got step 4's turn without the old run's key (a key present: ${mine.some((r) => r.keyPresent)})`);
    record(2, "PASS", `models.list: ${signedIn} Anthropic models signed in with no plugin.auth.signIn; the fake got the old run's key`);
  } catch (err) {
    record(2, statusOf(err), why(err));
  }

  // 5: the old plugin, still installed and approved: its tool answers and no new OK card is asked. On the copy's
  // upgrade its files were updated for MOSS, so it asks for its OK once (the normal card), and is approved here.
  let echoTurn: { events: Ev[]; cards: string[] } | undefined;
  let echoWhy: string | undefined;
  let okAgainSaid = "";
  try {
    if (k.pluginId === undefined) block("the old run left no approved plugin (its step 4 didn't pass)");
    if (copyUpgrade) okAgainSaid = await okOldPluginAgain(c, k.pluginId!);
    const got = await c.request<{ plugin?: { state?: string } }>("plugin.get", { id: k.pluginId });
    const state = got.plugin?.state;
    if (state !== "enabled" && state !== "running") fail(`plugin.get ${k.pluginId}: ${state ?? "not installed"}`);
    // On the copy's upgrade its one new OK was asked and answered above: only a card still waiting counts.
    const waiting = [...(await cards(c).catch(() => [])), ...(copyUpgrade ? [] : raised)].filter((card) => card.pluginId === k.pluginId);
    if (waiting.length > 0) fail(`the old plugin asks again: ${waiting.map((card) => `a ${card.kind} card`).join(", ")}`);
    if (session === undefined || !turnsWork) block("no turn runs on the upgraded home (step 4)");
    const seen = fake!.requests.length;
    const { events, cards: carded } = await turn(c, session!, "ACCEPTANCE-ECHO: call the echo tool", 150_000);
    echoTurn = { events, cards: carded };
    const okAgain = carded.filter((x) => /plugin-ok/.test(x));
    if (okAgain.length > 0) fail(`the old plugin's OK card came again (${okAgain.join("; ")})`);
    const mine = fake!.requests.slice(seen);
    const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
    const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
    if (called === undefined) fail(`the bot was offered no Echo tool (plugin tools: ${(mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((t) => t.startsWith("mcp__")).join(", ") || "none"})`);
    if (result === undefined) fail(`the bot called ${called} but no tool result came back (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
    if (result!.isError || !result!.text.includes("acceptance-echo-pong")) fail(`${called} answered with an error: ${result!.text.slice(0, 200)}`);
    record(stepNo("the old run's plugin is still installed"), "PASS", `${okAgainSaid}${k.pluginId} is ${state}; the bot called ${called} and got "${result!.text.slice(0, 60)}"${carded.length ? ` (${carded.join("; ")})` : " (no card)"}`);
  } catch (err) {
    echoWhy = why(err);
    record(stepNo("the old run's plugin is still installed"), statusOf(err), why(err));
  }

  // 6: the fence still asks.
  try {
    if (session === undefined || !turnsWork) block("no turn runs on the upgraded home (step 4)");
    const seen = fake!.requests.length;
    // Pressed in the window, the real way, when the old run's app kept its answer key (this app registers the same
    // one); an older build kept it in memory only, so its card goes over RPC, and the detail says so.
    const pressHere = pressing && k.answerKeyKept === true && cdp !== undefined;
    if (pressHere) {
      const notRegistered = firstLine(join(logs, "app.log"), /answer key: not registered/);
      if (notRegistered !== undefined) fail(`the upgraded app didn't register the old run's answer key: ${notRegistered.trim()}`);
    }
    const { events, cards: carded } = await turn(c, session!, "ACCEPTANCE-WRITE: write the file", 150_000, pressHere ? { press: { cdp: cdp!, log: join(logs, "app.log") } } : {});
    const answered = carded.length ? `${carded.join("; ")}${pressHere ? "" : ` (over RPC: ${!pressing ? "--no-press" : k.answerKeyKept !== true ? "the old build kept its answer key in memory only" : "no window"})`}` : undefined;
    const mine = fake!.requests.slice(seen);
    const called = mine.find((r) => r.toolUse !== undefined)?.toolUse;
    const result = mine.find((r) => r.toolResult !== undefined)?.toolResult;
    const landed = existsSync(writePath) && readFileSync(writePath, "utf8") === writeContent;
    if (called === undefined) fail(`the bot was offered no Write tool (stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""})`);
    if (answered === undefined && landed) fail("the write landed outside the bot's folders with no approval card (the fence didn't ask)");
    if (answered === undefined) fail(`no approval card was raised; the write's result: ${(result?.text ?? "none").slice(0, 200)}`);
    if (!landed) fail(`${answered} — but the file didn't land; the write's result: ${(result?.text ?? "none").slice(0, 200)}`);
    record(stepNo("a fenced write still raises"), "PASS", `${called} raised ${answered}; the file landed`);
  } catch (err) {
    record(stepNo("a fenced write still raises"), statusOf(err), why(err));
  }

  // 7: the bundled web tools and the old plugin's server, on this boot.
  await bundledMcpStep(stepNo("the bundled web tools and the old plugin's server"));

  // 8: the setting.
  try {
    if (k.needsYou === undefined) {
      if (k.needsYouMissing !== undefined) block(`the old run left no notifications.needsYou: ${k.needsYouMissing}`);
      fail("the old run's record has no notifications.needsYou, though its Settings step didn't fail: the harness missed it [scripts/acceptance/run.ts keepFacts, ui-steps.ts onSetting]");
    }
    const stored = await c.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: "moss/notifications" });
    const v = stored.settings.find((x) => x.key === "needsYou")?.value;
    if (v !== k.needsYou) fail(`notifications.needsYou is ${String(v)}; the old run left it ${String(k.needsYou)}`);
    record(stepNo("a setting the old run changed"), "PASS", `notifications.needsYou is still ${String(v)}, as the old run left it`);
  } catch (err) {
    record(stepNo("a setting the old run changed"), statusOf(err), why(err));
  }

  // 9: the "Always allow" the old build gave the Echo call's card, against step 5's same call on this build. A card
  // again is what a user sees when a rule no longer matches (lane C made rule keys per bot): acceptable, and said. An
  // error isn't.
  try {
    if (k.always === undefined) block(k.alwaysMissing !== undefined ? `the old run saved no Always rule: ${k.alwaysMissing}` : "the old run saved no Always rule (its plugin tool step didn't run)");
    if (echoTurn === undefined) block(`step 5's call didn't run on this build${echoWhy !== undefined ? ` (${echoWhy.slice(0, 200)})` : ""}`);
    const errors = errorsOf(echoTurn!.events);
    if (errors.length > 0) fail(`the same call (${k.always!.tool}) erred on this build: ${errors[0]}`);
    const toolCards = echoTurn!.cards.filter((x) => !/plugin-ok/.test(x));
    const n = stepNo("an \"Always allow\" the old build saved");
    if (toolCards.length === 0) record(n, "PASS", `the Always rule saved on the old build answered ${k.always!.tool}: no card`);
    else record(n, "PASS", `the old Always rule no longer matches ${k.always!.tool} on this build: the user sees a card again (${toolCards.join("; ")}), which is acceptable; no error`);
  } catch (err) {
    record(stepNo("an \"Always allow\" the old build saved"), statusOf(err), why(err));
  }

  // 10: MOSS's own plugin this build can't run yet, which the old build ran: listed off as not available, its switch
  // as the old run left it (on), never forgotten, and no card raised for it.
  try {
    const id = "moss/companion-web";
    const got = await c.request<{ plugin?: { state?: string; reason?: string; enabled?: boolean } }>("plugin.get", { id });
    if (got.plugin === undefined) fail(`plugin.get ${id}: not listed`);
    if (got.plugin!.state !== "off" || got.plugin!.reason !== NOT_AVAILABLE_YET) fail(`${id} is ${got.plugin!.state}${got.plugin!.reason ? ` (${got.plugin!.reason})` : ""}, not off as not available`);
    if (got.plugin!.enabled !== true) fail(`${id}'s switch is off: the old run left it on`);
    const asked = [...(await cards(c).catch(() => [])), ...raised].filter((card) => card.pluginId === id);
    if (asked.length > 0) fail(`a card was raised for ${id}: ${asked.map((card) => card.kind).join(", ")}`);
    record(stepNo("a bundled plugin this build parks"), "PASS", `${id} is off (${NOT_AVAILABLE_YET}), its switch still on, no card`);
  } catch (err) {
    record(stepNo("a bundled plugin this build parks"), statusOf(err), why(err));
  }

  // A bot's memory, a pairing and a routine the old half left (upgrade-kept-step.ts); not the copy's upgrade.
  if (!copyUpgrade) await upgradeKeptRows(c);

  c.close();
  cdp?.close();
  trustStep();
  if (oldBefore !== undefined) oldHomeStep(oldBefore);
}

/** The copy's upgrade's last row: the old install's home, hashed again after both of this build's daemons ran (the
 *  second on the copy), is byte for byte what it was before this build started. */
function oldHomeStep(before: { hash: string; files: number }): void {
  const n = stepNo("the old install's home is byte for byte");
  try {
    const after = treeDigest(kept_!.oldHome!);
    if (after.hash !== before.hash) fail(`the old install's home changed during the run (${before.files} files before, ${after.files} after)`);
    record(n, "PASS", `${before.files} files, the same hash before and after (${before.hash.slice(0, 12)}…)`);
  } catch (err) {
    record(n, statusOf(err), why(err));
  }
}

/** The run's daemon in the upgrade run, and whether the run is restarting it for the copy (its exit 76 isn't a crash). */
let upgradeDaemon: { proc: ChildProcess; log: string } | undefined;
let restartingForCopy = false;
/** The daemon's exit for "start me again now" (packages/core/src/platform/login/supervise.ts). */
const RESTART_EXIT = 76;

/** Step 2 of the copy's upgrade: the core's own card offers the copy (pressed in the window when it can be, else over
 *  the app's methods), the daemon stages it and exits to restart, the run starts it again (as the supervisor and the app
 *  do), the copy is swapped in, and the notice after it is answered. The fakes' endpoints are moved into the staged
 *  settings first (as every upgrade's are). Its notice's lines come back for step 3, or undefined when it failed. */
async function copyOffered(cdp: Cdp | undefined): Promise<{ notice: string[] } | undefined> {
  const n = stepNo("the copy from the old install's home is offered");
  try {
    const d = await appDriver();
    const c = d.client;
    // The broker comes up with the core's parts, a moment after the daemon listens: until then `card.list` says to try
    // again (MOSS_ERR "not running yet"), which is not yet, not a failure.
    const notYet = (err: unknown): Card[] => {
      if (err instanceof RpcError && /try again/.test(err.message)) return [];
      throw err;
    };
    const homeCard = async (title: RegExp) => until(`the core's own card (${title.source})`, 60_000, async () => (await cards(c).catch(notYet)).find((x) => x.kind === "change" && (x as { change?: string }).change === "home-copy" && title.test(JSON.stringify(x.fields))), 500);
    const offer = await homeCard(/Bring your data over from/);
    if (offer.pluginId !== undefined) fail(`the offer names a plugin (${offer.pluginId}): it is the core's own card`);
    if (!JSON.stringify(offer.fields).includes("left exactly as it is")) fail(`the offer doesn't say the old install is left as it is: ${JSON.stringify(offer.fields).slice(0, 300)}`);
    restartingForCopy = true;
    // The boot the press ends (the fresh home's), for the bundled servers' row: its listing is cut by the restart.
    const firstBoot = bundledBoots[bundledBoots.length - 1];
    const exited = new Promise<number | null>((r) => upgradeDaemon!.proc.once("exit", (code) => {
      if (firstBoot !== undefined && code === RESTART_EXIT) firstBoot.endedForCopy = Date.now();
      r(code);
    }));
    await approve(c, offer);
    c.close();
    const code = await Promise.race([exited, sleep(180_000).then(() => "timeout" as const)]);
    if (code === "timeout") fail("the daemon didn't restart within 3 minutes of the press (the copy, or its exit)");
    if (code !== RESTART_EXIT) fail(`the daemon exited ${code} after the press, not ${RESTART_EXIT} (start me again): ${lastLines(upgradeDaemon!.log)}`);
    const staged = join(home, "migration", "old-home", "staging");
    if (!existsSync(join(home, "migration", "old-home", "staging.complete.json"))) fail("the daemon exited, but no whole copy is staged");
    // The fakes' endpoints, in the staged settings (the old run's point at its own fakes, gone with it).
    const stagedSettings = join(staged, "settings.json");
    writeFileSync(stagedSettings, settingsWithFake(existsSync(stagedSettings) ? readFileSync(stagedSettings, "utf8") : undefined, fake!.url, {
      ...(gemini === undefined ? {} : { google: gemini.url }),
      ...Object.fromEntries(OPENAI_WIRE_PROVIDERS.filter((p) => openAiWires.has(p.provider)).map((p) => [p.provider, `${openAiWires.get(p.provider)!.fake.url}${p.basePath}`])),
    }), { mode: 0o600 });
    const again = await startDaemonProc();
    upgradeDaemon = again;
    restartingForCopy = false;
    const swapped = readLog(again.log).split("\n").find((l) => l.startsWith("old home: the copy from"));
    if (swapped === undefined) fail(`the restarted daemon didn't say the copy is in place: ${lastLines(again.log)}`);
    const c2 = (await appDriver()).client;
    await c2.request("events.subscribe", { areas: ["approvals"] }).catch(() => undefined);
    const notice = await until("the core's own card (the notice after the copy)", 60_000, async () => (await cards(c2).catch(notYet)).find((x) => x.kind === "change" && (x as { change?: string }).change === "home-copy"), 500);
    const detail = (notice.fields as { detail?: { items?: string[] } }).detail?.items ?? [];
    await approve(c2, notice);
    c2.close();
    record(n, "PASS", `the offer was the core's own card (no plugin); the press staged the copy, the daemon exited ${RESTART_EXIT} and its next start swapped it in ("${swapped!.slice(0, 120)}…"); the notice was answered${cdp === undefined ? "" : " (over the app's methods)"}`);
    return { notice: detail };
  } catch (err) {
    restartingForCopy = false;
    record(n, statusOf(err), why(err));
    return undefined;
  }
}

/** The copy's upgrade's old plugin: its files were updated for MOSS, so it asks for its OK again on the normal card
 *  (raised when the registry finds it, or when its switch is set), which the run approves once. What it saw, for the row. */
async function okOldPluginAgain(c: MossClient, id: string): Promise<string> {
  let card = (await cards(c)).find((x) => x.kind === "plugin-ok" && x.pluginId === id);
  if (card === undefined) {
    const got = await c.request<{ plugin?: { state?: string } }>("plugin.get", { id });
    const state = got.plugin?.state;
    if (got.plugin === undefined) fail(`plugin.get ${id}: not installed on the copied home`);
    if (state === "running" || state === "enabled") fail(`${id} runs on the copied home with no new OK, though its files changed`);
    const switched = await c.request<{ applied?: boolean; card?: string }>("plugin.setEnabled", { id, enabled: true });
    card = await until(`${id}'s OK card`, 60_000, async () => (await cards(c)).find((x) => x.kind === "plugin-ok" && x.pluginId === id && (switched.card === undefined || x.id === switched.card)), 500);
  }
  await approve(c, card!);
  await until(`${id} running after its new OK`, 90_000, async () => {
    const s = (await c.request<{ plugin?: { state?: string } }>("plugin.get", { id })).plugin?.state;
    return s === "running" || s === "enabled" ? true : undefined;
  }, 1_000);
  return `its OK card came once (its files were updated for MOSS) and was approved; `;
}

/** The upgrade's last step: no daemon of the run distrusts state the old build signed (the plugin registry's MAC, the
 *  device registry's key); each such line is a FAIL with its text. */
function trustStep(): void {
  const lines = bundledBoots.flatMap((b) => readLog(b.log).match(new RegExp(DISTRUST.source, "g")) ?? []);
  const n = stepNo("the daemon trusts the state the old build signed");
  if (bundledBoots.length === 0) record(n, "BLOCKED", "no daemon started");
  else if (lines.length > 0) record(n, "FAIL", [...new Set(lines.map((l) => l.trim().slice(0, 250)))].join(" | "));
  else record(n, "PASS", "no daemon line says the registry or the device key isn't trusted");
}

// ── the upgrade pair's kept state: a bot's memory, a pairing, a routine (upgrade-kept-step.ts) ──────────────────────
/** A free UDP port on loopback (the link sidecar's QUIC): kept, so an engine's next start comes back where its peer knows it. */
const udpPort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createSocket("udp4");
  s.once("error", reject);
  s.bind(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
});
/** The link sidecar the pair's engines run on (the built native/link, MOSS_ACCEPTANCE_LINK_BIN, as the computers unit's),
 *  or why there is none. */
function upgradeLinkBin(): { bin: string } | { why: string } {
  if (target !== "source") return { why: "the packaged pair starts no second engine (its peer would be the old app's own core and link, which this harness doesn't lay out yet); the source pair runs this row" };
  const bin = process.env.MOSS_ACCEPTANCE_LINK_BIN ?? "";
  if (bin === "" || !existsSync(bin)) return { why: `no built link sidecar (MOSS_ACCEPTANCE_LINK_BIN ${bin === "" ? "unset" : `${bin} isn't there`}): build native/link and name it` };
  return { bin };
}
/** This engine's link on the pair's loopback port, under its own computer name (daemon.ts's seam). */
const selfLinkEnv = (bin: string, port: string): Record<string, string> => ({ MOSS_ACCEPTANCE_LINK_BIN: bin, MOSS_ACCEPTANCE_COMPUTER_NAME: SELF_NAME, MOSS_ACCEPTANCE_LINK_PORT: port });
/** The upgrade's own engine with its link when the old half paired it (step 1 starts it so), else nothing extra. */
function upgradeSelfLink(): Record<string, string> {
  if (!upgrade || copyUpgrade || kept?.peer === undefined) return {};
  const link = upgradeLinkBin();
  return "bin" in link ? selfLinkEnv(link.bin, kept.peer.alphaPort) : {};
}
let peerStarts = 0;
/** The peer engine on its own home and keychain service: `daemon` is the acceptance daemon script of the build it runs. */
async function startPeer(p: { user: string; home: string; daemon: string; cwd: string; port: string }, bin: string): Promise<{ proc: ChildProcess; log: string }> {
  peerStarts++;
  mkdirSync(p.user, { recursive: true, mode: 0o700 });
  const env: Record<string, string> = { ...baseEnv(), ...USAGE_INERT_ENV, HOME: p.user, MOSS_HOME: p.home, MOSS_KEYCHAIN_SERVICE: `${service}.peer`, MOSS_ACCEPTANCE_LINK_BIN: bin, MOSS_ACCEPTANCE_COMPUTER_NAME: PEER_NAME, MOSS_ACCEPTANCE_LINK_PORT: p.port, MOSS_ACCEPTANCE_USER_HOME: p.user, MOSS_ACCEPTANCE_RUN_PID: String(process.pid) };
  const b = startChild(`daemon-peer-${peerStarts}`, process.execPath, [p.daemon], env, p.cwd);
  await until("the peer's socket, app token and harness token", 120_000, async () => {
    if (!alive(b.proc)) fail(`the peer's engine exited: ${lastLines(b.log)}`);
    if (!existsSync(join(p.home, "run", "app.token")) || !existsSync(join(p.home, "run", HARNESS_TOKEN_FILE))) return undefined;
    try { (await MossClient.connect(coreEndpoint(p.home), 1_000, false)).close(); return true; } catch { return undefined; }
  }, 500);
  return b;
}
/** An engine's own line that its computer node is up: a pairing begun before it is cancelled with no card. */
async function nodeUp(who: string, e: { proc: ChildProcess; log: string }): Promise<void> {
  await until(`${who}'s engine reporting its environment node up`, 120_000, () => {
    if (!alive(e.proc)) fail(`${who}'s engine exited before its environment node came up: ${lastLines(e.log)}`);
    return enginePartsReady(readLog(e.log)) ? true : undefined;
  }, 500);
}
/** An app-role connection to an engine on another home (the source daemon lets this run say hello as the app). */
async function appOn(h: string): Promise<MossClient> {
  return (await hello(coreEndpoint(h), "app", readFileSync(join(h, "run", "app.token"), "utf8").trim(), "moss-acceptance", MOSS_PROTOCOL_VERSION)).client;
}
/** The computer names an engine lists (device.list), sorted. */
/** The main computer as an engine sees it (main.get), by name. */
const mainOn = async (cl: MossClient): Promise<string> => {
  const main = (await cl.request<{ lease?: { main?: string } }>("main.get", {}).catch(() => undefined))?.lease?.main;
  const devices = (await cl.request<{ devices: { id: string; name: string }[] }>("device.list", {}).catch(() => ({ devices: [] }))).devices;
  return main === undefined ? "" : devices.find((d) => d.id === main)?.name ?? main;
};
const devicesOn = async (cl: MossClient): Promise<string> => (await cl.request<{ devices: { name: string }[] }>("device.list", {})).devices.map((d) => d.name).sort().join(",");
/** One tool call of a bot (the fake model asks for exactly it); its result. */
async function botCall(c: MossClient, session: string, tool: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean } | undefined> {
  const seen = fake!.requests.length;
  await turn(c, session, callText(tool, input), 150_000);
  return fake!.requests.slice(seen).map((r) => r.toolResult).find((r) => r !== undefined);
}
/** A bot's memory folder on disk (packages/core/src/bots/paths.ts: `<home>/bots/<bot>/memory`, `/` written `--`). */
const memoryDirOf = (bot: string): string => join(home, "bots", bot.replace(/\//g, "--"), "memory");

/** The tools an engine's OpenSky server listed, read from that engine's own log: waits for the listing. */
async function openSkyTools(e: { proc: ChildProcess; log: string }): Promise<string[]> {
  if (process.platform !== "darwin") block("not run: OpenSky's own server for a person's apps is the Mac's");
  return until("OpenSky's server listing its tools", 60_000, () => {
    if (!alive(e.proc)) fail(`the engine exited before OpenSky's server listed: ${lastLines(e.log)}`);
    return openSkyListed(readLog(e.log));
  }, 500).catch((err: unknown) => fail(`${why(err)}; the engine's log says: ${readLog(e.log).split("\n").filter((l) => l.includes("moss/opensky")).slice(-2).join(" | ").slice(0, 400) || "nothing of it"}`));
}

/** The old half's rows (KEEP_STEPS): in a --keep-state run, the default bot writes a note into its memory, the engine pairs
 *  with a second engine (the old build's own, on a home under the state dir) and the bot reads a file of the other's through
 *  the link, and MOSS's Routine tool makes a routine on a schedule; what each left goes into state.json. Any other run
 *  records them "not run". An old build that lacks what a row needs records it BLOCKED "not run: …", never a FAIL. */
async function keepForUpgrade(botSession: string | undefined, turnsWork: boolean): Promise<void> {
  const here: readonly string[] = KEEP_STEPS.filter((s) => STEPS.includes(s) && runs(unitOf(s)));
  if (here.length === 0) return;
  const put = (name: string, status: Status, detail: string) => { if (here.includes(name)) record(stepNumber(FULL_STEPS, name), status, detail); };
  if (keepState === undefined) { for (const s of here) put(s, "PASS", KEEP_ONLY_NOTE); return; }
  if (botSession === undefined || !turnsWork) {
    const said = "no bot turn reaches the fake provider (step 3)";
    for (const s of here) put(s, "BLOCKED", said);
    keptFacts.memoryMissing = keptFacts.routineMissing = keptFacts.peerMissing = keptFacts.chatMissing = keptFacts.openskyMissing = `the old half: ${said}`;
    return;
  }
  // No app runs after the idle row: cards are answered over RPC as the app's sealed frame answers them (`approve`).
  const wasAppless = appless;
  appless = true;
  let c: MossClient | undefined;
  const connect = async (): Promise<MossClient> => {
    c?.close();
    c = (await appDriver()).client;
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    await c.request("session.attach", { id: botSession }).catch(() => undefined);
    return c;
  };
  const opened: MossClient[] = [];
  let peerEngine: { proc: ChildProcess; log: string } | undefined;
  try {
    // An engine of its own: the one the chain's last rows left may be running with no app token any more (the app's quit takes
    // it; CI run 49640649976: ENOENT on run/app.token), and a fresh start writes one and waits for it.
    if (lastDaemon !== undefined && alive(lastDaemon.proc)) {
      stoppingDaemon = true;
      try { await endChild(lastDaemon.proc, 20_000); } finally { stoppingDaemon = false; }
    }
    await startDaemonProc();
    await connect();

    // A note in the default bot's memory, with Write, through its tree's home/memory.
    try {
      const bot = "alpha";
      const text = memoryNote(randomBytes(6).toString("hex"));
      const r = await botCall(c!, botSession, "Write", { file_path: `home/memory/${MEMORY_NOTE_FILE}`, content: text });
      const onDisk = join(memoryDirOf(bot), MEMORY_NOTE_FILE);
      if (!existsSync(onDisk)) {
        const stray = existsSync(join(home, "scratch")) ? findUnder(join(home, "scratch"), MEMORY_NOTE_FILE, 6) : undefined;
        if (stray !== undefined) block(`not run: the old build has no home/memory in a bot's tree (the Write landed in ${stray})`);
        fail(`the note isn't in ${onDisk}; the Write's result: ${(r?.text ?? "none").slice(0, 300)}`);
      }
      if (!readFileSync(onDisk).equals(Buffer.from(text))) fail(`${onDisk} isn't the text the bot wrote`);
      keptFacts.memory = { bot, file: MEMORY_NOTE_FILE, text };
      put(KEEP_MEMORY_STEP, "PASS", `${bot}'s Write to home/memory/${MEMORY_NOTE_FILE} landed in ${onDisk}, ${Buffer.byteLength(text)} bytes as written${r?.isError === true ? ` (its result said: ${r.text.slice(0, 120)})` : ""}`);
    } catch (err) {
      keptFacts.memoryMissing = `the old half's memory row: ${statusOf(err)}: ${why(err)}`.slice(0, 400);
      put(KEEP_MEMORY_STEP, statusOf(err), why(err));
    }

    // A chat of the person's own (MOSS Code's, no bot), with one reply.
    try {
      // (A packaged old build is driven from this checkout: the try names that build's own tree.)
      const seam = join(process.env.MOSS_ACCEPT_KEPT_TREE || REPO, "packages", "protocol", "src", "agents.ts");
      if (!existsSync(seam) || !readFileSync(seam, "utf8").includes("chat: z.literal(true)")) block(CHAT_NO_SEAM);
      const tag = `ACCEPTANCE-TAG-CHAT${randomBytes(4).toString("hex").toUpperCase()}`;
      const id = (await c!.request<{ session: string }>("agent.start", { backend: "moss-code", computer: await selfComputer(c!), chat: true, model: KEYED_MODEL }, 60_000)).session;
      const { events } = await turn(c!, id, `${tag} say hello in a chat`, 150_000);
      if (!JSON.stringify(events).includes(`ACCEPTANCE-REPLY-OK ${tag}`)) fail(`the chat ${id} has no reply of its own: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
      keptFacts.chat = { id, tag };
      put(KEEP_CHAT_STEP, "PASS", `the chat ${id} answered its first message`);
    } catch (err) {
      keptFacts.chatMissing = `the old half's chat row: ${statusOf(err)}: ${why(err)}`.slice(0, 400);
      put(KEEP_CHAT_STEP, statusOf(err), why(err));
    }

    // Computer use, on this engine: OpenSky's server has listed its tools.
    try {
      const tools = await openSkyTools(lastDaemon!);
      keptFacts.opensky = tools;
      put(KEEP_OPENSKY_STEP, "PASS", `${tools.length} tool(s): ${tools.join(", ")}`);
    } catch (err) {
      keptFacts.openskyMissing = `the old half's computer use row: ${statusOf(err)}: ${why(err)}`.slice(0, 400);
      put(KEEP_OPENSKY_STEP, statusOf(err), why(err));
    }

    // A pairing with a second engine, the old build's own, through the product's own path (computersRun's way): this
    // engine's QR, the peer's join, the matching words and the required approval.
    try {
      const link = upgradeLinkBin();
      if ("why" in link) block(`not run: ${link.why}`);
      const bin = (link as { bin: string }).bin;
      // The old build's own acceptance daemon (this tree's) must take the link seam: judged from its text, before anything stops.
      const daemonScript = join(REPO, "scripts", "acceptance", "daemon.ts");
      const seam = linkSeamProblem(existsSync(daemonScript) ? readFileSync(daemonScript, "utf8") : "");
      if (seam !== undefined) block(seam);
      const alphaPort = String(await udpPort());
      const betaPort = String(await udpPort());
      // This engine again with its link (the chain's engines ran with none), on the same home.
      if (lastDaemon !== undefined && alive(lastDaemon.proc)) {
        stoppingDaemon = true;
        try { await endChild(lastDaemon.proc, 20_000); } finally { stoppingDaemon = false; }
      }
      const self = await startDaemonProc(selfLinkEnv(bin, alphaPort));
      await connect();
      const peer = { user: join(keepState, "peer"), home: join(keepState, "peer", ".moss"), daemon: daemonScript, cwd: REPO, port: betaPort };
      peerEngine = await startPeer(peer, bin);
      await nodeUp(SELF_NAME, self);
      await nodeUp(PEER_NAME, peerEngine);
      const peerApp = await appOn(peer.home);
      opened.push(peerApp);
      // Each side's terminal (the CLI role): where the four words are said, and where its computer's level is set.
      const terminal = async (h: string) => {
        const t = (await hello(coreEndpoint(h), "cli", readFileSync(join(h, "run", HARNESS_TOKEN_FILE), "utf8").trim(), "moss-acceptance-terminal", MOSS_PROTOCOL_VERSION)).client;
        opened.push(t);
        const words: string[][] = [];
        t.onNotification((_m, params) => {
          const p = (params ?? {}) as Record<string, unknown>;
          const ev = (p["event"] ?? p) as Record<string, unknown>;
          if (ev["type"] === "pairing_changed" && ev["step"] === "words" && Array.isArray(ev["words"])) words.push(ev["words"] as string[]);
        });
        await t.request("events.subscribe", { areas: ["devices"] });
        return { t, words };
      };
      const ta = await terminal(home);
      const tb = await terminal(peer.home);
      // This computer is the main one, chosen on its own terminal as a person picks it, before the pairing: the automatic main
      // is the lower device id (lease/main-choice.ts), a coin toss between two desktops that the pair must not depend on.
      const selfId = (await c!.request<{ devices: { id: string }[] }>("device.list", {})).devices[0]?.id;
      if (selfId === undefined) fail("device.list names no device here before the pairing");
      // The old build asks on its own card even from the terminal (run 49680071420): the card is answered as the app answers it.
      const chose = await ta.t.request<{ applied?: boolean; card?: string; reason?: string }>("main.set", { device: selfId });
      if (chose.applied !== true) {
        if (chose.card === undefined) fail(`main.set on this computer's terminal didn't apply: ${JSON.stringify(chose).slice(0, 200)}`);
        const card = await until("main.set's card", 60_000, async () => (await cards(c!)).find((k) => k.id === chose.card));
        await approveInWindow(c!, card);
      }
      const begun = await c!.request<{ pairingId: string; qr: string }>("device.pair.begin", {});
      const joining = await peerApp.request<{ words?: string[] }>("device.pair.join", { code: begun.qr });
      const wa = await until("this engine's terminal hearing the four words", 60_000, () => ta.words[0]);
      const wb = await until("the peer's terminal hearing the four words", 60_000, () => tb.words[0]);
      if (wa.join(" ") !== wb.join(" ")) fail(`the two terminals heard different words (${wa.length} and ${wb.length} words)`);
      // This harness also runs inside the pre-upgrade tree. Older engines require both cards.
      if (joining.words !== undefined) {
        if (joining.words.join(" ") !== wa.join(" ")) fail("The joining app did not show the host's words");
        if ((await cards(peerApp)).some((k) => k.change === "device-add")) fail("The joining app raised a second add card");
      }
      const approvals = joining.words === undefined ? [[c!, SELF_NAME], [peerApp, PEER_NAME]] as const : [[c!, SELF_NAME]] as const;
      for (const [cl, who] of approvals) {
        const card = await until(`${who}'s add card with the four words`, 60_000, async () => (await cards(cl)).find((k) => JSON.stringify(k).includes(wa.join(" "))));
        await approveInWindow(cl, card);
      }
      // This engine's own name is the one its first start gave it (the chain's engines ran with no link, and a name, once
      // given, is kept): both engines list the same two computers, the peer one of them.
      const seenLists = { self: "", peer: "" };
      await until(`both engines listing ${PEER_NAME} and this computer`, 60_000, async () => {
        seenLists.self = await devicesOn(c!);
        seenLists.peer = await devicesOn(peerApp);
        const names = seenLists.self.split(",");
        return names.length === 2 && names.includes(PEER_NAME) && seenLists.peer === seenLists.self ? true : undefined;
      }).catch((err: unknown) => fail(`${why(err)} (this engine lists ${seenLists.self || "none"}, the peer ${seenLists.peer || "none"})`));
      const both = seenLists.self;
      const selfName = both.split(",").find((n) => n !== PEER_NAME)!;
      const mainSeen = { self: "", peer: "" };
      await until(`both engines naming ${selfName} the main computer`, 60_000, async () => {
        mainSeen.self = await mainOn(c!);
        mainSeen.peer = await mainOn(peerApp);
        return mainSeen.self === selfName && mainSeen.peer === selfName ? true : undefined;
      }).catch((err: unknown) => fail(`${why(err)} (main here: ${mainSeen.self || "none"}, on ${PEER_NAME}: ${mainSeen.peer || "none"})`));
      say(`upgrade pairing: the main computer after pairing: ${mainSeen.self} here, ${mainSeen.peer} on ${PEER_NAME}`);
      // Both computers at fully automatic for the Read, each set on its own terminal (a call is judged at the strictest of
      // them), and back to what they were after it: the new half's fenced-write row asks at the level the home had (run
      // 49673196713: left at automatic, its write landed with no card).
      const levelOf = async (cl: MossClient, name: string) => (await cl.request<{ computer: { level?: string } }>("computer.get", { name }).catch(() => undefined))?.computer.level;
      const before = { self: await levelOf(c!, selfName), peer: await levelOf(peerApp, PEER_NAME) };
      await ta.t.request("computer.setLevel", { name: selfName, level: "automatic" });
      await tb.t.request("computer.setLevel", { name: PEER_NAME, level: "automatic" });
      await until(`${PEER_NAME} online here`, 60_000, async () => {
        const got = await c!.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: PEER_NAME }).catch(() => undefined);
        return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
      });
      // A file only the peer's disk holds, read by the bot through the link.
      const text = `kept-link ${randomBytes(6).toString("hex")}\n`;
      mkdirSync(dirname(join(peer.user, PEER_FILE)), { recursive: true });
      writeFileSync(join(peer.user, PEER_FILE), text);
      const r = await botCall(c!, botSession, "Read", { file_path: `home/${PEER_NAME}/${PEER_FILE}` });
      if (r === undefined || r.isError || !r.text.includes(text.trim())) fail(`the bot wasn't given the peer's file through the link (${r?.text.slice(0, 300) ?? "no result"})`);
      if (before.self !== undefined) await ta.t.request("computer.setLevel", { name: selfName, level: before.self });
      if (before.peer !== undefined) await tb.t.request("computer.setLevel", { name: PEER_NAME, level: before.peer });
      keptFacts.peer = { user: peer.user, home: peer.home, daemon: peer.daemon, cwd: peer.cwd, alphaPort, betaPort, file: PEER_FILE, text, self: selfName, link: bin };
      put(KEEP_PAIR_STEP, "PASS", `${selfName} chosen main on its terminal first; main after pairing: ${mainSeen.self} here, ${mainSeen.peer} on ${PEER_NAME}; paired with ${PEER_NAME} (this build's own engine, its home under the state dir) as a person does (the QR, the join, matching words and the required approval); both list ${both}; both at fully automatic for the Read, then back to ${before.self ?? "their"} and ${before.peer ?? "their"}; the bot read home/${PEER_NAME}/${PEER_FILE} through the link`);
    } catch (err) {
      keptFacts.peerMissing = `the old half's pairing row: ${statusOf(err)}: ${why(err)}`.slice(0, 400);
      put(KEEP_PAIR_STEP, statusOf(err), why(err));
    } finally {
      for (const o of opened.splice(0)) o.close();
      // The peer's state is on its disk; its engine goes (the next build starts it again).
      if (peerEngine !== undefined) await endChild(peerEngine.proc);
    }

    // Last: a routine on a schedule (it fires on its own from now on, so nothing of the old half's runs after it).
    try {
      if (c === undefined || lastDaemon === undefined || !alive(lastDaemon.proc)) { if (lastDaemon === undefined || !alive(lastDaemon.proc)) await startDaemonProc(); await connect(); }
      const tag = keptRoutineTag(randomBytes(4).toString("hex"));
      const asked = fake!.requests.length;
      // (A build from before 2026-12-27 has one tool, Routine.)
      const makes = fake!.requests.some((r) => r.tools.some((t) => t.endsWith("CreateRoutine"))) ? "CreateRoutine" : "Routine";
      const made = await turn(c!, botSession, callText(makes, { name: KEPT_ROUTINE_NAME, instructions: tag, schedule: KEPT_ROUTINE_SCHEDULE, ...(makes === "Routine" ? {} : { thread: "fork" }) }), 150_000);
      const mine = fake!.requests.slice(asked);
      const calls = mine.map((r) => r.toolUse).filter((t): t is string => t !== undefined);
      if (!calls.some((t) => t === makes || t.endsWith(`__${makes}`))) block(`not run: the old build offered the bot no Routine tool (calls: ${calls.join(", ") || "none"}; stop ${stopOf(made.events)})`);
      const result = mine.map((r) => r.toolResult).find((r) => r !== undefined);
      if (result === undefined || result.isError) fail(`Routine ${result === undefined ? "gave no result" : `failed: ${result.text.slice(0, 300)}`}`);
      const listed = await until("the routine in routine.list", 30_000, async () => (await c!.request<{ routines: ListedRoutine[] }>("routine.list", { bot: "alpha" })).routines.find((r) => r.name === KEPT_ROUTINE_NAME));
      if (listed.state !== "active") fail(`it is ${listed.state}, not active`);
      const sched = listed.triggers.filter((t) => t.type === "schedule");
      if (sched.length !== 1) fail(`its triggers are ${JSON.stringify(listed.triggers)}, not one schedule`);
      if (listed.nextRunAt === undefined) fail("routine.list gives it no next run");
      keptFacts.routine = { id: listed.id, bot: "alpha", name: listed.name, schedule: sched[0]!.summary, tag };
      put(KEEP_ROUTINE_STEP, "PASS", `Routine "${listed.name}" (${sched[0]!.summary}) made with ${made.cards.length ? `cards: ${made.cards.join("; ")}` : "no card"}; active, its next run ${Math.round((listed.nextRunAt! - Date.now()) / 1000)} s away`);
    } catch (err) {
      keptFacts.routineMissing = `the old half's routine row: ${statusOf(err)}: ${why(err)}`.slice(0, 400);
      put(KEEP_ROUTINE_STEP, statusOf(err), why(err));
    }
  } catch (err) {
    // The engine couldn't be reached at all: every row not yet recorded says so.
    for (const s of here) if (!rows.some((r) => r.name === s)) put(s, statusOf(err), `the old half's engine: ${why(err)}`);
  } finally {
    appless = wasAppless;
    c?.close();
  }
}

/** The new half's rows (UPGRADE_KEPT_STEPS), after the others: the memory note, the pairing, then the routine (it waits for
 *  a fire, which the rows before have given time). Each says plainly when the old half left nothing to find. */
async function upgradeKeptRows(c: MossClient): Promise<void> {
  const k = kept!;
  type Bot = { id: string; mainSession: string };
  const bots = await c.request<{ bots: Bot[] }>("bot.list", {}).then((r) => r.bots).catch(() => [] as Bot[]);
  const mainOf = (bot: string): string => {
    const s = bots.find((b) => b.id === bot)?.mainSession;
    if (s === undefined) fail(`bot.list has no ${bot} (it lists ${bots.map((b) => b.id).join(", ") || "none"})`);
    return s!;
  };

  // The memory note: on disk byte for byte, and read back by the bot.
  try {
    if (k.memory === undefined) block(`not run: ${k.memoryMissing ?? "the old half left no memory note (it never reached that row, or its harness is from before the row)"}`);
    const m = k.memory!;
    const onDisk = join(memoryDirOf(m.bot), m.file);
    if (!existsSync(onDisk)) fail(`${onDisk} isn't there after the upgrade`);
    const bytes = readFileSync(onDisk);
    if (!bytes.equals(Buffer.from(m.text))) fail(`${onDisk} isn't byte for byte the note the old build wrote (${bytes.length} bytes, the note ${Buffer.byteLength(m.text)})`);
    const main = mainOf(m.bot);
    await c.request("session.attach", { id: main }).catch(() => undefined);
    const r = await botCall(c, main, "Read", { file_path: `home/memory/${m.file}` });
    const nonce = m.text.split("\n").find((l) => l.startsWith("memory-nonce ")) ?? m.text;
    if (r === undefined || r.isError || !r.text.includes(nonce) || !r.text.includes("日本語")) fail(`the bot's Read of home/memory/${m.file} didn't give it the note (${r?.text.slice(0, 300) ?? "no result"})`);
    record(stepNo(UPGRADE_MEMORY_STEP), "PASS", `${onDisk}: ${bytes.length} bytes, the old build's note byte for byte; ${m.bot}'s Read of home/memory/${m.file} gave it back${k.peer === undefined ? "" : upgradePeer !== undefined && alive(upgradePeer.proc) ? ` (the paired ${PEER_NAME} up and linked since step 1)` : ` (the paired ${PEER_NAME} not up: ${upgradePeerWhy ?? "its engine ended"})`}`);
  } catch (err) {
    const peerNote = k.peer === undefined ? "" : upgradePeer !== undefined && alive(upgradePeer.proc) ? ` (the paired ${PEER_NAME} up and linked since step 1)` : ` (the paired ${PEER_NAME} not up: ${upgradePeerWhy ?? "its engine ended"})`;
    record(stepNo(UPGRADE_MEMORY_STEP), statusOf(err), `${why(err)}${peerNote}`);
  }

  // The chat: listed, with its old turn, and it goes on.
  try {
    if (k.chat === undefined) {
      const missing = k.chatMissing ?? "the old half left no chat (it never reached that row, or its harness is from before the row)";
      // A version from before chats has none a person could lose: said in the row, as the others of its kind.
      if (!missing.includes(CHAT_NO_SEAM)) block(missing);
      record(stepNo(UPGRADE_CHAT_STEP), "PASS", CHAT_NO_SEAM);
    } else {
      const { id, tag } = k.chat;
      const listed = (await c.request<{ sessions: { id: string; chat?: unknown }[] }>("session.list", {})).sessions.find((s) => s.id === id);
      if (listed === undefined) fail(`session.list doesn't list the chat ${id}`);
      if (listed!.chat === undefined) fail(`session.list lists ${id}, but not as a chat`);
      if (!JSON.stringify(await history(c, id)).includes(`ACCEPTANCE-REPLY-OK ${tag}`)) fail(`the chat ${id} is listed, but its history holds no reply of the old run`);
      await c.request("session.attach", { id }).catch(() => undefined);
      const next = `ACCEPTANCE-TAG-CHAT${randomBytes(4).toString("hex").toUpperCase()}`;
      const { events } = await turn(c, id, `${next} say hello after the upgrade`, 150_000);
      if (!JSON.stringify(events).includes(`ACCEPTANCE-REPLY-OK ${next}`)) fail(`the chat ${id} didn't answer a new message: stop ${stopOf(events)}${errorsOf(events).length ? `: ${errorsOf(events)[0]}` : ""}`);
      record(stepNo(UPGRADE_CHAT_STEP), "PASS", `the chat ${id} is listed as a chat, holds the old run's reply and answered a new message`);
    }
  } catch (err) {
    record(stepNo(UPGRADE_CHAT_STEP), statusOf(err), why(err));
  }

  // Computer use: OpenSky's server lists its tools on this build too.
  try {
    if (k.opensky === undefined) block(k.openskyMissing ?? "the old half never saw OpenSky's tools (it never reached that row, or its harness is from before the row)");
    if (upgradeDaemon === undefined) fail("this build's engine isn't up");
    const now = await openSkyTools(upgradeDaemon!);
    const gone = k.opensky!.filter((t) => !now.includes(t)), added = now.filter((t) => !k.opensky!.includes(t));
    record(stepNo(UPGRADE_OPENSKY_STEP), "PASS", `${now.length} tool(s), ${k.opensky!.length} on the old build${gone.length > 0 ? `; no more: ${gone.join(", ")}` : ""}${added.length > 0 ? `; new: ${added.join(", ")}` : ""}`);
  } catch (err) {
    record(stepNo(UPGRADE_OPENSKY_STEP), statusOf(err), why(err));
  }

  // The pairing: the peer stays on the old build (the person's other computer, not updated yet), started again on its home.
  let peerEngine: { proc: ChildProcess; log: string } | undefined;
  let peerApp: MossClient | undefined;
  try {
    const link = upgradeLinkBin();
    const gate = keptPairGate({ peerKept: k.peer !== undefined, ...(k.peerMissing !== undefined ? { peerMissing: k.peerMissing } : {}), ...("why" in link ? { linkWhy: link.why } : {}) });
    if (gate !== undefined) (gate.status === "BLOCKED" ? block : fail)(gate.detail);
    const p = k.peer!;
    // The peer has been up since step 1 (upgradeStartPeer), the rows before ran with it on.
    if (upgradePeer === undefined) (upgradePeerWhy?.startsWith("not run:") === true ? block : fail)(upgradePeerWhy ?? "the peer wasn't started at step 1");
    peerEngine = upgradePeer!;
    if (!alive(peerEngine.proc)) fail(`the peer's engine exited during the rows before: ${lastLines(peerEngine.log)}`);
    peerApp = await appOn(p.home);
    const both = [p.self ?? SELF_NAME, PEER_NAME].sort().join(",");
    const seen = { self: "", peer: "" };
    await until(`both engines still listing ${both}`, 60_000, async () => {
      seen.self = await devicesOn(c);
      seen.peer = await devicesOn(peerApp!);
      return seen.self === both && seen.peer === both ? true : undefined;
    }).catch((err: unknown) => fail(`${why(err)} (this engine lists ${seen.self || "none"}, the peer ${seen.peer || "none"})`));
    await until(`${PEER_NAME} online here`, 120_000, async () => {
      const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: PEER_NAME }).catch(() => undefined);
      return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
    });
    const mains = { self: await mainOn(c), peer: await mainOn(peerApp) };
    say(`upgrade pairing: the main computer on this build: ${mains.self || "none"} here, ${mains.peer || "none"} on ${PEER_NAME}`);
    const asking = [...pairingCards([...(await cards(c)), ...raised]).map((x) => `here: ${x}`), ...pairingCards(await cards(peerApp)).map((x) => `on ${PEER_NAME}: ${x}`)];
    if (asking.length > 0) fail(`the pairing asks again: ${asking.join(", ")}`);
    const main = mainOf("alpha");
    await c.request("session.attach", { id: main }).catch(() => undefined);
    const r = await botCall(c, main, "Read", { file_path: `home/${PEER_NAME}/${p.file}` });
    if (r === undefined || r.isError || !r.text.includes(p.text.trim())) fail(`a call over the link didn't answer: the bot's Read of home/${PEER_NAME}/${p.file} (${r?.text.slice(0, 300) ?? "no result"})`);
    const distrust = [upgradeDaemon?.log, peerEngine.log].filter((l): l is string => l !== undefined).flatMap((l) => readLog(l).match(new RegExp(DISTRUST.source, "g")) ?? []);
    if (distrust.length > 0) fail(`an engine distrusts what the old build signed: ${[...new Set(distrust.map((l) => l.trim().slice(0, 200)))].join(" | ")}`);
    record(stepNo(UPGRADE_PAIR_STEP), "PASS", `the peer on the old build (${p.daemon}) came back on its home; main: ${mains.self || "none"} here, ${mains.peer || "none"} on ${PEER_NAME}; both still list ${both}, ${PEER_NAME} online here, no device card on either side; the bot's Read of home/${PEER_NAME}/${p.file} answered over the link; no distrust line in either engine's log`);
  } catch (err) {
    record(stepNo(UPGRADE_PAIR_STEP), statusOf(err), why(err));
  } finally {
    peerApp?.close();
  }

  // The routine: listed unchanged, and fired by its schedule on this build within its period (and a margin) of this build's start.
  try {
    if (k.routine === undefined) block(`not run: ${k.routineMissing ?? "the old half left no routine (it never reached that row, or its harness is from before the row)"}`);
    const r = k.routine!;
    const listed = (await c.request<{ routines: ListedRoutine[] }>("routine.list", { bot: r.bot })).routines;
    const wrong = keptRoutineWrong(listed, r);
    if (wrong !== undefined) fail(wrong);
    const since = upgradeBootAt ?? Date.now();
    const deadline = since + KEPT_ROUTINE_PERIOD_MS + scaled(120_000);
    const main = mainOf(r.bot);
    let seenRuns: RunSeen[] = [];
    const check = () => scheduledRunWrong({ id: r.id, runs: seenRuns, createdAt: since, tag: r.tag, mainSession: main });
    await until("its schedule to fire it on this build and the run to finish", Math.max(5_000, deadline - Date.now()), async () => {
      seenRuns = (await c.request<{ runs: RunSeen[] }>("routine.runs", { id: r.id })).runs;
      return check() === undefined ? true : undefined;
    }, 2_000).catch((err: unknown) => fail(`${check() ?? why(err)} (waited until ${Math.round((deadline - since) / 1000)} s after this build's engine started; its schedule is ${r.schedule})`));
    const done = seenRuns.find((x) => x.routine === r.id && x.outcome === "done" && x.startedAt >= since)!;
    record(stepNo(UPGRADE_ROUTINE_STEP), "PASS", `routine.list lists "${r.name}" (${r.schedule}) active, as the old build left it; its schedule fired it ${Math.round((done.startedAt - since) / 1000)} s after this build's engine started, in side thread ${done.session}, with its reply`);
  } catch (err) {
    record(stepNo(UPGRADE_ROUTINE_STEP), statusOf(err), why(err));
  }
  // The peer ends last: every kept row ran with it up.
  if (upgradePeer !== undefined) await endChild(upgradePeer.proc);
}
/** Where a bot's old turns are on this home (the conversation row's detail): in its conversation's own log, or set aside in
 *  an earlier file (the conversation another computer ran replaced this one's; `earlier` in its meta), never read as a pass. */
function oldTurnsWhere(bot: string, session: string): string {
  const dir = join(home, "transcripts", bot);
  try {
    const log = join(dir, `${session}.ndjson`);
    const own = existsSync(log) ? readFileSync(log, "utf8") : "";
    const meta = existsSync(join(dir, `${session}.meta.json`)) ? JSON.parse(readFileSync(join(dir, `${session}.meta.json`), "utf8")) as { computer?: string; earlier?: { id: string; records?: number; from?: string }[] } : {};
    const ownLine = `its log ${log} has ${own.split("\n").filter((l) => l.trim() !== "").length} record(s)${own.includes("ACCEPTANCE-REPLY-OK") ? " with the old reply" : ", none the old reply"}${meta.computer !== undefined ? `, run by ${meta.computer}` : ""}`;
    const aside = (meta.earlier ?? []).map((e) => {
      const f = join(dir, `${session}.earlier-${e.id}.json`);
      const has = existsSync(f) && readFileSync(f, "utf8").includes("ACCEPTANCE-REPLY-OK");
      return `SET ASIDE in ${f}: ${e.records ?? "?"} record(s) from ${e.from ?? "?"}${has ? ", the old reply among them" : ""}`;
    });
    return [ownLine, ...aside].join("; ");
  } catch (err) {
    return `where its old turns are couldn't be read: ${why(err)}`;
  }
}
/** When the upgrade's own engine started (step 1): a routine's run on this build starts after it. */
let upgradeBootAt: number | undefined;
/** The peer the old half paired, started again on its old build just after this build's engine (step 1); or why not. */
let upgradePeer: { proc: ChildProcess; log: string } | undefined;
let upgradePeerWhy: string | undefined;
async function upgradeStartPeer(): Promise<void> {
  const p = kept?.peer;
  if (p === undefined) return;
  const link = upgradeLinkBin();
  if ("why" in link) { upgradePeerWhy = link.why; return; }
  // A try (scripts/try/run.sh) removes the old tree before the new half: then the old build's engine can't start again.
  if (!existsSync(p.daemon)) { upgradePeerWhy = `not run: the old build's engine (${p.daemon}) is gone before the new half`; return; }
  if (p.link !== undefined && !existsSync(p.link)) { upgradePeerWhy = `the old build's link program (${p.link}) is gone before the new half`; return; }
  try {
    upgradePeer = await startPeer({ ...p, port: p.betaPort }, p.link ?? link.bin);
    await nodeUp(PEER_NAME, upgradePeer);
  } catch (err) {
    upgradePeerWhy = `the peer on the old build didn't start again: ${why(err)}`;
  }
}

/** The window rows the upgrade's old half runs: OLD_HALF_PLAN's (state.ts), by their names in UI_STEPS. */
const OLD_HALF_UI_STEPS: readonly string[] = OLD_HALF_STATE_STEPS.filter((x) => x.startsWith("window: ")).map((x) => x.slice("window: ".length));
/** The table rows of the upgrade's old half: OLD_HALF_PLAN's steps, by their place in the full run. */
function oldHalfRowNumbers(): number[] {
  return OLD_HALF_STATE_STEPS.map((p) => FULL_STEPS.findIndex((s) => s.startsWith(p)) + 1).filter((n) => n > 0);
}

/** A --keep-state run's facts for the upgrade run, read from the restarted daemon after the window's steps (the setting
 *  step 12 changed). Best effort: what can't be read is left out, and the upgrade run says so for that step. */
async function keepFacts(session: string | undefined, pluginId: string | undefined): Promise<void> {
  if (session !== undefined) keptFacts.session = session;
  if (pluginId !== undefined) keptFacts.pluginId = pluginId;
  // The Settings step recorded what it set (onSetting). Without it, the reason is the old build's own step's, when
  // that step didn't pass; a passing step with no record is the harness's miss, and the upgrade step fails on it.
  if (keptFacts.needsYou !== undefined) return;
  const settingsRow = rows.find((r) => r.name.includes("a setting changed in Settings"));
  if (settingsRow !== undefined && settingsRow.status !== "PASS") keptFacts.needsYouMissing = `the old run's Settings step: ${settingsRow.status}: ${settingsRow.detail.slice(0, 200)}`;
  try {
    const d = await appDriver();
    const stored = await d.client.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: "moss/notifications" });
    const v = stored.settings.find((x) => x.key === "needsYou")?.value;
    if (typeof v === "boolean") keptFacts.needsYou = v;
    d.client.close();
  } catch (err) {
    say(`keep-state: the setting couldn't be read (${why(err)})`);
  }
}

/** Steps 9 on: the window, driven over the DevTools protocol (ui-steps.ts), on the daemon step 8 restarted. */
/** The window steps this run's own app runs (their place in UI_STEPS), or undefined for all: the ones of the window units this run has. */
function windowStepsHere(): Set<number> | undefined {
  if (shardUnits === undefined) return undefined;
  const mine = UI_STEPS.map((_, i) => i).filter((i) => runs(unitOf(`window: ${UI_STEPS[i]}`)));
  return mine.length === UI_STEPS.length ? undefined : new Set(mine);
}

/** The window's steps, then (unless only some were asked for) the reopened app's press and the rows after them. `only`: the steps a
 *  window unit runs (its place in UI_STEPS), in an app of its own. */
async function uiPhase(app: { exe: string; args: string[] }, daemonUp: boolean, session: string | undefined, pressable: boolean, only?: ReadonlySet<number>, bot?: string): Promise<void> {
  const first = UI_FIRST_ROW;
  const reopened = first + UI_STEPS.length; // after quit and reopen: the same key, one more real press
  const blockAll = (why: string) => { for (let i = 0; i <= UI_STEPS.length; i++) record(first + i, "BLOCKED", why); };
  if (!daemonUp) return blockAll("the daemon didn't come back (step 8)");
  const port = freePort();
  // The Plugins page step's folder: main's picker, in a test-marked or acceptance build, answers with it (MOSS_TEST_PICK).
  const pickFolder = { path: join(import.meta.dir, "fixtures", "acceptance-page"), id: "acceptance-page", name: "Acceptance page plugin", tool: "PageProbe" };
  // The picker reads its folder from this file at each pick (a `.pick` file), so the examples' steps pick theirs after.
  const pickFile = join(root, "folder.pick");
  writeFileSync(pickFile, `${pickFolder.path}\n`);
  // The placeholder Live2D model (code-made, from Alpha's pack), for a row whose bot shows one (never anyone's own).
  const avatarFolder = join(root, "avatar-fixture");
  mkdirSync(avatarFolder, { recursive: true });
  for (const f of ["alpha.model3.json", "alpha.moc3", "alpha.png"]) cpSync(join(import.meta.dir, "..", "..", "plugins", "moss", "plugins", "alpha-figure", "live2d", f), join(avatarFolder, f));
  writeFileSync(join(avatarFolder, "Credits.txt"), "Acceptance fixture model. Free for personal use; credit the acceptance suite.\n");
  // The media plugin's step: main's file pickers (MOSS_TEST_PICK_FILES, test-marked builds only) answer from this file, by kind: the
  // generated test video to open, a new file in the run's folder to save. Generated media only; nothing of anyone's own.
  const mediaDir = join(root, "media-fixture");
  mkdirSync(mediaDir, { recursive: true });
  cpSync(join(import.meta.dir, "media", "generated-testsrc.webm"), join(mediaDir, "generated-testsrc.webm"));
  const mediaPicks = { answers: join(root, "media.pick"), video: join(mediaDir, "generated-testsrc.webm"), saved: join(mediaDir, "export.bin"), folder: mediaDir };
  writeFileSync(mediaPicks.answers, `open=${mediaPicks.video}\nfolder=${mediaPicks.folder}\nsave=${mediaPicks.saved}\n`);
  // The renders' dark and light: the app follows this file (MOSS_TEST_APPEARANCE_FILE, test-marked builds only).
  const appearanceFile = join(root, "appearance");
  // A command's default key pressed in the window (MOSS_TEST_KEY_FILE, test-marked and acceptance builds only): CDP key events never reach the window's before-input-event, so main presses it with sendInputEvent from this file.
  const keyFile = join(root, "press-key");
  const pressKey = keyPresser(keyFile);
  let windowSeam = 0;
  // The Browser row's fixture site by name too: on a run that isn't sharded (a packaged one) that row runs in this app.
  const env = { ...baseEnv(), ...(browserFixture !== undefined ? { MOSS_TEST_BROWSER_NAMES: browserFixture.names } : {}), MOSS_DAEMON_BIN: stubBin, MOSS_TEST_SEALED_PRESS: "1", MOSS_TEST_PICK: pickFile, MOSS_TEST_PICK_FILES: mediaPicks.answers, MOSS_TEST_APPEARANCE_FILE: appearanceFile, MOSS_TEST_MAIN_FRONT_FILE: join(root, "main-front"), MOSS_TEST_WINDOW_FILE: join(root, "main-window"), MOSS_TEST_KEY_FILE: keyFile, MOSS_IPC_STATS: "1", ...(target === "source" ? { MOSS_DEV_DEBUG: "1" } : { MOSS_TEST_DEBUG: "1" }) };
  const proc = startChild("ui-app", app.exe, [...app.args, "--moss-headless", `--moss-capture=${join(root, "capture.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], env);
  let cdp: Cdp | undefined;
  try {
    await until("the window's DevTools port", 120_000, async () => {
      if (!alive(proc.proc)) fail(`the app exited (${proc.proc.exitCode ?? proc.proc.signalCode}): ${firstLine(proc.log, /refusing|refused|failed|error/i) ?? lastLines(proc.log)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    const rpc = (await appDriver()).client;
    await uiSteps({
      cdp: cdp!, rpc, home, reply: "ACCEPTANCE-REPLY-OK", requests: () => fake?.requests ?? [], appLog: () => readLog(join(home, "logs", "app.log")),
      // A card its check left waiting is answered no, so a failed check never holds the window's dialogs and menus shut for
      // the steps after it (a waiting card closes them).
      cardTurn: pressable && session !== undefined ? (inspect) => turn(rpc, session, "ACCEPTANCE-EDIT: edit the story", 150_000, { press: { cdp: cdp!, log: proc.log }, inspect }).then(() => undefined, async (err: unknown) => {
        for (const card of await cards(rpc).catch(() => [])) if (card.session === session) await deny(rpc, card, proc.log).catch(() => undefined);
        throw err;
      }) : undefined,
      onSetting: (key, value) => { if (key === "notifications.needsYou" && typeof value === "boolean") keptFacts.needsYou = value; },
      // A step whose row runs elsewhere or is in no unit never runs (windowStepsToRun); an explicit --only-ui is the person's own ask.
      ...(onlyUi !== undefined ? { only: new Set(onlyUi) } : (() => { const run = windowStepsToRun(only ?? windowStepsHere()); return run !== undefined ? { only: run } : {}; })()),
      pickFolder,
      setPick: (folder) => writeFileSync(pickFile, `${folder}\n`),
      avatarFolder,
      mediaPicks,
      healFake: (id) => fake?.heal(id),
      appScreenshot: () => appScreenshot(),
      appCli: (words) => appCli(words),
      uiSettings: () => { try { return JSON.parse(readFileSync(join(home, "settings", "ui.json"), "utf8")) as { appearance?: string }; } catch { return {}; } },
      setAppearance: (scheme: "dark" | "light" | "system") => writeFileSync(appearanceFile, scheme),
      pressKey,
      setMainFront: (front: boolean) => writeFileSync(join(root, "main-front"), front ? "front" : "back"),
      mainWindow: (what: "close" | "open" | `move ${number} ${number}`) => writeFileSync(join(root, "main-window"), `${what} ${++windowSeam}`),
      daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)),
      ...(pressable ? {
        pressCard: async (what: string, match: (c: Card) => boolean) => {
          const card = await until(what, 30_000, async () => (await cards(rpc)).find(match), 500);
          await pressApprove(cdp!, card, proc.log);
          return card.id;
        },
      } : {}),
    }, (i, status, detail) => record(first + i, status, detail));
    if (onlyUi !== undefined || only !== undefined) return;
    // After quit and reopen (the owner's check 10): this app registers the SAME answer key the first one did (the run's
    // kept key file), and a card's Approve is pressed in its window, the real way.
    try {
      if (!pressable) block(pressing ? "no plugin tool turn runs (steps 3-5), so no card to press" : "--no-press: cards go over RPC");
      const registered = await until("the reopened app's answer key registered", 15_000, () => (/answer key: registered/.test(readLog(proc.log)) ? true : undefined), 300).catch(() => false);
      const notRegistered = firstLine(proc.log, /answer key: not registered/);
      if (notRegistered !== undefined) fail(`${notRegistered.replace(/^\[moss-app\] /, "").trim()} [apps/desktop/src/main/index.ts answerKey → fileVault (MOSS_TEST_ANSWER_KEY)]`);
      if (registered !== true) fail('the reopened app never logged "answer key: registered"');
      // The restarted engine lists its bundled plugins' tools a moment after its socket answers, and a first turn is held for them only a few seconds: this turn goes out once the web tools are listed (row 72 judges the request; a wait that ran out is left to it to report).
      await waitToolListed({ rpc, daemonLog: () => readLog(join(logs, `daemon-${daemonRun}.log`)) }, "WebSearch").catch(() => undefined);
      const { cards: carded } = await turn(rpc, session!, "ACCEPTANCE-ECHO: call the echo tool", 150_000, { press: { cdp: cdp!, log: proc.log } });
      const pressed = carded.filter((x) => x.includes("pressed in the window"));
      if (pressed.length === 0) fail(`the turn raised no card to press (${carded.join("; ") || "no card"})`);
      record(reopened, "PASS", `the reopened app registered the same answer key; ${pressed.join("; ")}`);
    } catch (err) {
      record(reopened, statusOf(err), why(err));
    }
    // The SDK's two full examples, third-party plugins installed from their folders on the Plugins page (example-steps.ts),
    // and the rows after them (a shard's units leave out the ones another shard runs).
    const exampleCtx = exampleCtxFor(cdp!, rpc, proc.log, pickFile, appearanceFile, join(root, "main-front"), pressKey, join(root, "main-window"));
    // The rows about a bot (the tool setting, a bot's builds) in Alpha's conversation, as the units run them.
    for (const [name, run] of uiRowRunners(exampleCtx, session!, undefined, bot ?? session!)) {
      if (!runs(unitOf(name))) continue;
      const n = FULL_STEPS.indexOf(name) + 1;
      try {
        if (!pressable || session === undefined) block("no plugin tool turn runs (steps 3-5), so no card to press");
        record(n, "PASS", await run());
      } catch (err) {
        record(n, statusOf(err), `${why(err)}${statusOf(err) === "FAIL" ? await failureShot(cdp!, n) : ""}`);
      }
    }
  } catch (err) {
    for (let i = 0; i <= UI_STEPS.length; i++) if (!rows.some((r) => r.n === first + i)) record(first + i, "BLOCKED", `the window couldn't be driven: ${why(err)}`);
  } finally {
    cdp?.close();
    await endChild(proc.proc);
  }
}

/** Step 8: the app and the daemon stop; the daemon starts again on the same home, and answers. */
async function restartStep(daemon: { proc: ChildProcess; log: string }, appProc: ChildProcess, session: string | undefined): Promise<boolean> {
  try {
    await endChild(appProc);
    stoppingDaemon = true;
    await endChild(daemon.proc, 20_000);
    if (existsSync(coreEndpoint(home))) say("the stopped daemon left its socket file");
    // A home this run's own daemon made is never the old layout (Migration C would refuse or migrate it): named here.
    const markers = oldLayoutMarkers(home);
    if (markers.length > 0) say(`the home the first daemon made reads as the old layout: ${markers.join("; ")}`);
    const again = await startDaemonProc().catch((err: unknown) => {
      const refused = firstLine(join(logs, `daemon-${daemonRun}.log`), /refus|migration/i);
      return fail(`${why(err)}${refused ? ` (${refused})` : ""}${markers.length > 0 ? ` [old-layout markers: ${markers.join("; ")}]` : ""}`);
    });
    const d = target === "source" ? await appDriver().catch(() => undefined) : undefined;
    if (d !== undefined && session !== undefined) {
      // The bot side starts after the socket answers (packages/core/src/daemon.ts, `partsReady`).
      const events = await until("the bot side after the restart (session.history)", 60_000, () => history(d.client, session).catch((err: unknown) => {
        if (err instanceof RpcError && /not served yet|while it opens/.test(err.message)) return undefined;
        throw err;
      }), 1_000);
      const kept = JSON.stringify(events).includes("ACCEPTANCE-REPLY-OK");
      record(8, "PASS", `the daemon booted again on the same home${kept ? "; the earlier reply is still in the session" : ""}`);
    } else {
      record(8, "PASS", "the daemon booted again on the same home and serves its socket");
    }
    void again;
    return true;
  } catch (err) {
    record(8, statusOf(err), why(err));
    return false;
  }
}

let code = 0;
// An upgrade's home holds the earlier run's app log: only this run's lines (stamped from now on) count below.
const runStartedAt = new Date().toISOString();
try {
  await main();
} catch (err) {
  console.error(`acceptance: the run itself failed: ${why(err)}`);
  code = 2;
} finally {
  // A run is headless: no window may reach the owner's screen. The app logs "window: shown while headless" whenever one would.
  for (const f of ["app.log.1", "app.log"]) {
    const shown = readLog(join(home, "logs", f)).split("\n").find((l) => /window: shown while headless/.test(l) && !(/^\d{4}-\d\d-\d\dT/.test(l) && l.slice(0, 24) < runStartedAt));
    if (shown !== undefined) { console.error(`acceptance: FAIL: a window was shown during a headless run (${f}): ${shown.slice(0, 300)}`); code = code === 0 ? 1 : code; break; }
  }
  // The run's own presses on a sealed button are legitimate (the cover tests live in the desktop suite, never here): one the app refused as
  // covered is a button the person could not have pressed either, and fails the run. A press whose fresh visibility report did not come in time
  // ("none in time": the page was too busy to read the button, so the card said "press again") is pressed again by pressApprove, as a person
  // would; it fails only when that card was never answered (a press that landed on the next try is counted, not failed).
  {
    const all = ["app.log.1", "app.log"].flatMap((f) => readLog(join(home, "logs", f)).split("\n")).filter((l) => !(/^\d{4}-\d\d-\d\dT/.test(l) && l.slice(0, 24) < runStartedAt));
    const answered = (l: string): boolean => { const id = /sealed: press on (\S+) /.exec(l)?.[1]; return id !== undefined && all.some((x) => x.includes(`sealed: answer accepted for ${id}`)); };
    const late = all.filter((l) => /sealed: press on .*: fresh report none in time after/.test(l));
    const retried = late.filter(answered);
    const refused = all.filter((l) => /sealed: press on .*: fresh report covered after/.test(l) || /sealed: answer refused \((the button was covered|no visibility report)/.test(l) || (/sealed: press on .*: fresh report none in time after/.test(l) && !answered(l)));
    console.error(`acceptance: sealed presses with no fresh report in time, landed on the next press: ${retried.length}`);
    if (refused.length > 0) {
      console.error(`acceptance: FAIL: ${refused.length} of the run's own presses on a sealed button were refused as covered or unchecked, e.g. ${refused[0]!.slice(0, 260)}`);
      // What the app logged just before the refused press (a card placed, a layer drawn, a part hidden or shown over the island): kept in the line, because
      // a rerun's artifact replaces this one's app.log, and a covered button is a product answer to be read, never one to press past.
      const at = all.indexOf(refused[0]!);
      if (at > 0) console.error(`acceptance: the app's log before that press:\n${all.slice(Math.max(0, at - 14), at + 1).map((l) => `  ${l.slice(0, 240)}`).join("\n")}`);
      code = code === 0 ? 1 : code;
    }
    else console.error("acceptance: sealed presses refused as covered or unchecked: 0");
  }
  console.error(`acceptance: island presses made on the app's own fallback card because the island showed none: ${fallbackUsed}`);
  // Nor any sound: every app this run started began muted ("audio: muted"), and none played unmuted.
  {
    const lines = ["app.log.1", "app.log"].flatMap((f) => readLog(join(home, "logs", f)).split("\n")).filter((l) => !(/^\d{4}-\d\d-\d\dT/.test(l) && l.slice(0, 24) < runStartedAt));
    // An appless run writes no app.log.
    const started = lines.some((l) => l.trim() !== "");
    const loud = lines.find((l) => /audio: (NOT muted|played unmuted)/.test(l));
    if (loud !== undefined) { console.error(`acceptance: FAIL: the app could make sound during the run: ${loud.slice(0, 300)}`); code = code === 0 ? 1 : code; }
    // An earlier build (the upgrade's old half) has no such line: it was started with `--mute-audio` (packagedApp, sourceApp).
    else if (started && oldHalf && !lines.some((l) => /audio: muted/.test(l))) console.error("acceptance: audio: the old build doesn't say; every app start had --mute-audio on its command line");
    else if (started && !lines.some((l) => /audio: muted/.test(l))) { console.error("acceptance: FAIL: the app didn't say it started muted (no \"audio: muted\" line in app.log)"); code = code === 0 ? 1 : code; }
    else console.error(`acceptance: audio: ${lines.filter((l) => /audio: muted/.test(l)).length} app start(s) muted, none played unmuted`);
  }
  // The app's raw log through the filter a real build writes with: a line the steps rely on as evidence that would fall to "text not kept"
  // there fails the run, so a reworded line cannot go missing from real builds' logs while the steps keep passing (evidence-lines.ts).
  {
    const text = ["app.log.1", "app.log"].flatMap((f) => readLog(join(home, "logs", f)).split("\n")).filter((l) => !(/^\d{4}-\d\d-\d\dT/.test(l) && l.slice(0, 24) < runStartedAt)).join("\n");
    // The app prints every line to its process output whole; the file cuts a long one, so a cut line is judged by its whole copy there.
    // (Split on CRLF too: a Windows process output ends each line with \r, which cleanLogLine turns into a space the file's cut form lacks.)
    const whole = (() => { try { return readdirSync(logs); } catch { return [] as string[]; } })().filter((f) => f.endsWith(".log")).flatMap((f) => readLog(join(logs, f)).split(/\r?\n/)).flatMap((l) => (l.startsWith("[moss-app] ") ? [l.slice("[moss-app] ".length)] : []));
    const stats: EvidenceStats = { cut: 0 };
    const unkept = unkeptEvidence(text, fileLine, whole, stats);
    if (unkept.length > 0) {
      const kinds = [...new Set(unkept.map((u) => u.for))];
      console.error(`acceptance: FAIL: ${unkept.length} line(s) the steps read as evidence would be written as "text not kept" by a real build (${kinds.join("; ")}), e.g. ${unkept[0]!.line} [apps/desktop/src/main/file-log.ts, scripts/acceptance/evidence-lines.ts]`);
      code = code === 0 ? 1 : code;
    } else console.error(`acceptance: the lines the steps read as evidence are all lines a real build writes to its log: yes (${stats.cut} evidence line(s) at the cut limit, judged by their whole copy)`);
  }
  {
    const problem = leftoverProblem(await cleanup());
    if (problem !== undefined) { console.error(`acceptance: FAIL: ${problem}`); code = code === 0 ? 1 : code; }
    else console.error("acceptance: processes the run started left running after it: 0");
    if (rootLeft !== undefined) { console.error(`acceptance: FAIL: ${rootLeft}`); code = code === 0 ? 1 : code; }
  }
  const after = listKeychains();
  if (keychainsBefore !== "" && after !== keychainsBefore) {
    console.error("acceptance: WARNING: the keychain search list differs from before the run");
    code = 2;
  }
}
// Keep the app's card, headless, log and cleanup checks intact before the hosted
// Mac uses its limited memory for the Simulator and the just-approved helper.
if (shardUnits?.includes("preview-device")) {
  try { await previewHardwareUnit(); }
  catch (err) { console.error("acceptance: preview hardware failed: " + why(err)); code = 1; }
}
// One row per step (a --cold-start run: the cold-start row alone); a step recorded twice reads FAIL (steps.ts).
rows.splice(0, rows.length, ...finishTable(rows, STEPS, craftOut !== undefined ? [] : oldHalf ? oldHalfRowNumbers() : coldOnly ? stepNumber(FULL_STEPS, COLD_START_STEP) : stageOnly ? stepNumber(FULL_STEPS, STAGE_STEP) : workshopOnly ? stepNumber(FULL_STEPS, WORKSHOP_STEP) : tabFlashOnly ? stepNumber(FULL_STEPS, TAB_FLASH_STEP) : codeAdapterOnly ? stepNumber(FULL_STEPS, CODE_ADAPTER_STEP) : thirdPartyOnly ? stepNumber(FULL_STEPS, THIRD_PARTY_MODEL_STEP) : oauthOnly ? stepNumber(FULL_STEPS, OAUTH_SIGN_IN_STEP) : browserOnly ? stepNumber(FULL_STEPS, BROWSER_STEP) : routineOnly ? stepNumber(FULL_STEPS, SCHEDULED_ROUTINE_STEP) : botRecordsOnly ? stepNumber(FULL_STEPS, BOT_RECORDS_STEP) : installOnly ? [1, 2, 3, 4, 5] : manifestOnly ? [1, 2, 3, 4, stepNumber(FULL_STEPS, MANIFEST_FIELDS_STEP), FULL_STEPS.findIndex((x) => x.startsWith(CLI_PREFIX)) + 1] : onlyUi !== undefined ? uiRowNumbers(onlyUi) : appRowsOnly !== undefined ? appRowsOnly.map((n) => stepNumber(FULL_STEPS, n)) : undefined));
// A shard's table: its own units' rows alone (the sharded run merges them, and the others are another shard's).
if (shardUnits !== undefined) rows.splice(0, rows.length, ...rows.filter((r) => runs(unitOf(r.name))));
// The computers unit's packaged form runs its own rows (mount-step.ts PACKAGED_COMPUTERS_STEPS): the others are its source form's.
if (shardUnits !== undefined && packagedComputers() !== undefined) rows.splice(0, rows.length, ...rows.filter((r) => unitOf(r.name) !== "computers" || (PACKAGED_COMPUTERS_STEPS as readonly string[]).includes(r.name)));
// A run that takes one part of the unit (computers-parts.ts, the Windows job) shows that part's rows: the others are the other part's.
if (shardUnits !== undefined && packagedComputers() === undefined && computersPart() !== undefined) rows.splice(0, rows.length, ...rows.filter((r) => unitOf(r.name) !== "computers" || computersRows().includes(r.name)));
if (rowsOut !== undefined) writeFileSync(rowsOut, JSON.stringify(rows));
// The old half leaves state behind; what it can't do of the new build's is not a failure of the upgrade.
// A FAIL in any step but the ones whose state the upgrade reads (OLD_HALF_STATE_STEPS) is not asserted on the old build.
if (oldHalf) rows.splice(0, rows.length, ...rows.map(oldHalfRow));
const w = Math.max(4, ...rows.map((r) => r.name.length));
// The table is written as one piece and the run waits for it to leave before it exits: on Windows a pipe's output still pending at
// process.exit was dropped, and a unit whose rows had all passed was judged "the run printed no table rows".
// (A row that has nothing to look at here is no failure of the run, and no pass either: the upgrade's table says so. A unit's rows have marks of their own, scripts/ci/acceptance-unit.ts.)
const notRun = (r: { status: string; detail: string }): boolean => upgradeFrom !== undefined && r.status === "PASS" && r.detail.startsWith("not run: ");
const tableLines: string[] = [];
tableLines.push(`\nMOSS acceptance (${target}${appBundle ? `: ${appBundle}` : ""})\n`);
// Each row's seconds (since the previous result in its run or shard: rows whose turns ran earlier and were recorded
// together at the end read short) and, in a sharded run, its shard.
const secs = (r: TimedRow) => (r.seconds === undefined ? "-" : `${r.seconds.toFixed(1)} s`).padStart(8);
tableLines.push(`| # | step${" ".repeat(w - 4)} | result  |        s | shard  | first failing call / detail`);
tableLines.push(`|---|${"-".repeat(w + 2)}|---------|----------|--------|----------------------------`);
for (const r of rows) tableLines.push(`| ${r.n} | ${r.name.padEnd(w)} | ${(notRun(r) ? "NOT RUN" : r.status).padEnd(7)} | ${secs(r)} | ${(r.shard ?? "-").padEnd(6)} | ${r.detail}`);
const bad = rows.filter((r) => r.status !== "PASS").length;
const left = rows.filter(notRun).length;
tableLines.push(`\n${rows.length - bad - left}/${rows.length} passed${left === 0 ? "" : `, ${left} not run`}`);
const slow = slowest(rows, 5);
if (slow.length > 0) tableLines.push(`slowest: ${slow.map((r) => `${r.n} (${r.seconds!.toFixed(0)} s${r.shard !== undefined ? `, ${r.shard}` : ""}) ${r.name.slice(0, 50)}`).join("; ")}`);
for (const line of shardSummary) tableLines.push(line);
await writeOut(`${tableLines.join("\n")}\n`);
noteWritten();
process.exit(code !== 0 ? code : bad > 0 ? 1 : Number(process.exitCode ?? 0));
